"""Native search and page revocation, using runtime roles and offline transports."""
import asyncio
from decimal import Decimal
from hashlib import sha256
from uuid import uuid4

import httpx
import psycopg
import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.api.deps import async_database_url
from buyeros_api.api.worker_schemas import JobEnvelope
from buyeros_api.providers.live_search import BraveSearchClient, LiveSearchAdapter, PostgresSearchReceipts
from buyeros_api.services.project_access import unit_access_fixture
from buyeros_api.services.worker_execution import execute_step
from tests.conftest import runtime_role_dsn
from tests.cutover_fixtures import role_dsn
from tests.policy_activation_fixtures import approve_page_license_fixture
from tests.test_cloudflare_bridge_db import machine_keys
from tests.test_research_page_retrieval_db import URL
from tests.test_run_search_preparation_db import admission_case, migrated, prepare, project_api, run_case


@pytest.fixture
def reviewed_unit(run_case):
    c = run_case
    unit = uuid4()
    workspace = c['workspace']
    with psycopg.connect(c['dsn']) as db:
        db.execute("INSERT INTO business_units(id,workspace_id,name) VALUES (%s,%s,'Search test')", (unit, workspace))
        db.execute('INSERT INTO project_unit_reviews(id,workspace_id,project_id,unit_id,project_version,version,'
                   "reviewed_by,reason) VALUES (%s,%s,%s,%s,1,1,%s,'Search review')",
                   (uuid4(), workspace, c['project'], unit, c['actor']))

    def grant(version, active):
        key = int.from_bytes(sha256(f'membership-admin:{workspace}'.encode()).digest()[:8], 'big', signed=True)
        with psycopg.connect(c['dsn']) as db:
            assert db.execute('SELECT pg_try_advisory_xact_lock(%s)', (key,)).fetchone() == (True,)
            db.execute('INSERT INTO planned_unit_grants(id,workspace_id,unit_id,membership_id,membership_version,'
                       'version,active,reviewed_by,reason) SELECT %s,%s,%s,id,version,%s,%s,%s,\'Review\' '
                       'FROM memberships WHERE workspace_id=%s AND user_id=%s',
                       (uuid4(), workspace, unit, version, active, c['actor'], workspace, c['actor']))
    grant(1, True)
    token = unit_access_fixture.set(workspace)
    try:
        yield lambda: grant(2, False)
    finally:
        unit_access_fixture.reset(token)
        with psycopg.connect(c['dsn']) as db:
            db.execute('DELETE FROM planned_unit_grants WHERE workspace_id=%s AND unit_id=%s', (workspace, unit))
            db.execute('DELETE FROM project_unit_reviews WHERE workspace_id=%s AND unit_id=%s', (workspace, unit))
            db.execute('DELETE FROM business_units WHERE workspace_id=%s AND id=%s', (workspace, unit))


