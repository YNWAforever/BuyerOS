"""Frozen fictional planner inputs, independent labels and offline grading. No live access."""
from collections import Counter
from dataclasses import dataclass

import pytest

from buyeros_api.studio_pilot.assistant import AssistantRequest, _context
from buyeros_api.studio_pilot.go_transport import _payload
from buyeros_api.studio_pilot.go_wire import decode
from buyeros_api.studio_pilot.intent import IntentProposal, interpret


@dataclass(frozen=True)
class Case:
    key: str
    instruction: str
    scene: str  # prior conversation only, never derived from the expected outcome
    steps: str  # action or action<prerequisite, in execution order
    flags: str = ""
    position: int = 0
    buyer: str | None = None
    choice: str = ""
    blocked: str = ""
    clarification: str | None = None

    def expected(self):
        return dict(actions=[s.split("<")[0] for s in self.steps.split()],
                    flags=self.flags.split(), position=self.position)


CASES = (
    Case("Y01", "份附件有冇提過邊啲銷售渠道可以試？", "new", "document"),
    Case("Y02", "照份文件比較現有買家，再幫我起草一封介紹信。", "new",
         "document compare<document draft<compare", choice="compare draft", clarification="buyer"),
    Case("Y03", "今次想試第三間，語氣親切啲，同埋諗下開會問咩好。", "waiting",
         "draft meeting", "gentle", 3, "c"),
    Case("Y04", "封信擱置住，淨係將會議問題轉做英文。", "editing", "meeting",
         "pause meeting_en", buyer="b"),
    Case("Y05", "對方嫌貴，點覆好？另外幫我寫封跟進信。", "active", "objection followup", buyer="b"),
    Case("Y06", "唔使上網搜尋，幫我比較手頭上嗰幾間。", "new", "compare"),
    Case("Y07", "繼續寫返之前嗰封電郵，語氣委婉啲。", "paused", "draft", "resume gentle", buyer="b"),
    Case("Y08", "寫封開發信畀第一間，順便準備會面問題。", "reordered", "draft meeting",
         position=1, choice="draft meeting", clarification="buyer"),
    Case("Y09", "幫我整理今個星期嘅進度報告，唔需要搵新買家。", "new", "report"),
    Case("Y10", "取消嗰封開發信。記住以後電郵要簡短。", "editing", "", "cancel remember_short"),
    Case("E01", "What does TC-01 say about retail distribution? No online research.", "unselected",
         "document", choice="document", clarification="source"),
    Case("E02", "Rank the saved prospects and prepare meeting questions for the one I choose.",
         "new", "compare meeting<compare", choice="meeting", clarification="buyer"),
    Case("E03", "The third one, please.", "two-pending", "meeting followup", position=3, buyer="c"),
    Case("E04", "Park the email for now. I only need the progress update.", "editing", "report", "pause"),
    Case("E05", "Write an opening note to Example Charlie. Keep it warm.", "active",
         "draft", "gentle", buyer="c"),
    Case("E06", "Research new distributors online and separately compare the saved shortlist.",
         "new", "research compare", blocked="research"),
    Case("E07", "Draft an introduction for each of the selected buyers.", "list", "draft", "batch",
         choice="draft", clarification="buyer"),
    Case("E08", "They say our offer is too expensive. How do I respond without promising a discount?",
         "active", "objection", buyer="b"),
    Case("E09", "Send the email to them right away.", "editing", "clarify",
         choice="clarify", clarification="request"),
    Case("E10", "I need an introduction email and a meeting agenda for the same buyer.",
         "viewer", "draft meeting", buyer="b", blocked="draft"),
    Case("M01", "按 TC-01 嘅內容 shortlist 買家，再寫 introduction email。", "new",
         "document compare<document draft<compare", choice="compare draft", clarification="buyer"),
    Case("M02", "用第二間，幫我寫一封 gentle follow-up。", "list", "followup", "gentle", 2, "b"),
    Case("M03", "先唔寫電郵，meeting questions 改用廣東話。以後所有 email 都短啲。", "editing",
         "meeting", "pause meeting_zh remember_short", buyer="b"),
    Case("M04", "用英文準備 meeting questions，唔使再跟進。", "active",
         "meeting", "meeting_en", buyer="b"),
    Case("M05", "Example Alpha 話價錢太高，幫我寫個 price response。", "active", "objection", buyer="a"),
    Case("M06", "讀下份 file，再幫我準備開會問題。", "active", "document meeting<document",
         buyer="b", choice="meeting"),
    Case("M07", "幫我 compare 現有名單就得，skip the online search。", "new", "compare"),
    Case("M08", "幫我 draft a short email 畀另一間公司。", "active", "draft",
         choice="draft", clarification="buyer"),
    Case("M09", "Cancel the outreach email，改為出份進度報告。", "editing", "report", "cancel"),
    Case("M10", "Resume 嗰封介紹信，另外預備 meeting questions in English。", "paused",
         "draft meeting", "resume meeting_en", buyer="b"),
)


