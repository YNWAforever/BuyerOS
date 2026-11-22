"""Bounded, read-only project search for the Go TO Market OS shell."""

from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import or_, select

from ...db.buyers import Company, ProjectBuyer
from ...db.conversation_threads import ConversationThread as Thread
from ...db.icp import Project
from ...db.ingestion import OfferDocument
from ...services.conversation_access import not_found, sales_enabled, shared, thread_scope, thread_text_matches
from ..auth import Principal, get_principal
from ..deps import load_membership, permission_for_roles, tenant_scoped
from ..errors import ApiError, envelope

router = APIRouter(prefix='/v1/workspaces/{workspace_id}/projects/{project_id}', tags=['project-search'])
RESULT_LIMIT = 8


@router.get('/search', operation_id='searchProjectRecords')
async def search_project(workspace_id: UUID, project_id: UUID, request: Request, response: Response,
                         q: str = Query(min_length=2, max_length=200), principal: Principal = Depends(get_principal)):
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
        if permission_for_roles(roles, 'getBuyer'):
            match = ProjectBuyer.id == reference if reference else or_(
                Company.display_name.icontains(query, autoescape=True),
                Company.legal_name.icontains(query, autoescape=True),
                Company.domain.icontains(query, autoescape=True),
                Company.registry_id.icontains(query, autoescape=True))
            rows = (await session.execute(select(ProjectBuyer.id, Company.display_name, Company.domain).join(
                Company, (Company.workspace_id == ProjectBuyer.workspace_id) & (Company.id == ProjectBuyer.company_id)
            ).where(ProjectBuyer.workspace_id == workspace_id, ProjectBuyer.project_id == project_id, match)
                .order_by(Company.display_name, ProjectBuyer.id).limit(RESULT_LIMIT + 1))).all()
            groups['prospect'] = {'items': [dict(id=row.id, title=row.display_name, domain=row.domain)
                                            for row in rows[:RESULT_LIMIT]], 'more': len(rows) > RESULT_LIMIT}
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
