"""Reviewed-unit access from API admission through native draft and document execution."""
import asyncio
from hashlib import sha256
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import psycopg
import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.api.deps import async_database_url
from buyeros_api.api.routes import documents
from buyeros_api.api.worker_schemas import JobEnvelope
from buyeros_api.execution import document_runner, fetch_runner
from buyeros_api.services.worker_execution import execute_step
from buyeros_api.settings import get_settings
from tests.cutover_fixtures import role_dsn
from tests.test_api_projects_db import api
from tests.test_draft_persistence_db import _prepare, _request
from tests.test_lookup_quotes_db import OPERATOR, PROJECT, WORKSPACE_A, _h, quote_case
from tests.test_offer_document_routes_db import _upload
from tests.unit_access_fixtures import reviewed_project_unit


@pytest.fixture
def runtime(quote_case, monkeypatch):
    client, dsn, buyers = quote_case
    workspace = UUID(WORKSPACE_A)
    monkeypatch.setattr(client.app.state, 'unit_scope_fixture_workspace', workspace, raising=False)
    monkeypatch.setenv('BUYEROS_CLOUDFLARE_EXECUTION_ENABLED', 'true')
    get_settings.cache_clear()
    with psycopg.connect(dsn) as db:
        db.execute("ALTER ROLE buyeros_worker LOGIN PASSWORD 'test-only'")
        epoch = db.execute("UPDATE worker_runtime_control SET backend='cloudflare',enabled=true,epoch=epoch+1 RETURNING epoch").fetchone()[0]
    scope = dict(workspace=workspace, project=UUID(PROJECT), actor=uuid5(NAMESPACE_URL, OPERATOR), dsn=dsn)

    def dispatch(kind, field, record):
        with psycopg.connect(dsn) as db:
            event, = db.execute("UPDATE outbox_events SET state='dispatched',fencing_generation=1,runtime_backend='cloudflare',runtime_epoch=%s "
                "WHERE workspace_id=%s AND event_type=%s AND payload->>%s=%s AND state='ready' RETURNING id",
                (epoch, workspace, kind, field, str(record))).fetchone()
        return JobEnvelope(v=1, workspace_id=workspace, outbox_id=event, generation=1, runtime_epoch=epoch)

    try:
        yield scope, dispatch
    finally:
        with psycopg.connect(dsn) as db:
            db.execute('DELETE FROM worker_steps WHERE workspace_id=%s', (workspace,))
            db.execute('DELETE FROM offer_documents WHERE workspace_id=%s', (workspace,))
        get_settings.cache_clear()


def step(scope, envelope):
    async def run():
        worker = create_async_engine(async_database_url(role_dsn(scope['dsn'], 'buyeros_worker')))
        reader = create_async_engine(async_database_url(role_dsn(scope['dsn'], 'buyeros_api')))
        try:
            return await execute_step(worker, envelope, 'start', research_engine=reader, environment='test')
        finally:
            await reader.dispose()
            await worker.dispose()
    return asyncio.run(run())


@pytest.mark.parametrize('boundary', ['allowed', 'queued', 'wrong_intent'])
def test_draft_publication(quote_case, runtime, monkeypatch, boundary):
    from buyeros_api.execution.handlers import draft_generate
    client, dsn, buyers = quote_case
    scope, dispatch = runtime
    buyer = buyers[0][0]
    evidence = _prepare(client, dsn, buyer)
    render = draft_generate.render_grounded_template
    calls = []

    def observed_render(**kwargs):
        calls.append(True)
        lock = int.from_bytes(sha256(f'membership-admin:{WORKSPACE_A}'.encode()).digest()[:8], 'big', signed=True)
        with psycopg.connect(dsn) as db:
            assert db.execute('SELECT pg_try_advisory_xact_lock(%s)', (lock,)).fetchone() == (False,)
        return render(**kwargs)

    monkeypatch.setattr(draft_generate, 'render_grounded_template', observed_render)
    with reviewed_project_unit(scope) as review:
        reply = client.post(f'/v1/workspaces/{WORKSPACE_A}/projects/{PROJECT}/drafts', json=_request(buyer, evidence), headers=_h(OPERATOR, key='reviewed-draft'))
        assert reply.status_code == 202, reply.text
        job = reply.json()['data']['id']
        env = dispatch('draft.generate', 'job_id', job)
        if boundary == 'queued':
            review()
        elif boundary == 'wrong_intent':
            with psycopg.connect(dsn) as db:
                db.execute('UPDATE outbox_events SET intent_key=%s WHERE id=%s', (f'job:{uuid4().hex}', env.outbox_id))
        result = step(scope, env)
        assert result.code == {'allowed': 'OK', 'queued': 'ACTOR_CHANGED', 'wrong_intent': 'INVALID_INTENT'}[boundary], result
        review(True)
        assert step(scope, env) == result
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT status FROM async_jobs WHERE id=%s', (job,)).fetchone() == ({'allowed': 'completed', 'queued': 'failed', 'wrong_intent': 'queued'}[boundary],)
        assert db.execute('SELECT count(*) FROM draft_revisions WHERE workspace_id=%s', (WORKSPACE_A,)).fetchone() == (int(boundary == 'allowed'),)
        assert db.execute('SELECT count(*) FROM provider_operations WHERE workspace_id=%s', (WORKSPACE_A,)).fetchone() == (0,)
        assert db.execute('SELECT count(*) FROM budget_reservations WHERE workspace_id=%s', (WORKSPACE_A,)).fetchone() == (0,)
    assert bool(calls) == (boundary == 'allowed')


