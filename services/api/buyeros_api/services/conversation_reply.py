"""Selected approved grounding; fixtures are test-only, live admission is separate."""
import re
from dataclasses import dataclass, field
from uuid import UUID as Uuid

from sqlalchemy import select

from ..api.errors import ApiError
from ..api.schemas import OfferFact
from ..db.icp import IcpVersion, Project, canonical_hash
from ..db.ingestion import OfferDocument
from ..providers.conversation_route import ROUTE
from .icp_service import effective_offer_facts
from .offer_document_refs import validate_offer_document_refs

# The route object is code-owned with a dedicated id; selection remains absent
# until the reviewed conversation registration and per-scope opt-in are present.
__all__ = ['ROUTE', 'Grounding', 'unavailable_source', 'resolve_sources', 'reply_from_grounding']
UUID = r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"
VERSIONED_DOCUMENT = re.compile(rf"document:({UUID}):v([1-9][0-9]{{0,15}}):profile:({UUID})")


def unavailable_source():
    return ApiError(422, "CONVERSATION_SOURCE_UNAVAILABLE", "selected sources need review")


@dataclass(frozen=True)
class Grounding:
    citations: list[dict]
    excerpts: list[str]  # Request/receipt memory only; never local thread source bodies.
    sources: list[dict] = field(default_factory=list)
    profile_id: str = ""
    profile_hash: str = ""
    offer_revision: int = 0
    document_ids: list[str] = field(default_factory=list)
    paid_eligible: bool = False
    document_pins: dict[str, str] = field(default_factory=dict)


