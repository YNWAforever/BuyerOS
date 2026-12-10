"""Review an exact sales handoff and keep an append-only attribution history."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, func, select
from sqlalchemy.orm import aliased

from ..api.errors import ApiError
from ..db.commercial import (
    CommercialDealDecision as Decision, CommercialDealProposal as Proposal, CommercialMarketPlan, CommercialPlanAccount,
)
from ..db.icp import canonical_hash
from .audit_service import append_audit
from .commercial_service import load_opportunity
from .market_plan_service import load_plan


def scope(workspace_id, project_id):
    return (Proposal.workspace_id == workspace_id, Proposal.project_id == project_id)


def reviewed(query):
    return query.join(Decision, and_(Decision.workspace_id == Proposal.workspace_id, Decision.proposal_id == Proposal.id))


def superseded():
    successor, review = aliased(Proposal), aliased(Decision)
    return select(successor.id).join(review, and_(review.workspace_id == successor.workspace_id,
        review.proposal_id == successor.id)).where(successor.workspace_id == Proposal.workspace_id,
        successor.supersedes_id == Proposal.id, review.approved.is_(True)).exists()


async def current(session, workspace_id, project_id, opportunity_id):
    return await session.scalar(reviewed(select(Proposal)).where(*scope(workspace_id, project_id),
        Proposal.opportunity_id == opportunity_id, Decision.approved.is_(True), ~superseded()))


def view(row, decision, replaced, actor, can_review):
    if decision is None:
        status = 'pending'
    elif not decision.approved:
        status = 'rejected'
    elif replaced:
        status = 'superseded'
    else:
        status = 'accepted' if row.action == 'accept' else 'withdrawn'
    values = {key: getattr(row, key) for key in ('id', 'plan_id', 'account_id', 'opportunity_id', 'opportunity_version',
        'opportunity_name', 'supersedes_id', 'action', 'accepting_person', 'occurred_at', 'source_reference', 'reason')}
    return {**values, 'status': status, 'proposed_at': row.created_at, 'reviewed_at': decision.created_at if decision else None,
            'review_reason': decision.reason if decision else None, 'can_review': can_review and decision is None and actor != row.proposed_by}


async def opportunity_handoffs(session, workspace_id, project_id, account_id, opportunity_ids):
    if not opportunity_ids:
        return []
    plan = CommercialMarketPlan
    query = reviewed(select(Proposal.opportunity_id, Proposal.opportunity_version,
        Proposal.id.label('proposal_id'), Proposal.plan_id, plan.name.label('plan_name'),
        Proposal.accepting_person, Proposal.occurred_at)).join(plan, and_(
            plan.workspace_id == Proposal.workspace_id, plan.project_id == Proposal.project_id,
            plan.id == Proposal.plan_id,
        )).where(*scope(workspace_id, project_id), Proposal.account_id == account_id,
                 Proposal.opportunity_id.in_(opportunity_ids), Proposal.action == 'accept',
                 Decision.approved.is_(True), ~superseded())
    return [dict(row) for row in (await session.execute(query)).mappings()]


async def list_deals(session, workspace_id, project_id, plan_id, actor, can_review, offset, limit, proposal_id=None):
    await load_plan(session, workspace_id, project_id, plan_id)
    conditions = (*scope(workspace_id, project_id), Proposal.plan_id == plan_id)
    count = await session.scalar(reviewed(select(func.count()).select_from(Proposal)).where(
        *conditions, Proposal.action == 'accept', Decision.approved.is_(True), ~superseded()))
    if proposal_id is not None:
        conditions += (Proposal.id == proposal_id,)
    total = await session.scalar(select(func.count()).select_from(Proposal).where(*conditions))
    rows = (await session.execute(select(Proposal, Decision, superseded()).outerjoin(Decision, and_(
        Decision.workspace_id == Proposal.workspace_id, Decision.proposal_id == Proposal.id)).where(*conditions)
        .order_by(Proposal.created_at.desc(), Proposal.id).offset(offset).limit(limit))).all()
    return {'items': [view(*row, actor, can_review) for row in rows], 'offset': offset, 'limit': limit,
            'total': total, 'deals_accepted': count}


async def check_participation(session, workspace_id, project_id, plan_id, account_id, *, active):
    link = CommercialPlanAccount
    row = await session.scalar(select(link).where(link.workspace_id == workspace_id, link.project_id == project_id,
        link.plan_id == plan_id, link.account_id == account_id).with_for_update(read=True))
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'Account is outside this plan.')
    if active and not row.active:
        raise ApiError(409, 'INVALID_STATE', 'Account is no longer participating in this plan.')


async def propose(session, workspace_id, project_id, plan_id, actor, payload):
    if payload.occurred_at.year < 2000 or payload.occurred_at > datetime.now(timezone.utc) + timedelta(minutes=5):
        raise ApiError(422, 'INVALID_REQUEST', 'Enter a historical handoff time.')
    opportunity = await load_opportunity(session, workspace_id, project_id, payload.account_id, payload.opportunity_id, write=True)
    await check_participation(session, workspace_id, project_id, plan_id, payload.account_id, active=payload.action == 'accept')
    if opportunity.version != payload.opportunity_version:
        raise ApiError(412, 'STALE_REVISION', 'The opportunity changed. Reload its current version.')
    prior = await current(session, workspace_id, project_id, opportunity.id)
    if payload.supersedes_id is not None:
        if prior is None or prior.id != payload.supersedes_id or prior.plan_id != plan_id or prior.action != 'accept':
            raise ApiError(412, 'STALE_REVISION', 'The accepted handoff changed. Reload its current review.')
    elif payload.action == 'withdraw' or (prior is not None and prior.action != 'withdraw'):
        raise ApiError(409, 'INVALID_STATE', 'An accepted handoff needs a correction in its current plan.')
    values = payload.model_dump(exclude={'supersedes_id'})
    row = Proposal(workspace_id=workspace_id, project_id=project_id, plan_id=plan_id, proposed_by=actor,
        opportunity_name=opportunity.name, supersedes_id=prior.id if prior else None, **values)
    session.add(row)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor, action='commercial.handoff_proposed',
                 entity_type='commercial_deal_proposal', entity_id=row.id, detail_digest=canonical_hash(payload.model_dump(mode='json')))
    return view(row, None, False, actor, False)


async def decide(session, workspace_id, project_id, plan_id, proposal_id, actor, payload):
    row = await session.scalar(select(Proposal).where(*scope(workspace_id, project_id),
        Proposal.plan_id == plan_id, Proposal.id == proposal_id))
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'Handoff proposal not found in this plan.')
    if row.proposed_by == actor:
        raise ApiError(403, 'PERMISSION_DENIED', 'Ask another reviewer to decide this proposal.')
    opportunity = await load_opportunity(session, workspace_id, project_id, row.account_id, row.opportunity_id, write=True)
    exists = await session.scalar(select(Decision.id).where(Decision.workspace_id == workspace_id, Decision.proposal_id == row.id))
    if exists:
        raise ApiError(409, 'INVALID_STATE', 'This handoff already has a review decision.')
    if payload.approved:
        await check_participation(session, workspace_id, project_id, plan_id, row.account_id, active=row.action == 'accept')
        prior = await current(session, workspace_id, project_id, row.opportunity_id)
        if opportunity.version != row.opportunity_version or row.supersedes_id != (prior.id if prior else None):
            raise ApiError(412, 'STALE_REVISION', 'The handoff or opportunity changed. Review a new proposal.')
    decision = Decision(workspace_id=workspace_id, proposal_id=row.id, approved=payload.approved,
                        reviewed_by=actor, reason=payload.reason)
    session.add(decision)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor, action='commercial.handoff_reviewed',
                 entity_type='commercial_deal_decision', entity_id=decision.id, detail_digest=canonical_hash(payload.model_dump(mode='json')))
    return view(row, decision, False, actor, True)
