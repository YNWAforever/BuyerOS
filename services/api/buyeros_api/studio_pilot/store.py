"""Synchronous, private PostgreSQL storage for the isolated Studio pilot."""

import hashlib
import json
import os
import re
import secrets
import uuid
from collections.abc import Callable
from dataclasses import InitVar, dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import psycopg
from fastapi import HTTPException
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .collaboration import (
    draft_guardrails, fingerprint, guardrail_history, review_warnings, subject_changes,
    thread_subject, threads_in_archive,
)
from .governance import (
    approval_history, clear_signatures, guardrail_summary, policy, record_approval, signers, valid_approval,
    validate_anchor, wording_hash,
)
from .delivery_gateway import DryRunGateway, delivery_idempotency_key
from .deployment import database_mode, managed_database_params
from .samples import is_sample_buyer
from .playbooks import default_playbook_body, playbook_changed_sections
from .review_metrics import summarize_review_friction
from .outcomes import build_approval_trace, empty_trace


@dataclass(frozen=True)
class Actor:
    id: str
    name: str
    role: str
    policy: dict = field(default_factory=dict)
    workspace_id: str | None = None
    workspace_name: str | None = None
    workspace_role: str | None = None
    account_role: str | None = None
    _session_hash: InitVar[str | None] = field(default=None, kw_only=True)

    def __post_init__(self, _session_hash: str | None) -> None:
        # Bind the request without adding a session identifier to serialized actor data.
        object.__setattr__(self, "_session_hash", _session_hash)
        if self.account_role is None:
            object.__setattr__(self, "account_role", self.role)


Validator = Callable[[Actor, dict | None, dict], dict]


def _pilot_parameters(dsn: str) -> dict:
    if database_mode() == "managed":
        return managed_database_params(dsn)
    # Parse with the driver itself. Pin hostaddr too, overriding any PGHOSTADDR.
    if not isinstance(dsn, str) or "\x00" in dsn or "?" in dsn or "#" in dsn:
        raise ValueError("Invalid pilot database configuration")
    try:
        params = conninfo_to_dict(dsn)
    except (psycopg.Error, UnicodeError):
        raise ValueError("Invalid pilot database configuration") from None
    port = params.get("port", "5432")
    if (
        params.keys() - {"user", "password", "host", "port", "dbname"}
        or params.get("host") != "127.0.0.1"
        or not re.fullmatch(r"buyeros_test_studio_pilot(?:_[A-Za-z0-9_]+)?", params.get("dbname", ""))
        or not re.fullmatch(r"[0-9]{1,5}", port)
        or not 1 <= int(port) <= 65535
    ):
        raise ValueError("Expected a disposable buyeros_test_studio_pilot database on 127.0.0.1")
    return {**params, "hostaddr": "127.0.0.1", "port": port}


