"""Reviewed unit access through the deterministic fit graph and its continuations."""
import asyncio
from contextlib import asynccontextmanager

import psycopg
import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.api.deps import async_database_url
from buyeros_api.execution import fit_execution
from buyeros_api.execution.fit_runner import FitDomainRunner
from buyeros_api.services.worker_execution import create_execution_engine, execute_step
from tests.conftest import runtime_role_dsn
from tests.test_cloudflare_provider_steps_db import SearchFixture, claim_ready, seed_research
from tests.test_unit_discovery_worker_db import migrated, worker_runtime, worker_step
from tests.unit_access_fixtures import reviewed_project_unit


@pytest.mark.parametrize('boundary', ['allowed', 'queued', 'persist', 'continuation', 'completion'])
def test_fit_worker_rechecks_original_actor(migrated, worker_runtime, monkeypatch, boundary):
    case = seed_research(migrated, worker_runtime[1])
    envelope = case['envelope']
    hits = 2 if boundary == 'continuation' else 1
    with reviewed_project_unit({**case, 'workspace': envelope.workspace_id}) as revoke:
        assert worker_step(case, envelope, SearchFixture(case, hits=hits)).state == 'done'
        fit = claim_ready(migrated, envelope, 'run.fit')
        if boundary == 'queued':
            revoke()
        elif boundary == 'persist':
            persist = FitDomainRunner.persist

            async def before_persist(self, state):
                revoke()
                return await persist(self, state)
            monkeypatch.setattr(FitDomainRunner, 'persist', before_persist)
        elif boundary == 'completion':
            open_saver = fit_execution.open_checkpoint_saver

            @asynccontextmanager
            async def before_completion(*args):
                async with open_saver(*args) as saver:
                    yield saver
                revoke()
            monkeypatch.setattr(fit_execution, 'open_checkpoint_saver', before_completion)

        async def exercise():
            worker = create_execution_engine()
            api = create_async_engine(async_database_url(runtime_role_dsn(migrated)))
            try:
                async def step(key):
                    return await execute_step(worker, fit, key, checkpoint_dsn=worker_runtime[0], research_engine=api, environment='test')
                key = 'start'
                first = await step(key)
                if boundary == 'continuation':
                    assert first.state == 'continue'
                    revoke()
                    key = first.next_step_key
                    first = await step(key)
                assert first.code == ('OK' if boundary == 'allowed' else 'ACTOR_CHANGED')
                assert await step(key) == first
            finally:
                await worker.dispose()
                await api.dispose()
        asyncio.run(exercise())
    with psycopg.connect(migrated) as db:
        count = int(boundary in {'allowed', 'completion', 'continuation'})
        assert db.execute('SELECT count(*) FROM fit_assessments WHERE run_id=%s', (case['run'],)).fetchone() == (count,)
        assert db.execute("SELECT count(*) FROM run_events WHERE run_id=%s AND event_type='run.completed'", (case['run'],)).fetchone() == (int(boundary == 'allowed'),)
