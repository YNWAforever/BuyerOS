"""Phase 8A shared workspace, RBAC, invitation, audit and job foundation."""
import os
import uuid

from fastapi.testclient import TestClient
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_domain import fixture, working


ORIGIN = "http://127.0.0.1:55224"
HEADERS = {"Origin": ORIGIN, "X-Pilot-Request": "1"}


@pytest.fixture
def workspace_api(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    store = Store(dsn)
    with TestClient(create_app(), base_url=ORIGIN) as client:
        yield client, store, dsn


def account(client, *, role="operator"):
    credentials = {
        "name": "qa-" + uuid.uuid4().hex[:14],
        "passphrase": uuid.uuid4().hex,
        "role": role,
    }
    assert client.post("/api/pilot/register", json=credentials, headers=HEADERS).is_success
    return client.get("/api/pilot/workspace").json()


def new_workspace(client, name="Acme Revenue Team"):
    response = client.post("/api/pilot/workspaces", json={"name": name}, headers=HEADERS)
    assert response.is_success, response.text
    return response.json()


def test_shared_workspace_invitation_rbac_audit_and_tenant_isolation(workspace_api):
    owner_client, store, dsn = workspace_api
    owner = account(owner_client)
    created = new_workspace(owner_client)
    workspace_id = created["id"]
    owner_state = owner_client.get("/api/pilot/workspace").json()
    assert owner_state["workspaceId"] == workspace_id
    assert owner_state["workspaceName"] == "Acme Revenue Team"
    assert owner_state["actor"]["workspaceRole"] == "owner"
    assert any(item["id"] == workspace_id and item["current"] for item in owner_state["workspaces"])

    owner_archive = working(fixture())
    saved = owner_client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": owner["actor"]["id"], "expected": 0, "operation": str(uuid.uuid4()),
        "archive": owner_archive,
    })
    assert saved.is_success and saved.json() == {"revision": 1}

    member_client = TestClient(owner_client.app, base_url=ORIGIN)
    member = account(member_client)
    invitation = owner_client.post("/api/pilot/workspaces/invitations", headers=HEADERS, json={
        "alias": member["actor"]["name"], "role": "editor",
    })
    assert invitation.is_success, invitation.text
    token = invitation.json()["token"]

    accepted = member_client.post("/api/pilot/workspaces/invitations/accept", headers=HEADERS, json={"token": token})
    assert accepted.is_success, accepted.text
    member_state = member_client.get("/api/pilot/workspace").json()
    assert member_state["workspaceId"] == workspace_id
    assert member_state["actor"]["workspaceRole"] == "editor"
    assert member_state["revision"] == 1 and member_state["archive"]["rooms"][0]["brand"]["name"] == "Golden Resources"

    # Editors can edit the shared archive but cannot administer its members.
    member_archive = member_state["archive"]
    member_archive["rooms"][0]["brand"]["tone"] = "Shared team tone"
    saved_member = member_client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": member["actor"]["id"], "expected": 1, "operation": str(uuid.uuid4()),
        "archive": member_archive,
    })
    assert saved_member.is_success, saved_member.text
    assert member_client.patch(
        f"/api/pilot/workspaces/members/{member['actor']['id']}",
        headers=HEADERS, json={"role": "viewer", "active": True, "version": 1},
    ).status_code == 403
    assert member_client.get("/api/pilot/audit").status_code == 403

    target = next(item for item in owner_client.get("/api/pilot/workspaces/members").json()["items"]
                  if item["actorId"] == member["actor"]["id"])
    demoted = owner_client.patch(
        f"/api/pilot/workspaces/members/{target['actorId']}",
        headers=HEADERS, json={"role": "viewer", "active": True, "version": target["version"]},
    )
    assert demoted.is_success and demoted.json()["role"] == "viewer"
    member_archive["rooms"][0]["brand"]["tone"] = "Viewer forbidden edit"
    assert member_client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": member["actor"]["id"], "expected": 2, "operation": str(uuid.uuid4()),
        "archive": member_archive,
    }).status_code == 403

    owners = [item for item in owner_client.get("/api/pilot/workspaces/members").json()["items"]
              if item["active"] and item["role"] == "owner"]
    assert len(owners) == 1
    assert owner_client.patch(
        f"/api/pilot/workspaces/members/{owners[0]['actorId']}",
        headers=HEADERS, json={"role": "editor", "active": True, "version": owners[0]["version"]},
    ).status_code == 422

    second_client = TestClient(owner_client.app, base_url=ORIGIN)
    second = account(second_client)
    other_workspace = new_workspace(second_client, "Other Tenant")
    assert second_client.post("/api/pilot/workspaces/switch", headers=HEADERS,
                              json={"workspaceId": workspace_id}).status_code == 404
    assert other_workspace["id"] != workspace_id
    assert second_client.get("/api/pilot/workspace").json()["workspaceId"] == other_workspace["id"]

    audit = owner_client.get("/api/pilot/audit").json()["items"]
    actions = {item["action"] for item in audit}
    assert {"workspace.created", "invitation.created", "invitation.accepted", "member.updated"} <= actions
    assert all("token" not in str(item).lower() for item in audit)


def test_workspace_documents_jobs_audit_and_switching(workspace_api):
    client, _, _ = workspace_api
    state = account(client)
    created = new_workspace(client, "Document Team")
    workspace_id = created["id"]
    upload = client.post(
        "/api/pilot/documents/extract-file", headers=HEADERS,
        data={"brandId": "golden"},
        files={"file": ("brief.md", b"# Scope\n\nDiscovery workshop for sales teams.\n", "text/markdown")},
    )
    assert upload.is_success, upload.text
    document = upload.json()["document"]
    archive = working(fixture())
    archive["rooms"][0]["documents"] = [document]
    assert client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": state["actor"]["id"], "expected": 0, "operation": str(uuid.uuid4()), "archive": archive,
    }).is_success
    replaced = client.post(
        "/api/pilot/documents/replace-file", headers=HEADERS,
        data={"brandId": "golden", "documentId": document["id"]},
        files={"file": ("brief.md", b"# Scope\n\nDiscovery workshop and pipeline review.\n", "text/markdown")},
    )
    assert replaced.is_success and replaced.json()["document"]["version"] == 2
    current = client.get("/api/pilot/workspace").json()
    current["archive"]["rooms"][0]["documents"] = [replaced.json()["document"]]
    assert client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": state["actor"]["id"], "expected": current["revision"], "operation": str(uuid.uuid4()),
        "archive": current["archive"],
    }).is_success

    jobs = client.get("/api/pilot/jobs").json()["items"]
    assert {job["kind"] for job in jobs} == {"document.extract", "document.replace"}
    assert all(job["status"] == "completed" for job in jobs)
    actions = [item["action"] for item in client.get("/api/pilot/audit").json()["items"]]
    assert "document.added" in actions and "document.updated" in actions

    assert client.post("/api/pilot/workspaces/switch", headers=HEADERS,
                       json={"workspaceId": None}).is_success
    personal = client.get("/api/pilot/workspace").json()
    assert personal["workspaceId"] is None and personal["workspaceName"] == "Personal workspace"
    assert personal["archive"] is None
    assert client.post("/api/pilot/workspaces/switch", headers=HEADERS,
                       json={"workspaceId": workspace_id}).is_success
    restored = client.get("/api/pilot/workspace").json()
    assert restored["workspaceId"] == workspace_id
    assert restored["archive"]["rooms"][0]["documents"][0]["version"] == 2
