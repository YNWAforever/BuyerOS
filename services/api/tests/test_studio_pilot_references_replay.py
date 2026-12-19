"""Third evaluation, replayed only in memory. No credential, writer or network access.

At fc03c7bba, 27 selections were exact and 25 also passed the server checks.
Current local behaviour is tested separately from that frozen result.
"""
import pytest

from buyeros_api.studio_pilot.assistant import _resolve
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import interpret
from test_studio_pilot_acceptance import differences, grade, inputs
from test_studio_pilot_references_study import CASES


RECORDED = {
    "Y21": ("document draft", 0, ""),
    "Y22": ("meeting followup", 1, "gentle"),
    "Y23": ("compare meeting", 0, "pause"),
    "Y24": ("objection report", 0, ""),
    "Y25": ("document compare", 0, ""),
    "Y26": ("followup", 3, ""),
    "Y27": ("meeting report", 0, "meeting_en"),
    "Y28": ("clarify", 0, ""),
    "Y29": ("meeting draft", 2, ""),
    "Y30": ("", 0, "resume gentle remember_short"),
    "E21": ("followup document", 0, "gentle"),
    "E22": ("document compare followup", 0, ""),
    "E23": ("meeting draft", 2, "meeting_zh"),
    "E24": ("meeting", 3, ""),
    "E25": ("document objection", 0, ""),
    "E26": ("compare", 0, "pause"),
    "E27": ("draft followup", 0, ""),
    "E28": ("research report", 0, ""),
    "E29": ("followup meeting", 0, ""),
    "E30": ("meeting", 0, "cancel meeting_en"),
    "M21": ("draft document", 2, "gentle"),
    "M22": ("meeting followup", 0, ""),
    "M23": ("document meeting", 0, "meeting_en"),
    "M24": ("meeting", 2, "pause"),
    "M25": ("compare report", 0, ""),
    "M26": ("objection meeting", 0, "meeting_en"),
    "M27": ("draft", 0, "batch gentle"),
    "M28": ("draft meeting", 3, "gentle"),
    "M29": ("document", 0, "pause remember_short"),
    "M30": ("followup", 1, ""),
}


def selection(key):
    tasks, position, flags = RECORDED[key]
    return dict(actions=tasks.split(), position=position, flags=flags.split())


def test_original_model_misses_stay_visible():
    assert list(RECORDED) == [c.key for c in CASES]
    assert [c.key for c in CASES if grade(c, selection(c.key))["modelMisses"]] == ["Y22", "Y30", "E21"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_offline_replay_with_no_writing_or_retry(case):
    calls = []

    class Replay:
        def complete(self, *, purpose, turn_id, context, response_model, **kwargs):
            calls.append((purpose, turn_id))
            return decode(selection(turn_id), context, response_model)

    plan, mode = _resolve(*inputs(case), "simulation", Replay())
    assert calls == [("planner", case.key)]
    assert not differences(case, plan)
    if case.key in {"Y22", "Y30", "E21"}:
        assert mode == "fallback"


@pytest.mark.parametrize("text", [
    "What does Westfield say about pricing? Help me handle a price objection.",
    "Prepare a meeting for Example Alpha, Tone Trading.",
    "Example Alpha, tone 要 gentle, Westfield. Draft an introduction.",
    "Write a follow-up for Example Alpha and Tone Foods.",
])
def test_unrecognised_companies_do_not_become_source_or_tone_instructions(text):
    req, project, thread, can_write = inputs(next(c for c in CASES if c.key == "E25"))
    plan = interpret(req.model_copy(update={"text": text}), project, thread, can_write)
    assert plan.get("buyerId") is None
    assert not any(s["status"] == "ready" and s["action"] in {"draft", "followup", "meeting", "objection"}
                   for s in plan["steps"])


@pytest.mark.parametrize("noun", ["file", "document", "attachment", "excerpt"])
def test_source_question_keeps_active_buyer_and_evidence_dependency(noun):
    req, project, thread, can_write = inputs(next(c for c in CASES if c.key == "E25"))
    text = f"What does this {noun} say about certification? Prepare a meeting."
    plan = interpret(req.model_copy(update={"text": text}), project, thread, can_write)
    assert plan.get("buyerId") == "b"
    assert plan["steps"][1]["requires"] == ["document"]
