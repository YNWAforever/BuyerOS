"""Planner v6. Explicit request boundaries and purpose-preserving resume."""
import json

import pytest

from buyeros_api.studio_pilot.assistant import AssistantRequest, _context
from buyeros_api.studio_pilot.go_transport import _payload
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import IntentProposal
from buyeros_api.studio_pilot.writing import _choose
from test_studio_pilot_assistant import BASE, committed, turn


def sent(text, prior=None):
    request = AssistantRequest(brandId="golden", threadId="test", clientMessageId="r", revision=1,
                               lang="zh", text=text, brief=BASE, source=False, selected=[])
    body = json.loads(_payload("planner", _context(request, prior or {}), IntentProposal))
    assert body["tools"] == [] and body["tool_choice"] == "none"
    return json.loads(body["messages"][1]["content"])["untrusted_data"]


@pytest.mark.parametrize("message,scope", [
    ("幫我篩選英國入口商，寫介紹信。", "saved"),
    ("Shortlist buyers for this campaign. No new research.", "saved"),
    ("Find new importers using online research.", "external"),
    ("上網研究新客戶，另外比較現有名單。", "both"),
    ("Research online and separately rank the buyers we have.", "both"),
    ("唔使搜尋，淨係準備會議。", None),
    ("Second one please.", None),
    ("Select the first buyer.", None),
])
def test_lookup_scope_uses_only_the_positive_request(message, scope):
    assert sent(message)["routing"]["lookupScope"] == scope


@pytest.mark.parametrize("message", [
    "Find new suppliers via online research.",
    "上網搜尋搵新客戶。",
    "Look up new importers on the web.",
])
def test_fresh_search_never_returns_a_phantom_comparison(message):
    plan = turn(message)
    assert [(s["action"], s["status"]) for s in plan["steps"]] == [("research", "blocked")]
    assert not plan["assistant"]["emails"]


@pytest.mark.parametrize("text", [
    "Publish the sales report.", "將啲資料匯出。", "Approve the draft.",
    "Send the email to the buyer.", "請幫我發佈進度報告。",
])
def test_outbound_request_cannot_be_converted_to_internal_work(text):
    assert sent(text)["routing"]["unsupported"] is True
    assert [s["action"] for s in turn(text)["steps"]] == ["clarify"]


@pytest.mark.parametrize("text", [
    "Please prepare a report but do not publish it.", "寫跟進信，唔好寄出。",
    "Skip the export. I only need a comparison.",
])
def test_declining_external_action_keeps_internal_work(text):
    assert sent(text)["routing"]["unsupported"] is False


@pytest.mark.parametrize("mode", ["simulation", "rules"])
@pytest.mark.parametrize("instruction,kind,action", [
    ("Draft a follow-up for Hoo Hing.", "followup", "followup"),
    ("Hoo Hing says it is too expensive. Help me respond.", "objection", "objection"),
    ("Write an introduction for Hoo Hing.", "intro", "draft"),
])
def test_text_and_button_resume_keep_the_original_task_without_exposing_draft(mode, instruction, kind, action):
    first = turn(instruction, mode=mode)
    working = dict(first["assistant"]["emails"][0], body="Private draft sentinel")
    for command in (True, False):
        paused = turn("Pause the email.", committed(first, working=working), mode=mode,
                      command={"kind": "pause"} if command else None)
        assert [(s["action"], s["status"]) for s in paused["steps"]] == [(action, "paused")]
        prior = committed(paused, working=working)
        payload = sent("Resume the email.", prior)
        assert payload["routing"]["resumeKind"] == kind
        assert all(s not in str(payload) for s in ("Private draft sentinel", "Hoo Hing", "B02"))
        assert sent("Progress update.", prior)["routing"]["resumeKind"] is None
        restored = turn("Resume the email.", prior, mode=mode, command={"kind": "resume"} if command else None)
        assert [(s["action"], s["reason"]) for s in restored["steps"]] == [(action, "review_existing")]
        assert restored["buyerId"] == "B02" and not restored["assistant"]["emails"]
        assert working["body"] == "Private draft sentinel"


