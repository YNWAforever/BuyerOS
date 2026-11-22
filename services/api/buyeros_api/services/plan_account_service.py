"""Track an account's independent participation in each plan that uses it."""
from uuid import uuid4

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert

from ..api.commercial_schemas import PlanAccountMembership
from ..api.errors import ApiError
from ..db.buyers import Company
from ..db.commercial import CommercialAccount, CommercialPlanAccount
from ..db.icp import canonical_hash
from .audit_service import append_audit
from .commercial_service import account_data, account_records, require_account
from .market_plan_service import load_plan


def plan_account_records(workspace_id, project_id, plan_id, *, available=False):
    link = CommercialPlanAccount
    return account_records(workspace_id, project_id).join(link, and_(
        link.workspace_id == workspace_id, link.project_id == project_id,
        link.plan_id == plan_id, link.account_id == CommercialAccount.id,
    ), isouter=available).where(link.active.is_not(True) if available else link.active.is_(True))


async def list_plan_accounts(session, workspace_id, project_id, plan_id, *, available, search, offset, limit):
    await load_plan(session, workspace_id, project_id, plan_id)
    query = plan_account_records(workspace_id, project_id, plan_id, available=available).add_columns(CommercialPlanAccount.version)
    if search:
        query = query.where(or_(Company.display_name.icontains(search, autoescape=True),
                               Company.legal_name.icontains(search, autoescape=True),
                               Company.domain.icontains(search, autoescape=True)))
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = (await session.execute(query.order_by(Company.display_name, Company.legal_name, CommercialAccount.id)
                                  .offset(offset).limit(limit))).all()
    return {'items': [{'account': account_data(account, prospect, company), 'version': version or 0}
                      for account, prospect, company, version in rows], 'offset': offset, 'limit': limit, 'total': total}


async def change_plan_account(session, workspace_id, project_id, plan_id, account_id, actor_id, payload):
    await load_plan(session, workspace_id, project_id, plan_id)
    await require_account(session, workspace_id, project_id, account_id)
    link = CommercialPlanAccount
    if payload.expected_version == 0 and payload.active:
        statement = insert(link).values(id=uuid4(), workspace_id=workspace_id, project_id=project_id,
                                       plan_id=plan_id, account_id=account_id).on_conflict_do_nothing(
            index_elements=['workspace_id', 'project_id', 'plan_id', 'account_id'])
    else:
        statement = update(link).where(link.workspace_id == workspace_id, link.project_id == project_id,
            link.plan_id == plan_id, link.account_id == account_id, link.version == payload.expected_version,
            link.active.is_not(payload.active)).values(active=payload.active, version=link.version + 1)
    row = await session.scalar(statement.returning(link))
    if row is None:
        raise ApiError(412, 'STALE_REVISION', 'Account participation changed. Refresh the account list.')
    data = PlanAccountMembership.model_validate(row).model_dump(mode='json')
    append_audit(session, workspace_id=workspace_id, actor_id=actor_id,
                 action='commercial.plan_account_added' if row.active else 'commercial.plan_account_removed',
                 entity_type='commercial_plan_account', entity_id=row.id, detail_digest=canonical_hash(data))
    return data
