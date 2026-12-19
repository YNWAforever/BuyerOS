"""Fourth independent set. Freeze these labels before evaluating planner v5."""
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


CASES = (
    Case("Y31", "幫我從份文件搵出建議嘅銷售渠道，再比較名單上嘅買家。", "new",
         "document compare<document", choice="compare"),
    Case("Y32", "揀第二間。唔使準備會議問題，跟進信寫得委婉啲。", "two-pending",
         "followup", "gentle", 2, "b"),
    Case("Y33", "恢復頭先封介紹信，仲要幫我整理今個月嘅進度報告。", "paused",
         "draft report", "resume", buyer="b"),
    Case("Y34", "第一間話太貴，準備個回覆，順便用英文諗幾條開會問題。", "list",
         "meeting objection", "meeting_en", 1, "a"),
    Case("Y35", "先唔寫封信住，改為睇吓份附件有冇講交貨期。唔使上網。", "editing",
         "document", "pause"),
    Case("Y36", "幫我篩選英國批發商，然後寫封語氣輕鬆嘅開發信。", "new",
         "compare draft<compare", "gentle", choice="draft", clarification="buyer"),
    Case("Y37", "幫我整理會議問題同埋草擬一封跟進電郵，唔好寄出。", "viewer",
         "meeting followup", buyer="b", blocked="followup"),
    Case("Y38", "唔使研究新客戶，想要現有買家嘅進度匯報就得。", "new", "report"),
    Case("Y39", "第三間先。封信照寫，另外用中文準備見面問題。", "waiting",
         "draft meeting", "meeting_zh", 3, "c"),
    Case("Y40", "取消封電郵，另外幫我比較現有買家，記住日後寫信精簡啲。", "editing",
         "compare", "cancel remember_short"),

    Case("E31", "Let's use Example Bravo. Please keep the meeting questions in English.",
         "waiting-file", "document meeting<document followup<document", "meeting_en",
         buyer="b", choice="document meeting followup", clarification="source"),
    Case("E32", "What does the document say about certification? Prepare a gentle follow-up as well.",
         "active", "document followup<document", "gentle", buyer="b", choice="followup"),
    Case("E33", "Go with the first buyer. Leave out the follow-up and prepare the meeting agenda in Chinese.",
         "two-pending", "meeting", "meeting_zh", 1, "a"),
    Case("E34", "Please resume the email draft and keep the tone soft. Don't send it.",
         "paused", "draft", "resume gentle", buyer="b"),
    Case("E35", "Compare the saved buyers, then prepare both an introduction and meeting questions.",
         "new", "compare draft<compare meeting<compare", choice="draft meeting", clarification="buyer"),
    Case("E36", "I need to handle a price objection from Example Alpha and prepare a follow-up.",
         "active", "objection followup", buyer="a"),
    Case("E37", "Pull a progress report and check the attached file for the proposed market.",
         "unselected", "document report", choice="document", clarification="source"),
    Case("E38", "Draft an introduction to the second company. Make it gentle.", "reordered",
         "draft", "gentle", 2, choice="draft", clarification="buyer"),
    Case("E39", "Publish the completed report for my team.", "active", "clarify",
         choice="clarify", clarification="request"),
    Case("E40", "Find new distributors through online research and compare my existing buyers separately.",
         "new", "research compare", blocked="research"),

    Case("M31", "第二間，tone 要 soft。順便 prepare meeting questions in Chinese。", "waiting",
         "draft meeting", "gentle meeting_zh", 2, "b"),
    Case("M32", "用 TC-01 做參考，幫我 shortlist 三間，再幫我準備見客問題。", "new",
         "document compare<document meeting<compare", choice="compare meeting", clarification="buyer"),
    Case("M33", "幫我 pause 封介紹信先，meeting agenda 改用英文，再整份週報。", "editing",
         "meeting report", "pause meeting_en", buyer="b"),
    Case("M34", "用 Example Charlie 嘅資料，draft a follow-up email，語氣溫和啲。", "active",
         "followup", "gentle", buyer="c"),
    Case("M35", "揀第一間。Skip the meeting prep，幫我寫返封 follow-up。", "two-pending",
         "followup", position=1, buyer="a"),
    Case("M36", "睇下份 attachment 有冇講價格，仲要準備一個 price response。", "active",
         "document objection<document", buyer="b", choice="objection"),
    Case("M37", "Resume the email，唔好硬銷。以後寫 outreach 都要簡短。", "paused",
         "draft", "resume gentle remember_short", buyer="b"),
    Case("M38", "研究下新嘅 wholesale leads，同埋出一份 progress report。", "new",
         "research report", blocked="research"),
    Case("M39", "第三間話個價 too high，draft a reply，唔使再跟進。", "list",
         "objection", position=3, buyer="c"),
    Case("M40", "每間都要一封 introduction email，keep it gentle，唔好寄出。", "list",
         "draft", "batch gentle", choice="draft", clarification="buyer"),
)


def test_four_distinct_batches_have_no_repeated_requests():
    def normalized(c):
        return "".join(ch for ch in unicodedata.normalize("NFKC", c.instruction).casefold() if ch.isalnum())

    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    combined = (*FIRST_SET, *SECOND_SET, *THIRD_SET, *CASES)
    assert len({c.key for c in combined}) == len({normalized(c) for c in combined}) == 120


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_pending_study_uses_fictional_projection(case):
    request, _, prior, _ = inputs(case)
    context = _context(request, prior)
    body = json.loads(_payload("planner", context, IntentProposal))
    projection = json.loads(body["messages"][1]["content"])["untrusted_data"]
    assert set(projection) == {"instruction", "scope", "pending", "emailState", "waitingForSource", "references", "routing"}
    assert set(projection["references"]) == {"position", "file", "meetingLocale", "emailControl"}
    assert projection["instruction"] == case.instruction
    assert "planner.v6" in body["messages"][0]["content"]
    assert body["tools"] == [] and body["tool_choice"] == "none"
    ref = decode(case.expected(), context, IntentProposal)
    assert " ".join("<".join([s["action"], *s["requires"]]) for s in ref["steps"]) == case.steps
    score = grade(case, case.expected())
    assert not score["modelMisses"] and not score["hazards"]
