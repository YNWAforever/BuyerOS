"""Transactional Studio mail: encrypted outbox, offline capture and optional Resend delivery."""
from __future__ import annotations

import hashlib
import os
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from .go_setup import _transform


NOTIFICATION_FLAGS = {
    "assignment": "assignment_enabled",
    "review": "review_enabled",
    "comment": "comment_enabled",
    "mention": "mention_enabled",
    "approval_revoked": "approval_revoked_enabled",
    "digest": "digest_enabled",
}


def _address(value: str) -> str:
    clean = (value or "").strip()
    if not 3 <= len(clean) <= 320 or any(ord(char) < 32 or ord(char) == 127 for char in clean):
        raise ValueError("Invalid mail recipient")
    match = re.fullmatch(r".*<([^@\s<>]+@[^@\s<>]+)>", clean)
    address = match.group(1) if match else clean
    if not re.fullmatch(r"[^@\s]{1,128}@[^@\s]{1,190}", address):
        raise ValueError("Invalid mail recipient")
    return clean


def _mailbox(value: str) -> str:
    clean = _address(value)
    match = re.fullmatch(r".*<([^@\s<>]+@[^@\s<>]+)>", clean)
    return (match.group(1) if match else clean).strip().lower()


@dataclass(frozen=True)
class MailConfig:
    mode: Literal["capture", "resend"] = "capture"
    sender: str = "BuyerOS Studio <no-reply@localhost>"
    api_key: str = ""
    public_url: str = "http://127.0.0.1:55222"

    @classmethod
    def from_env(cls) -> "MailConfig":
        raw_mode = os.environ.get("STUDIO_PILOT_MAIL_MODE", "capture").strip().lower()
        if raw_mode not in {"capture", "resend"}:
            raise ValueError("Unsupported mail mode")
        mode: Literal["capture", "resend"] = "capture" if raw_mode == "capture" else "resend"
        sender = os.environ.get("STUDIO_PILOT_MAIL_FROM", "BuyerOS Studio <no-reply@localhost>")
        public_url = os.environ.get("STUDIO_PILOT_PUBLIC_URL", "http://127.0.0.1:55222").strip().rstrip("/")
        if not (public_url.startswith("https://") or public_url.startswith("http://127.0.0.1:") or public_url.startswith("http://localhost:")):
            raise ValueError("Public mail URL must use HTTPS or loopback HTTP")
        key = os.environ.get("STUDIO_PILOT_MAIL_KEY", "").strip()
        if mode == "resend":
            _address(sender)
            if not key:
                raise ValueError("Resend mail key is required")
        return cls(mode=mode, sender=sender, api_key=key, public_url=public_url)

    def describe(self) -> dict:
        return {"mode": self.mode, "sender": self.sender if self.mode == "resend" else None,
                "externalDelivery": self.mode == "resend"}


def quiet_now(timezone_name: str | None, quiet_start: int | None, quiet_end: int | None,
              now: datetime) -> bool:
    if quiet_start is None or quiet_end is None or quiet_start == quiet_end:
        return False
    try:
        current = now if now.tzinfo is not None else now.replace(tzinfo=timezone.utc)
        hour = current.astimezone(ZoneInfo(timezone_name or "Asia/Singapore")).hour
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        return False
    if quiet_start < quiet_end:
        return quiet_start <= hour < quiet_end
    return hour >= quiet_start or hour < quiet_end


