"""Bounded, read-only project search for the Go TO Market OS shell."""

from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel
from sqlalchemy import or_, select

from ...db.buyers import Company, ProjectBuyer
from ...db.commercial import CommercialAccount, CommercialOpportunity
from ...services.commercial_service import account_records
from ...db.conversation_threads import ConversationThread as Thread
from ...db.icp import Project
from ...db.ingestion import OfferDocument
from ...services.conversation_access import not_found, sales_enabled, shared, thread_scope, thread_text_matches
from ...services.project_access import require_project_access
from ..auth import Principal, get_principal
from ..deps import load_membership, permission_for_roles, tenant_scoped
from ..errors import ApiError, envelope
from ..lead_schemas import LeadEnvelope

router = APIRouter(prefix='/v1/workspaces/{workspace_id}/projects/{project_id}', tags=['project-search'])
RESULT_LIMIT = 8


class ProjectSearchItem(BaseModel):
    id: UUID
    title: str
    domain: str | None = None
    revision: int | None = None
    dated_at: datetime | None = None
    account_id: UUID | None = None


class ProjectSearchGroup(BaseModel):
    items: list[ProjectSearchItem]
    more: bool


class ProjectSearchView(BaseModel):
    workspace_id: UUID
    project_id: UUID
    groups: dict[Literal['prospect', 'account', 'opportunity', 'document', 'discussion'], ProjectSearchGroup]


@router.get('/search', operation_id='searchProjectRecords', response_model=LeadEnvelope[ProjectSearchView],
            response_model_exclude_unset=True)
async def search_project(workspace_id: UUID, project_id: UUID, request: Request, response: Response,
                         q: str = Query(min_length=2, max_length=200), include_commercial: bool = False,
                         principal: Principal = Depends(get_principal)):
    if not sales_enabled(workspace_id):
        raise not_found()
    query = q.strip()
    if len(query) < 2 or '\x00' in query:
        raise ApiError(422, 'INVALID_REQUEST', 'a search term of at least two characters is required')
    response.headers['Cache-Control'] = 'private, no-store'
    try:
        reference = UUID(query)
    except ValueError:
        reference = None
    groups = {}
    async with tenant_scoped(workspace_id) as session:
        member = await load_membership(session, principal=principal, workspace_id=workspace_id)
        roles = member['roles']
        project = await session.scalar(select(Project.id).where(
            Project.workspace_id == workspace_id, Project.id == project_id))
        if project is None or not permission_for_roles(roles, 'getProject'):
            raise not_found()
        await require_project_access(session, workspace_id, project_id, member['user_id'])
        company_match = or_(Company.display_name.icontains(query, autoescape=True),
                            Company.legal_name.icontains(query, autoescape=True),
                            Company.domain.icontains(query, autoescape=True),
                            Company.registry_id.icontains(query, autoescape=True))
        if permission_for_roles(roles, 'getBuyer'):
            match = ProjectBuyer.id == reference if reference else company_match
            rows = (await session.execute(select(ProjectBuyer.id, Company.display_name, Company.domain).join(
                Company, (Company.workspace_id == ProjectBuyer.workspace_id) & (Company.id == ProjectBuyer.company_id)
            ).where(ProjectBuyer.workspace_id == workspace_id, ProjectBuyer.project_id == project_id, match)
                .order_by(Company.display_name, ProjectBuyer.id).limit(RESULT_LIMIT + 1))).all()
            groups['prospect'] = {'items': [dict(id=row.id, title=row.display_name, domain=row.domain)
                                            for row in rows[:RESULT_LIMIT]], 'more': len(rows) > RESULT_LIMIT}
        if include_commercial and permission_for_roles(roles, 'listCommercialAccounts'):
            match = CommercialAccount.id == reference if reference else company_match
            account_query = account_records(workspace_id, project_id).with_only_columns(
                CommercialAccount.id, Company.display_name, Company.domain, maintain_column_froms=True)
            accounts = (await session.execute(account_query.where(match)
                .order_by(Company.display_name, CommercialAccount.id).limit(RESULT_LIMIT + 1))).all()
            groups['account'] = {'items': [dict(id=row.id, title=row.display_name, domain=row.domain)
                                            for row in accounts[:RESULT_LIMIT]], 'more': len(accounts) > RESULT_LIMIT}
        if include_commercial and permission_for_roles(roles, 'listCommercialOpportunities'):
            opportunity = CommercialOpportunity
            match = opportunity.id == reference if reference else opportunity.name.icontains(query, autoescape=True)
            opportunities = (await session.execute(select(opportunity.id, opportunity.name, opportunity.account_id,
                opportunity.version, opportunity.updated_at).where(opportunity.workspace_id == workspace_id,
                    opportunity.project_id == project_id, match)
                .order_by(opportunity.name, opportunity.id).limit(RESULT_LIMIT + 1))).all()
            groups['opportunity'] = {'items': [dict(id=row.id, title=row.name, account_id=row.account_id,
                revision=row.version, dated_at=row.updated_at) for row in opportunities[:RESULT_LIMIT]],
                'more': len(opportunities) > RESULT_LIMIT}
        if permission_for_roles(roles, 'getOfferDocument'):
            match = OfferDocument.id == reference if reference else OfferDocument.filename.icontains(query, autoescape=True)
            rows = (await session.execute(select(OfferDocument.id, OfferDocument.filename, OfferDocument.version,
                                                  OfferDocument.updated_at).where(
                OfferDocument.workspace_id == workspace_id, OfferDocument.project_id == project_id,
                OfferDocument.deleted_at.is_(None), OfferDocument.status == 'ready',
                OfferDocument.retention_until > datetime.now(timezone.utc), match
            ).order_by(OfferDocument.updated_at.desc(), OfferDocument.id).limit(RESULT_LIMIT + 1))).all()
            groups['document'] = {'items': [dict(id=row.id, title=row.filename, revision=row.version, dated_at=row.updated_at)
                                            for row in rows[:RESULT_LIMIT]], 'more': len(rows) > RESULT_LIMIT}
        actor = member['user_id']
        match = Thread.id == reference if reference else thread_text_matches(query)
        rows = (await session.execute(select(Thread.id, Thread.title, Thread.updated_at).where(
            *thread_scope(workspace_id, project_id), or_(Thread.owner_user_id == actor, shared(actor)), match
        ).order_by(Thread.updated_at.desc(), Thread.id).limit(RESULT_LIMIT + 1))).all()
        groups['discussion'] = {'items': [dict(id=row.id, title=row.title, dated_at=row.updated_at)
                                          for row in rows[:RESULT_LIMIT]], 'more': len(rows) > RESULT_LIMIT}
    return envelope(dict(workspace_id=workspace_id, project_id=project_id, groups=groups), request.state.request_id)
