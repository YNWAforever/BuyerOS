"""Local CRM evidence and append-only account match reviews."""
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import bindparam

from ...services.confirm_service import request_fingerprint
from ...services import crm_handoffs as handoffs
from ...services.project_access import lock_unit_access, unit_access_enabled
from ..auth import Principal, get_principal
from ..deps import tenant_scoped
from ..errors import ApiError, envelope
from ..idempotency import begin_idempotency, complete_idempotency
from .commercial import authorize

router = APIRouter(prefix='/v1/workspaces/{workspace_id}/projects/{project_id}/commercial/accounts/{account_id}/crm-match',
                   include_in_schema=False)
SCOPE = 'workspace_id=:ws AND unit_id=:unit AND connection_id=:connection'
ACCOUNT = f'{SCOPE} AND project_id=:project AND account_id=:account'
EVIDENCE = 'external_id,revision,source_at,legal_name,registry_id,country,domain'


class MatchReview(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    external_id: str = Field(min_length=1, max_length=200)
    source_revision: int = Field(gt=0)
    local_digest: str = Field(pattern=r'^sha256:[a-f0-9]{64}$')
    expected_version: int = Field(ge=0)
    reason: str = Field(min_length=3, max_length=1000)


def pilot_scope(request, workspace, project, account):
    connection = getattr(request.app.state, 'crm_matching_projects', {}).get((workspace, project))
    if not connection or not unit_access_enabled(workspace):
        raise ApiError(404, 'NOT_FOUND', 'CRM matching unavailable')
    unit_id, connection_id = connection
    return {'ws': workspace, 'project': project, 'account': account, 'unit': unit_id, 'connection': connection_id}


async def account_evidence(session, params):
    if await handoffs.current_unit(session, params) != params['unit']:
        raise ApiError(404, 'NOT_FOUND', 'CRM matching unavailable')
    return await handoffs.account_evidence(session, params)


async def candidates(session, params, local, *, offset=0, external_id=None):
    chosen = 'AND external_id=:external_id' if external_id is not None else ''
    rows = await session.execute(text(f'''WITH latest AS (
        SELECT DISTINCT ON (external_id) {EVIDENCE} FROM crm_pilot.company_snapshots
        WHERE {SCOPE} AND record_type='company' {chosen} ORDER BY external_id,revision DESC
    ) SELECT {EVIDENCE} FROM latest
      WHERE lower(legal_name)=lower(:legal_name) OR registry_id=:registry_id OR lower(domain)=lower(:domain)
      ORDER BY external_id LIMIT 21 OFFSET :offset'''), {**params, **local, 'offset': offset, 'external_id': external_id})
    return [dict(row) for row in rows.mappings()]


async def reviews(session, params, *, version=None, offset=0):
    exact = 'AND r.version=:version' if version is not None else ''
    rows = await session.execute(text(f'''SELECT r.version,r.reviewed_by,r.reviewed_at,r.reason,r.local_evidence,
        jsonb_build_object('external_id',s.external_id,'revision',s.revision,'source_at',s.source_at,
            'legal_name',s.legal_name,'registry_id',s.registry_id,'country',s.country,'domain',s.domain) AS source
      FROM (SELECT * FROM crm_pilot.match_reviews WHERE {ACCOUNT}) r
      JOIN crm_pilot.company_snapshots s USING (workspace_id,unit_id,connection_id,record_type,external_id)
      WHERE s.revision=r.source_revision {exact} ORDER BY r.version DESC LIMIT 21 OFFSET :offset'''),
      {**params, 'version': version, 'offset': offset})
    return [dict(row) for row in rows.mappings()]


@router.get('')
async def read_match(workspace_id: UUID, project_id: UUID, account_id: UUID, request: Request,
                     principal: Principal = Depends(get_principal), offset: int = Query(0, ge=0),
                     history_offset: int = Query(0, ge=0)):
    async with tenant_scoped(workspace_id) as session:
        await lock_unit_access(session, workspace_id)
        await authorize(session, principal, workspace_id, project_id, 'listCommercialAccounts')
        params = pilot_scope(request, workspace_id, project_id, account_id)
        local = await account_evidence(session, params)
        label = await session.scalar(text('SELECT label FROM crm_pilot.connections WHERE workspace_id=:ws AND unit_id=:unit AND id=:connection'), params)
        options = await candidates(session, params, local, offset=offset)
        history = await reviews(session, params, offset=history_offset)
        current = await reviews(session, params) if history_offset else history
        data = {'connection': label, 'local': local, 'local_digest': request_fingerprint(local),
                'candidates': options[:20], 'more_candidates': len(options) > 20,
                'history': history[:20], 'more_history': len(history) > 20, 'current_version': current[0]['version'] if current else 0}
    return envelope(data, request.state.request_id)


@router.post('', status_code=201)
async def review_match(workspace_id: UUID, project_id: UUID, account_id: UUID, command: MatchReview, request: Request,
                       principal: Principal = Depends(get_principal), key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'linkCommercialProspect', write=True)
        params = pilot_scope(request, workspace_id, project_id, account_id)
        local = await account_evidence(session, params)
        target = {name: str(value) for name, value in params.items()}
        intent = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='reviewFixtureCrmMatch', key=key, body=command.model_dump(mode='json'), target=target)
        if intent.replay:
            version = int(intent.record.resource_id)
        else:
            # Serialize matching within the scoped connection so a CRM identity cannot be linked to two local accounts.
            await handoffs.lock_connection(session, params)
            previous = await session.scalar(text(f'SELECT max(version) FROM crm_pilot.match_reviews WHERE {ACCOUNT}'), params) or 0
            if previous != command.expected_version:
                raise ApiError(412, 'STALE_REVISION', 'The match review changed. Reopen the latest comparison.')
            if request_fingerprint(local) != command.local_digest:
                raise ApiError(412, 'STALE_REVISION', 'The local account evidence has changed.')
            found = await candidates(session, params, local, external_id=command.external_id)
            if not found or found[0]['revision'] != command.source_revision:
                raise ApiError(412, 'STALE_REVISION', 'The candidate is unavailable or its evidence has changed.')
            occupied = await session.scalar(text(f'''SELECT 1 FROM (
                SELECT DISTINCT ON (project_id,account_id) account_id,record_type,external_id FROM crm_pilot.match_reviews
                WHERE {SCOPE} ORDER BY project_id,account_id,version DESC
            ) matches WHERE record_type='company' AND external_id=:external_id AND account_id<>:account LIMIT 1'''),
            {**params, 'external_id': command.external_id})
            if occupied:
                raise ApiError(409, 'CRM_MATCH_CONFLICT', 'The CRM company is already linked to another local account.')
            version = previous + 1
            await session.execute(text('''INSERT INTO crm_pilot.match_reviews
                (workspace_id,project_id,account_id,unit_id,connection_id,record_type,external_id,source_revision,version,reviewed_by,reason,local_evidence)
                VALUES (:ws,:project,:account,:unit,:connection,'company',:external_id,:source_revision,:version,:actor,:reason,:local)''')
                .bindparams(bindparam('local', type_=JSONB)),
                {**params, **command.model_dump(), 'version': version, 'actor': actor, 'local': local})
            complete_idempotency(intent, str(version))
        [result] = await reviews(session, params, version=version)
    return envelope(result, request.state.request_id)


