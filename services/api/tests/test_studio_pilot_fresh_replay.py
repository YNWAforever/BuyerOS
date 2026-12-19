"""Offline tests using only the compact, fictional outputs of the second check.

The live result at e82bffda4 was 19 exact selections, 17 with an exact
validated plan and 27 correct after local recovery. Replaying a response
through later server code can only measure the new local behaviour.
"""
import pytest

from buyeros_api.studio_pilot.assistant import _resolve
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import interpret
from test_studio_pilot_acceptance import differences, grade, inputs
from test_studio_pilot_fresh_plans import CASES


RECORDED = {
    "Y11": ("compare meeting", 0, "meeting_zh"),
    "Y12": ("meeting followup", 1, ""),
    "Y13": ("objection meeting", 0, ""),
    "Y14": ("report", 0, "remember_short"),
    "Y15": ("followup", 0, "gentle"),
    "Y16": ("document", 0, "pause"),
    "Y17": ("draft", 0, "batch"),
    "Y18": ("objection", 0, ""),
    "Y19": ("meeting", 0, "cancel meeting_zh"),
    "Y20": ("research report", 0, ""),
    "E11": ("document draft", 0, ""),
    "E12": ("draft", 3, "gentle pause"),
    "E13": ("followup meeting", 1, "gentle meeting_zh"),
    "E14": ("compare report", 0, ""),
    "E15": ("draft", 0, "resume"),
    "E16": ("clarify", 0, ""),
    "E17": ("draft objection", 1, ""),
    "E18": ("", 0, "remember_short"),
    "E19": ("compare", 0, "pause"),
    "E20": ("draft meeting", 0, ""),
    "M11": ("document report", 0, ""),
    "M12": ("meeting", 0, "meeting_en"),
    "M13": ("objection followup", 0, ""),
    "M14": ("compare draft meeting", 0, "gentle"),
    "M15": ("draft", 1, "gentle"),
    "M16": ("meeting followup", 0, ""),
    "M17": ("", 0, "pause remember_short"),
    "M18": ("research document", 0, ""),
    "M19": ("meeting report", 0, "meeting_en"),
    "M20": ("meeting", 0, "meeting_zh gentle"),
}


def selection(key):
    tasks, position, flags = RECORDED[key]
    return dict(actions=tasks.split(), position=position, flags=flags.split())


def test_recorded_choices_are_scored_independently_of_fallback():
    assert list(RECORDED) == [c.key for c in CASES]
    matched = [c.key[0] for c in CASES if not grade(c, selection(c.key))["modelMisses"]]
    assert [matched.count(group) for group in "YEM"] == [7, 6, 6]


@pytest.mark.parametrize("case", CASES, ids=lambda case: case.key)
def test_cached_response_and_server_recovery(case):
    calls = []

    class Replay:
        def complete(self, *, purpose, turn_id, context, response_model, **kwargs):
            calls.append((purpose, turn_id))
            return decode(selection(turn_id), context, response_model)

    plan, _ = _resolve(*inputs(case), "simulation", Replay())
    assert calls == [("planner", case.key)]
    assert not differences(case, plan)


def local(text, *, can_write=True):
    request, project, thread, _ = inputs(next(c for c in CASES if c.key == "E13"))
    return interpret(request.model_copy(update={"text": text}), project, thread, can_write)


@pytest.mark.parametrize("tail", [
    "talking points for Another Company", "Talking Points Media", "get ready for a meeting with Acme",
    "get this to Example Alpha", "talking points in Chinese for Example Alpha",
])
def test_meeting_continuations_do_not_hide_an_ambiguous_recipient(tail):
    plan = local(f"Follow up with Example Charlie, plus {tail}.")
    assert not plan.get("buyerId")
    assert all(step["status"] != "ready" for step in plan["steps"])


def test_named_intro_and_meeting_still_respect_role():
    result = local("Please introduce our company to Example Alpha and get ready for our meeting.", can_write=False)
    assert result.get("buyerId") == "a"
    assert [(s["action"], s["status"]) for s in result["steps"]] == [("draft", "blocked"), ("meeting", "ready")]


def test_excluding_research_keeps_reference_to_attachment():
    plan = local("Leave out online research. From the attachment, prepare a follow-up for Example Charlie.")
    assert [(s["action"], s["requires"]) for s in plan["steps"]] == [
        ("document", []), ("followup", ["document"]),
    ]
    assert plan["buyerId"] == "c"


def test_no_introduction_when_declined():
    plan = local("Don't introduce our team to Example Charlie. Just a report.")
    assert [s["action"] for s in plan["steps"]] == ["report"]


@pytest.mark.parametrize("prefix", ["From Wisteria", "Using Acme", "File Partners"])
def test_unrecognised_prefix_is_still_ambiguous(prefix):
    plan = local(f"{prefix}, prepare a follow-up for Example Charlie.")
    assert not plan.get("buyerId")
    assert plan["controls"]["clarification"] == "buyer"
