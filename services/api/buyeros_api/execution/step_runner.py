"""One bounded native unit. All instructions and authority come from PostgreSQL."""
from dataclasses import dataclass
from datetime import datetime, timezone

from buyeros_api.api.worker_schemas import JobEnvelope, StepOutcome
from buyeros_api.db.session import tenant_session
from buyeros_api.services.project_access import lock_unit_access

LOCAL_EVENTS = frozenset({'bulk.mutate', 'draft.generate', 'fetch.evidence',
                         'offer.parse', 'offer.delete', 'offer.fetch', 'source.delete', 'delivery.submit', 'sales.step', 'xverum.step'})


@dataclass
class LocalExecution:
    envelope: JobEnvelope
    step_key: str
    owner: object
    finished: bool = False
    research_engine: object | None = None

    async def guard(self, session):
        from buyeros_api.services.worker_execution import _owned_step
        from buyeros_api.settings import get_settings
        control, row, receipt, valid = await _owned_step(session, self.envelope, self.step_key, self.owner)
        self.control, self.row, self.receipt = control, row, receipt
        return (valid and control.enabled and get_settings().cloudflare_execution_enabled
                and receipt.expires_at > datetime.now(timezone.utc))

    def finish(self, result: StepOutcome):
        from buyeros_api.services.worker_execution import finish_receipt
        finish_receipt(self.control, self.receipt, result)
        self.finished = True
        self.result = result

    def finish_done(self):
        from buyeros_api.services.worker_execution import outcome
        self.finish(outcome('done', 'OK'))


async def execute_local_step(engine, envelope: JobEnvelope, step_key: str,
                             *, deadline: datetime) -> StepOutcome:
    from buyeros_api.services.worker_execution import execute_step, outcome
    remaining = (deadline - datetime.now(timezone.utc)).total_seconds()
    if remaining <= 0:
        return outcome('blocked', 'LIMIT_EXCEEDED')
    return await execute_step(engine, envelope, step_key, timeout_seconds=min(60, remaining))


async def execute_claimed(engine, envelope, step_key, owner, *, adapter=None, checkpoint_dsn=None, environment='production', research_engine=None):
    from buyeros_api.services.worker_execution import outcome
    from .domain_executor import run_intent
    execution = LocalExecution(envelope, step_key, owner, research_engine=research_engine)
    async with tenant_session(engine, envelope.workspace_id) as session:
        await lock_unit_access(session, envelope.workspace_id)
        if not await execution.guard(session):
            return outcome('stale', 'STALE_FENCE')
        row = execution.row
        event_type, intent_key = row.event_type, row.intent_key
        if event_type not in LOCAL_EVENTS:
            provider_event = True
        else:
            provider_event = False
        if event_type == 'delivery.submit':
            from .config import get_settings as worker_settings
            settings=worker_settings()
            if not settings.paid_dispatch_enabled or not settings.delivery_dispatch_enabled:
                result=outcome('blocked','EXECUTION_DISABLED')
                execution.finish(result)
                return result
            # The delivery runner owns fresh policy/claim/permit transactions.
            # Never hold this runtime/control guard over its provider await.
        if event_type in {'bulk.mutate', 'draft.generate', 'fetch.evidence'}:
            state = await run_intent(session, {'workspace_id': str(envelope.workspace_id), 'execution': execution},
                                     intent_key, envelope.generation)
            if state == 'actor_changed':
                result = outcome('blocked', 'ACTOR_CHANGED')
            else:
                result = outcome('done', 'OK') if state in {'done', 'duplicate'} else outcome('blocked', 'INVALID_INTENT')
            execution.finish(result)
            return result

    if event_type == 'xverum.step':
        from ..services.xverum_dispatch import execute_claimed as execute_xverum
        return await execute_xverum(engine, execution)

    if event_type == 'sales.step':
        from .sales_tasks import execute_claimed as execute_sales
        return await execute_sales(engine, execution)

    if event_type == 'delivery.submit':
        from .delivery_runner import execute_delivery_claimed
        return await execute_delivery_claimed(engine,execution)

    if provider_event:
        from .provider_dispatch import execute_provider_claimed
        return await execute_provider_claimed(engine, execution, adapter=adapter,
            checkpoint_dsn=checkpoint_dsn, environment=environment, research_engine=research_engine)

    # Each native runner checks the same owner/epoch before prepare/finalize.
    # No transaction, permit row lock or customer lock spans object/network IO.
    if event_type in {'offer.parse', 'offer.delete'}:
        from .document_runner import execute_document
        state = await execute_document(engine, envelope.workspace_id, intent_key,
                                       envelope.generation, execution=execution)
    elif event_type == 'offer.fetch':
        from .fetch_runner import execute_offer_fetch
        state = await execute_offer_fetch(engine, envelope.workspace_id, intent_key,
                                          envelope.generation, execution=execution)
    else:
        from .handlers.retention import execute_source_delete
        state = await execute_source_delete(engine, envelope.workspace_id, intent_key,
                                            envelope.generation, execution=execution)
    if execution.finished:
        return execution.result
    async with tenant_session(engine, envelope.workspace_id) as session:
        if not await execution.guard(session):
            return outcome('stale', 'STALE_FENCE')
        code = ('ACTOR_CHANGED' if state == 'actor_changed' else
                'POLICY_CHANGED' if state in {'policy_blocked', 'stale'} else
                'CAPABILITY_UNAVAILABLE' if state.endswith('_unavailable') else 'INVALID_INTENT')
        result = outcome('blocked', code)
        execution.finish(result)
        return result


async def execute_provider_step(engine, envelope: JobEnvelope, step_key: str, *, deadline: datetime,
                                adapter=None, checkpoint_dsn=None, environment='production') -> StepOutcome:
    from buyeros_api.services.worker_execution import execute_step, outcome
    remaining = (deadline-datetime.now(timezone.utc)).total_seconds()
    if remaining <= 0:
        return outcome('blocked', 'LIMIT_EXCEEDED')
    return await execute_step(engine, envelope, step_key, timeout_seconds=min(60, remaining),
                              adapter=adapter, checkpoint_dsn=checkpoint_dsn, environment=environment)
