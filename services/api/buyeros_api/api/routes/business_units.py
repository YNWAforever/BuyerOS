"""Workspace administration for proposed business-unit scopes."""
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request, Response

from ...services import business_units as units
from ...services.membership_admin import lock_membership_admin, require_workspace_admin
from ..auth import Principal, get_principal
from ..business_unit_schemas import (
    BusinessUnitCreate, BusinessUnitPage, BusinessUnitView, PlannedGrantInput, PlannedGrantPage, PlannedGrantView,
    ProjectUnitReviewInput, ProjectUnitReviewPage, ProjectUnitReviewView,
)
from ..deps import tenant_scoped
from ..errors import envelope
from ..idempotency import begin_idempotency, complete_idempotency
from ..lead_schemas import LeadEnvelope

router = APIRouter(prefix='/v1/workspaces/{workspace_id}', tags=['business-units'])
UNITS = '/business-units'
GRANTS = UNITS + '/{unit_id}/planned-grants'
REVIEWS = '/projects/{project_id}/business-unit-reviews'


@asynccontextmanager
async def admin_write(principal, workspace_id):
    async with tenant_scoped(workspace_id) as session:
        await require_workspace_admin(session, principal, workspace_id)
        await lock_membership_admin(session, workspace_id)
        member = await require_workspace_admin(session, principal, workspace_id, rate_admission=False)
        yield session, member['user_id']


@router.get(UNITS, operation_id='listBusinessUnits', response_model=LeadEnvelope[BusinessUnitPage])
async def list_business_units(workspace_id: UUID, request: Request, response: Response,
                              principal: Principal = Depends(get_principal), offset: int = Query(0, ge=0),
                              limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        await require_workspace_admin(session, principal, workspace_id)
        data = await units.list_units(session, workspace_id, offset, limit)
    response.headers['Cache-Control'] = 'private, no-store'
    return envelope(data, request.state.request_id)


@router.post(UNITS, operation_id='createBusinessUnit', status_code=201, response_model=LeadEnvelope[BusinessUnitView])
async def create_business_unit(workspace_id: UUID, payload: BusinessUnitCreate, request: Request,
                               principal: Principal = Depends(get_principal), idempotency_key: str = Header(alias='Idempotency-Key')):
    async with admin_write(principal, workspace_id) as (session, actor):
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='createBusinessUnit', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'workspace_id': str(workspace_id)})
        if record.replay:
            data = record.response['data']
        else:
            data = await units.create_unit(session, workspace_id, actor, payload)
            complete_idempotency(record, data['id'], response={'http_status': 201, 'data': data})
    return envelope(data, request.state.request_id)


@router.get(GRANTS, operation_id='listPlannedBusinessUnitGrants', response_model=LeadEnvelope[PlannedGrantPage])
async def list_business_unit_grants(workspace_id: UUID, unit_id: UUID, request: Request, response: Response,
                                    principal: Principal = Depends(get_principal), offset: int = Query(0, ge=0),
                                    limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        await require_workspace_admin(session, principal, workspace_id)
        data = await units.list_grants(session, workspace_id, unit_id, offset, limit)
    response.headers['Cache-Control'] = 'private, no-store'
    return envelope(data, request.state.request_id)


@router.put(GRANTS + '/{membership_id}', operation_id='reviewPlannedBusinessUnitGrant', status_code=201,
            response_model=LeadEnvelope[PlannedGrantView])
async def review_business_unit_grant(workspace_id: UUID, unit_id: UUID, membership_id: UUID, payload: PlannedGrantInput,
                                     request: Request, principal: Principal = Depends(get_principal),
                                     idempotency_key: str = Header(alias='Idempotency-Key')):
    async with admin_write(principal, workspace_id) as (session, actor):
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='reviewPlannedBusinessUnitGrant', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'unit_id': str(unit_id), 'membership_id': str(membership_id)})
        if record.replay:
            data = record.response['data']
        else:
            data = await units.review_grant(session, workspace_id, unit_id, membership_id, actor, payload)
            complete_idempotency(record, data['id'], response={'http_status': 201, 'data': data})
    return envelope(data, request.state.request_id)


@router.get(REVIEWS, operation_id='listProjectBusinessUnitReviews', response_model=LeadEnvelope[ProjectUnitReviewPage])
async def list_project_business_unit_reviews(workspace_id: UUID, project_id: UUID, request: Request, response: Response,
                                             principal: Principal = Depends(get_principal), offset: int = Query(0, ge=0),
                                             limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        await require_workspace_admin(session, principal, workspace_id)
        data = await units.list_project_reviews(session, workspace_id, project_id, offset, limit)
    response.headers['Cache-Control'] = 'private, no-store'
    return envelope(data, request.state.request_id)


@router.post(REVIEWS, operation_id='reviewProjectBusinessUnit', status_code=201, response_model=LeadEnvelope[ProjectUnitReviewView])
async def review_project_business_unit(workspace_id: UUID, project_id: UUID, payload: ProjectUnitReviewInput,
                                       request: Request, principal: Principal = Depends(get_principal),
                                       idempotency_key: str = Header(alias='Idempotency-Key')):
    async with admin_write(principal, workspace_id) as (session, actor):
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='reviewProjectBusinessUnit', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'project_id': str(project_id)})
        if record.replay:
            data = record.response['data']
        else:
            data = await units.review_project_unit(session, workspace_id, project_id, actor, payload)
            complete_idempotency(record, data['id'], response={'http_status': 201, 'data': data})
    return envelope(data, request.state.request_id)