@pytest.mark.parametrize('boundary', ['allowed', 'queued', 'read', 'parsing', 'missing_actor', 'delete', 'active_delete'])
def test_private_document_worker(quote_case, runtime, monkeypatch, boundary):
    client, dsn, _ = quote_case
    scope, dispatch = runtime
    objects, calls = {}, []

    class Store:
        async def put_private(self, body, **kwargs):
            key = f'tenants/{WORKSPACE_A}/{uuid4()}'
            objects[key] = body
            return key

        async def get_private(self, key):
            calls.append('read')
            if boundary == 'read':
                review()
            return objects[key]

        async def delete_private(self, key):
            calls.append('delete')
            del objects[key]

    parser = document_runner.parse_candidate_facts

    def parse(upload):
        calls.append('parse')
        facts = parser(upload)
        if boundary == 'parsing':
            review()
        return facts

    monkeypatch.setattr(document_runner, 'parse_candidate_facts', parse)
    store = Store()
    monkeypatch.setattr(documents, 'get_private_store', lambda *a, **kw: store)
    monkeypatch.setattr(document_runner, 'get_private_store', lambda *a, **kw: store)
    with reviewed_project_unit(scope) as review:
        uploaded = _upload(client, subject=OPERATOR)
        assert uploaded.status_code == 202, uploaded.text
        doc = uploaded.json()['data']['id']
        path = f'/v1/workspaces/{WORKSPACE_A}/offer-documents/{doc}'
        if boundary in {'delete', 'active_delete'}:
            deleted = client.request('DELETE', path, headers=_h(OPERATOR, key='reviewed-delete', **{'If-Match': '"1"'}), json={'reason': 'retire document'})
            assert deleted.status_code == 202, deleted.text
            if boundary == 'active_delete':
                with psycopg.connect(dsn) as db:
                    db.execute("UPDATE offer_documents SET status='quarantined',deleted_at=NULL WHERE id=%s", (doc,))
            env = dispatch('offer.delete', 'document_id', doc)
            review()
        else:
            env = dispatch('offer.parse', 'document_id', doc)
            if boundary == 'queued':
                review()
            elif boundary == 'missing_actor':
                with psycopg.connect(dsn) as db:
                    db.execute("UPDATE outbox_events SET payload=payload-'actor_user_id' WHERE id=%s", (env.outbox_id,))
        result = step(scope, env)
        expected = {'allowed': 'OK', 'delete': 'OK', 'active_delete': 'INVALID_INTENT'}.get(boundary, 'ACTOR_CHANGED')
        assert result.code == expected, result
        if boundary in {'read', 'queued', 'delete'}:
            assert client.get(path, headers=_h(OPERATOR)).status_code == 404
        review(True)
        assert step(scope, env) == result
    with psycopg.connect(dsn) as db:
        status, facts, key = db.execute('SELECT status,fact_candidates,object_key FROM offer_documents WHERE id=%s', (doc,)).fetchone()
        assert status == {'allowed': 'ready', 'delete': 'deleted'}.get(boundary, 'quarantined')
        assert bool(facts) == (boundary == 'allowed')
        assert (key in objects) == (boundary != 'delete')
    assert calls == {'allowed': ['read', 'parse'], 'parsing': ['read', 'parse'],
                     'read': ['read'], 'delete': ['delete']}.get(boundary, [])


