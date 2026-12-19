"""Phase 22A: cross-brand knowledge reuse, impact previews and safe retirement."""
from copy import deepcopy
from datetime import datetime, timezone
import uuid

from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb

from buyeros_api.studio_pilot.collaboration import fingerprint
from buyeros_api.studio_pilot.documents import approved_knowledge_documents
from test_studio_pilot_governance import team
from test_studio_pilot_review_approval import HEADERS, ORIGIN, register, review_api, save


SOURCE_BRAND = "brand-2201-0001"
TARGET_BRAND = "brand-2201-0002"
SOURCE_ID = "knowledge-northstar-deliverables"
SOURCE_TEXT = "Deliverables include a forecast model and weekly operating cadence."
TARGET_COPY = "knowledge-promoted-deliverables"
SUCCESSOR_ID = "knowledge-harbour-operating-review"


def now():
    return datetime.now(timezone.utc).isoformat()


def brand(brand_id, name, product, *, signature):
    return {
        "id": brand_id, "name": name, "project": "Singapore · Advisory", "market": "Singapore",
        "product": product, "positioning": f"{product} for B2B revenue teams",
        "criteria": "B2B sales and revenue leaders", "tone": "Direct and practical",
        "exclusions": "", "playbook": "services", "signature": signature,
        "defaultLanguage": "en", "bannedPhrases": "guarantee", "approvedClaims": "",
        "approvalPolicy": "author_allowed", "requireSecondApproval": False,
        "aiModel": "mimo-v2.6-flash", "aiBudgetUsd": 0,
    }


def room_for(value):
    return {
        "brand": value, "enabled": True, "memories": [], "threads": [], "drafts": [], "saved": [],
        "manual": [], "documents": [], "opportunities": [], "knowledgeEntries": [],
    }


def source_entry(actor_id, **overrides):
    entry = {
        "id": SOURCE_ID, "role": "offer", "title": "Northstar deliverables",
        "body": SOURCE_TEXT, "owner": "Northstar Advisory Team", "sensitive": False,
        "status": "approved", "version": 1, "authorId": actor_id, "approvedBy": actor_id,
        "approvedAt": now(), "reviewBy": "2099-01-01",
    }
    entry.update(overrides)
    return entry


def archive_with_two_brands(client):
    owner, workspace, archive = team(client)
    actor_id = owner["actor"]["id"]
    golden = deepcopy(archive["rooms"][0])
    for field in ("documents", "knowledgeEntries", "threads", "manual", "drafts", "saved",
                  "opportunities", "followups", "cadenceEvents", "reviewDecisions",
                  "buyerNotes", "buyerContacts", "mailboxItems", "memories", "playbookHistory"):
        golden[field] = []
    golden.pop("fresh", None)
    golden.pop("active", None)
    golden.pop("playbookProposal", None)
    golden.pop("playbookConfig", None)
    northstar = room_for(brand(SOURCE_BRAND, "Northstar Advisory", "Sales operations advisory",
                               signature="Northstar Advisory Team"))
    northstar["knowledgeEntries"] = [
        source_entry(actor_id),
        {
            "id": "knowledge-northstar-in-review", "role": "offer",
            "title": "Northstar draft deliverables", "body": "Not approved yet.",
            "sensitive": False, "status": "in_review", "version": 1, "authorId": actor_id,
            "reviewBy": "2099-01-01",
        },
    ]
    target = room_for(brand(TARGET_BRAND, "Harbour Advisory", "Revenue operations advisory",
                            signature="Harbour Advisory Team"))
    archive = {"version": 1, "current": TARGET_BRAND, "lang": "en",
               "rooms": [golden, northstar, target]}
    save(client, owner, 1, archive)
    return owner, workspace, client.get("/api/pilot/workspace").json()


def put(client, owner, expected, archive):
    return client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": owner["actor"]["id"], "expected": expected,
        "operation": str(uuid.uuid4()), "archive": archive,
    })


