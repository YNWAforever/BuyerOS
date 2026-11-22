"""Review fixture receipts without granting any authority to report live payments."""
from dataclasses import dataclass
from datetime import date
from uuid import UUID, uuid5

from sqlalchemy import and_, func, select, text
from sqlalchemy.orm import aliased

from ..api.errors import ApiError
from ..db.icp import canonical_hash
from ..db.synthetic_trials import SyntheticTrialDecision as Decision, SyntheticTrialProposal as Proposal
from .accepted_deals import check_participation
from .audit_service import append_audit
from .commercial_service import load_opportunity
from .market_plan_service import load_plan


@dataclass(frozen=True)
class SyntheticReceipt:
    id: UUID
    trial_id: UUID
    label: str
    paid_on: date


@dataclass(frozen=True)
class SyntheticPaymentSource:
    workspace_id: UUID
    reviewer_id: UUID

    def receipts(self, project_id: UUID) -> tuple[SyntheticReceipt, ...]:
        receipts = (
            ('trial-a', 'A1', date(2026, 1, 12)),
            ('trial-a', 'A2', date(2026, 1, 19)),
            ('trial-b', 'B1', date(2026, 1, 20)),
        )
        return tuple(SyntheticReceipt(uuid5(project_id, f'synthetic-receipt:{key}'),
            uuid5(project_id, f'synthetic-trial:{trial}'), key, paid_on) for trial, key, paid_on in receipts)


def selected_synthetic_payment_source() -> SyntheticPaymentSource | None:
    # Only the disposable fixture runner overrides this dependency.
    return None


def scoped_source(source, workspace_id):
    return source if source is not None and source.workspace_id == workspace_id else None


def scope(workspace_id, project_id):
    return (Proposal.workspace_id == workspace_id, Proposal.project_id == project_id)


def decision_join(proposal, decision):
    return and_(proposal.workspace_id == decision.workspace_id, proposal.id == decision.proposal_id)


def superseded():
    successor, review = aliased(Proposal), aliased(Decision)
    return select(successor.id).join(review, decision_join(successor, review)).where(
        successor.workspace_id == Proposal.workspace_id, successor.supersedes_id == Proposal.id,
        review.approved.is_(True)).exists()


async def lock_trial(session, workspace_id, project_id, trial_id):
    await session.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:scope, 0))'),
                          {'scope': f'synthetic-trial:{workspace_id}:{project_id}:{trial_id}'})


async def current(session, workspace_id, project_id, trial_id):
    return await session.scalar(select(Proposal).join(Decision, decision_join(Proposal, Decision)).where(
        *scope(workspace_id, project_id), Proposal.trial_id == trial_id, Decision.approved.is_(True), ~superseded()))


def proposal_view(row, decision, replaced, actor_id, can_review):
    if decision is None:
        status = 'pending'
    elif not decision.approved:
        status = 'rejected'
    elif replaced:
        status = 'superseded'
    else:
        status = 'verified' if row.action == 'verify' else 'withdrawn'
    return {
        'id': row.id, 'account_id': row.account_id, 'opportunity_id': row.opportunity_id,
        'opportunity_version': row.opportunity_version, 'opportunity_name': row.opportunity_name,
        'trial_id': row.trial_id, 'receipt_id': row.receipt_id, 'receipt_label': row.receipt_label, 'paid_on': row.paid_on,
        'supersedes_id': row.supersedes_id, 'action': row.action, 'reason': row.reason, 'status': status,
        'proposed_at': row.created_at, 'reviewed_at': decision.created_at if decision else None,
        'review_reason': decision.reason if decision else None,
        'can_review': can_review and decision is None and actor_id != row.proposed_by,
    }


async def list_trials(session, workspace_id, project_id, plan_id, source, actor_id, can_propose, can_review, offset, limit):
    await load_plan(session, workspace_id, project_id, plan_id)
    page = {'offset': offset, 'limit': limit}
    if source is None:
        return {**page, 'mode': 'awaiting_source', 'can_propose': False, 'receipts': [], 'items': [],
                'total': 0, 'paid_trials': None}
    conditions = (*scope(workspace_id, project_id), Proposal.plan_id == plan_id)
    count = await session.scalar(select(func.count()).select_from(Proposal).join(Decision, decision_join(Proposal, Decision))
        .where(*conditions, Proposal.action == 'verify', Decision.approved.is_(True), ~superseded()))
    total = await session.scalar(select(func.count()).select_from(Proposal).where(*conditions))
    rows = (await session.execute(select(Proposal, Decision, superseded()).outerjoin(Decision, decision_join(Proposal, Decision))
        .where(*conditions).order_by(Proposal.created_at.desc(), Proposal.id).offset(offset).limit(limit))).all()
    return {**page, 'mode': 'synthetic', 'can_propose': can_propose, 'paid_trials': count, 'total': total,
            'receipts': source.receipts(project_id) if can_propose else [],
            'items': [proposal_view(*row, actor_id, can_review) for row in rows]}