@pytest.mark.parametrize('boundary', ['allowed', 'queued', 'resolved', 'redirect', 'response', 'stored', 'changed_job', 'runtime_changed'])
def test_url_publication_and_cleanup(quote_case, runtime, monkeypatch, boundary):
    client, dsn, _ = quote_case
    scope, dispatch = runtime
    url = 'https://offer.example.test/reviewed'
    calls, objects = [], {}

    class Transport:
        pinned_connections = True

        async def resolve(self, host):
            calls.append('resolve')
            assert host == 'offer.example.test'
            if boundary == 'resolved':
                review()
            return ['93.184.216.34']

        async def get(self, requested_url, **kwargs):
            calls.append('get')
            assert requested_url == url
            if boundary in {'redirect', 'response'}:
                review()
            if boundary == 'redirect':
                return 302, {'location': '/redirected'}, b''
            return 200, {'content-type': 'text/plain'}, b'Reviewed fixture offer'

    class Store:
        async def put_private(self, body, **kwargs):
            calls.append('put')
            key = f'tenants/{WORKSPACE_A}/{uuid4()}'
            objects[key] = body
            if boundary == 'stored':
                review()
            elif boundary == 'changed_job':
                with psycopg.connect(dsn) as db:
                    db.execute("UPDATE async_jobs SET command=jsonb_set(command,'{document_id}',to_jsonb(%s::text)) WHERE id=%s", (str(uuid4()), job))
            elif boundary == 'runtime_changed':
                with psycopg.connect(dsn) as db:
                    db.execute('UPDATE worker_runtime_control SET epoch=epoch+1')
            return key

        async def delete_private(self, key):
            calls.append('delete')
            del objects[key]

    store = Store()
    monkeypatch.setattr(documents, 'get_private_store', lambda *a, **kw: store)
    monkeypatch.setattr(fetch_runner, 'get_private_store', lambda *a, **kw: store)
    monkeypatch.setattr(fetch_runner, 'PinnedHttpsTransport', Transport)
    with psycopg.connect(dsn) as db:
        db.execute('INSERT INTO policy_decisions(id,workspace_id,subject_type,subject_id,controller_scope_id,purpose,status,policy_version,'
            'basis_reference,provenance,countries,expires_at,retention_days,decision_author_id) '
            "VALUES(%s,%s,'project',%s,%s,'offer_research','permitted','reviewed',%s,'fixture','{US}',now()+interval '1 day',1,%s)",
            (uuid4(), WORKSPACE_A, PROJECT, WORKSPACE_A, url, scope['actor']))
    with reviewed_project_unit(scope) as review:
        reply = client.post(f'/v1/workspaces/{WORKSPACE_A}/projects/{PROJECT}/offer-ingestions', headers=_h(OPERATOR, key='reviewed-fetch'),
            json={'source_url': url, 'max_cost': {'amount': '0.000000', 'currency': 'USD'}, 'purpose': 'offer_research'})
        assert reply.status_code == 202, reply.text
        job = reply.json()['data']['id']
        env = dispatch('offer.fetch', 'job_id', job)
        with psycopg.connect(dsn) as db:
            doc, = db.execute("SELECT command->>'document_id' FROM async_jobs WHERE id=%s", (job,)).fetchone()
        if boundary == 'queued':
            review()
        result = step(scope, env)
        assert result.code == {'allowed': 'OK', 'changed_job': 'POLICY_CHANGED', 'runtime_changed': 'STALE_FENCE'}.get(boundary, 'ACTOR_CHANGED'), result
        review(True)
        assert step(scope, env) == result
    with psycopg.connect(dsn) as db:
        status, key = db.execute('SELECT status,object_key FROM offer_documents WHERE id=%s', (doc,)).fetchone()
        assert status == {'allowed': 'ready', 'changed_job': 'queued', 'runtime_changed': 'queued'}.get(boundary, 'failed')
        assert db.execute('SELECT count(*) FROM source_documents WHERE id=%s', (doc,)).fetchone() == (int(boundary == 'allowed'),)
        assert db.execute('SELECT status FROM async_jobs WHERE id=%s', (job,)).fetchone() == ({'allowed': 'completed', 'changed_job': 'queued', 'runtime_changed': 'queued'}.get(boundary, 'failed'),)
        assert set(objects) == ({key} if boundary == 'allowed' else set())
    expected_calls = {'queued': [], 'resolved': ['resolve'], 'redirect': ['resolve', 'get'],
                      'response': ['resolve', 'get']}.get(boundary, ['resolve', 'get', 'put'])
    if boundary in {'stored', 'changed_job', 'runtime_changed'}:
        expected_calls.append('delete')
    assert calls == expected_calls
