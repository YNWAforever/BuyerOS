"""Review planned unit access before it becomes an authorization boundary."""
from sqlalchemy import and_, func, select

from ..api.business_unit_schemas import BusinessUnitView, PlannedGrantView, ProjectUnitReviewView
from ..api.errors import ApiError
from ..db.business_units import BusinessUnit, PlannedUnitGrant, ProjectUnitReview
from ..db.icp import Project, canonical_hash
from ..db.models import Membership
from .audit_service import append_audit


async def page(session, query, view, offset, limit):
    count = select(func.count()).select_from(query.order_by(None).subquery())
    items = (await session.scalars(query.offset(offset).limit(limit))).all()
    total = await session.scalar(count)
    return {'items': [view.model_validate(row).model_dump(mode='json') for row in items],
            'offset': offset, 'limit': limit, 'total': total, 'mode': 'planned'}


async def list_units(session, workspace_id, offset, limit):
    query = select(BusinessUnit).where(BusinessUnit.workspace_id == workspace_id).order_by(func.lower(BusinessUnit.name), BusinessUnit.id)
    return await page(session, query, BusinessUnitView, offset, limit)


async def require_unit(session, workspace_id, unit_id):
    name = await session.scalar(select(BusinessUnit.name).where(BusinessUnit.workspace_id == workspace_id, BusinessUnit.id == unit_id))
    if name is None:
        raise ApiError(404, 'NOT_FOUND', 'Business unit not found in this workspace.')
    return name


async def create_unit(session, workspace_id, actor, payload):
    if await session.scalar(select(BusinessUnit.id).where(BusinessUnit.workspace_id == workspace_id,
                                                          func.lower(BusinessUnit.name) == func.lower(payload.name))):
        raise ApiError(409, 'INVALID_STATE', 'A business unit with this name already exists.')
    row = BusinessUnit(workspace_id=workspace_id, name=payload.name)
    session.add(row)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor, action='business_unit.created',
                 entity_type='business_unit', entity_id=row.id, reason=payload.reason)
    return BusinessUnitView.model_validate(row).model_dump(mode='json')


async def list_grants(session, workspace_id, unit_id, offset, limit):
    await require_unit(session, workspace_id, unit_id)
    grant = PlannedUnitGrant
    latest = select(grant.id).where(grant.workspace_id == workspace_id, grant.unit_id == unit_id).distinct(
        grant.membership_id).order_by(grant.membership_id, grant.version.desc())
    query = select(grant).where(grant.workspace_id == workspace_id, grant.id.in_(latest)).order_by(grant.membership_id)
    return await page(session, query, PlannedGrantView, offset, limit)


async def review_grant(session, workspace_id, unit_id, membership_id, actor, payload):
    await require_unit(session, workspace_id, unit_id)
    membership = await session.scalar(select(Membership).where(Membership.workspace_id == workspace_id,
        Membership.id == membership_id).with_for_update(read=True))
    if membership is None:
        raise ApiError(404, 'NOT_FOUND', 'Membership not found in this workspace.')
    grant = PlannedUnitGrant
    latest = await session.scalar(select(grant).where(grant.workspace_id == workspace_id, grant.unit_id == unit_id,
        grant.membership_id == membership_id).order_by(grant.version.desc()).limit(1))
    version = latest.version if latest else 0
    if version != payload.expected_version or membership.version != payload.membership_version:
        raise ApiError(412, 'STALE_REVISION', 'The grant or membership changed. Reload before reviewing.')
    if payload.active and not membership.active:
        raise ApiError(409, 'INVALID_STATE', 'Choose a current active membership.')
    row = grant(workspace_id=workspace_id, unit_id=unit_id, membership_id=membership.id,
                membership_version=membership.version, version=version + 1, active=payload.active,
                reviewed_by=actor, reason=payload.reason)
    session.add(row)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor, action='business_unit.planned_grant_reviewed',
                 entity_type='planned_unit_grant', entity_id=row.id, reason=payload.reason,
                 detail_digest=canonical_hash(payload.model_dump(mode='json')))
    return PlannedGrantView.model_validate(row).model_dump(mode='json')


async def load_project(session, workspace_id, project_id, *, write=False):
    query = select(Project.id, Project.status, Project.version).where(Project.workspace_id == workspace_id, Project.id == project_id)
    row = (await session.execute(query.with_for_update(read=True) if write else query)).one_or_none()
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'Project not found in this workspace.')
    return row


def project_reviews(workspace_id, project_id):
    return select(ProjectUnitReview).where(ProjectUnitReview.workspace_id == workspace_id,
        ProjectUnitReview.project_id == project_id).order_by(ProjectUnitReview.version.desc())


async def list_project_reviews(session, workspace_id, project_id, offset, limit):
    project = await load_project(session, workspace_id, project_id)
    review = ProjectUnitReview
    query = project_reviews(workspace_id, project_id)
    rows = (await session.execute(query.add_columns(BusinessUnit.name, func.count().over()).outerjoin(BusinessUnit, and_(
        BusinessUnit.workspace_id == review.workspace_id, BusinessUnit.id == review.unit_id,
    )).offset(offset).limit(limit))).all()
    items = [project_review_data(row, name) for row, name, _ in rows]
    total = rows[0][2] if rows else 0
    if not rows and offset:
        total = await session.scalar(select(func.count()).select_from(query.order_by(None).subquery()))
    return {'items': items, 'offset': offset, 'limit': limit, 'total': total, 'version': total,
            'project_version': project.version, 'mode': 'planned'}


def project_review_data(review, name):
    return ProjectUnitReviewView.model_validate(review).model_copy(update={'unit_name': name}).model_dump(mode='json')


async def review_project_unit(session, workspace_id, project_id, actor, payload):
    project = await load_project(session, workspace_id, project_id, write=True)
    if project.status != 'active':
        raise ApiError(409, 'INVALID_STATE', 'The project is archived.')
    latest = await session.scalar(project_reviews(workspace_id, project_id).limit(1))
    version = latest.version if latest else 0
    if version != payload.expected_version or project.version != payload.project_version:
        raise ApiError(412, 'STALE_REVISION', 'The project or its assignment review changed. Reload before reviewing.')
    unit_name = await require_unit(session, workspace_id, payload.unit_id) if payload.unit_id is not None else None
    row = ProjectUnitReview(workspace_id=workspace_id, project_id=project_id, unit_id=payload.unit_id,
        project_version=project.version, version=version + 1, reviewed_by=actor, reason=payload.reason)
    session.add(row)
    await session.flush()
    append_audit(session, workspace_id=workspace_id, actor_id=actor, action='business_unit.project_assignment_reviewed',
                 entity_type='project_unit_review', entity_id=row.id, reason=payload.reason,
                 detail_digest=canonical_hash(payload.model_dump(mode='json')))
    return project_review_data(row, unit_name)
