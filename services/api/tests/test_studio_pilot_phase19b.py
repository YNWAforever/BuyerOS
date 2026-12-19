"""Phase 19B: append-only knowledge review decisions."""
from copy import deepcopy
from uuid import uuid4

from fastapi import HTTPException
import pytest

from buyeros_api.studio_pilot.domain import read_view, validate_change
from buyeros_api.studio_pilot.knowledge_lifecycle import knowledge_lifecycle
from test_studio_pilot_domain import fixture, viewer, writer
from test_studio_pilot_governance import TEAM, join, team
from test_studio_pilot_review_approval import HEADERS, review_api, save


def decision(key="review-one", **overrides):
    return {
        "id": key, "itemKey": "doc-1234abcd", "kind": "document", "action": "assigned",
        "assignedActorId": "reviewer-1", "reason": "Assigned for review",
        "date": "2026-12-16T01:00:00Z", "actorId": "sam",
        **overrides,
    }


def test_review_decisions_are_append_only_and_reject_rewrites_or_deletes():
    stored = validate_change(writer, None, fixture())
    first = deepcopy(stored)
    first["rooms"][0]["reviewDecisions"] = [decision()]
    saved = validate_change(writer, stored, first)
    assert saved["rooms"][0]["reviewDecisions"][0]["action"] == "assigned"

    second = deepcopy(saved)
    second["rooms"][0]["reviewDecisions"].append(decision(
        "review-two", action="resolved", assignedActorId=None, reason="Reviewed and resolved",
    ))
    saved2 = validate_change(writer, saved, second)
    assert [item["action"] for item in saved2["rooms"][0]["reviewDecisions"]] == ["assigned", "resolved"]
    reordered = deepcopy(saved2)
    reordered["rooms"][0]["reviewDecisions"].reverse()
    with pytest.raises(HTTPException, match="review_decision_history_immutable"):
        validate_change(writer, saved2, reordered)

    rewritten = deepcopy(saved2)
    rewritten["rooms"][0]["reviewDecisions"][0]["reason"] = "Changed history"
    try:
        validate_change(writer, saved2, rewritten)
        raise AssertionError("rewrite accepted")
    except HTTPException as error:
        assert error.detail == "review_decision_history_immutable"

    deleted = deepcopy(saved2)
    deleted["rooms"][0]["reviewDecisions"] = deleted["rooms"][0]["reviewDecisions"][1:]
    try:
        validate_change(writer, saved2, deleted)
        raise AssertionError("delete accepted")
    except HTTPException as error:
        assert error.detail == "review_decision_history_immutable"

    viewer_change = deepcopy(saved)
    viewer_change["rooms"][0]["reviewDecisions"].append(decision("review-three", action="resolved",
                                                                 assignedActorId=None))
    try:
        validate_change(viewer, saved, viewer_change)
        raise AssertionError("viewer write accepted")
    except HTTPException as error:
        assert error.detail == "review_decision_access"


def put(client, actor, revision, archive):
    return client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": actor["id"], "operation": str(uuid4()), "expected": revision, "archive": archive,
    })


def test_answer_remains_current_on_reload_until_it_is_changed_or_reopened():
    archive = fixture()
    room = archive["rooms"][0]
    entry = {"id": "proposal", "status": "approved", "title": "Terms", "body": "Weekly review.",
             "version": 2, "reviewBy": "2099-01-01"}
    room["knowledgeEntries"] = [entry]
    room["threads"][0]["plan"] = {"assistant": {
        "versions": {}, "emails": [], "document": {"citation": {
            "docId": "knowledge:proposal", "docVersion": 2, "chunkId": "approved", "excerpt": "Weekly review.",
        }},
    }}
    assert "plan" in read_view(writer, archive)["rooms"][0]["threads"][0]
    assert not knowledge_lifecycle(room, room["brand"])["sourceChanges"]
    for status, state in (("approved", "updated"), ("in_review", "removed")):
        entry.update(status=status, version=3)
        assert read_view(writer, archive)["rooms"][0]["threads"][0]["blockedBy"] == "stale"
        assert knowledge_lifecycle(room, room["brand"])["sourceChanges"][0]["state"] == state