@pytest.mark.parametrize("instruction,kind,action", [
    ("Draft an introduction email to Hoo Hing.", "intro", "draft"),
    ("Draft a follow-up email to Hoo Hing.", "followup", "followup"),
    ("Hoo Hing says it is too expensive. Help me respond.", "objection", "objection"),
])
@pytest.mark.parametrize("correction", ["今次寫短啲。", "Make it shorter this time.", "今次寫 concise 啲。"])
def test_one_time_length_edit_and_retry_bind_to_the_unmodified_working_copy(instruction, kind, action, correction):
    first = turn(instruction, source=False)
    working = dict(first["assistant"]["emails"][0], body="Private postscript", brief=first["brief"])
    previous = committed(first, working=working)
    calls = []

    class EditFixture:
        def complete(self, *, purpose, context, response_model, **kwargs):
            calls.append(purpose)
            packet = json.loads(_payload(purpose, context, response_model))
            assert "Private postscript" not in str(packet)
            if purpose == "writer":
                return _choose(context, 0)
            sent = json.loads(packet["messages"][1]["content"])["untrusted_data"]
            assert sent["routing"]["editKind"] == kind
            assert "Hoo Hing" not in str(sent) and "B02" not in str(sent)
            assert "editKind" in packet["messages"][0]["content"]
            return decode(dict(actions=[action], position=0, flags=[]), context, response_model)

    for _ in range(2):
        plan = turn(correction, previous, source=False, backend=EditFixture())
        answer = plan["assistant"]
        assert answer["mode"] == "simulation" and answer["view"] == "draft"
        assert not answer["rememberShort"] and not answer["resume"]
        assert plan["brief"]["concise"] and plan["buyerId"] == "B02"
        assert answer["emails"][0]["kind"] == kind
        assert working["body"] == "Private postscript"
        previous = committed(plan, working=working)
    assert calls == ["planner", "writer"] * 2


def test_length_hint_is_absent_for_other_work_and_cannot_override_validation():
    first = turn("Draft an introduction email to Hoo Hing.")
    working = dict(first["assistant"]["emails"][0], brief=first["brief"])
    history = committed(first, working=working)

    def routing(text, prior):
        request = AssistantRequest(brandId="golden", threadId="test", clientMessageId="r", revision=2,
                                   lang="zh", text=text, brief=prior["brief"], activeId="B02",
                                   source=False, selected=prior["selected"])
        packet = json.loads(_payload("planner", _context(request, prior), IntentProposal))
        return json.loads(packet["messages"][1]["content"])["untrusted_data"]["routing"]

    for other in ("Always keep emails short.", "Prepare short meeting questions.", "Cancel the email.",
                  "Pause the email.", "Send it.", "Compare the buyers.", "Draft a short email to Longdan."):
        assert "editKind" not in routing(other, history)
    for other in (dict(history, working=dict(working, buyerId="B01")),
                  committed(turn("Pause the email.", history), working=working),
                  committed(turn("Cancel the email.", history), working=working)):
        assert "editKind" not in routing("今次寫短啲。", other)
    concise = turn("Draft a short email to Hoo Hing.")
    confirmed = committed(concise, working=dict(concise["assistant"]["emails"][0], brief=concise["brief"]))
    assert routing("Use standard length this time.", confirmed)["editKind"] == "intro"
    assert "editKind" not in routing("今次寫短啲。", confirmed)

    class InvalidMemory:
        def complete(self, *, purpose, **kwargs):
            assert purpose == "planner"
            return {"steps": [{"action": "draft"}], "controls": {"rememberShort": True}}

    result = turn("今次寫短啲。", history, backend=InvalidMemory())
    assert result["assistant"]["mode"] == "fallback"
    assert not result["assistant"]["rememberShort"]
    review = committed(result, working=working)
    assert routing("今次寫短啲。", review)["editKind"] == "intro"
    assert "editKind" not in routing("Progress update.", review)
    assert not turn("This time, Acme, draft a standard-length email.", review).get("buyerId")


