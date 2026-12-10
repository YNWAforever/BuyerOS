"""Project-scoped entry points for local commercial records."""
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request, Response

from ...services import accepted_deals as deals, commercial_service as commercial, market_plan_progress as progress
from ...services import market_plan_service as plans, plan_account_service as participation, synthetic_trials as trials
from ...services.project_access import require_project_access
from ..auth import Principal, get_principal
from ..commercial_schemas import (
    CommercialAccountPage, CommercialAccountView, DealDecisionInput, DealProposalInput, DealProposalPage, DealProposalView,
    MarketPlanCreate, MarketPlanInput, MarketPlanPage, MarketPlanView,
    OpportunityInput, OpportunityPage, OpportunityView, PlanAccountInput, PlanAccountMembership, PlanAccountPage,
    PlanEvidencePage, PlanOutcomePage, PlanQualificationPage, ProspectLinkInput,
    TrialProposalInput, TrialProposalPage, TrialProposalView,
)
from ..deps import load_membership, permission_for_roles, tenant_scoped
from ..errors import ApiError, envelope
from ..idempotency import begin_idempotency, complete_idempotency, if_match_version
from ..lead_schemas import LeadEnvelope

router = APIRouter(prefix='/v1/workspaces/{workspace_id}/projects/{project_id}', tags=['commercial'])
OPPORTUNITIES = '/commercial/accounts/{account_id}/opportunities'
MARKET_PLANS = '/commercial/market-plans'
PLAN = MARKET_PLANS + '/{plan_id}'
PLAN_ACCOUNTS = PLAN + '/accounts'


async def authorize(session, principal, workspace_id, project_id, operation, *, write=False):
    member = await load_membership(session, principal=principal, workspace_id=workspace_id)
    if not permission_for_roles(member['roles'], operation):
        raise ApiError(403, 'PERMISSION_DENIED', 'insufficient role')
    await require_project_access(session, workspace_id, project_id, member['user_id'], write=write)
    await commercial.require_project(session, workspace_id, project_id, write=write)
    return member['user_id']


@router.get('/commercial/accounts', operation_id='listCommercialAccounts', response_model=LeadEnvelope[CommercialAccountPage])
async def list_accounts(workspace_id: UUID, project_id: UUID, request: Request,
                        principal: Principal = Depends(get_principal), offset: int = Query(0, ge=0),
                        limit: int = Query(20, ge=1, le=100), buyer_id: UUID | None = None, account_id: UUID | None = None):
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listCommercialAccounts')
        data = await commercial.list_accounts(session, workspace_id, project_id, offset, limit, buyer_id, account_id)
    return envelope(data, request.state.request_id)


@router.post('/commercial/prospect-links', status_code=201, operation_id='linkCommercialProspect',
             response_model=LeadEnvelope[CommercialAccountView])
async def link_prospect(workspace_id: UUID, project_id: UUID, payload: ProspectLinkInput, request: Request,
                        principal: Principal = Depends(get_principal),
                        idempotency_key: str = Header(alias='Idempotency-Key'),
                        if_match: str | None = Header(None, alias='If-Match')):
    version = if_match_version(if_match)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'linkCommercialProspect', write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='linkCommercialProspect', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'workspace_id': str(workspace_id), 'project_id': str(project_id), 'buyer_id': str(payload.buyer_id)},
            precondition=if_match)
        if record.replay:
            data = await commercial.read_link(session, workspace_id, project_id, UUID(record.record.resource_id))
        else:
            data = await commercial.link_prospect(session, workspace_id, project_id, actor, payload, version)
            complete_idempotency(record, data['link_id'])
    return envelope(data, request.state.request_id)


@router.get(OPPORTUNITIES, operation_id='listCommercialOpportunities', response_model=LeadEnvelope[OpportunityPage],
            response_model_exclude_unset=True)