def imported_entry(actor_id, **overrides):
    entry = {
        "id": TARGET_COPY, "role": "offer", "title": "Northstar deliverables",
        "body": SOURCE_TEXT, "sensitive": False, "status": "draft", "version": 1,
        "authorId": actor_id, "reviewBy": "2099-01-01",
        "sourceBrandId": SOURCE_BRAND, "sourceBrandName": "Northstar Advisory",
        "sourceKnowledgeId": SOURCE_ID, "sourceKnowledgeVersion": 1, "importedAt": now(),
    }
    entry.update(overrides)
    return entry


def target_room(archive):
    return next(room for room in archive["rooms"] if room["brand"]["id"] == TARGET_BRAND)


def add_import(owner, state, entry=None):
    archive = deepcopy(state["archive"])
    target_room(archive)["knowledgeEntries"] = [
        entry or imported_entry(owner["actor"]["id"]),
    ]
    return archive


def approve_import(client, owner, state, entry_id=TARGET_COPY):
    archive = deepcopy(state["archive"])
    target = target_room(archive)
    entry = next(item for item in target["knowledgeEntries"] if item["id"] == entry_id)
    prior_version = entry["version"]
    entry.update(status="approved", version=prior_version + 1,
                 approvedBy=owner["actor"]["id"])
    target["reviewDecisions"] = [
        *(target.get("reviewDecisions") or []),
        {
            "id": f"review-approve-{uuid.uuid4().hex[:8]}",
            "itemKey": f"reuse:{entry_id}:{prior_version}", "kind": "knowledge",
            "action": "approved", "targetId": entry_id, "targetVersion": entry["version"],
            "date": now(), "actorId": owner["actor"]["id"],
        },
    ]
    response = put(client, owner, state["revision"], archive)
    assert response.is_success, response.text
    return client.get("/api/pilot/workspace").json()


