"""Phase 22C: bilingual knowledge variants, linked review and language-parity retrieval."""
from copy import deepcopy
import uuid

from buyeros_api.studio_pilot.documents import approved_knowledge_documents
from test_studio_pilot_phase22 import (
    SOURCE_BRAND, TARGET_BRAND, _impact_fixture, archive_with_two_brands, now, put, target_room,
)
from test_studio_pilot_review_approval import HEADERS, review_api


GROUP = "knowledge-group-harbour-deliverables"
EN_ID = "knowledge-harbour-deliverables-en"
ZH_ID = "knowledge-harbour-deliverables-zh"
EN_TITLE = "Harbour deliverables"
ZH_TITLE = "Harbour 交付內容"
EN_BODY = "Deliverables include a forecast model and weekly operating cadence."
ZH_BODY = "交付包括預測模型同每週營運節奏。"
EN_QUESTION = "What deliverables are included in the brief?"
ZH_QUESTION = "交付包括啲咩？"


def target_entry(archive, entry_id):
    return next(entry for entry in target_room(archive)["knowledgeEntries"]
                if entry["id"] == entry_id)


def english_entry(actor_id):
    return {
        "id": EN_ID, "role": "offer", "title": EN_TITLE, "body": EN_BODY,
        "sensitive": False, "status": "approved", "version": 1, "authorId": actor_id,
        "approvedBy": actor_id, "approvedAt": now(), "reviewBy": "2099-01-01",
    }


def linked_english(entry):
    return {
        **entry, "language": "en", "variantGroupId": GROUP, "variantGroupVersion": 1,
    }


def chinese_variant(actor_id):
    return {
        "id": ZH_ID, "role": "offer", "language": "zh", "variantGroupId": GROUP,
        "variantGroupVersion": 1, "title": ZH_TITLE, "body": ZH_BODY,
        "sensitive": False, "status": "draft", "version": 1, "authorId": actor_id,
        "reviewBy": "2099-01-01",
    }


def fresh_thread(language):
    return {
        "id": "thread-language", "title": "Language parity question", "compose": "",
        "log": [], "stage": "home",
        "brief": {"product": "Revenue operations advisory", "market": "Singapore", "count": 1,
                  "email": False, "language": language, "revision": 1, "concise": False},
        "previous": [], "selected": [], "source": False, "sourceIds": [],
    }


def plan_question(client, owner, state, *, language, question):
    revision = state["revision"]
    response = client.post("/api/pilot/plan", headers=HEADERS, json={
        "actorId": owner["actor"]["id"], "brandId": TARGET_BRAND,
        "threadId": "thread-language", "clientMessageId": str(uuid.uuid4()),
        "revision": revision, "text": question, "lang": language,
        "brief": {"product": "Revenue operations advisory", "market": "Singapore", "count": 1,
                  "email": False, "language": language, "revision": 1, "concise": False},
        "source": False, "selected": [], "activeId": None, "mode": "simulation",
    })
    assert response.is_success, response.text
    return response.json()


def save_state(client, owner, state, archive):
    saved = put(client, owner, state["revision"], archive)
    assert saved.is_success, saved.text
    return client.get("/api/pilot/workspace").json()


