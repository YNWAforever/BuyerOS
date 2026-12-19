"""Phase 9C/10B notification mail boundaries at queue and delivery."""
import hashlib
import json
import os
import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi.testclient import TestClient
import httpx
import pytest

from buyeros_api.studio_pilot import worker
from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.mail import MailConfig, MailService, deliver_pending
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_review_approval import HEADERS, ORIGIN, draft_archive, register, save


PUBLIC_URL = "https://studio.example.test"
NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)


class CaptureMail:
    def __init__(self):
        self.calls = []

    def __call__(self, request):
        self.calls.append(json.loads(request.content))
        return httpx.Response(200, json={"id": f"mock-mail-{len(self.calls)}"})


@pytest.fixture
def notification_api(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.setenv("STUDIO_PILOT_MAIL_MODE", "capture")
    monkeypatch.delenv("STUDIO_PILOT_MAIL_KEY", raising=False)
    monkeypatch.delenv("STUDIO_PILOT_WORKER", raising=False)
    with TestClient(create_app(), base_url=ORIGIN, headers=HEADERS) as client:
        yield client, Store(dsn)


def mail_service():
    return MailService(MailConfig(
        mode="resend", sender="BuyerOS QA <no-reply@example.test>",
        api_key="mock-only", public_url=PUBLIC_URL,
    ))


def setup_team(client, store):
    owner = register(client)
    response = client.post("/api/pilot/workspaces", headers=HEADERS, json={"name": "Mail Boundary Team"})
    assert response.is_success, response.text
    workspace_id = response.json()["id"]
    archive, _ = draft_archive()
    save(client, owner, 0, archive)

    editor_client = TestClient(client.app, base_url=ORIGIN)
    editor = register(editor_client)
    invite = client.post("/api/pilot/workspaces/invitations", headers=HEADERS, json={
        "alias": editor["actor"]["name"], "role": "editor",
    })
    assert invite.is_success, invite.text
    accepted = editor_client.post("/api/pilot/workspaces/invitations/accept", headers=HEADERS, json={
        "token": invite.json()["token"],
    })
    assert accepted.is_success, accepted.text
    editor_email = f"qa-mail-{uuid.uuid4().hex[:12]}@example.test"
    editor_id = editor["actor"]["id"]
    with store.connect() as conn:
        conn.execute(
            "UPDATE studio_pilot.actors SET email=%s, email_verified_at=clock_timestamp() WHERE id=%s",
            (editor_email, editor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.notification_preferences
               (workspace_id, actor_id, email, in_app)
               VALUES (%s, %s, true, true)
               ON CONFLICT (workspace_id, actor_id) DO UPDATE
               SET email = true, in_app = true, updated_at = clock_timestamp()""",
            (workspace_id, editor_id),
        )
    return {
        "workspace_id": workspace_id, "owner_id": owner["actor"]["id"],
        "editor_id": editor_id, "editor_email": editor_email, "editor_client": editor_client,
    }


def set_collaboration(store, workspace_id, actor_id, state):
    with store.connect() as conn:
        conn.execute(
            """INSERT INTO studio_pilot.thread_collaboration
               (workspace_id, thread_id, assigned_actor_id, review_state, updated_by)
               VALUES (%s, 'thread-1', %s, %s, %s)
               ON CONFLICT (workspace_id, thread_id) DO UPDATE SET
                 assigned_actor_id = EXCLUDED.assigned_actor_id,
                 review_state = EXCLUDED.review_state,
                 updated_by = EXCLUDED.updated_by,
                 updated_at = clock_timestamp()""",
            (workspace_id, actor_id, state, actor_id),
        )


def add_notification(store, workspace_id, actor_id, *, kind="assignment", thread_id="thread-1",
                     digest_day=None):
    with store.connect() as conn:
        row = conn.execute(
            """INSERT INTO studio_pilot.notifications
               (workspace_id, actor_id, kind, thread_id, digest_day, in_app, email_requested)
               VALUES (%s, %s, %s, %s, %s, true, true) RETURNING id::text""",
            (workspace_id, actor_id, kind, thread_id if kind != "digest" else None, digest_day),
        ).fetchone()
    return row["id"]


def prepare_notification(store, team, case):
    if case == "digest_unassigned":
        set_collaboration(store, team["workspace_id"], team["editor_id"], "in_review")
        return add_notification(
            store, team["workspace_id"], team["editor_id"],
            kind="digest", thread_id=None, digest_day=date(2026, 12, 15),
        )
    return add_notification(
        store, team["workspace_id"], team["editor_id"], kind="assignment", thread_id="thread-1",
    )


def mutate_boundary(store, team, case):
    workspace_id = team["workspace_id"]
    actor_id = team["editor_id"]
    with store.connect() as conn:
        if case == "email_off":
            conn.execute(
                """UPDATE studio_pilot.notification_preferences SET email = false
                   WHERE workspace_id = %s AND actor_id = %s""",
                (workspace_id, actor_id),
            )
        elif case == "event_off":
            conn.execute(
                """UPDATE studio_pilot.notification_preferences SET assignment_enabled = false
                   WHERE workspace_id = %s AND actor_id = %s""",
                (workspace_id, actor_id),
            )
        elif case == "membership_inactive":
            conn.execute(
                """UPDATE studio_pilot.workspace_members SET active = false
                   WHERE workspace_id = %s AND actor_id = %s""",
                (workspace_id, actor_id),
            )
        elif case == "address_unverified":
            conn.execute(
                "UPDATE studio_pilot.actors SET email_verified_at = NULL WHERE id = %s",
                (actor_id,),
            )
        elif case == "address_changed":
            changed = f"qa-mail-changed-{uuid.uuid4().hex[:10]}@example.test"
            conn.execute(
                """UPDATE studio_pilot.actors
                   SET email = %s, email_verified_at = clock_timestamp()
                   WHERE id = %s""",
                (changed, actor_id),
            )
        elif case == "thread_hidden":
            conn.execute(
                """UPDATE studio_pilot.actors SET policy = '{"deniedBrands":["golden"]}'::jsonb
                   WHERE id = %s""",
                (actor_id,),
            )
        elif case == "digest_unassigned":
            conn.execute(
                """UPDATE studio_pilot.thread_collaboration SET assigned_actor_id = NULL,
                          updated_at = clock_timestamp()
                   WHERE workspace_id = %s AND thread_id = 'thread-1'""",
                (workspace_id,),
            )
        else:
            raise AssertionError(case)


@pytest.mark.parametrize("case", [
    "email_off", "event_off", "membership_inactive", "address_unverified",
    "thread_hidden", "digest_unassigned",
])
def test_notification_dispatch_enforces_current_boundaries(notification_api, case):
    client, store = notification_api
    team = setup_team(client, store)
    notification_id = prepare_notification(store, team, case)
    mutate_boundary(store, team, case)

    counts = worker.dispatch_notification_emails(store, service=mail_service(), now=NOW)
    assert counts == {"queued": 0, "delayed": 0}
    with store.connect() as conn:
        assert conn.execute(
            "SELECT 1 FROM studio_pilot.mail_outbox WHERE notification_id = %s",
            (notification_id,),
        ).fetchone() is None
        note = conn.execute(
            """SELECT emailed_at, email_requested
               FROM studio_pilot.notifications WHERE id = %s""",
            (notification_id,),
        ).fetchone()
        assert note["emailed_at"] is None and not note["email_requested"]


@pytest.mark.parametrize(("case", "reason"), [
    ("email_off", "preference_disabled"),
    ("event_off", "preference_disabled"),
    ("membership_inactive", "membership_inactive"),
    ("address_unverified", "recipient_unavailable"),
    ("address_changed", "recipient_changed"),
    ("thread_hidden", "thread_unavailable"),
    ("digest_unassigned", "thread_unavailable"),
])
def test_notification_delivery_rechecks_current_boundaries(notification_api, case, reason):
    client, store = notification_api
    team = setup_team(client, store)
    notification_id = prepare_notification(store, team, case)
    service = mail_service()
    assert worker.dispatch_notification_emails(store, service=service, now=NOW) == {
        "queued": 1, "delayed": 0,
    }

    mutate_boundary(store, team, case)
    capture = CaptureMail()
    counts = deliver_pending(
        store, service=service, transport=httpx.MockTransport(capture), now=NOW,
    )
    assert counts == {"sent": 0, "retry": 0, "failed": 1}
    assert capture.calls == []
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, last_error, attempts, body_ciphertext
               FROM studio_pilot.mail_outbox WHERE notification_id = %s""",
            (notification_id,),
        ).fetchone()
        note = conn.execute(
            "SELECT email_requested FROM studio_pilot.notifications WHERE id = %s",
            (notification_id,),
        ).fetchone()
    assert row["status"] == "failed" and row["last_error"] == reason
    assert row["attempts"] == 0 and row["body_ciphertext"] is None
    assert not note["email_requested"]


def test_notification_mail_uses_current_address_safe_link_and_queues_once(notification_api):
    client, store = notification_api
    team = setup_team(client, store)
    restricted = Store(os.environ["STUDIO_PILOT_TEST_DSN"], role="studio_pilot_worker")
    current_email = f"qa-mail-current-{uuid.uuid4().hex[:10]}@example.test"
    with store.connect() as conn:
        conn.execute(
            """UPDATE studio_pilot.actors
               SET email = %s, email_verified_at = clock_timestamp() WHERE id = %s""",
            (current_email, team["editor_id"]),
        )
    notification_id = add_notification(
        store, team["workspace_id"], team["editor_id"], kind="assignment", thread_id="thread-1",
    )
    service = mail_service()
    assert worker.dispatch_notification_emails(restricted, service=service, now=NOW) == {
        "queued": 1, "delayed": 0,
    }
    assert worker.dispatch_notification_emails(restricted, service=service, now=NOW) == {
        "queued": 0, "delayed": 0,
    }
    with store.connect() as conn:
        rows = conn.execute(
            """SELECT recipient, status, notification_id::text AS notification_id
               FROM studio_pilot.mail_outbox WHERE notification_id = %s""",
            (notification_id,),
        ).fetchall()
        assert len(rows) == 1
        assert rows[0]["recipient"] == current_email and rows[0]["status"] == "queued"
        assert rows[0]["notification_id"] == notification_id
        note = conn.execute(
            "SELECT emailed_at, email_requested FROM studio_pilot.notifications WHERE id = %s",
            (notification_id,),
        ).fetchone()
        assert note["emailed_at"] is not None and note["email_requested"]

    capture = CaptureMail()
    transport = httpx.MockTransport(capture)
    assert deliver_pending(restricted, service=service, transport=transport, now=NOW) == {
        "sent": 1, "retry": 0, "failed": 0,
    }
    assert len(capture.calls) == 1
    payload = capture.calls[0]
    assert payload["to"] == [current_email]
    assert f"{PUBLIC_URL}/#reviews" in payload["text"]
    assert "?c=" not in payload["text"]
    for leaked in ("thread-1", "Options", "A private edit", "Discovery workshop"):
        assert leaked not in payload["text"] and leaked not in payload["subject"]

    assert deliver_pending(store, service=service, transport=transport, now=NOW) == {
        "sent": 0, "retry": 0, "failed": 0,
    }
    assert len(capture.calls) == 1


def test_notification_mail_respects_quiet_hours_at_queue_and_delivery(notification_api):
    client, store = notification_api
    team = setup_team(client, store)
    notification_id = add_notification(
        store, team["workspace_id"], team["editor_id"], kind="assignment", thread_id="thread-1",
    )
    with store.connect() as conn:
        conn.execute(
            """UPDATE studio_pilot.notification_preferences
               SET quiet_start = 11, quiet_end = 13, timezone = 'UTC'
               WHERE workspace_id = %s AND actor_id = %s""",
            (team["workspace_id"], team["editor_id"]),
        )
    service = mail_service()
    assert worker.dispatch_notification_emails(store, service=service, now=NOW) == {
        "queued": 0, "delayed": 1,
    }
    with store.connect() as conn:
        assert conn.execute(
            "SELECT 1 FROM studio_pilot.mail_outbox WHERE notification_id = %s",
            (notification_id,),
        ).fetchone() is None
        assert conn.execute(
            "SELECT emailed_at FROM studio_pilot.notifications WHERE id = %s",
            (notification_id,),
        ).fetchone()["emailed_at"] is None
        assert conn.execute(
            "SELECT email_requested FROM studio_pilot.notifications WHERE id = %s",
            (notification_id,),
        ).fetchone()["email_requested"]

    daytime = datetime(2026, 12, 15, 14, 0, tzinfo=timezone.utc)
    assert worker.dispatch_notification_emails(store, service=service, now=daytime) == {
        "queued": 1, "delayed": 0,
    }
    with store.connect() as conn:
        conn.execute(
            """UPDATE studio_pilot.notification_preferences
               SET quiet_start = 15, quiet_end = 17, timezone = 'UTC'
               WHERE workspace_id = %s AND actor_id = %s""",
            (team["workspace_id"], team["editor_id"]),
        )
    capture = CaptureMail()
    transport = httpx.MockTransport(capture)
    quiet_delivery = datetime(2026, 12, 15, 16, 0, tzinfo=timezone.utc)
    assert deliver_pending(store, service=service, transport=transport, now=quiet_delivery) == {
        "sent": 0, "retry": 0, "failed": 0,
    }
    assert capture.calls == []
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, attempts, body_ciphertext
               FROM studio_pilot.mail_outbox WHERE notification_id = %s""",
            (notification_id,),
        ).fetchone()
    assert row["status"] == "queued" and row["attempts"] == 0
    assert row["body_ciphertext"] is not None

    open_delivery = datetime(2026, 12, 15, 18, 0, tzinfo=timezone.utc)
    assert deliver_pending(store, service=service, transport=transport, now=open_delivery) == {
        "sent": 1, "retry": 0, "failed": 0,
    }
    assert len(capture.calls) == 1


def test_quiet_hours_do_not_block_other_workspaces(notification_api):
    client, store = notification_api
    first = setup_team(client, store)
    other = setup_team(TestClient(client.app, base_url=ORIGIN, headers=HEADERS), store)
    service = mail_service()
    for team in (first, other):
        add_notification(store, team["workspace_id"], team["editor_id"])
    assert worker.dispatch_notification_emails(store, service=service, now=NOW)["queued"] == 2
    with store.connect() as conn:
        conn.execute(
            """UPDATE studio_pilot.notification_preferences SET quiet_start=11, quiet_end=13, timezone='UTC'
               WHERE workspace_id=%s""", (first["workspace_id"],),
        )
    capture = CaptureMail()
    transport = httpx.MockTransport(capture)
    assert deliver_pending(store, service=service, transport=transport, now=NOW, limit=1)["sent"] == 0
    assert deliver_pending(store, service=service, transport=transport, now=NOW, limit=1)["sent"] == 1
    assert capture.calls[0]["to"] == [other["editor_email"]]
    assert deliver_pending(store, service=service, transport=transport, now=NOW+timedelta(hours=2))["sent"] == 1
    assert capture.calls[1]["to"] == [first["editor_email"]]


def test_preference_cancel_clears_queued_notification_mail(notification_api):
    client, store = notification_api
    team = setup_team(client, store)
    notification_id = add_notification(
        store, team["workspace_id"], team["editor_id"], kind="assignment", thread_id="thread-1",
    )
    service = mail_service()
    assert worker.dispatch_notification_emails(store, service=service, now=NOW) == {
        "queued": 1, "delayed": 0,
    }
    response = team["editor_client"].patch(
        "/api/pilot/notifications/preferences", headers=HEADERS,
        json={"email": False, "inApp": True},
    )
    assert response.is_success, response.text
    with store.connect() as conn:
        mail = conn.execute(
            """SELECT status, last_error, body_ciphertext
               FROM studio_pilot.mail_outbox WHERE notification_id = %s""",
            (notification_id,),
        ).fetchone()
        assert mail == {"status": "failed", "last_error": "cancelled", "body_ciphertext": None}
        note = conn.execute(
            "SELECT email_requested FROM studio_pilot.notifications WHERE id = %s",
            (notification_id,),
        ).fetchone()
        assert not note["email_requested"]
    capture = CaptureMail()
    assert deliver_pending(
        store, service=service, transport=httpx.MockTransport(capture), now=NOW,
    ) == {"sent": 0, "retry": 0, "failed": 0}
    assert capture.calls == []


@pytest.mark.parametrize(("case", "reason"), [
    ("valid_alias", None),
    ("valid_email", None),
    ("expired", "invitation_expired"),
    ("revoked", "invitation_revoked"),
    ("accepted", "invitation_accepted"),
    ("inviter_inactive", "invitation_unavailable"),
    ("recipient_changed", "recipient_changed"),
    ("recipient_unverified", "recipient_unavailable"),
])
def test_invitation_mail_only_delivers_for_live_bound_target(notification_api, case, reason):
    client, store = notification_api
    team = setup_team(client, store)
    service = mail_service()
    token = uuid.uuid4().hex + uuid.uuid4().hex
    email_invite = case == "valid_email"
    with store.connect() as conn:
        invitation = conn.execute(
            """INSERT INTO studio_pilot.workspace_invitations
               (workspace_id, email, role, token_hash, invited_by, recipient_id, expires_at)
               VALUES (%s, %s, 'editor', %s, %s, %s, %s) RETURNING id::text""",
            (
                team["workspace_id"], team["editor_email"] if email_invite else "",
                hashlib.sha256(token.encode()).hexdigest(), team["owner_id"],
                None if email_invite else team["editor_id"], NOW + timedelta(days=7),
            ),
        ).fetchone()
        invitation_id = invitation["id"]
        service.queue_invitation(
            conn, workspace_id=team["workspace_id"], actor_id=team["owner_id"],
            workspace_name="Mail Boundary Team", invitation_id=invitation_id,
            recipient=team["editor_email"], token=token, role="editor",
        )
        if case == "expired":
            conn.execute(
                "UPDATE studio_pilot.workspace_invitations SET expires_at = %s WHERE id = %s",
                (NOW - timedelta(minutes=1), invitation_id),
            )
        elif case == "revoked":
            conn.execute(
                "UPDATE studio_pilot.workspace_invitations SET revoked_at = %s WHERE id = %s",
                (NOW, invitation_id),
            )
        elif case == "accepted":
            conn.execute(
                """UPDATE studio_pilot.workspace_invitations
                   SET accepted_at = %s, accepted_by = %s WHERE id = %s""",
                (NOW, team["editor_id"], invitation_id),
            )
        elif case == "inviter_inactive":
            conn.execute(
                """UPDATE studio_pilot.workspace_members SET active = false
                   WHERE workspace_id = %s AND actor_id = %s""",
                (team["workspace_id"], team["owner_id"]),
            )
        elif case == "recipient_changed":
            conn.execute(
                """UPDATE studio_pilot.actors
                   SET email = %s, email_verified_at = clock_timestamp() WHERE id = %s""",
                (f"qa-mail-moved-{uuid.uuid4().hex[:10]}@example.test", team["editor_id"]),
            )
        elif case == "recipient_unverified":
            conn.execute(
                "UPDATE studio_pilot.actors SET email_verified_at = NULL WHERE id = %s",
                (team["editor_id"],),
            )

    capture = CaptureMail()
    counts = deliver_pending(
        store, service=service, transport=httpx.MockTransport(capture), now=NOW,
    )
    if reason is None:
        assert counts == {"sent": 1, "retry": 0, "failed": 0}
        assert len(capture.calls) == 1
        assert capture.calls[0]["to"] == [team["editor_email"]]
        assert f"{PUBLIC_URL}/?invite={token}" in capture.calls[0]["text"]
    else:
        assert counts == {"sent": 0, "retry": 0, "failed": 1}
        assert capture.calls == []
        with store.connect() as conn:
            row = conn.execute(
                """SELECT status, last_error, attempts, body_ciphertext
                   FROM studio_pilot.mail_outbox WHERE invitation_id = %s""",
                (invitation_id,),
            ).fetchone()
        assert row["status"] == "failed" and row["last_error"] == reason
        assert row["attempts"] == 0 and row["body_ciphertext"] is None


def test_invitation_mail_cancels_after_link_is_deleted(notification_api):
    client, store = notification_api
    team = setup_team(client, store)
    service = mail_service()
    token = uuid.uuid4().hex + uuid.uuid4().hex
    with store.connect() as conn:
        invitation = conn.execute(
            """INSERT INTO studio_pilot.workspace_invitations
               (workspace_id, email, role, token_hash, invited_by, recipient_id, expires_at)
               VALUES (%s, '', 'editor', %s, %s, %s, %s) RETURNING id::text""",
            (
                team["workspace_id"], hashlib.sha256(token.encode()).hexdigest(),
                team["owner_id"], team["editor_id"], NOW + timedelta(days=7),
            ),
        ).fetchone()
        queued = service.queue_invitation(
            conn, workspace_id=team["workspace_id"], actor_id=team["owner_id"],
            workspace_name="Mail Boundary Team", invitation_id=invitation["id"],
            recipient=team["editor_email"], token=token, role="editor",
        )
        conn.execute(
            "DELETE FROM studio_pilot.workspace_invitations WHERE id = %s",
            (invitation["id"],),
        )
        detached = conn.execute(
            """SELECT invitation_id, workspace_id::text AS workspace_id
               FROM studio_pilot.mail_outbox WHERE id = %s""",
            (queued["id"],),
        ).fetchone()
    assert detached["invitation_id"] is None and detached["workspace_id"] == team["workspace_id"]

    capture = CaptureMail()
    counts = deliver_pending(
        store, service=service, transport=httpx.MockTransport(capture), now=NOW,
    )
    assert counts == {"sent": 0, "retry": 0, "failed": 1}
    assert capture.calls == []
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, last_error, attempts, body_ciphertext
               FROM studio_pilot.mail_outbox WHERE id = %s""",
            (queued["id"],),
        ).fetchone()
    assert row["status"] == "failed" and row["last_error"] == "invitation_unavailable"
    assert row["attempts"] == 0 and row["body_ciphertext"] is None


@pytest.mark.parametrize(("case", "reason"), [
    ("valid", None),
    ("consumed", "recovery_inactive"),
    ("replaced", "recovery_inactive"),
    ("recipient_changed", "recipient_changed"),
    ("unverified", "recipient_unavailable"),
])
def test_recovery_mail_only_delivers_for_current_code_and_address(notification_api, case, reason):
    client, store = notification_api
    restricted = Store(os.environ["STUDIO_PILOT_TEST_DSN"], role="studio_pilot_worker")
    team = setup_team(client, store)
    service = mail_service()
    code = uuid.uuid4().hex + uuid.uuid4().hex
    with store.connect() as conn:
        conn.execute(
            "UPDATE studio_pilot.actors SET recovery_hash = %s WHERE id = %s",
            (hashlib.sha256(code.encode()).hexdigest(), team["editor_id"]),
        )
        queued = service.queue_recovery(
            conn, workspace_id=team["workspace_id"], actor_id=team["editor_id"],
            recipient=team["editor_email"], code=code,
        )
        mail_id = queued["id"]
        if case == "consumed":
            conn.execute(
                "UPDATE studio_pilot.actors SET recovery_hash = NULL WHERE id = %s",
                (team["editor_id"],),
            )
        elif case == "replaced":
            replacement = uuid.uuid4().hex + uuid.uuid4().hex
            conn.execute(
                "UPDATE studio_pilot.actors SET recovery_hash = %s WHERE id = %s",
                (hashlib.sha256(replacement.encode()).hexdigest(), team["editor_id"]),
            )
        elif case == "recipient_changed":
            conn.execute(
                """UPDATE studio_pilot.actors
                   SET email = %s, email_verified_at = clock_timestamp() WHERE id = %s""",
                (f"qa-recovery-moved-{uuid.uuid4().hex[:10]}@example.test", team["editor_id"]),
            )
        elif case == "unverified":
            conn.execute(
                "UPDATE studio_pilot.actors SET email_verified_at = NULL WHERE id = %s",
                (team["editor_id"],),
            )

    capture = CaptureMail()
    counts = deliver_pending(
        restricted, service=service, transport=httpx.MockTransport(capture), now=NOW,
    )
    if reason is None:
        assert counts == {"sent": 1, "retry": 0, "failed": 0}
        assert len(capture.calls) == 1
        assert capture.calls[0]["to"] == [team["editor_email"]]
        assert f"Recovery code: {code}" in capture.calls[0]["text"]
    else:
        assert counts == {"sent": 0, "retry": 0, "failed": 1}
        assert capture.calls == []
        with store.connect() as conn:
            row = conn.execute(
                """SELECT status, last_error, attempts, body_ciphertext
                   FROM studio_pilot.mail_outbox WHERE id = %s""",
                (mail_id,),
            ).fetchone()
        assert row["status"] == "failed" and row["last_error"] == reason
        assert row["attempts"] == 0 and row["body_ciphertext"] is None
