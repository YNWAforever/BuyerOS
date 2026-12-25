"""Fail-closed, purpose-specific policy and suppression evaluation (BO-009)."""
import re
import uuid
from hashlib import sha256
from datetime import datetime, timezone

from sqlalchemy import and_, func, or_, select, text, update

from ..api.errors import ApiError
from ..db.buyers import Company
from ..db.icp import Project
from ..db.policy import PURPOSES, PolicyDecision, Suppression
from .policy_activation_read import latest_head as latest_policy_head
from .policy_activation_read import resolve_approved_policy_terms
from .policy_activation_terms import match_policy_use
from ..api.policy_activation_schemas import PolicyUseContext
from ..db.runs import ContactPoint

_RANK = {"permitted": 0, "requires_review": 1, "blocked": 2}


def effective_decision(decisions: list[dict], purpose: str) -> str:
    """Most restrictive provided status for one purpose; absence is unknown."""
    relevant = [d["status"] for d in decisions if d.get("purpose") == purpose and d.get("status") in _RANK]
    return max(relevant, key=lambda status: _RANK[status]) if relevant else "unknown"


def normalize_domain(value: str) -> str:
    domain = value.strip().rstrip(".").lower()
    try:
        domain = domain.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise ApiError(422, "INVALID_REQUEST", "invalid normalized domain") from exc
    if len(domain) > 255 or not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", domain):
        raise ApiError(422, "INVALID_REQUEST", "invalid normalized domain")
    return domain


async def policy_workspace_lock(session, workspace_id: uuid.UUID) -> None:
    """Serialize current-policy decisions with writes through transaction commit."""
    lock_id = int.from_bytes(sha256(f"policy-gate:{workspace_id}".encode()).digest()[:8], "big", signed=True)
    await session.execute(select(func.pg_advisory_xact_lock(lock_id)))


async def validate_subject(session, *, workspace_id: uuid.UUID, subject_type: str, subject_id: uuid.UUID):
    model = {"project": Project, "company": Company, "contact_point": ContactPoint}.get(subject_type)
    if model is None:
        raise ApiError(422, "INVALID_REQUEST", "unsupported subject_type")
    row = (await session.execute(select(model).where(model.workspace_id == workspace_id, model.id == subject_id))).scalar_one_or_none()
    if row is None:
        raise ApiError(404, "NOT_FOUND", "subject not found")
    return row


async def quarantine_contacts_for_suppression(session, *, workspace_id: uuid.UUID,
                                               subject_type: str, subject_id: uuid.UUID | None,
                                               normalized_domain: str | None) -> int:
    """Keep existing contact results, but hide them on a newly active suppression.

    Removal never reverses this quarantine; a separate reviewed revalidation is required.
    """
    if subject_type == "contact_point" and subject_id is not None:
        condition = ContactPoint.id == subject_id
    elif subject_type == "company" and subject_id is not None:
        condition = ContactPoint.company_id == subject_id
    elif subject_type == "domain" and normalized_domain is not None:
        companies = select(Company.id).where(Company.workspace_id == workspace_id,
                                             func.lower(Company.domain) == normalized_domain)
        condition = ContactPoint.company_id.in_(companies)
    else:
        return 0
    result = await session.execute(
        update(ContactPoint).where(ContactPoint.workspace_id == workspace_id,
                                   ContactPoint.quarantined.is_(False), condition)
        .values(quarantined=True)
    )
    return result.rowcount or 0


def policy_data(item: PolicyDecision) -> dict:
    data = {
        "id": str(item.id), "workspace_id": str(item.workspace_id), "version": item.version,
        "created_at": item.created_at.isoformat(), "updated_at": item.updated_at.isoformat(),
        "data_mode": "live", "subject_type": item.subject_type, "subject_id": str(item.subject_id),
        "controller_scope_id": str(item.controller_scope_id), "purpose": item.purpose,
        "status": item.status, "policy_version": item.policy_version,
        "basis_reference": item.basis_reference, "provenance": item.provenance,
        "countries": item.countries, "expires_at": item.expires_at.isoformat(),
        "retention_days": item.retention_days, "decision_author_id": str(item.decision_author_id),
    }
    if item.supersedes_id is not None:
        data["supersedes_id"] = str(item.supersedes_id)
    return data