def test_cross_brand_import_requires_target_draft_review_and_retires_without_losing_history(review_api):
    client, _ = review_api
    owner, _, state = archive_with_two_brands(client)
    actor_id = owner["actor"]["id"]
    revision = state["revision"]
    base = add_import(owner, state)

    for change, code in (
        ({"status": "approved", "approvedBy": actor_id, "approvedAt": now()},
         "knowledge_import_review_required"),
        ({"sourceKnowledgeVersion": 99}, "knowledge_source_changed"),
        ({"sourceBrandId": "brand-2201-9999"}, "knowledge_source_access"),
        ({"sourceBrandId": TARGET_BRAND, "sourceBrandName": "Harbour Advisory"},
         "knowledge_source_self"),
        ({"sourceBrandName": "Golden Resources"}, "knowledge_source_brand"),
        ({"role": "proof"}, "knowledge_source_copy"),
        ({"sensitive": True}, "knowledge_source_copy"),
        ({"title": "Altered target title"}, "knowledge_source_copy"),
        ({"importedAt": None}, "knowledge_source_required"),
    ):
        broken = deepcopy(base)
        target_room(broken)["knowledgeEntries"][0].update(change)
        response = put(client, owner, revision, broken)
        assert response.status_code in (403, 422), (change, response.text)
        assert response.json()["detail"] == code

    duplicate = deepcopy(base)
    target_room(duplicate)["knowledgeEntries"].append(
        imported_entry(actor_id, id="knowledge-promoted-duplicate"))
    denied_duplicate = put(client, owner, revision, duplicate)
    assert denied_duplicate.status_code in (403, 422)
    assert denied_duplicate.json()["detail"] == "knowledge_duplicate_import"

    same_save = deepcopy(base)
    target_entry = target_room(same_save)["knowledgeEntries"][0]
    target_entry.update(
        sourceKnowledgeId="knowledge-northstar-in-review", sourceKnowledgeVersion=2,
        title="Northstar draft deliverables", body="Not approved yet.",
    )
    source = next(room for room in same_save["rooms"] if room["brand"]["id"] == SOURCE_BRAND)
    review_entry = next(item for item in source["knowledgeEntries"]
                        if item["id"] == "knowledge-northstar-in-review")
    review_entry.update(status="approved", version=2, approvedBy=actor_id, approvedAt=now())
    denied_same_save = put(client, owner, revision, same_save)
    assert denied_same_save.status_code in (403, 422)
    assert denied_same_save.json()["detail"] == "knowledge_source_changed"

    saved = put(client, owner, revision, base)
    assert saved.is_success, saved.text
    revision = saved.json()["revision"]
    state = client.get("/api/pilot/workspace").json()
    target = target_room(state["archive"])
    entry = target["knowledgeEntries"][0]
    assert entry["status"] == "draft"
    assert "owner" not in entry
    assert entry["sourceBrandId"] == SOURCE_BRAND
    assert entry["sourceBrandName"] == "Northstar Advisory"

    mutated = deepcopy(state["archive"])
    target_room(mutated)["knowledgeEntries"][0]["sourceKnowledgeId"] = "knowledge-other"
    denied = put(client, owner, revision, mutated)
    assert denied.status_code in (403, 422)
    assert denied.json()["detail"] == "knowledge_provenance_immutable"

    state = approve_import(client, owner, state)
    revision = state["revision"]
    entry = next(item for item in target_room(state["archive"])["knowledgeEntries"]
                 if item["id"] == TARGET_COPY)
    assert entry["status"] == "approved" and entry["version"] == 2
    assert entry["sourceBrandId"] == SOURCE_BRAND and entry["sourceKnowledgeVersion"] == 1
    assert entry["authorId"] == actor_id and entry["approvedBy"] == actor_id

    retired = deepcopy(state["archive"])
    target = target_room(retired)
    entry = next(item for item in target["knowledgeEntries"] if item["id"] == TARGET_COPY)
    entry.update(status="expired", version=3, retiredAt=now(), retiredBy=actor_id)
    target["reviewDecisions"].append({
        "id": "review-retire-import", "itemKey": f"retired:{TARGET_COPY}:2",
        "kind": "knowledge", "action": "retired", "targetId": TARGET_COPY,
        "targetVersion": 3, "date": now(), "actorId": actor_id,
    })
    saved = put(client, owner, revision, retired)
    assert saved.is_success, saved.text
    revision = saved.json()["revision"]
    state = client.get("/api/pilot/workspace").json()
    target = target_room(state["archive"])
    entry = next(item for item in target["knowledgeEntries"] if item["id"] == TARGET_COPY)
    assert entry["status"] == "expired" and entry["version"] == 3
    assert entry["retiredBy"] == actor_id and entry.get("retiredAt")
    assert entry["approvedBy"] == actor_id and entry.get("approvedAt")
    assert entry["sourceBrandId"] == SOURCE_BRAND and entry["sourceKnowledgeVersion"] == 1
    assert approved_knowledge_documents(target["knowledgeEntries"]) == []

    reopened = deepcopy(state["archive"])
    entry = next(item for item in target_room(reopened)["knowledgeEntries"]
                 if item["id"] == TARGET_COPY)
    entry.update(status="draft", version=4, approvedBy=None, approvedAt=None)
    denied_reopen = put(client, owner, revision, reopened)
    assert denied_reopen.status_code in (403, 422)
    assert denied_reopen.json()["detail"] == "invalid_knowledge_retirement"


