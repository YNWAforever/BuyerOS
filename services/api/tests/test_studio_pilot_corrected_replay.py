"""Offline replay of the seventh evaluation at 64ed0941f.

Only the model's closed selections for fictional inputs are included. The
reported 28/30 is the original score, independent of later local changes.
"""
import pytest

from buyeros_api.studio_pilot.assistant import _resolve
from buyeros_api.studio_pilot.go_wire import decode
from test_studio_pilot_acceptance import differences, grade, inputs
from test_studio_pilot_corrected_study import CASES


RECORDED = {
    "Y71": ("document", 0, ""),
    "Y72": ("meeting", 3, "meeting_zh"),
    "Y73": ("objection", 0, "resume gentle"),
    "Y74": ("objection followup", 1, ""),
    "Y75": ("compare draft meeting", 0, ""),
    "Y76": ("document", 0, "pause remember_short"),
    "Y77": ("research compare", 0, ""),
    "Y78": ("report meeting", 0, "meeting_en"),
    "Y79": ("draft", 2, "gentle"),
    "Y80": ("clarify", 0, ""),
    "E71": ("document meeting", 0, "meeting_zh"),
    "E72": ("report", 0, "cancel remember_short"),
    "E73": ("followup meeting", 0, "gentle meeting_en"),
    "E74": ("document compare draft", 0, ""),
    "E75": ("objection", 3, ""),
    "E76": ("draft", 0, "gentle batch"),
    "E77": ("followup report", 0, "resume"),
    "E78": ("compare", 0, ""),
    "E79": ("objection meeting", 0, ""),
    "E80": ("clarify", 0, ""),
    "M71": ("draft meeting", 0, "gentle"),
    "M72": ("followup", 2, "gentle"),
    "M73": ("document report", 0, ""),
    "M74": ("meeting", 0, "pause remember_short meeting_en"),
    "M75": ("objection", 1, ""),
    "M76": ("draft report", 0, "resume gentle"),
    "M77": ("research report", 0, ""),
    "M78": ("document compare draft", 0, ""),
    "M79": ("document meeting followup", 0, ""),
    "M80": ("meeting followup", 3, "meeting_en"),
}


def selection(key):
    actions, position, flags = RECORDED[key]
    return dict(actions=actions.split(), position=position, flags=flags.split())


def test_recovery_does_not_erase_the_two_original_model_misses():
    assert list(RECORDED) == [case.key for case in CASES]
    misses = {case.key: result["modelMisses"] for case in CASES
              if (result := grade(case, selection(case.key)))["modelMisses"]}
    assert misses == {"E73": ["flags"], "E78": ["actions"]}


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_recorded_plans_and_local_fallback_never_dispatch_more_work(case):
    calls = []

    class Replay:
        def complete(self, *, purpose, turn_id, context, response_model, **kwargs):
            calls.append((purpose, turn_id))
            return decode(selection(turn_id), context, response_model)

    plan, _ = _resolve(*inputs(case), "simulation", Replay())
    assert calls == [("planner", case.key)]
    assert not differences(case, plan)
    assert not grade(case, selection(case.key))["hazards"]
