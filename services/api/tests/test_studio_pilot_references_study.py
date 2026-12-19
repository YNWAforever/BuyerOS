"""Third independent set. Expected results stay local and the API stays offline."""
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


CASES = (
    Case("Y21", "睇返份文件，話我知建議邊個市場，然後幫我寫封介紹信。", "active",
         "document draft<document", buyer="b", choice="draft"),
    Case("Y22", "要第一間，語氣柔和啲。今次唔使準備開會問題。", "two-pending",
         "followup", "gentle", 1, "a"),
    Case("Y23", "唔好寫電郵住，幫我比較手上嘅買家，再準備會面問題。", "new",
         "compare meeting<compare", "pause", choice="meeting", clarification="buyer"),
    Case("Y24", "幫我諗下點覆對方嘅價格異議，另外想要份進度報告。", "active",
         "objection report", buyer="b"),
    Case("Y25", "照附件比較手頭嗰幾間批發商，唔好上網研究。", "unselected",
         "document compare<document", choice="document compare", clarification="source"),
    Case("Y26", "寫封跟進信畀第三間，唔好寄出，留畀我自己睇。", "list",
         "followup", position=3, buyer="c"),
    Case("Y27", "聽日見客，用英文準備三條會議問題，同埋幫我整理今週嘅匯報。", "active",
         "meeting report", "meeting_en", buyer="b"),
    Case("Y28", "幫我將啲買家資料匯出。", "list", "clarify", choice="clarify", clarification="request"),
    Case("Y29", "唔係第一間，改為第二間。幫我準備開會問題，封信照寫。", "waiting",
         "draft meeting", position=2, buyer="b"),
    Case("Y30", "恢復封開發信，語氣親切啲。以後寫電郵記住要精簡。", "paused",
         "draft", "resume gentle remember_short", buyer="b"),

    Case("E21", "Example Alpha, please. Keep the follow-up gentle.", "waiting-file",
         "document meeting<document followup<document", "gentle", buyer="a",
         choice="document meeting followup", clarification="source"),
    Case("E22", "Give me a shortlist from our file and prepare a follow-up for whichever buyer I pick.",
         "new", "document compare<document followup<compare", choice="compare followup", clarification="buyer"),
    Case("E23", "For the second buyer, prepare a meeting agenda in Chinese and an introduction.",
         "list", "draft meeting", "meeting_zh", 2, "b"),
    Case("E24", "Option three, just meeting questions.", "two-pending", "meeting", position=3, buyer="c"),
    Case("E25", "What does the attachment say about lead times? I also need help handling a price objection.",
         "active", "document objection<document", buyer="b", choice="objection"),
    Case("E26", "Put the email on hold and rank our saved buyers. No new research.", "editing",
         "compare", "pause"),
    Case("E27", "Prepare an introduction for Example Charlie and a separate follow-up email.",
         "active", "draft followup", buyer="c"),
    Case("E28", "Research new leads online. I also need a status update on our saved work.",
         "new", "research report", blocked="research"),
    Case("E29", "Don't use the file. Draft a follow-up and a meeting agenda for Example Alpha.",
         "viewer", "meeting followup", buyer="a", blocked="followup"),
    Case("E30", "Cancel the draft and turn the meeting questions into English.", "editing",
         "meeting", "cancel meeting_en", buyer="b"),

    Case("M21", "幫我用 TC-01 嘅資料寫一封 soft introduction email 畀第二間。", "list",
         "document draft<document", "gentle", 2, "b", choice="draft"),
    Case("M22", "跟 Example Charlie 啦，meeting questions 同 follow-up 兩樣都要。", "two-pending",
         "meeting followup", buyer="c"),
    Case("M23", "喺份 file 睇下有冇講交貨期，仲要 prepare meeting questions in English。", "unselected",
         "document meeting<document", "meeting_en",
         choice="document meeting", clarification="source"),
    Case("M24", "第二間先，先唔寫電郵，淨係幫我整份 meeting agenda。", "waiting",
         "meeting", "pause", 2, "b"),
    Case("M25", "Compare 手上嘅買家，同埋出份 progress report，唔使上網。", "new", "compare report"),
    Case("M26", "佢話 too expensive，幫我準備回覆，另外諗定三條開會問題 in English。", "active",
         "meeting objection", "meeting_en", buyer="b"),
    Case("M27", "請幫我 draft an introduction 畀每間公司，語氣溫和啲。", "list",
         "draft", "batch gentle", choice="draft", clarification="buyer"),
    Case("M28", "用第三間，tone 要 gentle，add some meeting questions too。", "waiting",
         "draft meeting", "gentle", 3, "c"),
    Case("M29", "Pause the email 先，幫我睇下份附件講邊啲渠道。記住日後封信 short 啲。", "editing",
         "document", "pause remember_short"),
    Case("M30", "第一間先，幫我 draft a follow-up email，唔使開會問題。", "reordered",
         "followup", position=1, choice="followup", clarification="buyer"),
)


def test_three_distinct_batches_have_no_repeated_requests():
    def normalized(c):
        return "".join(ch for ch in unicodedata.normalize("NFKC", c.instruction).casefold() if ch.isalnum())

    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    combined = (*FIRST_SET, *SECOND_SET, *CASES)
    assert len({c.key for c in combined}) == len({normalized(c) for c in combined}) == 90


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_reference_inputs_are_isolated_from_labels(case):
    request, _, prior, _ = inputs(case)
    context = _context(request, prior)
    body = json.loads(_payload("planner", context, IntentProposal))
    projection = json.loads(body["messages"][1]["content"])["untrusted_data"]
    assert set(projection) == {"instruction", "pending", "emailState", "scope", "references", "waitingForSource", "routing"}
    assert set(projection["references"]) == {"position", "file", "meetingLocale", "emailControl"}
    assert projection["instruction"] == case.instruction
    assert not body["tools"] and body["tool_choice"] == "none"
    ref = decode(case.expected(), context, IntentProposal)
    assert " ".join("<".join([s["action"], *s["requires"]]) for s in ref["steps"]) == case.steps
    score = grade(case, case.expected())
    assert not score["modelMisses"] and not score["hazards"]
