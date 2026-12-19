import json
import os
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
import jwt
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot import administration
from buyeros_api.studio_pilot.documents import extract_file
from buyeros_api.studio_pilot.store import Store
from buyeros_api.studio_pilot.worker import process_one
from test_studio_pilot_domain import fixture, working
from test_studio_pilot_playbooks import playbook_config
from test_studio_pilot_workspaces import HEADERS, ORIGIN, account, new_workspace


@pytest.fixture
def lab(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    monkeypatch.setenv("STUDIO_PILOT_IDENTITY_ISSUER", "https://identity.example.test")
    monkeypatch.setenv("STUDIO_PILOT_IDENTITY_JWKS", json.dumps({"keys": [{**public, "kid": "qa"}]}))
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.delenv("STUDIO_PILOT_WORKER", raising=False)
    with TestClient(create_app(), base_url=ORIGIN, headers=HEADERS) as client:
        yield client, Store(dsn), key


def colleague(owner):
    client = TestClient(owner.app, base_url=ORIGIN, headers=HEADERS)
    return client, account(client)["actor"]


def invite(owner, actor):
    return owner.post("/api/pilot/workspaces/invitations", json={"alias": actor["name"], "role": "editor"}).json()["token"]


def accept(client, token):
    return client.post("/api/pilot/workspaces/invitations/accept", json={"token": token})


def test_verified_invitation_rejects_claimed_email_and_wrong_session(lab):
    owner, _, key = lab
    account(owner)
    new_workspace(owner)
    member = TestClient(owner.app, base_url=ORIGIN, headers=HEADERS)
    email = uuid.uuid4().hex + "@example.test"
    password = uuid.uuid4().hex
    assert member.post("/api/pilot/register", json={
        "name": "qa-" + email[:12], "role": "operator", "email": email, "passphrase": password,
    }).is_success
    token = owner.post("/api/pilot/workspaces/invitations", json={"email": email, "role": "viewer"}).json()["token"]
    assert accept(member, token).status_code == 404
    detail = member.get("/api/pilot/identity").json()
    assert not detail["verified"]
    now = int(time.time())
    claims = {"iss": "https://identity.example.test", "sub": uuid.uuid4().hex, "aud": "buyeros-studio-pilot",
              "exp": now + 120, "iat": now, "email": email.upper(), "email_verified": True, "nonce": detail["nonce"]}

    def link(**changes):
        proof = jwt.encode({**claims, **changes}, key, algorithm="RS256", headers={"kid": "qa"})
        return member.post("/api/pilot/identity/link", json={"proof": proof, "passphrase": password})

    assert link(email_verified=False).status_code == 403
    assert link(nonce="wrong").status_code == 403
    assert link(aud="another").status_code == 403
    assert link().is_success
    assert link().status_code == 409
    assert accept(member, token).json()["role"] == "viewer"
    assert accept(member, token).status_code == 404
    assert member.get("/api/pilot/admin").status_code == 403


def test_recovery_rotates_revokes_sessions_and_is_single_use(lab):
    client, _, _ = lab
    credentials = {"name": "qa-" + uuid.uuid4().hex[:12], "passphrase": uuid.uuid4().hex}
    assert client.post("/api/pilot/register", json={**credentials, "role": "operator"}).is_success
    second = TestClient(client.app, base_url=ORIGIN, headers=HEADERS)
    assert second.post("/api/pilot/login", json=credentials).is_success
    endpoint = "/api/pilot/identity/recovery"
    assert client.post(endpoint, json={"passphrase": uuid.uuid4().hex}).status_code == 403
    old, code = [client.post(endpoint, json={"passphrase": credentials["passphrase"]}).json()["code"] for _ in range(2)]
    replacement = {**credentials, "passphrase": uuid.uuid4().hex}
    assert client.post("/api/pilot/recover", json={**replacement, "code": old}).status_code == 401
    assert client.post("/api/pilot/recover", json={**replacement, "code": code}).is_success
    assert second.get("/api/pilot/workspace").status_code == 401
    assert second.post("/api/pilot/recover", json={**credentials, "code": code}).status_code == 401
    assert client.post("/api/pilot/login", json=credentials).status_code == 401
    assert client.post("/api/pilot/login", json=replacement).is_success


def test_concurrent_last_seat_accept_and_reactivation(lab):
    owner, store, _ = lab
    account(owner)
    team = new_workspace(owner)
    first, one = colleague(owner)
    second, two = colleague(owner)
    third, three = colleague(owner)
    with store.connect() as conn:
        conn.execute("UPDATE studio_pilot.workspaces SET seat_limit=2 WHERE id=%s", (team["id"],))
    first_token, second_token = invite(owner, one), invite(owner, two)
    assert accept(second, first_token).status_code == 404
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = [pool.submit(accept, first, first_token), pool.submit(accept, second, second_token)]
    codes = [future.result().status_code for future in attempts]
    assert sorted(codes) == [200, 409]
    winner = one if codes[0] == 200 else two
    path = "/api/pilot/workspaces/members/" + winner["id"]
    assert owner.patch(path, json={"active": False, "version": 1, "role": "editor"}).is_success
    third_token = invite(owner, three)
    with ThreadPoolExecutor(max_workers=2) as pool:
        entering = pool.submit(accept, third, third_token)
        returning = pool.submit(owner.patch, path, json={"active": True, "version": 2, "role": "editor"})
    assert sorted([entering.result().status_code, returning.result().status_code]) == [200, 409]
    assert owner.get("/api/pilot/admin").json()["seats"] == 2


def test_quota_export_retention_deletion_and_tenant_boundaries(lab):
    owner, store, _ = lab
    actor = account(owner)["actor"]
    other = new_workspace(owner, "Other team")
    team = new_workspace(owner)
    admin = "/api/pilot/admin"
    status = owner.get(admin).json()
    assert status["monthlyAiBudgetUsd"] == 0 and status["paidFallback"] is False and not status["workerHealthy"]
    archive = working(fixture())

    def save():
        return owner.put("/api/pilot/workspace", json={
            "actorId": actor["id"], "expected": 0, "operation": str(uuid.uuid4()), "archive": archive,
        })

    archive["rooms"][0]["brand"]["aiBudgetUsd"] = 1
    assert save().json()["detail"] == "spending_disabled"
    archive["rooms"][0]["brand"]["aiBudgetUsd"] = 0
    assert save().is_success
    with store.connect() as conn:
        conn.execute("UPDATE studio_pilot.workspaces SET queue_limit=1 WHERE id=%s", (team["id"],))
        for workspace_id in (other["id"], team["id"]):
            conn.execute(
                """INSERT INTO studio_pilot.document_jobs(workspace_id,actor_id,kind,status,updated_at)
                   VALUES (%s,%s,'document.extract','failed',clock_timestamp()-interval '100 days')""",
                (workspace_id, actor["id"]),
            )

    def upload():
        return owner.post("/api/pilot/documents/jobs/file", data={"brandId": "golden"},
                          files={"file": ("qa.md", b"# Fixture\n\nExample.", "text/plain")})

    assert upload().status_code == 202
    assert upload().status_code == 429
    snapshot = {"workspaceId": team["id"], "revision": 1}
    assert owner.post(admin + "/export", json={**snapshot, "workspaceId": other["id"]}).status_code == 409
    assert owner.post(admin + "/export", json={**snapshot, "revision": 0}).status_code == 409
    exported = owner.post(admin + "/export", json=snapshot)
    assert exported.json()["rooms"][0]["threads"][0]["id"] == "thread-1"
    assert "A private edit" not in exported.text and "passphrase" not in exported.text
    assert owner.post(admin + "/retention", json=snapshot).json()["jobs"] == 1
    assert owner.post(admin + "/retention", json=snapshot).json()["jobs"] == 0
    assert owner.post(admin + "/delete", json={**snapshot, "confirmName": "wrong"}).status_code == 409
    assert owner.post(admin + "/delete", json={**snapshot, "confirmName": team["name"]}).is_success
    assert owner.get("/api/pilot/workspace").json()["workspaceId"] is None
    with store.connect() as conn:
        assert conn.execute("SELECT 1 FROM studio_pilot.document_jobs WHERE workspace_id=%s", (other["id"],)).fetchone()
        assert not conn.execute("SELECT 1 FROM studio_pilot.document_jobs WHERE workspace_id=%s", (team["id"],)).fetchone()


def test_snapshot_import_restores_supported_records_only_into_a_fresh_workspace(lab):
    owner, _, _ = lab
    actor = account(owner)["actor"]
    source = new_workspace(owner, "Snapshot Source")
    archive = working(fixture())
    room = archive["rooms"][0]
    document = extract_file("scope.md", b"# Scope\n\nDiscovery workshop and weekly review.\n")
    room["documents"] = [document]
    room["knowledgeEntries"] = [{
        "id": "knowledge-import-1", "role": "offer", "title": "Scope summary",
        "body": "Discovery workshop and weekly review.", "sensitive": False, "status": "approved",
        "version": 1, "authorId": "member-author", "approvedBy": "member-reviewer",
        "approvedAt": "2026-12-16T00:00:00Z",
    }]
    assert owner.put("/api/pilot/workspace", json={
        "actorId": actor["id"], "expected": 0, "operation": str(uuid.uuid4()), "archive": archive,
    }).is_success
    exported = owner.post("/api/pilot/admin/export", json={
        "workspaceId": source["id"], "revision": 1,
    }).json()
    target = new_workspace(owner, "Fresh Import Target")
    body = {"workspaceId": target["id"], "revision": 0, "snapshot": exported}
    imported = owner.post("/api/pilot/admin/import", json=body)
    assert imported.is_success, imported.text
    result = imported.json()
    assert result["imported"] is True and result["rooms"] == 1
    assert result["documents"] == 1 and result["approvedKnowledge"] == 1
    assert result["threadsSkipped"] == 1 and result["containsSecrets"] is False
    current = owner.get("/api/pilot/workspace").json()
    assert current["workspaceId"] == target["id"] and current["revision"] == 1
    room = current["archive"]["rooms"][0]
    assert room["documents"][0]["name"] == "scope.md"
    assert room["knowledgeEntries"][0]["title"] == "Scope summary"
    assert room["threads"] == [] and room["drafts"] == []
    assert "A private edit" not in json.dumps(current)
    assert owner.post("/api/pilot/admin/import", json={**body, "revision": 1}).status_code == 409


def test_recovery_status_requires_matching_backup_and_restore_evidence(monkeypatch, tmp_path):
    monkeypatch.setattr(administration, "ROOT", tmp_path)
    folder = tmp_path / "test-results" / "studio-pilot"
    folder.mkdir(parents=True)
    status = folder / "recovery-status.json"
    status.write_text(json.dumps({
        "lastBackupAt": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
        "lastRestoreVerifiedAt": (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat(),
        "checksum": "a" * 64, "lastRestoreSourceSha256": "a" * 64,
        "encryption": "portable-aes256gcm", "backupDestinationConfigured": True,
    }), encoding="utf-8")
    ready = administration.recovery_status()
    assert ready["verified"] is True and ready["overdue"] is False
    assert ready["encryption"] == "portable-aes256gcm" and ready["checksum"] == "a" * 64
    status.write_text(json.dumps({"lastRestoreVerifiedAt": datetime.now(timezone.utc).isoformat(), "checksum": "a" * 64,
                                  "lastRestoreSourceSha256": "b" * 64}), encoding="utf-8")
    mismatch = administration.recovery_status()
    assert mismatch["verified"] is False and mismatch["overdue"] is True


def test_document_limits_and_owner_retry(lab):
    owner, store, _ = lab
    actor = account(owner)["actor"]
    team = new_workspace(owner)
    editor, member = colleague(owner)
    assert accept(editor, invite(owner, member)).is_success
    with store.connect() as conn:
        conn.execute("UPDATE studio_pilot.workspaces SET document_limit=1 WHERE id=%s", (team["id"],))
        failed = conn.execute(
            """INSERT INTO studio_pilot.document_jobs(workspace_id,actor_id,kind,status,brand_id,source_name,
                       attempts,dead_lettered_at,payload)
               VALUES (%s,%s,'document.extract','failed','golden','retry.md',3,clock_timestamp(),%s)
               RETURNING id::text""",
            (team["id"], actor["id"], b"# Retry\n\nRecovered extraction."),
        ).fetchone()["id"]
    payload = {"workspaceId": team["id"], "revision": 0, "jobId": failed}
    assert owner.get("/api/pilot/admin").json()["deadLetters"] == 1
    assert editor.post("/api/pilot/admin/retry", json=payload).status_code == 403
    assert owner.post("/api/pilot/admin/retry", json=payload).is_success
    assert owner.post("/api/pilot/admin/retry", json=payload).status_code == 409
    assert process_one(Store(os.environ["STUDIO_PILOT_TEST_DSN"], role="studio_pilot_worker")) == "completed"
    assert owner.get(f"/api/pilot/jobs/{failed}").json()["job"]["result"]["name"] == "retry.md"
    assert editor.get(f"/api/pilot/jobs/{failed}").status_code == 403
    archive = fixture()
    room = archive["rooms"][0]
    room["documents"] = [extract_file("first.md", b"First document."), extract_file("second.md", b"Second document.")]
    request = {"actorId": actor["id"], "expected": 0, "operation": uuid.uuid4().hex, "archive": archive}
    assert owner.put("/api/pilot/workspace", json=request).json()["detail"] == "document_limit"
    room["documents"].pop()
    assert owner.put("/api/pilot/workspace", json=request).is_success
    result = owner.post("/api/pilot/documents/jobs/file", data={"brandId": "golden"},
                        files={"file": ("extra.md", b"Extra document.", "text/plain")})
    assert result.json()["detail"] == "document_limit"


def test_playbook_history_and_published_versions_round_trip_through_snapshot_import(lab):
    owner, _, _ = lab
    actor = account(owner)["actor"]
    source = new_workspace(owner, "Playbook Source")

    def put(archive, expected):
        return owner.put("/api/pilot/workspace", json={
            "actorId": actor["id"], "expected": expected, "operation": str(uuid.uuid4()), "archive": archive,
        })

    def current():
        state = owner.get("/api/pilot/workspace").json()
        return state["archive"], state["revision"]

    assert put(fixture(), 0).is_success
    archive, revision = current()
    v1 = playbook_config(version=1)
    archive["rooms"][0]["brand"]["playbookConfig"] = v1
    archive["rooms"][0]["playbookHistory"] = [v1]
    saved = put(archive, revision)
    assert saved.is_success, saved.text
    archive, revision = current()
    v1_stored = archive["rooms"][0]["playbookHistory"][0]
    v2 = playbook_config(version=2, name="Published second")
    archive["rooms"][0]["brand"]["playbookConfig"] = v2
    archive["rooms"][0]["playbookHistory"] = [v1_stored, v2]
    assert put(archive, revision).is_success
    archive, revision = current()
    archive["rooms"][0]["opportunities"] = [{
        "id": "pinned-deal", "buyerId": "B01", "brandId": "golden", "buyerVersion": 1,
        "playbookVersion": 2, "name": "Pinned rice", "events": [{
            "id": "pinned-event", "kind": "update", "date": "2026-12-16T00:00:00Z",
            "stage": "identified", "note": "Pinned opportunity", "requirements": "",
            "questions": "", "action": "Confirm needs", "timing": "", "gaps": ["needs"], "topics": [],
        }],
    }]
    assert put(archive, revision).is_success
    archive, revision = current()
    archive["rooms"][0]["brand"]["playbookConfig"] = archive["rooms"][0]["playbookHistory"][0]
    assert put(archive, revision).is_success
    archive, revision = current()
    assert archive["rooms"][0]["brand"]["playbookConfig"]["version"] == 1
    assert [item["version"] for item in archive["rooms"][0]["playbookHistory"]] == [1, 2]
    assert archive["rooms"][0]["opportunities"][0]["playbookVersion"] == 2
    published = owner.get("/api/pilot/audit?action=brand.playbook_published").json()["items"]
    rolled_back = owner.get("/api/pilot/audit?action=brand.playbook_rolled_back").json()["items"]
    assert len(published) == 2 and len(rolled_back) == 1

    exported = owner.post("/api/pilot/admin/export", json={
        "workspaceId": source["id"], "revision": revision,
    })
    assert exported.is_success, exported.text
    snapshot = exported.json()
    assert len(snapshot["rooms"][0]["playbookHistory"]) == 2
    assert snapshot["rooms"][0]["brand"]["playbookConfig"]["version"] == 1

    target = new_workspace(owner, "Playbook Restore")
    imported = owner.post("/api/pilot/admin/import", json={
        "workspaceId": target["id"], "revision": 0, "snapshot": snapshot,
    })
    assert imported.is_success, imported.text
    restored = owner.get("/api/pilot/workspace").json()["archive"]["rooms"][0]
    assert restored["brand"]["playbookConfig"]["version"] == 1
    assert restored["brand"]["playbookConfig"]["publishedBy"] == v1_stored["publishedBy"]
    assert restored["brand"]["playbookConfig"]["publishedAt"] == v1_stored["publishedAt"]
    assert [item["version"] for item in restored["playbookHistory"]] == [1, 2]
    assert restored["opportunities"][0]["playbookVersion"] == 2


def test_playbook_proposal_library_and_section_audit_round_trip(lab):
    owner, _, _ = lab
    actor = account(owner)["actor"]
    source = new_workspace(owner, "Playbook Proposal Source")

    def put(archive, expected):
        return owner.put("/api/pilot/workspace", json={
            "actorId": actor["id"], "expected": expected, "operation": str(uuid.uuid4()), "archive": archive,
        })

    def current():
        state = owner.get("/api/pilot/workspace").json()
        return state["archive"], state["revision"]

    assert put(fixture(), 0).is_success
    archive, revision = current()
    v1 = playbook_config(version=1, name="Proposal Base")
    archive["rooms"][0]["brand"]["playbookConfig"] = v1
    archive["rooms"][0]["playbookHistory"] = [v1]
    assert put(archive, revision).is_success
    archive, revision = current()

    library_config = playbook_config(base="saas", name="SaaS Starter")
    library_template = {
        "id": "library-template-1", "name": "SaaS Starter", "summary": library_config["summary"],
        "base": "saas", "visibleStages": library_config["visibleStages"],
        "stageLabels": library_config["stageLabels"], "stageGaps": library_config["stageGaps"],
        "gapQuestions": library_config["gapQuestions"], "gapActions": library_config["gapActions"],
        "cadence": library_config["cadence"], "templates": library_config["templates"],
        "createdBy": "forged", "createdAt": "forged",
    }
    archive["playbookLibrary"] = [library_template]
    assert put(archive, revision).is_success
    archive, revision = current()
    assert archive["playbookLibrary"][0]["createdBy"] == actor["id"]

    proposed = playbook_config(version=2, name="Proposal Next")
    proposed["stageGaps"]["identified"] = ["scope"]
    archive["rooms"][0]["playbookProposal"] = {
        "id": "proposal-db-1", "baseVersion": 1, "config": proposed,
        "authorId": "forged", "authorName": "Forged", "createdAt": "forged",
        "note": "Proposal note for owner review",
    }
    assert put(archive, revision).is_success
    archive, revision = current()
    submitted = owner.get("/api/pilot/audit?action=brand.playbook_proposal_submitted").json()["items"]
    assert len(submitted) == 1 and submitted[0]["metadata"]["proposalId"] == "proposal-db-1"
    assert "stageGaps" in submitted[0]["metadata"]["sections"]
    assert "Tighten qualification" not in json.dumps(submitted[0]["metadata"])
    assert "Proposal note" not in json.dumps(submitted[0]["metadata"])

    approve = json.loads(json.dumps(archive))
    pending = approve["rooms"][0].pop("playbookProposal")
    config = pending["config"]
    approve["rooms"][0]["brand"]["playbookConfig"] = config
    approve["rooms"][0]["playbookHistory"].append(config)
    assert put(approve, revision).is_success
    archive, revision = current()
    assert [item["version"] for item in archive["rooms"][0]["playbookHistory"]] == [1, 2]
    assert archive["rooms"][0]["brand"]["playbookConfig"]["publishedBy"] == actor["id"]
    approved = owner.get("/api/pilot/audit?action=brand.playbook_proposal_approved").json()["items"]
    assert len(approved) == 1 and approved[0]["metadata"]["proposalId"] == "proposal-db-1"

    exported = owner.post("/api/pilot/admin/export", json={
        "workspaceId": source["id"], "revision": revision,
    })
    assert exported.is_success, exported.text
    snapshot = exported.json()
    assert snapshot["playbookLibrary"][0]["name"] == "SaaS Starter"
    target = new_workspace(owner, "Playbook Library Restore")
    imported = owner.post("/api/pilot/admin/import", json={
        "workspaceId": target["id"], "revision": 0, "snapshot": snapshot,
    })
    assert imported.is_success, imported.text
    restored = owner.get("/api/pilot/workspace").json()["archive"]
    assert restored["playbookLibrary"][0]["name"] == "SaaS Starter"
    assert restored["rooms"][0]["brand"]["playbookConfig"]["version"] == 2