def test_assignment_validates_members_and_snapshot_retains_history_without_private_chat(review_api):
    client, _ = review_api
    owner, workspace, archive = team(client)
    actor = owner["actor"]
    _, member = join(client)
    room = archive["rooms"][0]
    record = decision(actorId=member["id"], date="2000-01-01T00:00:00Z")
    room["reviewDecisions"] = [record]
    denied = put(client, actor, 1, archive)
    assert denied.status_code == 422 and denied.json()["detail"] == "invalid_assignee"
    record["assignedActorId"] = member["id"]
    room["knowledgeEntries"] = [{
        "id": "proposal", "status": "in_review", "title": "Proposal", "body": "Initial review",
        "version": 1, "authorId": member["id"], "suggestedFrom": "thread-1", "role": "general",
    }]
    saved = put(client, actor, 1, archive)
    assert saved.is_success, saved.text
    current = client.get("/api/pilot/workspace").json()["archive"]
    room = current["rooms"][0]
    stamped = room["reviewDecisions"][0]
    assert stamped["actorId"] == actor["id"] and stamped["date"] != record["date"]
    assert saved.json()["reviewStamps"]["golden/decision/review-one"] == stamped["date"]
    assert room["knowledgeEntries"][0]["authorId"] == actor["id"]
    assert client.patch(TEAM + "/members/" + member["id"], headers=HEADERS,
                        json={"version": 1, "active": False, "role": "editor"}).is_success
    room["reviewDecisions"].append(decision("assignment2", assignedActorId=member["id"]))
    assert put(client, actor, 2, current).status_code == 422
    room["reviewDecisions"][-1].pop("assignedActorId")
    save(client, owner, 2, current)
    snapshot = client.post("/api/pilot/admin/export", headers=HEADERS, json={
        "workspaceId": workspace["id"], "revision": 3,
    }).json()
    target = client.post(TEAM, headers=HEADERS, json={"name": "History target"}).json()
    imported = client.post("/api/pilot/admin/import", headers=HEADERS, json={
        "workspaceId": target["id"], "revision": 0, "snapshot": snapshot,
    })
    assert imported.is_success, imported.text
    restored = client.get("/api/pilot/workspace").json()["archive"]["rooms"][0]
    assert restored["reviewDecisions"] == snapshot["rooms"][0]["reviewDecisions"]
    assert restored["threads"] == [] and "suggestedFrom" not in restored["knowledgeEntries"][0]


def test_knowledge_approval_uses_session_and_previously_reviewed_wording(review_api):
    client, _ = review_api
    owner, _, archive = team(client, approvalPolicy="separate_reviewer")
    editor, member = join(client)
    entry = {"id": "answer", "role": "offer", "title": "Terms", "body": "Payment terms",
             "authorId": member["id"], "status": "in_review", "sensitive": True, "version": 1}
    room = archive["rooms"][0]
    room["knowledgeEntries"] = [entry]
    save(client, owner, 1, archive)
    entry.update(status="approved", version=2, approvedBy=member["id"], approvedAt="2020-01-01T00:00:00Z")
    room["reviewDecisions"] = [decision(action="approved", kind="knowledge", targetId="answer",
                                        targetVersion=2, assignedActorId=None)]
    spoof = put(client, owner["actor"], 2, archive)
    assert spoof.status_code == 403 and spoof.json()["detail"] == "separate_reviewer_required"
    entry["body"] = "Different terms"
    assert put(editor, member, 2, archive).status_code == 403
    entry.update(body="Payment terms", approvedBy=owner["actor"]["id"])
    approved = put(editor, member, 2, archive)
    assert approved.is_success, approved.text
    room = client.get("/api/pilot/workspace").json()["archive"]["rooms"][0]
    assert room["knowledgeEntries"][0]["approvedBy"] == member["id"]
    assert room["knowledgeEntries"][0]["authorId"] == owner["actor"]["id"]
    assert room["reviewDecisions"][0]["actorId"] == member["id"]
