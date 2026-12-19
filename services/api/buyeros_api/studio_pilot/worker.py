"""Local document-extraction queue worker with durable leases and bounded retries."""
from __future__ import annotations

import argparse
import os
import signal
import threading
import time
from datetime import datetime, timezone

from psycopg.types.json import Jsonb

from .documents import DocumentError, extract_file
from .mail import (
    MailConfig,
    MailService,
    deliver_pending,
    notification_mail_block_reason,
    notification_mail_row,
    quiet_now,
)
from .operations import scheduled_retention
from .store import Actor, Store

MAX_ATTEMPTS = 3
LEASE_SECONDS = 60


def _claim(store: Store) -> dict | None:
    with store.connect() as conn:
        while True:
            row = conn.execute(
                """SELECT id::text, workspace_id::text, actor_id::text, kind, brand_id,
                          source_name, payload, target_id, attempts, status
                   FROM studio_pilot.document_jobs
                   WHERE status = 'queued'
                      OR (status = 'running'
                          AND (lease_until IS NULL OR lease_until <= clock_timestamp()))
                   ORDER BY created_at, id
                   FOR UPDATE SKIP LOCKED LIMIT 1"""
            ).fetchone()
            if row is None:
                return None
            if row["status"] == "running" and int(row["attempts"] or 1) >= MAX_ATTEMPTS:
                conn.execute(
                    """UPDATE studio_pilot.document_jobs
                       SET status = 'failed', attempts = LEAST(attempts, %s),
                           error = 'worker_failed', dead_lettered_at = clock_timestamp(),
                           lease_id = NULL, lease_until = NULL,
                           updated_at = clock_timestamp()
                       WHERE id = %s""",
                    (MAX_ATTEMPTS, row["id"]),
                )
                continue
            recovered = row["status"] == "running"
            claimed = conn.execute(
                """UPDATE studio_pilot.document_jobs
                   SET status = 'running',
                       attempts = CASE WHEN %s THEN attempts + 1 ELSE attempts END,
                       lease_id = gen_random_uuid(),
                       lease_until = clock_timestamp() + (%s * interval '1 second'),
                       updated_at = clock_timestamp()
                   WHERE id = %s
                   RETURNING status, attempts, lease_id::text AS lease_id, lease_until""",
                (recovered, LEASE_SECONDS, row["id"]),
            ).fetchone()
            result = dict(row)
            result.update(claimed)
            return result


def _replace_target(conn, job: dict) -> dict:
    if not job.get("target_id"):
        raise DocumentError("document_access")
    if job.get("workspace_id"):
        row = conn.execute(
            "SELECT archive FROM studio_pilot.workspaces WHERE id = %s",
            (job["workspace_id"],),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT archive FROM studio_pilot.actors WHERE id = %s",
            (job["actor_id"],),
        ).fetchone()
    archive = row["archive"] if row else None
    for room in (archive or {}).get("rooms", []):
        if (room.get("brand") or {}).get("id") != job.get("brand_id"):
            continue
        for document in room.get("documents", []):
            if document.get("id") == job["target_id"]:
                return document
    raise DocumentError("document_access")


def process_job(store: Store, job: dict, *, extractor=extract_file) -> str:
    lease_id = job.get("lease_id")
    try:
        payload = bytes(job.get("payload") or b"")
        source_name = job.get("source_name") or "document"
        if job["kind"] == "document.replace":
            with store.connect() as conn:
                current = _replace_target(conn, job)
            document = extractor(source_name, payload)
            document["id"] = current["id"]
            document["version"] = int(current.get("version", 1)) + 1
            document["role"] = current.get("role", "general")
            for field in ("owner", "reviewBy"):
                if field in current:
                    document[field] = current[field]
        else:
            document = extractor(source_name, payload)
        with store.connect() as conn:
            changed = conn.execute(
                """UPDATE studio_pilot.document_jobs
                   SET status = 'completed', result = %s, error = NULL,
                       payload = NULL, lease_id = NULL, lease_until = NULL,
                       dead_lettered_at = NULL, updated_at = clock_timestamp()
                   WHERE id = %s AND status = 'running' AND lease_id IS NOT DISTINCT FROM %s::uuid
                     AND (lease_until IS NULL OR lease_until > clock_timestamp())""",
                (Jsonb(document), job["id"], lease_id),
            ).rowcount
        return "completed" if changed else "stale"
    except DocumentError as exc:
        with store.connect() as conn:
            changed = conn.execute(
                """UPDATE studio_pilot.document_jobs
                   SET status = 'failed', error = %s, payload = NULL,
                       lease_id = NULL, lease_until = NULL,
                       updated_at = clock_timestamp()
                   WHERE id = %s AND status = 'running' AND lease_id IS NOT DISTINCT FROM %s::uuid
                     AND (lease_until IS NULL OR lease_until > clock_timestamp())""",
                (str(exc), job["id"], lease_id),
            ).rowcount
        return "failed" if changed else "stale"
    except Exception:
        current_attempts = max(1, min(int(job.get("attempts") or 1), MAX_ATTEMPTS))
        retry = current_attempts < MAX_ATTEMPTS
        with store.connect() as conn:
            changed = conn.execute(
                """UPDATE studio_pilot.document_jobs
                   SET status = %s, attempts = %s, error = %s,
                       lease_id = NULL, lease_until = NULL,
                       dead_lettered_at = CASE WHEN %s THEN NULL ELSE clock_timestamp() END,
                       updated_at = clock_timestamp()
                   WHERE id = %s AND status = 'running' AND lease_id IS NOT DISTINCT FROM %s::uuid
                     AND (lease_until IS NULL OR lease_until > clock_timestamp())""",
                ("queued" if retry else "failed",
                 current_attempts + 1 if retry else current_attempts,
                 "worker_retry" if retry else "worker_failed",
                 retry, job["id"], lease_id),
            ).rowcount
        if not changed:
            return "stale"
        return "queued" if retry else "failed"


