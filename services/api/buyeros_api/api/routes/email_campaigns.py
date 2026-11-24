"""Project-scoped endpoints mounted by the entitled local campaign pilot."""
from datetime import date, datetime, time
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, Query, Request
from sqlalchemy import text

from ...services import campaign_dispatch, campaign_replies as replies, email_campaigns as campaigns
from ...services.conversation_access import load as load_thread
from ...services.project_access import lock_unit_access
from ..auth import Principal, get_principal
from ..deps import tenant_scoped
from ..errors import ApiError, envelope
from ..idempotency import begin_idempotency, complete_idempotency
from .commercial import authorize

router = APIRouter(prefix='/v1/workspaces/{workspace_id}/projects/{project_id}/email-campaigns', tags=['email-campaigns'])


def require_pilot(request, workspace_id, project_id):
    if (workspace_id, project_id) not in getattr(request.app.state, 'campaign_projects', ()):
        raise ApiError(404, 'NOT_FOUND', 'campaign library unavailable')
    return {'ws': workspace_id, 'project': project_id}


@router.get('')
async def library(workspace_id: UUID, project_id: UUID, request: Request, principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listDrafts')
        catalog = await campaigns.catalog(session, params)
        items = (await session.execute(text('SELECT DISTINCT ON (h.campaign_id) h.campaign_id AS id,h.version,h.state,'
            "r.snapshot->'draft'->>'subject' AS subject FROM campaign_pilot.history h JOIN campaign_pilot.history r "
            'ON (r.workspace_id,r.project_id,r.campaign_id,r.version)=(h.workspace_id,h.project_id,h.campaign_id,h.revision) '
            'WHERE h.workspace_id=:ws AND h.project_id=:project ORDER BY h.campaign_id,h.version DESC'), params)).mappings().all()
        sources = await campaigns.preparation_sources(session, workspace_id, project_id, principal)
        data = {key: catalog[key] for key in ('audiences', 'templates', 'senders')}
        settings = await campaign_dispatch.config(session, params)
        data.update(items=[dict(item) for item in items], preparations=sources, dispatch_enabled=False,
                    simulated_dispatch=settings is not None, simulation_paused=settings['paused'] if settings else False)
    return envelope(data, request.state.request_id)


@router.get('/overview')
async def marketing_overview(workspace_id: UUID, project_id: UUID, request: Request,
                             start: date | None = None, end: date | None = None, principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    zone = ZoneInfo('Asia/Singapore')
    if start is None and end is None:
        today = datetime.now(zone).date()
        start = today.replace(day=1)
        end = date(today.year + (today.month == 12), today.month % 12 + 1, 1)
    if start is None or end is None or not 0 < (end-start).days <= 366:
        raise ApiError(422, 'INVALID_REQUEST', 'Choose a reporting period of up to 366 days.')
    params.update(start=datetime.combine(start,time.min,zone), end=datetime.combine(end,time.min,zone))
    async with tenant_scoped(workspace_id) as session:
        await lock_unit_access(session, workspace_id)
        await authorize(session, principal, workspace_id, project_id, 'getDraft')
        row = (await session.execute(text('''SELECT count(*) AS scheduled,
            count(*) FILTER (WHERE d.state='accepted') AS accepted,
            count(*) FILTER (WHERE d.state='suppressed') AS suppressed,
            count(*) FILTER (WHERE d.state='unknown') AS awaiting_receipt,
            count(*) FILTER (WHERE d.state='prepared') AS pending,
            count(*) FILTER (WHERE d.state='accepted' AND EXISTS (
                SELECT 1 FROM campaign_pilot.replies r WHERE (r.workspace_id,r.project_id,r.connection_id,r.request_id)=
                    (d.workspace_id,d.project_id,d.connection_id,d.request_id)
            )) AS replied FROM campaign_pilot.deliveries d
            WHERE d.workspace_id=:ws AND d.project_id=:project AND d.due_at>=:start AND d.due_at<:end'''), params)).mappings().one()
        data = {'period':{'start':start,'end':end}, 'zone':str(zone), 'as_of':datetime.now(zone), **row}
    return envelope(data, request.state.request_id)


@router.get('/reply-inbox')
async def reply_inbox(workspace_id: UUID, project_id: UUID, request: Request, mine: bool = False,
                      offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100), principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'getDraft')
        result = await replies.inbox(session, params, actor, mine, offset, limit)
    return envelope(result, request.state.request_id)


@router.get('/reply-inbox/{reply_id}')
async def original_reply(workspace_id: UUID, project_id: UUID, reply_id: UUID, request: Request,
                         principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'getDraft')
        result = await replies.detail(session, {**params, 'reply': reply_id})
        result['mine'] = result['owner_user_id'] == actor
    return envelope(result, request.state.request_id)


@router.get('/reply-inbox/{reply_id}/options')
async def reply_options(workspace_id: UUID, project_id: UUID, reply_id: UUID, request: Request,
                        account_id: UUID | None = None, principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'editDraft')
        reply = await replies.detail(session, {**params, 'reply': reply_id})
        result = await replies.assignment_options(session, params, reply, account_id)
    return envelope(result, request.state.request_id)


@router.put('/reply-inbox/{reply_id}/assignment')
async def assign_reply(workspace_id: UUID, project_id: UUID, reply_id: UUID, command: replies.Assignment,
                       request: Request, principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'editDraft', write=True)
        result = await replies.assign(session, {**params, 'reply': reply_id}, actor, command)
    return envelope({'id': result['id']}, request.state.request_id)


@router.put('/reply-inbox/{reply_id}/acceptance')
async def accept_reply(workspace_id: UUID, project_id: UUID, reply_id: UUID, request: Request,
                       principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'updateCommercialOpportunity', write=True)
        result = await replies.accept(session, {**params, 'reply': reply_id}, actor)
    return envelope({'id': result['id']}, request.state.request_id)


@router.get('/{campaign_id}')
async def detail(workspace_id: UUID, project_id: UUID, campaign_id: UUID, request: Request,
                 principal: Principal = Depends(get_principal)):
    params = require_pilot(request, workspace_id, project_id)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'getDraft')
        rows = await campaigns.history(session, {**params, 'campaign': campaign_id})
        if not rows:
            raise ApiError(404, 'NOT_FOUND', 'campaign not found')
        for row in rows:
            source = (row['snapshot'] or {}).get('source')
            if source and source['origin']:
                try:
                    await load_thread(session, workspace_id, project_id, UUID(source['origin']['discussion_id']), actor)
                except ApiError as exc:
                    if exc.status_code != 404:
                        raise
                    source['origin'] = None
        deliveries = await campaign_dispatch.deliveries(session, {**params, 'campaign': campaign_id})
    return envelope({'id': campaign_id, 'history': rows, 'deliveries': deliveries}, request.state.request_id)


@router.post('/{campaign_id}')
async def save(workspace_id: UUID, project_id: UUID, campaign_id: UUID, command: campaigns.CampaignChange,
               request: Request, principal: Principal = Depends(get_principal), key: str = Header(alias='Idempotency-Key')):
    params = require_pilot(request, workspace_id, project_id)
    permission = {'approve': 'approveDraft', 'schedule': 'admitDraftDelivery'}.get(command.action, 'editDraft')
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, permission, write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor, operation_id='changeEmailCampaign',
            key=key, target={'project': str(project_id), 'campaign': str(campaign_id)}, body=command.model_dump(mode='json'))
        if record.replay:
            data = record.record.response
        else:
            data = await campaigns.change(session, {**params, 'campaign': campaign_id}, actor, principal, command)
            complete_idempotency(record, str(campaign_id), response=data)
    return envelope(data, request.state.request_id)
