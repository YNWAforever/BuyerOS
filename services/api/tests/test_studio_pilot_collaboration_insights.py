"""Phase 8B shared-thread review, comments, onboarding health and analytics."""
import os
import uuid

from fastapi.testclient import TestClient
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.documents import extract_file
from buyeros_api.studio_pilot.insights import brand_insights
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_domain import fixture


ORIGIN = "http://127.0.0.1:55224"
HEADERS = {"Origin": ORIGIN, "X-Pilot-Request": "1"}


@pytest.fixture
def insight_api(monkeypatch):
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


def test_shared_thread_assignment_comments_review_and_viewer_permissions(insight_api):
    owner_client, _ = insight_api
    owner = register(owner_client)
    workspace = owner_client.post("/api/pilot/workspaces", json={"name": "Review Team"}, headers=HEADERS).json()
    archive = fixture()
    assert owner_client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": owner["actor"]["id"], "expected": 0, "operation": str(uuid.uuid4()), "archive": archive,
    }).is_success
    member_client = TestClient(owner_client.app, base_url=ORIGIN)
    member = register(member_client)
    invite = owner_client.post("/api/pilot/workspaces/invitations", headers=HEADERS, json={
        "alias": member["actor"]["name"], "role": "editor",
    }).json()
    assert member_client.post("/api/pilot/workspaces/invitations/accept", headers=HEADERS,
                              json={"token": invite["token"]}).is_success

    initial = owner_client.get("/api/pilot/threads/thread-1/collaboration")
    assert initial.is_success, initial.text
    assert initial.json()["reviewState"] == "draft" and initial.json()["version"] == 0
    assert initial.json()["comments"] == []

    assigned = owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "assignedActorId": member["actor"]["id"], "reviewState": "in_review", "version": 0,
    })
    assert assigned.is_success, assigned.text
    assert assigned.json()["assignedActorId"] == member["actor"]["id"]
    assert assigned.json()["assignedActorName"] == member["actor"]["name"]
    assert assigned.json()["version"] == 1

    comment = member_client.post("/api/pilot/threads/thread-1/comments", headers=HEADERS,
                                 json={"body": "Please confirm the pilot channel wording.",
                                       "subjectHash": assigned.json()["subjectHash"]})
    assert comment.status_code == 201, comment.text
    assert comment.json()["comment"]["actorName"] == member["actor"]["name"]
    assert member_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "assignedActorId": member["actor"]["id"], "reviewState": "approved", "version": 1,
        "subjectHash": assigned.json()["subjectHash"],
    }).json()["reviewState"] == "approved"
    assert owner_client.post("/api/pilot/threads/thread-1/handoff", headers=HEADERS, json={
        "version": 2, "subjectHash": assigned.json()["subjectHash"]}).status_code == 409
    assert owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "assignedActorId": member["actor"]["id"], "reviewState": "draft", "version": 1,
    }).status_code == 409
    invalid = owner_client.patch("/api/pilot/threads/thread-1/collaboration", headers=HEADERS, json={
        "assignedActorId": str(uuid.uuid4()), "reviewState": "in_review", "version": 2,
    })
    assert invalid.status_code == 422

    member_row = next(item for item in owner_client.get("/api/pilot/workspaces/members").json()["items"]
                      if item["actorId"] == member["actor"]["id"])
    demoted = owner_client.patch(f"/api/pilot/workspaces/members/{member_row['actorId']}", headers=HEADERS,
                                 json={"role": "viewer", "active": True, "version": member_row["version"]})
    assert demoted.is_success
    assert member_client.post("/api/pilot/threads/thread-1/comments", headers=HEADERS,
                              json={"body": "Viewer edit"}).status_code == 403
    review = member_client.get("/api/pilot/threads/thread-1/collaboration").json()
    assert not review["approvalValid"] and review["assignedActorId"] is None
    assert review["reviewState"] == "in_review"

    actions = [item["action"] for item in owner_client.get("/api/pilot/audit").json()["items"]]
    assert "thread.review" in actions and "thread.comment" in actions
    with insight_api[1].connect() as conn:
        conn.execute(
            "UPDATE studio_pilot.actors SET policy = %s WHERE id = %s",
            ('{"sourceRevoked":true}', member["actor"]["id"]),
        )
    assert member_client.get("/api/pilot/threads/thread-1/collaboration").status_code == 404
    other = TestClient(owner_client.app, base_url=ORIGIN)
    register(other)
    assert other.get("/api/pilot/threads/thread-1/collaboration").status_code == 403