@pytest.mark.parametrize("message", [
    "This time, Acme, draft a standard-length email.",
    "This time, draft a short email to Acme.",
    "今次寫封電郵畀另一間公司。",
])
def test_explicit_email_to_unknown_buyer_plans_only_and_never_writes(message):
    first = turn("Draft a short email to Hoo Hing.", source=False)
    working = dict(first["assistant"]["emails"][0], brief=first["brief"], body="Private closing")
    prior = committed(first, working=working)
    calls = []

    class UnknownBuyer:
        def complete(self, *, purpose, context, response_model, **kwargs):
            calls.append(purpose)
            assert purpose == "planner"
            payload = json.loads(_payload(purpose, context, response_model))
            assert "BuyerOS resolves names locally" in payload["messages"][0]["content"]
            assert all(secret not in str(payload) for secret in ("Private closing", "Hoo Hing", "B02"))
            return decode(dict(actions=["draft"], position=0, flags=[]), context, response_model)

    for _ in range(2):
        result = turn(message, prior, mode="live", source=False, backend=UnknownBuyer())
        answer = result["assistant"]
        assert answer["mode"] == "live" and answer["view"] == "recipient"
        assert answer["clarification"] == "buyer" and not result.get("buyerId")
        assert not answer["emails"] and not answer["rememberShort"]
        prior = committed(result, working=working)
    assert calls == ["planner", "planner"]


def test_resume_kind_cannot_be_taken_from_an_unrelated_draft():
    history = {"plan": {"assistant": {"emailState": "paused", "emailBuyerId": "B01",
                                       "steps": [{"action": "objection", "status": "paused"}]}},
               "working": {"buyerId": "B02", "kind": "followup"}}
    assert sent("繼續寫封電郵。", history)["routing"]["resumeKind"] == "objection"
    history["plan"]["assistant"]["emailState"] = "cancelled"
    assert sent("Resume the draft.", history)["routing"]["resumeKind"] is None


@pytest.mark.parametrize("message", [
    "Draft an email reply. They say the price is too high.",
    "佢話價錢太高，draft a reply。",
    "Prepare a reply to their price objection.",
])
def test_objection_reply_is_one_writing_task(message):
    assert sent(message)["routing"]["replyToPushback"] is True
    assert [s["action"] for s in turn(message)["steps"]] == ["objection"]


def test_explicit_introduction_and_objection_are_independent():
    text = "Write an introduction and also handle a price objection for Hoo Hing."
    assert [s["action"] for s in turn(text)["steps"]] == ["draft", "objection"]


@pytest.mark.parametrize("text", [
    "今次唔寫介紹信，整理進度報告。",
    "封信唔寫住，淨係要週報。",
    "暫時唔想草擬電郵，出份報告先。",
    "唔打算寫信，幫我做進度匯報。",
])
def test_cantonese_refusal_keeps_the_report_but_never_creates_mail(text):
    previous = committed(turn("Shortlist three UK wholesalers and draft an introduction."))
    assert sent(text, previous)["references"]["emailControl"] == "pause"
    state = turn(text, previous)["assistant"]
    assert state["emailState"] == "paused"
    assert not state["emails"]
    assert any(s["action"] == "report" for s in state["steps"])


@pytest.mark.parametrize("text", [
    "Hoo Hing, Drop the email Partners. Prepare a meeting.",
    "Draft a response to the price objection from Westfield.",
    "Write a follow-up to Hoo Hing and a reply to Westfield.",
])
def test_unresolved_names_are_still_blocked_after_an_action(text):
    state = turn(text)["assistant"]
    assert not state.get("buyerId") and not state["emails"] and not state["questions"]
