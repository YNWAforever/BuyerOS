"""Phase 22B: reuse drift, explicit target updates and cross-brand downstream impact."""
from copy import deepcopy
import uuid

from psycopg.types.json import Jsonb

from buyeros_api.studio_pilot.documents import approved_knowledge_documents
from test_studio_pilot_phase22 import (
    SOURCE_BRAND, SOURCE_ID, SOURCE_TEXT, TARGET_BRAND, TARGET_COPY, _impact_fixture,
    approve_import, now, put, target_room,
)
from test_studio_pilot_review_approval import HEADERS, review_api


UPDATED_TEXT = "Updated deliverables include a forecasting dashboard and weekly operating review."
QUESTION = "What deliverables are included in the brief?"


def source_entry(archive):
    room = next(room for room in archive["rooms"] if room["brand"]["id"] == SOURCE_BRAND)
    return next(entry for entry in room["knowledgeEntries"] if entry["id"] == SOURCE_ID)


def target_entry(archive):
    return next(entry for entry in target_room(archive)["knowledgeEntries"]
                if entry["id"] == TARGET_COPY)


def publish_source_update(client, owner, state):
    actor_id = owner["actor"]["id"]
    archive = deepcopy(state["archive"])
    entry = source_entry(archive)
    entry.update(status="in_review", version=2, body=UPDATED_TEXT,
                 approvedBy=None, approvedAt=None)
    saved = put(client, owner, state["revision"], archive)
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()

    archive = deepcopy(state["archive"])
    entry = source_entry(archive)
    entry.update(status="approved", version=3, approvedBy=actor_id, approvedAt=now())
    saved = put(client, owner, state["revision"], archive)
    assert saved.is_success, saved.text
    return client.get("/api/pilot/workspace").json()


def update_target_draft(archive, source):
    target = target_room(archive)
    entry = target_entry(archive)
    stamp = now()
    snapshot = {
        "sourceBrandId": entry["sourceBrandId"],
        "sourceBrandName": entry["sourceBrandName"],
        "sourceKnowledgeId": entry["sourceKnowledgeId"],
        "sourceKnowledgeVersion": entry["sourceKnowledgeVersion"],
        "importedAt": entry["importedAt"],
        "targetVersion": entry["version"],
        "replacedAt": stamp,
    }
    if entry.get("approvedBy"):
        snapshot["approvedBy"] = entry["approvedBy"]
    if entry.get("approvedAt"):
        snapshot["approvedAt"] = entry["approvedAt"]
    entry.update(
        role=source["role"], title=source["title"], body=source["body"],
        sensitive=source["sensitive"], sourceBrandName="Northstar Advisory",
        sourceKnowledgeVersion=source["version"],
        importedAt=stamp,
        sourceHistory=[snapshot], status="draft", version=entry["version"] + 1,
    )
    entry.pop("approvedBy", None)
    entry.pop("approvedAt", None)
    target["reviewDecisions"] = [
        *(target.get("reviewDecisions") or []),
        {
            "id": "review-drift-update", "itemKey": "reuse-drift-update",
            "kind": "knowledge", "action": "edited", "targetId": TARGET_COPY,
            "targetVersion": entry["version"], "date": now(), "actorId": entry["authorId"],
        },
    ]