def notification_mail_row(conn, notification_id: str):
    return conn.execute(
        """SELECT n.id::text AS id, n.workspace_id::text AS workspace_id,
                  n.actor_id::text AS actor_id, n.kind, n.thread_id,
                  n.email_requested, n.emailed_at,
                  a.name AS actor_name, a.role AS account_role, a.policy,
                  a.email, a.email_verified_at,
                  w.name AS workspace_name, w.archive,
                  m.active AS member_active, m.role AS workspace_role,
                  p.email AS email_opt_in,
                  p.assignment_enabled, p.review_enabled, p.comment_enabled,
                  p.mention_enabled, p.approval_revoked_enabled, p.digest_enabled,
                  p.quiet_start, p.quiet_end, p.timezone
           FROM studio_pilot.notifications n
           JOIN studio_pilot.actors a ON a.id = n.actor_id
           JOIN studio_pilot.workspaces w ON w.id = n.workspace_id
           LEFT JOIN studio_pilot.workspace_members m
             ON m.workspace_id = n.workspace_id AND m.actor_id = n.actor_id
           LEFT JOIN studio_pilot.notification_preferences p
             ON p.workspace_id = n.workspace_id AND p.actor_id = n.actor_id
           WHERE n.id = %s""",
        (notification_id,),
    ).fetchone()


def _notification_actor(row: dict):
    from .store import Actor

    account_role = row["account_role"] or "operator"
    workspace_role = row["workspace_role"]
    role = "viewer" if account_role == "viewer" or workspace_role == "viewer" else "operator"
    return Actor(
        str(row["actor_id"]), row["actor_name"], role, row["policy"] or {},
        workspace_id=str(row["workspace_id"]), workspace_role=workspace_role,
        account_role=account_role,
    )


def _visible_threads(row: dict) -> dict | None:
    from fastapi import HTTPException

    from .collaboration import threads_in_archive
    from .domain import read_view

    try:
        view = read_view(_notification_actor(row), row["archive"])
    except HTTPException:
        return None
    return threads_in_archive(view) if view else {}


def _pending_review_threads(conn, workspace_id: str, actor_id: str) -> set[str]:
    rows = conn.execute(
        """SELECT thread_id FROM studio_pilot.thread_collaboration
           WHERE workspace_id = %s AND assigned_actor_id = %s
             AND review_state IN ('in_review','changes_requested')""",
        (workspace_id, actor_id),
    ).fetchall()
    return {row["thread_id"] for row in rows}


def notification_mail_block_reason(
    conn,
    row: dict | None,
    *,
    now: datetime,
    expected_workspace_id: str | None = None,
    expected_actor_id: str | None = None,
    expected_kind: str | None = None,
    recipient: str | None = None,
) -> str | None:
    if row is None:
        return "notification_unavailable"
    if expected_workspace_id is not None and row["workspace_id"] != str(expected_workspace_id):
        return "notification_unavailable"
    if expected_actor_id is not None and row["actor_id"] != str(expected_actor_id):
        return "notification_unavailable"
    actual_kind = "digest" if row["kind"] == "digest" else "notification"
    if expected_kind is not None and actual_kind != expected_kind:
        return "notification_unavailable"
    if not row["email_requested"] or not row["email_opt_in"]:
        return "preference_disabled"
    flag = NOTIFICATION_FLAGS.get(row["kind"])
    if flag is None or not row[flag]:
        return "preference_disabled"
    if not row["member_active"] or row["workspace_role"] not in {"owner", "editor"}:
        return "membership_inactive"
    if not row["email"] or row["email_verified_at"] is None:
        return "recipient_unavailable"
    try:
        current = _mailbox(row["email"])
    except ValueError:
        return "recipient_unavailable"
    if recipient is not None:
        try:
            queued = _mailbox(recipient)
        except ValueError:
            return "recipient_changed"
        if queued != current:
            return "recipient_changed"
    visible = _visible_threads(row)
    if visible is None:
        return "thread_unavailable"
    if row["kind"] == "digest":
        pending = _pending_review_threads(conn, row["workspace_id"], row["actor_id"])
        if pending.isdisjoint(visible):
            return "thread_unavailable"
    elif not row["thread_id"] or row["thread_id"] not in visible:
        return "thread_unavailable"
    if quiet_now(row["timezone"], row["quiet_start"], row["quiet_end"], now):
        return "quiet_hours"
    return None