def process_one(store: Store, *, extractor=extract_file) -> str | None:
    job = _claim(store)
    if job is None:
        return None
    return process_job(store, job, extractor=extractor)


def daily_reviews(store: Store, now: datetime) -> int:
    from .collaboration import threads_in_archive
    from .domain import read_view
    from fastapi import HTTPException

    current = now.astimezone(timezone.utc)
    if current.hour < 1:
        return 0
    with store.connect() as conn:
        rows = conn.execute(
            """SELECT m.workspace_id::text AS workspace_id, m.actor_id::text AS actor_id,
                      m.role AS workspace_role, a.name, a.role AS account_role,
                      a.policy, w.archive,
                      array_agg(c.thread_id) AS pending,
                      coalesce(p.digest_enabled, true) AS digest_enabled,
                      coalesce(p.in_app, true) AS in_app, coalesce(p.email, false) AS email,
                      (a.email_verified_at IS NOT NULL AND a.email IS NOT NULL) AS can_email
               FROM studio_pilot.workspace_members m
               JOIN studio_pilot.workspaces w ON w.id = m.workspace_id
               JOIN studio_pilot.actors a ON a.id = m.actor_id
               JOIN studio_pilot.thread_collaboration c
                 ON c.workspace_id = m.workspace_id AND c.assigned_actor_id = m.actor_id
               LEFT JOIN studio_pilot.notification_preferences p
                 ON p.workspace_id = m.workspace_id AND p.actor_id = m.actor_id
               WHERE m.active AND m.role IN ('editor','owner') AND c.review_state IN ('in_review','changes_requested')
                 AND NOT EXISTS (SELECT 1 FROM studio_pilot.notifications n
                                 WHERE n.workspace_id = m.workspace_id AND n.actor_id = m.actor_id
                                   AND n.digest_day = %s)
               GROUP BY m.workspace_id, m.actor_id, m.role, a.id, w.id, p.digest_enabled,
                        p.in_app, p.email, a.email, a.email_verified_at""", (current.date(),),
        ).fetchall()
        delivered = 0
        for row in rows:
            if not row["digest_enabled"]:
                continue
            account_role = row["account_role"]
            workspace_role = row["workspace_role"]
            role = "viewer" if account_role == "viewer" or workspace_role == "viewer" else "operator"
            actor = Actor(
                str(row["actor_id"]), row["name"], role, row["policy"],
                workspace_id=str(row["workspace_id"]), workspace_role=workspace_role,
                account_role=account_role,
            )
            try:
                visible = threads_in_archive(read_view(actor, row["archive"]))
            except HTTPException:
                continue
            if visible.keys().isdisjoint(row["pending"]):
                continue
            email_requested = bool(row["email"] and row["can_email"])
            in_app = bool(row["in_app"]) or not email_requested
            delivered += conn.execute(
                """INSERT INTO studio_pilot.notifications
                   (workspace_id, actor_id, kind, digest_day, in_app, email_requested)
                   VALUES (%s,%s,'digest',%s,%s,%s) ON CONFLICT DO NOTHING""",
                (row["workspace_id"], row["actor_id"], current.date(), in_app, email_requested),
            ).rowcount
        return delivered


