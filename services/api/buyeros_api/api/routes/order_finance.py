"""Project operations readback from the selected local feed."""
from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import text

from ...services.order_finance import Snapshot, reconcile
from ...services.project_access import current_project_unit, lock_unit_access, unit_access_enabled
from ..auth import Principal, get_principal
from ..deps import tenant_scoped
from ..errors import ApiError, envelope
from .commercial import authorize

router = APIRouter(prefix='/v1/workspaces/{workspace_id}/projects/{project_id}/order-finance', include_in_schema=False)


@router.get('')
async def read_orders(workspace_id: UUID, project_id: UUID, request: Request, principal: Principal = Depends(get_principal),
                      start: date | None = None, end: date | None = None, revision: int | None = Query(None, gt=0), summary: bool = False):
    if (start is None) != (end is None) or (start and not 0 < (end-start).days <= 366):
        raise ApiError(422, 'INVALID_REQUEST', 'Choose a reporting period of up to 366 days.')
    selected = getattr(request.app.state, 'order_finance_projects', {}).get((workspace_id, project_id))
    if not selected or not unit_access_enabled(workspace_id):
        raise ApiError(404, 'NOT_FOUND', 'Order and finance feed unavailable')
    unit, connection = selected
    params = {'ws':workspace_id, 'project':project_id, 'unit':unit, 'connection':connection, 'revision':revision}
    async with tenant_scoped(workspace_id) as session:
        await lock_unit_access(session, workspace_id)
        await authorize(session, principal, workspace_id, project_id, 'listCommercialAccounts')
        if await current_project_unit(session, workspace_id, project_id) != unit:
            raise ApiError(404, 'NOT_FOUND', 'Order and finance feed unavailable')
        row = (await session.execute(text('''SELECT f.label,f.account_id,
            latest.observed_at,latest.available,confirmed.revision,confirmed.observed_at AS confirmed_at,confirmed.snapshot
            FROM ops_pilot.feeds f
            LEFT JOIN LATERAL (
                SELECT o.observed_at,o.snapshot IS NOT NULL AS available FROM ops_pilot.observations o
                WHERE (o.workspace_id,o.unit_id,o.connection_id)=(f.workspace_id,f.unit_id,f.connection_id)
                ORDER BY o.revision DESC LIMIT 1
            ) latest ON true
            LEFT JOIN LATERAL (
                SELECT o.revision,o.observed_at,o.snapshot FROM ops_pilot.observations o
                WHERE (o.workspace_id,o.unit_id,o.connection_id)=(f.workspace_id,f.unit_id,f.connection_id)
                    AND o.snapshot IS NOT NULL AND (CAST(:revision AS integer) IS NULL OR o.revision=:revision)
                ORDER BY o.revision DESC LIMIT 1
            ) confirmed ON true
            WHERE f.workspace_id=:ws AND f.project_id=:project AND f.unit_id=:unit AND f.connection_id=:connection'''),
            params)).mappings().one_or_none()
    if row is None or (revision is not None and row['revision'] is None):
        raise ApiError(404, 'NOT_FOUND', 'Order and finance evidence unavailable')
    data = {key: value for key, value in row.items() if key != 'snapshot'}
    data['status'] = 'current' if row['available'] else 'unavailable'
    if row['snapshot'] is None:
        return envelope({**data, 'period':None, 'report':None, 'evidence':None}, request.state.request_id)
    facts = Snapshot.model_validate(row['snapshot'])
    if start is None:
        current = facts.business_date
        start = current.replace(day=1)
        end = date(current.year + (current.month == 12), current.month % 12 + 1, 1)
    report = reconcile(facts,start,end)
    data['period'] = {'start':start,'end':end}
    if summary:
        orders = report['orders']
        data['report'] = {'totals':report['totals'], 'confirmed_orders':len(orders),
                          'orders_awaiting_fulfilment':sum(any(line['outstanding']>0 for line in order['lines']) for order in orders)}
    else:
        data.update(report=report, evidence=facts.model_dump(mode='json'))
    return envelope(data, request.state.request_id)