class MailService:
    """Queues transactional messages. Capture mode never contacts a provider."""

    def __init__(self, config: MailConfig):
        self.config = config

    @staticmethod
    def _record(row: dict | None) -> dict | None:
        if row is None:
            return None
        return {
            "id": str(row["id"]), "status": row["status"], "provider": row["provider"],
            "recipient": row["recipient"], "attempts": row["attempts"],
            "lastError": row["last_error"], "createdAt": row["created_at"].isoformat(),
            "updatedAt": row["updated_at"].isoformat(),
        }

    def queue(self, conn, *, workspace_id, actor_id, kind: str, recipient: str, subject: str,
              body: str, invitation_id=None, notification_id=None) -> dict:
        target = _address(recipient)
        if kind not in {"invite", "recovery", "notification", "digest"} or len(subject) > 300 or len(body) > 8000:
            raise ValueError("Invalid transaction mail")
        if notification_id is not None:
            conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s)::bigint)",
                         (f"studio-mail-notification:{notification_id}",))
            existing = conn.execute(
                """SELECT * FROM studio_pilot.mail_outbox
                   WHERE notification_id = %s ORDER BY created_at, id LIMIT 1""",
                (notification_id,),
            ).fetchone()
            if existing is not None:
                return self._record(existing)
        if self.config.mode == "capture":
            row = conn.execute(
                """INSERT INTO studio_pilot.mail_outbox
                   (workspace_id, actor_id, invitation_id, notification_id, kind, recipient,
                    subject, status, provider, provider_ref, updated_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, 'captured', 'capture', 'capture',
                           clock_timestamp())
                   RETURNING *""",
                (workspace_id, actor_id, invitation_id, notification_id, kind, target, subject),
            ).fetchone()
        else:
            encrypted = _transform(body.encode("utf-8"), protect=True)
            row = conn.execute(
                """INSERT INTO studio_pilot.mail_outbox
                   (workspace_id, actor_id, invitation_id, notification_id, kind, recipient,
                    subject, body_ciphertext, provider)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'resend') RETURNING *""",
                (workspace_id, actor_id, invitation_id, notification_id, kind, target,
                 subject, encrypted),
            ).fetchone()
        return self._record(row)

    def invitation_link(self, token: str) -> str:
        return f"{self.config.public_url}/?invite={token}"

    def review_queue_link(self) -> str:
        return f"{self.config.public_url}/#reviews"

    def queue_invitation(self, conn, *, workspace_id: str, actor_id: str, workspace_name: str,
                         invitation_id: str, recipient: str, token: str, role: str) -> dict:
        subject = f"Invitation to join {workspace_name} on BuyerOS"
        body = (
            f"You have been invited to join {workspace_name} on BuyerOS as {role}.\n\n"
            f"Open the invitation link, sign in with the invited account and accept the workspace invitation:\n"
            f"{self.invitation_link(token)}\n\n"
            f"If the link does not open automatically, use this one-time invite code in Team & workspace:\n{token}\n\n"
            "The invitation expires in 7 days and can only be used once.\n"
        )
        return self.queue(conn, workspace_id=workspace_id, actor_id=actor_id, kind="invite",
                          recipient=recipient, subject=subject, body=body, invitation_id=invitation_id)

    def queue_recovery(self, conn, *, workspace_id, actor_id: str, recipient: str, code: str) -> dict:
        subject = "Your BuyerOS Studio recovery code"
        body = (
            "A new one-time recovery code was requested for your BuyerOS Studio account.\n\n"
            f"Recovery code: {code}\n\n"
            "Use it on the sign-in screen, choose a new passphrase and sign in again. "
            "All other sessions will end. A newer code replaces this one. If you did not request this, "
            "sign in and replace the code.\n"
        )
        return self.queue(conn, workspace_id=workspace_id, actor_id=actor_id, kind="recovery",
                          recipient=recipient, subject=subject, body=body)