async def propose(session, workspace_id, project_id, plan_id, source, actor_id, payload):
    receipt = next((item for item in source.receipts(project_id) if item.id == payload.receipt_id), None)
    if receipt is None:
        raise ApiError(422, 'INVALID_REQUEST', 'Choose a receipt from this project’s synthetic payment source.')
    await lock_trial(session, workspace_id, project_id, receipt.trial_id)
    opportunity = await load_opportunity(session, workspace_id, project_id, payload.account_id, payload.opportunity_id, write=True)
    await check_participation(session, workspace_id, project_id, plan_id, payload.account_id, active=payload.action == 'verify')
    if opportunity.version != payload.opportunity_version:
        raise ApiError(412, 'STALE_REVISION', 'The opportunity changed. Reload its current version.')
    prior = await current(session, workspace_id, project_id, receipt.trial_id)
    prior_id = prior.id if prior is not None else None
    restarting = prior is not None and prior.action == 'withdraw' and payload.action == 'verify' and payload.supersedes_id is None
    if not restarting and payload.supersedes_id != prior_id:
        raise ApiError(412, 'STALE_REVISION', 'The trial already has a decision. Open its current review to correct it.')
    if not restarting and prior is not None and (prior.plan_id, prior.account_id, prior.opportunity_id) != (plan_id, payload.account_id, opportunity.id):
        raise ApiError(409, 'INVALID_STATE', 'The trial is attributed to another opportunity or plan.')
    if payload.action == 'withdraw' and (prior is None or prior.action != 'verify' or prior.receipt_id != receipt.id):
        raise ApiError(409, 'INVALID_STATE', 'Choose the current verified trial to withdraw.')
    pending = await session.scalar(select(Proposal.id).outerjoin(Decision, decision_join(Proposal, Decision)).where(
        *scope(workspace_id, project_id), Proposal.plan_id == plan_id, Proposal.opportunity_id == opportunity.id,
        Proposal.receipt_id == receipt.id, Proposal.supersedes_id == prior_id, Proposal.action == payload.action,
        Proposal.opportunity_version == opportunity.version, Decision.id.is_(None)).limit(1))
    if pending:
        raise ApiError(409, 'INVALID_STATE', 'This receipt already has a pending proposal for this opportunity.')
    row = Proposal(workspace_id=workspace_id, project_id=project_id, plan_id=plan_id, proposed_by=actor_id,
        opportunity_name=opportunity.name, trial_id=receipt.trial_id, receipt_label=receipt.label, paid_on=receipt.paid_on,
        supersedes_id=prior_id, **payload.model_dump(exclude={'supersedes_id'}))
    session.add(row)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor_id, action='commercial.synthetic_trial_proposed',
                 entity_type='synthetic_trial_proposal', entity_id=row.id, detail_digest=canonical_hash(payload.model_dump(mode='json')))
    return proposal_view(row, None, False, actor_id, False)


async def decide(session, workspace_id, project_id, plan_id, proposal_id, source, actor_id, payload):
    row = await session.scalar(select(Proposal).where(*scope(workspace_id, project_id),
        Proposal.plan_id == plan_id, Proposal.id == proposal_id))
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'Trial proposal not found in this plan.')
    if row.proposed_by == actor_id:
        raise ApiError(403, 'PERMISSION_DENIED', 'A different reviewer must decide this proposal.')
    await lock_trial(session, workspace_id, project_id, row.trial_id)
    if await session.scalar(select(Decision.id).where(Decision.workspace_id == workspace_id, Decision.proposal_id == row.id)):
        raise ApiError(409, 'INVALID_STATE', 'This proposal already has a review decision.')
    if payload.approved:
        opportunity = await load_opportunity(session, workspace_id, project_id, row.account_id, row.opportunity_id, write=True)
        await check_participation(session, workspace_id, project_id, plan_id, row.account_id, active=row.action == 'verify')
        prior = await current(session, workspace_id, project_id, row.trial_id)
        receipt = SyntheticReceipt(row.receipt_id, row.trial_id, row.receipt_label, row.paid_on)
        if (receipt not in source.receipts(project_id) or opportunity.version != row.opportunity_version
                or row.supersedes_id != (prior.id if prior else None)):
            raise ApiError(412, 'STALE_REVISION', 'The payment evidence, opportunity, or trial review changed.')
    decision = Decision(workspace_id=workspace_id, proposal_id=row.id, approved=payload.approved,
                        reviewed_by=actor_id, reason=payload.reason)
    session.add(decision)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor_id, action='commercial.synthetic_trial_reviewed',
                 entity_type='synthetic_trial_decision', entity_id=decision.id, detail_digest=canonical_hash(payload.model_dump(mode='json')))
    return proposal_view(row, decision, False, actor_id, True)
