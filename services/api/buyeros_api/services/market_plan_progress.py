"""Project qualification and outcome records for participating market-plan accounts."""
from uuid import UUID

from sqlalchemy import and_, func, select, true
from sqlalchemy.orm import aliased

from ..api.errors import ApiError
from ..db.buyers import Company, Evidence, FitAssessment, HumanReview, SourceDocument
from ..db.commercial import CommercialAccount, CommercialProspectLink
from ..db.models import User
from ..db.outcomes import OutcomeEvent
from ..db.runs import RawCandidate
from .buyer_view import current_evidence_data
from .commercial_service import account_data
from .market_plan_service import load_plan
from .plan_account_service import plan_account_records


async def list_qualification(session, workspace_id, project_id, plan_id, offset, limit):
    plan = await load_plan(session, workspace_id, project_id, plan_id)
    prospect = CommercialProspectLink
    fit = select(FitAssessment.id.label('assessment_id'), FitAssessment.verdict,
                 FitAssessment.created_at.label('assessed_at')).where(
        FitAssessment.workspace_id == workspace_id, FitAssessment.project_id == project_id,
        FitAssessment.icp_version_id == plan.profile_id, FitAssessment.project_buyer_id == prospect.buyer_id,
    ).correlate(prospect).order_by(FitAssessment.created_at.desc(), FitAssessment.id.desc()).limit(1).lateral()
    review = select(HumanReview.id.label('review_id'), HumanReview.state.label('review_state'),
                    HumanReview.created_at.label('reviewed_at')).where(
        HumanReview.workspace_id == workspace_id, HumanReview.project_buyer_id == prospect.buyer_id,
        HumanReview.fit_assessment_id == fit.c.assessment_id,
    ).correlate(prospect, fit).order_by(HumanReview.created_at.desc(), HumanReview.id.desc()).limit(1).lateral()
    query = plan_account_records(workspace_id, project_id, plan_id).outerjoin(fit, true()).outerjoin(review, true())
    stats = query.with_only_columns(review.c.review_state, maintain_column_froms=True).subquery()
    total, assessed = (await session.execute(select(
        func.count(), func.count().filter(stats.c.review_state.in_(['accepted', 'rejected'])),
    ).select_from(stats))).one()
    rows = (await session.execute(query.add_columns(*fit.c, *review.c)
        .order_by(Company.display_name, Company.legal_name, CommercialAccount.id).offset(offset).limit(limit))).all()
    items = [{'account': account_data(account, link, company), 'assessment_id': assessment_id,
              'verdict': verdict, 'assessed_at': assessed_at, 'review_id': review_id,
              'review_state': review_state, 'reviewed_at': reviewed_at}
             for account, link, company, assessment_id, verdict, assessed_at, review_id, review_state, reviewed_at in rows]
    return {'items': items, 'offset': offset, 'limit': limit, 'total': total, 'accounts_assessed': assessed}


def _uuid(value):
    try:
        return UUID(str(value))
    except (ValueError, TypeError):
        return None


def _citations(assessment):
    ids = assessment.evidence_ids
    if not isinstance(ids, list):
        return {}
    cited = {ident: set() for value in ids if (ident := _uuid(value)) is not None}
    details = assessment.assessment_details
    refs = details.get('evidence_refs') if isinstance(details, dict) else None
    for ref in refs if isinstance(refs, list) else ():
        if isinstance(ref, dict) and (ident := _uuid(ref.get('id'))) in cited:
            version = ref.get('version')
            if type(version) is int and version > 0:
                cited[ident].add(version)
    return {ident: next(iter(versions)) if len(versions) == 1 else None for ident, versions in cited.items()}