class HandoffReview(BaseModel):
    model_config = ConfigDict(extra='forbid')
    digest: str = Field(pattern=r'^sha256:[a-f0-9]{64}$')
    link_id: str | None = Field(None, min_length=1, max_length=200)


@router.get('/opportunities/{opportunity_id}/handoff')
async def read_handoff(workspace_id: UUID, project_id: UUID, account_id: UUID, opportunity_id: UUID, request: Request,
                       principal: Principal = Depends(get_principal), link_id: str | None = Query(None, min_length=1, max_length=200)):
    async with tenant_scoped(workspace_id) as session:
        await lock_unit_access(session, workspace_id)
        await authorize(session, principal, workspace_id, project_id, 'listCommercialOpportunities')
        params = {**pilot_scope(request, workspace_id, project_id, account_id), 'opportunity': opportunity_id}
        source = await handoffs.opportunity(session, params)
        result = await handoffs.preview(session, params, source, link_id)
        result['handoff'] = await handoffs.request_row(session, params)
    return envelope(result, request.state.request_id)


@router.post('/opportunities/{opportunity_id}/handoff', status_code=201)
async def approve_handoff(workspace_id: UUID, project_id: UUID, account_id: UUID, opportunity_id: UUID,
                          command: HandoffReview, request: Request, key: str = Header(alias='Idempotency-Key'),
                          principal: Principal = Depends(get_principal)):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, handoffs.REVIEW_PERMISSION, write=True)
        params = {**pilot_scope(request, workspace_id, project_id, account_id), 'opportunity': opportunity_id}
        if await handoffs.current_unit(session, params) != params['unit']:
            raise ApiError(404, 'NOT_FOUND', 'CRM handoff unavailable')
        intent = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='approveFixtureCrmHandoff', key=key, body=command.model_dump(mode='json'),
            target={name: str(value) for name, value in params.items()})
        if intent.replay:
            result = await handoffs.request_row(session, params, request_id=UUID(intent.record.resource_id))
        else:
            result = await handoffs.queue(session, params, actor, command)
            complete_idempotency(intent, str(result['request_id']))
    return envelope(result, request.state.request_id)
