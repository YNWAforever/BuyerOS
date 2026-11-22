"""Commercial records over explicit, same-company prospect links."""
from uuid import uuid4

from sqlalchemy import and_, func, select
from sqlalchemy.dialects.postgresql import insert

from ..api.commercial_schemas import CommercialAccountView, OpportunityView
from ..api.errors import ApiError
from ..db.buyers import Company, ProjectBuyer
from ..db.commercial import CommercialAccount, CommercialOpportunity, CommercialProspectLink
from ..db.icp import Project, canonical_hash
from ..db.models import Membership
from .audit_service import append_audit
from .membership_directory import eligible_owner_predicate
from .project_access import allowed_project, unit_access_enabled


async def require_project(session, workspace_id, project_id, *, write=False):
    query = select(Project.status).where(Project.workspace_id == workspace_id, Project.id == project_id)
    if write:
        query = query.with_for_update(read=True)
    status = await session.scalar(query)
    if status is None:
        raise ApiError(404, 'NOT_FOUND', 'project not found')
    if write and status != 'active':
        raise ApiError(409, 'INVALID_STATE', 'project is archived')
    return status


def project_links(workspace_id, project_id):
    return (CommercialProspectLink.workspace_id == workspace_id, CommercialProspectLink.project_id == project_id)


def account_records(workspace_id, project_id):
    return select(CommercialAccount, CommercialProspectLink, Company).join(
        CommercialProspectLink, and_(CommercialProspectLink.workspace_id == CommercialAccount.workspace_id,
                                     CommercialProspectLink.account_id == CommercialAccount.id),
    ).join(Company, and_(Company.workspace_id == CommercialAccount.workspace_id,
                         Company.id == CommercialAccount.company_id)).where(*project_links(workspace_id, project_id))


def account_data(account, link, company):
    return CommercialAccountView(id=account.id, project_id=link.project_id, company_id=company.id,
                                 legal_name=company.legal_name, display_name=company.display_name, domain=company.domain,
                                 link_id=link.id, buyer_id=link.buyer_id, buyer_version=link.buyer_version,
                                 reviewed_at=link.created_at).model_dump(mode='json')


async def list_accounts(session, workspace_id, project_id, offset, limit, buyer_id=None, account_id=None):
    query = account_records(workspace_id, project_id)
    if buyer_id is not None:
        query = query.where(CommercialProspectLink.buyer_id == buyer_id)
    if account_id is not None:
        query = query.where(CommercialAccount.id == account_id)
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = (await session.execute(query.order_by(Company.display_name, CommercialAccount.id).offset(offset).limit(limit))).all()
    return {'items': [account_data(*row) for row in rows], 'offset': offset, 'limit': limit, 'total': total}


async def read_link(session, workspace_id, project_id, link_id):
    row = (await session.execute(account_records(workspace_id, project_id).where(CommercialProspectLink.id == link_id))).one_or_none()
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'prospect link not found')
    return account_data(*row)