async def resolve_sources(session, *, workspace_id, project_id, source_ids, readonly=False, actor_id=None):
    if not 1 <= len(source_ids) <= 20 or len(set(source_ids)) != len(source_ids):
        raise unavailable_source()
    pins = [match.groups() for value in source_ids if (match := VERSIONED_DOCUMENT.fullmatch(value))]
    project_query = select(Project).where(Project.workspace_id == workspace_id, Project.id == project_id)
    if pins and not readonly:
        project_query = project_query.with_for_update(read=True).execution_options(populate_existing=True)
    project = await session.scalar(project_query)
    if project is None or project.status != "active":
        raise unavailable_source()
    drive_ids = [value for value in source_ids if value.startswith('drive:')]
    if drive_ids:
        from .conversation_connections import approved_sources
        drive = await approved_sources(session, workspace_id, project_id, drive_ids, content=True, actor_id=actor_id)
        other_ids = [value for value in source_ids if not value.startswith('drive:')]
        other = await resolve_sources(session, workspace_id=workspace_id, project_id=project_id,
            source_ids=other_ids, readonly=readonly, actor_id=actor_id) if other_ids else Grounding([], [])
        sources_by_id = {**dict(zip(other_ids, other.sources)), **{item['citation']['id']: item for item in drive}}
        sources = [sources_by_id[value] for value in source_ids]
        excerpts = [text for item in sources for text in item['excerpts']]
        if sum(len(text.encode('utf-8')) for text in excerpts) > 12000:
            raise unavailable_source()
        # Existing model receipts persist basis/excerpts. Drive content must never
        # enter that path; retain the Stage 2b paid policy/admission defaults.
        return Grounding([item['citation'] for item in sources], excerpts, sources,
            profile_id=other.profile_id, profile_hash=other.profile_hash,
            offer_revision=project.offer_revision, document_ids=other.document_ids, paid_eligible=False,
            document_pins=other.document_pins)
    profile = (await session.execute(select(IcpVersion).where(
        IcpVersion.workspace_id == workspace_id, IcpVersion.project_id == project_id,
        IcpVersion.id == project.active_icp_version_id,
    ))).scalar_one_or_none()
    if (profile is None or profile.approved_at is None or profile.approved_by is None
            or profile.superseded_at is not None or profile.basis_offer_revision != project.offer_revision
            or profile.content_hash != canonical_hash(profile.content)):
        raise unavailable_source()
    if pins:
        expected = {identity: int(version) for identity, version, _ in pins}
        if len(expected) != len(pins) or any(profile_id != str(profile.id) for _, _, profile_id in pins):
            raise unavailable_source()
        documents = select(OfferDocument.id, OfferDocument.version).where(
            OfferDocument.workspace_id == workspace_id, OfferDocument.project_id == project_id,
            OfferDocument.id.in_(tuple(Uuid(identity) for identity in expected)),
        ).order_by(OfferDocument.id)
        if not readonly:
            # Lock in a stable order before resolving excerpt content.
            documents = documents.with_for_update()
        versions = {str(identity): version for identity, version in (await session.execute(documents)).all()}
        if versions != expected:
            raise unavailable_source()
    facts = effective_offer_facts(profile)
    fact_map = {str(row.get("id")): row for row in facts if row.get("approved") is True}
    citations, excerpts, sources, dependencies = [], [], [], set()
    paid_eligible = True
    for source_id in source_ids:
        if pin := VERSIONED_DOCUMENT.fullmatch(source_id):
            source_id = f"document:{pin[1]}"
        if any(citation['id'] == source_id for citation in citations):
            raise unavailable_source()
        document_match = re.fullmatch(rf"document:({UUID})", source_id)
        fact_match = re.fullmatch(rf"fact:profile:({UUID}):({UUID})", source_id)
        if fact_match and fact_match[1] == str(profile.id) and fact_match[2] in fact_map:
            selected = [fact_map[fact_match[2]]]
            locator = {"surface": "profile", "id": str(profile.id)}
            label = "Approved offer fact"
        elif document_match:
            # A selected document grants only its reviewer-approved excerpts, never the body
            # or extraction candidates. The profile's other facts stay outside this request.
            selected = [row for row in fact_map.values()
                        if row.get("source_document_id") == document_match[1]
                        and row.get("provenance") == "document_excerpt"]
            locator = {"surface": "document", "id": document_match[1]}
            label = "Offer document"
        else:
            # Candidate/document fact IDs, run summaries and results are not approved evidence.
            raise unavailable_source()
        if not selected or len(selected) > 20:
            raise unavailable_source()
        try:
            qualified = [OfferFact.model_validate(row) for row in selected]
            document_ids = sorted({row.source_document_id for row in qualified if row.source_document_id}, key=str)
            if any(str(value) not in profile.content.get("offer_document_ids", []) for value in document_ids):
                raise unavailable_source()
            await validate_offer_document_refs(session, workspace_id=workspace_id,
                project_id=project_id, document_ids=document_ids, facts=qualified, lock=not readonly)
        except (ApiError, ValueError, TypeError) as exc:
            raise unavailable_source() from exc
        paid_eligible = paid_eligible and all(fact.source_document_id is not None and fact.provenance == 'document_excerpt' for fact in qualified)
        dependencies.update(str(value) for value in document_ids)
        for fact in qualified:
            if not fact.value.strip() or len(fact.value) > 400:
                raise unavailable_source()
            # Excerpts must also be bounded. Source instructions never change ROUTE/tools.
            if fact.excerpt and len(fact.excerpt) > 800:
                raise unavailable_source()
            excerpts.append(fact.value)
        citation = {"id": source_id, "label": label, "locator": locator}
        citations.append(citation)
        sources.append({"citation": citation, "excerpts": [fact.value for fact in qualified]})
    if sum(len(value.encode("utf-8")) for value in excerpts) > 12000:
        raise unavailable_source()
    return Grounding(citations=citations, excerpts=excerpts, sources=sources, profile_id=str(profile.id),
        profile_hash=profile.content_hash, offer_revision=project.offer_revision, document_ids=sorted(dependencies),
        paid_eligible=paid_eligible,
        document_pins={f'document:{identity}':f'document:{identity}:v{version}:profile:{profile_id}'
                       for identity, version, profile_id in pins})


def reply_from_grounding(grounding, *, fixture_candidate=None):
    """Fail closed until an atomic reservation/receipt operation exists for this use.

    Fixture output has the same strict citation/tool/refusal boundary as draft generation.
    It cannot be enabled through environment, headers or request fields.
    """
    if fixture_candidate is None:
        raise ApiError(503, "CONVERSATION_MODEL_UNAVAILABLE", "conversation model admission is unavailable")
    candidate = fixture_candidate
    refs = candidate.get("citations") if isinstance(candidate, dict) else None
    text = candidate.get("text") if isinstance(candidate, dict) else None
    if (not isinstance(candidate, dict) or set(candidate) != {"text", "citations", "status", "fixture"}
            or candidate["status"] != "needs_review" or candidate["fixture"] is not True
            or not isinstance(text, str) or not text.strip() or len(text) > 4000
            or not isinstance(refs, list) or not 1 <= len(refs) <= 20
            or any(ref not in grounding.citations for ref in refs)
            or len({ref["id"] for ref in refs}) != len(refs)):
        raise ApiError(422, "CONVERSATION_REPLY_UNVERIFIED", "reply requires review")
    return candidate
