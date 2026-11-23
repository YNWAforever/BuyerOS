"""Original model liability and fit publication under a reviewed grant."""
import asyncio
from decimal import Decimal
from uuid import UUID

import psycopg
import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.api.deps import async_database_url
from buyeros_api.api.worker_schemas import JobEnvelope
from buyeros_api.execution import live_run_model
from buyeros_api.execution.live_run_model import NativeReceivedFitRunner
from buyeros_api.providers.live_model import LiveModelAdapter, ModelResponseUnknown, validate_live_proposal
from buyeros_api.providers.model_receipts import PostgresModelReceipts
from buyeros_api.services.worker_execution import execute_step
from tests.cutover_fixtures import role_dsn
from tests.test_run_model_admission_db import prepare, queue
from tests.test_run_model_dispatch_db import (admission_case, clean_model_native_steps, dispatched, migrated,
    model_case, native_basis_case, page_case, project_api, review_case, run_case)
from tests.unit_access_fixtures import reviewed_project_unit


@pytest.mark.parametrize('run_case', ['native'], indirect=True)
@pytest.mark.parametrize('boundary', ['allowed', 'queued', 'reserved', 'claim', 'received', 'unknown', 'persist',
                                      'restart_before_claim', 'restart_after_response', 'before_prepare', 'invalid_status', 'regrant'])