async def list_opportunities(workspace_id: UUID, project_id: UUID, account_id: UUID, request: Request,
                             principal: Principal = Depends(get_principal), offset: int = Query(0, ge=0),
                             limit: int = Query(20, ge=1, le=100), opportunity_id: UUID | None = None,
                             include_handoffs: bool = False):
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listCommercialOpportunities')
        await commercial.require_account(session, workspace_id, project_id, account_id)
        data = await commercial.list_opportunities(session, workspace_id, project_id, account_id, offset, limit, opportunity_id)
        if include_handoffs:
            data['accepted_handoffs'] = await deals.opportunity_handoffs(session, workspace_id, project_id, account_id,
                [UUID(item['id']) for item in data['items']])
    return envelope(data, request.state.request_id)


@router.post(OPPORTUNITIES, status_code=201, operation_id='createCommercialOpportunity',
             response_model=LeadEnvelope[OpportunityView])
async def create_opportunity(workspace_id: UUID, project_id: UUID, account_id: UUID, payload: OpportunityInput,
                             request: Request, response: Response, principal: Principal = Depends(get_principal),
                             idempotency_key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'createCommercialOpportunity', write=True)
        await commercial.require_account(session, workspace_id, project_id, account_id)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='createCommercialOpportunity', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'workspace_id': str(workspace_id), 'project_id': str(project_id), 'account_id': str(account_id)})
        if record.replay:
            row = await commercial.load_opportunity(session, workspace_id, project_id, account_id, UUID(record.record.resource_id))
        else:
            row = await commercial.save_opportunity(session, workspace_id, project_id, account_id, actor, payload)
            complete_idempotency(record, str(row.id))
        data = commercial.opportunity_data(row)
        response.headers['ETag'] = f'"{row.version}"'
    return envelope(data, request.state.request_id)


@router.put(OPPORTUNITIES + '/{opportunity_id}', operation_id='updateCommercialOpportunity',
            response_model=LeadEnvelope[OpportunityView])
async def update_opportunity(workspace_id: UUID, project_id: UUID, account_id: UUID, opportunity_id: UUID,
                             payload: OpportunityInput, request: Request, response: Response,
                             principal: Principal = Depends(get_principal),
                             idempotency_key: str = Header(alias='Idempotency-Key'),
                             if_match: str | None = Header(None, alias='If-Match')):
    version = if_match_version(if_match)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'updateCommercialOpportunity', write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='updateCommercialOpportunity', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'workspace_id': str(workspace_id), 'project_id': str(project_id), 'account_id': str(account_id),
                    'opportunity_id': str(opportunity_id)}, precondition=if_match)
        row = await commercial.load_opportunity(session, workspace_id, project_id, account_id, opportunity_id,
                                                write=not record.replay)
        if not record.replay:
            if row.version != version:
                raise ApiError(412, 'STALE_REVISION', 'opportunity changed. Open the current version')
            row = await commercial.save_opportunity(session, workspace_id, project_id, account_id, actor, payload, row=row)
            complete_idempotency(record, str(row.id))
        data = commercial.opportunity_data(row)
        response.headers['ETag'] = f'"{row.version}"'
    return envelope(data, request.state.request_id)


@router.get(MARKET_PLANS, operation_id='listCommercialMarketPlans', response_model=LeadEnvelope[MarketPlanPage])
async def list_market_plans(workspace_id: UUID, project_id: UUID, request: Request,
                            principal: Principal = Depends(get_principal), plan_id: UUID | None = None,
                            offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listCommercialMarketPlans')
        data = await plans.list_plans(session, workspace_id, project_id, offset, limit, plan_id)
    return envelope(data, request.state.request_id)


@router.post(MARKET_PLANS, operation_id='createCommercialMarketPlan', status_code=201,
             response_model=LeadEnvelope[MarketPlanView])
async def create_market_plan(workspace_id: UUID, project_id: UUID, payload: MarketPlanCreate,
                             request: Request, response: Response, principal: Principal = Depends(get_principal),
                             idempotency_key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'createCommercialMarketPlan', write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='createCommercialMarketPlan', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'workspace_id': str(workspace_id), 'project_id': str(project_id)})
        if record.replay:
            row = await plans.load_plan(session, workspace_id, project_id, UUID(record.record.resource_id))
        else:
            row = await plans.save_plan(session, workspace_id, project_id, actor, payload)
            complete_idempotency(record, str(row.id))
        data = plans.plan_data(row)
        response.headers['ETag'] = f'"{row.version}"'
    return envelope(data, request.state.request_id)


