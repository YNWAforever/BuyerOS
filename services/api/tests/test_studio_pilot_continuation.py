"""Same-thread corrections, file gates and the planner's minimal input."""
import json

import pytest

from buyeros_api.studio_pilot.assistant import AssistantRequest, _context
from buyeros_api.studio_pilot.go_transport import _payload
from buyeros_api.studio_pilot.intent import IntentProposal
from test_studio_pilot_assistant import BASE, ORDERS, committed, turn


START = "Shortlist three UK wholesalers, draft a follow-up email and prepare three meeting questions."
FILE = "Use TC-01 to prepare a follow-up and meeting questions."


def request_data(text, prior=None, *, selected=ORDERS, source=False):
    request = AssistantRequest(brandId="golden", threadId="test", clientMessageId="new", revision=1,
                               lang="zh", text=text, brief=BASE, source=source, selected=selected)
    context = _context(request, prior or {})
    body = json.loads(_payload("planner", context, IntentProposal))
    assert body["tools"] == [] and body["tool_choice"] == "none"
    return json.loads(body["messages"][1]["content"])["untrusted_data"]


@pytest.mark.parametrize("mode", ["simulation", "rules"])
@pytest.mark.parametrize("reply", [
    "Hoo Hing, please. Also prepare a meeting.",
    "Choose Hoo Hing.",
    "Hoo Hing first. Keep it gentle.",
    "揀 Hoo Hing 先，語氣親切啲。",
])
def test_named_choice_continues_siblings_without_a_second_shortlist(mode, reply):
    prior = committed(turn(START, mode=mode))
    result = turn(reply, prior, mode=mode)["assistant"]
    assert result.get("buyerId") == "B02"
    assert [s["action"] for s in result["steps"]] == ["meeting", "followup"]
    assert [e["kind"] for e in result["emails"]] == ["followup"]
    assert len(result["questions"]) == 3


@pytest.mark.parametrize("reply,expected", [
    ("Second one. No meeting prep.", ["followup"]),
    ("第二間，唔使準備開會問題。", ["followup"]),
    ("Option 2, skip the follow-up.", ["meeting"]),
    ("第二間，唔使跟進。", ["meeting"]),
])
def test_declined_work_stays_out_of_the_continuation(reply, expected):
    result = turn(reply, committed(turn(START)))["assistant"]
    assert result["buyerId"] == "B02"
    assert [s["action"] for s in result["steps"]] == expected
    assert bool(result["questions"]) == ("meeting" in expected)
    assert [e["kind"] for e in result["emails"]] == (["followup"] if "followup" in expected else [])


@pytest.mark.parametrize("mode", ["simulation", "rules"])
@pytest.mark.parametrize("command", [None, {"kind": "followup", "buyerId": "B02"}])
def test_buyer_choice_cannot_replace_source_confirmation(mode, command):
    start = turn(FILE, source=False, mode=mode)
    prior = committed(start, awaitingSource=True) | {"source": False}
    second = turn("Hoo Hing", prior, source=False, mode=mode, command=command)
    state = second["assistant"]
    assert state["view"] == "document" and state.get("buyerId") == "B02"
    assert not state["emails"] and not state["questions"] and not state["citations"]
    assert [(s["action"], s["status"]) for s in state["steps"]] == [
        ("document", "choice"), ("meeting", "choice"), ("followup", "choice")]
    confirm = committed(second, awaitingSource=True) | {"source": False}
    last = turn(FILE, confirm, source=True, command={"kind": "source"}, mode=mode)["assistant"]
    assert last["buyerId"] == "B02" and len(last["questions"]) == 3
    assert [e["kind"] for e in last["emails"]] == ["followup"]
    assert "document" in last["citations"]


def test_independent_report_does_not_inherit_a_pending_file_or_email():
    start = committed(turn(FILE, source=False), awaitingSource=True) | {"source": False}
    report = turn("Progress report please.", start, source=False)["assistant"]
    assert [s["action"] for s in report["steps"]] == ["report"]
    assert not report["emails"] and not report["citations"]


@pytest.mark.parametrize("text,position,source,language,control", [
    ("用第三間，按附件準備會議問題。", 3, True, None, None),
    ("Use buyer #2. The first meeting is tomorrow.", 2, False, None, None),
    ("No file this time. Draft to the first buyer.", 1, False, None, None),
    ("Read TC-01. Compare three buyers.", 0, True, None, None),
    ("用第二間，meeting questions 改用英文。先唔寫信。", 2, False, "en", "pause"),
    ("Skip the first buyer, use the third option.", 3, False, None, None),
    ("Please write an English email to Example Bravo. No sending.", 0, False, None, None),
    ("Draft a follow-up and prepare talking points in Chinese.", 0, False, "zh", None),
    ("Hoo Hing first. Don't send anything.", 0, False, None, None),
    ("Cancel the email and prepare a report.", 0, False, None, "cancel"),
    ("First or second buyer? Prepare a meeting.", 0, False, None, None),
])
def test_only_explicit_references_reach_the_planner(text, position, source, language, control):
    data = request_data(text, source=not source)
    assert data["instruction"] == text
    assert data["references"] == dict(position=position, file=source, meetingLocale=language, emailControl=control)