def test_source_update_drifts_copy_and_explicit_target_update_keeps_history(review_api):
    client, _ = review_api
    owner, _, state, _ = _impact_fixture(client)
    actor_id = owner["actor"]["id"]
    initial_target = deepcopy(target_entry(state["archive"]))
    assert initial_target["version"] == 2 and initial_target["sourceKnowledgeVersion"] == 1
    assert initial_target.get("sourceHistory") is None

    archive = deepcopy(state["archive"])
    entry = source_entry(archive)
    entry.update(status="in_review", version=2, body=UPDATED_TEXT,
                 approvedBy=None, approvedAt=None)
    saved = put(client, owner, state["revision"], archive)
    assert saved.is_success, saved.text
    pending_state = client.get("/api/pilot/workspace").json()
    pending_impact = client.get("/api/pilot/knowledge-impact", params={
        "brandId": SOURCE_BRAND, "knowledgeId": SOURCE_ID,
    }).json()
    assert pending_impact["downstream"]["copies"][0]["drift"] == "source_pending"
    assert target_entry(pending_state["archive"])["status"] == "approved"
    assert target_entry(pending_state["archive"])["body"] == SOURCE_TEXT

    state = publish_source_update(client, owner, pending_state)
    source = source_entry(state["archive"])
    assert source["status"] == "approved" and source["version"] == 3
    assert source["body"] == UPDATED_TEXT
    unchanged = target_entry(state["archive"])
    assert unchanged["status"] == "approved" and unchanged["version"] == 2
    assert unchanged["sourceKnowledgeVersion"] == 1 and unchanged["body"] == SOURCE_TEXT

    impact = client.get("/api/pilot/knowledge-impact", params={
        "brandId": SOURCE_BRAND, "knowledgeId": SOURCE_ID,
    })
    assert impact.is_success, impact.text
    impact = impact.json()
    downstream = impact["downstream"]
    assert downstream["brandCount"] == 1 and downstream["copyCount"] == 1
    assert downstream["threadCount"] == 1 and downstream["certificateCount"] == 1
    copy = downstream["copies"][0]
    assert copy["brandId"] == TARGET_BRAND and copy["drift"] == "source_updated"
    assert copy["sourceKnowledgeVersion"] == 1
    assert copy["citations"]["threadCount"] == 1
    assert copy["citations"]["certificateCount"] == 1
    assert copy["citations"]["threads"][0]["title"] == "Northstar deliverables question"
    assert impact["reuseCopies"][0]["drift"] == "source_updated"
    assert impact["reuseCopies"][0]["citationCount"] == 1
    assert impact["reuseCopies"][0]["certificateCount"] == 1

    update = deepcopy(state["archive"])
    update_target_draft(update, source)
    saved = put(client, owner, state["revision"], update)
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    updated = target_entry(state["archive"])
    assert updated["status"] == "draft" and updated["version"] == 3
    assert updated["sourceKnowledgeVersion"] == 3
    assert updated["body"] == UPDATED_TEXT
    assert "approvedBy" not in updated and "approvedAt" not in updated
    assert len(updated["sourceHistory"]) == 1
    origin = updated["sourceHistory"][0]
    assert origin["sourceBrandName"] == "Northstar Advisory"
    assert origin["sourceKnowledgeVersion"] == 1
    assert origin["targetVersion"] == 2
    assert origin["approvedBy"] == initial_target["approvedBy"]
    assert origin["approvedAt"] == initial_target["approvedAt"]
    assert origin["replacedAt"] == updated["importedAt"]
    assert approved_knowledge_documents(target_room(state["archive"])["knowledgeEntries"]) == []

    stale = target_room(state["archive"])["threads"][0]
    assert stale["stage"] == "blocked" and stale["blockedBy"] == "stale"
    assert "plan" not in stale
    assert stale["log"][-1]["citations"][0]["docVersion"] == 2
    assert stale["log"][-1]["citations"][0]["excerpt"] == SOURCE_TEXT

    tampered = deepcopy(state["archive"])
    target_entry(tampered)["sourceHistory"][0]["sourceKnowledgeVersion"] = 9
    denied = put(client, owner, state["revision"], tampered)
    assert denied.status_code in (403, 422)
    assert denied.json()["detail"] == "knowledge_source_history_immutable"

    state = approve_import(client, owner, state)
    approved = target_entry(state["archive"])
    assert approved["status"] == "approved" and approved["version"] == 4
    assert approved["sourceKnowledgeVersion"] == 3
    assert approved["sourceHistory"] == updated["sourceHistory"]
    current_docs = approved_knowledge_documents(target_room(state["archive"])["knowledgeEntries"])
    assert len(current_docs) == 1 and current_docs[0]["version"] == 4
    assert current_docs[0]["chunks"][0]["text"] == UPDATED_TEXT
    assert target_room(state["archive"])["threads"][0]["log"][-1]["citations"][0]["excerpt"] == SOURCE_TEXT

    plan = client.post("/api/pilot/plan", headers=HEADERS, json={
        "actorId": actor_id, "brandId": TARGET_BRAND, "threadId": "thread-cite",
        "clientMessageId": str(uuid.uuid4()), "revision": state["revision"],
        "text": QUESTION, "lang": "en",
        "brief": {"product": "Revenue operations advisory", "market": "Singapore", "count": 1,
                  "email": False, "language": "en", "revision": 1, "concise": False},
        "source": False, "selected": [], "activeId": None, "mode": "simulation",
    })
    assert plan.is_success, plan.text
    answer = plan.json()["assistant"]["document"]
    assert answer["supported"] is True
    assert answer["citations"][0]["docVersion"] == 4
    assert answer["citations"][0]["excerpt"] == UPDATED_TEXT

    retired_source = deepcopy(state["archive"])
    source = source_entry(retired_source)
    source.update(status="expired", version=4, retiredAt=now(), retiredBy=actor_id)
    source_room = next(room for room in retired_source["rooms"]
                       if room["brand"]["id"] == SOURCE_BRAND)
    source_room["reviewDecisions"] = [
        *(source_room.get("reviewDecisions") or []),
        {
            "id": "review-retire-source", "itemKey": f"retired:{SOURCE_ID}:3",
            "kind": "knowledge", "action": "retired", "targetId": SOURCE_ID,
            "targetVersion": 4, "date": now(), "actorId": actor_id,
        },
    ]
    saved = put(client, owner, state["revision"], retired_source)
    assert saved.is_success, saved.text
    retired_state = client.get("/api/pilot/workspace").json()
    retired_impact = client.get("/api/pilot/knowledge-impact", params={
        "brandId": SOURCE_BRAND, "knowledgeId": SOURCE_ID,
    }).json()
    assert retired_impact["downstream"]["copies"][0]["drift"] == "source_retired"
    independent = target_entry(retired_state["archive"])
    assert independent["status"] == "approved" and independent["version"] == 4
    assert independent["sourceHistory"][0]["targetVersion"] == 2