def test_model_unit_access(model_case, boundary, monkeypatch):
    c = model_case
    ws = c['workspace']
    calls = []
    with reviewed_project_unit(c) as revoke:
        event = dispatched(c)
        with psycopg.connect(c['dsn']) as db:
            epoch, payload = db.execute('SELECT runtime_epoch,payload FROM outbox_events WHERE id=%s', (event,)).fetchone()
        operation = UUID(payload['operation_id'])
        if boundary == 'reserved':
            prepare(c, event)
        if boundary in {'queued', 'reserved'}:
            revoke()
            with pytest.raises(ValueError, match='actor_revoked'):
                queue(c)
            with pytest.raises(ValueError, match='actor_revoked'):
                prepare(c, event)
        if boundary == 'before_prepare':
            prepare_model = live_run_model.prepare_run_model

            async def change_before_preparation(*args, **kwargs):
                revoke()
                return await prepare_model(*args, **kwargs)
            monkeypatch.setattr(live_run_model, 'prepare_run_model', change_before_preparation)
        if boundary in {'claim', 'persist'}:
            owner, name = ((PostgresModelReceipts, 'claim') if boundary == 'claim' else (NativeReceivedFitRunner, 'persist'))
            original = getattr(owner, name)

            async def change_access(self, arg):
                revoke()
                return await original(self, arg)
            monkeypatch.setattr(owner, name, change_access)

        class Client:
            model_id = 'local-owned-model-v1'

            async def complete(self, basis, route):
                calls.append(1)
                if boundary in {'received', 'unknown', 'invalid_status', 'regrant'}:
                    revoke()
                if boundary == 'unknown':
                    raise ModelResponseUnknown('offline response lost')
                proposal = {'company_id': basis['company_id'], 'verdict': 'needs_review', 'rationale': 'Evidence is insufficient', 'citations': []}
                return {'provider_ref': 'resp_local_native_model1', 'proposal': proposal,
                        'assessment': validate_live_proposal(proposal, basis), 'model_id': self.model_id,
                        'prompt_version': route.prompt_version, 'usage': {'input_tokens': 100, 'output_tokens': 60, 'total_tokens': 160}}

        async def exercise():
            worker = create_async_engine(async_database_url(role_dsn(c['dsn'], 'buyeros_worker')))
            api = create_async_engine(async_database_url(role_dsn(c['dsn'], 'buyeros_api')))
            try:
                store = PostgresModelReceipts(api, ws, c['model_cap'], model_id=Client.model_id, route=c['route'])
                adapter = LiveModelAdapter(capability=c['model_cap'], client=Client(), receipts=store)
                env = JobEnvelope(v=1, workspace_id=ws, outbox_id=event, generation=1, runtime_epoch=epoch)

                async def step(envelope):
                    return await execute_step(worker, envelope, 'start', environment='test', research_engine=api, adapter=adapter)

                if boundary.startswith('restart_'):
                    submit = LiveModelAdapter.submit

                    async def interrupt(scoped, intent):
                        if boundary == 'restart_after_response':
                            assert (await submit(scoped, intent)).state == 'accepted'
                        raise asyncio.CancelledError()
                    with monkeypatch.context() as patch:
                        patch.setattr(LiveModelAdapter, 'submit', interrupt)
                        with pytest.raises(asyncio.CancelledError):
                            await step(env)
                    revoke()
                    with psycopg.connect(c['dsn']) as db:
                        db.execute("UPDATE worker_runtime_control SET active_until=now()-interval '1 second'")
                        db.execute('UPDATE outbox_events SET fencing_generation=2 WHERE id=%s', (event,))
                    env = env.model_copy(update={'generation': 2})
                first = await step(env)
                assert await step(env) == first
                if boundary in {'queued', 'reserved', 'claim', 'restart_before_claim', 'before_prepare'}:
                    assert first.code == 'ACTOR_CHANGED'
                    return
                assert first.state == 'reconcile'
                with psycopg.connect(c['dsn']) as db:
                    status = db.execute("UPDATE outbox_events SET state='dispatched',fencing_generation=1 WHERE "
                        "event_type='provider.reconcile' AND payload->>'operation_id'=%s RETURNING id", (str(operation),)).fetchone()[0]
                    ref = db.execute('SELECT id FROM model_receipts WHERE operation_id=%s', (operation,)).fetchone()[0]
                    if boundary == 'invalid_status':
                        db.execute("UPDATE outbox_events SET payload=jsonb_set(payload,'{market}','\"HK\"') WHERE id=%s", (status,))
                env = env.model_copy(update={'outbox_id': status, 'generation': 1})
                result = await step(env)
                expected_state = {'unknown': 'reconcile', 'invalid_status': 'blocked'}.get(boundary, 'done')
                assert result.state == expected_state
                assert await step(env) == result
                saved = await store.get(str(ref))
                if boundary == 'allowed':
                    assert saved['response']['proposal']['verdict'] == 'needs_review'
                else:
                    assert set(saved) == {'ref', 'state', 'digest'}
                if boundary == 'regrant':
                    revoke(True)
                    assert await step(env) == result
            finally:
                await api.dispose()
                await worker.dispose()
        asyncio.run(exercise())
    submitted = boundary not in {'queued', 'reserved', 'claim', 'restart_before_claim', 'before_prepare'}
    assert len(calls) == int(submitted)
    with psycopg.connect(c['dsn']) as db:
        assert db.execute('SELECT count(*) FROM fit_assessments WHERE run_id=%s', (c['run'],)).fetchone() == (int(boundary == 'allowed'),)
        holds = db.execute('SELECT state,remaining_hold FROM budget_reservations WHERE operation_id=%s', (operation,)).fetchall()
        assert holds == ([] if boundary in {'queued', 'before_prepare'} else [('active', Decimal('0.100000'))] if submitted else [('released', Decimal(0))])
        assert db.execute('SELECT count(*) FROM cost_events WHERE operation_id=%s', (operation,)).fetchone() == (0,)
        expected_status = ('unknown' if boundary == 'unknown' else 'accepted' if boundary == 'invalid_status'
                           else 'succeeded' if submitted else 'cancelled')
        expected = [] if boundary in {'queued', 'before_prepare'} else [(expected_status,)]
        assert db.execute('SELECT status FROM provider_operations WHERE id=%s', (operation,)).fetchall() == expected
        expected_in_flight = int(boundary in {'allowed', 'unknown', 'invalid_status'})
        assert db.execute("SELECT COALESCE((usage_counters->>'in_flight')::int,0) FROM search_runs WHERE id=%s", (c['run'],)).fetchone() == (expected_in_flight,)
        if submitted and boundary not in {'allowed', 'unknown', 'invalid_status'}:
            assert db.execute("SELECT count(*) FROM run_events WHERE run_id=%s AND event_type='run.partial' "
                              "AND payload->>'receipt_id'=(SELECT id::text FROM model_receipts WHERE operation_id=%s)",
                              (c['run'], operation)).fetchone() == (1,)