async def link_prospect(session, workspace_id, project_id, actor_id, payload, expected_version):
    buyer = await session.scalar(select(ProjectBuyer).where(
        ProjectBuyer.workspace_id == workspace_id, ProjectBuyer.project_id == project_id,
        ProjectBuyer.id == payload.buyer_id,
    ).with_for_update())
    if buyer is None:
        raise ApiError(404, 'NOT_FOUND', 'prospect not found in the project')
    if buyer.version != expected_version:
        raise ApiError(412, 'STALE_REVISION', 'prospect changed. Review the current version')
    if await session.scalar(select(CommercialProspectLink.id).where(
        *project_links(workspace_id, project_id), CommercialProspectLink.buyer_id == buyer.id,
    )):
        raise ApiError(409, 'INVALID_STATE', 'prospect already linked')
    reviewer = await session.scalar(select(Membership.id).where(
        eligible_owner_predicate(workspace_id), Membership.user_id == actor_id,
        Membership.roles.overlap(['reviewer', 'workspace_admin']),
    ).with_for_update(read=True))
    if reviewer is None:
        raise ApiError(403, 'PERMISSION_DENIED', 'current reviewer required')
    # Both projects may review the same company concurrently. Reuse only its exact company ID.
    await session.execute(insert(CommercialAccount).values(id=uuid4(), workspace_id=workspace_id,
        company_id=buyer.company_id).on_conflict_do_nothing(index_elements=['workspace_id', 'company_id']))
    account_id = await session.scalar(select(CommercialAccount.id).where(
        CommercialAccount.workspace_id == workspace_id, CommercialAccount.company_id == buyer.company_id,
    ))
    link = CommercialProspectLink(workspace_id=workspace_id, project_id=project_id, buyer_id=buyer.id,
                                  company_id=buyer.company_id, account_id=account_id, buyer_version=buyer.version,
                                  reviewer_membership_id=reviewer, reason=payload.reason)
    session.add(link)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor_id,
                 action='commercial.prospect_linked', entity_type='commercial_prospect_link', entity_id=link.id,
                 detail_digest=canonical_hash({'account_id': str(account_id), 'buyer_id': str(buyer.id),
                                               'buyer_version': buyer.version, 'reason': payload.reason}))
    return await read_link(session, workspace_id, project_id, link.id)


def _opportunities(workspace_id, project_id, account_id):
    return select(CommercialOpportunity).where(
        CommercialOpportunity.workspace_id == workspace_id, CommercialOpportunity.project_id == project_id,
        CommercialOpportunity.account_id == account_id,
    )


async def require_account(session, workspace_id, project_id, account_id):
    linked = await session.scalar(select(CommercialProspectLink.id).where(
        *project_links(workspace_id, project_id), CommercialProspectLink.account_id == account_id,
    ))
    if linked is None:
        raise ApiError(404, 'NOT_FOUND', 'commercial account not found in the project')


async def list_opportunities(session, workspace_id, project_id, account_id, offset, limit, opportunity_id=None):
    query = _opportunities(workspace_id, project_id, account_id)
    if opportunity_id is not None:
        query = query.where(CommercialOpportunity.id == opportunity_id)
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = (await session.scalars(query.order_by(CommercialOpportunity.created_at.desc(), CommercialOpportunity.id)
                                  .offset(offset).limit(limit))).all()
    return {'items': [opportunity_data(row) for row in rows], 'offset': offset, 'limit': limit, 'total': total}


async def load_opportunity(session, workspace_id, project_id, account_id, opportunity_id, *, write=False):
    query = _opportunities(workspace_id, project_id, account_id).where(CommercialOpportunity.id == opportunity_id)
    row = await session.scalar(query.with_for_update() if write else query)
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'opportunity not found in the account')
    return row


def opportunity_data(row):
    return OpportunityView.model_validate(row).model_dump(mode='json')


async def require_eligible_owner(session, workspace_id, project_id, membership_id):
    query = select(Membership.id).where(eligible_owner_predicate(workspace_id), Membership.id == membership_id)
    if unit_access_enabled(workspace_id):
        query = query.where(allowed_project(workspace_id, project_id, Membership.user_id))
    if not await session.scalar(query.with_for_update(read=True)):
        raise ApiError(422, 'INVALID_REQUEST', 'choose an active workspace owner with project access')


async def save_opportunity(session, workspace_id, project_id, account_id, actor_id, payload, *, row=None):
    if row is None or row.owner_membership_id != payload.owner_membership_id:
        await require_eligible_owner(session, workspace_id, project_id, payload.owner_membership_id)
    create = row is None
    values = payload.model_dump()
    if create:
        row = CommercialOpportunity(workspace_id=workspace_id, project_id=project_id, account_id=account_id, **values)
        session.add(row)
    else:
        for field, value in values.items():
            setattr(row, field, value)
        row.version += 1
    await session.flush()
    await session.refresh(row)
    append_audit(session, workspace_id=workspace_id, actor_id=actor_id,
                 action='commercial.opportunity_created' if create else 'commercial.opportunity_updated',
                 entity_type='commercial_opportunity', entity_id=row.id,
                 detail_digest=canonical_hash({'version': row.version, **payload.model_dump(mode='json')}))
    return row
