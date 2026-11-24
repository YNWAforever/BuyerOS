"""Project-scoped endpoints mounted by the entitled local campaign pilot."""
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request
from sqlalchemy import text

from ...services import campaign_dispatch, email_campaigns as campaigns
from ...services.conversation_access import load as load_thread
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