def _quiet_now(timezone_name: str | None, quiet_start: int | None, quiet_end: int | None,
               now: datetime) -> bool:
    return quiet_now(timezone_name, quiet_start, quiet_end, now)


def dispatch_notification_emails(store: Store, *, service: MailService | None = None,
                                 now: datetime | None = None, transport=None) -> dict:
    """Queue email copies for opted-in members, respecting quiet hours. No draft text is included."""
    service = service or MailService(MailConfig.from_env())
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    counts = {"queued": 0, "delayed": 0}
    labels = {
        "assignment": "New review assignment", "review": "Review updated",
        "comment": "New review comment", "mention": "You were mentioned",
        "approval_revoked": "Approval revoked", "digest": "Daily review summary",
    }
    with store.connect() as conn:
        candidates = conn.execute(
            """SELECT n.id::text AS id
               FROM studio_pilot.notifications n
               WHERE n.email_requested AND n.emailed_at IS NULL
               ORDER BY coalesce(n.deferred_at, n.created_at), n.id FOR UPDATE OF n SKIP LOCKED LIMIT 50"""
        ).fetchall()
        for candidate in candidates:
            row = notification_mail_row(conn, candidate["id"])
            if row is None:
                continue
            existing = conn.execute(
                """SELECT 1 FROM studio_pilot.mail_outbox
                   WHERE notification_id = %s LIMIT 1""",
                (row["id"],),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    """UPDATE studio_pilot.notifications
                       SET emailed_at = clock_timestamp()
                       WHERE id = %s AND emailed_at IS NULL""",
                    (row["id"],),
                )
                continue
            reason = notification_mail_block_reason(conn, row, now=current)
            if reason == "quiet_hours":
                conn.execute(
                    "UPDATE studio_pilot.notifications SET deferred_at = clock_timestamp() WHERE id = %s",
                    (row["id"],),
                )
                counts["delayed"] += 1
                continue
            if reason is not None:
                conn.execute(
                    """UPDATE studio_pilot.notifications
                       SET email_requested = false
                       WHERE id = %s AND email_requested""",
                    (row["id"],),
                )
                continue
            workspace = row["workspace_name"]
            subject = (labels.get(row["kind"], "BuyerOS update") + " · " + workspace)[:300]
            link = service.review_queue_link()
            if row["kind"] == "digest":
                kind = "digest"
                body = (f"Your daily BuyerOS Studio review summary is ready for {workspace}.\n\n"
                        f"Open the BuyerOS Studio review queue: {link}\n")
            else:
                kind = "notification"
                body = (f"You have a BuyerOS Studio update in {workspace}.\n\n"
                        f"Open the BuyerOS Studio review queue: {link}\n\n"
                        "No thread content or draft text is included in this notification.\n")
            service.queue(conn, workspace_id=row["workspace_id"], actor_id=row["actor_id"], kind=kind,
                          recipient=row["email"], subject=subject, body=body,
                          notification_id=row["id"])
            conn.execute("UPDATE studio_pilot.notifications SET emailed_at = clock_timestamp() WHERE id = %s",
                         (row["id"],))
            counts["queued"] += 1
    return counts


def run_worker(store: Store, stop: threading.Event, *, interval: float = 0.2) -> None:
    next_digest = 0.0
    while not stop.is_set():
        try:
            if time.monotonic() >= next_digest:
                next_digest = time.monotonic() + 60
                with store.connect() as conn:
                    conn.execute(
                        """INSERT INTO studio_pilot.worker_heartbeat (singleton)
                           VALUES (true)
                           ON CONFLICT (singleton) DO UPDATE
                           SET last_seen = clock_timestamp()"""
                    )
                try:
                    scheduled_retention(store)
                except Exception:
                    pass
                try:
                    service = MailService(MailConfig.from_env())
                    now = datetime.now(timezone.utc)
                    daily_reviews(store, now)
                    dispatch_notification_emails(store, service=service, now=now)
                    deliver_pending(store, service=service, now=now)
                except Exception:
                    pass
            outcome = process_one(store)
        except Exception:
            outcome = None
        if outcome is None:
            stop.wait(interval)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="BuyerOS Studio extraction/review worker")
    parser.add_argument("--interval", type=float, default=30.0)
    args = parser.parse_args(argv)
    if not 0 < args.interval <= 3600:
        parser.error("--interval must be between 0 and 3600 seconds")
    dsn = os.environ.get("STUDIO_PILOT_WORKER_DSN")
    if not dsn:
        parser.error("STUDIO_PILOT_WORKER_DSN is required")
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    store = Store(dsn, role="studio_pilot_worker")
    run_worker(store, stop, interval=args.interval)


if __name__ == "__main__":
    main()