@router.put(MARKET_PLANS + '/{plan_id}', operation_id='updateCommercialMarketPlan',
            response_model=LeadEnvelope[MarketPlanView])
async def update_market_plan(workspace_id: UUID, project_id: UUID, plan_id: UUID, payload: MarketPlanInput,
                             request: Request, response: Response, principal: Principal = Depends(get_principal),
                             idempotency_key: str = Header(alias='Idempotency-Key'),
                             if_match: str | None = Header(None, alias='If-Match')):
    version = if_match_version(if_match)
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'updateCommercialMarketPlan', write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='updateCommercialMarketPlan', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'workspace_id': str(workspace_id), 'project_id': str(project_id), 'plan_id': str(plan_id)},
            precondition=if_match)
        row = await plans.load_plan(session, workspace_id, project_id, plan_id, write=not record.replay)
        if not record.replay:
            if row.version != version:
                raise ApiError(412, 'STALE_REVISION', 'The market plan changed. Reload to see its current version.')
            row = await plans.save_plan(session, workspace_id, project_id, actor, payload, row=row)
            complete_idempotency(record, str(row.id))
        data = plans.plan_data(row)
        response.headers['ETag'] = f'"{row.version}"'
    return envelope(data, request.state.request_id)


@router.get(PLAN_ACCOUNTS, operation_id='listMarketPlanAccounts', response_model=LeadEnvelope[PlanAccountPage])
async def list_market_plan_accounts(workspace_id: UUID, project_id: UUID, plan_id: UUID, request: Request,
                                    principal: Principal = Depends(get_principal),
                                    state: Literal['linked', 'available'] = 'linked',
                                    q: str = Query('', max_length=200), offset: int = Query(0, ge=0),
                                    limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listMarketPlanAccounts')
        data = await participation.list_plan_accounts(session, workspace_id, project_id, plan_id,
            available=state == 'available', search=q.strip(), offset=offset, limit=limit)
    return envelope(data, request.state.request_id)


@router.put(PLAN_ACCOUNTS + '/{account_id}', operation_id='setMarketPlanAccount',
            response_model=LeadEnvelope[PlanAccountMembership])
async def set_market_plan_account(workspace_id: UUID, project_id: UUID, plan_id: UUID, account_id: UUID,
                                  payload: PlanAccountInput, request: Request, response: Response,
                                  principal: Principal = Depends(get_principal),
                                  idempotency_key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'setMarketPlanAccount', write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='setMarketPlanAccount', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'workspace_id': str(workspace_id), 'project_id': str(project_id), 'plan_id': str(plan_id),
                    'account_id': str(account_id)})
        if record.replay:
            data = record.response['data']
        else:
            data = await participation.change_plan_account(session, workspace_id, project_id, plan_id, account_id, actor, payload)
            complete_idempotency(record, data['id'], response={'http_status': 200, 'data': data})
        response.headers['ETag'] = f'"{data["version"]}"'
    return envelope(data, request.state.request_id)


@router.get(PLAN + '/qualification', operation_id='listMarketPlanQualification',
            response_model=LeadEnvelope[PlanQualificationPage])
