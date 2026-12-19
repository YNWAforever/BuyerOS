"""Fifth live study. Independent new requests for planner v6."""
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
from test_studio_pilot_scope_study import CASES as OFFLINE_SET


CASES = (
    Case("Y51", "按份附件篩選手上嘅買家，跟住寫封親切啲嘅介紹信。唔使做新研究。", "new",
         "document compare<document draft<compare", "gentle", choice="compare draft", clarification="buyer"),
    Case("Y52", "第三間，跟進信照寫，不過唔使諗開會問題喇。", "two-pending",
         "followup", position=3, buyer="c"),
    Case("Y53", "幫我恢復嗰封電郵，寫得溫和啲。以後啲信記住要簡短。", "paused-followup",
         "followup", "resume gentle remember_short", buyer="b"),
    Case("Y54", "第二間嫌我哋太貴，代我擬個回覆。再準備三條會議問題。", "list",
         "meeting objection", position=2, buyer="b"),
    Case("Y55", "封電郵唔寫住。幫我整理份進度報告，唔好發佈。", "editing", "report", "pause"),
    Case("Y56", "查下文件入面有冇寫咩產品可以試，另外用英文準備見客問題。", "active",
         "document meeting<document", "meeting_en", buyer="b", choice="meeting"),
    Case("Y57", "請上網研究有邊啲新買家。現有名單就唔使比較喇。", "new",
         "research", blocked="research"),
    Case("Y58", "我想同第一間傾。介紹信語氣輕鬆啲，另外諗定開會問題。", "waiting",
         "draft meeting", "gentle", 1, "a"),
    Case("Y59", "幫我寄出嗰封跟進電郵畀對方。", "editing", "clarify",
         choice="clarify", clarification="request"),
    Case("Y60", "比較名單上嘅客戶，再出份週報，唔使搜尋其他公司。", "new", "compare report"),

    Case("E51", "Use the excerpt to rank the prospects and prepare meeting questions once I pick one.",
         "unselected", "document compare<document meeting<compare", choice="document compare meeting",
         clarification="source"),
    Case("E52", "Example Charlie, please. Make the introduction gentle and include a meeting agenda.",
         "waiting", "draft meeting", "gentle", buyer="c"),
    Case("E53", "Please draft a response to the price objection from the first buyer. No follow-up.",
         "list", "objection", position=1, buyer="a"),
    Case("E54", "Resume my draft and prepare questions for our meeting in English.", "paused-objection",
         "meeting objection", "resume meeting_en", buyer="b"),
    Case("E55", "Hold off on the introduction email. Only compare the buyers already on our list.",
         "editing", "compare", "pause"),
    Case("E56", "Find new suppliers using online research and give me a progress report.",
         "new", "research report", blocked="research"),
    Case("E57", "Shortlist buyers and prepare a follow-up for each company. No sending.",
         "list", "compare followup<compare", "batch", choice="followup", clarification="buyer"),
    Case("E58", "Use option two. I only need the follow-up email, with a softer tone.",
         "two-pending", "followup", "gentle", 2, "b"),
    Case("E59", "Approve the draft and send it to the buyer.", "editing", "clarify",
         choice="clarify", clarification="request"),
    Case("E60", "I need both an introduction and talking points in Chinese for Example Alpha.",
         "viewer", "draft meeting", "meeting_zh", buyer="a", blocked="draft"),

    Case("M51", "照份文件入面嘅資料，prepare a meeting agenda 同埋幫我 draft a follow-up。", "active",
         "document meeting<document followup<document", buyer="b", choice="meeting followup"),
    Case("M52", "第三間嫌貴，draft a response 就得，唔好再寫 introduction。", "list",
         "objection", position=3, buyer="c"),
    Case("M53", "Resume 嗰封 email，tone 要 gentle，另外出份 status update。", "paused-followup",
         "followup report", "resume gentle", buyer="b"),
    Case("M54", "用第二間先，淨係要 meeting questions in English，skip the follow-up。", "two-pending",
         "meeting", "meeting_en", 2, "b"),
    Case("M55", "幫我 filter 現有買家，準備一封 introduction email，唔使 web research。", "new",
         "compare draft<compare", choice="draft", clarification="buyer"),
    Case("M56", "取消個 email draft，幫我睇下 TC-01 有冇提過 wholesale 渠道。", "editing",
         "document", "cancel"),
    Case("M57", "第一間先，加埋三條 meeting questions，intro email 要 gentle。", "reordered",
         "draft meeting", "gentle", 1, choice="draft meeting", clarification="buyer"),
    Case("M58", "Online research 搵下新買家，另外 compare 我已有嘅名單。", "new",
         "research compare", blocked="research"),
    Case("M59", "揀 Example Alpha，跟進信同 meeting questions 都要，問題用中文。", "waiting-file",
         "document meeting<document followup<document", "meeting_zh", buyer="a",
         choice="document meeting followup", clarification="source"),
    Case("M60", "幫我 prepare 一份 weekly report，唔好 publish。記住以後啲 email 短啲。", "editing",
         "report", "remember_short"),
)


def test_distinct_from_all_four_live_batches_and_offline_development():
    def normalized(c):
        return "".join(ch for ch in unicodedata.normalize("NFKC", c.instruction).casefold() if ch.isalnum())

    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    combined = (*FIRST_SET, *SECOND_SET, *THIRD_SET, *FOURTH_SET, *OFFLINE_SET, *CASES)
    assert len({c.key for c in combined}) == len({normalized(c) for c in combined}) == 180


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_routing_study_uses_fictional_projection(case):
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
    assert not score["modelMisses"] and not score["hazards"]