def test_bilingual_variants_require_separate_approval_and_gate_retrieval_by_language(review_api):
    client, _ = review_api
    owner, _, state = archive_with_two_brands(client)
    actor_id = owner["actor"]["id"]
    archive = deepcopy(state["archive"])
    target = target_room(archive)
    target["knowledgeEntries"] = [english_entry(actor_id)]
    state = save_state(client, owner, state, archive)

    archive = deepcopy(state["archive"])
    target = target_room(archive)
    target["knowledgeEntries"] = [
        linked_english(target_entry(archive, EN_ID)),
        chinese_variant(actor_id),
    ]
    state = save_state(client, owner, state, archive)
    english = target_entry(state["archive"], EN_ID)
    chinese = target_entry(state["archive"], ZH_ID)
    assert english["language"] == "en" and english["variantGroupId"] == GROUP
    assert english["status"] == "approved" and english["approvedBy"] == actor_id
    assert chinese["language"] == "zh" and chinese["status"] == "draft"

    archive = deepcopy(state["archive"])
    target = target_room(archive)
    target["fresh"] = fresh_thread("zh")
    state = save_state(client, owner, state, archive)

    allowed_en = approved_knowledge_documents(target_room(state["archive"])["knowledgeEntries"],
                                               language="en")
    allowed_zh = approved_knowledge_documents(target_room(state["archive"])["knowledgeEntries"],
                                               language="zh")
    assert [doc["id"] for doc in allowed_en] == ["knowledge:" + EN_ID]
    assert allowed_en[0]["language"] == "en"
    assert allowed_en[0]["name"] == "Approved answer · Harbour deliverables · English"
    assert allowed_zh == []

    blocked = plan_question(client, owner, state, language="zh", question=ZH_QUESTION)
    assert blocked["assistant"]["view"] == "blocked"
    assert blocked["assistant"]["blockedBy"] == "language"
    document_step = next(step for step in blocked["assistant"]["steps"]
                         if step["action"] == "document")
    assert document_step["status"] == "blocked"
    assert document_step["reason"] == "language_unavailable"
    assert blocked["assistant"].get("document") is None

    duplicate = deepcopy(state["archive"])
    duplicate_zh = {
        **chinese_variant(actor_id), "id": "knowledge-harbour-zh-duplicate",
        "title": "第二個中文版本", "body": "重複語言版本。",
    }
    target_room(duplicate)["knowledgeEntries"].append(duplicate_zh)
    denied = put(client, owner, state["revision"], duplicate)
    assert denied.status_code in (403, 422)
    assert denied.json()["detail"] == "knowledge_variant_duplicate_language"

    archive = deepcopy(state["archive"])
    chinese = target_entry(archive, ZH_ID)
    chinese.update(status="in_review", version=2)
    state = save_state(client, owner, state, archive)
    archive = deepcopy(state["archive"])
    chinese = target_entry(archive, ZH_ID)
    chinese.update(status="approved", version=3, approvedBy=actor_id, approvedAt=now())
    state = save_state(client, owner, state, archive)
    approved_zh = target_entry(state["archive"], ZH_ID)
    assert approved_zh["status"] == "approved" and approved_zh["variantGroupVersion"] == 1

    enabled = plan_question(client, owner, state, language="zh", question=ZH_QUESTION)
    assert enabled["assistant"]["view"] == "document"
    answer = enabled["assistant"]["document"]
    assert answer["supported"] is True
    assert answer["citations"][0]["docId"] == "knowledge:" + ZH_ID
    assert "繁體中文" in answer["citations"][0]["docName"]
    assert answer["citations"][0]["excerpt"] == ZH_BODY

    archive = deepcopy(state["archive"])
    target_room(archive)["fresh"] = fresh_thread("en")
    state = save_state(client, owner, state, archive)
    english_plan = plan_question(client, owner, state, language="en", question=EN_QUESTION)
    english_answer = english_plan["assistant"]["document"]
    assert english_answer["supported"] is True
    assert english_answer["citations"][0]["docId"] == "knowledge:" + EN_ID
    assert "English" in english_answer["citations"][0]["docName"]
    assert english_answer["citations"][0]["excerpt"] == EN_BODY

    identity_change = deepcopy(state["archive"])
    chinese = target_entry(identity_change, ZH_ID)
    chinese["variantGroupId"] = "knowledge-group-other"
    denied_identity = put(client, owner, state["revision"], identity_change)
    assert denied_identity.status_code in (403, 422)
    assert denied_identity.json()["detail"] == "knowledge_variant_identity_immutable"


def test_linked_variants_copy_across_brands_with_group_and_language(review_api):
    client, _ = review_api
    owner, _, state, _ = _impact_fixture(client)
    actor_id = owner["actor"]["id"]
    archive = deepcopy(state["archive"])
    source = next(room for room in archive["rooms"] if room["brand"]["id"] == SOURCE_BRAND)
    source["knowledgeEntries"] = [
        {
            "id": "knowledge-northstar-en", "role": "offer", "language": "en",
            "variantGroupId": "knowledge-group-northstar", "variantGroupVersion": 1,
            "title": "Northstar deliverables", "body": EN_BODY, "sensitive": False,
            "status": "approved", "version": 1, "authorId": actor_id,
            "approvedBy": actor_id, "approvedAt": now(), "reviewBy": "2099-01-01",
        },
        {
            "id": "knowledge-northstar-zh", "role": "offer", "language": "zh",
            "variantGroupId": "knowledge-group-northstar", "variantGroupVersion": 1,
            "title": "Northstar 交付內容", "body": ZH_BODY, "sensitive": False,
            "status": "approved", "version": 1, "authorId": actor_id,
            "approvedBy": actor_id, "approvedAt": now(), "reviewBy": "2099-01-01",
        },
    ]
    state = save_state(client, owner, state, archive)

    archive = deepcopy(state["archive"])
    target = target_room(archive)
    for language, source_id, title, body in (
        ("en", "knowledge-northstar-en", "Northstar deliverables", EN_BODY),
        ("zh", "knowledge-northstar-zh", "Northstar 交付內容", ZH_BODY),
    ):
        target["knowledgeEntries"].append({
            "id": "knowledge-harbour-copy-" + language, "role": "offer", "language": language,
            "variantGroupId": "knowledge-group-northstar", "variantGroupVersion": 1,
            "title": title, "body": body, "sensitive": False, "status": "draft", "version": 1,
            "authorId": actor_id, "reviewBy": "2099-01-01", "sourceBrandId": SOURCE_BRAND,
            "sourceBrandName": "Northstar Advisory", "sourceKnowledgeId": source_id,
            "sourceKnowledgeVersion": 1, "importedAt": now(),
        })
    state = save_state(client, owner, state, archive)
    copies = [entry for entry in target_room(state["archive"])["knowledgeEntries"]
              if entry.get("variantGroupId") == "knowledge-group-northstar"]
    assert {entry["language"] for entry in copies} == {"en", "zh"}
    assert {entry["variantGroupId"] for entry in copies} == {"knowledge-group-northstar"}
    assert {entry["sourceKnowledgeId"] for entry in copies} == {
        "knowledge-northstar-en", "knowledge-northstar-zh",
    }
    impact = client.get("/api/pilot/knowledge-impact", params={
        "brandId": SOURCE_BRAND, "knowledgeId": "knowledge-northstar-en",
    }).json()
    copy = impact["downstream"]["copies"][0]
    assert copy["language"] == "en" and copy["brandId"] == TARGET_BRAND
    assert impact["reuseCopies"][0]["language"] == "en"
