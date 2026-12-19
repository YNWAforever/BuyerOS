"""Workspace administration for the isolated Studio service."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
import os

from fastapi import FastAPI, HTTPException, Request
from pydantic import Field
from psycopg.types.json import Jsonb

from .collaboration import thread_subject
from .domain import read_view, validate_change
from .governance import valid_approval
from .identity import require_actor
from .operations import run_retention
from .records import ROOT, require_member
from .samples import DEMO_BUYER_ID, is_sample_buyer
from .schema import Strict
from .store import Store


class Snapshot(Strict):
    workspaceId: str = Field(min_length=36, max_length=36)
    revision: int = Field(ge=0)


class Delete(Snapshot):
    confirmName: str = Field(min_length=2, max_length=80)


class Retry(Snapshot):
    jobId: str = Field(min_length=36, max_length=36)


class ImportWorkspace(Snapshot):
    snapshot: dict


_SNAPSHOT_SECRET_KEYS = {
    "password_hash", "passphrase_hash", "token_hash", "api_key", "secret",
    "session", "refresh_token", "access_token", "recovery_hash", "password",
}


def validate_workspace_snapshot(snapshot) -> dict:
    if not isinstance(snapshot, dict) or snapshot.get("format") != "studio-workspace-v1":
        raise HTTPException(422, "invalid_snapshot")
    rooms = snapshot.get("rooms")
    if not isinstance(rooms, list) or not 1 <= len(rooms) <= 40:
        raise HTTPException(422, "invalid_snapshot")
    if "playbookLibrary" in snapshot and not isinstance(snapshot["playbookLibrary"], list):
        raise HTTPException(422, "invalid_snapshot")

    def secret_path(value, path="") -> str | None:
        if isinstance(value, dict):
            for key, item in value.items():
                if not isinstance(key, str) or key.casefold() in _SNAPSHOT_SECRET_KEYS:
                    return path + "/" + str(key)
                found = secret_path(item, path + "/" + key)
                if found:
                    return found
        elif isinstance(value, list):
            for index, item in enumerate(value):
                found = secret_path(item, f"{path}/{index}")
                if found:
                    return found
        return None

    leaked = secret_path(snapshot)
    if leaked:
        raise HTTPException(422, "snapshot_contains_secrets")
    documents = threads = approved = knowledge = 0
    for room in rooms:
        if not isinstance(room, dict) or not isinstance(room.get("brand"), dict):
            raise HTTPException(422, "invalid_snapshot")
        if not all(isinstance(room.get(field, []), list) for field in ("documents", "threads", "knowledgeEntries")):
            raise HTTPException(422, "invalid_snapshot")
        if "playbookHistory" in room and not isinstance(room["playbookHistory"], list):
            raise HTTPException(422, "invalid_snapshot")
        if "cadenceEvents" in room and not isinstance(room["cadenceEvents"], list):
            raise HTTPException(422, "invalid_snapshot")
        if "reviewDecisions" in room and not isinstance(room["reviewDecisions"], list):
            raise HTTPException(422, "invalid_snapshot")
        documents += len(room.get("documents", []))
        threads += len(room.get("threads", []))
        approved += sum(1 for thread in room.get("threads", []) if isinstance(thread, dict) and thread.get("approvedDraft"))
        knowledge += sum(1 for entry in room.get("knowledgeEntries", []) if isinstance(entry, dict) and entry.get("status") == "approved")
    return {"valid": True, "format": "studio-workspace-v1", "rooms": len(rooms), "documents": documents,
            "threads": threads, "approvedDrafts": approved, "approvedKnowledge": knowledge,
            "containsSecrets": False, "writePerformed": False}


def recovery_status() -> dict:
    """Read local backup/restore evidence written by the backup script; never read secrets."""
    path = ROOT / "test-results" / "studio-pilot" / "recovery-status.json"
    data = {}
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError):
            data = {}
    def parsed(key):
        value = data.get(key)
        if not isinstance(value, str):
            return None
        try:
            moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
            return moment if moment.tzinfo else None
        except ValueError:
            return None
    now = datetime.now(timezone.utc)
    last_backup = parsed("lastBackupAt")
    last_restore = parsed("lastRestoreVerifiedAt")
    backup_hash = data.get("checksum") if isinstance(data.get("checksum"), str) else None
    restore_hash = data.get("lastRestoreSourceSha256") if isinstance(data.get("lastRestoreSourceSha256"), str) else None
    verified = bool(last_restore and backup_hash and restore_hash and backup_hash == restore_hash
                    and last_restore <= now + timedelta(minutes=5))
    overdue = not verified or last_restore < now - timedelta(days=30)
    return {
        "statusFileFound": path.is_file(),
        "lastBackupAt": last_backup.isoformat() if last_backup else None,
        "lastRestoreVerifiedAt": last_restore.isoformat() if last_restore else None,
        "encryption": data.get("encryption") if isinstance(data.get("encryption"), str) else None,
        "checksum": backup_hash,
        "verified": verified,
        "overdue": overdue,
        "backupDestinationConfigured": bool(os.environ.get("STUDIO_PILOT_BACKUP_DESTINATION", "").strip()
                                            or data.get("backupDestinationConfigured") is True),
    }


@contextmanager
def owner_session(store, request, snapshot=None):
    actor = require_actor(request, store)
    require_member(actor)
    if not actor.workspace_id or actor.workspace_role != "owner" or actor.role != "operator":
        raise HTTPException(403, "workspace_access")
    with store.connect() as conn:
        row = store._load(conn, actor, lock=True)
        if row["workspace_role"] != "owner" or row["role"] != "operator" or row["policy"] != actor.policy:
            raise HTTPException(403, "workspace_access")
        if snapshot and (snapshot.workspaceId != actor.workspace_id or snapshot.revision != row["revision"]):
            raise HTTPException(409, "conflict")
        yield conn, actor, row


def workspace_export(conn, actor, row):
    archive = read_view(actor, row["archive"]) or {}
    approvals = conn.execute(
        """SELECT * FROM studio_pilot.thread_collaboration
           WHERE workspace_id = %s AND review_state = 'approved' AND approved_kind = 'draft'""",
        (actor.workspace_id,),
    ).fetchall()
    approved = {item["thread_id"]: item for item in approvals}
    rooms = []
    for room in archive.get("rooms", []):
        sample_ids = {DEMO_BUYER_ID} | {
            buyer["id"] for buyer in room.get("manual", [])
            if isinstance(buyer, dict) and is_sample_buyer(buyer)
        }
        deals = [
            deal for deal in room.get("opportunities", [])
            if deal.get("buyerId") not in sample_ids
        ]
        deal_ids = {deal["id"] for deal in deals}
        threads = []
        for thread in room["threads"]:
            if (thread.get("activeId") in sample_ids
                    or (thread.get("working") or {}).get("buyerId") in sample_ids):
                continue
            item = {field: thread[field] for field in ("id", "title", "stage", "sourceIds") if field in thread}
            subject = thread_subject(thread, room, actor)
            if subject["copyable"] and valid_approval(
                    conn, actor.workspace_id, approved.get(thread["id"]), subject, thread, room):
                item["approvedDraft"] = {key: thread["working"][key] for key in ("id", "version", "subject", "body")}
            threads.append(item)
        room_export = {
            "brand": room["brand"], "documents": room.get("documents", []), "threads": threads,
            "knowledgeEntries": room.get("knowledgeEntries", []),
            "buyers": [buyer for buyer in room["manual"] if not is_sample_buyer(buyer)],
            "followups": [
                record for record in room.get("followups", [])
                if record.get("dealId") in deal_ids
            ],
            "opportunities": [{**deal, "events": [
                event for event in deal["events"]
                if event["kind"] != "draft" and not (event["kind"] == "undo" and any(
                    original["kind"] == "draft" and original["id"] == event["target"] for original in deal["events"]))
            ]} for deal in deals],
        }
        if room.get("playbookHistory"):
            room_export["playbookHistory"] = room["playbookHistory"]
        if room.get("cadenceEvents"):
            room_export["cadenceEvents"] = [
                event for event in room["cadenceEvents"]
                if event.get("dealId") in deal_ids
            ]
        if room.get("reviewDecisions"):
            room_export["reviewDecisions"] = room["reviewDecisions"]
        rooms.append(room_export)
    exported = {"format": "studio-workspace-v1", "workspaceId": actor.workspace_id, "name": row["workspace_name"],
                "revision": row["revision"], "rooms": rooms}
    if archive.get("playbookLibrary"):
        exported["playbookLibrary"] = archive["playbookLibrary"]
    return exported


def install_administration(app: FastAPI, store: Store, *, mail_config=None):
    @app.get("/api/pilot/admin")
    def status(request: Request):
        with owner_session(store, request) as (conn, actor, row):
            stats = conn.execute(
                """SELECT count(*) FILTER (WHERE status = 'queued') AS queued,
                          count(*) FILTER (WHERE status = 'running') AS running,
                          count(*) FILTER (WHERE dead_lettered_at IS NOT NULL) AS dead_letters,
                          count(*) FILTER (WHERE status = 'queued'
                                              AND created_at < clock_timestamp() - interval '10 minutes') AS delayed_queued,
                          count(*) FILTER (WHERE status = 'running' AND lease_until IS NOT NULL
                                              AND lease_until < clock_timestamp()) AS expired_running,
                          (SELECT count(*) FROM studio_pilot.workspace_members
                           WHERE workspace_id = %s AND active) AS seats,
                          (SELECT count(*) FROM studio_pilot.thread_collaboration
                            WHERE workspace_id = %s AND review_state IN ('in_review','changes_requested')
                              AND updated_at < clock_timestamp() - interval '2 days') AS stalled_reviews
                   FROM studio_pilot.document_jobs WHERE workspace_id = %s""",
                (actor.workspace_id, actor.workspace_id, actor.workspace_id),
            ).fetchone()
            heartbeat = conn.execute(
                """SELECT last_seen > clock_timestamp() - interval '150 seconds' AS healthy,
                          last_seen, last_retention_at, last_retention
                   FROM studio_pilot.worker_heartbeat WHERE singleton"""
            ).fetchone()
            healthy = bool(heartbeat and heartbeat["healthy"])
            alerts = []
            if not healthy:
                alerts.append({"key": "worker_unhealthy", "severity": "critical", "count": 1})
            if stats["dead_letters"]:
                alerts.append({"key": "failed_jobs", "severity": "warning", "count": stats["dead_letters"]})
            overdue = stats["delayed_queued"] + stats["expired_running"]
            if overdue:
                alerts.append({"key": "stalled_jobs", "severity": "warning", "count": overdue})
            if stats["stalled_reviews"]:
                alerts.append({"key": "stalled_reviews", "severity": "info", "count": stats["stalled_reviews"]})
            recovery = recovery_status()
            return {
                "workspaceId": actor.workspace_id, "revision": row["revision"], "plan": row["plan"],
                "seats": stats["seats"], "seatLimit": row["seat_limit"],
                "documents": sum(len(room.get("documents", [])) for room in (row["archive"] or {}).get("rooms", [])),
                "documentLimit": row["document_limit"], "queueLimit": row["queue_limit"],
                "retentionDays": row["retention_days"], "monthlyAiBudgetUsd": int(row["monthly_ai_budget_usd"]),
                "paidFallback": False, "queued": stats["queued"], "running": stats["running"],
                "deadLetters": stats["dead_letters"], "workerHealthy": healthy,
                "alerts": alerts,
                "lastMaintenanceAt": (heartbeat["last_retention_at"].isoformat()
                                      if heartbeat and heartbeat["last_retention_at"] else None),
                "retentionCounts": heartbeat["last_retention"] if heartbeat else None,
                "mailMode": mail_config.mode if mail_config else "capture",
                "mailSender": mail_config.sender if mail_config and mail_config.mode == "resend" else None,
                "readiness": {
                    "database": True, "workerHealthy": healthy,
                    "workerLastSeenAt": heartbeat["last_seen"].isoformat() if heartbeat and heartbeat["last_seen"] else None,
                    "queued": stats["queued"], "running": stats["running"],
                    "delayedQueued": stats["delayed_queued"], "expiredRunning": stats["expired_running"],
                    "deadLetters": stats["dead_letters"],
                },
                "recovery": recovery,
            }

    @app.post("/api/pilot/admin/export")
    def export(request: Request, body: Snapshot):
        with owner_session(store, request, body) as (conn, actor, row):
            result = workspace_export(conn, actor, row)
            store._audit(conn, actor.workspace_id, actor.id, "workspace.exported", metadata={"revision": row["revision"]})
            return result

    @app.post("/api/pilot/admin/import")
    def import_snapshot(request: Request, body: ImportWorkspace):
        with owner_session(store, request, body) as (conn, actor, row):
            if row["archive"] is not None:
                raise HTTPException(409, "workspace_not_empty")
            summary = validate_workspace_snapshot(body.snapshot)
            rooms = []
            for source in body.snapshot["rooms"]:
                brand = source["brand"]
                rooms.append({
                    "brand": brand, "documents": source.get("documents", []),
                    "knowledgeEntries": [
                        {field: value for field, value in entry.items() if field != "suggestedFrom"}
                        if isinstance(entry, dict) else entry for entry in source.get("knowledgeEntries", [])
                    ],
                    "opportunities": source.get("opportunities", []), "followups": source.get("followups", []),
                    "cadenceEvents": source.get("cadenceEvents", []),
                    "reviewDecisions": source.get("reviewDecisions", []),
                    "playbookHistory": source.get("playbookHistory", []),
                    "enabled": True, "memories": [], "threads": [], "manual": source.get("buyers", []),
                    "drafts": [], "saved": [],
                })
            archive = {"version": 1, "current": rooms[0]["brand"]["id"], "rooms": rooms, "lang": "en",
                       "personal": [], "onboarding": {"mode": "clean", "profileConfirmed": True},
                       "playbookLibrary": body.snapshot.get("playbookLibrary", [])}
            checked = validate_change(actor, None, archive, importing=True)
            conn.execute("UPDATE studio_pilot.workspaces SET archive = %s, revision = 1 WHERE id = %s",
                         (Jsonb(checked), actor.workspace_id))
            store._audit(conn, actor.workspace_id, actor.id, "workspace.imported", actor.workspace_id,
                         {"rooms": summary["rooms"], "documents": summary["documents"],
                          "knowledgeEntries": summary["approvedKnowledge"], "threadsSkipped": summary["threads"]})
            return {"imported": True, "revision": 1, **summary, "threadsSkipped": summary["threads"]}

    @app.post("/api/pilot/admin/delete")
    def delete(request: Request, body: Delete):
        with owner_session(store, request, body) as (conn, actor, row):
            if body.confirmName != row["workspace_name"]:
                raise HTTPException(409, "confirmation_failed")
            conn.execute("DELETE FROM studio_pilot.workspaces WHERE id = %s", (actor.workspace_id,))
        return {"deleted": True}

    @app.post("/api/pilot/admin/retention")
    def retention(request: Request, body: Snapshot):
        with owner_session(store, request, body) as (conn, actor, row):
            result = run_retention(conn, actor.workspace_id, row["retention_days"])
            store._audit(conn, actor.workspace_id, actor.id, "workspace.retention", metadata=result)
            return result

    @app.post("/api/pilot/admin/retry")
    def retry(request: Request, body: Retry):
        with owner_session(store, request, body) as (conn, actor, row):
            total = conn.execute(
                """SELECT count(*) AS total FROM studio_pilot.document_jobs
                   WHERE workspace_id = %s AND status IN ('queued','running')""", (actor.workspace_id,),
            ).fetchone()["total"]
            if total >= row["queue_limit"]:
                raise HTTPException(429, "queue_limit")
            result = conn.execute(
                """UPDATE studio_pilot.document_jobs SET status = 'queued', attempts = 1, error = NULL,
                          lease_id = NULL, lease_until = NULL, dead_lettered_at = NULL, updated_at = clock_timestamp()
                   WHERE id::text = %s AND workspace_id = %s AND status = 'failed'
                     AND dead_lettered_at IS NOT NULL AND payload IS NOT NULL""",
                (body.jobId, actor.workspace_id),
            )
            if result.rowcount != 1:
                raise HTTPException(409, "job_unavailable")
            store._audit(conn, actor.workspace_id, actor.id, "job.retried", body.jobId)
        return {"queued": True}