def test_paused_or_completed_work_is_not_a_pending_buyer_task():
    old = {"emailState": "paused", "meetingLanguage": "en", "steps": [
        {"action": "compare", "status": "done"}, {"action": "draft", "status": "paused"},
        {"action": "meeting", "status": "choice", "reason": "select_buyer"},
        {"action": "report", "status": "ready"},
    ]}
    data = request_data("第二間", {"plan": {"assistant": old}})
    assert data["pending"] == ["meeting"]
    assert data["emailState"] == "paused"
    assert data["references"]["meetingLocale"] is None


def test_hold_file_dependency_separate_from_pending_buyer_work():
    prior = committed(turn(FILE, source=False), awaitingSource=True) | {"source": False}
    data = request_data("Hoo Hing", prior, selected=[])
    assert data["pending"] == ["meeting", "followup"]
    assert data["waitingForSource"] is True and not data["references"]["file"]
    assert data["references"]["position"] == 0


@pytest.mark.parametrize("message", [
    "First, compare the three buyers.",
    "Use the second attachment to draft a note.",
    "Look at the first page of the file.",
    "見面時問嘅第二個問題可以點改？",
    "Write an introduction to First Choice Foods.",
])
def test_numbers_outside_the_buyer_list_do_not_select_a_company(message):
    assert request_data(message)["references"]["position"] == 0
    result = turn(message, committed(turn(START)))["assistant"]
    assert not result.get("buyerId") and not result["emails"]


@pytest.mark.parametrize("reply", [
    "Second one. Just meeting questions.",
    "Option two, only a meeting agenda.",
    "用第二間，淨係準備開會問題。",
])
def test_restricting_the_choice_to_one_task_does_not_revive_pending_writing(reply):
    assert request_data(reply)["references"]["position"] == 2
    result = turn(reply, committed(turn(START)))["assistant"]
    assert result.get("buyerId") == "B02"
    assert len(result["questions"]) == 3 and not result["emails"]
    assert [s["action"] for s in result["steps"]] == ["meeting"]


def test_correction_between_writing_types_does_not_create_two_drafts():
    result = turn("Second one, draft only the introduction.", committed(turn(START)))["assistant"]
    assert result.get("buyerId") == "B02"
    assert [e["kind"] for e in result["emails"]] == ["intro"]
    assert not result["questions"]


def test_delivery_refusal_is_distinct_from_stopping_an_existing_draft():
    prior = committed(turn(START))
    result = turn("Option 2, don't send the email.", prior)["assistant"]
    assert [e["kind"] for e in result["emails"]] == ["followup"]
    assert result["emailState"] == "ready"
    assert not turn("Option 2, don't draft an email.", prior)["assistant"]["emails"]


def test_pending_draft_does_not_override_a_conflicting_name_or_changed_list():
    prior = committed(turn(START))
    for reply in ("Choose Hoo Hing and Example Unlisted Ltd.", "Hoo Hing or Longdan", "Hoo Hing, option two"):
        state = turn(reply, prior)["assistant"]
        assert "buyerId" not in state and not state["emails"]
    state = turn("Option two.", prior | {"selected": list(reversed(ORDERS))})["assistant"]
    assert "buyerId" not in state and not state["emails"]


def test_paused_or_completed_mail_never_resumes_from_a_pending_source_click():
    start = turn(FILE, source=False)
    prior = committed(start, awaitingSource=True) | {"source": False}
    stop = turn("Pause the email. Hoo Hing, please. Prepare a meeting.", prior, source=False)
    assert not stop["assistant"]["emails"] and not stop["assistant"]["questions"]
    continued = committed(stop, awaitingSource=True) | {"source": False}
    after = turn(FILE, continued, source=True, command={"kind": "source"})["assistant"]
    assert after["emailState"] == "paused" and not after["emails"]
    assert len(after["questions"]) == 3


@pytest.mark.parametrize("message,remaining", [
    ("第一間，唔使開會問題。", ["followup"]),
    ("Option 3, just meeting questions.", ["meeting"]),
    ("Use number two but skip the follow-up.", ["meeting"]),
    ("Example Alpha, please. Keep the follow-up gentle.", ["meeting", "followup"]),
    ("先唔寫信住，第二間。", ["meeting"]),
    ("Choose the second buyer, don't send the email.", ["meeting", "followup"]),
])
def test_provider_only_sees_pending_work_that_survived_the_current_edit(message, remaining):
    prior = committed(turn(START))
    assert request_data(message, prior)["pending"] == remaining
    assert [s["status"] for s in prior["plan"]["assistant"]["steps"]] == ["done", "choice", "choice"]
