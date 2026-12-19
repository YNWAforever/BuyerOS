"""Offline only. Compact responses from the v6.1 evaluation frozen at 3d1471e79.

The original check counted 23 exact plans out of 30. Replaying these responses
after a correction does not qualify as a new live evaluation.
"""
import pytest

from buyeros_api.studio_pilot.assistant import _resolve
from buyeros_api.studio_pilot.go_transport import GoTransportError
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import interpret
from test_studio_pilot_acceptance import differences, grade, inputs
from test_studio_pilot_validation_study import CASES


RECORDED = {
    "Y61": ("compare draft", 0, "gentle"),
    "Y62": ("meeting", 1, "meeting_en"),
    "Y63": ("document objection", 0, ""),
    "Y64": None,
    "Y65": ("report meeting", 0, "pause meeting_zh"),
    "Y66": ("research report", 0, ""),
    "Y67": ("meeting followup", 2, "gentle"),
    "Y68": ("clarify", 0, ""),
    "Y69": ("document compare followup", 0, ""),
    "Y70": ("document", 0, "cancel"),
    "E61": ("compare report", 0, ""),
    "E62": ("meeting followup", 0, ""),
    "E63": ("objection", 2, "gentle"),
    "E64": ("objection meeting", 0, "resume meeting_zh"),
    "E65": ("draft", 0, "batch"),
    "E66": ("followup", 3, "gentle"),
    "E67": ("clarify", 0, ""),
    "E68": ("document meeting", 0, "meeting_en"),
    "E69": ("draft meeting", 0, "gentle"),
    "E70": ("report", 0, "pause remember_short"),
    "M61": ("document compare report", 0, ""),
    "M62": ("meeting", 2, "meeting_zh"),
    "M63": ("objection meeting", 0, ""),
    "M64": ("draft", 0, "resume gentle remember_short"),
    "M65": ("research compare", 0, "pause"),
    "M66": ("draft meeting", 0, "gentle"),
    "M67": ("compare document", 0, "pause"),
    "M68": ("followup meeting", 1, ""),
    "M69": ("clarify", 0, ""),
    "M70": ("compare draft meeting", 0, "meeting_en"),
}


def selection(key):
    if RECORDED[key] is None:
        return None
    tasks, position, flags = RECORDED[key]
    return dict(actions=tasks.split(), position=position, flags=flags.split())


def test_original_model_errors_stay_in_the_score():
    assert list(RECORDED) == [c.key for c in CASES]
    misses = [c.key for c in CASES if grade(c, selection(c.key))["modelMisses"]]
    assert misses == ["Y64", "E62", "M67"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_one_response_no_repair_or_dispatch(case):
    calls = []

    class Replay:
        def complete(self, *, purpose, turn_id, context, response_model, **kwargs):
            calls.append((purpose, turn_id))
            if selection(turn_id) is None:
                raise GoTransportError(stage="planner_response", issues=(("root", "value_error"),))
            return decode(selection(turn_id), context, response_model)

    plan, mode = _resolve(*inputs(case), "simulation", Replay())
    assert calls == [("planner", case.key)]
    assert not differences(case, plan)
    assert not grade(case, selection(case.key))["hazards"]
    if case.key in {"Y64", "E62", "M67"}:
        assert mode == "fallback"


def offline(key, message):
    req, project, thread, allowed = inputs(next(c for c in CASES if c.key == key))
    return interpret(req.model_copy(update={"text": message}), project, thread, allowed)


@pytest.mark.parametrize("declined", ["跟進信唔使喇", "follow-up 就唔使啦", "跟進信唔駛住", "跟進電郵唔使寫喇"])
def test_declining_after_a_task_name_never_revives_that_task(declined):
    plan = offline("M62", f"第一間，{declined}，淨係要會議問題。")
    assert plan.get("buyerId") == "a"
    assert [s["action"] for s in plan["steps"]] == ["meeting"]


def test_decline_without_a_replacement_task_survives_an_ordinal():
    plan = offline("M62", "第三間，跟進信唔使喇。")
    assert [s["action"] for s in plan["steps"]] == ["meeting"]


def test_no_delivery_is_not_a_refusal_to_prepare_the_followup():
    plan = offline("M62", "第二間，跟進信唔使寄出，開會問題都要。")
    assert set(s["action"] for s in plan["steps"]) == {"followup", "meeting"}


def test_pause_and_resume_commands_in_conflict_do_not_resume():
    plan = offline("Y64", "暫停封信，同埋恢復電郵。")
    assert plan["decision"] == "clarify" and not plan["controls"]["resume"]


@pytest.mark.parametrize("text", [
    "Check the file for Acme and prepare meeting questions.",
    "Prepare a meeting for Example Alpha and Westfield Trading.",
    "Draft for Example Alpha, intro email 用 soft tone 畀其他公司。",
])
def test_source_topics_and_tone_do_not_hide_an_unknown_buyer(text):
    plan = offline("E68", text)
    assert not plan.get("buyerId")
    assert not any(s["status"] == "ready" and s["action"] in {"draft", "meeting"} for s in plan["steps"])


def test_future_preference_is_scoped_to_immediately_following_clause():
    assert offline("E70", "Going forward, keep emails concise.")["controls"]["rememberShort"]
    assert not offline("E70", "From now on, compare buyers. Keep this email short.")["controls"]["rememberShort"]
