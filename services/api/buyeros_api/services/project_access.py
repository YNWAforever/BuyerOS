"""Project authorization for the disposable business-unit rollout rehearsal."""
from contextvars import ContextVar
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import aliased

from ..api.errors import ApiError
from ..db.business_units import PlannedUnitGrant, ProjectUnitReview
from ..db.icp import Project
from ..db.models import Membership
from .membership_admin import lock_membership_admin

# The fixture runner binds the exact workspace. Hosted runtime has no activation path yet.
unit_access_fixture: ContextVar[UUID | None] = ContextVar('unit_access_fixture', default=None)


def unit_access_enabled(workspace_id):
    return workspace_id is not None and unit_access_fixture.get() == workspace_id


def allowed_project(workspace_id, project_id, actor_id):
    review, grant, member = ProjectUnitReview, PlannedUnitGrant, aliased(Membership)
    decision = select(and_(grant.active, grant.membership_version == member.version)).join(member, and_(
        member.workspace_id == grant.workspace_id, member.id == grant.membership_id,
    )).where(grant.workspace_id == workspace_id, grant.unit_id == review.unit_id, member.user_id == actor_id,
             member.active.is_(True)).order_by(grant.version.desc()).limit(1).correlate(review, Membership)
    latest = select(or_(review.unit_id.is_(None), decision.scalar_subquery().is_(True))).where(
        review.workspace_id == workspace_id, review.project_id == project_id,
    ).order_by(review.version.desc()).limit(1).correlate_except(review)
    return func.coalesce(latest.scalar_subquery(), True)


async def current_project_unit(session, workspace_id, project_id):
    return await session.scalar(select(ProjectUnitReview.unit_id).where(
        ProjectUnitReview.workspace_id == workspace_id, ProjectUnitReview.project_id == project_id,
    ).order_by(ProjectUnitReview.version.desc()).limit(1))


async def lock_unit_access(session, workspace_id):
    if unit_access_enabled(workspace_id):
        # Serialize writes with assignment reviews, grant changes and membership revocation.
        await lock_membership_admin(session, workspace_id, shared=True)


async def project_access_allowed(session, workspace_id, project_id, actor_id):
    if not unit_access_enabled(workspace_id):
        return True
    return bool(await session.scalar(select(Project.id).where(Project.workspace_id == workspace_id,
        Project.id == project_id, allowed_project(workspace_id, Project.id, actor_id))))


async def worker_project_access_allowed(research_engine, workspace_id, project_id, actor_id):
    """The worker holds the shared review lock. The API role alone reads grants."""
    if not unit_access_enabled(workspace_id):
        return True
    if research_engine is None:
        return False
    from ..db.session import tenant_session
    async with tenant_session(research_engine, workspace_id, read_only=True) as session:
        return await project_access_allowed(session, workspace_id, project_id, actor_id)


async def require_project_access(session, workspace_id, project_id, actor_id, *, write=False):
    if write:
        await lock_unit_access(session, workspace_id)
    if not await project_access_allowed(session, workspace_id, project_id, actor_id):
        raise ApiError(404, 'NOT_FOUND', 'project not found')


async def require_record_project(session, workspace_id, model, record_id, actor_id, *, write=False):
    if not unit_access_enabled(workspace_id):
        return
    if write:
        await lock_unit_access(session, workspace_id)
    accessible = await session.scalar(select(model.id).where(model.workspace_id == workspace_id, model.id == record_id,
        model.project_id.is_not(None), allowed_project(workspace_id, model.project_id, actor_id)))
    if accessible is None:
        raise ApiError(404, 'NOT_FOUND', 'record not found')
