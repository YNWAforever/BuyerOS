"""Resolve saved navigation references against the discussion's own project."""
import re
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import or_, select

from ..db.conversation_connections import DriveConnection
from ..db.icp import IcpVersion
from ..db.ingestion import OfferDocument
from ..db.runs import SearchRun
from .conversation_connections import SOURCE as DRIVE_SOURCE
from .conversation_reply import UUID as UUID_PATTERN, VERSIONED_DOCUMENT, unavailable_source
from .project_access import unit_access_enabled


DOCUMENT = re.compile(rf'document:({UUID_PATTERN})')
FACT = re.compile(rf'fact:(document|profile):({UUID_PATTERN}):({UUID_PATTERN})')
RUN = re.compile(rf'run:({UUID_PATTERN})')


async def project_links(session, workspace_id, project_id, sources, runs, *, require_all=False):
    if not unit_access_enabled(workspace_id) or not (sources or runs):
        return sources, runs
    requested = {item['id'] for item in sources} | {f"run:{item['id']}" for item in runs}
    allowed = {f'results:{project_id}'}
    doc_ids, profile_ids, run_ids, pins = set(), set(), set(), []
    drive_ids = set()
    for value in requested:
        if match := DOCUMENT.fullmatch(value):
            doc_ids.add(UUID(match[1]))
        elif match := FACT.fullmatch(value):
            owners = doc_ids if match[1] == 'document' else profile_ids
            owners.add(UUID(match[2]))
        elif match := VERSIONED_DOCUMENT.fullmatch(value):
            doc_ids.add(UUID(match[1]))
            profile_ids.add(UUID(match[3]))
            pins.append(match)
        elif match := RUN.fullmatch(value):
            run_ids.add(UUID(match[1]))
        elif DRIVE_SOURCE.fullmatch(value):
            drive_ids.add(value)

    def scoped(model, *columns):
        return select(*columns).where(model.workspace_id == workspace_id, model.project_id == project_id)

    versions, profile_documents = {}, {}
    if doc_ids:
        doc = OfferDocument
        query = scoped(doc, doc.id, doc.version, doc.fact_candidates).where(doc.id.in_(doc_ids),
            doc.status != 'deleted', doc.deleted_at.is_(None),
            or_(doc.retention_until.is_(None), doc.retention_until > datetime.now(timezone.utc)))
        for identity, version, candidates in await session.execute(query):
            allowed.add(f'document:{identity}')
            versions[str(identity)] = version
            allowed.update(f'fact:document:{identity}:{fact["id"]}' for fact in candidates
                           if isinstance(fact, dict) and 'id' in fact)
    if profile_ids:
        query = scoped(IcpVersion, IcpVersion.id, IcpVersion.content['offer_facts'],
                       IcpVersion.content['offer_document_ids']).where(IcpVersion.id.in_(profile_ids))
        for identity, facts, documents in await session.execute(query):
            profile_documents[str(identity)] = set(documents or [])
            allowed.update(f'fact:profile:{identity}:{fact["id"]}' for fact in facts or []
                           if isinstance(fact, dict) and 'id' in fact)
    for pin in pins:
        if versions.get(pin[1]) == int(pin[2]) and pin[1] in profile_documents.get(pin[3], ()):
            allowed.add(pin[0])
    if run_ids:
        identities = await session.scalars(scoped(SearchRun, SearchRun.id).where(SearchRun.id.in_(run_ids)))
        allowed.update(f'run:{identity}' for identity in identities)
    if drive_ids:
        generation = await session.scalar(scoped(DriveConnection, DriveConnection.generation).where(
            DriveConnection.connected.is_(True)))
        allowed.update(value for value in drive_ids if value.split(':')[1] == str(generation))
    if require_all and not requested.issubset(allowed):
        raise unavailable_source()
    return ([item for item in sources if item['id'] in allowed],
            [item for item in runs if f"run:{item['id']}" in allowed])