def test_import_edit_preserves_provenance_and_retirement_requires_approved_same_brand_successor(review_api):
    client, _ = review_api
    owner, _, state = archive_with_two_brands(client)
    actor_id = owner["actor"]["id"]
    saved = put(client, owner, state["revision"], add_import(owner, state))
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()

    edited = deepcopy(state["archive"])
    target = target_room(edited)
    entry = target["knowledgeEntries"][0]
    entry.update(
        title="Harbour tailored deliverables",
        body="Harbour deliverables include a forecast model and a weekly cadence review.",
        version=2, status="draft",
    )
    saved = put(client, owner, state["revision"], edited)
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    entry = target_room(state["archive"])["knowledgeEntries"][0]
    assert entry["title"] == "Harbour tailored deliverables"
    assert entry["sourceBrandId"] == SOURCE_BRAND
    assert entry["sourceBrandName"] == "Northstar Advisory"
    assert entry["sourceKnowledgeId"] == SOURCE_ID
    assert entry["sourceKnowledgeVersion"] == 1
    assert entry.get("importedAt")

    state = approve_import(client, owner, state)
    approved_version = next(item for item in target_room(state["archive"])["knowledgeEntries"]
                            if item["id"] == TARGET_COPY)["version"]

    successor = {
        "id": SUCCESSOR_ID, "role": "offer", "title": "Harbour operating review",
        "body": "Harbour includes an executive dashboard and weekly operating cadence.",
        "sensitive": False, "status": "approved", "version": 1, "authorId": actor_id,
        "approvedBy": actor_id, "approvedAt": now(), "reviewBy": "2099-01-01",
    }
    with_successor = deepcopy(state["archive"])
    target_room(with_successor)["knowledgeEntries"].append(successor)
    saved = put(client, owner, state["revision"], with_successor)
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    revision = state["revision"]

    for replacement, code in (
        (TARGET_COPY, "knowledge_retirement_replacement"),
        ("knowledge-missing-replacement", "knowledge_retirement_replacement"),
        (SOURCE_ID, "knowledge_retirement_replacement"),
    ):
        broken = deepcopy(state["archive"])
        target = target_room(broken)
        entry = next(item for item in target["knowledgeEntries"] if item["id"] == TARGET_COPY)
        entry.update(
            status="expired", version=approved_version + 1, retiredAt=now(), retiredBy=actor_id,
            supersededByKnowledgeId=replacement,
        )
        target["reviewDecisions"] = [
            *(target.get("reviewDecisions") or []),
            {
                "id": f"review-bad-retire-{uuid.uuid4().hex[:8]}",
                "itemKey": f"retired:{TARGET_COPY}:{approved_version}", "kind": "knowledge",
                "action": "retired", "targetId": TARGET_COPY,
                "targetVersion": approved_version + 1, "date": now(), "actorId": actor_id,
            },
        ]
        denied = put(client, owner, revision, broken)
        assert denied.status_code in (403, 422), (replacement, denied.text)
        assert denied.json()["detail"] == code

    retired = deepcopy(state["archive"])
    target = target_room(retired)
    entry = next(item for item in target["knowledgeEntries"] if item["id"] == TARGET_COPY)
    entry.update(
        status="expired", version=approved_version + 1, retiredAt=now(), retiredBy=actor_id,
        supersededByKnowledgeId=SUCCESSOR_ID,
    )
    target["reviewDecisions"] = [
        *(target.get("reviewDecisions") or []),
        {
            "id": "review-retire-superseded", "itemKey": f"retired:{TARGET_COPY}:{approved_version}",
            "kind": "knowledge", "action": "retired", "targetId": TARGET_COPY,
            "targetVersion": approved_version + 1, "date": now(), "actorId": actor_id,
        },
    ]
    saved = put(client, owner, revision, retired)
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    target = target_room(state["archive"])
    entry = next(item for item in target["knowledgeEntries"] if item["id"] == TARGET_COPY)
    assert entry["status"] == "expired" and entry["supersededByKnowledgeId"] == SUCCESSOR_ID
    current = approved_knowledge_documents(target["knowledgeEntries"])
    assert [item["id"] for item in current] == ["knowledge:" + SUCCESSOR_ID]
    assert current[0]["version"] == 1


