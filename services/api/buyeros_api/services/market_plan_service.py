"""Project market plans and their pinned offer and profile basis."""
from sqlalchemy import and_, func, select

from ..api.commercial_schemas import MarketPlanBasis, MarketPlanView
from ..api.errors import ApiError
from ..db.commercial import CommercialMarketPlan
from ..db.icp import IcpVersion, Project, canonical_hash
from .audit_service import append_audit
from .commercial_service import require_eligible_owner


async def reviewed_basis(session, workspace_id, project_id):
    row = (await session.execute(select(Project, IcpVersion).join(IcpVersion, and_(
        IcpVersion.workspace_id == Project.workspace_id,
        IcpVersion.project_id == Project.id,
        IcpVersion.id == Project.active_icp_version_id,
        IcpVersion.basis_offer_revision == Project.offer_revision,
    )).where(Project.workspace_id == workspace_id, Project.id == project_id, Project.status == 'active',
             IcpVersion.approved_at.is_not(None), IcpVersion.approved_by.is_not(None),
             IcpVersion.superseded_at.is_(None)))).one_or_none()
    if row is None:
        return None
    project, profile = row
    if not isinstance(profile.content, dict) or profile.content_hash != canonical_hash(profile.content):
        return None
    reviewed_markets = profile.content.get('markets')
    if not isinstance(reviewed_markets, list):
        return None
    return MarketPlanBasis(profile_id=profile.id, profile_number=profile.number, profile_hash=profile.content_hash,
                           offer_revision=project.offer_revision, offer_snapshot=project.offer,
                           markets=[market for market in dict.fromkeys(project.markets) if market in reviewed_markets])


def _plans(workspace_id, project_id):
    return select(CommercialMarketPlan).where(CommercialMarketPlan.workspace_id == workspace_id,
                                             CommercialMarketPlan.project_id == project_id)


def plan_data(row):
    return MarketPlanView.model_validate(row).model_dump(mode='json')


async def list_plans(session, workspace_id, project_id, offset, limit, plan_id=None):
    query = _plans(workspace_id, project_id)
    if plan_id is not None:
        query = query.where(CommercialMarketPlan.id == plan_id)
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = (await session.scalars(query.order_by(CommercialMarketPlan.created_at.desc(), CommercialMarketPlan.id)
                                   .offset(offset).limit(limit))).all()
    basis = await reviewed_basis(session, workspace_id, project_id)
    return {'items': [plan_data(row) for row in rows], 'offset': offset, 'limit': limit, 'total': total,
            'reviewed_basis': basis.model_dump(mode='json') if basis else None}


async def load_plan(session, workspace_id, project_id, plan_id, *, write=False):
    query = _plans(workspace_id, project_id).where(CommercialMarketPlan.id == plan_id)
    row = await session.scalar(query.with_for_update() if write else query)
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'market plan not found in the project')
    return row


async def save_plan(session, workspace_id, project_id, actor_id, payload, *, row=None):
    """Creation runs while the route holds a shared lock on the project."""
    create = row is None
    if create or row.owner_membership_id != payload.owner_membership_id:
        await require_eligible_owner(session, workspace_id, project_id, payload.owner_membership_id)
    if create:
        basis = await reviewed_basis(session, workspace_id, project_id)
        if basis is None or (payload.profile_id, payload.profile_hash, payload.offer_revision) != (
            basis.profile_id, basis.profile_hash, basis.offer_revision,
        ):
            raise ApiError(412, 'STALE_REVISION', 'The reviewed offer changed. Reload market plans.')
        if payload.market not in basis.markets:
            raise ApiError(422, 'INVALID_REQUEST', 'Choose a market covered by the reviewed profile.')
        row = CommercialMarketPlan(workspace_id=workspace_id, project_id=project_id, **payload.model_dump(),
                                   profile_number=basis.profile_number, offer_snapshot=basis.offer_snapshot)
        session.add(row)
    else:
        for field, value in payload.model_dump().items():
            setattr(row, field, value)
        row.version += 1
    await session.flush()
    await session.refresh(row)
    append_audit(session, workspace_id=workspace_id, actor_id=actor_id,
                 action='commercial.market_plan_created' if create else 'commercial.market_plan_updated',
                 entity_type='commercial_market_plan', entity_id=row.id, detail_digest=canonical_hash(plan_data(row)))
    return row
