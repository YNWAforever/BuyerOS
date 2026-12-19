"""Phase 8C version-bound approvals, revocation, comments and review notifications."""
import os
import uuid
from datetime import datetime, timezone

from fastapi.testclient import TestClient
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.documents import extract_file
from buyeros_api.studio_pilot.store import Store
from buyeros_api.studio_pilot.worker import daily_reviews
from test_studio_pilot_domain import fixture, working


ORIGIN = "http://127.0.0.1:55224"
HEADERS = {"Origin": ORIGIN, "X-Pilot-Request": "1"}


@pytest.fixture
def review_api(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.delenv("STUDIO_PILOT_WORKER", raising=False)
    with TestClient(create_app(), base_url=ORIGIN) as client:
        yield client, Store(dsn)


def register(client):
    body = {"name": "qa-" + uuid.uuid4().hex[:14], "passphrase": uuid.uuid4().hex, "role": "operator"}
    assert client.post("/api/pilot/register", json=body, headers=HEADERS).is_success
    return client.get("/api/pilot/workspace").json()


def save(client, actor, expected, archive):
    response = client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": actor["actor"]["id"], "expected": expected,
        "operation": str(uuid.uuid4()), "archive": archive,
    })
    assert response.is_success, response.text
    return response.json()["revision"]


def draft_archive():
    archive = working(fixture())
    room = archive["rooms"][0]
    document = extract_file("brief.md", b"# Scope\n\nDiscovery workshop and weekly review.\n")
    room["documents"] = [document]
    room["threads"][0]["sourceIds"] = [document["id"]]
    return archive, document


def test_approval_is_bound_to_draft_and_sources_and_revokes_on_change(review_api):
    owner_client, _ = review_api
    owner = register(owner_client)
    assert owner_client.post("/api/pilot/workspaces", json={"name": "Approval Team"}, headers=HEADERS).is_success
    archive, document = draft_archive()
    revision = save(owner_client, owner, 0, archive)

    initial = owner_client.get("/api/pilot/threads/thread-1/collaboration").json()
    assert initial["subjectKind"] == "draft" and initial["subjectId"] == "d1"
    assert initial["subjectVersion"] == 0 and initial["approvalValid"] is False
    approved = owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "subjectHash": initial["subjectHash"],
        "assignedActorId": None, "reviewState": "approved", "version": 0,
    })
    assert approved.is_success, approved.text
    approved = approved.json()
    assert approved["reviewState"] == "approved" and approved["approvalValid"] is True
    assert approved["approvedByName"] == owner["actor"]["name"]
    assert owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "assignedActorId": None, "reviewState": "approved", "version": 0,
    }).status_code == 409

    archive["rooms"][0]["threads"][0]["working"]["body"] += "\n\nManual wording change."
    archive["rooms"][0]["threads"][0]["working"]["needsReview"] = True
    revision = save(owner_client, owner, revision, archive)
    revoked = owner_client.get("/api/pilot/threads/thread-1/collaboration").json()
    assert revoked["reviewState"] == "in_review" and revoked["approvalValid"] is False
    assert any(item["action"] == "thread.approval_revoked" for item in revoked["activity"])

    approved = owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "subjectHash": revoked["subjectHash"],
        "assignedActorId": None, "reviewState": "approved", "version": revoked["version"],
    }).json()
    assert approved["approvalValid"] is True
    archive["rooms"][0]["documents"][0] = {
        **document, "version": 2,
        "chunks": [{"id": "c1", "heading": "Scope", "text": "Updated discovery workshop and weekly review."}],
    }
    save(owner_client, owner, revision, archive)
    source_revoked = owner_client.get("/api/pilot/threads/thread-1/collaboration").json()
    assert source_revoked["reviewState"] == "in_review" and source_revoked["approvalValid"] is False