def _impact_fixture(client):
    owner, workspace, state = archive_with_two_brands(client)
    saved = put(client, owner, state["revision"], add_import(owner, state))
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    state = approve_import(client, owner, state)

    brief = {"product": "Revenue operations advisory", "market": "Singapore", "count": 1,
             "email": False, "language": "en", "revision": 1, "concise": False}
    fresh = {
        "id": "thread-cite", "title": "Northstar deliverables question", "compose": "",
        "log": [], "stage": "home", "brief": brief, "previous": [], "selected": [],
        "source": False, "sourceIds": [],
    }
    archive = deepcopy(state["archive"])
    target_room(archive)["fresh"] = fresh
    saved = put(client, owner, state["revision"], archive)
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    question = "What deliverables are included in the brief?"
    planned = client.post("/api/pilot/plan", json={
        "actorId": owner["actor"]["id"], "brandId": TARGET_BRAND,
        "threadId": "thread-cite", "clientMessageId": str(uuid.uuid4()),
        "revision": state["revision"], "text": question, "lang": "en", "brief": brief,
        "source": False, "selected": [], "activeId": None, "mode": "simulation",
    }, headers=HEADERS)
    assert planned.is_success, planned.text
    plan = planned.json()
    answer = plan["assistant"]["document"]
    assert answer["supported"] is True
    citation = answer["citations"][0]
    assert citation["docId"] == "knowledge:" + TARGET_COPY
    assert citation["docVersion"] == 2
    assert citation["chunkId"] == "approved"
    assert citation["excerpt"] == SOURCE_TEXT

    archive = deepcopy(state["archive"])
    target = target_room(archive)
    thread = {
        **fresh, "log": [{"by": "user", "text": question}], "stage": plan["assistant"]["view"],
        "brief": plan["brief"], "plan": plan, "selected": plan["assistant"]["order"],
        "activeId": plan.get("buyerId"), "awaitingSource": False,
    }
    target.pop("fresh", None)
    target["threads"] = [thread]
    target["active"] = "thread-cite"
    saved = put(client, owner, state["revision"], archive)
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    collab = client.get("/api/pilot/threads/thread-cite/collaboration")
    assert collab.is_success, collab.text
    collab = collab.json()
    approved = client.patch("/api/pilot/threads/thread-cite/collaboration", headers=HEADERS, json={
        "assignedActorId": None, "reviewState": "approved", "version": collab["version"],
        "subjectHash": collab["subjectHash"],
    })
    assert approved.is_success, approved.text
    return owner, workspace, client.get("/api/pilot/workspace").json(), approved.json()


