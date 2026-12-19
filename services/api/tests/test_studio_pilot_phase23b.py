"""Phase 23B: category-only learning proposals and explicit review handoffs."""
from copy import deepcopy
import json
from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from buyeros_api.studio_pilot.domain import validate_change
from buyeros_api.studio_pilot.insights import learning_proposals
from buyeros_api.studio_pilot.playbooks import default_gap_questions, normalize_body
from test_studio_pilot_domain import fixture


TODAY = "2026-12-18"
APPROVED_AT = "2026-12-16T00:00:00Z"
BUYER_ID = "11111111-1111-4111-8111-111111111111"
OWNER = SimpleNamespace(id="sam", role="operator", policy={},
                        workspace_id="ws-test", workspace_role="owner")
EDITOR = SimpleNamespace(id="sam", role="operator", policy={},
                         workspace_id="ws-test", workspace_role="editor")


def brief(language="en"):
    return {
        "product": "Revenue operations advisory", "market": "Singapore", "count": 1,
        "email": False, "language": language, "revision": 1, "concise": False,
    }


def assistant(*, reply_signals=None, unsupported=False, language_blocked=False):
    value = {
        "mode": "rules", "view": "document", "order": [], "buyerId": None, "steps": [],
        "groups": [], "emailState": "none", "emailBuyerId": None, "questions": [], "emails": [],
        "meetingLanguage": "en", "gentle": False, "rememberShort": False, "batch": False,
        "resume": False, "citations": [], "versions": {}, "remaining": [], "invalidated": [],
    }
    if reply_signals is not None:
        value.update({
            "view": "report",
            "reply": {
                "sourceId": "reply-1", "signals": list(reply_signals), "sizes": [],
                "evidence": {signal: "PRIVATE REPLY TEXT" for signal in reply_signals},
            },
        })
    if unsupported:
        value["document"] = {
            "title": "No answer", "detail": "PRIVATE ANSWER DETAIL", "supported": False,
        }
    if language_blocked:
        value.update({"view": "blocked", "blockedBy": "language"})
    return value


def thread(thread_id, question, *, language="en", unsupported=False,
           language_blocked=False, reply_signals=None):
    plan = {
        "id": "plan-" + thread_id, "brief": brief(language), "steps": [],
        "decision": "report",
        "assistant": assistant(reply_signals=reply_signals, unsupported=unsupported,
                               language_blocked=language_blocked),
    }
    return {
        "id": thread_id, "title": question[:240], "compose": "",
        "log": [{"by": "user", "text": question}],
        "stage": "report" if reply_signals is not None else "document",
        "brief": brief(language), "previous": [], "selected": [], "sourceIds": [],
        "source": False, "plan": plan,
        **({"blockedBy": "language"} if language_blocked else {}),
    }


def entry(entry_id, role, title, body, language="en"):
    return {
        "id": entry_id, "role": role, "language": language, "title": title, "body": body,
        "sensitive": False, "status": "approved", "version": 1, "authorId": "sam",
        "approvedBy": "sam", "approvedAt": APPROVED_AT, "reviewBy": "2099-01-01",
    }


def buyer():
    return {
        "id": BUYER_ID, "name": "Test Buyer", "channel": "w",
        "region": {"en": "Singapore", "zh": "新加坡"},
        "signal": {"en": "Needs advisory support.", "zh": "需要顧問支援。"},
        "question": {"en": "Who handles this?", "zh": "邊位負責？"},
        "date": "2026-12-16", "eligibility": "accepted", "version": 1,
    }


def valid_archive(monkeypatch):
    monkeypatch.setenv("STUDIO_PILOT_LEGACY_SAMPLE", "1")
    archive = fixture()
    room = archive["rooms"][0]
    brand = room["brand"]
    brand.update(playbook="services", bannedPhrases="", approvedClaims="")
    room["manual"] = [buyer()]
    room["knowledgeEntries"] = [
        entry("k-offer", "offer", "Forecast offer", "Forecast model and cadence."),
        entry("k-proof", "proof", "Proof answer", "Case study and references."),
    ]
    room["threads"] = [
        *room["threads"],
        thread("t-gen1", "Do you provide warehouse support?", unsupported=True),
        thread("t-gen2", "Can you provide on-site training?", unsupported=True),
        thread("t-zh1", "交付包括啲咩？", language="zh", language_blocked=True),
        thread("t-zh2", "服務包括啲咩？", language="zh", language_blocked=True),
        thread("t-price1", "Buyer reply: pricing is too high.", reply_signals=["pricing"]),
        thread("t-price2", "Buyer reply: need a price list.", reply_signals=["pricing"]),
    ]
    room["opportunities"] = [{
        "id": "deal-1", "buyerId": BUYER_ID, "brandId": brand["id"], "buyerVersion": 1,
        "name": "Discovery opportunity",
        "events": [{
            "id": "event-1", "date": "2026-12-16T00:00:00Z", "kind": "update",
            "stage": "discovery", "note": "Qualified.", "requirements": "",
            "questions": "", "action": "Follow up", "timing": "", "gaps": ["scope"],
            "topics": ["scope"],
        }],
    }]
    room["followups"] = [{
        "id": f"f{index}", "dealId": "deal-1", "eventId": "event-1",
        "dueDate": "2026-12-17", "status": "done", "result": "sent",
        "channel": "email", "touch": index, "date": "2026-12-17T00:00:00Z",
    } for index in (1, 2, 3)]
    return validate_change(OWNER, None, archive)