def test_review_queue_mentions_resolved_comments_and_notification_badge(review_api):
    owner_client, store = review_api
    owner = register(owner_client)
    assert owner_client.post("/api/pilot/workspaces", json={"name": "Queue Team"}, headers=HEADERS).is_success
    archive, _ = draft_archive()
    revision = save(owner_client, owner, 0, archive)
    editor_client = TestClient(owner_client.app, base_url=ORIGIN)
    editor = register(editor_client)
    invite = owner_client.post("/api/pilot/workspaces/invitations", headers=HEADERS, json={
        "alias": editor["actor"]["name"], "role": "editor",
    }).json()
    assert editor_client.post("/api/pilot/workspaces/invitations/accept", headers=HEADERS,
                              json={"token": invite["token"]}).is_success

    assigned = owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "assignedActorId": editor["actor"]["id"], "reviewState": "in_review", "version": 0,
    }).json()
    assert editor_client.get("/api/pilot/notifications?unread=1").json()["items"][0]["kind"] == "assignment"
    comment = owner_client.post("/api/pilot/threads/thread-1/comments", headers=HEADERS,
                                json={"body": f"@{editor['actor']['name']} please confirm the wording.",
                                      "subjectHash": assigned["subjectHash"]}).json()["comment"]
    assert editor_client.get("/api/pilot/notifications?unread=1").json()["items"][0]["kind"] == "mention"
    resolved = owner_client.patch(f"/api/pilot/threads/thread-1/comments/{comment['id']}", headers=HEADERS,
                                  json={"resolved": True})
    assert resolved.is_success and resolved.json()["comment"]["resolved"] is True
    reopened = owner_client.patch(f"/api/pilot/threads/thread-1/comments/{comment['id']}", headers=HEADERS,
                                  json={"resolved": False})
    assert reopened.json()["comment"]["resolved"] is False

    assert owner_client.get("/api/pilot/reviews?mine=1").json()["items"] == []
    editor_queue = editor_client.get("/api/pilot/reviews?mine=1").json()["items"]
    assert len(editor_queue) == 1 and editor_queue[0]["assignedActorName"] == editor["actor"]["name"]
    digest = editor_client.get("/api/pilot/reviews/digest").json()
    assert digest["assigned"] == 1 and digest["inReview"] == 1 and digest["unread"] >= 1
    with store.connect() as conn:
        conn.execute(
            """UPDATE studio_pilot.thread_collaboration
               SET updated_at = clock_timestamp() - interval '3 days'
               WHERE thread_id = 'thread-1' AND assigned_actor_id = %s""", (editor["actor"]["id"],),
        )
    assert editor_client.get("/api/pilot/reviews?mine=1").json()["items"][0]["stalled"] is True
    assert editor_client.get("/api/pilot/reviews/digest").json()["stalled"] == 1
    day = datetime(2026, 12, 15, 1, tzinfo=timezone.utc)
    daily_reviews(store, day)
    assert daily_reviews(store, day) == 0
    assert [item["kind"] for item in editor_client.get("/api/pilot/notifications").json()["items"]].count("digest") == 1
    assert editor_client.post("/api/pilot/notifications/read", headers=HEADERS, json={"ids": []}).json()["updated"] >= 1
    assert editor_client.get("/api/pilot/notifications?unread=1").json()["items"] == []

    approved = owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "subjectHash": assigned["subjectHash"],
        "assignedActorId": editor["actor"]["id"], "reviewState": "approved", "version": assigned["version"],
    })
    assert approved.is_success and approved.json()["approvalValid"] is True
    archive["rooms"][0]["threads"][0]["working"]["subject"] = "Changed after approval"
    archive["rooms"][0]["threads"][0]["working"]["needsReview"] = True
    save(owner_client, owner, revision, archive)
    current = editor_client.get("/api/pilot/reviews?mine=1").json()["items"][0]
    assert current["reviewState"] == "in_review" and current["approvalValid"] is False
    assert editor_client.get("/api/pilot/notifications?unread=1").json()["items"][0]["kind"] == "approval_revoked"
    assert editor_client.get("/api/pilot/threads/thread-1/collaboration").json()["comments"][0]["outdated"]
    with store.connect() as conn:
        conn.execute("UPDATE studio_pilot.actors SET policy = %s WHERE id = %s",
                     ('{"deniedBrands":["golden"]}', editor["actor"]["id"]))
    assert editor_client.get("/api/pilot/notifications").json()["items"] == []
    assert editor_client.get("/api/pilot/reviews").json()["items"] == []
    assert editor_client.post("/api/pilot/notifications/read", headers=HEADERS, json={}).json()["updated"] == 0


