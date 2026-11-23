"""Contact dispatch, recovery and financial evidence under reviewed unit access."""
import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import uuid

import psycopg
import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.api.deps import async_database_url
from buyeros_api.api.worker_schemas import JobEnvelope
from buyeros_api.providers.contact_receipts import PostgresContactReceipts
from buyeros_api.providers.live_contact import ContactReceiptCipher, ContactResponseUnknown, LiveContactAdapter, normalize_contact_response
from buyeros_api.services.worker_execution import execute_step
from buyeros_api.services.worker_recovery import recover_execution
from tests.cutover_fixtures import role_dsn
from tests.test_buyer_review_db import OPERATOR
from tests.test_live_contact_adapter import response
from tests.test_lookup_quotes_db import PROJECT
from tests.test_native_contact_dispatch_db import admitted, api, held, native_case, quote_case, scoped_quote_case
from tests.unit_access_fixtures import reviewed_project_unit


@pytest.mark.parametrize('boundary', ['allowed', 'queued', 'prepare', 'prepared', 'claim', 'received', 'unknown',
                                      'status', 'wrong_reference', 'restart_before_claim', 'restart_after_response', 'restart_after_claim'])
def test_reviewed_contact_dispatch(native_case, boundary, monkeypatch):
    c = admitted(native_case)
    c.update(project=uuid.UUID(PROJECT), actor=uuid.uuid5(uuid.NAMESPACE_URL, OPERATOR))
    ws, job = c['workspace'], c['job']
    calls = []
    with reviewed_project_unit(c) as revoke:
        if boundary == 'queued':
            revoke()
        if boundary in {'prepare', 'prepared', 'claim'}:
            method = 'claim' if boundary == 'claim' else 'prepare'
            original = getattr(PostgresContactReceipts, method)

            async def change_access(store, *args, **kwargs):
                if boundary != 'prepared':
                    revoke()
                result = await original(store, *args, **kwargs)
                if boundary == 'prepared':
                    revoke()
                return result
            monkeypatch.setattr(PostgresContactReceipts, method, change_access)

        class Client:
            async def lookup(self, request):
                calls.append(request.buyer_id)
                if boundary in {'received', 'unknown'}:
                    revoke()
                if boundary == 'unknown':
                    raise ContactResponseUnknown('offline response lost')
                if boundary == 'restart_after_claim':
                    raise asyncio.CancelledError()
                return normalize_contact_response(response(), request)

        async def exercise():
            worker = create_async_engine(async_database_url(role_dsn(c['dsn'], 'buyeros_worker')))
            api_engine = create_async_engine(async_database_url(role_dsn(c['dsn'], 'buyeros_api')))
            try:
                cipher = ContactReceiptCipher(keys={'local': b'z' * 32}, active_key_id='local')
                store = PostgresContactReceipts(worker, ws, c['cap'], cipher=cipher)
                reader = PostgresContactReceipts(api_engine, ws, c['cap'], cipher=cipher)
                adapter = LiveContactAdapter(capability=c['cap'], account_reference=c['item'].contact_scope.account_reference,
                                             client=Client(), receipts=store)
                c['holder']['adapter'] = adapter
                env = JobEnvelope(v=1, workspace_id=ws, outbox_id=c['outbox'], generation=1, runtime_epoch=c['epoch'])

                async def step(envelope):
                    return await execute_step(worker, envelope, 'start', research_engine=api_engine, environment='production')

                if boundary.startswith('restart_'):
                    submit = adapter.submit

                    async def interrupt(intent):
                        if boundary != 'restart_before_claim':
                            await submit(intent)
                        raise asyncio.CancelledError()
                    monkeypatch.setattr(adapter, 'submit', interrupt)
                    with pytest.raises(asyncio.CancelledError):
                        await step(env)
                    revoke()
                    report = await recover_execution(worker, now=datetime.now(timezone.utc) + timedelta(minutes=5),
                                                     runtime_epoch=c['epoch'])
                    assert report.recovered > 0
                else:
                    first = await step(env)
                    assert await step(env) == first
                    if boundary in {'queued', 'prepare', 'prepared', 'claim'}:
                        assert first.code == 'ACTOR_CHANGED', first
                        return
                    assert first.state == 'reconcile'
                    if boundary in {'status', 'wrong_reference'}:
                        revoke()
                with psycopg.connect(c['dsn']) as db:
                    status = db.execute("UPDATE outbox_events SET state='dispatched',fencing_generation=1,runtime_backend='cloudflare',runtime_epoch=%s "
                        "WHERE intent_key=%s RETURNING id", (c['epoch'], f"contact.reconcile:{c['operation']}")).fetchone()[0]
                    ref = db.execute('SELECT id FROM contact_receipts WHERE operation_id=%s', (c['operation'],)).fetchone()[0]
                    if boundary == 'wrong_reference':
                        db.execute('UPDATE provider_operations SET provider_ref=%s WHERE id=%s', (str(uuid.uuid4()), c['operation']))
                if boundary == 'wrong_reference':
                    async def unexpected_status(ref):
                        pytest.fail('mismatched reference reached receipt status')
                    monkeypatch.setattr(adapter, 'status', unexpected_status)
                env = env.model_copy(update={'outbox_id': status})
                checked = await step(env)
                expected_state = {'restart_before_claim': 'done', 'wrong_reference': 'blocked'}.get(boundary, 'reconcile')
                assert checked.state == expected_state, checked
                assert await step(env) == checked
                saved = await reader.get(str(ref))
                if boundary == 'allowed':
                    assert saved['response']['candidates']
                else:
                    assert set(saved) == {'ref', 'state', 'digest'}
            finally:
                await api_engine.dispose()
                await worker.dispose()
        asyncio.run(exercise())
    unsent = boundary in {'queued', 'prepare', 'prepared', 'claim', 'restart_before_claim'}
    assert len(calls) == int(not unsent)
    assert held(c) == (('released', Decimal(0)) if unsent else ('active', Decimal('0.100000')), 0)
    with psycopg.connect(c['dsn']) as db:
        state, ref = db.execute('SELECT status,provider_ref FROM provider_operations WHERE id=%s', (c['operation'],)).fetchone()
        assert state == ('cancelled' if unsent else 'unknown' if boundary in {'unknown', 'restart_after_claim'} else 'accepted')
        assert bool(ref) == (not unsent)
        assert db.execute('SELECT count(*) FROM contact_receipts WHERE operation_id=%s', (c['operation'],)).fetchone() == (int(boundary not in {'queued', 'prepare'}),)
        assert db.execute('SELECT count(*) FROM contact_points WHERE workspace_id=%s', (ws,)).fetchone() == (0,)