def _request_hash(expected: int, payload: dict) -> bytes:
    try:
        canonical = json.dumps([expected, payload], sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (ValueError, TypeError, RecursionError):
        raise HTTPException(422, "invalid_request") from None
    return hashlib.sha256(canonical.encode()).digest()


class Store:
    def __init__(self, dsn: str, *, role: str | None = None):
        self._params = _pilot_parameters(dsn)
        if role not in (None, "studio_pilot_app", "studio_pilot_worker"):
            raise ValueError("Invalid pilot role")
        self._role = role
        self.mailer = None

    def connect(self):
        conn = psycopg.connect(**self._params, row_factory=dict_row)
        if self._role:
            try:
                conn.execute(psycopg.sql.SQL("SET LOCAL ROLE {}").format(psycopg.sql.Identifier(self._role)))
            except Exception:
                conn.close()
                raise
        return conn

    def setup(self) -> None:
        schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
        with psycopg.connect(**self._params) as conn:
            conn.execute("SELECT pg_advisory_xact_lock(hashtext('studio_pilot.setup'))")
            conn.execute(schema)

    @staticmethod
    def _scope(conn, actor_id: str, workspace_id: str | None) -> None:
        conn.execute(
            "SELECT set_config('app.actor_id', %s, true), set_config('app.workspace_id', %s, true)",
            (actor_id, str(workspace_id or "")),
        )

    def actor_for_session(self, token_hash: str) -> Actor:
        with self.connect() as conn:
            session = conn.execute(
                """SELECT actor_id::text, workspace_id::text FROM studio_pilot.sessions
                   WHERE token_hash = %s AND expires_at > clock_timestamp()""", (token_hash,),
            ).fetchone()
            if not session:
                raise HTTPException(401, "unauthenticated")
            conn.execute(
                """UPDATE studio_pilot.sessions SET last_seen_at = clock_timestamp()
                   WHERE token_hash = %s AND last_seen_at < clock_timestamp() - interval '1 minute'""",
                (token_hash,),
            )
            self._scope(conn, session["actor_id"], session["workspace_id"])
            row = conn.execute(
                """SELECT a.id::text AS id, a.name, a.role, a.policy,
                          s.workspace_id::text AS workspace_id, w.name AS workspace_name,
                          m.role AS workspace_role
                   FROM studio_pilot.sessions s
                   JOIN studio_pilot.actors a ON a.id = s.actor_id
                   LEFT JOIN studio_pilot.workspaces w ON w.id = s.workspace_id
                   LEFT JOIN studio_pilot.workspace_members m
                     ON m.workspace_id = s.workspace_id AND m.actor_id = a.id AND m.active
                   WHERE s.token_hash = %s AND s.expires_at > clock_timestamp()""",
                (token_hash,),
            ).fetchone()
        if row is None:
            raise HTTPException(401, "unauthenticated")
        if row["workspace_id"] and row["workspace_role"] is None:
            raise HTTPException(403, "workspace_access")
        role = "viewer" if row["role"] == "viewer" or row["workspace_role"] == "viewer" else "operator"
        return Actor(
            id=row["id"], name=row["name"], role=role, policy=row["policy"],
            workspace_id=row["workspace_id"], workspace_name=row["workspace_name"],
            workspace_role=row["workspace_role"], account_role=row["role"],
            _session_hash=token_hash,
        )

    @staticmethod
    def _load(conn, actor: Actor, *, lock: bool) -> dict:
        Store._scope(conn, actor.id, actor.workspace_id)
        # A request authenticated before logout must still own an active session.
        if actor.workspace_id:
            query = """
                SELECT a.name, a.role, a.policy, w.revision, w.archive, w.document_limit, w.queue_limit,
                       w.plan, w.seat_limit, w.monthly_ai_budget_usd, w.retention_days,
                       w.id::text AS workspace_id, w.name AS workspace_name,
                       m.role AS workspace_role
                FROM studio_pilot.actors a
                JOIN studio_pilot.sessions s ON s.actor_id = a.id
                JOIN studio_pilot.workspaces w ON w.id = s.workspace_id AND s.workspace_id = %s
                JOIN studio_pilot.workspace_members m
                  ON m.workspace_id = w.id AND m.actor_id = a.id AND m.active
                WHERE a.id = %s AND s.token_hash = %s AND s.expires_at > clock_timestamp()
            """
            params = (actor.workspace_id, actor.id, actor._session_hash)
        else:
            query = """
                SELECT a.name, a.role, a.policy, a.revision, a.archive,
                       NULL::text AS workspace_id, NULL::text AS workspace_name,
                       NULL::text AS workspace_role
                FROM studio_pilot.actors a JOIN studio_pilot.sessions s ON s.actor_id = a.id
                WHERE a.id = %s AND s.token_hash = %s AND s.expires_at > clock_timestamp()
                  AND s.workspace_id IS NULL
            """
            params = (actor.id, actor._session_hash)
        if lock:
            query += " FOR UPDATE OF w" if actor.workspace_id else " FOR UPDATE OF a"
        row = conn.execute(query, params).fetchone()
        if row is None:
            raise HTTPException(401, "unauthenticated")
        return row

    def read(self, actor: Actor) -> tuple[int, dict | None]:
        with self.connect() as conn:
            row = self._load(conn, actor, lock=False)
            if (actor.account_role != row["role"] or actor.policy != row["policy"]
                    or actor.workspace_id != row["workspace_id"]
                    or actor.workspace_role != row["workspace_role"]):
                # Never let the caller project a new archive with stale permissions.
                raise HTTPException(409, "conflict")
            return row["revision"], row["archive"]

    def attest(self, actor: Actor, request, result: dict) -> None:
        """Bind a result to one owner and one revision, independently of model metering."""
        from .domain import access_version

        request_hash=_request_hash(request.revision,request.model_dump(mode="json",exclude_none=True))
        result_hash=_request_hash(request.revision,result)
        with self.connect() as conn:
            row=self._load(conn,actor,lock=True)
            if (row["role"]!=actor.account_role or row["policy"]!=actor.policy
                    or row["workspace_id"]!=actor.workspace_id
                    or row["workspace_role"]!=actor.workspace_role
                    or row["revision"]!=request.revision):
                raise HTTPException(409,"conflict")
            if request.temporary:
                return
            identity=(actor.id,request.brandId,request.threadId,request.clientMessageId)
            if request.mode != "live" and conn.execute(
                """SELECT 1 FROM studio_pilot.go_turns
                   WHERE actor_id=%s AND brand_id=%s AND thread_id=%s AND message_id=%s""", identity
            ).fetchone():
                raise HTTPException(409, "conflict")
            previous=conn.execute(
                """SELECT request_hash,result_hash,access_version FROM studio_pilot.assistant_turns
                   WHERE actor_id=%s AND brand_id=%s AND thread_id=%s AND message_id=%s""",identity
            ).fetchone()
            if previous:
                if (request_hash!=previous["request_hash"] or result_hash!=previous["result_hash"]
                        or previous["access_version"]!=access_version(actor)):
                    raise HTTPException(409,"conflict")
                return
            conn.execute(
                """INSERT INTO studio_pilot.assistant_turns
                   (actor_id,brand_id,thread_id,message_id,revision,access_version,request_hash,result_hash)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                (*identity,request.revision,access_version(actor),request_hash,result_hash),
            )

    @staticmethod
    def _check_results(conn, actor, previous, candidate, revision):
        from .domain import access_version

        def plans(archive):
            for room in (archive or {}).get("rooms",[]):
                for thread in [*room["threads"],room.get("fresh")]:
                    plan=(thread or {}).get("plan")
                    if plan and plan.get("assistant"):
                        yield (room["brand"]["id"],thread["id"]),plan
        old=dict(plans(previous))
        for key,plan in plans(candidate):
            if plan==old.get(key):
                continue
            receipt=conn.execute(
                """SELECT revision,access_version,result_hash FROM studio_pilot.assistant_turns
                   WHERE actor_id=%s AND brand_id=%s AND thread_id=%s AND message_id=%s""",
                (actor.id,*key,plan["id"]),
            ).fetchone()
            if not receipt or receipt["result_hash"]!=_request_hash(receipt["revision"],plan):
                raise HTTPException(422,"invalid_result")
            if receipt["revision"]!=revision or receipt["access_version"]!=access_version(actor):
                raise HTTPException(409,"conflict")

    @staticmethod
    def _audit_archive_documents(conn, actor: Actor, previous: dict | None, candidate: dict | None) -> None:
        if not actor.workspace_id:
            return

        def documents(archive):
            result = {}
            for room in (archive or {}).get("rooms", []):
                brand = (room.get("brand") or {}).get("id")
                for document in room.get("documents", []):
                    result[(brand, document.get("id"))] = {
                        "brandId": brand, "documentId": document.get("id"),
                        "name": document.get("name"), "version": document.get("version", 1),
                        "contentHash": fingerprint(document),
                    }
            return result

        before, after = documents(previous), documents(candidate)
        events = []
        for key, metadata in after.items():
            if key not in before:
                events.append(("document.added", metadata["documentId"], metadata))
            elif before[key]["contentHash"] != metadata["contentHash"]:
                events.append(("document.updated", metadata["documentId"],
                               {**metadata, "previousVersion": before[key]["version"]}))
        for key, metadata in before.items():
            if key not in after:
                events.append(("document.removed", metadata["documentId"], metadata))
        prior_threads = threads_in_archive(previous)
        current_threads = threads_in_archive(candidate)
        for action, target, metadata in events:
            conn.execute(
                """INSERT INTO studio_pilot.audit_events
                   (workspace_id, actor_id, action, target, metadata)
                   VALUES (%s, %s, %s, %s, %s)""",
                (actor.workspace_id, actor.id, action, target,
                 Jsonb({key: value for key, value in metadata.items() if key != "contentHash"})),
            )
            for thread, room in current_threads.values():
                if (room["brand"]["id"] == metadata["brandId"] and
                        any(target in item.get("sourceIds", []) for item in
                            (thread, prior_threads.get(thread["id"], ({},))[0]))):
                    Store._audit(conn, actor.workspace_id, actor.id, "thread." + action, thread["id"],
                                 {key: value for key, value in metadata.items() if key != "contentHash"})

    @staticmethod
    def _audit_playbooks(conn, actor: Actor, previous: dict | None, candidate: dict | None) -> None:
        if not actor.workspace_id:
            return
        before = {room["brand"]["id"]: room for room in (previous or {}).get("rooms", [])}
        for room in (candidate or {}).get("rooms", []):
            brand_id = room["brand"]["id"]
            old = before.get(brand_id, {})
            old_history = old.get("playbookHistory") or []
            new_history = room.get("playbookHistory") or []
            old_active = (old.get("brand") or {}).get("playbookConfig") or {}
            new_active = (room.get("brand") or {}).get("playbookConfig") or {}
            old_proposal = old.get("playbookProposal")
            new_proposal = room.get("playbookProposal")
            if len(new_history) > len(old_history):
                newest = new_history[-1]
                Store._audit(conn, actor.workspace_id, actor.id, "brand.playbook_published", brand_id,
                             {"version": newest.get("version"), "base": newest.get("base")})
            elif new_active.get("version") != old_active.get("version") and new_active:
                Store._audit(conn, actor.workspace_id, actor.id, "brand.playbook_rolled_back", brand_id,
                             {"fromVersion": old_active.get("version"), "toVersion": new_active.get("version")})
            old_deals = {deal["id"]: deal for deal in old.get("opportunities", [])}
            for deal in room.get("opportunities", []):
                prior = old_deals.get(deal["id"])
                if prior and prior.get("playbookVersion") != deal.get("playbookVersion"):
                    Store._audit(conn, actor.workspace_id, actor.id, "opportunity.playbook_migrated",
                                 deal["id"], {"brandId": brand_id,
                                              "fromVersion": prior.get("playbookVersion"),
                                              "toVersion": deal.get("playbookVersion")})
            if new_proposal and (not old_proposal or old_proposal.get("id") != new_proposal.get("id")
                                 or old_proposal.get("note") != new_proposal.get("note")
                                 or playbook_changed_sections(old_proposal.get("config"), new_proposal.get("config"))):
                base = (new_proposal.get("config") or {}).get("base") or "wholesale"
                before = old_active or default_playbook_body(base)
                sections = playbook_changed_sections(before, new_proposal.get("config") or {})
                action = ("brand.playbook_proposal_updated" if old_proposal
                          and old_proposal.get("id") == new_proposal.get("id") else "brand.playbook_proposal_submitted")
                Store._audit(conn, actor.workspace_id, actor.id, action, brand_id, {
                    "proposalId": new_proposal.get("id"),
                    "baseVersion": new_proposal.get("baseVersion"),
                    "version": (new_proposal.get("config") or {}).get("version"),
                    "sections": sections,
                })
            elif old_proposal and not new_proposal:
                if len(new_history) > len(old_history):
                    newest = new_history[-1]
                    sections = playbook_changed_sections(old_active or default_playbook_body(
                        (old_proposal.get("config") or {}).get("base") or "wholesale"),
                        old_proposal.get("config") or {})
                    approved = (old_proposal.get("baseVersion") == old_active.get("version")
                                and not playbook_changed_sections(old_proposal.get("config") or {}, newest))
                    action = "brand.playbook_proposal_approved" if approved else "brand.playbook_proposal_superseded"
                    Store._audit(conn, actor.workspace_id, actor.id, action, brand_id, {
                        "proposalId": old_proposal.get("id"),
                        "version": newest.get("version"),
                        "sections": sections,
                    })
                else:
                    action = ("brand.playbook_proposal_withdrawn"
                              if old_proposal.get("authorId") == actor.id
                              else "brand.playbook_proposal_rejected")
                    Store._audit(conn, actor.workspace_id, actor.id, action, brand_id, {
                        "proposalId": old_proposal.get("id"),
                        "baseVersion": old_proposal.get("baseVersion"),
                    })
        old_library = {item["id"]: item for item in (previous or {}).get("playbookLibrary") or []}
        new_library = {item["id"]: item for item in (candidate or {}).get("playbookLibrary") or []}
        for template_id, item in new_library.items():
            if template_id not in old_library:
                Store._audit(conn, actor.workspace_id, actor.id, "workspace.playbook_template_saved",
                             template_id, {"base": item.get("base")})
        for template_id, item in old_library.items():
            if template_id not in new_library:
                Store._audit(conn, actor.workspace_id, actor.id, "workspace.playbook_template_deleted",
                             template_id, {"base": item.get("base")})

    @staticmethod
    def _notify(conn, workspace_id: str | None, recipient_id: str | None, kind: str,
                thread_id: str, *, created_by: str | None = None, comment_id: str | None = None) -> None:
        if not workspace_id or not recipient_id or recipient_id == created_by:
            return
        prefs = conn.execute(
            """SELECT assignment_enabled AS assignment, review_enabled AS review,
                      comment_enabled AS comment, mention_enabled AS mention,
                      approval_revoked_enabled AS approval_revoked, digest_enabled AS digest,
                      in_app, email
               FROM studio_pilot.notification_preferences
               WHERE workspace_id = %s AND actor_id = %s""", (workspace_id, recipient_id),
        ).fetchone()
        if prefs is None:
            prefs = {"assignment": True, "review": True, "comment": True, "mention": True,
                     "approval_revoked": True, "digest": True, "in_app": True, "email": False}
        if kind in prefs and not prefs[kind]:
            return
        recipient = conn.execute(
            """SELECT a.email, a.email_verified_at IS NOT NULL AS verified FROM studio_pilot.actors a
               JOIN studio_pilot.workspace_members m ON a.id = m.actor_id
               WHERE a.id = %s AND m.workspace_id = %s AND m.active""",
            (recipient_id, workspace_id),
        ).fetchone()
        if not recipient:
            return
        email_requested = bool(prefs["email"] and recipient and recipient["verified"] and recipient["email"])
        in_app = bool(prefs["in_app"]) or not email_requested
        conn.execute(
            """INSERT INTO studio_pilot.notifications
               (workspace_id, actor_id, created_by, kind, thread_id, comment_id, in_app, email_requested)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
            (workspace_id, recipient_id, created_by, kind, thread_id, comment_id, in_app, email_requested),
        )

    @staticmethod
    def _record_draft_authors(conn, actor: Actor, previous: dict | None, archive: dict | None) -> None:
        if not actor.workspace_id:
            return
        known = {wording_hash(draft) for room in (previous or {}).get("rooms", []) for draft in room["drafts"]}
        known.update(wording_hash(draft) for thread, _ in threads_in_archive(previous).values()
                     for draft in [thread.get("working"), *(thread.get("pending") or {}).values()] if draft)
        for room in (archive or {}).get("rooms", []):
            for thread in room.get("threads", []):
                working = thread.get("working")
                if not working or wording_hash(working) in known:
                    continue
                conn.execute(
                    """INSERT INTO studio_pilot.draft_authors
                       (workspace_id, thread_id, draft_id, draft_version, content_hash, author_id)
                       VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                    (actor.workspace_id, thread["id"], working["id"], int(working.get("version", 0)),
                     wording_hash(working), actor.id),
                )

    @staticmethod
    def _draft_author(conn, workspace_id: str, thread_id: str, subject: dict, working: dict | None):
        if subject.get("kind") != "draft" or not isinstance(working, dict):
            return None, None
        row = conn.execute(
            """SELECT a.id::text AS id, a.name FROM studio_pilot.draft_authors d
               JOIN studio_pilot.actors a ON a.id = d.author_id
               WHERE d.workspace_id = %s AND d.content_hash = %s
               ORDER BY d.created_at, d.author_id LIMIT 1""",
            (workspace_id, wording_hash(working)),
        ).fetchone()
        return (row["id"], row["name"]) if row else (None, None)

    @staticmethod
    def _revoke_approval(conn, workspace_id: str, row: dict, reason: str,
                         actor_id: str | None = None) -> bool:
        updated = conn.execute(
            """UPDATE studio_pilot.thread_collaboration
               SET review_state = 'in_review', approved_kind = NULL, approved_subject_id = NULL,
                   approved_subject_version = NULL, approved_hash = NULL, approved_by = NULL,
                   approved_at = NULL, version = version + 1, updated_by = %s,
                   updated_at = clock_timestamp()
               WHERE workspace_id = %s AND thread_id = %s AND review_state IN ('approved','in_review')
               RETURNING version, assigned_actor_id::text AS assigned_actor_id""",
            (actor_id, workspace_id, row["thread_id"]),
        ).fetchone()
        if updated is None:
            return False
        clear_signatures(conn, workspace_id, row["thread_id"])
        conn.execute(
            """INSERT INTO studio_pilot.audit_events
               (workspace_id, actor_id, action, target, metadata)
               VALUES (%s, %s, 'thread.approval_revoked', %s, %s)""",
            (workspace_id, actor_id, row["thread_id"],
             Jsonb({"reason": reason, "previousSubjectId": row.get("approved_subject_id"),
                    "previousSubjectVersion": row.get("approved_subject_version")})),
        )
        Store._notify(conn, workspace_id, updated["assigned_actor_id"], "approval_revoked",
                      row["thread_id"], created_by=actor_id)
        return True

    @staticmethod
    def _revoke_changed_approvals(conn, actor: Actor, previous: dict | None, candidate: dict | None) -> None:
        if not actor.workspace_id:
            return
        rows = conn.execute(
            """SELECT c.thread_id, c.approved_subject_id, c.approved_subject_version, c.claim_ack,
                      coalesce(c.approved_hash, (SELECT s.subject_hash FROM studio_pilot.thread_approval_signatures s
                          WHERE s.workspace_id = c.workspace_id AND s.thread_id = c.thread_id LIMIT 1)) AS approved_hash
               FROM studio_pilot.thread_collaboration c
               WHERE c.workspace_id = %s AND (c.claim_ack IS NOT NULL OR c.review_state = 'approved' OR EXISTS (
                   SELECT 1 FROM studio_pilot.thread_approval_signatures s
                   WHERE s.workspace_id = c.workspace_id AND s.thread_id = c.thread_id)) FOR UPDATE OF c""",
            (actor.workspace_id,),
        ).fetchall()
        if not rows:
            return
        before, after = threads_in_archive(previous), threads_in_archive(candidate)
        for row in rows:
            thread_id = row["thread_id"]
            old_subject = thread_subject(*before[thread_id]) if thread_id in before else None
            new_subject = thread_subject(*after[thread_id]) if thread_id in after else None
            if row["claim_ack"] and (not new_subject or row["claim_ack"]["subjectHash"] != new_subject["hash"]):
                ack = row["claim_ack"]
                conn.execute(
                    """UPDATE studio_pilot.thread_collaboration SET claim_ack = NULL, version = version + 1
                       WHERE workspace_id = %s AND thread_id = %s""", (actor.workspace_id, thread_id),
                )
                Store._audit(conn, actor.workspace_id, actor.id, "thread.claim_ack_invalidated", thread_id, {
                    "reason": "content_changed", "previousSubjectHash": ack.get("subjectHash"),
                    "ruleVersion": ack.get("ruleVersion"), "issueIds": ack.get("issueIds") or [],
                    "issueCodes": ack.get("issueCodes") or [], "issueCount": len(ack.get("issueIds") or []),
                    "changes": subject_changes(before.get(thread_id), after.get(thread_id)),
                })
            if row["approved_hash"] and (new_subject is None or row["approved_hash"] != new_subject["hash"]):
                reason = ("content_changed" if old_subject and new_subject
                          and old_subject["hash"] != new_subject["hash"] else "binding_mismatch")
                Store._revoke_approval(conn, actor.workspace_id, row, reason, actor.id)

    @staticmethod
    def _clear_owner_acknowledgements(conn, workspace_id: str, owner_id: str,
                                      actor_id: str | None, reason: str) -> None:
        rows = conn.execute(
            """SELECT thread_id, claim_ack FROM studio_pilot.thread_collaboration
               WHERE workspace_id = %s AND claim_ack->>'acknowledgedBy' = %s FOR UPDATE""",
            (workspace_id, owner_id),
        ).fetchall()
        for row in rows:
            ack = row["claim_ack"] or {}
            conn.execute(
                """UPDATE studio_pilot.thread_collaboration
                   SET claim_ack = NULL, version = version + 1 WHERE workspace_id = %s AND thread_id = %s""",
                (workspace_id, row["thread_id"]),
            )
            Store._audit(conn, workspace_id, actor_id, "thread.claim_ack_invalidated", row["thread_id"], {
                "reason": reason, "previousSubjectHash": ack.get("subjectHash"),
                "ruleVersion": ack.get("ruleVersion"), "issueIds": ack.get("issueIds") or [],
                "issueCodes": ack.get("issueCodes") or [], "issueCount": len(ack.get("issueIds") or []),
                "changes": [],
            })

    def write(
        self, actor: Actor, expected: int, operation: str, payload: dict, validate: Validator,
        *, audit_event: tuple[str, str | None, dict] | None = None,
    ) -> int:
        if (
            type(expected) is not int or expected < 0 or not isinstance(payload, dict)
            or not isinstance(operation, str) or not operation.strip() or len(operation) > 256
            or "\x00" in operation
        ):
            raise HTTPException(422, "invalid_request")
        digest = _request_hash(expected, payload)
        with self.connect() as conn:
            row = self._load(conn, actor, lock=True)
            # Reconcile a lost response before comparing against today's revision.
            receipt = conn.execute(
                """SELECT revision, request_hash FROM studio_pilot.receipts
                   WHERE actor_id = %s AND operation = %s""",
                (actor.id, operation),
            ).fetchone()
            if receipt is not None:
                if receipt["request_hash"] != digest:
                    raise HTTPException(409, "conflict")
                return receipt["revision"]
            if row["revision"] != expected:
                raise HTTPException(409, "conflict")

            role = "viewer" if row["role"] == "viewer" or row["workspace_role"] == "viewer" else "operator"
            current = Actor(
                actor.id, row["name"], role, row["policy"],
                workspace_id=row["workspace_id"], workspace_name=row["workspace_name"],
                workspace_role=row["workspace_role"], account_role=row["role"],
                _session_hash=actor._session_hash,
            )
            checked = validate(current, row["archive"], payload)
            previous_rooms = {room["brand"]["id"]: room for room in (row["archive"] or {}).get("rooms", [])}
            for room in checked.get("rooms", []):
                brand_id = room["brand"]["id"]
                prior_count = len(previous_rooms.get(brand_id, {}).get("reviewDecisions", []))
                for decision in room.get("reviewDecisions", [])[prior_count:]:
                    assignee = decision.get("assignedActorId")
                    if assignee:
                        member = conn.execute(
                            """SELECT a.policy FROM studio_pilot.workspace_members m
                               JOIN studio_pilot.actors a ON a.id = m.actor_id
                               WHERE m.workspace_id = %s AND m.actor_id::text = %s AND m.active
                                 AND m.role IN ('owner', 'editor') AND a.role = 'operator'""",
                            (actor.workspace_id, assignee),
                        ).fetchone()
                        if (not member or member["policy"].get("disabled")
                                or brand_id in member["policy"].get("deniedBrands", [])):
                            raise HTTPException(422, "invalid_assignee")
            if actor.workspace_id:
                for room in checked["rooms"]:
                    brand = room["brand"]
                    old = previous_rooms.get(brand["id"], {}).get("brand", {})
                    rules_changed = policy(old) != policy(brand)
                    claims_changed = any((old.get(key) or "") != (brand.get(key) or "")
                                                 for key in ("bannedPhrases", "approvedClaims"))
                    if rules_changed or claims_changed:
                        if current.workspace_role != "owner":
                            raise HTTPException(403, "approval_policy_owner")
                        self._audit(conn, actor.workspace_id, actor.id, "brand.approval_policy", brand["id"],
                                    {**policy(brand), "claimsChanged": bool(claims_changed)})
                count = sum(len(room.get("documents", [])) for room in checked["rooms"])
                if count > row["document_limit"]:
                    raise HTTPException(409, "document_limit")
                if any(room["brand"].get("aiBudgetUsd", 0) for room in checked["rooms"]):
                    raise HTTPException(422, "spending_disabled")
            self._check_results(conn,current,row["archive"],checked,expected)
            self._record_draft_authors(conn, actor, row["archive"], checked)
            revision = expected + 1
            conn.execute(
                """UPDATE studio_pilot.go_turns SET result=NULL
                   WHERE actor_id=%s AND revision < %s AND result IS NOT NULL""", (actor.id, revision)
            )
            if actor.workspace_id:
                conn.execute(
                    "UPDATE studio_pilot.workspaces SET revision = %s, archive = %s WHERE id = %s",
                    (revision, Jsonb(checked), actor.workspace_id),
                )
            else:
                conn.execute(
                    "UPDATE studio_pilot.actors SET revision = %s, archive = %s WHERE id = %s",
                    (revision, Jsonb(checked), actor.id),
                )
            self._audit_archive_documents(conn, actor, row["archive"], checked)
            self._audit_playbooks(conn, actor, row["archive"], checked)
            if actor.workspace_id and audit_event:
                action, target, metadata = audit_event
                self._audit(conn, actor.workspace_id, actor.id, action, target, metadata)
            self._revoke_changed_approvals(conn, actor, row["archive"], checked)
            conn.execute(
                """INSERT INTO studio_pilot.receipts (actor_id, operation, request_hash, revision)
                   VALUES (%s, %s, %s, %s)""",
                (actor.id, operation, digest, revision),
            )
            return revision

    @staticmethod
    def _audit(conn, workspace_id: str, actor_id: str, action: str, target: str | None = None,
               metadata: dict | None = None) -> None:
        conn.execute(
            """INSERT INTO studio_pilot.audit_events
               (workspace_id, actor_id, action, target, metadata)
               VALUES (%s, %s, %s, %s, %s)""",
            (workspace_id, actor_id, action, target, Jsonb(metadata or {})),
        )
        milestone = {"invitation.accepted": "teammate_joined", "thread.review": "first_review",
                     "thread.approved": "first_approval", "thread.handoff": "first_handoff"}.get(action)
        if milestone and (action != "thread.review" or (metadata or {}).get("reviewState") != "draft"):
            conn.execute(
                """INSERT INTO studio_pilot.onboarding_events (tenant_key, event, workspace_id, actor_id)
                   VALUES (%s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                (str(workspace_id), milestone, workspace_id, actor_id),
            )

    def workspaces_for(self, actor: Actor) -> list[dict]:
        with self.connect() as conn:
            personal = conn.execute(
                "SELECT revision FROM studio_pilot.actors WHERE id = %s", (actor.id,)
            ).fetchone()
            rows = conn.execute(
                "SELECT id::text, name, role, revision FROM studio_pilot.directory(%s)",
                (actor._session_hash,),
            ).fetchall()
        result = [{
            "id": None, "name": "Personal workspace", "role": "owner",
            "revision": personal["revision"] if personal else 0,
            "current": actor.workspace_id is None,
        }]
        result.extend({
            "id": row["id"], "name": row["name"], "role": row["role"],
            "revision": row["revision"], "current": row["id"] == actor.workspace_id,
        } for row in rows)
        return result

    def create_workspace(self, actor: Actor, name: str) -> dict:
        if actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        clean = " ".join((name or "").split())
        if not 2 <= len(clean) <= 80:
            raise HTTPException(422, "invalid_workspace")
        with self.connect() as conn:
            self._load(conn, actor, lock=True)
            workspace_id = str(uuid.uuid4())
            self._scope(conn, actor.id, workspace_id)
            row = conn.execute(
                """INSERT INTO studio_pilot.workspaces (id, name, created_by)
                   VALUES (%s, %s, %s) RETURNING id::text, name, revision""",
                (workspace_id, clean, actor.id),
            ).fetchone()
            workspace_id = row["id"]
            conn.execute(
                """INSERT INTO studio_pilot.workspace_members (workspace_id, actor_id, role)
                   VALUES (%s, %s, 'owner')""",
                (workspace_id, actor.id),
            )
            conn.execute(
                "UPDATE studio_pilot.sessions SET workspace_id = %s WHERE token_hash = %s",
                (workspace_id, actor._session_hash),
            )
            self._audit(conn, workspace_id, actor.id, "workspace.created", workspace_id, {"name": clean})
        return {"id": workspace_id, "name": row["name"], "role": "owner", "revision": row["revision"]}

    def switch_workspace(self, actor: Actor, workspace_id: str | None) -> dict:
        if workspace_id is None:
            with self.connect() as conn:
                conn.execute(
                    "UPDATE studio_pilot.sessions SET workspace_id = NULL WHERE token_hash = %s",
                    (actor._session_hash,),
                )
            return {"workspaceId": None}
        with self.connect() as conn:
            self._scope(conn, actor.id, workspace_id)
            member = conn.execute(
                """SELECT m.role, w.name FROM studio_pilot.workspace_members m
                   JOIN studio_pilot.workspaces w ON w.id = m.workspace_id
                   WHERE m.workspace_id = %s AND m.actor_id = %s AND m.active""",
                (workspace_id, actor.id),
            ).fetchone()
            if member is None:
                raise HTTPException(404, "workspace_access")
            conn.execute(
                "UPDATE studio_pilot.sessions SET workspace_id = %s WHERE token_hash = %s",
                (workspace_id, actor._session_hash),
            )
            self._audit(conn, workspace_id, actor.id, "workspace.switched", workspace_id)
        return {"workspaceId": workspace_id, "name": member["name"], "role": member["role"]}

    def workspace_members(self, actor: Actor) -> list[dict]:
        if not actor.workspace_id:
            return []
        with self.connect() as conn:
            self._load(conn, actor, lock=False)
            rows = conn.execute(
                """SELECT m.actor_id::text AS actor_id, a.name, m.role, m.active, m.version
                   FROM studio_pilot.workspace_members m
                   JOIN studio_pilot.actors a ON a.id = m.actor_id
                   WHERE m.workspace_id = %s ORDER BY m.created_at, m.actor_id""",
                (actor.workspace_id,),
            ).fetchall()
        return [{
            "actorId": row["actor_id"], "name": row["name"], "role": row["role"],
            "active": row["active"], "version": row["version"],
        } for row in rows]

    @staticmethod
    def _require_seat(conn, workspace_id, limit: int) -> None:
        used = conn.execute(
            "SELECT count(*) AS total FROM studio_pilot.workspace_members WHERE workspace_id = %s AND active",
            (workspace_id,),
        ).fetchone()["total"]
        if used >= limit:
            raise HTTPException(409, "seat_limit")

    def update_member(self, actor: Actor, target_id: str, role: str, active: bool, version: int) -> dict:
        if not actor.workspace_id or actor.workspace_role != "owner" or actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        if role not in {"owner", "editor", "viewer"} or type(active) is not bool or type(version) is not int:
            raise HTTPException(422, "invalid_member")
        with self.connect() as conn:
            current = self._load(conn, actor, lock=True)
            if current["workspace_role"] != "owner" or current["role"] != "operator" or current["policy"] != actor.policy:
                raise HTTPException(403, "workspace_access")
            row = conn.execute(
                """SELECT * FROM studio_pilot.workspace_members
                   WHERE workspace_id = %s AND actor_id = %s FOR UPDATE""",
                (actor.workspace_id, target_id),
            ).fetchone()
            if row is None:
                raise HTTPException(404, "member_not_found")
            if row["version"] != version:
                raise HTTPException(409, "conflict")
            if active and not row["active"]:
                self._require_seat(conn, actor.workspace_id, current["seat_limit"])
            if row["active"] and row["role"] == "owner" and (role != "owner" or not active):
                owners = conn.execute(
                    """SELECT count(*) AS count FROM studio_pilot.workspace_members
                       WHERE workspace_id = %s AND role = 'owner' AND active""",
                    (actor.workspace_id,),
                ).fetchone()["count"]
                if owners <= 1:
                    raise HTTPException(422, "last_owner")
            updated = conn.execute(
                """UPDATE studio_pilot.workspace_members
                   SET role = %s, active = %s, version = version + 1
                   WHERE workspace_id = %s AND actor_id = %s
                   RETURNING actor_id::text AS actor_id, role, active, version""",
                (role, active, actor.workspace_id, target_id),
            ).fetchone()
            member_name = conn.execute("SELECT name FROM studio_pilot.actors WHERE id = %s",
                                       (target_id,)).fetchone()["name"]
            self._audit(conn, actor.workspace_id, actor.id, "member.updated", target_id,
                        {"role": role, "active": active})
            if row["role"] == "owner" and (not active or role != "owner"):
                self._clear_owner_acknowledgements(
                    conn, actor.workspace_id, target_id, actor.id, "owner_access_changed")
            if not active or role == "viewer":
                if not active:
                    self._cancel_notifications(conn, actor.workspace_id, target_id)
                    conn.execute(
                        "DELETE FROM studio_pilot.notification_preferences WHERE workspace_id = %s AND actor_id = %s",
                        (actor.workspace_id, target_id),
                    )
                    conn.execute(
                        """UPDATE studio_pilot.sessions SET workspace_id = NULL
                           WHERE actor_id = %s AND workspace_id = %s""", (target_id, actor.workspace_id),
                    )
                conn.execute(
                    """UPDATE studio_pilot.workspace_invitations SET revoked_at = clock_timestamp()
                       WHERE workspace_id = %s AND accepted_at IS NULL AND revoked_at IS NULL
                         AND (recipient_id = %s OR invited_by = %s OR email = (
                              SELECT email FROM studio_pilot.actors WHERE id = %s AND email_verified_at IS NOT NULL))""",
                    (actor.workspace_id, target_id, target_id, target_id),
                )
                approvals = conn.execute(
                    """SELECT c.* FROM studio_pilot.thread_collaboration c
                       WHERE c.workspace_id = %s AND (c.approved_by = %s OR EXISTS (
                           SELECT 1 FROM studio_pilot.thread_approval_signatures s
                           WHERE s.workspace_id = c.workspace_id AND s.thread_id = c.thread_id AND s.actor_id = %s))
                       FOR UPDATE OF c""",
                    (actor.workspace_id, target_id, target_id),
                ).fetchall()
                for approval in approvals:
                    self._revoke_approval(conn, actor.workspace_id, approval, "reviewer_access", actor.id)
                conn.execute(
                    """UPDATE studio_pilot.thread_collaboration
                       SET assigned_actor_id = NULL, version = version + 1, updated_by = %s,
                           updated_at = clock_timestamp()
                       WHERE workspace_id = %s AND assigned_actor_id = %s""",
                    (actor.id, actor.workspace_id, target_id),
                )
                conn.execute(
                    "DELETE FROM studio_pilot.thread_approval_signatures WHERE workspace_id = %s AND actor_id = %s",
                    (actor.workspace_id, target_id),
                )
        return {
            "actorId": updated["actor_id"], "name": member_name, "role": updated["role"],
            "active": updated["active"], "version": updated["version"],
        }

    def transfer_ownership(self, actor: Actor, target_id: str, workspace_id: str, version: int) -> dict:
        if not actor.workspace_id or actor.workspace_role != "owner" or actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        if not isinstance(target_id, str) or target_id == actor.id:
            raise HTTPException(422, "invalid_transfer_target")
        if workspace_id != actor.workspace_id:
            raise HTTPException(409, "conflict")
        with self.connect() as conn:
            current = self._load(conn, actor, lock=True)
            if current["workspace_role"] != "owner" or current["role"] != "operator" or current["policy"] != actor.policy:
                raise HTTPException(403, "workspace_access")
            target = conn.execute(
                """SELECT m.*, a.name, a.role AS account_role, a.policy FROM studio_pilot.workspace_members m
                   JOIN studio_pilot.actors a ON a.id = m.actor_id
                   WHERE m.workspace_id = %s AND m.actor_id = %s FOR UPDATE OF m""",
                (actor.workspace_id, target_id),
            ).fetchone()
            if target is None:
                raise HTTPException(404, "member_not_found")
            if target["version"] != version:
                raise HTTPException(409, "conflict")
            if (not target["active"] or target["role"] != "editor" or target["account_role"] != "operator"
                    or target["policy"].get("disabled")):
                raise HTTPException(422, "invalid_transfer_target")
            conn.execute(
                """UPDATE studio_pilot.workspace_invitations SET revoked_at = clock_timestamp()
                   WHERE workspace_id = %s AND invited_by = %s AND accepted_at IS NULL AND revoked_at IS NULL""",
                (actor.workspace_id, actor.id),
            )
            conn.execute(
                "UPDATE studio_pilot.workspace_members SET role = 'editor', version = version + 1 WHERE workspace_id = %s AND actor_id = %s",
                (actor.workspace_id, actor.id),
            )
            conn.execute(
                "UPDATE studio_pilot.workspace_members SET role = 'owner', version = version + 1 WHERE workspace_id = %s AND actor_id = %s",
                (actor.workspace_id, target_id),
            )
            self._clear_owner_acknowledgements(
                conn, actor.workspace_id, actor.id, actor.id, "owner_access_changed")
            self._audit(conn, actor.workspace_id, actor.id, "workspace.ownership_transferred", target_id,
                        {"fromActorId": actor.id, "toActorId": target_id, "toActorName": target["name"]})
        return {"transferred": True, "previousRole": "editor", "newOwnerId": target_id, "newOwnerName": target["name"]}

    def invite(self, actor: Actor, email: str | None, role: str, alias: str | None = None) -> dict:
        if not actor.workspace_id or actor.workspace_role != "owner" or actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        clean = (email or "").strip().lower()
        account = (alias or "").strip().lower()
        if (role not in {"editor", "viewer"} or bool(clean) == bool(account)
                or clean and not re.fullmatch(r"[^@\s]{1,128}@[^@\s]{1,190}", clean)):
            raise HTTPException(422, "invalid_invitation")
        token = secrets.token_urlsafe(24)
        digest = hashlib.sha256(token.encode()).hexdigest()
        with self.connect() as conn:
            owner = self._load(conn, actor, lock=True)
            if owner["workspace_role"] != "owner" or owner["role"] != "operator" or owner["policy"] != actor.policy:
                raise HTTPException(403, "workspace_access")
            recipient = None
            mail_target = clean or None
            if account:
                recipient = conn.execute(
                    """SELECT id, email, email_verified_at IS NOT NULL AS verified
                       FROM studio_pilot.actors WHERE name = %s""", (account,),
                ).fetchone()
                if not recipient:
                    raise HTTPException(404, "account_unavailable")
                if not mail_target and recipient["verified"] and recipient["email"]:
                    mail_target = recipient["email"]
            recipient_id = recipient["id"] if recipient else None
            conn.execute(
                """UPDATE studio_pilot.workspace_invitations SET revoked_at = clock_timestamp()
                   WHERE workspace_id = %s AND revoked_at IS NULL AND accepted_at IS NULL
                     AND (recipient_id = %s OR (recipient_id IS NULL AND email = %s))""",
                (actor.workspace_id, recipient_id, clean),
            )
            row = conn.execute(
                """INSERT INTO studio_pilot.workspace_invitations
                   (workspace_id, email, role, token_hash, invited_by, recipient_id, expires_at)
                   VALUES (%s, %s, %s, %s, %s, %s, clock_timestamp() + interval '7 days')
                   RETURNING id::text, expires_at""",
                (actor.workspace_id, clean, role, digest, actor.id, recipient_id),
            ).fetchone()
            self._audit(conn, actor.workspace_id, actor.id, "invitation.created", row["id"],
                        {"role": role})
            delivery = None
            if self.mailer is not None and mail_target:
                delivery = self.mailer.queue_invitation(
                    conn, workspace_id=actor.workspace_id, actor_id=actor.id,
                    workspace_name=owner["workspace_name"], invitation_id=row["id"],
                    recipient=mail_target, token=token, role=role,
                )
        return {"id": row["id"], "token": token, "expiresAt": row["expires_at"].isoformat(), "role": role,
                "email": clean or None, "alias": account or None, "delivery": delivery}

    def invitations(self, actor: Actor) -> list[dict]:
        if not actor.workspace_id or actor.workspace_role != "owner" or actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        with self.connect() as conn:
            self._load(conn, actor, lock=False)
            rows = conn.execute(
                """SELECT i.id::text, i.email, i.role, i.created_at, i.expires_at,
                          i.accepted_at, i.revoked_at, r.name AS recipient_name,
                          mail.id::text AS delivery_id, mail.status AS delivery_status,
                          mail.provider AS delivery_provider, mail.attempts AS delivery_attempts,
                          mail.last_error AS delivery_error, mail.updated_at AS delivery_updated_at
                   FROM studio_pilot.workspace_invitations i
                   LEFT JOIN studio_pilot.actors r ON r.id = i.recipient_id
                   LEFT JOIN LATERAL (
                       SELECT m.* FROM studio_pilot.mail_outbox m
                       WHERE m.invitation_id = i.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1
                   ) mail ON true
                   WHERE i.workspace_id = %s ORDER BY i.created_at DESC, i.id DESC LIMIT 100""",
                (actor.workspace_id,),
            ).fetchall()
        now = datetime.now(timezone.utc)
        return [{
            "id": row["id"], "email": row["email"] or None, "recipientName": row["recipient_name"],
            "role": row["role"],
            "status": ("accepted" if row["accepted_at"] else "revoked" if row["revoked_at"]
                       else "expired" if row["expires_at"] <= now else "pending"),
            "createdAt": row["created_at"].isoformat(), "expiresAt": row["expires_at"].isoformat(),
            "acceptedAt": row["accepted_at"].isoformat() if row["accepted_at"] else None,
            "revokedAt": row["revoked_at"].isoformat() if row["revoked_at"] else None,
            "delivery": None if not row["delivery_id"] else {
                "id": row["delivery_id"], "status": row["delivery_status"],
                "provider": row["delivery_provider"], "attempts": row["delivery_attempts"],
                "lastError": row["delivery_error"],
                "updatedAt": row["delivery_updated_at"].isoformat(),
            },
        } for row in rows]

    def revoke_invitation(self, actor: Actor, invitation_id: str) -> dict:
        if not actor.workspace_id or actor.workspace_role != "owner" or actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        with self.connect() as conn:
            owner = self._load(conn, actor, lock=True)
            if owner["workspace_role"] != "owner" or owner["role"] != "operator":
                raise HTTPException(403, "workspace_access")
            row = conn.execute(
                """UPDATE studio_pilot.workspace_invitations SET revoked_at = clock_timestamp()
                   WHERE id = %s AND workspace_id = %s AND accepted_at IS NULL AND revoked_at IS NULL
                   RETURNING id::text, email, role""",
                (invitation_id, actor.workspace_id),
            ).fetchone()
            if row is None:
                existing = conn.execute(
                    "SELECT accepted_at FROM studio_pilot.workspace_invitations WHERE id = %s AND workspace_id = %s",
                    (invitation_id, actor.workspace_id),
                ).fetchone()
                if existing and existing["accepted_at"]:
                    raise HTTPException(409, "invitation_accepted")
                raise HTTPException(409, "invitation_unavailable")
            conn.execute(
                """UPDATE studio_pilot.mail_outbox
                   SET status = 'failed', last_error = 'invitation_revoked', body_ciphertext = NULL,
                       updated_at = clock_timestamp()
                   WHERE invitation_id = %s AND status = 'queued'""",
                (invitation_id,),
            )
            self._audit(conn, actor.workspace_id, actor.id, "invitation.revoked", row["id"],
                        {"role": row["role"]})
        return {"revoked": True, "id": row["id"]}

    def accept_invitation(self, actor: Actor, token: str) -> dict:
        if not isinstance(token, str) or len(token) < 16:
            raise HTTPException(422, "invalid_invitation")
        digest = hashlib.sha256(token.encode()).hexdigest()
        with self.connect() as conn:
            target = conn.execute("SELECT studio_pilot.invite_workspace(%s) AS id", (digest,)).fetchone()["id"]
            if not target:
                raise HTTPException(404, "invitation_unavailable")
            self._scope(conn, actor.id, target)
            team = conn.execute(
                "SELECT seat_limit FROM studio_pilot.workspaces WHERE id = %s FOR UPDATE", (target,),
            ).fetchone()
            invitation = conn.execute(
                """SELECT invitation.* FROM studio_pilot.workspace_invitations invitation
                   JOIN studio_pilot.workspace_members owner ON owner.workspace_id = invitation.workspace_id
                     AND owner.actor_id = invitation.invited_by AND owner.role = 'owner' AND owner.active
                   JOIN studio_pilot.actors recipient ON recipient.id = %s
                   JOIN studio_pilot.sessions session ON session.actor_id = recipient.id
                     AND session.token_hash = %s AND session.expires_at > clock_timestamp()
                   WHERE invitation.workspace_id = %s AND invitation.token_hash = %s
                     AND invitation.accepted_at IS NULL AND invitation.revoked_at IS NULL
                     AND invitation.expires_at > clock_timestamp()
                     AND (invitation.recipient_id = recipient.id OR (invitation.recipient_id IS NULL
                          AND recipient.email_verified_at IS NOT NULL AND lower(recipient.email) = invitation.email))
                   FOR UPDATE OF invitation""",
                (actor.id, actor._session_hash, target, digest),
            ).fetchone()
            if invitation is None or not team:
                raise HTTPException(404, "invitation_unavailable")
            existing = conn.execute(
                """SELECT * FROM studio_pilot.workspace_members
                   WHERE workspace_id = %s AND actor_id = %s""",
                (invitation["workspace_id"], actor.id),
            ).fetchone()
            if existing and existing["active"]:
                raise HTTPException(409, "already_member")
            self._require_seat(conn, target, team["seat_limit"])
            if existing:
                conn.execute(
                    """UPDATE studio_pilot.workspace_members
                       SET role = %s, active = true, version = version + 1
                       WHERE workspace_id = %s AND actor_id = %s""",
                    (invitation["role"], invitation["workspace_id"], actor.id),
                )
            else:
                conn.execute(
                    """INSERT INTO studio_pilot.workspace_members (workspace_id, actor_id, role)
                       VALUES (%s, %s, %s)""",
                    (invitation["workspace_id"], actor.id, invitation["role"]),
                )
            conn.execute(
                """UPDATE studio_pilot.workspace_invitations
                   SET accepted_at = clock_timestamp(), accepted_by = %s WHERE id = %s""",
                (actor.id, invitation["id"]),
            )
            conn.execute(
                "UPDATE studio_pilot.sessions SET workspace_id = %s WHERE token_hash = %s",
                (invitation["workspace_id"], actor._session_hash),
            )
            self._audit(conn, invitation["workspace_id"], actor.id, "invitation.accepted", invitation["id"],
                        {"role": invitation["role"]})
        return {"workspaceId": invitation["workspace_id"], "role": invitation["role"]}

    def sessions(self, actor: Actor) -> list[dict]:
        with self.connect() as conn:
            rows = conn.execute(
                """SELECT id::text, created_at, last_seen_at, user_agent,
                          token_hash = %s AS current
                   FROM studio_pilot.sessions
                   WHERE actor_id = %s AND expires_at > clock_timestamp()
                   ORDER BY last_seen_at DESC, created_at DESC""",
                (actor._session_hash, actor.id),
            ).fetchall()
        return [{
            "id": row["id"], "current": bool(row["current"]), "userAgent": row["user_agent"] or "",
            "createdAt": row["created_at"].isoformat(), "lastSeenAt": row["last_seen_at"].isoformat(),
        } for row in rows]

    def revoke_session(self, actor: Actor, session_id: str) -> dict:
        with self.connect() as conn:
            row = conn.execute(
                """SELECT token_hash FROM studio_pilot.sessions
                   WHERE id = %s AND actor_id = %s FOR UPDATE""", (session_id, actor.id),
            ).fetchone()
            if row is None:
                raise HTTPException(404, "session_not_found")
            conn.execute("DELETE FROM studio_pilot.sessions WHERE id = %s AND actor_id = %s",
                         (session_id, actor.id))
            conn.execute("DELETE FROM studio_pilot.gmail_oauth_states WHERE actor_id = %s AND session_hash = %s",
                         (actor.id, row["token_hash"]))
        return {"revoked": True, "current": row["token_hash"] == actor._session_hash}

    def revoke_other_sessions(self, actor: Actor) -> dict:
        with self.connect() as conn:
            removed = conn.execute(
                """DELETE FROM studio_pilot.sessions
                   WHERE actor_id = %s AND token_hash <> %s
                   RETURNING token_hash""", (actor.id, actor._session_hash),
            ).fetchall()
            if removed:
                conn.execute(
                    "DELETE FROM studio_pilot.gmail_oauth_states WHERE actor_id = %s AND session_hash = ANY(%s::text[])",
                    (actor.id, [row["token_hash"] for row in removed]),
                )
        return {"revoked": len(removed)}

    def audit_log(self, actor: Actor, *, limit: int = 100, action: str | None = None,
                  actor_name: str | None = None, date_from=None, date_to=None) -> list[dict]:
        if not actor.workspace_id:
            return []
        clauses = ["e.workspace_id = %s"]
        params = [actor.workspace_id]
        if action:
            clauses.append("e.action LIKE %s")
            params.append(action.rstrip("%") + "%")
        if actor_name:
            clauses.append("a.name ILIKE %s")
            params.append(f"%{actor_name}%")
        if date_from is not None:
            clauses.append("e.created_at >= %s")
            params.append(date_from)
        if date_to is not None:
            clauses.append("e.created_at < %s")
            params.append(date_to)
        params.append(max(1, min(int(limit), 5001)))
        with self.connect() as conn:
            if self._load(conn, actor, lock=False)["workspace_role"] != "owner":
                raise HTTPException(403, "workspace_access")
            rows = conn.execute(
                """SELECT e.id, e.action, e.target, e.metadata, e.created_at,
                          a.name AS actor_name
                   FROM studio_pilot.audit_events e
                   LEFT JOIN studio_pilot.actors a ON a.id = e.actor_id
                   WHERE """ + " AND ".join(clauses) + """
                   ORDER BY e.created_at DESC, e.id DESC LIMIT %s""",
                tuple(params),
            ).fetchall()
        return [{
            "id": row["id"], "action": row["action"], "target": row["target"],
            "metadata": row["metadata"], "actor": row["actor_name"],
            "createdAt": row["created_at"].isoformat(),
        } for row in rows]

    FEEDBACK_TASKS = {"setup", "review", "knowledge", "operations", "handoff", "overall"}

    def add_pilot_feedback(self, actor: Actor, task: str, confidence: int, friction: str | None = None,
                           thread_id: str | None = None) -> dict:
        if not actor.workspace_id or task not in self.FEEDBACK_TASKS or type(confidence) is not int or not 1 <= confidence <= 5:
            raise HTTPException(422, "invalid_feedback")
        clean = (friction or "").strip()
        if len(clean) > 1000 or any(ord(char) < 32 and char not in "\n\t" for char in clean):
            raise HTTPException(422, "invalid_feedback")
        with self.connect() as conn:
            stage = None
            if thread_id:
                _, thread, _ = self._require_workspace_thread(conn, actor, thread_id)
                stage = thread["stage"]
            else:
                self._load(conn, actor, lock=False)
            row = conn.execute(
                """INSERT INTO studio_pilot.pilot_feedback
                       (workspace_id, actor_id, task, confidence, friction, thread_id, thread_stage)
                   VALUES (%s, %s, %s, %s, %s, %s, %s)
                   RETURNING id::text, task, confidence, friction, created_at""",
                (actor.workspace_id, actor.id, task, confidence, clean or None, thread_id, stage),
            ).fetchone()
            self._audit(conn, actor.workspace_id, actor.id, "pilot.feedback", row["id"],
                        {"task": task, "confidence": confidence})
        return {"id": row["id"], "task": row["task"], "confidence": row["confidence"],
                "friction": row["friction"], "createdAt": row["created_at"].isoformat(),
                **({"threadId": thread_id, "stage": stage} if thread_id else {})}

    def pilot_feedback(self, actor: Actor) -> list[dict]:
        if not actor.workspace_id:
            return []
        with self.connect() as conn:
            self._load(conn, actor, lock=False)
            rows = conn.execute(
                """SELECT id::text, task, confidence, friction, created_at, thread_id, thread_stage
                   FROM studio_pilot.pilot_feedback
                   WHERE workspace_id = %s AND actor_id = %s ORDER BY created_at DESC, id DESC LIMIT 100""",
                (actor.workspace_id, actor.id),
            ).fetchall()
        return [{"id": row["id"], "task": row["task"], "confidence": row["confidence"],
                 "friction": row["friction"], "createdAt": row["created_at"].isoformat(),
                 **({"threadId": row["thread_id"], "stage": row["thread_stage"]} if row["thread_id"] else {})}
                for row in rows]

    def pilot_feedback_summary(self, actor: Actor) -> dict:
        if not actor.workspace_id:
            raise HTTPException(403, "workspace_access")
        with self.connect() as conn:
            if self._load(conn, actor, lock=False)["workspace_role"] != "owner":
                raise HTTPException(403, "workspace_access")
            rows = conn.execute(
                """SELECT task, count(*)::int AS responses, round(avg(confidence), 2) AS average
                   FROM studio_pilot.pilot_feedback WHERE workspace_id = %s GROUP BY task ORDER BY task""",
                (actor.workspace_id,),
            ).fetchall()
            comments = conn.execute(
                """SELECT f.id::text, f.task, f.confidence, f.friction, f.created_at, a.name AS actor_name
                   FROM studio_pilot.pilot_feedback f JOIN studio_pilot.actors a ON a.id = f.actor_id
                   WHERE f.workspace_id = %s AND f.friction IS NOT NULL
                   ORDER BY f.created_at DESC, f.id DESC LIMIT 100""",
                (actor.workspace_id,),
            ).fetchall()
        return {"tasks": [{"task": row["task"], "responses": row["responses"],
                           "averageConfidence": float(row["average"])} for row in rows],
                "comments": [{"id": row["id"], "task": row["task"], "confidence": row["confidence"],
                              "friction": row["friction"], "actorName": row["actor_name"],
                              "createdAt": row["created_at"].isoformat()} for row in comments]}

    def record_job(self, actor: Actor, kind: str, target_id: str | None, *, status: str = "completed",
                   attempts: int = 1, error: str | None = None) -> str | None:
        with self.connect() as conn:
            self._load(conn, actor, lock=False)
            row = conn.execute(
                """INSERT INTO studio_pilot.document_jobs
                   (workspace_id, actor_id, kind, status, target_id, attempts, error)
                   VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id::text""",
                (actor.workspace_id, actor.id, kind, status, target_id, max(1, int(attempts)), error),
            ).fetchone()
        return row["id"]

    def enqueue_job(self, actor: Actor, kind: str, brand_id: str, source_name: str,
                    payload: bytes, *, target_id: str | None = None) -> str:
        if kind not in {"document.extract", "document.replace"}:
            raise HTTPException(422, "invalid_job")
        with self.connect() as conn:
            state = self._load(conn, actor, lock=True)
            if state["workspace_role"] == "viewer" or state["role"] != "operator":
                raise HTTPException(403, "document_access")
            if actor.workspace_id:
                pending = conn.execute(
                    """SELECT count(*) AS total, count(*) FILTER (WHERE kind='document.extract') AS additions
                       FROM studio_pilot.document_jobs WHERE workspace_id = %s AND status IN ('queued','running')""",
                    (actor.workspace_id,),
                ).fetchone()
                if pending["total"] >= state["queue_limit"]:
                    raise HTTPException(429, "queue_limit")
                stored = sum(len(room.get("documents", [])) for room in (state["archive"] or {}).get("rooms", []))
                if kind == "document.extract" and stored + pending["additions"] >= state["document_limit"]:
                    raise HTTPException(409, "document_limit")
            row = conn.execute(
                """INSERT INTO studio_pilot.document_jobs
                   (workspace_id, actor_id, kind, status, brand_id, source_name, payload, target_id, attempts)
                   VALUES (%s, %s, %s, 'queued', %s, %s, %s, %s, 1) RETURNING id::text""",
                (actor.workspace_id, actor.id, kind, brand_id, source_name[:200], payload, target_id),
            ).fetchone()
        return row["id"]

    @staticmethod
    def _job_data(row: dict, *, include_result: bool = False) -> dict:
        data = {
            "id": row["id"], "kind": row["kind"], "status": row["status"],
            "deadLetter": bool(row.get("dead_lettered_at")),
            "targetId": row["target_id"], "attempts": row["attempts"], "error": row["error"],
            "createdAt": row["created_at"].isoformat(), "updatedAt": row["updated_at"].isoformat(),
        }
        if include_result:
            data["result"] = row["result"]
        return data

    def job(self, actor: Actor, job_id: str, *, include_result: bool = False) -> dict | None:
        with self.connect() as conn:
            self._load(conn, actor, lock=False)
            if actor.workspace_id:
                row = conn.execute(
                    """SELECT id::text, kind, status, target_id, attempts, error, result, created_at, updated_at,
                              dead_lettered_at
                       FROM studio_pilot.document_jobs
                       WHERE id = %s AND workspace_id = %s AND actor_id = %s""",
                    (job_id, actor.workspace_id, actor.id),
                ).fetchone()
            else:
                row = conn.execute(
                    """SELECT id::text, kind, status, target_id, attempts, error, result, created_at, updated_at
                       FROM studio_pilot.document_jobs
                       WHERE id = %s AND workspace_id IS NULL AND actor_id = %s""",
                    (job_id, actor.id),
                ).fetchone()
        return self._job_data(row, include_result=include_result) if row else None

    def jobs(self, actor: Actor, *, limit: int = 100) -> list[dict]:
        with self.connect() as conn:
            self._load(conn, actor, lock=False)
            if actor.workspace_id:
                rows = conn.execute(
                    """SELECT id::text, kind, status, target_id, attempts, error, created_at, updated_at,
                              dead_lettered_at
                       FROM studio_pilot.document_jobs
                       WHERE workspace_id = %s ORDER BY dead_lettered_at DESC NULLS LAST, created_at DESC, id DESC LIMIT %s""",
                    (actor.workspace_id, max(1, min(int(limit), 200))),
                ).fetchall()
            else:
                rows = conn.execute(
                    """SELECT id::text, kind, status, target_id, attempts, error, created_at, updated_at
                       FROM studio_pilot.document_jobs
                       WHERE workspace_id IS NULL AND actor_id = %s
                       ORDER BY created_at DESC, id DESC LIMIT %s""",
                    (actor.id, max(1, min(int(limit), 200))),
                ).fetchall()
        return [self._job_data(row) for row in rows]

    @staticmethod
    def _require_workspace_thread(conn, actor: Actor, thread_id: str, *, write: bool = False
                                  ) -> tuple[int, dict, dict]:
        from .domain import read_view

        if not actor.workspace_id:
            raise HTTPException(403, "workspace_access")
        row = Store._load(conn, actor, lock=True)
        if (row["role"] != actor.account_role or row["policy"] != actor.policy
                or row["workspace_role"] != actor.workspace_role):
            raise HTTPException(409, "conflict")
        if write and actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        view = read_view(actor, row["archive"]) or {}
        for room in view.get("rooms", []):
            for thread in room.get("threads", []):
                if thread["id"] == thread_id:
                    return row["revision"], thread, room
        raise HTTPException(404, "thread_access")

    @staticmethod
    def _collaboration_row(conn, workspace_id: str, thread_id: str) -> dict | None:
        return conn.execute(
            """SELECT c.thread_id, c.assigned_actor_id::text AS assigned_actor_id,
                      a.name AS assigned_actor_name, c.review_state, c.version,
                      c.updated_by::text AS updated_by, c.updated_at,
                      c.approved_kind, c.approved_subject_id, c.approved_subject_version,
                      c.approved_hash, c.approved_by::text AS approved_by,
                      ab.name AS approved_by_name, c.approved_at, c.claim_ack
               FROM studio_pilot.thread_collaboration c
               LEFT JOIN studio_pilot.actors a ON a.id = c.assigned_actor_id
               LEFT JOIN studio_pilot.actors ab ON ab.id = c.approved_by
               WHERE c.workspace_id = %s AND c.thread_id = %s""",
            (workspace_id, thread_id),
        ).fetchone()

    def thread_collaboration(self, actor: Actor, thread_id: str) -> dict:
        with self.connect() as conn:
            revision, thread, room = self._require_workspace_thread(conn, actor, thread_id)
            subject = thread_subject(thread, room, actor)
            row = self._collaboration_row(conn, actor.workspace_id, thread_id)
            checks = guardrail_summary(conn, actor.workspace_id, thread, room, row, subject)
            guardrails, acknowledgement, reviewable = checks
            approval_valid = valid_approval(conn, actor.workspace_id, row, subject, thread, room, checks=checks)
            if row and row["review_state"] == "approved" and not approval_valid:
                self._revoke_approval(conn, actor.workspace_id, row, "binding_mismatch")
                row = self._collaboration_row(conn, actor.workspace_id, thread_id)
            comments = conn.execute(
                """SELECT c.id::text, c.actor_id::text AS actor_id, a.name AS actor_name,
                          c.body, c.anchor, c.suggestion, c.created_at, c.resolved, c.resolved_by::text AS resolved_by,
                          r.name AS resolved_by_name, c.resolved_at, c.subject_hash, c.subject_version
                   FROM studio_pilot.thread_comments c
                   JOIN studio_pilot.actors a ON a.id = c.actor_id
                   LEFT JOIN studio_pilot.actors r ON r.id = c.resolved_by
                   WHERE c.workspace_id = %s AND c.thread_id = %s
                   ORDER BY c.created_at, c.id""",
                (actor.workspace_id, thread_id),
            ).fetchall()
            activity = conn.execute(
                """SELECT e.id, e.action, e.target, e.metadata, e.created_at, a.name AS actor_name
                   FROM studio_pilot.audit_events e
                   LEFT JOIN studio_pilot.actors a ON a.id = e.actor_id
                   WHERE e.workspace_id = %s AND e.target = %s AND e.action LIKE 'thread.%%'
                   ORDER BY e.created_at DESC, e.id DESC LIMIT 30""",
                (actor.workspace_id, thread_id),
            ).fetchall()
            activity_view = [{
                "id": item["id"], "action": item["action"], "metadata": item["metadata"],
                "actor": item["actor_name"], "createdAt": item["created_at"].isoformat(),
            } for item in activity]
            guardrail_events = guardrail_history(activity_view, subject, guardrails)
            signatures = signers(conn, actor.workspace_id, thread_id, subject, room)
            previous, certificate = approval_history(
                conn, actor.workspace_id, thread, room, row["version"] if approval_valid else None)
            draft_author_id, draft_author_name = self._draft_author(
                conn, actor.workspace_id, thread_id, subject, thread.get("working"))
            brand = room.get("brand") or {}
            approval_policy = brand.get("approvalPolicy") or "author_allowed"
            require_second = bool(brand.get("requireSecondApproval"))
        return {
            "threadId": thread_id,
            "subjectHash": subject["hash"], "workspaceRevision": revision, "reviewable": reviewable,
            "assignedActorId": row["assigned_actor_id"] if row else None,
            "assignedActorName": row["assigned_actor_name"] if row else None,
            "reviewState": row["review_state"] if row else "draft",
            "version": row["version"] if row else 0,
            "subjectKind": subject["kind"], "subjectId": subject["id"], "subjectVersion": subject["version"],
            "approvalPolicy": approval_policy, "requireSecondApproval": require_second,
            "approvalPending": bool(row and row["review_state"] == "in_review" and require_second
                                    and 0 < len(signatures) < 2 and not row["approved_hash"]),
            "approvalSignatures": signatures, "previousApproval": previous, "certificate": certificate,
            "alreadySigned": any(item["actorId"] == actor.id for item in signatures),
            "draftAuthorId": draft_author_id, "draftAuthorName": draft_author_name,
            "currentUserIsAuthor": bool(draft_author_id and draft_author_id == actor.id),
            "warnings": review_warnings(thread, room, guardrails),
            "guardrails": {
                "ruleVersion": guardrails["ruleVersion"],
                "issues": guardrails["issues"],
                "blockingIssueIds": guardrails["blockingIssueIds"],
                "acknowledged": acknowledgement is not None,
                "acknowledgement": acknowledgement,
                "requiresAcknowledgement": bool(subject["reviewable"] and guardrails["blockingIssueIds"]
                                                and acknowledgement is None),
                "history": guardrail_events,
            },
            "approvalValid": approval_valid,
            "approvedAt": row["approved_at"].isoformat() if row and row["approved_at"] else None,
            "approvedByName": row["approved_by_name"] if row else None,
            "comments": [{
                "id": comment["id"], "actorId": comment["actor_id"],
                "actorName": comment["actor_name"], "body": comment["body"],
                "anchor": comment["anchor"], "suggestion": comment["suggestion"],
                "subjectVersion": comment["subject_version"], "outdated": comment["subject_hash"] != subject["hash"],
                "createdAt": comment["created_at"].isoformat(),
                "resolved": comment["resolved"],
                "resolvedByName": comment["resolved_by_name"],
                "resolvedAt": comment["resolved_at"].isoformat() if comment["resolved_at"] else None,
            } for comment in comments],
            "activity": activity_view,
        }

    def update_thread_collaboration(self, actor: Actor, thread_id: str, *,
                                    assigned_actor_id: str | None, review_state: str,
                                    version: int, subject_hash: str | None = None) -> dict:
        if (not actor.workspace_id or actor.role != "operator"
                or review_state not in {"draft", "in_review", "approved", "changes_requested"}
                or type(version) is not int or version < 0):
            raise HTTPException(403, "workspace_access")
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id, write=True)
            subject = thread_subject(thread, room, actor)
            if assigned_actor_id is not None:
                assigned = conn.execute(
                    """SELECT 1 FROM studio_pilot.workspace_members
                       WHERE workspace_id = %s AND actor_id = %s AND active AND role IN ('owner', 'editor')""",
                    (actor.workspace_id, assigned_actor_id),
                ).fetchone()
                if assigned is None:
                    raise HTTPException(422, "invalid_assignee")
            current = conn.execute(
                """SELECT * FROM studio_pilot.thread_collaboration
                   WHERE workspace_id = %s AND thread_id = %s FOR UPDATE""",
                (actor.workspace_id, thread_id),
            ).fetchone()
            expected = current["version"] if current else 0
            if expected != version:
                raise HTTPException(409, "conflict")
            if (current and current["review_state"] == "approved"
                    and not valid_approval(conn, actor.workspace_id, current, subject, thread, room)):
                self._revoke_approval(conn, actor.workspace_id, current, "content_changed", actor.id)
                conn.commit()
                raise HTTPException(409, "conflict")
            approved = review_state == "approved"
            guardrails, acknowledgement, reviewable = guardrail_summary(
                conn, actor.workspace_id, thread, room, current, subject)
            if ((subject_hash is not None and subject_hash != subject["hash"])
                    or (approved and (not reviewable or not subject_hash))):
                raise HTTPException(409, "review_changed")
            brand = room.get("brand") or {}
            policy = brand.get("approvalPolicy") or "author_allowed"
            require_second = bool(brand.get("requireSecondApproval"))
            author_id = None
            if approved and subject["kind"] == "draft":
                author_id, _ = self._draft_author(
                    conn, actor.workspace_id, thread_id, subject, thread.get("working"))
                if policy == "separate_reviewer" and (author_id is None or author_id == actor.id):
                    raise HTTPException(403, "separate_reviewer_required")
            effective_state = review_state
            if approved:
                if current and current["review_state"] == "approved":
                    raise HTTPException(409, "already_approved")
                inserted = conn.execute(
                    """INSERT INTO studio_pilot.thread_approval_signatures
                       (workspace_id, thread_id, subject_hash, actor_id)
                       VALUES (%s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                    (actor.workspace_id, thread_id, subject["hash"], actor.id),
                ).rowcount
                if not inserted:
                    raise HTTPException(409, "already_signed")
                signatures = signers(conn, actor.workspace_id, thread_id, subject, room)
                if not any(person["actorId"] == actor.id for person in signatures):
                    raise HTTPException(403, "workspace_access")
                if require_second and len(signatures) < 2:
                    effective_state = "in_review"
                    approved = False
            elif not (review_state == "in_review" and current and current["review_state"] == "in_review"):
                clear_signatures(conn, actor.workspace_id, thread_id)
                if current and current["review_state"] == "approved":
                    self._audit(conn, actor.workspace_id, actor.id, "thread.approval_revoked", thread_id,
                                {"reason": "review_reset", "previousReviewVersion": version})
            approved_kind = subject["kind"] if approved else None
            approved_subject_id = subject["id"] if approved else None
            approved_subject_version = subject["version"] if approved else None
            approved_hash = subject["hash"] if approved else None
            approved_by = actor.id if approved else None
            approved_at = datetime.now(timezone.utc) if approved else None
            if current:
                conn.execute(
                    """UPDATE studio_pilot.thread_collaboration
                       SET assigned_actor_id = %s, review_state = %s, version = version + 1,
                           updated_by = %s, updated_at = clock_timestamp(),
                           approved_kind = %s, approved_subject_id = %s,
                           approved_subject_version = %s, approved_hash = %s,
                           approved_by = %s, approved_at = %s
                       WHERE workspace_id = %s AND thread_id = %s""",
                    (assigned_actor_id, effective_state, actor.id, approved_kind, approved_subject_id,
                     approved_subject_version, approved_hash, approved_by, approved_at,
                     actor.workspace_id, thread_id),
                )
            else:
                conn.execute(
                    """INSERT INTO studio_pilot.thread_collaboration
                       (workspace_id, thread_id, assigned_actor_id, review_state, version, updated_by,
                        approved_kind, approved_subject_id, approved_subject_version, approved_hash,
                        approved_by, approved_at)
                       VALUES (%s, %s, %s, %s, 1, %s, %s, %s, %s, %s, %s, %s)""",
                    (actor.workspace_id, thread_id, assigned_actor_id, effective_state, actor.id,
                     approved_kind, approved_subject_id, approved_subject_version, approved_hash,
                     approved_by, approved_at),
                )
            if approved:
                digest = record_approval(conn, actor, thread, room, subject, version + 1, approved_at,
                                         signatures, author_id,
                                         guardrails=guardrails, claim_ack=acknowledgement)
                self._audit(conn, actor.workspace_id, actor.id, "thread.approved", thread_id,
                            {"sha256": digest, "reviewVersion": version + 1, "signatureCount": len(signatures),
                             "subjectHash": subject["hash"]})
            self._audit(conn, actor.workspace_id, actor.id, "thread.review", thread_id,
                        {"reviewState": effective_state, "requestedApproval": review_state == "approved",
                         "pendingSecondApproval": review_state == "approved" and effective_state == "in_review",
                         "assignedActorId": assigned_actor_id,
                         "subjectId": subject["id"], "subjectVersion": subject["version"], "subjectHash": subject["hash"]})
            previous_assignee = str(current["assigned_actor_id"]) if current and current["assigned_actor_id"] else None
            previous_state = current["review_state"] if current else "draft"
            if assigned_actor_id and assigned_actor_id != actor.id:
                kind = "assignment" if assigned_actor_id != previous_assignee else (
                    "review" if effective_state != previous_state else None
                )
                if kind:
                    self._notify(conn, actor.workspace_id, assigned_actor_id, kind, thread_id, created_by=actor.id)
        return self.thread_collaboration(actor, thread_id)

    def acknowledge_claim_guardrail(self, actor: Actor, thread_id: str, *,
                                    version: int, subject_hash: str, rule_version: str,
                                    issue_ids: list[str], reason: str) -> dict:
        if (not actor.workspace_id or actor.role != "operator"
                or actor.workspace_role != "owner" or type(version) is not int or version < 0):
            raise HTTPException(403, "workspace_access")
        clean = " ".join((reason or "").split())
        if not 3 <= len(clean) <= 500:
            raise HTTPException(422, "invalid_acknowledgement")
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id, write=True)
            subject = thread_subject(thread, room, actor)
            guardrails = draft_guardrails(thread, room)
            if (not subject["reviewable"] or not guardrails["blockingIssueIds"] or subject_hash != subject["hash"]
                    or rule_version != guardrails["ruleVersion"]
                    or sorted(issue_ids or []) != guardrails["blockingIssueIds"]):
                raise HTTPException(409, "review_changed")
            current = conn.execute(
                """SELECT * FROM studio_pilot.thread_collaboration
                   WHERE workspace_id = %s AND thread_id = %s FOR UPDATE""",
                (actor.workspace_id, thread_id),
            ).fetchone()
            expected = current["version"] if current else 0
            if expected != version:
                raise HTTPException(409, "conflict")
            if current and current["review_state"] == "approved":
                if valid_approval(conn, actor.workspace_id, current, subject, thread, room):
                    raise HTTPException(409, "already_approved")
                self._revoke_approval(conn, actor.workspace_id, current, "binding_mismatch", actor.id)
                conn.commit()
                raise HTTPException(409, "review_changed")
            clear_signatures(conn, actor.workspace_id, thread_id)
            now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
            acknowledgement = {
                "subjectHash": subject["hash"],
                "ruleVersion": guardrails["ruleVersion"],
                "issueIds": guardrails["blockingIssueIds"],
                "issueCodes": sorted({issue["code"] for issue in guardrails["issues"]}),
                "acknowledgedBy": actor.id,
                "acknowledgedByName": actor.name,
                "acknowledgedAt": now,
                "reason": clean,
            }
            if current:
                conn.execute(
                    """UPDATE studio_pilot.thread_collaboration
                       SET claim_ack = %s, version = version + 1, updated_by = %s,
                           updated_at = clock_timestamp()
                       WHERE workspace_id = %s AND thread_id = %s""",
                    (Jsonb(acknowledgement), actor.id, actor.workspace_id, thread_id),
                )
            else:
                conn.execute(
                    """INSERT INTO studio_pilot.thread_collaboration
                       (workspace_id, thread_id, review_state, version, updated_by, claim_ack)
                       VALUES (%s, %s, 'draft', 1, %s, %s)""",
                    (actor.workspace_id, thread_id, actor.id, Jsonb(acknowledgement)),
                )
            self._audit(conn, actor.workspace_id, actor.id, "thread.claim_acknowledged",
                        thread_id, {
                            "ruleVersion": guardrails["ruleVersion"],
                            "issueIds": guardrails["blockingIssueIds"],
                            "issueCodes": sorted({issue["code"] for issue in guardrails["issues"]}),
                            "issueCount": len(guardrails["blockingIssueIds"]),
                            "subjectHash": subject["hash"],
                        })
        return self.thread_collaboration(actor, thread_id)

    def handoff(self, actor: Actor, thread_id: str, subject_hash: str, version: int) -> dict:
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id, write=True)
            subject = thread_subject(thread, room, actor)
            current = self._collaboration_row(conn, actor.workspace_id, thread_id)
            if (not valid_approval(conn, actor.workspace_id, current, subject, thread, room)
                    or current["version"] != version or subject["kind"] != "draft"
                    or subject_hash != subject["hash"] or not subject["copyable"]):
                raise HTTPException(409, "review_changed")
            self._audit(conn, actor.workspace_id, actor.id, "thread.handoff", thread_id,
                        {"subjectId": subject["id"], "subjectVersion": subject["version"]})
            return {key: thread["working"][key] for key in ("id", "version", "subject", "body")}

    def outreach_package(self, actor: Actor, thread_id: str, subject_hash: str, version: int) -> dict:
        from .records import projects_for
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id, write=True)
            subject = thread_subject(thread, room, actor)
            current = self._collaboration_row(conn, actor.workspace_id, thread_id)
            if (not valid_approval(conn, actor.workspace_id, current, subject, thread, room)
                    or current["version"] != version or subject["kind"] != "draft"
                    or subject_hash != subject["hash"]):
                raise HTTPException(409, "review_changed")
            draft = thread["working"]
            project = next((item for item in projects_for(actor, {"rooms": [room], "current": room["brand"]["id"]})
                            if item["brand"]["id"] == room["brand"]["id"]), {})
            buyers = [*project.get("buyers", []), *room.get("manual", [])]
            buyer = next((item for item in buyers if item.get("id") == draft["buyerId"]), {})
            if is_sample_buyer(buyer):
                raise HTTPException(409, "sample_buyer")
            contact = next((item for item in room.get("buyerContacts", [])
                            if item.get("buyerId") == draft["buyerId"]
                            and item.get("buyerVersion") == draft.get("buyerVersion")), {})
            _, certificate = approval_history(conn, actor.workspace_id, thread, room, current["version"])
            if not certificate:
                raise HTTPException(409, "review_changed")
            documents = {item["id"]: item for item in room.get("documents", [])}
            package = {
                "kind": "studio-outreach-simulation-v1", "simulation": True, "sent": False, "channel": "email",
                "brandId": room["brand"]["id"], "buyerId": draft["buyerId"], "threadId": thread["id"],
                "recipientName": buyer.get("name") or draft["buyerId"], "recipientEmail": contact.get("email"),
                "draft": {key: draft[key] for key in ("id", "version", "subject", "body")},
                "reviewVersion": current["version"], "subjectHash": subject["hash"],
                "approvalDigest": certificate["sha256"],
                "sources": [{"id": item["id"], "name": item["name"], "version": item.get("version", 1),
                             "role": item.get("role") or "general"}
                            for item in documents.values() if item["id"] in thread.get("sourceIds", [])],
            }
            digest = fingerprint(package)
            self._audit(conn, actor.workspace_id, actor.id, "thread.outreach_prepared", thread_id,
                        {"packageDigest": digest, "approvalDigest": certificate["sha256"],
                         "draftId": draft["id"], "draftVersion": draft["version"],
                         "simulation": True})
            return {"package": package, "digest": digest}

    def dry_run_delivery(self, actor: Actor, thread_id: str, subject_hash: str, version: int) -> dict:
        prepared = self.outreach_package(actor, thread_id, subject_hash, version)
        package, digest = prepared["package"], prepared["digest"]
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id, write=True)
            subject = thread_subject(thread, room, actor)
            current = self._collaboration_row(conn, actor.workspace_id, thread_id)
            if (not valid_approval(conn, actor.workspace_id, current, subject, thread, room)
                    or current["version"] != version or subject_hash != subject["hash"]):
                raise HTTPException(409, "review_changed")
            draft = thread["working"]
            contact = next((item for item in room.get("buyerContacts", [])
                            if item.get("buyerId") == draft["buyerId"]
                            and item.get("buyerVersion") == draft.get("buyerVersion")), {})
            suppressed = False
            for item in room.get("threads", []):
                if item.get("activeId") != draft["buyerId"]:
                    continue
                reply = ((item.get("plan") or {}).get("assistant") or {}).get("reply") or {}
                if reply.get("hold") == "optout":
                    suppressed = True
                    break
            mode = os.environ.get("STUDIO_PILOT_DELIVERY_MODE", "dry_run").strip().lower()
            result = DryRunGateway().dispatch(package, digest, recipient=contact.get("email"),
                                              suppressed=suppressed, mode=mode)
            result["idempotencyKey"] = delivery_idempotency_key(package, digest)
            self._audit(conn, actor.workspace_id, actor.id, "thread.delivery_dry_run", thread_id,
                        {"packageDigest": digest, "approvalDigest": package["approvalDigest"],
                         "status": result["status"], "mode": "dry_run", "simulation": True})
            return result

    def add_thread_comment(self, actor: Actor, thread_id: str, body: str, subject_hash: str | None,
                           anchor: dict | None = None, suggestion: str | None = None) -> dict:
        if not actor.workspace_id or actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        clean = (body or "").strip()
        if not 1 <= len(clean) <= 2000:
            raise HTTPException(422, "invalid_comment")
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id, write=True)
            subject = thread_subject(thread, room)
            if subject_hash != subject["hash"]:
                raise HTTPException(409, "review_changed")
            validate_anchor(thread, room, anchor, suggestion)
            row = conn.execute(
                """INSERT INTO studio_pilot.thread_comments
                   (workspace_id, thread_id, actor_id, body, subject_hash, subject_version, anchor, suggestion)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                   RETURNING id::text, actor_id::text AS actor_id, body, created_at""",
                (actor.workspace_id, thread_id, actor.id, clean, subject_hash, subject["version"],
                 Jsonb(anchor) if anchor else None, suggestion),
            ).fetchone()
            self._audit(conn, actor.workspace_id, actor.id, "thread.comment", thread_id,
                        {"commentId": row["id"], "anchor": (anchor or {}).get("field"),
                         "hasSuggestion": suggestion is not None})
            collaboration = self._collaboration_row(conn, actor.workspace_id, thread_id)
            assigned = collaboration["assigned_actor_id"] if collaboration else None
            members = conn.execute(
                """SELECT m.actor_id::text AS actor_id, a.name
                   FROM studio_pilot.workspace_members m
                   JOIN studio_pilot.actors a ON a.id = m.actor_id
                   WHERE m.workspace_id = %s AND m.active""",
                (actor.workspace_id,),
            ).fetchall()
            mentioned = {
                member["actor_id"] for member in members
                if re.search(r"(?<![a-z0-9_])@" + re.escape(member["name"]) + r"(?![a-z0-9_.-])",
                             clean, re.I)
            }
            for member_id in mentioned:
                self._notify(conn, actor.workspace_id, member_id, "mention", thread_id,
                             created_by=actor.id, comment_id=row["id"])
            if assigned and assigned != actor.id and assigned not in mentioned:
                self._notify(conn, actor.workspace_id, assigned, "comment", thread_id,
                             created_by=actor.id, comment_id=row["id"])
        return {
            "id": row["id"], "actorId": row["actor_id"], "actorName": actor.name,
            "body": row["body"], "createdAt": row["created_at"].isoformat(),
            "anchor": anchor, "suggestion": suggestion,
            "resolved": False, "resolvedByName": None, "resolvedAt": None,
            "subjectVersion": subject["version"], "outdated": False,
        }

    def resolve_thread_comment(self, actor: Actor, thread_id: str, comment_id: str, resolved: bool) -> dict:
        if not actor.workspace_id or actor.role != "operator" or type(resolved) is not bool:
            raise HTTPException(403, "workspace_access")
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id, write=True)
            existing = conn.execute(
                """SELECT c.id::text, c.actor_id::text AS actor_id, a.name AS actor_name,
                          c.subject_version, c.subject_hash, c.anchor, c.suggestion
                   FROM studio_pilot.thread_comments c
                   JOIN studio_pilot.actors a ON a.id = c.actor_id
                   WHERE c.id = %s AND c.workspace_id = %s AND c.thread_id = %s FOR UPDATE OF c""",
                (comment_id, actor.workspace_id, thread_id),
            ).fetchone()
            if existing is None:
                raise HTTPException(404, "comment_access")
            row = conn.execute(
                """UPDATE studio_pilot.thread_comments
                   SET resolved = %s,
                       resolved_by = CASE WHEN %s THEN %s::uuid ELSE NULL END,
                       resolved_at = CASE WHEN %s THEN clock_timestamp() ELSE NULL END
                   WHERE id = %s AND workspace_id = %s AND thread_id = %s
                   RETURNING id::text, body, created_at, resolved, resolved_by::text AS resolved_by,
                             resolved_at""",
                (resolved, resolved, actor.id, resolved, comment_id, actor.workspace_id, thread_id),
            ).fetchone()
            self._audit(conn, actor.workspace_id, actor.id,
                        "thread.comment_resolved" if resolved else "thread.comment_reopened",
                        thread_id, {"commentId": comment_id})
        return {
            "id": row["id"], "actorId": existing["actor_id"], "actorName": existing["actor_name"],
            "body": row["body"], "createdAt": row["created_at"].isoformat(),
            "resolved": row["resolved"], "resolvedByName": actor.name if resolved else None,
            "resolvedAt": row["resolved_at"].isoformat() if row["resolved_at"] else None,
            "subjectVersion": existing["subject_version"],
            "anchor": existing["anchor"], "suggestion": existing["suggestion"],
            "outdated": existing["subject_hash"] != thread_subject(thread, room)["hash"],
        }

    @staticmethod
    def _visible_reviews(conn, actor: Actor, *, lock: bool = False) -> dict:
        from .domain import read_view

        row = Store._load(conn, actor, lock=lock)
        if (row["role"] != actor.account_role or row["workspace_role"] != actor.workspace_role
                or row["policy"] != actor.policy):
            raise HTTPException(409, "conflict")
        return threads_in_archive(read_view(actor, row["archive"]))

    @staticmethod
    def _cancel_notifications(conn, workspace_id, actor_id, kinds=None):
        conn.execute(
            """UPDATE studio_pilot.mail_outbox o SET status = 'failed', body_ciphertext = NULL,
                      last_error = 'cancelled', updated_at = clock_timestamp()
               FROM studio_pilot.notifications n
               WHERE o.notification_id = n.id AND o.status = 'queued'
                 AND n.workspace_id = %s AND n.actor_id = %s AND (%s OR n.kind = ANY(%s::text[]))""",
            (workspace_id, actor_id, kinds is None, kinds or []),
        )
        conn.execute(
            """UPDATE studio_pilot.notifications SET email_requested = false
               WHERE workspace_id = %s AND actor_id = %s AND email_requested
                 AND (%s OR kind = ANY(%s::text[]))""",
            (workspace_id, actor_id, kinds is None, kinds or []),
        )

    @staticmethod
    def _notification_prefs(row: dict | None) -> dict:
        values = row or {
            "assignment": True, "review": True, "comment": True, "mention": True,
            "approval_revoked": True, "digest": True, "in_app": True, "email": False,
            "quiet_start": None, "quiet_end": None, "timezone": "Asia/Singapore",
        }
        return {
            "assignment": bool(values["assignment"]), "review": bool(values["review"]),
            "comment": bool(values["comment"]), "mention": bool(values["mention"]),
            "approvalRevoked": bool(values["approval_revoked"]), "digest": bool(values["digest"]),
            "inApp": bool(values["in_app"]), "email": bool(values["email"]),
            "quietStart": values["quiet_start"], "quietEnd": values["quiet_end"],
            "timezone": values["timezone"],
        }

    def notification_preferences(self, actor: Actor) -> dict:
        if not actor.workspace_id:
            return self._notification_prefs(None)
        with self.connect() as conn:
            self._load(conn, actor, lock=False)
            row = conn.execute(
                """SELECT assignment_enabled AS assignment, review_enabled AS review,
                          comment_enabled AS comment, mention_enabled AS mention,
                          approval_revoked_enabled AS approval_revoked, digest_enabled AS digest,
                          in_app, email, quiet_start, quiet_end, timezone
                   FROM studio_pilot.notification_preferences
                   WHERE workspace_id = %s AND actor_id = %s""", (actor.workspace_id, actor.id),
            ).fetchone()
        return self._notification_prefs(row)

    def update_notification_preferences(self, actor: Actor, changes: dict) -> dict:
        if not actor.workspace_id:
            raise HTTPException(422, "workspace_required")
        with self.connect() as conn:
            self._load(conn, actor, lock=True)
            row = conn.execute(
                """SELECT assignment_enabled AS assignment, review_enabled AS review,
                          comment_enabled AS comment, mention_enabled AS mention,
                          approval_revoked_enabled AS approval_revoked, digest_enabled AS digest,
                          in_app, email, quiet_start, quiet_end, timezone
                   FROM studio_pilot.notification_preferences
                   WHERE workspace_id = %s AND actor_id = %s FOR UPDATE""", (actor.workspace_id, actor.id),
            ).fetchone()
            current = self._notification_prefs(row)
            allowed = {"assignment", "review", "comment", "mention", "approvalRevoked", "digest",
                       "inApp", "email", "quietStart", "quietEnd", "timezone"}
            if set(changes) - allowed:
                raise HTTPException(422, "invalid_preferences")
            current.update(changes)
            for key in ("assignment", "review", "comment", "mention", "approvalRevoked", "digest", "inApp", "email"):
                if type(current[key]) is not bool:
                    raise HTTPException(422, "invalid_preferences")
            if not current["inApp"] and not current["email"]:
                raise HTTPException(422, "delivery_required")
            if current["email"] and not conn.execute(
                "SELECT 1 FROM studio_pilot.actors WHERE id = %s AND email_verified_at IS NOT NULL AND email IS NOT NULL",
                (actor.id,),
            ).fetchone():
                raise HTTPException(422, "verified_email_required")
            for key in ("quietStart", "quietEnd"):
                if current[key] is not None and (type(current[key]) is not int or not 0 <= current[key] <= 23):
                    raise HTTPException(422, "invalid_quiet_hours")
            if (current["quietStart"] is None) != (current["quietEnd"] is None):
                raise HTTPException(422, "invalid_quiet_hours")
            if current["quietStart"] is not None and current["quietStart"] == current["quietEnd"]:
                current["quietStart"] = current["quietEnd"] = None
            if not isinstance(current["timezone"], str) or len(current["timezone"]) > 80:
                raise HTTPException(422, "invalid_timezone")
            try:
                ZoneInfo(current["timezone"])
            except (ZoneInfoNotFoundError, ValueError, TypeError):
                raise HTTPException(422, "invalid_timezone") from None
            conn.execute(
                """INSERT INTO studio_pilot.notification_preferences
                   (workspace_id, actor_id, assignment_enabled, review_enabled, comment_enabled,
                    mention_enabled, approval_revoked_enabled, digest_enabled, in_app, email,
                    quiet_start, quiet_end, timezone, updated_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, clock_timestamp())
                   ON CONFLICT (workspace_id, actor_id) DO UPDATE SET
                     assignment_enabled = EXCLUDED.assignment_enabled,
                     review_enabled = EXCLUDED.review_enabled,
                     comment_enabled = EXCLUDED.comment_enabled,
                     mention_enabled = EXCLUDED.mention_enabled,
                     approval_revoked_enabled = EXCLUDED.approval_revoked_enabled,
                     digest_enabled = EXCLUDED.digest_enabled,
                     in_app = EXCLUDED.in_app, email = EXCLUDED.email,
                     quiet_start = EXCLUDED.quiet_start, quiet_end = EXCLUDED.quiet_end,
                     timezone = EXCLUDED.timezone, updated_at = clock_timestamp()""",
                (actor.workspace_id, actor.id, current["assignment"], current["review"],
                 current["comment"], current["mention"], current["approvalRevoked"], current["digest"],
                 current["inApp"], current["email"], current["quietStart"], current["quietEnd"], current["timezone"]),
            )
            disabled = [("approval_revoked" if key == "approvalRevoked" else key)
                        for key in ("assignment", "review", "comment", "mention", "approvalRevoked", "digest")
                        if not current[key]]
            if not current["email"] or disabled:
                self._cancel_notifications(conn, actor.workspace_id, actor.id, disabled if current["email"] else None)
            self._audit(conn, actor.workspace_id, actor.id, "notifications.updated", actor.id,
                        {"fields": sorted(changes)})
        return current

    def notifications(self, actor: Actor, *, unread_only: bool = False) -> list[dict]:
        if not actor.workspace_id:
            return []
        with self.connect() as conn:
            visible = self._visible_reviews(conn, actor)
            rows = conn.execute(
                """SELECT n.id::text, n.kind, n.thread_id, n.comment_id::text AS comment_id,
                          a.name AS created_by_name, n.read_at, n.created_at
                   FROM studio_pilot.notifications n
                   LEFT JOIN studio_pilot.actors a ON a.id = n.created_by
                   WHERE n.workspace_id = %s AND n.actor_id = %s
                     AND n.in_app = true
                     AND (n.thread_id = ANY(%s::text[]) OR (n.kind = 'digest' AND %s))
                     AND (%s = false OR n.read_at IS NULL)
                   ORDER BY n.created_at DESC, n.id DESC LIMIT 100""",
                (actor.workspace_id, actor.id, list(visible), bool(visible), unread_only),
            ).fetchall()
        return [{
            "id": row["id"], "kind": row["kind"], "threadId": row["thread_id"],
            "brandId": visible[row["thread_id"]][1]["brand"]["id"] if row["thread_id"] else None,
            "commentId": row["comment_id"], "createdBy": row["created_by_name"],
            "readAt": row["read_at"].isoformat() if row["read_at"] else None,
            "createdAt": row["created_at"].isoformat(),
        } for row in rows]

    def mark_notifications_read(self, actor: Actor, ids: list[str] | None = None) -> int:
        if not actor.workspace_id:
            return 0
        with self.connect() as conn:
            visible = self._visible_reviews(conn, actor)
            result = conn.execute(
                """UPDATE studio_pilot.notifications SET read_at = clock_timestamp()
                   WHERE workspace_id = %s AND actor_id = %s AND read_at IS NULL AND in_app
                     AND (thread_id = ANY(%s::text[]) OR (kind = 'digest' AND %s))
                     AND (%s OR id = ANY(%s::uuid[]))""",
                (actor.workspace_id, actor.id, list(visible), bool(visible), not ids, ids or []),
            )
        return result.rowcount

    def review_queue(self, actor: Actor, *, assigned_to_me: bool = False) -> list[dict]:
        if not actor.workspace_id:
            return []
        with self.connect() as conn:
            threads = self._visible_reviews(conn, actor, lock=True)
            rows = conn.execute(
                """SELECT c.*, a.name AS assigned_actor_name,
                          ab.name AS approved_by_name
                   FROM studio_pilot.thread_collaboration c
                   LEFT JOIN studio_pilot.actors a ON a.id = c.assigned_actor_id
                   LEFT JOIN studio_pilot.actors ab ON ab.id = c.approved_by
                   WHERE c.workspace_id = %s""",
                (actor.workspace_id,),
            ).fetchall()
            signature_counts = {
                row["thread_id"]: row["count"] for row in conn.execute(
                    """SELECT thread_id, count(*)::int AS count
                       FROM studio_pilot.thread_approval_signatures
                       WHERE workspace_id = %s GROUP BY thread_id""",
                    (actor.workspace_id,),
                ).fetchall()
            }
            items = []
            now = datetime.now(timezone.utc)
            for stored in rows:
                thread_id = stored["thread_id"]
                if thread_id not in threads:
                    continue
                thread, room = threads[thread_id]
                brand = room["brand"]
                subject = thread_subject(thread, room, actor)
                review_state = stored["review_state"]
                version = stored["version"]
                if review_state == "approved" and not valid_approval(
                        conn, actor.workspace_id, stored, subject, thread, room):
                    self._revoke_approval(conn, actor.workspace_id, dict(stored), "binding_mismatch")
                    review_state, version = "in_review", version + 1
                assigned = stored["assigned_actor_id"]
                if assigned_to_me and str(assigned) != actor.id:
                    continue
                updated_at = stored["updated_at"]
                stalled = review_state in {"in_review", "changes_requested"} and updated_at < now - timedelta(days=2)
                required_signatures = 2 if brand.get("requireSecondApproval") else 1
                signature_count = signature_counts.get(thread_id, 0)
                approval_pending = bool(
                    review_state == "in_review" and required_signatures == 2
                    and 0 < signature_count < 2 and not stored["approved_hash"]
                )
                items.append({
                    "threadId": thread_id, "title": thread.get("title") or thread_id,
                    "brandId": brand.get("id"), "brandName": brand.get("name"), "stage": thread.get("stage"),
                    "assignedActorId": str(assigned) if assigned else None,
                    "assignedActorName": stored["assigned_actor_name"],
                    "reviewState": review_state, "version": version,
                    "approvalValid": bool(review_state == "approved" and subject["reviewable"]
                                          and stored["approved_hash"] == subject["hash"]),
                    "stalled": stalled, "updatedAt": updated_at.isoformat(),
                    "approvalPending": approval_pending,
                    "signatureCount": signature_count, "requiredSignatures": required_signatures,
                })
        priority = {"changes_requested": 0, "in_review": 1, "approved": 2, "draft": 3}
        items.sort(key=lambda item: (not item["stalled"], priority.get(item["reviewState"], 9),
                                     item["updatedAt"]), reverse=False)
        return items

    def review_digest(self, actor: Actor) -> dict:
        items = self.review_queue(actor)
        assigned = [item for item in items if item["assignedActorId"] == actor.id]
        unread = len(self.notifications(actor, unread_only=True))
        return {
            "assigned": len(assigned),
            "inReview": sum(1 for item in items if item["reviewState"] == "in_review"),
            "changesRequested": sum(1 for item in items if item["reviewState"] == "changes_requested"),
            "approved": sum(1 for item in items if item["reviewState"] == "approved" and item["approvalValid"]),
            "stalled": sum(1 for item in items if item["stalled"]),
            "unread": unread,
            "next": assigned[:5],
        }

    def review_metrics(self, actor: Actor) -> dict:
        if not actor.workspace_id or actor.workspace_role != "owner" or actor.role != "operator":
            raise HTTPException(403, "workspace_access")
        actions = ("thread.review", "thread.approved", "thread.claim_acknowledged",
                   "thread.claim_ack_invalidated", "thread.approval_revoked")
        with self.connect() as conn:
            row = self._load(conn, actor, lock=False)
            if row["workspace_role"] != "owner" or row["role"] != "operator":
                raise HTTPException(403, "workspace_access")
            events = conn.execute(
                """SELECT e.id, e.action, e.target, e.metadata, e.created_at
                   FROM studio_pilot.audit_events e
                   WHERE e.workspace_id = %s AND e.action = ANY(%s::text[])""",
                (actor.workspace_id, list(actions)),
            ).fetchall()
            archive = row["archive"] or {}
        decisions = [decision for room in archive.get("rooms", [])
                     for decision in room.get("reviewDecisions", [])]
        stalled = sum(1 for item in self.review_queue(actor) if item.get("stalled"))
        return summarize_review_friction(events, decisions, stalled_reviews=stalled)

    def knowledge_impact(self, actor: Actor, brand_id: str, knowledge_id: str) -> dict:
        from .domain import read_view
        from .opportunities import _current

        with self.connect() as conn:
            row = self._load(conn, actor, lock=False)
            archive = row["archive"]
            if not isinstance(archive, dict) or "rooms" not in archive:
                raise HTTPException(404, "knowledge_access")
            view = read_view(actor, archive) or {}
            room = next((item for item in view.get("rooms", [])
                         if item["brand"]["id"] == brand_id), None)
            if room is None:
                raise HTTPException(404, "knowledge_access")
            entry = next((item for item in room.get("knowledgeEntries", [])
                          if item["id"] == knowledge_id), None)
            if entry is None:
                raise HTTPException(404, "knowledge_access")

            def thread_citations(thread: dict) -> list[dict]:
                found = []
                for line in thread.get("log", []):
                    found.extend(line.get("citations") or [])
                    if isinstance(line.get("citation"), dict):
                        found.append(line["citation"])
                answer = (((thread.get("plan") or {}).get("assistant") or {}).get("document") or {})
                found.extend(answer.get("citations") or ([answer["citation"]] if answer.get("citation") else []))
                return found

            today = date.today().isoformat()

            def dependency(target_room: dict, target_entry: dict) -> dict:
                usable = target_entry.get("status") == "approved" and (
                    not target_entry.get("reviewBy") or target_entry["reviewBy"] >= today)
                target_doc_id = f"knowledge:{target_entry['id']}"
                thread_hits = []
                for thread in target_room.get("threads", []):
                    cited = [int(citation.get("docVersion") or 1)
                             for citation in thread_citations(thread)
                             if citation.get("docId") == target_doc_id]
                    if not cited:
                        continue
                    versions = sorted(set(cited))
                    stale = (not usable) or any(version != target_entry["version"] for version in versions)
                    thread_hits.append({
                        "threadId": thread["id"], "title": thread.get("title") or thread["id"],
                        "citedVersions": versions, "stale": stale,
                    })
                approvals = []
                legacy = 0
                if actor.workspace_id:
                    for hit in thread_hits:
                        records = conn.execute(
                            """SELECT review_version, certificate, digest
                               FROM studio_pilot.approval_records
                               WHERE workspace_id = %s AND thread_id = %s
                               ORDER BY review_version DESC""",
                            (actor.workspace_id, hit["threadId"]),
                        ).fetchall()
                        record = next((item for item in records
                                       if fingerprint(item["certificate"]) == item["digest"]), None)
                        if record is None:
                            continue
                        payload = record["certificate"]
                        knowledge_sources = payload.get("knowledgeSources")
                        if not isinstance(knowledge_sources, list):
                            legacy += 1
                            continue
                        matched = [source for source in knowledge_sources
                                   if isinstance(source, dict) and source.get("id") == target_doc_id]
                        if not matched:
                            continue
                        approvals.append({
                            "threadId": hit["threadId"], "title": hit["title"],
                            "digest": record["digest"], "reviewVersion": record["review_version"],
                            "approvedAt": payload.get("approvedAt"),
                            "approvedByName": payload.get("approvedByName"),
                            "sourceVersions": sorted({
                                int(source.get("version") or 1) for source in matched
                            }),
                        })
                return {
                    "threads": thread_hits, "certificates": approvals,
                    "legacyCertificateCount": legacy,
                    "alreadyStale": sum(1 for hit in thread_hits if hit["stale"]),
                    "willBecomeStale": sum(1 for hit in thread_hits
                                           if not hit["stale"] and target_entry.get("version") in hit["citedVersions"]),
                }

            def drift_state(copy: dict, source: dict) -> str:
                if copy.get("status") == "expired":
                    return "target_retired"
                copy_version = copy.get("sourceKnowledgeVersion")
                source_version = source.get("version")
                source_expired = bool(source.get("reviewBy") and source["reviewBy"] < today)
                source_retired = (bool(source.get("retiredAt")) or source.get("status") == "expired"
                                  or (source.get("status") == "approved" and source_expired))
                if source_retired:
                    if type(source_version) is not int or type(copy_version) is not int:
                        return "source_retired"
                    return "source_retired" if source_version >= copy_version else "source_changed"
                if source.get("status") != "approved":
                    if type(source_version) is int and type(copy_version) is int and source_version > copy_version:
                        return "source_pending"
                    return "current"
                if type(source_version) is int and type(copy_version) is int:
                    if source_version > copy_version:
                        return "source_updated"
                    if source_version < copy_version:
                        return "source_changed"
                return "current"

            source_dependency = dependency(room, entry)
            threads = source_dependency["threads"]
            certificates = source_dependency["certificates"]
            legacy_certificates = source_dependency["legacyCertificateCount"]
            deals = {deal["id"]: deal for deal in room.get("opportunities", [])}
            opportunity_ids: list[str] = []
            thread_lookup = {thread["id"]: thread for thread in room.get("threads", [])}
            followups = room.get("followups", [])
            for hit in threads:
                thread = thread_lookup[hit["threadId"]]
                linked = set()
                opportunity = (((thread.get("plan") or {}).get("assistant") or {}).get("opportunity") or {})
                if opportunity.get("dealId"):
                    linked.add(opportunity["dealId"])
                draft_id = (thread.get("working") or {}).get("id")
                for record in followups:
                    if record.get("threadId") == hit["threadId"] or (draft_id and record.get("draftId") == draft_id):
                        if record.get("dealId"):
                            linked.add(record["dealId"])
                if thread.get("lastDealEvent"):
                    linked.update(deal["id"] for deal in deals.values()
                                  if any(event.get("id") == thread["lastDealEvent"]
                                         for event in deal.get("events", [])))
                opportunity_ids.extend(item for item in linked if item in deals)
            opportunities = []
            for deal_id in dict.fromkeys(opportunity_ids):
                deal = deals[deal_id]
                current = _current(deal)
                opportunities.append({
                    "dealId": deal_id, "dealName": deal.get("name"),
                    "stage": current.get("stage") if current else None,
                })
            downstream_copies = []
            for other in view.get("rooms", []):
                if other["brand"]["id"] == brand_id:
                    continue
                for copy in other.get("knowledgeEntries", []):
                    if copy.get("sourceBrandId") == brand_id and copy.get("sourceKnowledgeId") == knowledge_id:
                        copy_dependency = dependency(other, copy)
                        downstream_copies.append({
                            "brandId": other["brand"]["id"], "brandName": other["brand"].get("name"),
                            "knowledgeId": copy["id"], "title": copy.get("title"),
                            "status": copy.get("status"), "version": copy.get("version"),
                            "language": copy.get("language"),
                            "sourceBrandName": copy.get("sourceBrandName"),
                            "sourceKnowledgeVersion": copy.get("sourceKnowledgeVersion"),
                            "drift": drift_state(copy, entry),
                            "citations": {
                                "threads": copy_dependency["threads"],
                                "threadCount": len(copy_dependency["threads"]),
                                "approvalCertificates": copy_dependency["certificates"],
                                "certificateCount": len(copy_dependency["certificates"]),
                                "legacyCertificateCount": copy_dependency["legacyCertificateCount"],
                            },
                            "alreadyStale": copy_dependency["alreadyStale"],
                            "willBecomeStale": copy_dependency["willBecomeStale"],
                        })
            downstream = {
                "brandCount": len({copy["brandId"] for copy in downstream_copies}),
                "copyCount": len(downstream_copies),
                "threadCount": sum(copy["citations"]["threadCount"] for copy in downstream_copies),
                "certificateCount": sum(copy["citations"]["certificateCount"] for copy in downstream_copies),
                "legacyCertificateCount": sum(copy["citations"]["legacyCertificateCount"]
                                              for copy in downstream_copies),
                "copies": downstream_copies,
            }
            reuse_copies = [{
                "brandId": copy["brandId"], "brandName": copy["brandName"],
                "knowledgeId": copy["knowledgeId"], "title": copy["title"],
                "status": copy["status"], "version": copy["version"],
                "language": copy["language"],
                "sourceKnowledgeVersion": copy["sourceKnowledgeVersion"], "drift": copy["drift"],
                "citationCount": copy["citations"]["threadCount"],
                "certificateCount": copy["citations"]["certificateCount"],
            } for copy in downstream_copies]
            return {
                "brandId": brand_id, "brandName": room["brand"].get("name"),
                "knowledgeId": knowledge_id, "title": entry.get("title"),
                "status": entry.get("status"), "version": entry.get("version"),
                "sourceBrandId": entry.get("sourceBrandId"),
                "sourceBrandName": entry.get("sourceBrandName"),
                "sourceKnowledgeVersion": entry.get("sourceKnowledgeVersion"),
                "citations": {
                    "threads": threads, "threadCount": len(threads),
                    "approvalCertificates": certificates, "certificateCount": len(certificates),
                    "legacyCertificateCount": legacy_certificates,
                },
                "opportunities": opportunities,
                "reuseCopies": reuse_copies,
                "downstream": downstream,
                "alreadyStale": source_dependency["alreadyStale"],
                "willBecomeStale": source_dependency["willBecomeStale"],
            }

    @staticmethod
    def _approval_audit_events(conn, workspace_id: str, thread_id: str, approved_at) -> list[dict]:
        actions = ["thread.review", "thread.claim_acknowledged", "thread.claim_ack_invalidated",
                   "thread.approval_revoked", "thread.approved"]
        query = (
            """SELECT e.action, e.metadata, e.created_at, a.name AS actor_name
               FROM studio_pilot.audit_events e
               LEFT JOIN studio_pilot.actors a ON a.id = e.actor_id
               WHERE e.workspace_id = %s AND e.target = %s AND e.action = ANY(%s::text[])"""
        )
        params: list = [workspace_id, thread_id, actions]
        try:
            cutoff = datetime.fromisoformat(str(approved_at).replace("Z", "+00:00"))
            if cutoff.tzinfo is None:
                cutoff = cutoff.replace(tzinfo=timezone.utc)
            query += " AND e.created_at <= %s"
            params.append(cutoff)
        except (TypeError, ValueError):
            pass
        rows = conn.execute(query + " ORDER BY e.created_at, e.id", tuple(params)).fetchall()
        return [{
            "action": row["action"], "metadata": row["metadata"] or {},
            "created_at": row["created_at"], "actor": row["actor_name"],
        } for row in rows]

    @staticmethod
    def _currently_valid(conn, actor: Actor, thread: dict, room: dict) -> bool:
        row = Store._collaboration_row(conn, actor.workspace_id, thread["id"])
        if not row or row["review_state"] != "approved":
            return False
        subject = thread_subject(thread, room, actor)
        return bool(valid_approval(conn, actor.workspace_id, row, subject, thread, room))

    def approval_trace(self, actor: Actor, thread_id: str) -> dict:
        if not actor.workspace_id:
            raise HTTPException(403, "workspace_access")
        with self.connect() as conn:
            _, thread, room = self._require_workspace_thread(conn, actor, thread_id)
            records = conn.execute(
                """SELECT review_version, certificate, digest
                   FROM studio_pilot.approval_records
                   WHERE workspace_id = %s AND thread_id = %s
                   ORDER BY review_version DESC""",
                (actor.workspace_id, thread_id),
            ).fetchall()
            selected = next((record for record in records
                             if fingerprint(record["certificate"]) == record["digest"]), None)
            if selected is None:
                return empty_trace(thread_id)
            certificate = selected["certificate"]
            audit_events = self._approval_audit_events(
                conn, actor.workspace_id, thread_id, certificate.get("approvedAt"))
            currently_valid = self._currently_valid(conn, actor, thread, room)
            return build_approval_trace(
                thread, room, certificate, selected["digest"], selected["review_version"],
                audit_events, currently_valid=currently_valid)

    def brand_approval_records(self, actor: Actor, brand_id: str, thread_ids: list[str]) -> list[dict]:
        if not actor.workspace_id:
            return []
        unique = sorted({thread_id for thread_id in thread_ids
                         if isinstance(thread_id, str) and thread_id})
        if not unique:
            return []
        with self.connect() as conn:
            self._scope(conn, actor.id, actor.workspace_id)
            rows = conn.execute(
                """SELECT thread_id, review_version, certificate, digest
                   FROM studio_pilot.approval_records
                   WHERE workspace_id = %s AND thread_id = ANY(%s::text[])
                   ORDER BY review_version DESC""",
                (actor.workspace_id, unique),
            ).fetchall()
        records = []
        for row in rows:
            certificate = row["certificate"]
            if not isinstance(certificate, dict) or fingerprint(certificate) != row["digest"]:
                continue
            if certificate.get("brandId") not in (None, brand_id):
                continue
            records.append({
                "threadId": row["thread_id"], "reviewVersion": row["review_version"],
                "digest": row["digest"], "certificate": certificate,
            })
        return records

    def opportunity_approval_trace(self, actor: Actor, deal_id: str) -> dict:
        if not actor.workspace_id:
            raise HTTPException(403, "workspace_access")
        from .domain import read_view
        with self.connect() as conn:
            row = self._load(conn, actor, lock=False)
            view = read_view(actor, row["archive"] or {}) or {}
            room = next((item for item in view.get("rooms", [])
                         if any(deal["id"] == deal_id for deal in item.get("opportunities", []))), None)
            if room is None:
                raise HTTPException(404, "opportunity_access")
            deal = next(item for item in room["opportunities"] if item["id"] == deal_id)
            simulations = [record for record in room.get("followups", [])
                           if record.get("dealId") == deal_id and record.get("simulation") is True
                           and record.get("result") == "sent" and record.get("approvalDigest")]
            digests = list(dict.fromkeys(record["approvalDigest"] for record in simulations))
            traces = []
            for digest in digests:
                record = conn.execute(
                    """SELECT thread_id, review_version, certificate, digest
                       FROM studio_pilot.approval_records
                       WHERE workspace_id = %s AND digest = %s""",
                    (actor.workspace_id, digest),
                ).fetchone()
                if record is None or fingerprint(record["certificate"]) != record["digest"]:
                    continue
                thread = next((item for item in room.get("threads", [])
                               if item.get("id") == record["thread_id"]), None)
                if thread is None:
                    continue
                certificate = record["certificate"]
                audit_events = self._approval_audit_events(
                    conn, actor.workspace_id, thread["id"], certificate.get("approvedAt"))
                traces.append(build_approval_trace(
                    thread, room, certificate, record["digest"], record["review_version"],
                    audit_events,
                    currently_valid=self._currently_valid(conn, actor, thread, room)))
            return {
                "dealId": deal_id, "dealName": deal.get("name"),
                "brandId": room["brand"]["id"], "associationOnly": True,
                "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
                "traces": traces,
            }