async def list_market_plan_qualification(workspace_id: UUID, project_id: UUID, plan_id: UUID, request: Request,
                                         principal: Principal = Depends(get_principal),
                                         offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listMarketPlanQualification')
        data = await progress.list_qualification(session, workspace_id, project_id, plan_id, offset, limit)
    return envelope(data, request.state.request_id)


@router.get(PLAN + '/qualification/{account_id}/evidence', operation_id='listMarketPlanEvidence',
            response_model=LeadEnvelope[PlanEvidencePage])
async def list_market_plan_evidence(workspace_id: UUID, project_id: UUID, plan_id: UUID, account_id: UUID,
                                    assessment_id: UUID, request: Request,
                                    principal: Principal = Depends(get_principal),
                                    offset: int = Query(0, ge=0), limit: int = Query(10, ge=1, le=20)):
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listMarketPlanEvidence')
        data = await progress.list_qualification_evidence(session, workspace_id, project_id, plan_id, assessment_id,
                                                         account_id, offset, limit)
    return envelope(data, request.state.request_id)


@router.get(PLAN + '/outcomes', operation_id='listMarketPlanOutcomes', response_model=LeadEnvelope[PlanOutcomePage])
async def list_market_plan_outcomes(workspace_id: UUID, project_id: UUID, plan_id: UUID, request: Request,
                                    principal: Principal = Depends(get_principal),
                                    offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        await authorize(session, principal, workspace_id, project_id, 'listMarketPlanOutcomes')
        data = await progress.list_plan_outcomes(session, workspace_id, project_id, plan_id, offset, limit)
    return envelope(data, request.state.request_id)


@router.get(PLAN + '/accepted-deals', operation_id='listPlanAcceptedDeals', response_model=LeadEnvelope[DealProposalPage])
async def list_accepted_deals(workspace_id: UUID, project_id: UUID, plan_id: UUID, request: Request,
                              principal: Principal = Depends(get_principal),
                              offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                              proposal_id: UUID | None = None):
    async with tenant_scoped(workspace_id) as session:
        member = await load_membership(session, principal=principal, workspace_id=workspace_id)
        if not permission_for_roles(member['roles'], 'listPlanAcceptedDeals'):
            raise ApiError(403, 'PERMISSION_DENIED', 'insufficient role')
        await require_project_access(session, workspace_id, project_id, member['user_id'])
        status = await commercial.require_project(session, workspace_id, project_id)
        data = await deals.list_deals(session, workspace_id, project_id, plan_id, member['user_id'],
            status == 'active' and permission_for_roles(member['roles'], 'reviewPlanAcceptedDeal'), offset, limit, proposal_id)
    return envelope(data, request.state.request_id)


@router.post(PLAN + '/accepted-deals', operation_id='proposePlanAcceptedDeal', status_code=201,
             response_model=LeadEnvelope[DealProposalView])
async def propose_deal(workspace_id: UUID, project_id: UUID, plan_id: UUID, payload: DealProposalInput, request: Request,
                       principal: Principal = Depends(get_principal), idempotency_key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'proposePlanAcceptedDeal', write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='proposePlanAcceptedDeal', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'project_id': str(project_id), 'plan_id': str(plan_id)})
        if record.replay:
            data = record.response['data']
        else:
            result = await deals.propose(session, workspace_id, project_id, plan_id, actor, payload)
            data = DealProposalView.model_validate(result).model_dump(mode='json')
            complete_idempotency(record, data['id'], response={'http_status': 201, 'data': data})
    return envelope(data, request.state.request_id)


@router.post(PLAN + '/accepted-deals/{proposal_id}/decision', operation_id='reviewPlanAcceptedDeal', status_code=201,
             response_model=LeadEnvelope[DealProposalView])
async def review_deal(workspace_id: UUID, project_id: UUID, plan_id: UUID, proposal_id: UUID, payload: DealDecisionInput,
                      request: Request, principal: Principal = Depends(get_principal),
                      idempotency_key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'reviewPlanAcceptedDeal', write=True)
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='reviewPlanAcceptedDeal', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'project_id': str(project_id), 'plan_id': str(plan_id), 'proposal_id': str(proposal_id)})
        if record.replay:
            data = record.response['data']
        else:
            result = await deals.decide(session, workspace_id, project_id, plan_id, proposal_id, actor, payload)
            data = DealProposalView.model_validate(result).model_dump(mode='json')
            complete_idempotency(record, data['id'], response={'http_status': 201, 'data': data})
    return envelope(data, request.state.request_id)