async def list_qualification_evidence(session, workspace_id, project_id, plan_id, assessment_id, account_id, offset, limit):
    plan = await load_plan(session, workspace_id, project_id, plan_id)
    participant = (await session.execute(plan_account_records(workspace_id, project_id, plan_id)
        .where(CommercialAccount.id == account_id))).one_or_none()
    if participant is None:
        raise ApiError(404, 'NOT_FOUND', 'account is not participating in the market plan')
    _, prospect, company = participant
    assessment = await session.scalar(select(FitAssessment).where(
        FitAssessment.workspace_id == workspace_id, FitAssessment.project_id == project_id,
        FitAssessment.project_buyer_id == prospect.buyer_id, FitAssessment.icp_version_id == plan.profile_id,
        FitAssessment.id == assessment_id,
    ))
    if assessment is None:
        raise ApiError(404, 'NOT_FOUND', 'assessment not found for this account and profile')
    citations = _citations(assessment)
    ids = list(citations)[offset:offset + limit]
    rows = []
    if ids:
        rows = (await session.execute(select(Evidence, SourceDocument, RawCandidate.canonical_company_id)
            .outerjoin(SourceDocument, and_(SourceDocument.workspace_id == Evidence.workspace_id,
                                            SourceDocument.id == Evidence.source_document_id))
            .outerjoin(RawCandidate, and_(RawCandidate.workspace_id == Evidence.workspace_id,
                                          RawCandidate.id == Evidence.raw_candidate_id))
            .where(Evidence.workspace_id == workspace_id, Evidence.project_id == project_id,
                   Evidence.company_id == company.id, Evidence.id.in_(ids)))).all()
    by_id = {row[0].id: row for row in rows}
    items = []
    for ident in ids:
        version, row = citations[ident], by_id.get(ident)
        item = {'id': ident if row else None, 'cited_version': version if row else None, 'status': 'deleted'}
        if row is not None:
            evidence, source, mapped_company = row
            if version is None:
                item['status'] = 'unverified'
            elif evidence.version != version:
                item['status'] = 'changed'
            else:
                current = await current_evidence_data(session, workspace_id=workspace_id, evidence=evidence, source=source,
                                                      mapped_company_id=mapped_company, buyer_id=prospect.buyer_id)
                item['status'] = current['status']
                if item['status'] == 'available':
                    item.update({field: current.get(field) for field in ('relationship', 'kind', 'excerpt', 'source_url', 'observed_at')})
        items.append(item)
    return {'items': items, 'offset': offset, 'limit': limit, 'total': len(citations)}


async def list_plan_outcomes(session, workspace_id, project_id, plan_id, offset, limit):
    await load_plan(session, workspace_id, project_id, plan_id)
    successor = aliased(OutcomeEvent)
    superseded = select(successor.id).where(successor.workspace_id == workspace_id, successor.project_id == project_id,
        successor.buyer_id == OutcomeEvent.buyer_id, successor.supersedes_id == OutcomeEvent.id).exists()
    query = plan_account_records(workspace_id, project_id, plan_id).join(OutcomeEvent, and_(
        OutcomeEvent.workspace_id == workspace_id, OutcomeEvent.project_id == project_id,
        OutcomeEvent.buyer_id == CommercialProspectLink.buyer_id,
    )).where(OutcomeEvent.source == 'manual', OutcomeEvent.occurred_at.is_not(None),
             OutcomeEvent.stage.in_(['reply', 'meeting', 'opportunity', 'disqualified']), ~superseded)
    count = query.with_only_columns(OutcomeEvent.id, maintain_column_froms=True).subquery()
    total = await session.scalar(select(func.count()).select_from(count))
    rows = (await session.execute(query.outerjoin(User, User.id == OutcomeEvent.actor_user_id)
        .add_columns(OutcomeEvent, User.display_name)
        .order_by(OutcomeEvent.occurred_at.desc(), OutcomeEvent.id.desc()).offset(offset).limit(limit))).all()
    items = [{'account': account_data(account, link, company), 'id': event.id, 'stage': event.stage,
              'source': event.source, 'occurred_at': event.occurred_at, 'notes': event.notes,
              'provenance_reference': event.provenance_reference, 'actor_display_name': actor,
              'supersedes_id': event.supersedes_id} for account, link, company, event, actor in rows]
    return {'items': items, 'offset': offset, 'limit': limit, 'total': total}