def suppression_data(item: Suppression) -> dict:
    data = {
        "id": str(item.id), "workspace_id": str(item.workspace_id), "version": item.version,
        "created_at": item.created_at.isoformat(), "updated_at": item.updated_at.isoformat(),
        "data_mode": "live", "subject_type": item.subject_type,
        "controller_scope_id": str(item.controller_scope_id), "purposes": item.purposes,
        "reason": item.reason, "active": item.active, "actor_id": str(item.actor_id),
    }
    if item.subject_id is not None:data["subject_id"] = str(item.subject_id)
    if item.normalized_domain is not None:data["normalized_domain"] = item.normalized_domain
    if item.source_reference is not None:data["source_reference"] = item.source_reference
    if item.expires_at is not None:data["expires_at"] = item.expires_at.isoformat()
    if item.removed_reason is not None:data["removed_reason"] = item.removed_reason
    if item.removed_at is not None:data["removed_at"] = item.removed_at.isoformat()
    return data


async def evaluate_current_policy(session, subject: dict, purpose: str, now: datetime,
                                  *, use_context: PolicyUseContext | None = None) -> dict:
    """Mutation authorization retains its existing workspace lock."""
    return await _evaluate_current_policy(session,subject,purpose,now,lock_workspace=True,use_context=use_context)


async def evaluate_current_policy_readonly(session, subject: dict, purpose: str, now: datetime,
                                           *, use_context: PolicyUseContext | None = None) -> dict:
    """Current DB read snapshot; never usable to authorize an unlocked mutation.

    A receipt read can be nested in a parent fit/policy mutation transaction.
    Acquiring the same advisory lock on its independent connection would wait
    on its own parent forever. Only an actual read-only transaction may use
    this snapshot; persistence/admission still recheck through the locked gate.
    """
    if (await session.execute(text("SELECT current_setting('transaction_read_only')"))).scalar_one()!='on':
        raise ValueError('read-only current policy transaction required')
    return await _evaluate_current_policy(session,subject,purpose,now,lock_workspace=False,use_context=use_context)

_CONTROLLED_PURPOSES = {"account_research", "contact_research", "draft_preparation", "outreach"}
_SUPPRESSION_PURPOSES = {"contact_research", "draft_preparation", "outreach", "export_contacts"}


async def _row_set_decision(session, rows, *, purpose: str, now: datetime,
                            use_context: PolicyUseContext | None,
                            terms_cache: dict[uuid.UUID, object | None]) -> dict:
    active, unproven = [], False
    for row in rows:
        if row.expires_at <= now:
            continue
        if row.status == "permitted" and purpose in _CONTROLLED_PURPOSES:
            # Controlled use needs its exact canonical context; a manual
            # permit cannot stand in for verified provider terms.
            if use_context is None:
                unproven = True
                continue
            if row.id not in terms_cache:
                terms_cache[row.id] = await resolve_approved_policy_terms(session, row, now)
            terms = terms_cache[row.id]
            if terms is None or not match_policy_use(terms, use_context, now):
                unproven = True
                continue
        active.append(row.status)
    expired = any(row.expires_at <= now for row in rows)
    status = effective_decision([{"purpose": purpose, "status": value} for value in active], purpose)
    if (expired or unproven) and status == "permitted":
        status = "unknown"
    reasons = {"permitted": [], "blocked": ["policy_blocked"], "requires_review": ["policy_review_required"], "unknown": ["policy_unknown"]}
    return {"status": status, "allowed": status == "permitted", "reason_codes": reasons[status]}


