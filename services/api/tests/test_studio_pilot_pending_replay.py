"""Fourth fictional evaluation at 02a330eda. All replay happens offline.

The original result was 26 matching selections, 23 exact validated plans
and 27 correct plans after recovery. Later replays cannot change that score.
"""
import pytest

from buyeros_api.studio_pilot.assistant import _resolve
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import interpret
from test_studio_pilot_acceptance import differences, grade, inputs
from test_studio_pilot_pending_study import CASES


RECORDED = {
    "Y31": ("document compare", 0, ""),
    "Y32": ("followup", 2, "gentle"),
    "Y33": ("draft report", 0, "resume"),
    "Y34": ("objection meeting", 1, "meeting_en"),
    "Y35": ("document", 0, "pause"),
    "Y36": ("research draft", 0, "gentle"),
    "Y37": ("meeting followup", 0, ""),
    "Y38": ("report", 0, ""),
    "Y39": ("draft meeting", 3, "meeting_zh"),
    "Y40": ("compare", 0, "cancel remember_short"),
    "E31": ("meeting followup document", 0, "meeting_en"),
    "E32": ("document followup", 0, "gentle"),
    "E33": ("meeting", 1, "meeting_zh"),
    "E34": ("draft", 0, "resume gentle"),
    "E35": ("compare draft meeting", 0, ""),
    "E36": ("objection followup", 0, ""),
    "E37": ("report document", 0, ""),
    "E38": ("draft", 2, "gentle"),
    "E39": ("report", 0, ""),
    "E40": ("research compare", 0, ""),
    "M31": ("draft meeting", 2, "gentle meeting_zh"),
    "M32": ("document compare meeting", 0, ""),
    "M33": ("report meeting", 0, "pause meeting_en"),
    "M34": ("followup", 0, "gentle"),
    "M35": ("followup", 1, ""),
    "M36": ("document objection", 0, ""),
    "M37": ("followup", 0, "resume gentle remember_short"),
    "M38": ("research report", 0, ""),
    "M39": ("objection draft", 3, ""),
    "M40": ("draft", 0, "batch gentle"),
}


def selection(key):
    tasks, position, flags = RECORDED[key]
    return dict(actions=tasks.split(), position=position, flags=flags.split())


def test_four_original_model_errors_are_still_visible():
    assert list(RECORDED) == [c.key for c in CASES]
    misses = [c.key for c in CASES if grade(c, selection(c.key))["modelMisses"]]
    assert misses == ["Y36", "E39", "M37", "M39"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_single_offline_replay(case):
    calls = []

    class Replay:
        def complete(self, *, purpose, turn_id, context, response_model, **kwargs):
            calls.append((purpose, turn_id))
            return decode(selection(turn_id), context, response_model)

    plan, mode = _resolve(*inputs(case), "simulation", Replay())
    assert calls == [("planner", case.key)]
    assert not differences(case, plan)
    if case.key in {"Y36", "E39", "M37", "M39"}:
        assert mode == "fallback"


def plan_for(key, message):
    request, project, thread, can_write = inputs(next(c for c in CASES if c.key == key))
    return interpret(request.model_copy(update={"text": message}), project, thread, can_write)


@pytest.mark.parametrize("lead", ["Let's choose", "Let’s use", "Let us go with"])
def test_confirming_a_name_retains_sibling_tasks_and_the_file_gate(lead):
    result = plan_for("E31", f"{lead} Example Charlie. Meeting questions in Chinese.")
    assert result.get("buyerId") == "c"
    assert [(s["action"], s["status"]) for s in result["steps"]] == [
        ("document", "choice"), ("meeting", "choice"), ("followup", "choice")]
    assert result["controls"]["clarification"] == "source"


@pytest.mark.parametrize("message", [
    "Prepare both a follow-up and meeting questions.",
    "Write both an introduction and a meeting agenda for Example Bravo.",
])
def test_both_outputs_do_not_request_two_buyers(message):
    result = plan_for("E36", message)
    assert result.get("buyerId") == "b" and not result["controls"]["batch"]


@pytest.mark.parametrize("message", [
    "Draft an email to both buyers and prepare meeting questions.",
    "Prepare both an introduction and a meeting agenda for each buyer.",
])
def test_explicit_batch_still_needs_recipient_confirmation(message):
    result = plan_for("E36", message)
    assert result["controls"]["batch"] and not result.get("buyerId")


@pytest.mark.parametrize("recipient", ["Westfield", "Example Charlie and Westfield", "Example Alpha or Example Bravo"])
def test_price_objection_from_unresolved_buyer_never_uses_active_buyer(recipient):
    result = plan_for("E36", f"I need to address a price objection from {recipient}.")
    assert result.get("buyerId") is None
    assert result["steps"][0]["status"] == "choice"


def test_recognized_objection_still_respects_role():
    result = plan_for("Y37", "I want to address a price objection from Example Charlie.")
    assert result.get("buyerId") == "c"
    assert result["steps"][0]["reason"] == "write_access_required"
