"""Project reply inbox for the fictional provider and its sales handoffs."""
from uuid import UUID, uuid4

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import select, text

from ..api.deps import permitted_roles
from ..api.errors import ApiError
from ..db.buyers import Company
from ..db.commercial import CommercialAccount, CommercialOpportunity
from ..db.models import Membership, User
from . import commercial_service as commercial
from .membership_directory import eligible_owner_predicate, member_display_name
from .project_access import allowed_project, unit_access_enabled


class ProviderReply(BaseModel):
    model_config = ConfigDict(extra='forbid')
    event_id: str = Field(min_length=1, max_length=200)
    request_id: UUID
    received_at: AwareDatetime
    sender: str = Field(min_length=1, max_length=320)
    subject: str = Field(max_length=500)
    body: str = Field(min_length=1, max_length=16000)


class Assignment(BaseModel):
    model_config = ConfigDict(extra='forbid')
    owner_id: UUID
    account_id: UUID
    opportunity_id: UUID | None = None


async def receive(session, workspace, project, connection, event: ProviderReply):
    """The fixture selects the trusted connection independently of the provider payload."""
    params = {**event.model_dump(), 'ws': workspace, 'project': project, 'connection': connection, 'id': uuid4()}
    accepted = await session.scalar(text('SELECT 1 FROM campaign_pilot.receipts WHERE workspace_id=:ws AND '
        'project_id=:project AND connection_id=:connection AND request_id=:request_id'), params)
    if not accepted:
        raise ApiError(409, 'ORIGINAL_MESSAGE_UNAVAILABLE', 'Reconcile the original message on this connection first', retryable=True)
    await session.execute(text('INSERT INTO campaign_pilot.replies '
        '(id,workspace_id,project_id,connection_id,request_id,event_id,received_at,sender,subject,body) '
        'VALUES (:id,:ws,:project,:connection,:request_id,:event_id,:received_at,:sender,:subject,:body) '
        'ON CONFLICT (connection_id,event_id) DO NOTHING'), params)
    saved = (await session.execute(text('SELECT id,request_id,event_id,received_at,sender,subject,body FROM campaign_pilot.replies '
        'WHERE workspace_id=:ws AND project_id=:project AND connection_id=:connection AND event_id=:event_id'), params)).mappings().one()
    if any(saved[key] != value for key, value in event.model_dump().items()):
        raise ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This provider event already identifies a different reply')
    return saved['id']


REPLY_FROM = '''FROM campaign_pilot.replies r
    LEFT JOIN campaign_pilot.reply_assignments a ON a.reply_id=r.id
    LEFT JOIN memberships m ON m.workspace_id=a.workspace_id AND m.id=a.owner_id'''
SCOPE = 'r.workspace_id=:ws AND r.project_id=:project'


async def inbox(session, params, actor, mine, offset, limit):
    where = f'WHERE {SCOPE}' + (' AND m.user_id=:actor' if mine else '')
    rows = (await session.execute(text(f'''SELECT r.id,r.sender,r.subject,r.received_at,a.owner_id,a.accepted_at
        {REPLY_FROM} {where} ORDER BY r.received_at DESC,r.id LIMIT :limit OFFSET :offset'''),
        {**params, 'actor': actor, 'offset': offset, 'limit': limit + 1})).mappings().all()
    return {'items': [dict(row) for row in rows[:limit]], 'more': len(rows) > limit}


async def detail(session, params):
    row = (await session.execute(text(f'''SELECT r.id,r.request_id,r.event_id,r.connection_id,r.sender,r.subject,r.body,r.received_at,
        d.campaign_id,d.revision,d.recipient_id,h.snapshot,a.owner_id,a.account_id,a.opportunity_id,a.assigned_by,a.assigned_at,
        a.accepted_by,a.accepted_at,m.user_id AS owner_user_id,u.display_name AS owner_name,o.name AS opportunity_name
        {REPLY_FROM} LEFT JOIN users u ON u.id=m.user_id
        LEFT JOIN commercial_opportunities o ON o.workspace_id=a.workspace_id AND o.project_id=a.project_id AND o.id=a.opportunity_id
        JOIN campaign_pilot.deliveries d ON (r.workspace_id,r.project_id,r.connection_id,r.request_id)=
            (d.workspace_id,d.project_id,d.connection_id,d.request_id)
        JOIN campaign_pilot.history h ON (h.workspace_id,h.project_id,h.campaign_id,h.version)=(d.workspace_id,d.project_id,d.campaign_id,d.revision)
        WHERE {SCOPE} AND r.id=:reply'''), params)).mappings().one_or_none()
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'reply not found')
    result = dict(row)
    snapshot = result.pop('snapshot')
    recipient = next(r for r in snapshot['recipients'] if r['id'] == str(row['recipient_id']))
    result['original'] = {'sender': snapshot['sender']['email'], 'recipient': recipient['email'],
                          'subject': recipient['subject'], 'body': recipient['body']}
    result['source_account_id'] = recipient.get('account_id')
    account = row['account_id'] or result['source_account_id']
    if account:
        result['account_name'] = await session.scalar(project_accounts(params).where(CommercialAccount.id == account).with_only_columns(Company.display_name))
    if row['owner_id']:
        result['owner_name'] = member_display_name(row['owner_name'], row['owner_user_id'])
    return result