async def evaluate_contact_policies(session, *, workspace_id: uuid.UUID, project_id: uuid.UUID,
                                    company_id: uuid.UUID, contact_ids: list[uuid.UUID],
                                    purpose: str, now: datetime,
                                    use_contexts: dict[uuid.UUID, PolicyUseContext]) -> dict[uuid.UUID, dict]:
    """Evaluate retained contacts from one locked policy snapshot.

    Project/company decisions and proof are shared. Contact-specific decisions,
    use contexts and suppressions remain independently checked per contact.
    """
    if purpose not in PURPOSES or now.tzinfo is None:
        raise ValueError("purpose and timezone-aware now are required")
    contact_ids = list(dict.fromkeys(contact_ids))
    if not contact_ids:
        return {}
    await policy_workspace_lock(session, workspace_id)
    now = max(now, datetime.now(timezone.utc))
    company = (await session.execute(select(Company).where(
        Company.workspace_id == workspace_id, Company.id == company_id,
    ))).scalar_one_or_none()
    if company is None:
        unknown = {"status": "unknown", "allowed": False, "reason_codes": ["subject_unresolved"]}
        return {contact_id: dict(unknown) for contact_id in contact_ids}
    domain = None
    if company.domain:
        try:
            domain = normalize_domain(company.domain)
        except ApiError:
            unknown = {"status": "unknown", "allowed": False, "reason_codes": ["domain_unverified"]}
            return {contact_id: dict(unknown) for contact_id in contact_ids}
    shared = or_(
        and_(PolicyDecision.subject_type == "project", PolicyDecision.subject_id == project_id),
        and_(PolicyDecision.subject_type == "company", PolicyDecision.subject_id == company_id),
    )
    conditions = [shared]
    if contact_ids:
        conditions.append(and_(PolicyDecision.subject_type == "contact_point",
                               PolicyDecision.subject_id.in_(contact_ids)))
    rows = (await session.execute(
        select(PolicyDecision).where(
            PolicyDecision.workspace_id == workspace_id,
            PolicyDecision.controller_scope_id == workspace_id,
            PolicyDecision.purpose == purpose, or_(*conditions),
        )
        .distinct(PolicyDecision.subject_type, PolicyDecision.subject_id)
        .order_by(PolicyDecision.subject_type, PolicyDecision.subject_id, PolicyDecision.version.desc(),
                  PolicyDecision.created_at.desc(), PolicyDecision.id.desc())
    )).scalars().all()
    shared_rows = [row for row in rows if row.subject_type in {"project", "company"}]
    by_contact = {contact_id: [] for contact_id in contact_ids}
    for row in rows:
        if row.subject_type == "contact_point" and row.subject_id in by_contact:
            by_contact[row.subject_id].append(row)

    shared_suppression, suppressed_contacts = False, set()
    if purpose in _SUPPRESSION_PURPOSES:
        suppress_conditions = [
            and_(Suppression.subject_type == "company", Suppression.subject_id == company_id),
            and_(Suppression.subject_type == "contact_point", Suppression.subject_id.in_(contact_ids)),
        ]
        if domain:
            suppress_conditions.append(and_(Suppression.subject_type == "domain",
                                            Suppression.normalized_domain == domain))
        suppressions = (await session.execute(
            select(Suppression.subject_type, Suppression.subject_id).where(
                Suppression.workspace_id == workspace_id,
                Suppression.controller_scope_id == workspace_id, Suppression.active.is_(True),
                or_(Suppression.expires_at.is_(None), Suppression.expires_at > now),
                Suppression.purposes.any(purpose), or_(*suppress_conditions),
            )
        )).all()
        for subject_type, subject_id in suppressions:
            if subject_type in {"company", "domain"}:
                shared_suppression = True
            elif subject_type == "contact_point" and subject_id in by_contact:
                suppressed_contacts.add(subject_id)

    terms_cache = {}
    results = {}
    suppressed = {"status": "suppressed", "allowed": False, "reason_codes": ["suppression_active"]}
    for contact_id in contact_ids:
        if shared_suppression or contact_id in suppressed_contacts:
            results[contact_id] = dict(suppressed)
            continue
        results[contact_id] = await _row_set_decision(
            session, [*shared_rows, *by_contact[contact_id]], purpose=purpose, now=now,
            use_context=use_contexts.get(contact_id), terms_cache=terms_cache,
        )
    return results