def test_brand_insights_show_onboarding_health_and_workspace_impact(insight_api):
    client, _ = insight_api
    account = register(client)
    doc = extract_file("brief.md", b"# Scope\n\nDiscovery workshop and weekly review.\n")
    doc["role"] = "offer"
    doc["owner"] = "QA Owner"
    doc["reviewBy"] = "2020-01-01"
    other = extract_file("notes.md", b"# Notes\n\nUnused background notes.\n")
    archive = fixture()
    room = archive["rooms"][0]
    room["documents"] = [doc, other]
    cited = {
        "by": "assistant", "text": "Discovery workshop and weekly review.",
        "citations": [{
            "docId": doc["id"], "docName": "brief.md", "sourceType": "md", "docVersion": 1,
            "chunkId": doc["chunks"][0]["id"], "excerpt": doc["chunks"][0]["text"],
        }],
    }
    room["threads"][0]["log"].append(cited)
    pending = {**room["threads"][0], "id": "thread-pending", "stage": "document",
               "awaitingSource": True, "source": False, "log": [{"by": "user", "text": "Read the brief"}]}
    pending.pop("plan", None)
    room["threads"].append(pending)
    deal_id, event_id = str(uuid.uuid4()), str(uuid.uuid4())
    room["opportunities"] = [{
        "id": deal_id, "buyerId": "B01", "brandId": "golden", "buyerVersion": 1,
        "name": "Thai rice follow-up",
        "events": [{
            "id": event_id, "date": "2026-12-15T01:00:00.000Z", "kind": "update", "stage": "discovery",
            "note": "Buyer replied to the introduction.", "requirements": "Review samples",
            "questions": "", "action": "Share sample options", "timing": "This week",
            "gaps": ["scope"], "topics": [],
        }],
    }]
    room["followups"] = [{
        "id": str(uuid.uuid4()), "dealId": deal_id, "eventId": event_id,
        "dueDate": "2026-12-20", "status": "done", "date": "2026-12-15T02:00:00.000Z",
        "channel": "email", "result": "replied",
    }]
    saved = client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": account["actor"]["id"], "expected": 0, "operation": str(uuid.uuid4()), "archive": archive,
    })
    assert saved.is_success, saved.text
    insights = client.get("/api/pilot/insights/golden")
    assert insights.is_success, insights.text
    data = insights.json()
    assert data["documents"]["total"] == 2
    assert data["documents"]["uncited"] == ["notes.md"]
    assert data["documents"]["pendingSourceQuestions"] == 1
    assert data["documents"]["roles"] == {"offer": 1, "general": 1}
    assert data["documents"]["recommendedRoles"] == ["profile", "offer", "proof", "objection"]
    assert data["documents"]["uncitedByRole"] == {"general": 1}
    assert data["documents"]["dueReview"] == [{"name": "brief.md", "owner": "QA Owner", "reviewBy": "2020-01-01"}]
    assert data["metrics"]["citations"] == 1
    assert data["metrics"]["outreachLogged"] == 1
    assert data["metrics"]["buyerReplies"] == 1 and data["metrics"]["replyRate"] == 100
    assert data["metrics"]["opportunities"] == 1
    assert any(step["key"] == "documents" and step["done"] for step in data["steps"])

    replaced = client.post(
        "/api/pilot/documents/replace-file", headers=HEADERS,
        data={"brandId": "golden", "documentId": doc["id"]},
        files={"file": ("brief.md", b"# Scope\n\nUpdated discovery workshop.\n", "text/markdown")},
    )
    assert replaced.is_success
    assert replaced.json()["document"]["role"] == "offer"
    assert replaced.json()["document"]["owner"] == "QA Owner"
    assert replaced.json()["document"]["reviewBy"] == "2020-01-01"
    current = client.get("/api/pilot/workspace").json()
    current["archive"]["rooms"][0]["documents"][0] = replaced.json()["document"]
    assert client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": account["actor"]["id"], "expected": current["revision"],
        "operation": str(uuid.uuid4()), "archive": current["archive"],
    }).is_success
    updated = client.get("/api/pilot/insights/golden").json()
    assert updated["documents"]["revisioned"] == 1


def test_phase11_knowledge_backlog_and_simulation_attribution_are_category_only():
    room = {
        "threads": [{
            "stage": "document",
            "log": [{"by": "user", "text": "Which customer case studies prove measurable results?"}],
            "plan": {"assistant": {"document": {"supported": False}}},
        }, {
            "id": "reply-objection", "stage": "report",
            "log": [{"by": "user", "text": "The fee is too expensive."}],
            "plan": {"assistant": {"reply": {"signals": ["expensive"]}}},
        }],
        "opportunities": [{"id": "deal-1", "events": [{"kind": "update", "stage": "discovery", "topics": ["scope"]}]}],
        "documents": [{"id": "d1", "name": "brief.md", "role": "offer", "owner": "A",
                       "reviewBy": "2020-01-01"}],
        "followups": [
            {"id": "out-1", "dealId": "deal-1", "status": "done", "channel": "email", "result": "sent",
             "simulation": True, "approvalDigest": "a" * 64},
            {"id": "reply-1", "dealId": "deal-1", "status": "done", "channel": "email", "result": "replied",
             "replyToOutreachId": "out-1"},
        ],
    }
    result = brand_insights(room, {
        "id": "northstar", "name": "Northstar", "market": "UK", "positioning": "Advisory",
        "product": "Advisory", "criteria": "COOs", "tone": "Direct", "approvedClaims": "Weekly cadence",
        "glossary": "Cadence = 節奏", "playbook": "services",
    }, 1)
    assert result["documents"]["knowledgeGaps"] == [
        {"role": "objection", "count": 1, "state": "missing_role"},
        {"role": "proof", "count": 1, "state": "missing_role"},
    ]
    assert result["documents"]["dueReview"] == [{"name": "brief.md", "owner": "A", "reviewBy": "2020-01-01"}]
    assert result["metrics"]["simulatedOutreach"] == 1
    assert result["metrics"]["attributedSimulationReplies"] == 1
    assert result["scorecard"]["firstValueEvidence"] is False
    assert result["scorecard"]["knowledgeGaps"] == 2
    assert result["metrics"]["outcomeLearning"]["minimumSample"] == 3
    assert result["metrics"]["outcomeLearning"]["associationOnly"] is True
    assert result["metrics"]["outcomeLearning"]["topics"] == [
        {"topic": "scope", "sample": 1, "replies": 1, "replyRate": 100, "eligible": False},
    ]
    assert "customer case studies" not in str(result)
    assert "too expensive" not in str(result)
