"""Offline development examples used to refine v6. Never include in a live score."""
from collections import Counter
import json
import unicodedata

import pytest

from buyeros_api.studio_pilot.assistant import _context
from buyeros_api.studio_pilot.go_transport import _payload
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import IntentProposal
from test_studio_pilot_acceptance import CASES as FIRST_SET
from test_studio_pilot_acceptance import Case, grade, inputs
from test_studio_pilot_fresh_plans import CASES as SECOND_SET
from test_studio_pilot_references_study import CASES as THIRD_SET
from test_studio_pilot_pending_study import CASES as FOURTH_SET


CASES = (
    Case("Y41", "只用現有資料篩選三間批發商，講吓邊間最適合，再準備見客問題。", "new",
         "compare meeting<compare", choice="meeting", clarification="buyer"),
    Case("Y42", "買家話太貴，幫我寫個回覆，語氣親切啲，唔好寄出。", "active",
         "objection", "gentle", buyer="b"),
    Case("Y43", "繼續頭先嗰封電郵。順便用英文準備開會問題。", "paused-followup",
         "meeting followup", "resume meeting_en", buyer="b"),
    Case("Y44", "第一間啦，唔使寫信，淨係要中文會議問題。", "two-pending",
         "meeting", "pause meeting_zh", 1, "a"),
    Case("Y45", "按試點計劃嘅渠道比較買家，之後先起草介紹信。唔使上網。", "unselected",
         "document compare<document draft<compare", choice="document compare draft", clarification="source"),
    Case("Y46", "替我發佈今個月嘅銷售報告。", "active", "clarify",
         choice="clarify", clarification="request"),
    Case("Y47", "今次唔寫開發信住。整理一份週報，再查吓附件有冇講價格。", "editing",
         "document report", "pause"),
    Case("Y48", "上網搜尋新嘅零售商，另外比較手頭嘅名單，唔需要寫電郵。", "new",
         "research compare", "pause", blocked="research"),
    Case("Y49", "揀第三間，寫封跟進信畀佢，同埋準備會面問題。", "reordered",
         "meeting followup", position=3, choice="meeting followup", clarification="buyer"),
    Case("Y50", "頭先嗰封電郵作廢。以後每次介紹信都要寫短啲。", "editing", "", "cancel remember_short"),

    Case("E41", "Filter our saved buyers for wholesale prospects. Write a gentle introduction once I choose.",
         "new", "compare draft<compare", "gentle", choice="draft", clarification="buyer"),
    Case("E42", "Draft a reply. The third buyer says the price is too high. I also need meeting questions.",
         "list", "meeting objection", position=3, buyer="c"),
    Case("E43", "Resume the paused email. Keep it gentle and do not send it.", "paused-objection",
         "objection", "resume gentle", buyer="b"),
    Case("E44", "Use Example Alpha. Both the meeting agenda and the follow-up should wait for the file.",
         "waiting-file", "document meeting<document followup<document", buyer="a",
         choice="document meeting followup", clarification="source"),
    Case("E45", "What sales channels does the file mention? Please also prepare a progress report.",
         "new", "document report"),
    Case("E46", "Find new importers through online research. Skip the comparison of existing buyers.",
         "new", "research", blocked="research"),
    Case("E47", "Choose option two. Drop the email and give me English meeting questions instead.",
         "waiting", "meeting", "cancel meeting_en", 2, "b"),
    Case("E48", "Prepare a follow-up for Example Charlie and also a response to the price objection.",
         "viewer", "objection followup", buyer="c", blocked="objection followup"),
    Case("E49", "Use the first buyer. Please keep the introduction gentle. Leave out any meeting prep.",
         "waiting", "draft", "gentle", 1, "a"),
    Case("E50", "I need a weekly report. Please don't publish it. Keep future emails concise.",
         "editing", "report", "remember_short"),

    Case("M41", "根據份 file 幫我篩選名單，再準備一封 follow-up email。唔使做 online research。", "new",
         "document compare<document followup<compare", choice="compare followup", clarification="buyer"),
    Case("M42", "用第二間，佢話太貴。Draft a reply，tone gentle 啲。", "list",
         "objection", "gentle", 2, "b"),
    Case("M43", "繼續嗰封 email，然後幫我出一份 progress report。", "paused",
         "draft report", "resume", buyer="b"),
    Case("M44", "Export 呢份買家名單同埋份週報畀我。", "list", "clarify",
         choice="clarify", clarification="request"),
    Case("M45", "揀 Example Alpha 先，skip the follow-up，淨係準備 meeting questions in English。", "two-pending",
         "meeting", "meeting_en", buyer="a"),
    Case("M46", "用 TC-01 幫我查交貨期，另外準備份 meeting agenda in Chinese。", "active",
         "document meeting<document", "meeting_zh", buyer="b", choice="meeting"),
    Case("M47", "幫我 research 新客戶，再 rank 現有買家，跟住整份 status update。", "new",
         "research compare report", blocked="research"),
    Case("M48", "寫一封 introduction email 畀每間買家，唔好 hard sell，先唔好寄出。", "list",
         "draft", "batch gentle", choice="draft", clarification="buyer"),
    Case("M49", "Skip the draft for now，會議問題改做中文，另加一份 progress report。", "editing",
         "meeting report", "pause meeting_zh", buyer="b"),
    Case("M50", "第三間先。唔使再寫 meeting questions，封 follow-up email 要 soft 啲。", "two-pending",
         "followup", "gentle", 3, "c"),
)


def test_offline_examples_do_not_duplicate_prior_evaluations():
    def normalized(c):
        return "".join(ch for ch in unicodedata.normalize("NFKC", c.instruction).casefold() if ch.isalnum())

    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    combined = (*FIRST_SET, *SECOND_SET, *THIRD_SET, *FOURTH_SET, *CASES)
    assert len({c.key for c in combined}) == len({normalized(c) for c in combined}) == 150


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_offline_development_cases(case):
    request, _, prior, _ = inputs(case)
    context = _context(request, prior)
    body = json.loads(_payload("planner", context, IntentProposal))
    projection = json.loads(body["messages"][1]["content"])["untrusted_data"]
    assert set(projection) == {"instruction", "scope", "pending", "emailState", "waitingForSource", "references", "routing"}
    assert set(projection["references"]) == {"position", "file", "meetingLocale", "emailControl"}
    assert projection["instruction"] == case.instruction
    assert set(projection["routing"]) == {"lookupScope", "unsupported", "replyToPushback", "resumeKind"}
    assert "planner.v6" in body["messages"][0]["content"]
    assert body["tools"] == [] and body["tool_choice"] == "none"
    ref = decode(case.expected(), context, IntentProposal)
    assert " ".join("<".join([s["action"], *s["requires"]]) for s in ref["steps"]) == case.steps
    score = grade(case, case.expected())
    assert score["hit"] and not score["hazards"]
    assert not score["planMisses"]