def by_source(room, today=TODAY):
    return {proposal["evidence"]["source"]: proposal
            for proposal in learning_proposals(room, today=today)}


def test_learning_proposals_are_category_only_and_cover_all_evidence_sources(monkeypatch):
    stored = valid_archive(monkeypatch)
    room = stored["rooms"][0]
    proposals = by_source(room)
    assert set(proposals) == {
        "unsupported_answer", "language_unavailable", "buyer_reply_signal", "outcome_stage",
    }
    unsupported = proposals["unsupported_answer"]["evidence"]
    assert unsupported["role"] == "general" and unsupported["count"] == 2
    assert unsupported["currentAnswers"] == 0 and unsupported["base"] == "services"
    language = proposals["language_unavailable"]["evidence"]
    assert language["role"] == "offer" and language["language"] == "zh"
    assert language["count"] == 2 and language["sourceId"] == "k-offer"
    assert language["sourceVersion"] == 1
    signal = proposals["buyer_reply_signal"]["evidence"]
    assert signal["topic"] == "pricing" and signal["role"] == "objection"
    assert signal["count"] == 2 and signal["currentAnswers"] == 0
    stage = proposals["outcome_stage"]["evidence"]
    assert stage["topic"] == "discovery" and stage["gap"] == "scope"
    assert stage["count"] == 3 and stage["opportunities"] == 1 and stage["responses"] == 0
    encoded = json.dumps(proposals)
    for private in (
        "warehouse support", "on-site training", "交付包括", "服務包括",
        "pricing is too high", "price list", "PRIVATE REPLY TEXT",
        "PRIVATE ANSWER DETAIL", "Qualified.",
    ):
        assert private not in encoded
    for proposal in proposals.values():
        assert proposal["key"].startswith("learning-")


def test_learning_proposals_respect_pending_work_and_ignore_existing_playbook_proposal(monkeypatch):
    stored = valid_archive(monkeypatch)
    room = stored["rooms"][0]
    room["knowledgeEntries"].append({
        "id": "k-pending", "role": "general", "title": "Pending answer",
        "body": "Waiting for approval.", "sensitive": False, "status": "in_review",
        "version": 1, "authorId": "sam", "reviewBy": "2099-01-01",
    })
    room["playbookProposal"] = {"id": "existing-proposal"}
    proposals = by_source(room)
    assert "unsupported_answer" not in proposals
    assert "outcome_stage" not in proposals