@router.get(PLAN + '/paid-trials', operation_id='listPlanPaidTrials', response_model=LeadEnvelope[TrialProposalPage])
async def list_paid_trials(workspace_id: UUID, project_id: UUID, plan_id: UUID, request: Request,
                           principal: Principal = Depends(get_principal),
                           source: trials.SyntheticPaymentSource | None = Depends(trials.selected_synthetic_payment_source),
                           offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100)):
    async with tenant_scoped(workspace_id) as session:
        member = await load_membership(session, principal=principal, workspace_id=workspace_id)
        roles, actor = member['roles'], member['user_id']
        if not permission_for_roles(roles, 'listPlanPaidTrials'):
            raise ApiError(403, 'PERMISSION_DENIED', 'insufficient role')
        await require_project_access(session, workspace_id, project_id, member['user_id'])
        active = await commercial.require_project(session, workspace_id, project_id) == 'active'
        source = trials.scoped_source(source, workspace_id)
        can_review = active and source is not None and actor == source.reviewer_id and permission_for_roles(roles, 'reviewPlanPaidTrial')
        data = await trials.list_trials(session, workspace_id, project_id, plan_id, source, actor,
            active and permission_for_roles(roles, 'proposePlanPaidTrial'), can_review, offset, limit)
    return envelope(data, request.state.request_id)


@router.post(PLAN + '/paid-trials', operation_id='proposePlanPaidTrial', status_code=201,
             response_model=LeadEnvelope[TrialProposalView])
async def propose_paid_trial(workspace_id: UUID, project_id: UUID, plan_id: UUID, payload: TrialProposalInput,
                             request: Request, principal: Principal = Depends(get_principal),
                             source: trials.SyntheticPaymentSource | None = Depends(trials.selected_synthetic_payment_source),
                             idempotency_key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'proposePlanPaidTrial', write=True)
        source = trials.scoped_source(source, workspace_id)
        if source is None:
            raise ApiError(403, 'CAPABILITY_DISABLED', 'A payment source is awaiting authorization.')
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='proposePlanPaidTrial', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'project_id': str(project_id), 'plan_id': str(plan_id)})
        if record.replay:
            data = record.response['data']
        else:
            result = await trials.propose(session, workspace_id, project_id, plan_id, source, actor, payload)
            data = TrialProposalView.model_validate(result).model_dump(mode='json')
            complete_idempotency(record, data['id'], response={'http_status': 201, 'data': data})
    return envelope(data, request.state.request_id)


@router.post(PLAN + '/paid-trials/{proposal_id}/decision', operation_id='reviewPlanPaidTrial', status_code=201,
             response_model=LeadEnvelope[TrialProposalView])
async def review_paid_trial(workspace_id: UUID, project_id: UUID, plan_id: UUID, proposal_id: UUID,
                            payload: DealDecisionInput, request: Request, principal: Principal = Depends(get_principal),
                            source: trials.SyntheticPaymentSource | None = Depends(trials.selected_synthetic_payment_source),
                            idempotency_key: str = Header(alias='Idempotency-Key')):
    async with tenant_scoped(workspace_id) as session:
        actor = await authorize(session, principal, workspace_id, project_id, 'reviewPlanPaidTrial', write=True)
        source = trials.scoped_source(source, workspace_id)
        if source is None:
            raise ApiError(403, 'CAPABILITY_DISABLED', 'A payment source is awaiting authorization.')
        if source.reviewer_id != actor:
            raise ApiError(403, 'PERMISSION_DENIED', 'The designated payment reviewer must decide this proposal.')
        record = await begin_idempotency(session, workspace_id=workspace_id, actor_id=actor,
            operation_id='reviewPlanPaidTrial', key=idempotency_key, body=payload.model_dump(mode='json'),
            target={'project_id': str(project_id), 'plan_id': str(plan_id), 'proposal_id': str(proposal_id)})
        if record.replay:
            data = record.response['data']
        else:
            result = await trials.decide(session, workspace_id, project_id, plan_id, proposal_id, source, actor, payload)
            data = TrialProposalView.model_validate(result).model_dump(mode='json')
            complete_idempotency(record, data['id'], response={'http_status': 201, 'data': data})
    return envelope(data, request.state.request_id)