async def _evaluate_current_policy(session, subject: dict, purpose: str, now: datetime, *,
                                   lock_workspace: bool, use_context: PolicyUseContext | None = None) -> dict:
    """Synchronous current gate. Caller supplies server-resolved IDs in a tenant-scoped transaction."""
    if purpose not in PURPOSES or now.tzinfo is None:
        raise ValueError("purpose and timezone-aware now are required")
    workspace_id = uuid.UUID(str(subject["workspace_id"]))
    controller_id = uuid.UUID(str(subject.get("controller_scope_id") or workspace_id))
    if controller_id != workspace_id:
        return {"status": "unknown", "allowed": False, "reason_codes": ["controller_scope_unverified"]}
    if lock_workspace:await policy_workspace_lock(session, workspace_id)
    # A request may have waited behind a revoke/approval transaction. Its
    # arrival timestamp must not keep an expired grant alive after that wait.
    now = max(now, datetime.now(timezone.utc))
    domain = None
    if subject.get("company_id"):
        company = (await session.execute(select(Company).where(
            Company.workspace_id == workspace_id,
            Company.id == uuid.UUID(str(subject["company_id"]))
        ))).scalar_one_or_none()
        if company is None:
            return {"status": "unknown", "allowed": False, "reason_codes": ["subject_unresolved"]}
        if company.domain:
            try:
                domain = normalize_domain(company.domain)
            except ApiError:
                return {"status": "unknown", "allowed": False, "reason_codes": ["domain_unverified"]}
        if subject.get("normalized_domain") and normalize_domain(subject["normalized_domain"]) != domain:
            return {"status": "unknown", "allowed": False, "reason_codes": ["domain_mismatch"]}
    scopes = []
    for kind, key in (("project", "project_id"), ("company", "company_id"), ("contact_point", "contact_point_id")):
        if subject.get(key):scopes.append((kind, uuid.UUID(str(subject[key]))))
    if not scopes:
        return {"status": "unknown", "allowed": False, "reason_codes": ["subject_unresolved"]}
    conditions = [and_(PolicyDecision.subject_type == kind, PolicyDecision.subject_id == value) for kind, value in scopes]
    rows = (await session.execute(
        select(PolicyDecision).where(PolicyDecision.workspace_id == workspace_id,
                                     PolicyDecision.controller_scope_id == controller_id,
                                     PolicyDecision.purpose == purpose, or_(*conditions))
        .distinct(PolicyDecision.subject_type, PolicyDecision.subject_id)
        .order_by(PolicyDecision.subject_type, PolicyDecision.subject_id, PolicyDecision.version.desc(),
                  PolicyDecision.created_at.desc(), PolicyDecision.id.desc())
    )).scalars().all()
    decision = await _row_set_decision(session, rows, purpose=purpose, now=now,
                                       use_context=use_context, terms_cache={})
    suppressions = []
    if purpose in _SUPPRESSION_PURPOSES:
        suppress_conditions = []
        if subject.get("company_id"):
            suppress_conditions.append(and_(Suppression.subject_type == "company", Suppression.subject_id == uuid.UUID(str(subject["company_id"]))))
        if subject.get("contact_point_id"):
            suppress_conditions.append(and_(Suppression.subject_type == "contact_point", Suppression.subject_id == uuid.UUID(str(subject["contact_point_id"]))))
        if domain:suppress_conditions.append(and_(Suppression.subject_type == "domain", Suppression.normalized_domain == domain))
        if suppress_conditions:
            suppressions = (await session.execute(
                select(Suppression.id).where(Suppression.workspace_id == workspace_id,
                    Suppression.controller_scope_id == controller_id, Suppression.active.is_(True),
                    or_(Suppression.expires_at.is_(None), Suppression.expires_at > now),
                    Suppression.purposes.any(purpose), or_(*suppress_conditions)).limit(1)
            )).scalars().all()
    if suppressions:
        return {"status": "suppressed", "allowed": False, "reason_codes": ["suppression_active"]}
    return decision


__all__ = ["PURPOSES", "effective_decision", "evaluate_contact_policies", "evaluate_current_policy", "normalize_domain", "policy_workspace_lock", "quarantine_contacts_for_suppression", "policy_data", "suppression_data", "validate_subject"]