def test_duplicate_active_reuse_is_blocked_and_downstream_respects_brand_visibility(review_api):
    client, store = review_api
    owner, workspace, state, _ = _impact_fixture(client)
    actor_id = owner["actor"]["id"]
    archive = deepcopy(state["archive"])
    new_copy = {
        "id": "knowledge-second-copy", "role": "offer", "title": "Northstar deliverables",
        "body": SOURCE_TEXT, "sensitive": False, "status": "draft", "version": 1,
        "authorId": actor_id, "reviewBy": "2099-01-01",
        "sourceBrandId": SOURCE_BRAND, "sourceBrandName": "Northstar Advisory",
        "sourceKnowledgeId": SOURCE_ID, "sourceKnowledgeVersion": 1, "importedAt": now(),
    }
    target_room(archive)["knowledgeEntries"].append(new_copy)
    denied = put(client, owner, state["revision"], archive)
    assert denied.status_code in (403, 422)
    assert denied.json()["detail"] == "knowledge_duplicate_import"

    visible = client.get("/api/pilot/knowledge-impact", params={
        "brandId": SOURCE_BRAND, "knowledgeId": SOURCE_ID,
    }).json()
    assert visible["downstream"]["copyCount"] == 1
    with store.connect() as conn:
        conn.execute(
            "UPDATE studio_pilot.actors SET policy = %s WHERE id = %s",
            (Jsonb({"deniedBrands": [TARGET_BRAND]}), actor_id),
        )
    hidden = client.get("/api/pilot/knowledge-impact", params={
        "brandId": SOURCE_BRAND, "knowledgeId": SOURCE_ID,
    })
    assert hidden.is_success, hidden.text
    hidden = hidden.json()
    assert hidden["downstream"]["copyCount"] == 0
    assert hidden["downstream"]["copies"] == []
    assert hidden["reuseCopies"] == []