def sales_owners(params):
    query = select(Membership.id, Membership.user_id, User.display_name).join(User, User.id == Membership.user_id).where(
        eligible_owner_predicate(params['ws']), Membership.roles.overlap(list(permitted_roles('updateCommercialOpportunity'))))
    if unit_access_enabled(params['ws']):
        query = query.where(allowed_project(params['ws'], params['project'], Membership.user_id))
    return query


def project_accounts(params):
    return commercial.account_records(params['ws'], params['project']).with_only_columns(CommercialAccount.id, Company.display_name)


async def assignment_options(session, params, reply, selected_account):
    pinned = reply['source_account_id']
    owners = (await session.execute(sales_owners(params).order_by(User.display_name, Membership.id))).all()
    accounts = project_accounts(params)
    if pinned:
        accounts = accounts.where(CommercialAccount.id == UUID(pinned))
    account_rows = (await session.execute(accounts.order_by(Company.display_name, CommercialAccount.id))).all()
    account_id = UUID(pinned) if pinned else selected_account
    opportunities = []
    if account_id:
        query = select(CommercialOpportunity.id, CommercialOpportunity.name).where(CommercialOpportunity.workspace_id == params['ws'],
            CommercialOpportunity.project_id == params['project'], CommercialOpportunity.account_id == account_id)
        opportunities = [dict(r) for r in (await session.execute(query.order_by(CommercialOpportunity.name, CommercialOpportunity.id))).mappings()]
    return {'owners': [{'id': m.id, 'name': member_display_name(m.display_name, m.user_id)} for m in owners],
            'accounts': [{'id': row.id, 'name': row.display_name} for row in account_rows],
            'opportunities': opportunities}


async def assign(session, params, actor, command):
    reply = await detail(session, params)
    target = command.model_dump()
    if reply['owner_id']:
        if all(reply[key] == val for key, val in target.items()):
            return reply
        raise ApiError(409, 'ALREADY_ASSIGNED', 'This reply already has a sales handoff')
    if reply['source_account_id'] and reply['source_account_id'] != str(command.account_id):
        raise ApiError(422, 'INVALID_REQUEST', 'Use the account pinned to the original message')
    await commercial.require_account(session, params['ws'], params['project'], command.account_id)
    if command.opportunity_id:
        await commercial.load_opportunity(session, params['ws'], params['project'], command.account_id, command.opportunity_id)
    if not await session.scalar(sales_owners(params).where(Membership.id == command.owner_id).with_for_update(read=True, of=Membership)):
        raise ApiError(422, 'INVALID_REQUEST', 'Choose an active sales owner with project access')
    await session.execute(text('INSERT INTO campaign_pilot.reply_assignments '
        '(workspace_id,project_id,reply_id,owner_id,account_id,opportunity_id,assigned_by) '
        'VALUES (:ws,:project,:reply,:owner_id,:account_id,:opportunity_id,:actor) ON CONFLICT (reply_id) DO NOTHING'),
        {**params, **target, 'actor': actor})
    saved = await detail(session, params)
    if any(saved[key] != val for key, val in target.items()):
        raise ApiError(409, 'ALREADY_ASSIGNED', 'This reply already has a sales handoff')
    return saved


async def accept(session, params, actor):
    reply = await detail(session, params)
    if reply['owner_user_id'] != actor:
        raise ApiError(403, 'PERMISSION_DENIED', 'Only the assigned sales owner can accept this reply')
    await session.execute(text('UPDATE campaign_pilot.reply_assignments SET accepted_at=clock_timestamp(),accepted_by=:actor '
        'WHERE workspace_id=:ws AND project_id=:project AND reply_id=:reply AND accepted_at IS NULL'), {**params, 'actor': actor})
    return await detail(session, params)