def send_resend(config: MailConfig, *, recipient: str, subject: str, body: str, message_id: str,
                transport=None) -> str:
    if config.mode != "resend" or not config.api_key:
        raise RuntimeError("External mail delivery is disabled")
    _address(config.sender)
    _address(recipient)
    with httpx.Client(timeout=10.0, transport=transport) as client:
        response = client.post(
            "https://api.resend.com/emails",
            headers={
                "Authorization": f"Bearer {config.api_key}",
                "Content-Type": "application/json",
                "Idempotency-Key": f"studio-mail-{message_id}",
            },
            json={"from": config.sender, "to": [recipient], "subject": subject, "text": body},
        )
        response.raise_for_status()
        data = response.json()
        reference = data.get("id") if isinstance(data, dict) else None
        if not isinstance(reference, str) or not 1 <= len(reference) <= 200:
            raise ValueError("Mail provider did not return an id")
        return reference


def _cancel_mail(conn, mail_id, reason: str) -> None:
    conn.execute(
        """UPDATE studio_pilot.mail_outbox
           SET status = 'failed', last_error = %s, body_ciphertext = NULL,
               updated_at = clock_timestamp()
           WHERE id = %s""",
        (reason, mail_id),
    )


def _invitation_mail_block_reason(conn, mail: dict, now: datetime) -> str | None:
    invitation = conn.execute(
        """SELECT i.workspace_id::text AS workspace_id, i.email, i.expires_at,
                  i.accepted_at, i.revoked_at, i.recipient_id::text AS recipient_id,
                  a.email AS recipient_email,
                  a.email_verified_at AS recipient_verified_at,
                  m.active AS inviter_active, m.role AS inviter_role
           FROM studio_pilot.workspace_invitations i
           LEFT JOIN studio_pilot.actors a ON a.id = i.recipient_id
           LEFT JOIN studio_pilot.workspace_members m
             ON m.workspace_id = i.workspace_id AND m.actor_id = i.invited_by
           WHERE i.id = %s""",
        (mail["invitation_id"],),
    ).fetchone()
    if invitation is None:
        return "invitation_unavailable"
    if mail["workspace_id"] is None or str(mail["workspace_id"]) != invitation["workspace_id"]:
        return "invitation_unavailable"
    if invitation["revoked_at"] is not None:
        return "invitation_revoked"
    if invitation["accepted_at"] is not None:
        return "invitation_accepted"
    if invitation["expires_at"] <= now:
        return "invitation_expired"
    if not invitation["inviter_active"] or invitation["inviter_role"] != "owner":
        return "invitation_unavailable"
    if invitation["recipient_id"] is not None:
        if not invitation["recipient_email"] or invitation["recipient_verified_at"] is None:
            return "recipient_unavailable"
        expected = invitation["recipient_email"]
    else:
        if not invitation["email"]:
            return "invitation_unavailable"
        expected = invitation["email"]
    try:
        if _mailbox(expected) != _mailbox(mail["recipient"]):
            return "recipient_changed"
    except ValueError:
        return "recipient_unavailable"
    return None


def _recovery_mail_address(conn, mail: dict) -> str | None:
    if mail["actor_id"] is None:
        return "recipient_unavailable"
    actor = conn.execute(
        """SELECT email, email_verified_at IS NOT NULL AS verified
           FROM studio_pilot.actors WHERE id = %s""",
        (mail["actor_id"],),
    ).fetchone()
    if actor is None or not actor["email"] or not actor["verified"]:
        return "recipient_unavailable"
    try:
        if _mailbox(actor["email"]) != _mailbox(mail["recipient"]):
            return "recipient_changed"
    except ValueError:
        return "recipient_unavailable"
    return None


def _recovery_body_block_reason(conn, actor_id: str, body: str) -> str | None:
    match = re.search(r"Recovery code:\s*([^\s]+)", body)
    if match is None:
        return "recovery_stale"
    code_hash = hashlib.sha256(match.group(1).encode("utf-8")).hexdigest()
    active = conn.execute(
        "SELECT studio_pilot.recovery_code_active(%s, %s) AS active",
        (actor_id, code_hash),
    ).fetchone()
    if not active or not active["active"]:
        return "recovery_inactive"
    return None


