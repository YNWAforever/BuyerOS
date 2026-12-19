"""Offline verification for planner v6 at c08f42552.

27 structured outputs and three sanitized rejection events, with no provider
access. The 24 exact live matches remain the score for this evaluation.
"""
import json

import httpx
import pytest

from buyeros_api.studio_pilot.assistant import _resolve
from buyeros_api.studio_pilot.go_transport import GoTransportError
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import interpret
from test_studio_pilot_acceptance import differences, grade, inputs
from test_studio_pilot_go import Server
from test_studio_pilot_go_contract import envelope, planner_call, setup_request
from test_studio_pilot_routing_study import CASES


RECORDED = {
    "Y51": ("compare draft", 0, "gentle"),
    "Y52": ("followup", 3, ""),
    "Y53": ("followup", 0, "resume gentle remember_short"),
    "Y54": ("objection meeting", 2, ""),
    "Y55": ("report", 0, "pause"),
    "Y56": None,
    "Y57": ("research", 0, ""),
    "Y58": ("draft meeting", 1, "gentle"),
    "Y59": ("clarify", 0, ""),
    "Y60": ("compare report", 0, ""),
    "E51": ("compare document meeting", 0, ""),
    "E52": ("draft meeting", 0, "gentle"),
    "E53": ("objection", 1, ""),
    "E54": ("objection meeting", 0, "resume meeting_en"),
    "E55": ("compare", 0, "pause"),
    "E56": ("research report", 0, ""),
    "E57": ("compare followup", 0, "batch"),
    "E58": ("followup", 2, "gentle"),
    "E59": ("clarify", 0, ""),
    "E60": None,
    "M51": ("document meeting followup", 0, ""),
    "M52": ("objection", 3, ""),
    "M53": ("followup report", 0, "resume gentle"),
    "M54": ("meeting", 2, "meeting_en"),
    "M55": ("compare draft", 0, ""),
    "M56": ("document", 0, "cancel"),
    "M57": ("draft meeting", 1, "gentle"),
    "M58": ("research compare", 0, ""),
    "M59": None,
    "M60": ("report", 0, "remember_short"),
}
ERROR_PATHS = {"Y56": "actions.3", "E60": "actions.2", "M59": "actions.2"}


def selection(key):
    if key in ERROR_PATHS:
        return None
    tasks, position, flags = RECORDED[key]
    return dict(actions=tasks.split(), position=position, flags=flags.split())


def test_unsupported_actions_are_not_counted_as_correct():
    assert list(RECORDED) == [c.key for c in CASES]
    assert set(ERROR_PATHS) == {key for key, value in RECORDED.items() if value is None}
    misses = [c.key for c in CASES if grade(c, selection(c.key))["modelMisses"]]
    assert misses == ["Y51", "Y56", "E60", "M59"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_no_second_call_for_an_invalid_or_incomplete_proposal(case):
    calls = []

    class Replay:
        def complete(self, *, purpose, turn_id, context, response_model, **kwargs):
            calls.append((purpose, turn_id))
            if turn_id in ERROR_PATHS:
                raise GoTransportError(stage="planner_response", issues=((ERROR_PATHS[turn_id], "literal_error"),))
            return decode(selection(turn_id), context, response_model)

    plan, mode = _resolve(*inputs(case), "simulation", Replay())
    assert calls == [("planner", case.key)]
    assert not differences(case, plan)
    assert (mode == "fallback") == (case.key in {"Y51", *ERROR_PATHS})


@pytest.mark.parametrize("text", [
    "Draft a response to the price objection from the third buyer.",
    "Draft a reply to their pricing concern from option three.",
    "Third one. I only want a follow-up, with a gentle tone.",
])
def test_recipient_survives_an_adjacent_reply_or_tone_phrase(text):
    case = next(c for c in CASES if c.key == "E53")
    req, proj, prior, allowed = inputs(case)
    plan = interpret(req.model_copy(update={"text": text}), proj, prior, allowed)
    assert plan.get("buyerId") == "c"


@pytest.mark.parametrize("text", [
    "Draft a reply to their price objection from an unknown firm.",
    "First one. I only need the follow-up email with Westfield.",
    "Second buyer, with a gentle tone, Westfield. Draft a follow-up.",
    "Draft a response to the price objection from Example Bravo or Example Alpha.",
])
def test_style_or_reply_cannot_conceal_another_recipient(text):
    req, proj, prior, allowed = inputs(next(c for c in CASES if c.key == "E53"))
    plan = interpret(req.model_copy(update={"text": text}), proj, prior, allowed)
    assert not plan.get("buyerId")
    assert not any(s["status"] == "ready" for s in plan["steps"])


def test_malformed_action_keeps_usage_separate_from_approval_and_content():
    server = Server()
    call = planner_call(*setup_request())
    server.authorize(call)
    payload = envelope(json.dumps({"actions": ["meeting", "private-invalid-label"], "flags": [], "position": 2}))
    server.response = httpx.Response(200, json=payload)
    with pytest.raises(GoTransportError) as rejected:
        server.client().complete(**call)
    error = rejected.value
    assert error.issues == (("actions.1", "literal_error"),)
    assert error.rejected_usage.input_tokens == payload["usage"]["prompt_tokens"]
    assert error.rejected_usage.output_tokens == payload["usage"]["completion_tokens"]
    assert error.rejected_usage.billing_source == "go" and error.rejected_usage.cost == 0
    assert not hasattr(error.rejected_usage, "content") and not hasattr(error.rejected_usage, "provider_ref")
    assert "private-invalid-label" not in repr(vars(error))
    with pytest.raises(GoTransportError):
        server.client().complete(**call)
    assert len(server.requests) == 1 and "received" not in server.events


def test_malformed_billing_does_not_get_a_verified_usage_record():
    server = Server()
    call = planner_call(*setup_request())
    server.authorize(call)
    payload = envelope()
    payload["usage"]["cost"] = 0.01
    server.response = httpx.Response(200, json=payload)
    with pytest.raises(GoTransportError) as rejected:
        server.client().complete(**call)
    assert rejected.value.rejected_usage is None and len(server.requests) == 1
