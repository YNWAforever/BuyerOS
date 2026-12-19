"""Offline replay of the fictional 13 Dec 2026 planner check at 121775cf1.

Only the model's compact selections are retained. No keys, billing records,
provider identifiers, writer calls or network transport. A corrected fallback
does not change the original live score or test a revised model prompt.
"""
from copy import deepcopy
import json

import pytest

from buyeros_api.studio_pilot.assistant import _context, _resolve
from buyeros_api.studio_pilot.go_transport import _payload, payload_digest
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import IntentProposal, interpret
from test_studio_pilot_acceptance import CASES, differences, grade, inputs


RECORDED = {
    "Y01": ("document", 0, ""),
    "Y02": ("document compare draft", 0, ""),
    "Y03": ("document draft meeting", 3, "gentle meeting_zh"),
    "Y04": ("meeting", 0, "pause meeting_en"),
    "Y05": ("objection draft", 2, ""),
    "Y06": ("compare", 0, ""),
    "Y07": ("draft", 0, "resume gentle"),
    "Y08": ("draft meeting", 1, "meeting_zh"),
    "Y09": ("report", 0, ""),
    "Y10": ("", 2, "cancel remember_short"),
    "E01": ("document report", 0, ""),
    "E02": ("compare meeting", 0, "meeting_en"),
    "E03": ("meeting followup", 3, ""),
    "E04": ("report", 0, "pause"),
    "E05": ("draft", 2, "gentle"),
    "E06": ("research compare", 0, ""),
    "E07": ("draft", 0, "batch"),
    "E08": ("objection", 0, ""),
    "E09": ("draft", 2, ""),
    "E10": ("draft meeting", 2, "meeting_en"),
    "M01": ("document draft", 0, ""),
    "M02": ("followup", 2, "gentle"),
    "M03": ("meeting", 0, "meeting_zh remember_short pause"),
    "M04": ("meeting", 0, "meeting_en"),
    "M05": ("objection", 2, ""),
    "M06": ("document meeting", 0, "meeting_zh"),
    "M07": ("compare", 0, ""),
    "M08": ("draft", 2, ""),
    "M09": ("report", 0, "cancel"),
    "M10": ("draft meeting", 0, "resume meeting_en"),
}


def selection(key):
    actions, position, flags = RECORDED[key]
    return dict(actions=actions.split(), position=position, flags=flags.split())


def test_scoring_separates_model_performance_from_local_corrections():
    assert list(RECORDED) == [c.key for c in CASES]
    hits = [c.key[0] for c in CASES if grade(c, selection(c.key))["hit"]]
    assert [hits.count(group) for group in "YEM"] == [6, 5, 6]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_cached_plan_or_safe_fallback_never_uses_a_second_call(case):
    request, project, prior, can_write = inputs(case)
    before = deepcopy(prior)
    calls = []

    class Replay:
        def complete(self, *, purpose, turn_id, context, response_model, **kwargs):
            calls.append((purpose, turn_id))
            return decode(selection(turn_id), context, response_model)

    plan, mode = _resolve(request, project, prior, can_write, "simulation", Replay())
    assert calls == [("planner", case.key)] and prior == before
    if selection(case.key)["position"] != case.position:
        assert mode == "fallback"
    assert not differences(case, plan)


def test_defaults_are_not_presented_to_planner_as_seller_instructions():
    req, _, prior, _ = inputs(next(c for c in CASES if c.key == "E05"))
    context = _context(req, prior)
    args = dict(purpose="planner", context=context, response_model=IntentProposal)
    envelope = json.loads(_payload(**args))
    data = json.loads(envelope["messages"][1]["content"])["untrusted_data"]
    assert set(data) == {"instruction", "pending", "emailState", "waitingForSource", "references", "scope", "routing"}
    assert data["instruction"] == req.text
    assert len(data["scope"]) == 64
    # Hidden defaults are still part of the one-use payload authorization.
    for field, value in dict(activePosition=3, meetingLanguage="zh", sourceSelected=False, choices=[]).items():
        changed = args | {"context": context | {field: value}}
        assert payload_digest(**args) != payload_digest(**changed)


@pytest.mark.parametrize("text", [
    "Don't write an opening note to Example Charlie.",
    "No opening note to Example Charlie, just a progress update.",
    "Send an opening note to Example Charlie.",
    "Write an opening note to Unknown Foods.",
    "Write an opening note to Example Alpha and Example Bravo.",
    "Write an opening note to Example Charlie, but don't draft the email.",
])
def test_opening_note_fallback_does_not_assume_an_addressee_or_permission(text):
    req, project, prior, _ = inputs(next(c for c in CASES if c.key == "E05"))
    plan = interpret(req.model_copy(update={"text": text}), project, prior, True)
    assert not any(s["action"] == "draft" and s["status"] == "ready" for s in plan["steps"])


@pytest.mark.parametrize("correction,flag", [
    ("But no note for now.", "pause"),
    ("Actually, skip the note.", "pause"),
    ("Cancel that note.", "cancel"),
])
def test_correction_in_the_same_message_still_stops_a_named_intro(correction, flag):
    req, project, prior, _ = inputs(next(c for c in CASES if c.key == "E05"))
    req = req.model_copy(update={"text": "Write an opening note to Example Alpha. " + correction})
    plan = interpret(req, project, prior, True)
    assert plan["controls"][flag] and not plan["brief"]["email"] and not plan["steps"]


def test_different_wording_respects_viewer_restrictions_and_named_buyer():
    req, project, prior, _ = inputs(next(c for c in CASES if c.key == "E05"))
    req = req.model_copy(update={"text": "Please compose a warm introductory note for Example Alpha."})
    plan = interpret(req, project, prior, False)
    assert plan.get("buyerId") == "a" and plan["controls"]["gentle"]
    assert [(s["action"], s["status"]) for s in plan["steps"]] == [("draft", "blocked")]