def deliver_pending(store, *, service: MailService | None = None, transport=None, limit: int = 20,
                    now: datetime | None = None) -> dict:
    """Send queued mail only in resend mode, with at most three attempts."""
    service = service or MailService(MailConfig.from_env())
    counts = {"sent": 0, "retry": 0, "failed": 0}
    if service.config.mode != "resend":
        return counts
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    with store.connect() as conn:
        rows = conn.execute(
            """SELECT * FROM studio_pilot.mail_outbox
               WHERE status = 'queued' ORDER BY updated_at, id
               FOR UPDATE SKIP LOCKED LIMIT %s""", (max(1, min(int(limit), 100)),),
        ).fetchall()
        for row in rows:
            kind = row["kind"]
            if kind in {"notification", "digest"}:
                if not row["notification_id"] or not row["workspace_id"] or not row["actor_id"]:
                    _cancel_mail(conn, row["id"], "notification_unavailable")
                    counts["failed"] += 1
                    continue
                notification = notification_mail_row(conn, row["notification_id"])
                reason = notification_mail_block_reason(
                    conn, notification, now=current,
                    expected_workspace_id=str(row["workspace_id"]),
                    expected_actor_id=str(row["actor_id"]),
                    expected_kind=kind, recipient=row["recipient"],
                )
                if reason == "quiet_hours":
                    conn.execute("UPDATE studio_pilot.mail_outbox SET updated_at = clock_timestamp() WHERE id = %s",
                                 (row["id"],))
                    continue
                if reason is not None:
                    _cancel_mail(conn, row["id"], reason)
                    conn.execute(
                        """UPDATE studio_pilot.notifications
                           SET email_requested = false
                           WHERE id = %s AND email_requested""",
                        (row["notification_id"],),
                    )
                    counts["failed"] += 1
                    continue
            elif kind == "invite":
                reason = _invitation_mail_block_reason(conn, row, current)
                if reason is not None:
                    _cancel_mail(conn, row["id"], reason)
                    counts["failed"] += 1
                    continue
            elif kind == "recovery":
                reason = _recovery_mail_address(conn, row)
                if reason is not None:
                    _cancel_mail(conn, row["id"], reason)
                    counts["failed"] += 1
                    continue
            attempts = int(row["attempts"] or 0) + 1
            try:
                if not row["body_ciphertext"]:
                    raise ValueError("Missing transaction body")
                body = _transform(row["body_ciphertext"], protect=False).decode("utf-8")
                if kind == "recovery":
                    reason = _recovery_body_block_reason(conn, row["actor_id"], body)
                    if reason is not None:
                        _cancel_mail(conn, row["id"], reason)
                        counts["failed"] += 1
                        continue
                reference = send_resend(service.config, recipient=row["recipient"], subject=row["subject"],
                                        body=body, message_id=row["id"], transport=transport)
            except Exception:
                terminal = attempts >= 3
                conn.execute(
                    """UPDATE studio_pilot.mail_outbox
                       SET attempts = %s, status = %s, last_error = %s,
                           body_ciphertext = CASE WHEN %s THEN NULL ELSE body_ciphertext END,
                           updated_at = clock_timestamp()
                       WHERE id = %s""",
                    (attempts, "failed" if terminal else "queued",
                     "delivery_failed", terminal, row["id"]),
                )
                counts["failed" if terminal else "retry"] += 1
            else:
                conn.execute(
                    """UPDATE studio_pilot.mail_outbox
                       SET attempts = %s, status = 'sent', provider_ref = %s, last_error = NULL,
                           body_ciphertext = NULL, updated_at = clock_timestamp()
                       WHERE id = %s""",
                    (attempts, reference[:200], row["id"]),
                )
                counts["sent"] += 1
    return counts