@pytest.mark.parametrize('run_case', ['native'], indirect=True)
@pytest.mark.parametrize('boundary', ['allowed', 'queued', 'reserved', 'claim', 'accepted', 'lost', 'restart', 'before_claim_restart', 'before_page', 'during_page'])
def test_native_search_revocation(run_case, reviewed_unit, monkeypatch, boundary):
    c, revoke = run_case, reviewed_unit
    ws = c['workspace']
    approve_page_license_fixture(c['dsn'], ws, c['project'], URL)
    if boundary == 'reserved':
        prepare(c)
    if boundary in {'queued', 'reserved'}:
        revoke()
    if boundary == 'claim':
        claim = PostgresSearchReceipts.claim

        async def revoke_before_claim(store, intent):
            revoke()
            return await claim(store, intent)
        monkeypatch.setattr(PostgresSearchReceipts, 'claim', revoke_before_claim)
    if boundary == 'before_page':
        from buyeros_api.execution import research_page_runner
        pages = research_page_runner.execute_permitted_run_pages

        async def revoke_before_page(*args, **kwargs):
            revoke()
            return await pages(*args, **kwargs)
        monkeypatch.setattr(research_page_runner, 'execute_permitted_run_pages', revoke_before_page)

    class Page:
        pinned_connections = True
        calls = 0

        async def resolve(self, host):
            return ['93.184.216.34']

        async def get(self, url, **kwargs):
            self.calls += 1
            assert url == URL
            if boundary == 'during_page':
                revoke()
            return 200, {'content-type': 'text/html'}, b'<p>Fixture page content.</p>'

    page = Page()

    def response(request):
        c['calls'].append(request)
        if boundary in {'accepted', 'lost'}:
            revoke()
        if boundary == 'lost':
            raise httpx.ReadTimeout('fixture response lost', request=request)
        return httpx.Response(200, json={'web': {'results': [{'url': URL, 'title': 'Fixture', 'description': 'Search result'}]}})

    async def exercise():
        worker = create_async_engine(async_database_url(role_dsn(c['dsn'], 'buyeros_worker')))
        api = create_async_engine(async_database_url(runtime_role_dsn(c['dsn'])))
        with psycopg.connect(c['dsn']) as db:
            epoch = db.execute('SELECT epoch FROM worker_runtime_control').fetchone()[0]
        env = JobEnvelope(v=1, workspace_id=ws, outbox_id=c['outbox'], generation=1, runtime_epoch=epoch)
        try:
            async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as http:
                adapter = LiveSearchAdapter(capability=c['cap'], receipts=PostgresSearchReceipts(worker, ws, c['cap']),
                    client=BraveSearchClient(api_key='offline', http=http, language_codes={'en': 'en'}, api_version='2026-10-01'),
                    source_transport=page)

                async def step(envelope):
                    return await execute_step(worker, envelope, 'start', adapter=adapter, research_engine=api, environment='test')

                if boundary in {'restart', 'before_claim_restart'}:
                    submit = LiveSearchAdapter.submit

                    async def interrupt(scoped, intent):
                        if boundary == 'restart':
                            assert (await submit(scoped, intent)).state == 'accepted'
                        raise asyncio.CancelledError()
                    with monkeypatch.context() as patch:
                        patch.setattr(LiveSearchAdapter, 'submit', interrupt)
                        with pytest.raises(asyncio.CancelledError):
                            await step(env)
                    revoke()
                    with psycopg.connect(c['dsn']) as db:
                        db.execute("UPDATE worker_runtime_control SET active_until=now()-interval '1 second'")
                        db.execute('UPDATE outbox_events SET fencing_generation=2 WHERE id=%s', (env.outbox_id,))
                    env = env.model_copy(update={'generation': 2})
                result = await step(env)
                assert await step(env) == result
                if boundary in {'queued', 'reserved', 'claim', 'before_claim_restart'}:
                    assert result.code == 'ACTOR_CHANGED'
                    return
                assert result.state == 'reconcile'
                if boundary in {'accepted', 'lost', 'restart'}:
                    with psycopg.connect(c['dsn']) as db:
                        event_id = db.execute("UPDATE outbox_events SET state='dispatched',fencing_generation=1 "
                            "WHERE workspace_id=%s AND event_type='provider.reconcile' RETURNING id", (ws,)).fetchone()[0]
                    recovery = env.model_copy(update={'outbox_id': event_id, 'generation': 1})
                    result = await step(recovery)
                    assert await step(recovery) == result
                    with psycopg.connect(c['dsn']) as db:
                        receipt = db.execute('SELECT id FROM search_receipts WHERE outbox_id=%s', (c['outbox'],)).fetchone()[0]
                    store = PostgresSearchReceipts(worker, ws, c['cap'], research_engine=api)
                    assert set(await store.get(str(receipt))) == {'ref', 'state', 'digest'}
                    assert result.state == ('reconcile' if boundary == 'lost' else 'done')
        finally:
            await api.dispose()
            await worker.dispose()

    asyncio.run(exercise())
    submitted = boundary not in {'queued', 'reserved', 'claim', 'before_claim_restart'}
    published = boundary in {'allowed', 'before_page', 'during_page'}
    assert len(c['calls']) == int(submitted)
    assert page.calls == int(boundary in {'allowed', 'during_page'})
    with psycopg.connect(c['dsn']) as db:
        rows = db.execute('SELECT state,remaining_hold FROM budget_reservations WHERE workspace_id=%s', (ws,)).fetchall()
        assert rows == ([] if boundary == 'queued' else [('active', Decimal('0.005000'))] if submitted else [('released', Decimal(0))])
        assert db.execute('SELECT count(*) FROM cost_events WHERE workspace_id=%s', (ws,)).fetchone() == (0,)
        assert db.execute('SELECT count(*) FROM raw_candidates WHERE run_id=%s', (c['run'],)).fetchone() == (int(published),)
        assert db.execute('SELECT count(*) FROM source_documents WHERE run_id=%s', (c['run'],)).fetchone() == (int(published) + int(boundary == 'allowed'),)
        if not published:
            assert db.execute("SELECT count(*) FROM outbox_events WHERE workspace_id=%s AND event_type='run.discover' AND id<>%s",
                              (ws, c['outbox'])).fetchone() == (0,)
        if boundary != 'lost':
            assert db.execute("SELECT COALESCE((usage_counters->>'in_flight')::int,0) FROM search_runs WHERE id=%s", (c['run'],)).fetchone() == (0,)
