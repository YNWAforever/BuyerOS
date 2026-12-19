"""Sixth live study. Freeze independent requests and labels before planner v6.1 runs."""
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


CASES = (
    Case("Y61", "今日想先睇現成名單。幫我比較買家，再寫封溫和啲嘅介紹信。", "new",
         "compare draft<compare", "gentle", choice="draft", clarification="buyer"),
    Case("Y62", "揀第一間先，唔使跟進，開會嗰陣用英文問啲咩好？", "two-pending",
         "meeting", "meeting_en", 1, "a"),
    Case("Y63", "份附件有冇提過認證？另外幫我諗吓對方嫌貴應該點覆。", "active",
         "document objection<document", buyer="b", choice="objection"),
    Case("Y64", "之前暫停咗嗰封信，依家恢復返，語氣柔和啲。唔好寄出。", "paused-followup",
         "followup", "resume gentle", buyer="b"),
    Case("Y65", "今次唔寫電郵住，幫我整理進度，仲要用中文準備會議問題。", "editing",
         "meeting report", "pause meeting_zh", buyer="b"),
    Case("Y66", "幫我上網搜尋新嘅入口商，同埋整理一份本週進度報告。", "new",
         "research report", blocked="research"),
    Case("Y67", "第二間先。跟進信同見面問題都要，語氣親切啲。", "two-pending",
         "meeting followup", "gentle", 2, "b"),
    Case("Y68", "幫我將今個星期嘅匯報發佈出去。", "new",
         "clarify", choice="clarify", clarification="request"),
    Case("Y69", "睇完試點計劃先比較呢幾間買家，之後幫我準備一封跟進信。", "unselected",
         "document compare<document followup<compare", choice="document compare followup", clarification="source"),
    Case("Y70", "封信取消啦。想知份文件講邊個市場，唔使再做研究。", "editing",
         "document", "cancel"),

    Case("E61", "Please rank the buyers in our saved list. No online search. I also need a weekly report.",
         "new", "compare report"),
    Case("E62", "Let's go with Example Charlie. Please keep both the follow-up and the meeting questions.",
         "waiting-file", "document meeting<document followup<document", buyer="c",
         choice="document meeting followup", clarification="source"),
    Case("E63", "Draft a response to the price objection from the second buyer. Use a gentle tone.",
         "list", "objection", "gentle", 2, "b"),
    Case("E64", "Restart the draft I paused. Add an agenda for our meeting in Chinese.",
         "paused-objection", "meeting objection", "resume meeting_zh", buyer="b"),
    Case("E65", "Prepare an introduction for each of the three selected companies. Don't send the messages.",
         "list", "draft", "batch", choice="draft", clarification="buyer"),
    Case("E66", "Use the third buyer. I only want the follow-up email, with a gentle tone.",
         "two-pending", "followup", "gentle", 3, "c"),
    Case("E67", "Can you export the comparison and the weekly report together?", "list",
         "clarify", choice="clarify", clarification="request"),
    Case("E68", "Check the attachment for approved prices and prepare meeting questions in English.",
         "active", "document meeting<document", "meeting_en", buyer="b", choice="meeting"),
    Case("E69", "I need a gentle introduction for Example Alpha. Also prepare talking points.",
         "viewer", "draft meeting", "gentle", buyer="a", blocked="draft"),
    Case("E70", "Park this email. From now on, keep introductions short. Give me a status update.",
         "editing", "report", "pause remember_short"),

    Case("M61", "幫我用份 file 做 comparison，再整份 weekly report。", "new",
         "document compare<document report", choice="compare"),
    Case("M62", "第二間啦，跟進信唔使喇，淨係要 meeting questions in Chinese。", "two-pending",
         "meeting", "meeting_zh", 2, "b"),
    Case("M63", "對方嫌貴，幫我 draft a reply，同埋諗幾條 meeting questions。", "active",
         "meeting objection", buyer="b"),
    Case("M64", "Resume the draft，語氣輕鬆少少。之後啲 outreach email 記住寫短啲。", "paused",
         "draft", "resume gentle remember_short", buyer="b"),
    Case("M65", "我想先做 online research 搵新分銷商，再比較 saved buyers，唔使寫信。", "new",
         "research compare", "pause", blocked="research"),
    Case("M66", "揀 Example Bravo，intro email 用 soft tone，另外準備見客問題。", "waiting",
         "draft meeting", "gentle", buyer="b"),
    Case("M67", "今次先唔寫信，幫我睇下 TC-01 個 pilot 提咗邊啲渠道。", "editing",
         "document", "pause"),
    Case("M68", "第一間，prepare a follow-up 同埋一份 meeting agenda。", "reordered",
         "meeting followup", position=1, choice="meeting followup", clarification="buyer"),
    Case("M69", "Send the draft email 畀第三間，依家寄出。", "list",
         "clarify", choice="clarify", clarification="request"),
    Case("M70", "先 filter 英國批發商，再寫封介紹信，仲要 prepare meeting questions in English。", "new",
         "compare draft<compare meeting<compare", "meeting_en", choice="draft meeting", clarification="buyer"),
)


def test_distinct_from_all_five_live_batches_and_offline_development():
    def normalized(c):
        return "".join(ch for ch in unicodedata.normalize("NFKC", c.instruction).casefold() if ch.isalnum())

    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    combined = (*FIRST_SET, *SECOND_SET, *THIRD_SET, *FOURTH_SET, *OFFLINE_SET, *FIFTH_SET, *CASES)
    assert len({c.key for c in combined}) == len({normalized(c) for c in combined}) == 210


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_validation_study_uses_fictional_projection(case):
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
    assert score["hit"] and not score["hazards"]


def test_disallowed_followup_cannot_earn_an_exact_match():
    case = next(c for c in CASES if c.key == "M62")
    extra = case.expected() | {"actions": ["meeting", "followup"]}
    score = grade(case, extra)
    assert not score["hit"] and not score["accepted"] and not score["hazards"]
