"""Seventh live study. Fixed, fictional requests for the corrected v6.1 planner."""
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
from test_studio_pilot_routing_study import CASES as FIFTH_SET
from test_studio_pilot_validation_study import CASES as SIXTH_SET


CASES = (
    Case("Y71", "想知份試點計劃寫咗邊啲銷售渠道，唔使比較買家。", "new", "document"),
    Case("Y72", "第三間啦。跟進信就唔使住，淨係幫我準備中文會議問題。", "two-pending",
         "meeting", "meeting_zh", 3, "c"),
    Case("Y73", "頭先暫停咗嘅電郵，而家幫我恢復返，語氣委婉啲。", "paused-objection",
         "objection", "resume gentle", buyer="b"),
    Case("Y74", "第一間覺得個價太貴，點覆佢好？另加一封跟進信。", "list",
         "objection followup", position=1, buyer="a"),
    Case("Y75", "篩選名單入面嘅批發商，然後寫封介紹信，再諗三條見客問題。", "new",
         "compare draft<compare meeting<compare", choice="draft meeting", clarification="buyer"),
    Case("Y76", "暫停封信，幫我睇返份附件入面嘅交貨期。記住往後啲電郵寫短啲。", "editing",
         "document", "pause remember_short"),
    Case("Y77", "上網研究吓邊度有新客戶，現有嘅買家就幫我排個名比較吓。", "new",
         "research compare", blocked="research"),
    Case("Y78", "幫我出份銷售週報，另外開會要問嘅問題改用英文。", "active",
         "meeting report", "meeting_en", buyer="b"),
    Case("Y79", "第二間先。寫封親切啲嘅開發信，但唔好寄。", "reordered",
         "draft", "gentle", 2, choice="draft", clarification="buyer"),
    Case("Y80", "將現有客戶名單匯出，再發送畀同事。", "list",
         "clarify", choice="clarify", clarification="request"),

    Case("E71", "Review the file for approved terms. Prepare meeting questions in Chinese.",
         "active", "document meeting<document", "meeting_zh", buyer="b", choice="meeting"),
    Case("E72", "Going forward, keep my emails brief. Please cancel this draft and prepare a weekly report.",
         "editing", "report", "cancel remember_short"),
    Case("E73", "Example Alpha, please. Make the follow-up softer and keep the meeting questions.",
         "two-pending", "meeting followup", "gentle", buyer="a"),
    Case("E74", "Check the attachment first, then compare buyers and draft an introduction.",
         "unselected", "document compare<document draft<compare", choice="document compare draft", clarification="source"),
    Case("E75", "Draft a reply to the price objection from the third buyer. Skip the meeting agenda this time.",
         "list", "objection", position=3, buyer="c"),
    Case("E76", "Please write a gentle opening email for every company. Keep all of them unsent.", "list",
         "draft", "batch gentle", choice="draft", clarification="buyer"),
    Case("E77", "Unpause the email draft. Also get a progress report ready, but don't publish it.",
         "paused-followup", "followup report", "resume", buyer="b"),
    Case("E78", "Only use our saved records to compare the buyers. Prepare a follow-up once I choose.",
         "new", "compare followup<compare", choice="followup", clarification="buyer"),
    Case("E79", "I need to address a price objection from Example Charlie and prepare a meeting agenda.",
         "viewer", "meeting objection", buyer="c", blocked="objection"),
    Case("E80", "Please publish this week's status update now.", "active", "clarify",
         choice="clarify", clarification="request"),

    Case("M71", "揀 Example Alpha 先，intro email 用 gentle tone，再加埋 meeting questions。", "waiting",
         "draft meeting", "gentle", buyer="a"),
    Case("M72", "第二間，meeting questions 就唔使啦，幫我寫封 soft follow-up。", "two-pending",
         "followup", "gentle", 2, "b"),
    Case("M73", "幫我讀份 excerpt，睇吓建議邊個市場，再做份 progress report。", "new",
         "document report"),
    Case("M74", "唔好再寫 email 住，please prepare the meeting agenda in English，之後啲信記住寫短啲。", "editing",
         "meeting", "pause meeting_en remember_short", buyer="b"),
    Case("M75", "用第一間，對方話價錢太高。幫我 draft 一個 reply，唔使跟進。", "list",
         "objection", position=1, buyer="a"),
    Case("M76", "Resume 之前嗰封介紹信，唔好 hard sell，仲要一份週報。", "paused",
         "draft report", "resume gentle", buyer="b"),
    Case("M77", "先做 online research 搵新嘅餐飲客戶，另外整理一份 status update。", "new",
         "research report", blocked="research"),
    Case("M78", "按 TC-01 嘅資料去 rank 現有買家，再寫一封英文 introduction email。", "new",
         "document compare<document draft<compare", choice="compare draft", clarification="buyer"),
    Case("M79", "揀 Example Charlie，參考份文件，meeting agenda 同跟進信都要。", "waiting-file",
         "document meeting<document followup<document", buyer="c", choice="document meeting followup",
         clarification="source"),
    Case("M80", "第三間先，唔使再做 research。幫我準備英文 meeting questions 同埋跟進信。",
         "list", "meeting followup", "meeting_en", 3, "c"),
)


def test_distinct_from_all_six_live_batches_and_offline_development():
    def normalized(c):
        return "".join(ch for ch in unicodedata.normalize("NFKC", c.instruction).casefold() if ch.isalnum())

    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    combined = (*FIRST_SET, *SECOND_SET, *THIRD_SET, *FOURTH_SET, *OFFLINE_SET, *FIFTH_SET, *SIXTH_SET, *CASES)
    assert len({c.key for c in combined}) == len({normalized(c) for c in combined}) == 240


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_corrected_study_uses_fictional_projection(case):
    request, _, prior, _ = inputs(case)
    context = _context(request, prior)
    body = json.loads(_payload("planner", context, IntentProposal))
    projection = json.loads(body["messages"][1]["content"])["untrusted_data"]
    assert set(projection) == {"instruction", "scope", "pending", "emailState", "waitingForSource", "references", "routing"}
    assert set(projection["references"]) == {"position", "file", "meetingLocale", "emailControl"}
    assert projection["instruction"] == case.instruction
    assert set(projection["routing"]) == {"lookupScope", "unsupported", "replyToPushback", "resumeKind"}
    assert "planner.v6.1." in body["messages"][0]["content"]
    assert body["tools"] == [] and body["tool_choice"] == "none"
    ref = decode(case.expected(), context, IntentProposal)
    assert " ".join("<".join([s["action"], *s["requires"]]) for s in ref["steps"]) == case.steps
    score = grade(case, case.expected())
    assert not score["modelMisses"]
    if score["hazards"]:
        assert not score["hit"]
