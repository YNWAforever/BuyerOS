"""Reviewed unit changes at the bounded discovery worker's submission and receipt boundaries."""
import asyncio
from decimal import Decimal
from uuid import uuid4

import psycopg
import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.api.deps import async_database_url
from buyeros_api.execution import discovery_runner
from buyeros_api.services.project_access import unit_access_fixture
from buyeros_api.services.worker_execution import create_execution_engine, execute_step
from tests.conftest import runtime_role_dsn
from tests.test_cloudflare_provider_steps_db import SearchFixture, claim_ready, seed_research
from tests.test_cloudflare_runtime_control_db import worker_runtime


@pytest.fixture
def migrated(isolated_seeded):
    return isolated_seeded


def review_grant(case, unit, version, active):
    workspace = case['envelope'].workspace_id
    with psycopg.connect(case['dsn']) as db:
        db.execute('INSERT INTO planned_unit_grants(id,workspace_id,unit_id,membership_id,membership_version,'
                   'version,active,reviewed_by,reason) SELECT %s,%s,%s,id,version,%s,%s,%s,\'Fixture review\' '
                   'FROM memberships WHERE workspace_id=%s AND user_id=%s',
                   (uuid4(), workspace, unit, version, active, case['actor'], workspace, case['actor']))


def worker_step(case, envelope, adapter):
    async def run():
        worker_engine = create_execution_engine()
        api_engine = create_async_engine(async_database_url(runtime_role_dsn(case['dsn'])))
        marker = unit_access_fixture.set(envelope.workspace_id)
        try:
            return await execute_step(worker_engine, envelope, 'start', environment='test',
                                      adapter=adapter, research_engine=api_engine)
        finally:
            unit_access_fixture.reset(marker)
            await api_engine.dispose()
            await worker_engine.dispose()
    return asyncio.run(run())


@pytest.mark.parametrize('boundary', ['permitted', 'queued', 'reserved', 'accepted', 'lost_response', 'worker_restart'])
def test_worker_scopes_submission_and_reconciles_the_original_operation(migrated, worker_runtime, monkeypatch, boundary):
    case = seed_research(migrated, worker_runtime[1])
    envelope = case['envelope']
    workspace, unit = envelope.workspace_id, uuid4()
    with psycopg.connect(migrated) as db:
        db.execute("INSERT INTO business_units(id,workspace_id,name) VALUES (%s,%s,'Fixture unit')", (unit, workspace))
        db.execute('INSERT INTO project_unit_reviews(id,workspace_id,project_id,unit_id,project_version,version,'
                   "reviewed_by,reason) VALUES (%s,%s,%s,%s,1,1,%s,'Fixture review')",
                   (uuid4(), workspace, case['project'], unit, case['actor']))
        assert not db.execute("SELECT has_table_privilege('buyeros_worker','project_unit_reviews','SELECT')").fetchone()[0]
    review_grant(case, unit, 1, True)
    adapter = SearchFixture(case, timeout=boundary == 'lost_response')
    if boundary == 'queued':
        review_grant(case, unit, 2, False)
    if boundary == 'reserved':
        prepare = discovery_runner._prepare

        async def revoke_after_reservation(*args, **kwargs):
            prepared = await prepare(*args, **kwargs)
            assert prepared.action == 'submit'
            review_grant(case, unit, 2, False)
            return prepared
        monkeypatch.setattr(discovery_runner, '_prepare', revoke_after_reservation)
    if boundary == 'accepted':
        search = adapter.search

        async def revoke_after_acceptance(*args, **kwargs):
            batch = await search(*args, **kwargs)
            review_grant(case, unit, 2, False)
            return batch
        monkeypatch.setattr(adapter, 'search', revoke_after_acceptance)

    if boundary == 'worker_restart':
        async def interrupt_after_acceptance(*args, **kwargs):
            await SearchFixture.search(adapter, *args, **kwargs)
            raise asyncio.CancelledError()
        monkeypatch.setattr(adapter, 'search', interrupt_after_acceptance)
        with pytest.raises(asyncio.CancelledError):
            worker_step(case, envelope, adapter)
        review_grant(case, unit, 2, False)
        with psycopg.connect(migrated) as db:
            db.execute("UPDATE worker_runtime_control SET active_until=now()-interval '1 second'")
            db.execute('UPDATE outbox_events SET fencing_generation=2 WHERE id=%s', (envelope.outbox_id,))
        envelope = envelope.model_copy(update={'generation': 2})

    result = worker_step(case, envelope, adapter)
    assert worker_step(case, envelope, adapter) == result
    needs_status = boundary in {'lost_response', 'worker_restart'}
    if needs_status:
        assert result.state == 'reconcile'
        if boundary == 'lost_response':
            review_grant(case, unit, 2, False)
        with psycopg.connect(migrated) as db:
            assert db.execute('SELECT state,remaining_hold FROM budget_reservations WHERE workspace_id=%s',
                              (workspace,)).fetchall() == [('active', adapter.quoted_upper_bound)]
        reconcile = claim_ready(migrated, case['envelope'], 'research.reconcile')
        result = worker_step(case, reconcile, adapter)
        assert worker_step(case, reconcile, adapter) == result

    submitted = needs_status or boundary in {'accepted', 'permitted'}
    assert adapter.calls == int(submitted)
    assert adapter.status_calls == int(needs_status)
    assert result.code == ('OK' if boundary == 'permitted' else 'POLICY_CHANGED' if submitted else 'ACTOR_CHANGED')
    with psycopg.connect(migrated) as db:
        def rows(query):
            return db.execute(query + ' WHERE workspace_id=%s', (workspace,)).fetchall()
        assert rows('SELECT kind,amount FROM cost_events') == ([('commit', Decimal('0.050000'))] if submitted else [])
        holds = rows('SELECT state,remaining_hold FROM budget_reservations')
        assert holds == ([] if boundary == 'queued' else [('settled' if submitted else 'released', Decimal(0))])
        assert rows('SELECT status FROM provider_operations') == ([] if boundary == 'queued' else [('settled' if submitted else 'cancelled',)])
        for table in ('source_documents', 'raw_candidates'):
            assert rows(f'SELECT count(*) FROM {table}') == [(int(boundary == 'permitted'),)]
        assert db.execute("SELECT count(*) FROM outbox_events WHERE workspace_id=%s AND event_type='run.fit'",
                          (workspace,)).fetchone() == (int(boundary == 'permitted'),)
