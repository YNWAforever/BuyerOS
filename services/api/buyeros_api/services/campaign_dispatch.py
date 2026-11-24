"""Scheduling and delivery receipts for the local, fictional campaign provider."""
from datetime import datetime
from uuid import UUID, uuid5

from sqlalchemy import select, text

from ..api.deps import permission_for_roles
from ..api.errors import ApiError
from ..db.models import Membership
from ..db.session import tenant_session
from ..providers.delivery import validate_delivery_status
from . import email_campaigns as campaigns
from .commercial_service import require_project
from .project_access import lock_unit_access, project_access_allowed, unit_access_fixture


async def config(session, params):
    row = await session.execute(text('SELECT connection_id, sender, purpose, paused FROM campaign_pilot.dispatch_config '
                                     f'WHERE {campaigns.SCOPE}'), params)
    return row.mappings().one_or_none()


async def schedule(session, params, snapshot, revision):
    settings = await config(session, params)
    if settings is None or settings['sender'] != snapshot['sender']:
        raise ApiError(409, 'SENDER_UNAVAILABLE', 'The fictional provider and approved sender must be selected')
    for contact in snapshot['recipients']:
        if contact['exclusion'] is not None:
            continue
        # Namespacing by the scoped connection also distinguishes identical campaign IDs in different projects.
        request_id = uuid5(settings['connection_id'], f"{params['campaign']}/{revision}/{contact['id']}")
        await session.execute(text('INSERT INTO campaign_pilot.deliveries '
            '(workspace_id,project_id,campaign_id,revision,recipient_id,request_id,connection_id,due_at,state) '
            "VALUES (:ws,:project,:campaign,:revision,:recipient,:request,:connection,:due,'prepared')"),
            {**params, 'revision': revision, 'recipient': contact['id'], 'request': request_id,
             'connection': settings['connection_id'], 'due': datetime.fromisoformat(snapshot['send_at'])})


async def deliveries(session, params):
    result = await session.execute(text('SELECT d.revision, d.recipient_id, d.request_id, d.state, d.reason, r.event_id '
        'FROM campaign_pilot.deliveries d LEFT JOIN campaign_pilot.receipts r USING (workspace_id,project_id,connection_id,request_id) '
        'WHERE d.workspace_id=:ws AND d.project_id=:project AND d.campaign_id=:campaign ORDER BY d.revision,d.recipient_id'), params)
    return [dict(row) for row in result.mappings()]


async def record_receipt(session, row, connection, receipt):
    if connection != row['connection_id']:
        raise ValueError('Receipt belongs to a different provider connection')
    validate_delivery_status(receipt, provider_ref=str(row['request_id']))
    if receipt.state != 'accepted' or not receipt.event_id:
        raise ValueError('Fictional acceptance receipt required')
    params = {**row, 'event': receipt.event_id}
    await session.execute(text('INSERT INTO campaign_pilot.receipts (workspace_id,project_id,connection_id,request_id,event_id) '
        'VALUES (:workspace_id,:project_id,:connection_id,:request_id,:event) ON CONFLICT (connection_id,event_id) DO NOTHING'), params)
    original = await session.scalar(text('SELECT request_id FROM campaign_pilot.receipts WHERE connection_id=:connection_id '
                                          'AND event_id=:event AND workspace_id=:workspace_id AND project_id=:project_id'), params)
    if original != row['request_id']:
        raise ValueError('Receipt event was already bound to a different request')
    await update_state(session, row, 'accepted')


async def update_state(session, row, state, reason=None):
    await session.execute(text('UPDATE campaign_pilot.deliveries SET state=:new_state, reason=:reason '
        'WHERE workspace_id=:workspace_id AND project_id=:project_id AND request_id=:request_id'),
        {**row, 'new_state': state, 'reason': reason})