@pytest.mark.parametrize('settlement', ['status', 'callback'])
def test_revoked_mixed_job_settles_only_original_cost(quote_case, monkeypatch, settlement):
    from buyeros_api.api.routes.provider_callbacks import selected_callback_verifier
    from buyeros_api.providers.base import FixtureProviderAdapter
    from buyeros_api.services.callback import FixtureCallbackVerifier
    from buyeros_api.settings import get_settings
    from tests.test_contact_confirm_atomicity_db import _confirm, _limits
    from tests.test_lookup_quotes_db import _body, _capability, _post
    from tests.test_provider_callbacks_db import _signed
    from tests.test_buyer_review_db import WORKSPACE_A

    client, dsn, buyers = quote_case
    workspace = uuid.UUID(WORKSPACE_A)
    monkeypatch.setattr(client.app.state, 'unit_scope_fixture_workspace', workspace, raising=False)
    _limits(client, dsn)
    with psycopg.connect(dsn) as db:
        db.execute('UPDATE suppressions SET active=false WHERE subject_id=%s', (buyers[1][1],))
        db.execute("ALTER ROLE buyeros_worker LOGIN PASSWORD 'test-only'")
        epoch = db.execute("UPDATE worker_runtime_control SET enabled=true,backend='cloudflare',epoch=epoch+1 RETURNING epoch").fetchone()[0]
    monkeypatch.setenv('BUYEROS_CLOUDFLARE_EXECUTION_ENABLED', 'true')
    get_settings.cache_clear()
    try:
        c = dict(dsn=dsn, workspace=workspace, project=uuid.UUID(PROJECT), actor=uuid.uuid5(uuid.NAMESPACE_URL, OPERATOR))
        with reviewed_project_unit(c) as revoke:
            q = _post(client, _body(buyers), key='mixed-contact-review').json()['data']
            reply = _confirm(client, q, key='mixed-contact-confirm')
            assert reply.status_code == 202, reply.text
            job = uuid.UUID(reply.json()['data']['id'])
            with psycopg.connect(dsn) as db:
                assert db.execute('SELECT count(*) FROM provider_operations WHERE job_id=%s', (job,)).fetchone() == (2,)
                event = db.execute("UPDATE outbox_events SET state='dispatched',fencing_generation=1,runtime_backend='cloudflare',runtime_epoch=%s "
                    "WHERE intent_key=%s RETURNING id", (epoch, f'contact.lookup:{job}')).fetchone()[0]
            adapter = FixtureProviderAdapter(_capability(), environment='test')
            async def exercise():
                worker = create_async_engine(async_database_url(role_dsn(dsn, 'buyeros_worker')))
                api_engine = create_async_engine(async_database_url(role_dsn(dsn, 'buyeros_api')))
                try:
                    env = JobEnvelope(v=1, workspace_id=workspace, outbox_id=event, generation=1, runtime_epoch=epoch)
                    async def step(target, key='start'):
                        return await execute_step(worker, target, key, adapter=adapter, research_engine=api_engine, environment='test')
                    first = await step(env)
                    assert first.state == 'continue', first
                    revoke()
                    from tests.test_api_projects_db import _h
                    assert client.get(f'/v1/workspaces/{workspace}/enrichment-jobs/{job}', headers=_h()).status_code == 404
                    second = await step(env, first.next_step_key)
                    assert second.state == 'reconcile'
                    assert await step(env, first.next_step_key) == second
                    with psycopg.connect(dsn) as db:
                        ref, op, account = db.execute("SELECT provider_ref,id,account_reference FROM provider_operations WHERE job_id=%s AND status='accepted'", (job,)).fetchone()
                        assert db.execute("SELECT count(*) FROM provider_operations WHERE job_id=%s AND status='cancelled' AND observed_cost=0", (job,)).fetchone() == (1,)
                        status_id = db.execute("UPDATE outbox_events SET state='dispatched',fencing_generation=1,runtime_backend='cloudflare',runtime_epoch=%s "
                            "WHERE intent_key=%s RETURNING id", (epoch, f'contact.reconcile:{op}')).fetchone()[0]
                    assert held({**c, 'job': job}) == (('active', Decimal('0.600000')), 0)
                    if settlement == 'status':
                        adapter.resolve(ref, 'not_found', observed_usage=Decimal('0.120000'))
                    else:
                        secret = b'local-disposable-review-key-only'
                        client.app.dependency_overrides[selected_callback_verifier] = lambda: (FixtureCallbackVerifier(secret), 'test')
                        raw, headers = _signed({'account_reference': account, 'operation_reference':ref,
                            'event_id':'reviewed-grant-callback', 'state':'not_found','observed_cost':'0.120000'}, secret)
                        for duplicate in (False, True):
                            result = client.post('/v1/provider-callbacks/fixture', content=raw, headers=headers)
                            assert result.status_code == 200, result.text
                            assert result.json()['data']['duplicate'] == duplicate
                    status_env = env.model_copy(update={'outbox_id':status_id})
                    checked = await step(status_env)
                    assert checked.state == 'done', checked
                    assert await step(status_env) == checked
                    assert adapter.submit_count == 1
                finally:
                    await worker.dispose()
                    await api_engine.dispose()
            asyncio.run(exercise())
            assert held({**c,'job':job}) == (('settled',Decimal(0)),1)
            with psycopg.connect(dsn) as db:
                assert db.execute('SELECT amount FROM cost_events WHERE operation_id=%s',(job,)).fetchone() == (Decimal('0.120000'),)
                assert db.execute('SELECT processing_state FROM provider_events WHERE operation_id IN (SELECT id FROM provider_operations WHERE job_id=%s)',(job,)).fetchall() == [('quarantined',)]
    finally:
        get_settings.cache_clear()
        client.app.dependency_overrides.pop(selected_callback_verifier, None)
        with psycopg.connect(dsn) as db:
            db.execute('DELETE FROM worker_steps WHERE workspace_id=%s', (workspace,))
