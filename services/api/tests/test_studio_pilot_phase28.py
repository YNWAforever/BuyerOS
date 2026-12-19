"""Phase 28 — deterministic five-profile path contract. No provider or database calls."""
from copy import deepcopy

import pytest

from buyeros_api.studio_pilot.assistant import AssistantRequest, run_turn
from buyeros_api.studio_pilot.cohort_seed import SEED_PACKS, build_seed_archive


def _project(pack):
    archive = build_seed_archive(pack, date_str="2026-12-18")
    room = archive["rooms"][0]
    return {
        "brand": deepcopy(room["brand"]),
        "buyers": deepcopy(room["manual"]),
        "sourceDocuments": deepcopy(room["documents"]),
        "documentSelection": True,
        "hasBrandDocuments": True,
        "knowledgeLanguageMissing": False,
        "knowledgeLanguages": [],
        "rememberedBuyers": set(),
        "replyPreferences": {},
        "opportunities": [],
        "needsFirst": False,
    }


def _turn(project, text, lang, brief, thread=None, *, selected=(), active_id=None):
    request = AssistantRequest(
        brandId=project["brand"]["id"], threadId="phase28-thread", clientMessageId="phase28-msg",
        revision=1, text=text, lang=lang, brief=brief, source=False, selected=list(selected),
        activeId=active_id, mode="simulation", temporary=False,
    )
    return run_turn(request, project, thread or {}, True)


def _committed(plan, doc_id):
    answer = plan["assistant"]
    return {
        "id": "phase28-thread", "plan": plan, "brief": plan["brief"], "selected": answer["order"],
        "activeId": plan.get("buyerId"), "stage": answer["view"], "source": False,
        "sourceIds": [doc_id], "log": [],
    }


@pytest.mark.parametrize("pack", SEED_PACKS, ids=[pack["id"] for pack in SEED_PACKS])
def test_each_seeded_profile_answers_shortlists_and_drafts_without_blocking(pack):
    project = _project(pack)
    brand = project["brand"]
    buyers = project["buyers"]
    doc = project["sourceDocuments"][0]
    lang = pack["lang"]
    brief = {
        "product": brand["product"], "market": brand["market"], "count": 3, "email": False,
        "language": lang, "revision": 1, "concise": False,
    }
    heading = doc["chunks"][0]["heading"]
    question = (f"根據 {doc['name']}，「{heading}」部分講咩？" if lang == "zh"
                else f"What does {doc['name']} say about the {heading} section?")
    first = _turn(project, question, lang, brief)
    first_answer = first["assistant"]
    assert first_answer["view"] == "document"
    assert first_answer["document"]["supported"] is True
    citation = first_answer["document"]["citations"][0]
    assert citation["docName"] == doc["name"]
    assert citation["chunkId"] == doc["chunks"][0]["id"]
    assert not first_answer.get("blockedBy")

    first_thread = _committed(first, doc["id"])
    buyer_a, buyer_b = buyers[:2]
    compare = (f"比較 {buyer_a['name']} 同 {buyer_b['name']}，然後為較合適嘅一間草擬英文開發信。"
               if lang == "zh" else
               f"Compare {buyer_a['name']} and {buyer_b['name']}, then draft an English introduction to the better fit.")
    second = _turn(project, compare, lang, first["brief"], first_thread,
                   selected=first_thread["selected"], active_id=first_thread.get("activeId"))
    second_answer = second["assistant"]
    assert second_answer["view"] == "shortlist"
    assert set(second_answer["order"]) == {buyer_a["id"], buyer_b["id"]}
    assert not second_answer.get("blockedBy")
    assert not second_answer["emails"]

    second_thread = _committed(second, doc["id"])
    target = next(buyer for buyer in buyers if buyer["id"] in second_answer["order"])
    draft_text = (f"為 {target['name']} 起草一封開發電郵。" if lang == "zh"
                  else f"Draft an introduction email to {target['name']}.")
    third = _turn(project, draft_text, lang, second["brief"], second_thread,
                  selected=second_thread["selected"], active_id=second_thread.get("activeId"))
    third_answer = third["assistant"]
    assert third_answer["view"] == "draft", third_answer
    assert not third_answer.get("blockedBy")
    assert len(third_answer["emails"]) == 1
    email = third_answer["emails"][0]
    assert email["buyerId"] == target["id"]
    body = email["subject"] + " " + email["body"]
    assert brand["product"] in body
    assert "Golden Resources" not in body and "Longdan" not in body