async def dispatch_reason(session, params, row, history, settings, library, project_active):
    head = history[0]
    if head['state'] != 'scheduled' or head['revision'] != row['revision']:
        return 'revision_changed'
    approval = next(entry for entry in history if entry['revision'] == row['revision'] and entry['state'] == 'approved')
    if not project_active:
        return 'authorization_revoked'
    for actor, permission in ((head['actor_id'], 'admitDraftDelivery'), (approval['actor_id'], 'approveDraft')):
        roles = await session.scalar(select(Membership.roles).where(Membership.workspace_id == params['ws'],
            Membership.user_id == actor, Membership.active.is_(True)))
        if not permission_for_roles(roles or [], permission) or not await project_access_allowed(
            session, params['ws'], params['project'], actor
        ):
            return 'authorization_revoked'
    snapshot = next(entry['snapshot'] for entry in history if entry['version'] == row['revision'])
    sender = snapshot['sender']
    if sender != settings['sender'] or sender not in library['senders']:
        return 'sender_changed'
    recipient = next(r for r in snapshot['recipients'] if UUID(r['id']) == row['recipient_id'])
    contact = next((c for c in library['contacts'] if c['id'] == recipient['id']), None)
    if not contact or contact['email'] != recipient['email']:
        return 'recipient_changed'
    if contact.get('purpose') != settings['purpose'] or recipient.get('purpose') != settings['purpose']:
        return 'purpose_changed'
    return campaigns.exclusion(contact)


async def process_recipient(engine, provider, target, workspace, project):
    params = {'ws': workspace, 'project': project, 'campaign': target['campaign_id'], 'request': target['request_id']}
    async with tenant_session(engine, workspace) as session:
        await lock_unit_access(session, workspace)
        try:
            await require_project(session, workspace, project, write=True)
            project_active = True
        except ApiError as exc:
            if exc.code != 'INVALID_STATE':
                raise
            project_active = False
        await campaigns.lock_campaign(session, params)
        await session.execute(text('SELECT pg_advisory_xact_lock_shared(hashtextextended(:key,0))'),
                              {'key': f'campaign-inputs:{workspace}:{project}'})
        row = (await session.execute(text('SELECT * FROM campaign_pilot.deliveries WHERE request_id=:request '
            f'AND {campaigns.SCOPE} FOR UPDATE'), params)).mappings().one()
        if row['state'] not in ('prepared', 'unknown'):
            return row['state']
        settings = await config(session, params)
        if not settings or settings['connection_id'] != provider.connection_id or row['connection_id'] != provider.connection_id:
            raise ValueError('Fictional provider differs from the selected connection')
        # Lookup first, even after a pause, revocation or edit. A previous provider commit may outlive a local rollback.
        receipt = await provider.lookup(row['request_id'])
        if receipt:
            await record_receipt(session, row, provider.connection_id, receipt)
            return 'accepted'
        if row['state'] == 'unknown' or settings['paused']:
            return 'unknown' if row['state'] == 'unknown' else 'paused'
        history = await campaigns.history(session, params)
        library = await campaigns.catalog(session, params)
        reason = await dispatch_reason(session, params, row, history, settings, library, project_active)
        if reason:
            await update_state(session, row, 'suppressed', reason)
            return 'suppressed'
        snapshot = next(entry['snapshot'] for entry in history if entry['version'] == row['revision'])
        contact = next(c for c in snapshot['recipients'] if UUID(c['id']) == row['recipient_id'])
        receipt = await provider.submit(row['request_id'], {'from': snapshot['sender']['email'], 'to': contact['email'],
                                                           'subject': contact['subject'], 'body': contact['body']})
        if receipt:
            await record_receipt(session, row, provider.connection_id, receipt)
            return 'accepted'
        await update_state(session, row, 'unknown')
        return 'unknown'


async def process_due(engine, provider, workspace, project, now):
    """One staff-triggered pass over the due deliveries of an entitled project."""
    token = unit_access_fixture.set(workspace)
    try:
        async with tenant_session(engine, workspace, read_only=True) as session:
            targets = (await session.execute(text('SELECT request_id,campaign_id FROM campaign_pilot.deliveries '
                f"WHERE {campaigns.SCOPE} AND due_at<=:now AND state IN ('prepared','unknown') ORDER BY due_at,request_id"),
                {'ws': workspace, 'project': project, 'now': now})).mappings().all()
        return [await process_recipient(engine, provider, target, workspace, project) for target in targets]
    finally:
        unit_access_fixture.reset(token)
