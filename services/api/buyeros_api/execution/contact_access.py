"""Close revoked contact work under the native fence and original job reservation."""
import uuid
from decimal import Decimal

from sqlalchemy import select, text

from ..db.budget import BudgetReservation
from ..db.contact import EnrichmentJob, EnrichmentQuote, ProviderOperation
from ..db.outbox import OutboxEvent
from ..services.contact_result_service import settle_contact_job_if_ready
from ..services.project_access import unit_access_enabled
from ..services.settlement import release_unsubmitted_operation
from .provider_context import active_execution, execution_project_access_allowed


def reconcile_key(operation_id: uuid.UUID) -> str:
    return f"contact.reconcile:{operation_id}"


async def record_contact_reference(session, operation, ref):
    operation.provider_ref = ref
    await session.flush()
    await session.execute(text('SELECT register_provider_callback_route(:workspace, :operation)'),
                          {'workspace': operation.workspace_id, 'operation': operation.id})
    key = reconcile_key(operation.id)
    existing = await session.scalar(select(OutboxEvent.id).where(
        OutboxEvent.workspace_id == operation.workspace_id, OutboxEvent.intent_key == key))
    if existing is None:
        session.add(OutboxEvent(workspace_id=operation.workspace_id, intent_key=key,
            event_type='contact.reconcile', state='ready', payload={'workspace_id': str(operation.workspace_id),
                'job_id': str(operation.job_id), 'operation_id': str(operation.id)}))


async def _original_receipt(session, store, operation, job, quote, lookup):
    """Use only the state of the exact receipt that could authorize this lookup."""
    from ..providers.contact_receipts import PostgresContactReceipts
    if type(store) is not PostgresContactReceipts or store.workspace_id != job.workspace_id:
        return None
    row = (await session.execute(text('SELECT id,state,actor_id,project_id,buyer_id,quote_id,outbox_id,'
        'intent_key,contract_hash,pricing_version,generation FROM contact_receipts '
        'WHERE workspace_id=:ws AND operation_id=:op FOR UPDATE'),
        {'ws': job.workspace_id, 'op': operation.id})).mappings().one_or_none()
    if row is None:
        return None
    if operation.status == 'submitting':
        configuration = (quote.selection or {}).get('contact_configuration') or {}
        if (operation.provider_name != store.capability.provider or not operation.account_reference
                or configuration.get('account_reference', operation.account_reference) != operation.account_reference):
            raise ValueError('original contact provider and account required')
    if (row['id'] != uuid.uuid5(job.workspace_id, operation.intent_key) or row['actor_id'] != quote.actor_id
            or row['project_id'] != quote.project_id or row['buyer_id'] != operation.buyer_id
            or row['quote_id'] != quote.id or row['outbox_id'] != lookup.id or row['intent_key'] != operation.intent_key
            or row['contract_hash'] != store.contract_hash or row['pricing_version'] != quote.price_version
            or not 1 <= row['generation'] <= lookup.fencing_generation):
        raise ValueError('original contact receipt required')
    return row


async def stop_revoked_contact(session, workspace_id, job_id, event, store=None):
    """Caller holds the shared unit lock and the current lookup or status fence."""
    if not unit_access_enabled(workspace_id):
        return False
    job = await session.scalar(select(EnrichmentJob).where(EnrichmentJob.workspace_id == workspace_id,
        EnrichmentJob.id == job_id).with_for_update())
    if job is None:
        raise ValueError('original contact job required')
    quote = await session.get(EnrichmentQuote, job.quote_id)
    if quote is None or quote.workspace_id != workspace_id:
        raise ValueError('original contact quote required')
    if await execution_project_access_allowed(session, workspace_id, quote.project_id, quote.actor_id):
        return False
    lookup = await session.scalar(select(OutboxEvent).where(OutboxEvent.workspace_id == workspace_id,
        OutboxEvent.intent_key == f'contact.lookup:{job_id}').with_for_update())
    hold = await session.scalar(select(BudgetReservation).where(BudgetReservation.workspace_id == workspace_id,
        BudgetReservation.id == job.reservation_id).with_for_update())
    if (lookup is None or lookup.event_type != 'contact.lookup' or lookup.payload != {'workspace_id': str(workspace_id), 'job_id': str(job_id)}
            or (event.event_type == 'contact.lookup' and lookup.id != event.id)
            or quote.status != 'consumed' or quote.consumed_job_id != job.id or hold is None
            or quote.reservation_id != hold.id or hold.operation_id != job.id or hold.upper_bound != quote.max_cost
            or hold.price_version != quote.price_version):
        raise ValueError('original confirmed contact reservation required')
    operations = (await session.scalars(select(ProviderOperation).where(ProviderOperation.workspace_id == workspace_id,
        ProviderOperation.job_id == job_id).order_by(ProviderOperation.id).with_for_update())).all()
    buyers = {b['buyer_id'] for b in quote.selection['resolved'] if b['eligible']}
    if not operations or {str(op.buyer_id) for op in operations} != buyers:
        raise ValueError('original contact buyer selection required')
    changed = False
    for op in operations:
        if op.intent_key != f'contact:{job_id}:{op.buyer_id}' or op.capability != 'contact':
            raise ValueError('original contact intent required')
        if op.status not in {'reserved', 'intent', 'submitting'}:
            continue
        receipt = await _original_receipt(session, store, op, job, quote, lookup)
        unsent = op.status in {'intent', 'reserved'} if receipt is None else receipt['state'] == 'prepared'
        if unsent and op.provider_ref is None:
            op.status, op.observed_cost, op.external_event_id = 'cancelled', Decimal(0), f'not-submitted:{op.id}'
        else:
            op.status = 'accepted' if receipt and receipt['state'] == 'received' else 'unknown'
            if receipt and op.provider_name == store.capability.provider and op.account_reference:
                await record_contact_reference(session, op, str(receipt['id']))
        changed = True
    if changed:
        if all(op.status == 'cancelled' and op.observed_cost == 0 and op.external_event_id == f'not-submitted:{op.id}' for op in operations):
            await release_unsubmitted_operation(session, job.id)
            job.state = 'cancelled'
        elif not await settle_contact_job_if_ready(session, job, operations):
            job.state = 'unknown' if any(op.status == 'unknown' for op in operations) else 'pending'
        job.version += 1
    if event.event_type == 'contact.lookup':
        from ..services.worker_execution import outcome
        event.state, event.lease_owner, event.lease_expires_at = 'done', None, None
        execution = active_execution.get()
        if execution is not None and hasattr(execution, 'finish'):
            if any(op.status in {'submitting', 'accepted', 'pending', 'unknown'} for op in operations):
                execution.finish(outcome('reconcile', 'PROVIDER_UNKNOWN'))
            else:
                execution.finish(outcome('blocked', 'ACTOR_CHANGED'))
    return True