def test_knowledge_impact_reports_threads_certificates_reuse_and_retirement_staleness(review_api):
    client, _ = review_api
    owner, _, state, approved = _impact_fixture(client)
    actor_id = owner["actor"]["id"]
    certificate_payload = approved["certificate"]["payload"]
    knowledge_sources = certificate_payload["knowledgeSources"]
    assert knowledge_sources[0]["id"] == "knowledge:" + TARGET_COPY
    assert knowledge_sources[0]["version"] == 2

    impact = client.get("/api/pilot/knowledge-impact", params={
        "brandId": TARGET_BRAND, "knowledgeId": TARGET_COPY,
    })
    assert impact.is_success, impact.text
    impact = impact.json()
    assert impact["citations"]["threadCount"] == 1
    assert impact["citations"]["threads"][0]["threadId"] == "thread-cite"
    assert impact["citations"]["threads"][0]["citedVersions"] == [2]
    assert impact["citations"]["certificateCount"] == 1
    assert impact["citations"]["legacyCertificateCount"] == 0
    assert impact["citations"]["approvalCertificates"][0]["sourceVersions"] == [2]
    assert impact["willBecomeStale"] == 1 and impact["alreadyStale"] == 0

    source_impact = client.get("/api/pilot/knowledge-impact", params={
        "brandId": SOURCE_BRAND, "knowledgeId": SOURCE_ID,
    }).json()
    assert source_impact["reuseCopies"][0]["brandId"] == TARGET_BRAND
    assert source_impact["reuseCopies"][0]["brandName"] == "Harbour Advisory"
    assert source_impact["reuseCopies"][0]["status"] == "approved"

    retired = deepcopy(state["archive"])
    target = target_room(retired)
    entry = next(item for item in target["knowledgeEntries"] if item["id"] == TARGET_COPY)
    entry.update(status="expired", version=3, retiredAt=now(), retiredBy=actor_id)
    target["reviewDecisions"] = [
        *(target.get("reviewDecisions") or []),
        {
            "id": "retire-impact", "itemKey": f"retired:{TARGET_COPY}:2", "kind": "knowledge",
            "action": "retired", "targetId": TARGET_COPY, "targetVersion": 3,
            "date": now(), "actorId": actor_id,
        },
    ]
    saved = put(client, owner, state["revision"], retired)
    assert saved.is_success, saved.text

    after = client.get("/api/pilot/knowledge-impact", params={
        "brandId": TARGET_BRAND, "knowledgeId": TARGET_COPY,
    }).json()
    assert after["status"] == "expired"
    assert after["citations"]["threads"][0]["stale"] is True
    assert after["citations"]["certificateCount"] == 1
    assert after["citations"]["legacyCertificateCount"] == 0
    assert after["alreadyStale"] == 1 and after["willBecomeStale"] == 0
    revoked = client.get("/api/pilot/threads/thread-cite/collaboration")
    assert revoked.is_success, revoked.text
    assert revoked.json()["approvalValid"] is False
    assert revoked.json()["certificate"] is None

    current = client.get("/api/pilot/workspace").json()
    target = target_room(current["archive"])
    thread = target["threads"][0]
    assert thread["stage"] == "blocked" and thread["blockedBy"] == "stale"
    assert "plan" not in thread
    persisted = thread["log"][-1]
    assert persisted["by"] == "assistant" and persisted["text"]
    assert persisted["citations"][0]["docId"] == "knowledge:" + TARGET_COPY
    assert persisted["citations"][0]["excerpt"] == SOURCE_TEXT
    reopened = client.get("/api/pilot/workspace").json()
    assert target_room(reopened["archive"])["threads"][0]["log"][-1]["citations"][0]["excerpt"] == SOURCE_TEXT

    other = TestClient(client.app, base_url=ORIGIN)
    register(other)
    hidden = other.get("/api/pilot/knowledge-impact", params={
        "brandId": TARGET_BRAND, "knowledgeId": TARGET_COPY,
    })
    assert hidden.status_code in (403, 404)


def test_legacy_approval_certificates_are_not_counted_as_confirmed_knowledge_dependencies(review_api):
    client, store = review_api
    owner, workspace, state, approved = _impact_fixture(client)
    with store.connect() as conn:
        row = conn.execute(
            """SELECT certificate, digest FROM studio_pilot.approval_records
               WHERE workspace_id = %s AND thread_id = 'thread-cite'
               ORDER BY review_version DESC LIMIT 1""",
            (workspace["id"],),
        ).fetchone()
        assert row is not None
        legacy = {key: value for key, value in row["certificate"].items()
                  if key != "knowledgeSources"}
        digest = fingerprint(legacy)
        conn.execute(
            """UPDATE studio_pilot.approval_records SET certificate = %s, digest = %s
               WHERE workspace_id = %s AND thread_id = 'thread-cite' AND review_version = %s""",
            (Jsonb(legacy), digest, workspace["id"], row["certificate"]["reviewVersion"]),
        )
    impact = client.get("/api/pilot/knowledge-impact", params={
        "brandId": TARGET_BRAND, "knowledgeId": TARGET_COPY,
    }).json()
    assert impact["citations"]["threadCount"] == 1
    assert impact["citations"]["certificateCount"] == 0
    assert impact["citations"]["legacyCertificateCount"] == 1
    assert impact["citations"]["approvalCertificates"] == []
