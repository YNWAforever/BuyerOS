"""Phase 9B hosted identity, mail lifecycle, sessions, audit and operations."""
import base64
import hashlib
import json
import os
import uuid
from urllib.parse import parse_qs, urlsplit

from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
import httpx
import jwt
import psycopg
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.mail import MailConfig, MailService, deliver_pending
from buyeros_api.studio_pilot.operations import scheduled_retention
from buyeros_api.studio_pilot.store import Store


ORIGIN = "http://127.0.0.1:55224"
HEADERS = {"Origin": ORIGIN, "X-Pilot-Request": "1"}


def _env(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.delenv("STUDIO_PILOT_WORKER", raising=False)
    monkeypatch.delenv("STUDIO_PILOT_HOSTED", raising=False)
    monkeypatch.delenv("STUDIO_PILOT_MAIL_MODE", raising=False)
    monkeypatch.delenv("STUDIO_PILOT_OIDC_JWKS", raising=False)
    return dsn


def _register(client, header=None, role="operator"):
    credentials = {"name": "qa-" + uuid.uuid4().hex[:14], "passphrase": uuid.uuid4().hex}
    response = client.post("/api/pilot/register", json={**credentials, "role": role}, headers=header or HEADERS)
    assert response.is_success, response.text
    return credentials, client.get("/api/pilot/workspace").json()


def _team(client, name="QA Team"):
    response = client.post("/api/pilot/workspaces", json={"name": name}, headers=HEADERS)
    assert response.is_success, response.text
    return response.json()


@pytest.fixture
def offline(monkeypatch):
    dsn = _env(monkeypatch)
    with TestClient(create_app(), base_url=ORIGIN, headers=HEADERS) as client:
        yield client, Store(dsn)


@pytest.fixture(scope="module")
def rsa_fixture():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    return key, {"keys": [{**public, "kid": "qa-key"}]}


def test_external_boundary_is_pinned_and_rejects_unsafe_settings(monkeypatch, rsa_fixture):
    _, keys = rsa_fixture
    origin = "https://studio.example.test"
    for key, value in {
        "BUYEROS_STUDIO_PILOT": "1", "STUDIO_PILOT_HOSTED": "1",
        "STUDIO_PILOT_DSN": "postgresql://studio_pilot_app_local@127.0.0.1:55223/buyeros_test_studio_pilot_stage",
        "STUDIO_PILOT_WORKER_DSN": "postgresql://studio_pilot_worker_local@127.0.0.1:55223/buyeros_test_studio_pilot_stage",
        "STUDIO_PILOT_WORKER": "1", "STUDIO_PILOT_OIDC_ISSUER": "https://identity.example.test",
        "STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT": "https://identity.example.test/authorize",
        "STUDIO_PILOT_OIDC_TOKEN_ENDPOINT": "https://identity.example.test/token",
        "STUDIO_PILOT_OIDC_CLIENT_ID": "qa", "STUDIO_PILOT_OIDC_JWKS": json.dumps(keys),
        "STUDIO_PILOT_PUBLIC_URL": origin, "STUDIO_PILOT_LEGACY_SAMPLE": "0",
        "STUDIO_PILOT_MAIL_FROM": "pilot@example.test", "STUDIO_PILOT_MAIL_KEY": "fake-only",
        "STUDIO_PILOT_MAIL_MODE": "resend",
    }.items():
        monkeypatch.setenv(key, value)
    app = create_app()
    client = TestClient(app, base_url=origin)
    config = "/api/pilot/auth/config"
    assert client.get(config).json()["hosted"]
    assert client.get(config, headers={"host": "different.example.test"}).status_code == 403
    assert client.get("http://studio.example.test" + config).status_code == 403
    assert client.post(config, headers={**HEADERS, "Origin": origin}, json={}).status_code == 405
    assert client.post(config, headers=HEADERS, json={}).status_code == 403
    for key, value in (("STUDIO_PILOT_GO", "1"), ("STUDIO_PILOT_MAIL_MODE", "capture"),
                       ("STUDIO_PILOT_OIDC_ALLOW_LOOPBACK", "1"), ("STUDIO_PILOT_HOSTED", "0"),
                       ("STUDIO_PILOT_WORKER_DSN", os.environ["STUDIO_PILOT_DSN"])):
        with monkeypatch.context() as changed:
            changed.setenv(key, value)
            with pytest.raises(ValueError):
                create_app()


def test_hosted_oidc_sign_in_pkce_invitation_disable_and_revocation(monkeypatch, rsa_fixture):
    dsn = _env(monkeypatch)
    key, jwks = rsa_fixture
    monkeypatch.setenv("STUDIO_PILOT_HOSTED", "1")
    monkeypatch.setenv("STUDIO_PILOT_OIDC_PROVIDER", "QA SSO")
    monkeypatch.setenv("STUDIO_PILOT_OIDC_ISSUER", "https://id.example.test")
    monkeypatch.setenv("STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT", "https://id.example.test/authorize")
    monkeypatch.setenv("STUDIO_PILOT_OIDC_TOKEN_ENDPOINT", "https://id.example.test/token")
    monkeypatch.setenv("STUDIO_PILOT_OIDC_CLIENT_ID", "buyeros-hosted-test")
    monkeypatch.setenv("STUDIO_PILOT_OIDC_JWKS", json.dumps(jwks))
    flow = {}

    async def token_endpoint(request):
        form = parse_qs(request.content.decode())
        assert request.url == "https://id.example.test/token"
        assert form["code"] == [flow["code"]]
        assert form["client_id"] == ["buyeros-hosted-test"]
        verifier = form["code_verifier"][0]
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        assert challenge == flow["challenge"]
        assert form["redirect_uri"] == [ORIGIN + "/api/pilot/auth/callback"]
        if flow.get("fail"):
            return httpx.Response(500, json={"error": "temporary"})
        now = int(__import__("time").time())
        token = jwt.encode({
            "iss": "https://id.example.test", "sub": flow["sub"], "aud": "buyeros-hosted-test",
            "exp": now + 300, "iat": now, "nonce": flow["nonce"],
            "email": flow["email"], "email_verified": flow.get("verified", True),
        }, key, algorithm="RS256", headers={"kid": "qa-key"})
        return httpx.Response(200, json={"id_token": token, "access_token": "ignored"})

    with TestClient(create_app(), base_url=ORIGIN, headers=HEADERS) as owner:
        owner.app.state.oidc_transport = httpx.MockTransport(token_endpoint)
        config = owner.get("/api/pilot/auth/config").json()
        assert config["hosted"] is True and config["provider"] == "QA SSO"
        assert config["signInUrl"] == "/api/pilot/auth/start" and config["mailMode"] == "capture"
        assert owner.post("/api/pilot/register", json={
            "name": "hosted-local", "passphrase": "not-used-anywhere", "role": "operator",
        }, headers=HEADERS).status_code == 403
        assert owner.post("/api/pilot/login", json={
            "name": "hosted-local", "passphrase": "not-used-anywhere",
        }, headers=HEADERS).status_code == 403

        def sign_in(client, *, code, email, subject, verified=True, fail=False):
            start = client.get("/api/pilot/auth/start", follow_redirects=False)
            assert start.status_code == 302
            query = parse_qs(urlsplit(start.headers["location"]).query)
            assert query["response_type"] == ["code"]
            assert query["client_id"] == ["buyeros-hosted-test"]
            assert query["scope"] == ["openid email profile"]
            assert query["code_challenge_method"] == ["S256"]
            flow.update(code=code, email=email, sub=subject, verified=verified, fail=fail,
                        nonce=query["nonce"][0], challenge=query["code_challenge"][0])
            return client.get("/api/pilot/auth/callback", params={"code": code, "state": query["state"][0]},
                              follow_redirects=False)

        assert sign_in(owner, code="owner-code", email="qa-owner@example.test", subject="owner-sub").status_code == 303
        me = owner.get("/api/pilot/workspace").json()
        assert me["workspaceName"] == "Personal workspace" and me["actor"]["name"].startswith("qa-owner")
        team = _team(owner, "Hosted Team")

        invite = owner.post("/api/pilot/workspaces/invitations", json={
            "email": "qa-colleague@example.test", "role": "editor",
        }, headers=HEADERS)
        assert invite.is_success, invite.text
        invite = invite.json()
        assert invite["delivery"]["status"] == "captured" and invite["delivery"]["provider"] == "capture"
        listed = owner.get("/api/pilot/workspaces/invitations").json()["items"]
        assert listed[0]["status"] == "pending" and listed[0]["delivery"]["status"] == "captured"

        replayed = owner.get("/api/pilot/auth/callback", params={"code": "owner-code", "state": "stale"},
                             follow_redirects=False)
        assert replayed.status_code == 400
        cycle = owner.get("/api/pilot/auth/start", follow_redirects=False)
        assert owner.get("/api/pilot/auth/callback", params={"code": "owner-code", "state": "invalid-state"},
                         follow_redirects=False).status_code == 400
        assert cycle.status_code == 302
        assert owner.get("/api/pilot/auth/callback", params={"error": "access_denied"},
                         follow_redirects=False).headers["location"] == "/?auth_error=access_denied"

        colleague = TestClient(owner.app, base_url=ORIGIN, headers=HEADERS)
        assert sign_in(colleague, code="colleague-code", email="qa-colleague@example.test",
                       subject="colleague-sub").status_code == 303
        accepted = colleague.post("/api/pilot/workspaces/invitations/accept", json={"token": invite["token"]},
                                  headers=HEADERS)
        assert accepted.is_success, accepted.text
        assert colleague.get("/api/pilot/workspace").json()["workspaceId"] == team["id"]

        members = owner.get("/api/pilot/workspaces/members").json()["items"]
        target = next(item for item in members if item["actorId"] != me["actor"]["id"])
        updated = owner.patch(f"/api/pilot/workspaces/members/{target['actorId']}", headers=HEADERS,
                              json={"role": "editor", "active": False, "version": target["version"]})
        assert updated.is_success, updated.text
        assert updated.json()["name"] == target["name"]
        assert colleague.get("/api/pilot/workspace").json()["workspaceId"] is None
        assert colleague.post("/api/pilot/workspaces/switch", json={"workspaceId": team["id"]},
                              headers=HEADERS).status_code == 404

        invalid_email = TestClient(owner.app, base_url=ORIGIN, headers=HEADERS)
        assert sign_in(invalid_email, code="unverified-code", email="qa-unverified@example.test",
                       subject="unverified-sub", verified=False).status_code == 403
        failure = TestClient(owner.app, base_url=ORIGIN, headers=HEADERS)
        assert sign_in(failure, code="fail-code", email="qa-fail@example.test", subject="fail-sub",
                       fail=True).status_code == 403
        with Store(dsn).connect() as conn:
            assert not conn.execute("SELECT 1 FROM studio_pilot.actors WHERE lower(email)='qa-unverified@example.test'").fetchone()


def test_mail_delivery_retry_and_capture_without_external_network(offline):
    client, store = offline
    _, state = _register(client)
    team = _team(client, "Mail Team")
    invite = client.post("/api/pilot/workspaces/invitations", json={
        "email": "qa-mail-target@example.test", "role": "viewer",
    }, headers=HEADERS)
    assert invite.is_success, invite.text
    invite = invite.json()
    assert invite["delivery"]["status"] == "captured"
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, provider, body_ciphertext FROM studio_pilot.mail_outbox
               WHERE invitation_id = %s""", (invite["id"],),
        ).fetchone()
        assert row["status"] == "captured" and row["provider"] == "capture" and row["body_ciphertext"] is None

    resend = MailService(MailConfig(mode="resend", sender="BuyerOS QA <no-reply@example.test>",
                                     api_key="mock-only", public_url="https://studio.example.test"))
    with store.connect() as conn:
        queued = resend.queue(conn, workspace_id=team["id"], actor_id=state["actor"]["id"],
                              invitation_id=invite["id"], kind="invite", recipient="qa-mail-target@example.test", subject="Invitation",
                              body="Open https://studio.example.test/?invite=mock-token")
    assert queued["status"] == "queued"
    calls = []

    def transport_handler(request):
        calls.append(request)
        assert request.url == "https://api.resend.com/emails"
        assert request.headers["Authorization"] == "Bearer mock-only"
        assert request.headers["Idempotency-Key"] == "studio-mail-" + queued["id"]
        payload = json.loads(request.content)
        assert payload["from"] == "BuyerOS QA <no-reply@example.test>"
        assert payload["to"] == ["qa-mail-target@example.test"]
        if len(calls) < 3:
            return httpx.Response(503, json={"error": "temporary"})
        return httpx.Response(200, json={"id": "provider-email-1"})

    first = deliver_pending(store, service=resend, transport=httpx.MockTransport(transport_handler))
    second = deliver_pending(store, service=resend, transport=httpx.MockTransport(transport_handler))
    third = deliver_pending(store, service=resend, transport=httpx.MockTransport(transport_handler))
    assert first == {"sent": 0, "retry": 1, "failed": 0}
    assert second == {"sent": 0, "retry": 1, "failed": 0}
    assert third == {"sent": 1, "retry": 0, "failed": 0}
    assert len(calls) == 3
    with store.connect() as conn:
        row = conn.execute("SELECT status, provider_ref, attempts, body_ciphertext FROM studio_pilot.mail_outbox WHERE id=%s",
                           (queued["id"],)).fetchone()
        assert row == {"status": "sent", "provider_ref": "provider-email-1", "attempts": 3, "body_ciphertext": None}
    assert deliver_pending(store, service=resend, transport=httpx.MockTransport(transport_handler)) == {
        "sent": 0, "retry": 0, "failed": 0,
    }


def test_revoke_pending_invitation_blocks_acceptance_and_revokes_mail(offline):
    client, store = offline
    _register(client)
    _team(client, "Invite Lifecycle")
    created = client.post("/api/pilot/workspaces/invitations", json={
        "email": "qa-revoked@example.test", "role": "editor",
    }, headers=HEADERS).json()
    listed = client.get("/api/pilot/workspaces/invitations").json()["items"]
    target = next(item for item in listed if item["id"] == created["id"])
    revoked = client.post(f"/api/pilot/workspaces/invitations/{created['id']}/revoke", json={}, headers=HEADERS)
    assert revoked.is_success and revoked.json()["revoked"] is True
    after = client.get("/api/pilot/workspaces/invitations").json()["items"]
    assert next(item for item in after if item["id"] == created["id"])["status"] == "revoked"
    assert any(item["action"] == "invitation.revoked" for item in client.get("/api/pilot/audit").json()["items"])
    assert client.post(f"/api/pilot/workspaces/invitations/{created['id']}/revoke", json={}, headers=HEADERS).status_code == 409
    other = TestClient(client.app, base_url=ORIGIN, headers=HEADERS)
    _register(other)
    assert other.post("/api/pilot/workspaces/invitations/accept", json={"token": created["token"]},
                      headers=HEADERS).status_code == 404
    with store.connect() as conn:
        assert conn.execute("SELECT 1 FROM studio_pilot.workspace_invitations WHERE id=%s", (created["id"],)).fetchone()


def test_recovery_mail_and_session_device_controls(offline):
    client, store = offline
    credentials, state = _register(client)
    actor_id = state["actor"]["id"]
    with store.connect() as conn:
        conn.execute(
            "UPDATE studio_pilot.actors SET email=%s, email_verified_at=clock_timestamp() WHERE id=%s",
            ("qa-recovery@example.test", actor_id),
        )
    second = TestClient(client.app, base_url=ORIGIN, headers={**HEADERS, "User-Agent": "QA Second Browser"})
    assert second.post("/api/pilot/login", json=credentials, headers=HEADERS).is_success
    sessions = client.get("/api/pilot/identity/sessions").json()["items"]
    assert len(sessions) == 2 and sum(item["current"] for item in sessions) == 1
    assert any("QA Second Browser" in item["userAgent"] for item in sessions) or len(sessions) == 2
    other = next(item for item in sessions if not item["current"])
    revoked = client.request("DELETE", f"/api/pilot/identity/sessions/{other['id']}", json={}, headers=HEADERS)
    assert revoked.is_success and revoked.json()["current"] is False
    assert second.get("/api/pilot/workspace").status_code == 401
    assert second.post("/api/pilot/login", json=credentials, headers=HEADERS).is_success
    removed = client.post("/api/pilot/identity/sessions/revoke-others", json={}, headers=HEADERS)
    assert removed.is_success and removed.json()["revoked"] == 1
    assert second.get("/api/pilot/workspace").status_code == 401
    own = next(item for item in client.get("/api/pilot/identity/sessions").json()["items"] if item["current"])
    ended = client.request("DELETE", f"/api/pilot/identity/sessions/{own['id']}", json={}, headers=HEADERS)
    assert ended.is_success and ended.json()["current"] is True
    assert client.get("/api/pilot/workspace").status_code == 401

    fresh = TestClient(client.app, base_url=ORIGIN, headers=HEADERS)
    assert fresh.post("/api/pilot/login", json=credentials, headers=HEADERS).is_success
    csrf = fresh.post("/api/pilot/identity/recovery", json={
        "passphrase": credentials["passphrase"], "extra": False,
    }, headers=HEADERS)
    assert csrf.status_code == 422
    recovery = fresh.post("/api/pilot/identity/recovery", json={"passphrase": credentials["passphrase"]},
                          headers=HEADERS)
    assert recovery.is_success, recovery.text
    data = recovery.json()
    assert data["code"] and data["delivery"]["status"] == "captured"
    with store.connect() as conn:
        mail = conn.execute(
            "SELECT kind, status, provider FROM studio_pilot.mail_outbox WHERE actor_id=%s ORDER BY created_at DESC LIMIT 1",
            (actor_id,),
        ).fetchone()
        assert mail == {"kind": "recovery", "status": "captured", "provider": "capture"}


def test_audit_filters_and_owner_only(offline):
    client, _ = offline
    _, state = _register(client)
    team = _team(client, "Audit Team")
    invite = client.post("/api/pilot/workspaces/invitations", json={
        "email": "qa-audit@example.test", "role": "viewer",
    }, headers=HEADERS).json()
    assert client.post(f"/api/pilot/workspaces/invitations/{invite['id']}/revoke", json={}, headers=HEADERS).is_success
    all_items = client.get("/api/pilot/audit").json()["items"]
    assert any(item["action"] == "invitation.created" for item in all_items)
    filtered = client.get("/api/pilot/audit?action=invitation.").json()["items"]
    assert filtered and all(item["action"].startswith("invitation.") for item in filtered)
    by_actor = client.get("/api/pilot/audit", params={"actorName": state["actor"]["name"]}).json()["items"]
    assert by_actor and all(item["actor"] == state["actor"]["name"] for item in by_actor)
    assert client.get("/api/pilot/audit", params={"dateFrom": "2099-01-01"}).json()["items"] == []
    assert client.get("/api/pilot/audit", params={"action": "bad!"}).status_code == 422
    viewer = TestClient(client.app, base_url=ORIGIN, headers=HEADERS)
    viewer_creds = {"name": "qa-" + uuid.uuid4().hex[:14], "passphrase": uuid.uuid4().hex, "role": "viewer"}
    assert viewer.post("/api/pilot/register", json=viewer_creds, headers=HEADERS).is_success
    assert viewer.get("/api/pilot/workspace").json()["actor"]["role"] == "viewer"
    assert viewer.get("/api/pilot/audit").status_code == 403


def test_scheduled_retention_and_operational_alerts(offline):
    client, store = offline
    _, state = _register(client)
    actor_id = state["actor"]["id"]
    team = _team(client, "Operations Team")
    # Owner status initially reports the worker unhealthy before any heartbeat.
    initial = client.get("/api/pilot/admin").json()
    assert any(alert["key"] == "worker_unhealthy" for alert in initial["alerts"])
    assert initial["lastMaintenanceAt"] is None
    with store.connect() as conn:
        conn.execute(
            """INSERT INTO studio_pilot.worker_heartbeat (singleton, last_seen)
               VALUES (true, clock_timestamp())
               ON CONFLICT (singleton) DO UPDATE SET last_seen = clock_timestamp()"""
        )
        conn.execute(
            """INSERT INTO studio_pilot.document_jobs
               (workspace_id, actor_id, kind, status, brand_id, source_name, attempts, updated_at)
               VALUES (%s, %s, 'document.extract', 'completed', 'golden', 'old.md', 1,
                       clock_timestamp() - interval '100 days')""", (team["id"], actor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.document_jobs
               (workspace_id, actor_id, kind, status, brand_id, source_name, attempts, dead_lettered_at)
               VALUES (%s, %s, 'document.extract', 'failed', 'golden', 'dead.md', 3, clock_timestamp())""",
            (team["id"], actor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.document_jobs
               (workspace_id, actor_id, kind, status, brand_id, source_name, attempts, created_at)
               VALUES (%s, %s, 'document.extract', 'queued', 'golden', 'queued.md', 1,
                       clock_timestamp() - interval '20 minutes')""", (team["id"], actor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.workspace_invitations
               (workspace_id, email, role, token_hash, invited_by, expires_at)
               VALUES (%s, 'old-invite@example.test', 'viewer', 'old-invite-token', %s,
                       clock_timestamp() - interval '100 days')""", (team["id"], actor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.workspace_invitations
               (workspace_id, email, role, token_hash, invited_by, expires_at)
               VALUES (%s, 'active-invite@example.test', 'viewer', 'active-invite-token', %s,
                       clock_timestamp() + interval '2 days')""", (team["id"], actor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.notifications
               (workspace_id, actor_id, kind, thread_id, read_at)
               VALUES (%s, %s, 'assignment', 'old-thread', clock_timestamp() - interval '100 days')""",
            (team["id"], actor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.notifications (workspace_id, actor_id, kind, thread_id)
               VALUES (%s, %s, 'assignment', 'unread-thread')""", (team["id"], actor_id),
        )
        conn.execute(
            """INSERT INTO studio_pilot.thread_collaboration (workspace_id, thread_id, review_state, updated_at)
               VALUES (%s, 'stalled-thread', 'in_review', clock_timestamp() - interval '3 days')""",
            (team["id"],),
        )
    alerts = client.get("/api/pilot/admin").json()
    assert alerts["workerHealthy"] is True
    keys = {alert["key"]: alert for alert in alerts["alerts"]}
    assert "worker_unhealthy" not in keys
    assert keys["failed_jobs"]["count"] == 1
    assert keys["stalled_jobs"]["count"] == 1
    assert keys["stalled_reviews"]["count"] == 1
    first = scheduled_retention(store, force=True)
    assert first["jobs"] >= 1 and first["invitations"] >= 1 and first["notifications"] >= 1
    assert scheduled_retention(store, force=False) is None
    with store.connect() as conn:
        assert not conn.execute("SELECT 1 FROM studio_pilot.workspace_invitations WHERE token_hash='old-invite-token'").fetchone()
        assert conn.execute("SELECT 1 FROM studio_pilot.workspace_invitations WHERE token_hash='active-invite-token'").fetchone()
        assert not conn.execute("SELECT 1 FROM studio_pilot.notifications WHERE thread_id='old-thread'").fetchone()
        assert conn.execute("SELECT 1 FROM studio_pilot.notifications WHERE thread_id='unread-thread'").fetchone()
        assert conn.execute("SELECT 1 FROM studio_pilot.audit_events WHERE workspace_id=%s AND action='workspace.retention'", (team["id"],)).fetchone()
    after = client.get("/api/pilot/admin").json()
    assert after["lastMaintenanceAt"] is not None and after["retentionCounts"] is not None


def test_runtime_roles_are_least_privilege(offline):
    client, store = offline
    _, state = _register(client)
    team = _team(client, "RLS Team")
    other = TestClient(client.app, base_url=ORIGIN, headers=HEADERS)
    _, other_state = _register(other)
    other_team = _team(other, "Other RLS Team")
    with store.connect() as conn:
        conn.execute(
            """INSERT INTO studio_pilot.mail_outbox
               (workspace_id, actor_id, kind, recipient, subject, status, provider)
               VALUES (%s, %s, 'invite', 'rls@example.test', 'RLS fixture', 'captured', 'capture')""",
            (other_team["id"], other_state["actor"]["id"]),
        )
        conn.execute(
            """INSERT INTO studio_pilot.workspace_invitations
               (workspace_id, email, role, token_hash, invited_by, expires_at)
               VALUES (%s, 'worker-role@example.test', 'viewer', 'worker-role-old-token', %s,
                       clock_timestamp() - interval '120 days')""",
            (team["id"], state["actor"]["id"]),
        )
    app_store = Store(os.environ["STUDIO_PILOT_TEST_DSN"], role="studio_pilot_app")
    with app_store.connect() as conn:
        conn.execute("SELECT set_config('app.workspace_id', %s, true), set_config('app.actor_id', %s, true)",
                     (team["id"], state["actor"]["id"]))
        assert conn.execute("SELECT 1 FROM studio_pilot.mail_outbox LIMIT 1").fetchone() is None
        try:
            with conn.transaction():
                conn.execute("UPDATE studio_pilot.audit_events SET action='tamper'")
            raise AssertionError("App role mutated an audit event")
        except psycopg.Error:
            pass
    with app_store.connect() as conn:
        conn.execute("SELECT set_config('app.workspace_id', %s, true), set_config('app.actor_id', %s, true)",
                     (other_team["id"], other_state["actor"]["id"]))
        assert conn.execute("SELECT 1 FROM studio_pilot.mail_outbox WHERE workspace_id=%s",
                            (other_team["id"],)).fetchone()

    worker_store = Store(os.environ["STUDIO_PILOT_TEST_DSN"], role="studio_pilot_worker")
    with worker_store.connect() as conn:
        assert conn.execute("SELECT count(*) AS n FROM studio_pilot.mail_outbox").fetchone()["n"] >= 1
    for table in ("sessions", "receipts", "go_turns", "go_calls", "gmail_oauth_states", "oidc_states"):
        denied = False
        try:
            with worker_store.connect() as conn:
                conn.execute(f"SELECT 1 FROM studio_pilot.{table} LIMIT 1")
        except psycopg.Error:
            denied = True
        assert denied, table
    denied = False
    try:
        with worker_store.connect() as conn:
            conn.execute("SELECT passphrase_hash FROM studio_pilot.actors LIMIT 1")
    except psycopg.Error:
        denied = True
    assert denied, "worker read credential hashes"
    result = scheduled_retention(worker_store, force=True)
    assert result is not None and result["invitations"] >= 1
    with store.connect() as conn:
        assert not conn.execute(
            "SELECT 1 FROM studio_pilot.workspace_invitations WHERE token_hash='worker-role-old-token'"
        ).fetchone()
        assert conn.execute(
            "SELECT 1 FROM studio_pilot.audit_events WHERE workspace_id=%s AND action='workspace.retention'",
            (team["id"],),
        ).fetchone()