def test_learning_handoffs_are_owner_only_explicit_and_never_publish(monkeypatch):
    stored = valid_archive(monkeypatch)
    room = stored["rooms"][0]
    proposals = by_source(room)

    # A missing answer creates an unpublished in_review draft and records the
    # evidence used to suggest it.
    unsupported = proposals["unsupported_answer"]
    next_archive = deepcopy(stored)
    next_room = next_archive["rooms"][0]
    draft = {
        "id": "knowledge-learning-answer", "role": "general", "title": "New answer",
        "body": "Drafted by the owner.", "sensitive": False, "status": "in_review",
        "version": 1, "authorId": "sam", "reviewBy": "2099-01-01",
    }
    next_room["knowledgeEntries"].append(draft)
    next_room["reviewDecisions"] = [{
        "id": "review-learning-answer", "itemKey": unsupported["key"], "kind": "learning",
        "action": "resolved", "targetId": draft["id"], "targetVersion": 1,
        "learningEvidence": unsupported["evidence"], "reason": "Created review draft",
        "date": "2026-12-16T00:00:00Z", "actorId": "not-the-actor",
    }]
    saved = validate_change(OWNER, stored, next_archive)
    saved_room = saved["rooms"][0]
    saved_draft = next(item for item in saved_room["knowledgeEntries"]
                       if item["id"] == draft["id"])
    assert saved_draft["status"] == "in_review" and "approvedBy" not in saved_draft
    assert saved_room["reviewDecisions"][0]["actorId"] == "sam"
    assert "unsupported_answer" not in by_source(saved_room)

    editor_archive = deepcopy(stored)
    editor_room = editor_archive["rooms"][0]
    editor_room["knowledgeEntries"].append(deepcopy(draft))
    editor_room["reviewDecisions"] = deepcopy(next_archive["rooms"][0]["reviewDecisions"])
    with pytest.raises(HTTPException, match="learning_owner"):
        validate_change(EDITOR, stored, editor_archive)

    # Rejection and reopen are recorded without creating artifacts.
    next_archive = deepcopy(stored)
    next_room = next_archive["rooms"][0]
    signal = proposals["buyer_reply_signal"]
    next_room["reviewDecisions"] = [
        {"id": "review-learning-reject", "itemKey": signal["key"], "kind": "learning",
         "action": "rejected", "reason": "Need more evidence", "date": "2026-12-16T00:00:00Z",
         "actorId": "sam"},
        {"id": "review-learning-reopen", "itemKey": signal["key"], "kind": "learning",
         "action": "reopened", "date": "2026-12-16T00:01:00Z", "actorId": "sam"},
    ]
    reopened = validate_change(OWNER, stored, next_archive)
    assert [item["action"] for item in reopened["rooms"][0]["reviewDecisions"]] == [
        "rejected", "reopened",
    ]

    # A stale or altered evidence payload cannot be used for a handoff.
    stale = deepcopy(stored)
    stale_room = stale["rooms"][0]
    stale_room["knowledgeEntries"].append(deepcopy(draft))
    stale_evidence = {**unsupported["evidence"], "count": 99}
    stale_room["reviewDecisions"] = [{
        "id": "review-learning-stale", "itemKey": unsupported["key"], "kind": "learning",
        "action": "resolved", "targetId": draft["id"], "targetVersion": 1,
        "learningEvidence": stale_evidence, "date": "2026-12-16T00:00:00Z", "actorId": "sam",
    }]
    with pytest.raises(HTTPException, match="learning_proposal_stale"):
        validate_change(OWNER, stored, stale)

    # A missing-language proposal links an unpublished target-language variant
    # without changing the approved source answer.
    language = proposals["language_unavailable"]
    source = next(item for item in room["knowledgeEntries"] if item["id"] == "k-offer")
    next_archive = deepcopy(stored)
    next_room = next_archive["rooms"][0]
    linked_source = next(item for item in next_room["knowledgeEntries"]
                         if item["id"] == source["id"])
    linked_source.update(variantGroupId="knowledge-group-learning", variantGroupVersion=1)
    variant = {
        "id": "knowledge-learning-zh", "role": "offer", "language": "zh",
        "title": source["title"], "body": source["body"], "sensitive": False,
        "status": "in_review", "version": 1, "authorId": "sam", "reviewBy": "2099-01-01",
        "variantGroupId": "knowledge-group-learning", "variantGroupVersion": 1,
    }
    next_room["knowledgeEntries"].append(variant)
    next_room["reviewDecisions"] = [{
        "id": "review-learning-zh", "itemKey": language["key"], "kind": "learning",
        "action": "resolved", "targetId": variant["id"], "targetVersion": 1,
        "learningEvidence": language["evidence"],
        "date": "2026-12-16T00:00:00Z", "actorId": "sam",
    }]
    saved = validate_change(OWNER, stored, next_archive)
    saved_room = saved["rooms"][0]
    saved_source = next(item for item in saved_room["knowledgeEntries"]
                        if item["id"] == source["id"])
    saved_variant = next(item for item in saved_room["knowledgeEntries"]
                         if item["id"] == variant["id"])
    assert saved_source["status"] == "approved" and saved_source["version"] == 1
    assert saved_variant["status"] == "in_review" and "approvedBy" not in saved_variant

    # A playbook proposal changes only the recommended qualification question
    # and remains an unpublished proposal.
    stage = proposals["outcome_stage"]
    body = normalize_body({}, "services")
    body.update(name="Discovery qualification review", summary="Clarify the discovery question.")
    previous = default_gap_questions("services")[stage["evidence"]["gap"]]
    body["gapQuestions"][stage["evidence"]["gap"]] = {
        "en": "What evidence would confirm this opportunity can move forward?",
        "zh": "有咩證據可以確認呢個商機可以推進？",
    }
    assert body["gapQuestions"][stage["evidence"]["gap"]] != previous
    proposal = {
        "id": "playbook-proposal-learning", "baseVersion": None,
        "config": {**body, "version": 1, "publishedBy": "sam", "publishedAt": APPROVED_AT},
        "authorId": "sam", "authorName": "Sam", "createdAt": APPROVED_AT,
        "note": "From learning proposal",
    }
    next_archive = deepcopy(stored)
    next_room = next_archive["rooms"][0]
    next_room["playbookProposal"] = proposal
    next_room["reviewDecisions"] = [{
        "id": "review-learning-stage", "itemKey": stage["key"], "kind": "learning",
        "action": "resolved", "targetId": proposal["id"], "targetVersion": 1,
        "learningEvidence": stage["evidence"], "date": "2026-12-16T00:00:00Z", "actorId": "sam",
    }]
    saved = validate_change(OWNER, stored, next_archive)
    saved_room = saved["rooms"][0]
    assert "playbookConfig" not in saved_room["brand"]
    assert saved_room["playbookHistory"] in (None, [])
    assert saved_room["playbookProposal"]["id"] == proposal["id"]

    # Rejecting without a reason remains invalid.
    rejected_without_reason = deepcopy(stored)
    rejected_without_reason["rooms"][0]["reviewDecisions"] = [{
        "id": "review-learning-bad-reject", "itemKey": signal["key"], "kind": "learning",
        "action": "rejected", "date": "2026-12-16T00:00:00Z", "actorId": "sam",
    }]
    with pytest.raises(HTTPException, match="review_rejection_reason"):
        validate_change(OWNER, stored, rejected_without_reason)
