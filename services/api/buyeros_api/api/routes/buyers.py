import uuid

from ...services.membership_directory import eligible_owner_predicate
from fastapi import APIRouter, Depends, Header, Query, Request, Response

from ...services.project_access import require_project_access, require_record_project
from ..auth import Principal, get_principal
from ..errors import ApiError, envelope
from ..schemas import BuyerSourceCheckCreate, BuyerUpdate, SnapshotCreate

router = APIRouter(prefix="/v1/workspaces/{workspace_id}", tags=["buyers"])


@router.get("/projects/{project_id}/buyers")
async def list_buyers(
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    snapshot_id: uuid.UUID,
    request: Request,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
    principal: Principal = Depends(get_principal),
) -> dict:
    from datetime import datetime, timezone

    from sqlalchemy import func, select

    from ...db.buyers import BuyerSnapshot, BuyerSnapshotItem, Company, ProjectBuyer
    from ...services.buyer_read import view_many
    from ..deps import load_membership, permission_for_roles, tenant_scoped

    if set(request.query_params) - {"snapshot_id", "offset", "limit"}:
        raise ApiError(422, "INVALID_REQUEST", "create a new snapshot when filters change")
    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_project_access(session, workspace_id, project_id, membership["user_id"])
        if not permission_for_roles(membership["roles"], "listBuyers"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        # The contract reads a page from a server-owned immutable snapshot, not a live query.
        snapshot = (
            await session.execute(
                select(BuyerSnapshot).where(
                    BuyerSnapshot.workspace_id == workspace_id,
                    BuyerSnapshot.project_id == project_id,
                    BuyerSnapshot.id == snapshot_id,
                )
            )
        ).scalar_one_or_none()
        if snapshot is None or snapshot.actor_user_id != membership["user_id"]:
            raise ApiError(404, "NOT_FOUND", "buyer snapshot not found")
        if snapshot.expires_at is None or snapshot.expires_at <= datetime.now(timezone.utc):
            raise ApiError(404, "NOT_FOUND", "buyer snapshot not found")
        total = (
            await session.execute(
                select(func.count()).select_from(BuyerSnapshotItem).where(
                    BuyerSnapshotItem.workspace_id == workspace_id,
                    BuyerSnapshotItem.project_id == project_id,
                    BuyerSnapshotItem.snapshot_id == snapshot_id,
                )
            )
        ).scalar_one()
        rows = (
            await session.execute(
                select(ProjectBuyer, Company)
                .join(Company, (Company.workspace_id == ProjectBuyer.workspace_id) & (Company.id == ProjectBuyer.company_id))
                .join(
                    BuyerSnapshotItem,
                    (BuyerSnapshotItem.workspace_id == ProjectBuyer.workspace_id)
                    & (BuyerSnapshotItem.buyer_id == ProjectBuyer.id),
                )
                .where(
                    BuyerSnapshotItem.workspace_id == workspace_id,
                    BuyerSnapshotItem.project_id == project_id,
                    BuyerSnapshotItem.snapshot_id == snapshot_id,
                )
                .order_by(BuyerSnapshotItem.ordinal)
                .offset(offset)
                .limit(limit)
            )
        ).all()
        if len(rows) != min(limit, max(0, total - offset)):
            raise ApiError(409, "SNAPSHOT_STALE", "buyer row unavailable; refresh the snapshot")
        items = await view_many(session, workspace_id=workspace_id, rows=rows)
        data = {
            "items": items,
            "snapshot_id": str(snapshot_id),
            "offset": offset,
            "limit": limit,
            "total": total,
            "expires_at": snapshot.expires_at.isoformat() if snapshot.expires_at else None,
        }
    return envelope(data, request.state.request_id)


@router.get("/buyers/{buyer_id}")
async def get_buyer(
    workspace_id: uuid.UUID, buyer_id: uuid.UUID, request: Request, principal: Principal = Depends(get_principal)
) -> dict:
    from sqlalchemy import select

    from ...db.buyers import Company, ProjectBuyer
    from ...services.buyer_read import view, contact_detail
    from ..deps import load_membership, permission_for_roles, tenant_scoped

    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_record_project(session, workspace_id, ProjectBuyer, buyer_id, membership["user_id"])
        if not permission_for_roles(membership["roles"], "getBuyer"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        row = (
            await session.execute(
                select(ProjectBuyer, Company)
                .join(
                    Company,
                    (Company.workspace_id == ProjectBuyer.workspace_id) & (Company.id == ProjectBuyer.company_id),
                )
                .where(ProjectBuyer.workspace_id == workspace_id, ProjectBuyer.id == buyer_id)
            )
        ).one_or_none()
        if row is None:
            raise ApiError(404, "NOT_FOUND", "buyer not found")
        buyer, company = row
        data = await view(session, workspace_id=workspace_id, buyer=buyer, company=company)
        if set(membership["roles"]) & {"operator", "reviewer", "workspace_admin"}:
            data["contacts"] = await contact_detail(session, workspace_id=workspace_id, buyer=buyer)
            from ...sales.contracts import Scope
            from ...services.buyer_management import reviewed_provider_fields
            data['reviewed_enrichment']=await reviewed_provider_fields(session,
                Scope(workspace_id=workspace_id,project_id=buyer.project_id,actor_id=membership['user_id']),buyer)
    return envelope(data, request.state.request_id)


@router.post("/projects/{project_id}/buyer-snapshots", status_code=201)
async def create_buyer_snapshot(
    workspace_id: uuid.UUID,
    project_id: uuid.UUID,
    payload: SnapshotCreate,
    request: Request,
    response: Response,
    principal: Principal = Depends(get_principal),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> dict:
    from datetime import datetime, timedelta, timezone

    from sqlalchemy import select

    from ...db.buyers import BuyerSnapshot, BuyerSnapshotItem
    from ...db.icp import Project
    from ...services.buyer_selection import filters_hash, materialize
    from ...services.buyer_view import snapshot_data
    from ..deps import load_membership, permission_for_roles, tenant_scoped
    from ..idempotency import begin_idempotency, complete_idempotency

    if not idempotency_key:
        raise ApiError(400, "INVALID_REQUEST", "Idempotency-Key header is required")
    body = payload.model_dump(mode="json")

    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_project_access(session, workspace_id, project_id, membership["user_id"], write=True)
        if not permission_for_roles(membership["roles"], "createBuyerSnapshot"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        project = (
            await session.execute(
                select(Project).where(Project.workspace_id == workspace_id, Project.id == project_id)
            )
        ).scalar_one_or_none()
        if project is None:
            raise ApiError(404, "NOT_FOUND", "project not found")
        outcome = await begin_idempotency(
            session, workspace_id=workspace_id, actor_id=membership["user_id"],
            operation_id=f"createBuyerSnapshot:{project_id}", key=idempotency_key, body=body,
        )
        if outcome.replay and outcome.response is not None:
            return envelope(outcome.response, request.state.request_id)
        ordered, matched, clipped = await materialize(
            session, workspace_id=workspace_id, project_id=project_id,
            filters=body["filters"], sort=body["sort"], limit=body["requested_limit"],
        )
        snapshot = BuyerSnapshot(
            workspace_id=workspace_id, project_id=project_id,
            filter_hash=filters_hash(body["filters"], body["sort"]),
            actor_user_id=membership["user_id"],
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=15),
        )
        session.add(snapshot)
        await session.flush()
        for ordinal, (buyer_id, buyer_version) in enumerate(ordered):
            session.add(
                BuyerSnapshotItem(
                    workspace_id=workspace_id, project_id=project_id, snapshot_id=snapshot.id,
                    ordinal=ordinal, buyer_id=buyer_id, buyer_version=buyer_version,
                )
            )
        await session.flush()
        data = snapshot_data(snapshot, sort=body["sort"], total=len(ordered), result_limit_reached=clipped)
        complete_idempotency(outcome, str(snapshot.id), response=data)
    return envelope(data, request.state.request_id)


@router.patch("/buyers/{buyer_id}")
async def update_buyer(
    workspace_id: uuid.UUID,
    buyer_id: uuid.UUID,
    payload: BuyerUpdate,
    request: Request,
    response: Response,
    principal: Principal = Depends(get_principal),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict:
    from sqlalchemy import select

    from ...db.buyers import Company, ProjectBuyer
    from ...db.models import Membership
    from ...services.buyer_read import view
    from ..deps import load_membership, permission_for_roles, tenant_scoped
    from ..idempotency import begin_idempotency, complete_idempotency, if_match_version

    if not idempotency_key:
        raise ApiError(400, "INVALID_REQUEST", "Idempotency-Key header is required")
    expected_version = if_match_version(if_match)
    body = payload.model_dump(mode="json")

    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_record_project(session, workspace_id, ProjectBuyer, buyer_id, membership["user_id"], write=True)
        if not permission_for_roles(membership["roles"], "updateBuyer"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        outcome = await begin_idempotency(
            session, workspace_id=workspace_id, actor_id=membership["user_id"],
            operation_id="updateBuyer", key=idempotency_key, body=body,
            target={"buyer_id": str(buyer_id)}, precondition=if_match,
        )
        buyer = (
            await session.execute(
                select(ProjectBuyer)
                .where(ProjectBuyer.workspace_id == workspace_id, ProjectBuyer.id == buyer_id)
                .with_for_update()
            )
        ).scalar_one_or_none()
        if buyer is None:
            raise ApiError(404, "NOT_FOUND", "buyer not found")
        company = (
            await session.execute(
                select(Company).where(Company.workspace_id == workspace_id, Company.id == buyer.company_id)
            )
        ).scalar_one()
        if outcome.replay:
            if outcome.response is None:
                raise ApiError(409, "IDEMPOTENCY_CONFLICT", "legacy buyer replay requires a new action key")
            response.headers["ETag"] = f'"{outcome.response["version"]}"'
            return envelope(outcome.response, request.state.request_id)
        if buyer.version != expected_version:
            raise ApiError(412, "STALE_REVISION", "buyer changed; reload it")
        if "owner_membership_id" in payload.model_fields_set:
            if payload.owner_membership_id is None:
                buyer.owner_user_id = None
            else:
                try:
                    owner_membership_id = uuid.UUID(payload.owner_membership_id)
                except ValueError as exc:
                    raise ApiError(422, "INVALID_REQUEST", "owner_membership_id must be a UUID") from exc
                owner = (
                    await session.execute(
                        select(Membership).where(
                            Membership.id == owner_membership_id,
                            eligible_owner_predicate(workspace_id),
                        )
                    )
                ).scalar_one_or_none()
                if owner is None:
                    raise ApiError(422, "INVALID_REQUEST", "owner_membership_id is not an active member")
                buyer.owner_user_id = owner.user_id
        from ...services.buyer_management import update_buyer_note
        await update_buyer_note(session,buyer,expected_version,
            payload.note if 'note' in payload.model_fields_set else buyer.note)
        data = await view(session, workspace_id=workspace_id, buyer=buyer, company=company)
        complete_idempotency(outcome, str(buyer.id), response=data)
        response.headers["ETag"] = f'"{buyer.version}"'
    return envelope(data, request.state.request_id)


@router.get("/buyers/{buyer_id}/evidence")
async def list_buyer_evidence(
    workspace_id: uuid.UUID,
    buyer_id: uuid.UUID,
    request: Request,
    offset: int = Query(default=0, ge=0),
    limit: int = 20,
    principal: Principal = Depends(get_principal),
) -> dict:
    from sqlalchemy import func, select

    from ...db.buyers import Evidence, ProjectBuyer, SourceDocument
    from ...db.runs import RawCandidate
    from ...services.buyer_view import current_evidence_data
    from ..deps import load_membership, permission_for_roles, tenant_scoped

    limit = max(1, min(limit, 100))
    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_record_project(session, workspace_id, ProjectBuyer, buyer_id, membership["user_id"])
        if not permission_for_roles(membership["roles"], "listBuyerEvidence"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        buyer = (
            await session.execute(
                select(ProjectBuyer).where(ProjectBuyer.workspace_id == workspace_id, ProjectBuyer.id == buyer_id)
            )
        ).scalar_one_or_none()
        if buyer is None:
            raise ApiError(404, "NOT_FOUND", "buyer not found")
        total = (
            await session.execute(
                select(func.count())
                .select_from(Evidence)
                .where(
                    Evidence.workspace_id == workspace_id,
                    Evidence.project_id == buyer.project_id,
                    Evidence.company_id == buyer.company_id,
                )
            )
        ).scalar_one()
        rows = (
            await session.execute(
                select(Evidence, SourceDocument, RawCandidate.canonical_company_id)
                .outerjoin(
                    SourceDocument,
                    (SourceDocument.workspace_id == Evidence.workspace_id)
                    & (SourceDocument.id == Evidence.source_document_id),
                )
                .outerjoin(
                    RawCandidate,
                    (RawCandidate.workspace_id == Evidence.workspace_id)
                    & (RawCandidate.id == Evidence.raw_candidate_id),
                )
                .where(
                    Evidence.workspace_id == workspace_id,
                    Evidence.project_id == buyer.project_id,
                    Evidence.company_id == buyer.company_id,
                )
                .order_by(Evidence.created_at, Evidence.id)
                .offset(offset)
                .limit(limit)
            )
        ).all()
        items = [await current_evidence_data(session, workspace_id=workspace_id,
                    evidence=evidence, source=source, mapped_company_id=company_id, buyer_id=buyer.id)
                 for evidence, source, company_id in rows]
    return envelope({"items": items, "offset": offset, "limit": limit, "total": total}, request.state.request_id)


@router.get("/evidence/{evidence_id}")
async def get_evidence(
    workspace_id: uuid.UUID,
    evidence_id: uuid.UUID,
    request: Request,
    principal: Principal = Depends(get_principal),
) -> dict:
    from sqlalchemy import select

    from ...db.buyers import Evidence, SourceDocument
    from ...db.runs import RawCandidate
    from ...services.buyer_view import current_evidence_data
    from ..deps import load_membership, permission_for_roles, tenant_scoped

    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_record_project(session, workspace_id, Evidence, evidence_id, membership["user_id"])
        if not permission_for_roles(membership["roles"], "getEvidence"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        row = (
            await session.execute(
                select(Evidence, SourceDocument, RawCandidate.canonical_company_id)
                .outerjoin(
                    SourceDocument,
                    (SourceDocument.workspace_id == Evidence.workspace_id)
                    & (SourceDocument.id == Evidence.source_document_id),
                )
                .outerjoin(
                    RawCandidate,
                    (RawCandidate.workspace_id == Evidence.workspace_id)
                    & (RawCandidate.id == Evidence.raw_candidate_id),
                )
                .where(Evidence.workspace_id == workspace_id, Evidence.id == evidence_id)
            )
        ).one_or_none()
        if row is None:
            raise ApiError(404, "NOT_FOUND", "evidence not found")
        evidence, source, company_id = row
        data = await current_evidence_data(session, workspace_id=workspace_id,
            evidence=evidence, source=source, mapped_company_id=company_id)
    return envelope(data, request.state.request_id)


def _buyer_source_check_data(check) -> dict:
    return {
        "id": str(check.id),
        "workspace_id": str(check.workspace_id),
        "project_id": str(check.project_id),
        "buyer_id": str(check.buyer_id),
        "checked_on": check.checked_on.isoformat(),
        "grade": check.grade,
        "rationale": check.rationale,
        "limitations": check.limitations,
        "sources": list(check.sources),
        "recorded_by_user_id": str(check.recorded_by_user_id),
        "created_at": check.created_at.isoformat(),
    }


@router.get("/buyers/{buyer_id}/source-checks")
async def list_buyer_source_checks(
    workspace_id: uuid.UUID,
    buyer_id: uuid.UUID,
    request: Request,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1),
    principal: Principal = Depends(get_principal),
) -> dict:
    from sqlalchemy import func, select

    from ...db.buyers import BuyerSourceCheck, ProjectBuyer
    from ..deps import load_membership, permission_for_roles, tenant_scoped

    limit = min(limit, 100)
    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_record_project(session, workspace_id, ProjectBuyer, buyer_id, membership["user_id"])
        if not permission_for_roles(membership["roles"], "listBuyerEvidence"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        buyer = (
            await session.execute(
                select(ProjectBuyer).where(
                    ProjectBuyer.workspace_id == workspace_id,
                    ProjectBuyer.id == buyer_id,
                )
            )
        ).scalar_one_or_none()
        if buyer is None:
            raise ApiError(404, "NOT_FOUND", "buyer not found")
        scope = (
            BuyerSourceCheck.workspace_id == workspace_id,
            BuyerSourceCheck.project_id == buyer.project_id,
            BuyerSourceCheck.buyer_id == buyer.id,
        )
        total = (
            await session.execute(
                select(func.count()).select_from(BuyerSourceCheck).where(*scope)
            )
        ).scalar_one()
        rows = (
            await session.execute(
                select(BuyerSourceCheck)
                .where(*scope)
                .order_by(BuyerSourceCheck.created_at, BuyerSourceCheck.id)
                .offset(offset)
                .limit(limit)
            )
        ).scalars().all()
        data = {
            "items": [_buyer_source_check_data(row) for row in rows],
            "offset": offset,
            "limit": limit,
            "total": total,
        }
    return envelope(data, request.state.request_id)


@router.post("/buyers/{buyer_id}/source-checks", status_code=201)
async def create_buyer_source_check(
    workspace_id: uuid.UUID,
    buyer_id: uuid.UUID,
    payload: BuyerSourceCheckCreate,
    request: Request,
    principal: Principal = Depends(get_principal),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> dict:
    from sqlalchemy import select

    from ...db.buyers import BuyerSourceCheck, ProjectBuyer
    from ..deps import load_membership, permission_for_roles, tenant_scoped
    from ..idempotency import begin_idempotency, complete_idempotency

    if not idempotency_key:
        raise ApiError(400, "INVALID_REQUEST", "Idempotency-Key header is required")
    body = payload.model_dump(mode="json")

    async with tenant_scoped(workspace_id) as session:
        membership = await load_membership(session, principal=principal, workspace_id=workspace_id)
        await require_record_project(session, workspace_id, ProjectBuyer, buyer_id, membership["user_id"], write=True)
        if not permission_for_roles(membership["roles"], "updateBuyer"):
            raise ApiError(403, "PERMISSION_DENIED", "insufficient role")
        buyer = (
            await session.execute(
                select(ProjectBuyer).where(
                    ProjectBuyer.workspace_id == workspace_id,
                    ProjectBuyer.id == buyer_id,
                )
            )
        ).scalar_one_or_none()
        if buyer is None:
            raise ApiError(404, "NOT_FOUND", "buyer not found")
        outcome = await begin_idempotency(
            session,
            workspace_id=workspace_id,
            actor_id=membership["user_id"],
            operation_id="createBuyerSourceCheck",
            key=idempotency_key,
            body=body,
            target={"buyer_id": str(buyer.id)},
        )
        if outcome.replay:
            if outcome.response is None:
                raise ApiError(409, "IDEMPOTENCY_CONFLICT", "source check replay has no canonical response")
            return envelope(outcome.response, request.state.request_id)

        record = BuyerSourceCheck(
            workspace_id=workspace_id,
            project_id=buyer.project_id,
            buyer_id=buyer.id,
            checked_on=payload.checked_on,
            grade=payload.grade,
            rationale=payload.rationale,
            limitations=payload.limitations,
            sources=[source.model_dump(mode="json") for source in payload.sources],
            recorded_by_user_id=membership["user_id"],
        )
        session.add(record)
        await session.flush()
        data = _buyer_source_check_data(record)
        complete_idempotency(outcome, str(record.id), response=data)
    return envelope(data, request.state.request_id)
