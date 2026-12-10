"""Private document I/O outside database transactions; fenced finalization."""
from __future__ import annotations

import asyncio
import uuid

from sqlalchemy import select

from buyeros_api.db.ingestion import OfferDocument
from buyeros_api.db.buyers import SourceDocument
from buyeros_api.db.outbox import OutboxEvent
from buyeros_api.db.models import Membership
from buyeros_api.api.deps import permission_for_roles
from .provider_context import execution_project_access_allowed, execution_session as tenant_session
from buyeros_api.services.project_access import unit_access_enabled
from buyeros_api.services.ingestion_service import document_candidate_facts, parse_candidate_facts, validate_upload
from buyeros_api.services.object_store import StoreUnavailable, get_private_store

from .leases import fence_ok
from .pdf_parser import PdfParserTimeout, parse_pdf_candidates

DOCUMENT_EVENTS = frozenset({"offer.parse", "offer.delete"})


async def execute_document(engine, workspace_id: uuid.UUID, intent_key: str,
                           generation: int, *, private_store=None, execution=None) -> str:
    async with tenant_session(engine, workspace_id, lock_unit=True) as session:
        if execution is not None and not await execution.guard(session):
            return "stale"
        event = (await session.execute(select(OutboxEvent).where(
            OutboxEvent.workspace_id == workspace_id, OutboxEvent.intent_key == intent_key,
        ).with_for_update())).scalar_one_or_none()
        if event is None:
            return "unknown_intent"
        if event.state in {"done", "failed"}:
            return "duplicate"
        if event.state != "dispatched":
            return "not_dispatched"
        if not fence_ok(generation, event.fencing_generation):
            return "stale"
        if event.event_type not in DOCUMENT_EVENTS:
            return "unknown_handler"
        try:
            document_id = uuid.UUID(event.payload["document_id"])
        except (KeyError, TypeError, ValueError):
            return "invalid_document_intent"
        if intent_key != f"{event.event_type}:{document_id}":
            return "invalid_document_intent"
        row = (await session.execute(select(OfferDocument).where(
            OfferDocument.workspace_id == workspace_id, OfferDocument.id == document_id,
        ))).scalar_one_or_none()
        if row is None:
            return "document_missing"
        kind, filename, media_type, digest = row.kind, row.filename, row.media_type, row.sha256
        status, object_key = row.status, row.object_key
        project_id, version = row.project_id, row.version
        event_type = event.event_type
        if event_type == "offer.delete" and status != "deleted":
            return "invalid_document_intent"
        actor_id = event.payload.get("actor_user_id")
        scoped = unit_access_enabled(workspace_id)
        check_actor = event_type == "offer.parse" and (execution is not None or actor_id is not None or scoped)
        if check_actor:
            if not await _parse_actor_current(session, workspace_id, project_id, actor_id, execution):
                return block_revoked_document(event, execution) if scoped else "actor_changed"

    # Storage egress can block. No tenant transaction or row lock crosses this boundary.
    if event_type == "offer.parse" and status == "deleted":
        result, facts = "deleted", []
    elif event_type == "offer.parse" and status != "quarantined":
        result, facts = "already_processed", []
    elif event_type == "offer.parse" and (kind != "upload" or not object_key or not digest):
        result, facts = "invalid_document", []
    elif event_type == "offer.delete" and not object_key:
        result, facts = "deleted", []
    else:
        try:
            store = private_store if private_store is not None else get_private_store(
                workspace_id, engine=engine, object_key=object_key,
            )
            if event_type == "offer.delete":
                await asyncio.wait_for(store.delete_private(object_key), timeout=45)
                result, facts = "deleted", []
            else:
                body = await asyncio.wait_for(store.get_private(object_key), timeout=45)
                if scoped and not await document_access_current(
                        engine, workspace_id, project_id, uuid.UUID(actor_id), execution):
                    result, facts = "actor_changed", []
                else:
                    upload = validate_upload(filename, media_type, body, digest)
                    result = "parsed"
                    facts = (await asyncio.to_thread(parse_pdf_candidates, upload)
                             if upload.kind == "pdf" else parse_candidate_facts(upload))
        except PdfParserTimeout:
            result, facts = "parser_timeout", []
        except StoreUnavailable:
            return "storage_unavailable"
        except ValueError:
            if event_type == "offer.delete":
                return "storage_unavailable"
            result, facts = "invalid_document", []
        except Exception:
            return "storage_unavailable"

    async with tenant_session(engine, workspace_id, lock_unit=True) as session:
        if execution is not None and not await execution.guard(session):
            return "stale"
        event = (await session.execute(select(OutboxEvent).where(
            OutboxEvent.workspace_id == workspace_id, OutboxEvent.intent_key == intent_key,
        ).with_for_update())).scalar_one_or_none()
        if event is None or event.state != "dispatched" or not fence_ok(generation, event.fencing_generation):
            return "stale"
        row = (await session.execute(select(OfferDocument).where(
            OfferDocument.workspace_id == workspace_id, OfferDocument.id == document_id,
        ).with_for_update())).scalar_one_or_none()
        if row is None:
            return "document_missing"
        if (event.event_type != event_type or event.payload.get("document_id") != str(document_id)
                or event.payload.get("actor_user_id") != actor_id or row.project_id != project_id):
            return "stale"
        if check_actor:
            if result == "actor_changed" or not await _parse_actor_current(session, workspace_id, project_id, actor_id, execution):
                return block_revoked_document(event, execution) if scoped else "actor_changed"
        if event_type == "offer.delete":
            if row.object_key != object_key or row.status != "deleted":
                return "stale"
            row.object_key = None
            source = (await session.execute(select(SourceDocument).where(
                SourceDocument.workspace_id == workspace_id, SourceDocument.id == document_id,
            ).with_for_update())).scalar_one_or_none()
            if source is not None:
                source.object_key = None
                source.excerpt = None
        elif row.status == "quarantined":
            if (row.version, row.object_key, row.sha256) != (version, object_key, digest):
                return "stale"
            if result == "parsed":
                row.fact_candidates = document_candidate_facts(document_id, facts)
                row.status = "ready"
            elif result == "parser_timeout":
                row.status, row.failure_code = "failed", "PARSER_TIMEOUT"
            elif result == "invalid_document":
                row.status, row.failure_code = "failed", "INVALID_DOCUMENT"
            row.version += 1
        event.state = "done"
        event.lease_owner = None
        event.lease_expires_at = None
        if execution is not None:
            execution.finish_done()
    return "done"


async def document_access_current(engine, workspace_id, project_id, actor_id, execution):
    """A short decision before the next private read, parser or external call."""
    async with tenant_session(engine, workspace_id, lock_unit=True) as session:
        if execution is not None and not await execution.guard(session):
            return False
        return await execution_project_access_allowed(session, workspace_id, project_id, actor_id, execution=execution)


def block_revoked_document(event, execution):
    from buyeros_api.services.worker_execution import outcome
    event.state, event.lease_owner, event.lease_expires_at = "failed", None, None
    if execution is not None:
        execution.finish(outcome("blocked", "ACTOR_CHANGED"))
    return "actor_changed"


async def _parse_actor_current(session, workspace_id, project_id, raw_actor, execution):
    try:
        actor = uuid.UUID(raw_actor)
    except (ValueError, TypeError, AttributeError):
        return False
    if not await execution_project_access_allowed(session, workspace_id, project_id, actor, execution=execution):
        return False
    membership = (await session.execute(select(Membership).where(
        Membership.workspace_id == workspace_id, Membership.user_id == actor,
        Membership.active.is_(True)).with_for_update())).scalar_one_or_none()
    return membership is not None and permission_for_roles(membership.roles, "uploadOfferDocument")