def test_review_requires_seen_content_and_handoff_rechecks_locked_version(review_api):
    client, store = review_api
    actor = register(client)
    team = client.post("/api/pilot/workspaces", json={"name": "Review lab"}, headers=HEADERS).json()
    archive, document = draft_archive()
    thread = archive["rooms"][0]["threads"][0]
    thread["working"].update(
        subject="A question about Thai rice for Longdan",
        body="Hello Longdan team,\n\nI’m writing to ask about Thai rice.\n\n"
             "Who handles purchasing for this category on your team? Would a short product overview be useful?"
             "\n\nBest regards,\nGolden Resources",
    )
    revision = save(client, actor, 0, archive)
    path = "/api/pilot/threads/thread-1/"
    first = client.get(path + "collaboration").json()
    assert first["workspaceRevision"] == revision and first["reviewable"]
    approve = {"version": 0, "reviewState": "approved"}
    assert client.patch(path + "collaboration", headers=HEADERS, json=approve).status_code == 409
    approve["subjectHash"] = first["subjectHash"]
    document["chunks"][0]["text"] = "Replacement without a version bump."
    revision = save(client, actor, revision, archive)
    assert client.patch(path + "collaboration", headers=HEADERS, json=approve).status_code == 409
    assert client.post(path + "comments", headers=HEADERS, json={
        "body": "Outdated", "subjectHash": first["subjectHash"]}).status_code == 409
    second = client.get(path + "collaboration").json()
    assert any(item["action"] == "thread.document.updated" for item in second["activity"])
    approve["subjectHash"] = second["subjectHash"]
    assert client.patch(path + "collaboration", headers=HEADERS, json=approve).is_success
    handoff = {"version": 1, "subjectHash": second["subjectHash"]}
    assert client.post(path + "handoff", headers=HEADERS, json={**handoff, "version": 0}).status_code == 409
    assert client.post(path + "handoff", headers=HEADERS, json=handoff).json() == {
        key: thread["working"][key] for key in ("id", "version", "subject", "body")}
    with store.connect() as conn:
        conn.execute("UPDATE studio_pilot.thread_collaboration SET approved_hash = 'obsolete' WHERE workspace_id = %s",
                     (team["id"],))
    assert client.patch(path + "collaboration", headers=HEADERS, json={**approve, "version": 1}).status_code == 409
    with store.connect() as conn:
        assert conn.execute("SELECT review_state FROM studio_pilot.thread_collaboration WHERE workspace_id = %s",
                            (team["id"],)).fetchone()["review_state"] == "in_review"
    assert client.post(path + "handoff", headers=HEADERS, json=handoff).status_code == 409
    archive["rooms"][0]["documents"] = []
    save(client, actor, revision, archive)
    missing = client.get(path + "collaboration").json()
    assert not missing["reviewable"]
    assert client.patch(path + "collaboration", headers=HEADERS, json={
        "version": missing["version"], "subjectHash": missing["subjectHash"], "reviewState": "approved",
    }).status_code == 409


def test_approved_custom_draft_is_copyable_and_exported(review_api):
    client, _ = review_api
    actor = register(client)
    workspace = client.post("/api/pilot/workspaces", json={"name": "Custom copy team"}, headers=HEADERS).json()
    archive, _ = draft_archive()
    body = "A private edit that the team reviewed and approved for copying."
    archive["rooms"][0]["threads"][0]["working"].update(body=body, needsReview=True)
    revision = save(client, actor, 0, archive)
    path = "/api/pilot/threads/thread-1/"
    current = client.get(path + "collaboration").json()
    assert current["reviewable"] is True
    handoff = {"version": current["version"], "subjectHash": current["subjectHash"]}
    assert client.post(path + "handoff", headers=HEADERS, json=handoff).status_code == 409
    approved = client.patch(path + "collaboration", headers=HEADERS, json={
        "version": current["version"], "subjectHash": current["subjectHash"],
        "assignedActorId": None, "reviewState": "approved",
    })
    assert approved.is_success, approved.text
    assert approved.json()["approvalValid"] is True
    approved_state = client.get(path + "collaboration").json()
    copied = client.post(path + "handoff", headers=HEADERS, json={
        "version": approved_state["version"], "subjectHash": approved_state["subjectHash"],
    })
    assert copied.is_success, copied.text
    assert copied.json()["body"] == body
    exported = client.post("/api/pilot/admin/export", headers=HEADERS, json={
        "workspaceId": workspace["id"], "revision": revision,
    })
    assert exported.is_success, exported.text
    exported_thread = exported.json()["rooms"][0]["threads"][0]
    assert exported_thread["approvedDraft"]["body"] == body
