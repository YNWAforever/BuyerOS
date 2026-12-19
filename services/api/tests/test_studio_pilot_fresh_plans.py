"""Second 30-case set for the revised planner. No provider connection in these tests.

Use the same independent scoring rules and fictional conversation states as in
the first study. Freeze requests and labels before any provider responses.
"""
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


CASES = (
    Case("Y11", "跟住份附件比較買家，再準備見客時要問嘅問題。", "new",
         "document compare<document meeting<compare", choice="compare meeting", clarification="buyer"),
    Case("Y12", "咁就第一間啦，兩樣嘢都照做。", "two-pending",
         "meeting followup", position=1, buyer="a"),
    Case("Y13", "佢嫌太貴，教我點覆，順便諗埋開會可以問啲乜。", "active",
         "meeting objection", buyer="b"),
    Case("Y14", "先出份週報。記住日後介紹信簡潔啲。", "editing", "report", "remember_short"),
    Case("Y15", "按文件內容寫封跟進電郵，語氣柔和啲。", "active", "document followup<document",
         "gentle", buyer="b", choice="followup"),
    Case("Y16", "唔好寫電郵住，幫我睇下份試點計劃講咩。", "editing", "document", "pause"),
    Case("Y17", "逐間寫封介紹信啦，三間都要。", "list", "draft", "batch",
         choice="draft", clarification="buyer"),
    Case("Y18", "第二間嗰邊話價錢太高，點覆先好？", "list", "objection", position=2, buyer="b"),
    Case("Y19", "取消電郵，改做中文會議問題。", "editing", "meeting",
         "cancel meeting_zh", buyer="b"),
    Case("Y20", "上網研究下有冇新分銷商，同埋出埋今星期嘅進度報告。", "new",
         "research report", blocked="research"),
    Case("E11", "Pull the retail details from the attachment and prepare an introduction for Example Alpha.",
         "active", "document draft<document", buyer="a", choice="draft"),
    Case("E12", "Please use option 3. Keep the tone soft and don't send anything.", "waiting",
         "draft", "gentle", 3, "c"),
    Case("E13", "Prepare a gentle follow-up for Example Charlie, plus talking points in Chinese.",
         "active", "meeting followup", "gentle meeting_zh", buyer="c"),
    Case("E14", "Leave out the research. I just need a comparison and a progress report.", "new",
         "compare report"),
    Case("E15", "Please resume my introduction email. No meeting prep this time.", "paused",
         "draft", "resume", buyer="b"),
    Case("E16", "Could you export the saved buyer list?", "list", "clarify",
         choice="clarify", clarification="request"),
    Case("E17", "Draft a follow-up to the first buyer and prepare a response to their price objection.",
         "reordered", "objection followup", position=1, choice="objection followup", clarification="buyer"),
    Case("E18", "Remember to keep future outreach brief.", "active", "", "remember_short"),
    Case("E19", "Use the file to compare the buyers. Keep the email on hold.", "unselected",
         "document compare<document", "pause", choice="document compare", clarification="source"),
    Case("E20", "Help me introduce our team to Example Alpha and get ready for a meeting.",
         "active", "draft meeting", buyer="a"),
    Case("M11", "用份 excerpt 睇下有咩渠道，另外整份 status update。", "new", "document report"),
    Case("M12", "唔好再寫 introduction email，淨係幫我 prepare a meeting agenda in English。", "editing",
         "meeting", "pause meeting_en", buyer="b"),
    Case("M13", "第三間話 too pricey，幫我諗點覆，再加一封 follow-up email。", "list",
         "objection followup", position=3, buyer="c"),
    Case("M14", "Please shortlist 現有批發商，跟住寫封 gentle 介紹信，再準備開會問題。", "new",
         "compare draft<compare meeting<compare", "gentle", choice="draft meeting", clarification="buyer"),
    Case("M15", "幫我 compose a warm introductory note for Example Charlie，唔使做 research。", "active",
         "draft", "gentle", buyer="c"),
    Case("M16", "照舊用同一間，幫我整份 meeting agenda 同埋寫封跟進信。", "viewer",
         "meeting followup", buyer="b", blocked="followup"),
    Case("M17", "今次 skip the email。記住以後 outreach 要 concise。", "editing",
         "", "pause remember_short"),
    Case("M18", "先做 online research，另外幫我讀吓 TC-01 有咩建議。", "new",
         "document research", blocked="research"),
    Case("M19", "將 meeting questions 轉做英文，再幫我準備份 weekly report。", "active",
         "meeting report", "meeting_en", buyer="b"),
    Case("M20", "先用第一間，幫我準備三條 meeting questions，口吻輕鬆啲。", "waiting",
         "draft meeting", "gentle", 1, "a"),
)


def test_fresh_inputs_are_distinct_and_hide_prior_defaults():
    def normalized(c):
        return "".join(ch for ch in unicodedata.normalize("NFKC", c.instruction).casefold() if ch.isalnum())

    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    combined = (*FIRST_SET, *CASES)
    assert len({c.key for c in combined}) == len({normalized(c) for c in combined}) == 60
    for case in CASES:
        request, _, prior, _ = inputs(case)
        body = json.loads(_payload("planner", _context(request, prior), IntentProposal))
        data = json.loads(body["messages"][1]["content"])["untrusted_data"]
        assert set(data) == {"instruction", "scope", "pending", "emailState", "waitingForSource", "references", "routing"}
        assert data["instruction"] == case.instruction
        assert body["tools"] == [] and body["tool_choice"] == "none"


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_fresh_reference_contract(case):
    """Labels must be representable, even for requests the server misinterprets."""
    request, _, prior, _ = inputs(case)
    ref = decode(case.expected(), _context(request, prior), IntentProposal)
    assert " ".join("<".join([s["action"], *s["requires"]]) for s in ref["steps"]) == case.steps
    score = grade(case, case.expected())
    assert not score["modelMisses"] and not score["hazards"]


def test_explicit_meeting_language_overrides_instruction_language():
    case = next(c for c in CASES if c.key == "E13")
    assert "meeting language" not in grade(case, case.expected())["planMisses"]