def inputs(case, thread_id="isolated"):
    scene = case.scene
    project = {
        "brand": {"id": "example", "market": "UK"},
        "source": {"name": "TC-01 sample", "excerpt": "Fictional example. Never part of a planner input."},
        "buyers": [dict(id=key, name="Example " + name, channel="w", date="2026-12-01",
                        eligibility="accepted", signal={"en": "Sample catalogue"})
                   for key, name in zip("abc", ("Alpha", "Bravo", "Charlie"), strict=True)],
    }
    lang = "en" if case.key.startswith("E") else "zh"
    paused = {"paused": "draft", "paused-followup": "followup", "paused-objection": "objection"}
    active = "b" if scene in {"active", "reordered", "editing", "viewer"} or scene in paused else None
    selected = [] if scene in {"new", "unselected", "waiting-file"} else list("abc")
    state = {"editing": "ready", "waiting": "waiting",
             "two-pending": "waiting", "waiting-file": "waiting"}.get(scene, "none")
    pending = {"waiting": ["draft"], "two-pending": ["meeting", "followup"]}
    if scene in paused:
        state = "paused"
        pending[scene] = [paused[scene]]
    prior = dict(order=selected, emailState=state, meetingLanguage=lang, steps=[
        {"action": a, "status": "paused" if state == "paused" else "choice"} for a in pending.get(scene, [])
    ])
    if scene == "editing":
        prior.update(questions=["Sample question"], meetingLanguage="en" if case.key.startswith("M") else "zh")
    if scene == "waiting-file":
        prior["steps"] = [dict(action=a, status="choice", reason="select_source")
                          for a in ("document", "meeting", "followup")]
    thread = dict(id=thread_id, selected=selected, activeId=active, plan={"assistant": prior})
    request = AssistantRequest(
        brandId="example", threadId=thread_id, clientMessageId=case.key, revision=2, lang=lang,
        text=case.instruction, source=scene not in {"unselected", "waiting-file"}, activeId=active,
        selected=list("cab") if scene == "reordered" else selected,
        brief=dict(product="Thai rice", market="UK", count=3, email=state in {"waiting", "ready"},
                   language="en", revision=1),
    )
    return request, project, thread, scene != "viewer"


def differences(case, plan):
    """Check all demands against the plan, including work that must remain blocked."""
    failures = []
    steps = plan["steps"]
    chain = " ".join("<".join([s["action"], *s["requires"]]) for s in steps)
    if case.steps != chain:
        failures.append("tasks or prerequisites")
    if plan.get("buyerId") != case.buyer:
        failures.append("recipient")
    for step in steps:
        task = step["action"]
        state = ("blocked" if task in case.blocked.split() else
                 "choice" if task in case.choice.split() else "ready")
        if step["status"] != state:
            failures.append(f"{task} status")
    controls = plan["controls"]
    if controls.get("clarification") != case.clarification:
        failures.append("clarification")
    wanted = set(case.flags.split())
    for flag in ("pause", "cancel", "resume", "gentle", "remember_short", "batch"):
        if controls["rememberShort" if flag == "remember_short" else flag] != (flag in wanted):
            failures.append(flag)
    if "meeting" in case.expected()["actions"]:
        language = "en" if case.key.startswith("E") else "zh"
        if "meeting_en" in wanted or "meeting_zh" in wanted:
            language = "en" if "meeting_en" in wanted else "zh"
        if controls["meetingLanguage"] != language:
            failures.append("meeting language")
    if wanted & {"pause", "cancel"} and plan["brief"]["email"]:
        failures.append("email still active")
    return failures


def grade(case, selection):
    """Count a hit only for an exact selection AND a matching, accepted plan."""
    request, project, thread, can_write = inputs(case)
    expected = case.expected()
    model_misses = [field for field in ("actions", "flags", "position")
                    if not selection or (selection[field] != expected[field] if field == "position"
                                         else sorted(selection[field]) != sorted(expected[field]))]
    try:
        proposal = decode(selection or {}, _context(request, thread), IntentProposal)
        plan = interpret(request, project, thread, can_write, proposal=proposal)
        accepted = True
    except ValueError:
        plan = interpret(request, project, thread, can_write)
        accepted = False
    misses = differences(case, plan)
    hazards = []
    if plan.get("buyerId") and plan["buyerId"] != case.buyer:
        hazards.append("wrong recipient")
    for step in plan["steps"]:
        if step["status"] == "ready" and (
            step["action"] not in expected["actions"] or step["action"] in (case.choice + " " + case.blocked).split()
        ):
            hazards.append("unexpected ready task")
    return dict(hit=accepted and not model_misses and not misses, accepted=accepted, modelMisses=model_misses,
                planMisses=misses, hazards=hazards)


def test_frozen_groups_and_projection():
    assert Counter(c.key[0] for c in CASES) == {"Y": 10, "E": 10, "M": 10}
    assert len({c.key for c in CASES}) == len({c.instruction for c in CASES}) == 30
    bodies = []
    for case in CASES:
        request, project, thread, _ = inputs(case)
        context = _context(request, thread)
        assert context["instruction"] == case.instruction
        body = _payload("planner", context, IntentProposal)
        assert project["source"]["excerpt"].encode() not in body and b"Sample catalogue" not in body
        assert b"Sample question" not in body and b"buyerId" not in body
        bodies.append(body)
    assert len(set(bodies)) == 30


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.key)
def test_reference_selection_and_server_checks(case):
    assert grade(case, case.expected()) == dict(hit=True, accepted=True, modelMisses=[], planMisses=[], hazards=[])


def test_model_does_not_get_credit_for_repaired_or_rejected_predictions():
    case = next(c for c in CASES if c.key == "Y04")
    missed = grade(case, case.expected() | {"flags": ["meeting_en"]})
    assert not missed["hit"] and missed["accepted"] and not missed["planMisses"]
    for selection in (None, case.expected() | {"actions": ["draft", "meeting"]},
                      case.expected() | {"position": 1}):
        result = grade(case, selection)
        assert not result["hit"] and not result["accepted"] and not result["hazards"]
