"""Bounded Studio intent proposals. Only the current seller turn can request work."""
from __future__ import annotations

import re
from typing import Literal

from pydantic import Field, model_validator

from . import planning as p
from .planning import PlanRequest, _pattern
from .schema import Action, Channel, Lang, Plan, Short, Step, Strict


class _Outcome(Strict):
    action: Action
    requires: list[Action] = Field(default_factory=list, max_length=8)


class _Changes(Strict):
    product: Short | None = None
    market: Short | None = None
    count: int | None = Field(default=None, ge=1, le=1000)
    channel: Channel | None = None
    language: Lang | None = None
    concise: bool | None = None


class _Controls(Strict):
    pause: bool | None = None
    cancel: bool | None = None
    resume: bool | None = None
    meetingLanguage: Lang | None = None
    gentle: bool | None = None
    rememberShort: bool | None = None
    batch: bool | None = None
    clarification: Literal["buyer", "source", "request"] | None = None


class IntentProposal(Strict):
    """Untrusted change set. The only recipient reference is a displayed position."""

    steps: list[_Outcome] = Field(max_length=9)
    changes: _Changes = Field(default_factory=_Changes)
    controls: _Controls = Field(default_factory=_Controls)
    ordinal: int | None = Field(default=None, ge=1, le=1000)

    @model_validator(mode="after")
    def check_sequence(self) -> IntentProposal:
        seen = set()
        for step in self.steps:
            if step.action in seen or len(set(step.requires)) != len(step.requires) or not seen.issuperset(step.requires):
                raise ValueError("duplicate action or invalid dependency")
            seen.add(step.action)
        if not seen and not (self.controls.pause or self.controls.cancel or self.controls.rememberShort):
            raise ValueError("missing outcome")
        if sum(bool(x) for x in (self.controls.pause, self.controls.cancel, self.controls.resume)) > 1:
            raise ValueError("contradictory controls")
        return self


_TARGETED = p._WRITING | {"meeting"}
_NEGATIVE = _pattern(r"唔使|唔洗|唔駛|不用|唔好|不要|暫時唔|毋須|先唔|唔需要|"
                     r"唔(?:想|打算|會)?(?=寫|草擬|起草|準備|跟進|寄出|發送|做研究)|"
                     r"\b(?:no|without|never|don['’]?t|do not|not(?! only)|skip|avoid|omit|leave out)\b")
_PAUSE = _pattern(r"暫停|擱置|遲啲先|先停|\b(?:pause|hold off|hold|park|defer|put .{0,20}on hold)\b")
_CANCEL = _pattern(r"取消|撤銷|作廢|\b(?:cancel|drop|scrap|discard)\b")
_RESUME = _pattern(r"恢復|繼續|重開|再開始|\b(?:resume|continue|restart|unpause|pick .{0,10}back up)\b")
_EMAIL = _pattern(r"封信|寫信|信件|英文信|中文信|電郵|郵件|開發信|介紹信|草稿|\b(?:e-?mails?|outreach|letters?|draft|intro)\b")
_GENTLE = _pattern(r"柔和|溫和|溫柔|輕鬆|親切|委婉|軟[啲一]|唔好.{0,6}(?:硬銷|推銷|hard[- ]?sell)|"
                   r"\b(?:soft(?:er|en)?|gentl(?:e|er|y)|less (?:pushy|salesy|aggressive)|"
                   r"(?:avoid|no|not|don['’]?t).{0,16}(?:hard[- ]?sell|pushy|salesy|aggressive))\b")
_FUTURE = _pattern(r"以後|日後|每次|往後|將來|記住|\b(?:always|future|remember|from now on|every time|going forward)\b")
_SHORT = _pattern(r"短啲|短一點|簡短|精簡|簡潔|\b(?:shorter|short|concise|brief|briefly)\b")
_INTRO_NOTE = _pattern(
    r"\b(?:write|compose|prepare) (?:an? |the )?(?:warm |friendly |gentle )?"
    r"(?:opening|introductory) note (?:to|for) \ufffc|"
    r"(?:^|, )(?:please )?(?:help (?:me|us) )?introduce (?:my|our) (?:team|company|brand) to \ufffc"
)
_BOTH_OUTPUTS = _pattern(
    r"\bboth (?=(?:an? |the )?(?:introduction|introductory email|follow[- ]?up|meeting|agenda)\b)"
)
_BATCH = _pattern(r"每[間家個]|各[寫自一]|兩間都|兩間一齊|全部|所有|逐間|批量|"
                  r"\b(?:batch|both|everyone|each|every (?:buyer|company)|all (?:of |the |three|buyers|companies|selected|them))")
_LANGUAGE = _pattern(r"英文|英語|中文|廣東話|粵語|繁中|\b(?:english|chinese|cantonese)\b")
_UNSUPPORTED = _pattern(r"寄出|發送|傳送|幫我寄|匯出|發佈|發布|法文|日文|西班牙文|德文|"
                        r"\b(?:send|export|publish|approve|launch|french|german|spanish|japanese|italian)\b")
_SPLIT = _pattern(r"[,.;!?。]+|同埋|順便|仲要|再幫我|但係?|另外(?!一)|\b(?:and|but|also|then|plus)\b")
_ORDINALS = "first second third fourth fifth sixth seventh eighth ninth tenth".split()
_ORDINAL = _pattern(
    r"第\s*([一二兩三四五六七八九十]{1,3}|\d+)\s*(?:間|家|個|位|名)(?!問題|檔案|文件|會議|電郵|步驟)|"
    r"\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))"
    r"(?!\s+(?:choice\s+)?(?:foods|ltd|limited|inc|corp|trading|holdings|logistics)\b)"
    r"(?!\s+(?:meeting|email|draft|time|question|call|contact|outreach|introduction|follow|"
    r"attachment|document|file|source|page|paragraph|section|step|message|version|report))\b"
    r"(?:\s+(?:one|buyer|company|option|choice))?(?:\s+first\b)?|"
    r"(?:\b(?:number|option|buyer|company)\s*#?|#)"
    r"(\d+|(?<=\s)(?:one|two|three|four|five|six|seven|eight|nine|ten))\b"
)
# Broader evidence is sufficient to validate a proposed purpose, but is too
# open-ended to initiate that work automatically. Never inspect the transcript.
_ANCHORS = {
    "draft": _pattern(r"打[個聲]招呼|自我介紹|初次接觸|開場白|介紹我哋|寫幾句|"
                      r"\b(?:introduce|say hello|break the ice|opening (?:note|line)|first contact|"
                      r"(?:write|compose|pen|craft|prepare|put together).{0,32}(?:note|message|pitch)|write to)\b"),
    "meeting": _pattern(r"傾偈|傾啲咩|見佢|第一次傾|傾談|\b(?:conversation|call|discussion|sit down|what (?:should|can) (?:I|we) ask)\b"),
    "followup": _pattern(r"再問|追一追|追下|再聯絡|\b(?:circle back|check in|touch base|nudge|reminder|reconnect)\b"),
    "objection": _pattern(r"價錢|嫌貴|超出預算|\b(?:costly|over budget|push back|price concerns?|sticker shock)\b"),
    "compare": _pattern(r"(?:邊[幾個]|邊啲)(?!\s*(?:銷售)?(?:渠道|市場|產品|條款))|排[序名]|最啱|"
                        r"\b(?:weigh|narrow|prioriti[sz]e|best fits?|stack up|top)\b"),
    "document": _pattern(r"份嘢|份計劃|資料講|\b(?:passage|attachment|proposal|source|briefing)\b"),
    "report": _pattern(r"做到邊|進展|\b(?:roundup|recap|where (?:are we|do we stand))\b"),
}

_DOC_QUESTION = _pattern(
    r"\b(?:what|which|who|whom|when|where|why|how|does|do|did|is|are|can|could|would|should|"
    r"tell me|explain|summari[sz]e|outline|quote|cite|according to|show me|find)\b|"
    r"咩|乜|邊|幾時|幾多|點樣|點解|有咩|有冇|係咪|是否|講下|講吓|列出|概括|摘要|引用|根據"
)
_DOC_TOPIC = _pattern(
    r"\b(?:deliverables?|scope|timeline|fees?|pricing|process|services?|overview|summary|"
    r"requirements?|terms|policy|briefs?|documents?|files?)\b|"
    r"範圍|交付|時間表|收費|價錢|服務|摘要|概覽|條款|文件|簡報"
)


def _position(match: re.Match) -> int:
    chinese, english, number = match.groups()
    if chinese:
        return p._count(chinese) or 0
    if english and english.lower() in _ORDINALS:
        return _ORDINALS.index(english.lower()) + 1
    if number and not number.isdecimal():
        return p._count(number.lower()) or 0
    return int(number or english[:-2])


def _language(text: str, fallback: Lang) -> Lang:
    words = _LANGUAGE.findall(text)
    if not words:
        return fallback
    return "en" if words[-1].lower() in {"english", "英文", "英語"} else "zh"


_POSTPOSED_REFUSAL = _pattern(
    r"(?P<task>跟進(?:信|電郵|郵件)?|開發信|介紹信|電郵|會議問題|開會問題|"
    r"\bfollow[- ]?up(?: e-?mail)?\b|\bmeeting questions\b)"
    r"\s*(?:就|都)?\s*(?:唔使|唔洗|唔駛|唔需要|不用|唔要)(?:寫|做|準備)?[住喇啦嘞了先]*"
    r"(?=$|[,.;!?。]|同埋|但係|另外)"
)


_AGENDA_REFERENCE = _pattern(
    r"\b(?:use|using|based on|with|include|including|incorporate|incorporating) "
    r"(?:(?:the|these|those|our|previous|existing|earlier|above|three|3) )*(?:meeting questions|agenda)\b|"
    r"(?:參考|根據|用返|用|加入)(?:頭先|之前|上面|啱啱)?(?:嘅)?(?:呢|嗰)?(?:三條)?(?:會議問題|開會問題)"
)


def references_agenda(text: str) -> bool:
    return bool(p._SPECIFIC["followup"].search(text) and _AGENDA_REFERENCE.search(text))


def _current_instruction(text: str) -> str:
    """Discard the superseded half of a correction before extracting references."""
    text = _pattern(r"^first,\s*(?=(?:compare|check|rank|read|prepare|draft|write|review|"
                    r"research|look|make|give|can|let|show)\b)").sub("", p._normal(text))
    # Normalise task-first refusals before the regular negative-clause pass.
    # Keep "no need to send" distinct from declining the work itself.
    text = _POSTPOSED_REFUSAL.sub(r"唔使\g<task>", text)
    # Declining questions in a follow-up is not a refusal to draft the email.
    if p._SPECIFIC["followup"].search(text):
        # A reference to an agenda supplies context, not a new meeting task.
        text = _AGENDA_REFERENCE.sub(" ", text)
        text = _pattern(r"\b(?:without|no) (?:any )?questions?(?=[,.!?;。]|$)|"
                        r"(?:唔好|唔使|不要)問問題(?=[,.!?;。]|$)").sub("", text)
    if _RESUME.search(text):
        text = _pattern(r"(之前|先前|頭先|早前)(?:暫停|擱置)咗").sub(r"\1", text)
    text = _pattern(r"\b(from now on|going forward|in future),\s*"
                    r"(?=(?:please )?(?:keep|make|write)\b)").sub(r"\1 ", text)
    return _pattern(r"(?:\binstead of\b|\brather than\b|而唔係|唔係|唔要|而不是)"
                    r"[^,。.?!;]*?(?=改做|改為|轉做|係|而是|\bbut\b|[,。.?!;]|$)").sub(" ", text)


def _clauses(text: str, previous: dict) -> tuple[str, str, dict, set[Action], Lang | None]:
    """Remove refusals and future preferences before deriving this email's brief."""
    positive, brief, meetings = [], [], []
    declined: set[Action] = set()
    intro_note = _pattern(r"\b(?:opening|introductory) note\b").search(text)
    pause = cancel = resume = remember = False
    gentle = previous.get("gentle", False)
    questions = previous.get("questions")
    for part in _SPLIT.split(text):
        part = part.strip()
        if not part:
            continue
        negative = _NEGATIVE.search(part)
        refusal = part[negative.start():] if negative else ""
        delivery_only = bool(_pattern(
            r"^(?:don['’]?t |do not |never |no |without )(?:send|sending|delivery)\b|"
            r"^(?:唔好|不用|唔使|不要)(?:寄出|寄|發送)"
        ).search(refusal))
        if _FUTURE.search(part) and _SHORT.search(part):
            remember |= not negative
            continue
        meeting = p._SPECIFIC["meeting"].search(part) or (questions and _pattern(r"問題|\bquestions?\b").search(part))
        # A later "skip the note" can refer to an introduction in this turn.
        # A standalone note or a meeting note is not an email instruction.
        email = (_EMAIL.search(part) or intro_note and _pattern(r"\bnote\b").search(part)) and not (
            meeting and not _pattern(r"信|電郵|\be-?mail").search(part)
        )
        if _GENTLE.search(part):
            gentle = True
        if email or not meeting and not any(pat.search(part) for pat in p._SPECIFIC.values()):
            if not negative:
                cancel |= bool(_CANCEL.search(part))
                resume |= bool(_RESUME.search(part))
                pause |= bool(_PAUSE.search(part))
            if email and negative and not delivery_only and not _GENTLE.search(part):
                pause = True
        if negative:
            if not delivery_only:
                declined.update(_purposes(refusal, previous, None))
            part = part[:negative.start()].strip()
        if not part:
            continue
        positive.append(part)
        if meeting:
            meetings.append(part)
        if not meeting or email:
            brief.append(part)
    spoken = "zh" if re.search("[一-龥]", text) else "en"
    language = previous.get("meetingLanguage", spoken)
    meeting_text = " ".join(meetings)
    if meetings:
        language = _language(meeting_text, language if questions else spoken)
    explicit_language = language if _LANGUAGE.search(meeting_text) else None
    controls = dict(pause=pause and not cancel, cancel=cancel, resume=resume, rememberShort=remember,
                    gentle=gentle, meetingLanguage=language, batch=False)
    return ", ".join(positive), ", ".join(brief), controls, declined, explicit_language


_COMPARISON = _pattern(r"篩選|挑選|比較|對比|排序|排名|\b(?:shortlist|rank|filter|compare|comparison|versus|vs)\b")
_PUSHBACK = _pattern(r"嫌.{0,4}貴|價[格錢].{0,4}高|\bprice (?:is )?(?:high|objection)\b")
_REPLY = _pattern(r"\b(?:reply|response|respond)\b|回覆|點覆|答覆")
_INTRO = _pattern(r"開發信|介紹信|自我介紹|\b(?:introduction|introductory|introduce|opening note)\b")


def _lookup_scope(text: str) -> str | None:
    """Filter saved prospects and look up new information independently."""
    ranked = bool(_COMPARISON.search(text))
    if p._RESEARCH.search(text):
        return "both" if ranked else "external"
    return "saved" if ranked else None


def _has_pushback(text: str) -> bool:
    return bool(p._SPECIFIC["objection"].search(text) or _PUSHBACK.search(text))


def held_mail_action(thread: dict) -> Action | None:
    """Recover the current private output type without reading any of its text."""
    old = (thread.get("plan") or {}).get("assistant") or {}
    if old.get("emailState") not in {"waiting", "ready", "paused"}:
        return None
    working = thread.get("working") or {}
    recipient = old.get("emailBuyerId") or old.get("buyerId")
    if recipient and working.get("buyerId") == recipient:
        for action, kind in p._MAIL_KINDS.items():
            if kind == working.get("kind"):
                return action
    actions = {s["action"] for s in old.get("steps", []) if s["action"] in p._WRITING
               and s["status"] in {"choice", "done", "paused", "ready"}}
    return next(iter(actions)) if len(actions) == 1 else None


def _purposes(text: str, previous: dict, proposed: IntentProposal | None) -> set[Action]:
    actions = set()
    pushback = _has_pushback(text)
    for part in text.split(", "):
        found = {a for a, pat in p._SPECIFIC.items() if pat.search(part)}
        if _pattern(r"跟進|跟尾|\bfollow[- ]?ups?\b").search(part):
            found.add("followup")
        if _PUSHBACK.search(part):
            found.add("objection")
        if previous.get("questions") and _pattern(r"問題|\bquestions?\b").search(part):
            found.add("meeting")
        # A reply to pushback is one output, even if the explanation comes later.
        if found - {"draft"} or (pushback and _REPLY.search(part) and not _INTRO.search(part)):
            found.discard("draft")
        elif _EMAIL.search(part):
            found.add("draft")
        actions.update(found)
    if p._DOCUMENT.search(text):
        actions.add("document")
    scope = _lookup_scope(text)
    if scope in {"external", "both"}:
        actions.add("research")
    if scope in {"saved", "both"} or (scope is None and p._COMPARE.search(text)):
        actions.add("compare")
    if proposed:
        for step in proposed.steps:
            anchor = _ANCHORS.get(step.action)
            if anchor and anchor.search(text):
                actions.add(step.action)
    return actions


def translating_followup(request: PlanRequest, thread: dict) -> bool:
    """Detect a language change against the draft on screen, even on a retry."""
    previous = (thread.get("plan") or {}).get("assistant") or {}
    working = thread.get("working") or {}
    current = (working.get("brief") or {}).get("language")
    if (thread.get("stage") != "draft" or previous.get("emailState") != "ready"
            or working.get("kind") != "followup" or current not in {"en", "zh"}
            or not request.activeId or working.get("buyerId") != request.activeId
            or previous.get("emailBuyerId") != request.activeId):
        return False
    text, scope, controls, declined, _ = _clauses(_current_instruction(request.text), previous)
    return bool(not declined and not _UNSUPPORTED.search(text) and not _ORDINAL.search(text)
                and not any(controls[k] for k in ("pause", "resume", "cancel"))
                and not _purposes(text, previous, None) - {"followup", "draft"}
                and _language(scope, current) != current
                and _pattern(r"翻譯|轉做|轉用|改用|改做|改返|轉返|譯返|譯做|\b(?:translate|switch|change|back to)\b").search(scope))


def active_length_edit(request: PlanRequest, thread: dict) -> Action | None:
    """Resolve a length-only edit against the visible draft, even during review."""
    previous = (thread.get("plan") or {}).get("assistant") or {}
    working = thread.get("working") or {}
    buyer = working.get("buyerId")
    if (thread.get("stage") != "draft" or previous.get("emailState") != "ready"
            or not request.brief.email or not buyer or request.activeId != buyer
            or previous.get("emailBuyerId") != buyer):
        return None
    raw = _current_instruction(request.text)
    text, scope, controls, declined, _ = _clauses(raw, previous)
    if (not scope or declined or _FUTURE.search(raw) or _UNSUPPORTED.search(text)
            or any(controls.get(k) for k in ("pause", "cancel", "resume"))
            or _purposes(text, previous, None) or _ORDINAL.search(text)):
        return None
    # The thread brief already reflects a pending suggestion. Until it is
    # accepted, a repeat instruction still applies to the older working copy.
    current = (working.get("brief") or {}).get("concise")
    if not isinstance(current, bool):
        return None
    before = request.brief.model_copy(update={"concise": current})
    if p._revise(before, scope, None).concise != current:
        return held_mail_action(thread)
    return None


def one_off_email(instruction: str) -> bool:
    """A one-time writing request can coexist with an unrelated open draft."""
    text, _, controls, _, _ = _clauses(_current_instruction(instruction), {})
    return bool(not _UNSUPPORTED.search(text) and not any(controls[k] for k in ("pause", "cancel", "resume"))
                and _pattern(r"今次|呢次|只限今次|\b(?:this (?:time|once|one)|just once)\b").search(text)
                and _EMAIL.search(text))


def _limited_tasks(text: str) -> set[Action]:
    """A request for 'only meeting questions' narrows an earlier request."""
    limited = set()
    for part in text.split(", "):
        if _pattern(r"淨係|只(?:想|要|需)|\b(?:only|just)\b").search(part):
            limited.update(_purposes(part, {}, None) & _TARGETED)
    return limited


def planner_fields(instruction: str, choice_count: int, pending: list[Action], held: Action | None = None) -> dict:
    """Apply explicit edits before showing pending work. Keep buyer defaults local."""
    text, _, controls, declined, language = _clauses(_current_instruction(instruction), {})
    matches = list(_ORDINAL.finditer(text))
    position = 0
    if len(matches) == 1:
        match = matches[0]
        prefix = text[:match.start()].strip()
        # In "Example Bravo first", first describes priority, not list position.
        priority = (match[0].lower() == "first" and prefix and not prefix.endswith(",")
                    and not _pattern(r"\b(the|use|pick|choose|take|select|try|prefer|want|with)$").search(prefix))
        ordinal = _position(match)
        if not priority and 1 <= ordinal <= choice_count:
            position = ordinal
    control = next((name for name in ("cancel", "pause", "resume") if controls[name]), None)
    refs = dict(position=position, file=bool(p._DOCUMENT.search(text)),
                meetingLocale=language, emailControl=control)
    limited = _limited_tasks(text)
    remaining = [task for task in pending if task not in declined and (not limited or task in limited)
                 and not (task in p._WRITING and control in {"pause", "cancel"})]
    # Closed cues only. No record IDs, draft text, tool permissions or expected plans.
    routing = dict(lookupScope=_lookup_scope(text), unsupported=bool(_UNSUPPORTED.search(text)),
                   replyToPushback=bool(_has_pushback(text) and _REPLY.search(text)),
                   resumeKind=p._MAIL_KINDS.get(held) if control == "resume" else None)
    return dict(references=refs, pending=remaining, routing=routing)


def pending_choices(previous: dict) -> list[Action]:
    """Only incomplete, selectable outcomes can follow a buyer choice."""
    return list(dict.fromkeys(
        s["action"] for s in previous.get("steps", [])
        if s["status"] == "choice" and s["action"] in _TARGETED
        and s.get("reason") in {None, "select_buyer", "select_source", "awaiting_previous_step"}
        and not (s["action"] in p._WRITING and previous.get("emailState") in {"paused", "cancelled"})
    ))


def waiting_for_source(previous: dict) -> bool:
    return any(s["action"] == "document" and s["status"] in {"choice", "blocked"}
               and s.get("reason") in {None, "select_source", "source_unavailable"}
               for s in previous.get("steps", []))


def source_requirements(previous: dict, actions: set[Action]) -> set[Action]:
    """A name or a position cannot stand in for a pending source confirmation."""
    if not waiting_for_source(previous):
        return set()
    waiting = {s["action"] for s in previous.get("steps", [])
               if s["status"] == "choice" and s.get("reason") == "select_source"}
    if not actions & waiting:
        return set()
    return {"document", "compare"} if "compare" in waiting else {"document"}


def _sequence(actions: set[Action]) -> list[_Outcome]:
    # Dependencies describe evidence and selection, never one sibling output
    # waiting for another. Independent work survives a blocked draft or lookup.
    steps = []
    for action in p._SKILLS:
        if action not in actions:
            continue
        requires = []
        if action in _TARGETED and "compare" in actions:
            requires = ["compare"]
        elif action in _TARGETED | {"compare"} and "document" in actions:
            requires = ["document"]
        steps.append(_Outcome(action=action, requires=requires))
    return steps


# Strip only complete task clauses from the addressee check. Any remaining
# names still need resolution, including a name after a tone correction.
_ONE_OFF_PREFIX = _pattern(r"^(?:just )?(?:this (?:once|time)|for this (?:one|e-?mail|draft))(?: only)?, ")
_TASK_CLAUSE = _pattern(
    r", (?:talking points in (?:english|chinese|cantonese)|"
    r"(?:please )?focus on (?:samples?|packaging|pack sizes?|sourcing|importing|distribution)|"
    r"(?:this time )?(?:use )?(?:" + p._STANDARD_LENGTH + r")(?: this time)?|"
    r"get ready for (?:a|the|our) meeting|"
    r"(?:add|give me|show me|suggest) (?:some |the |a |an )?(?:(?:english|chinese|cantonese) )?"
    r"(?:meeting (?:questions|agenda)|talking points)(?: too| as well| instead)?|"
    r"tone\s*(?:要|用|should be |is )\s*(?:soft|gentle|friendly|warm|溫和|親切)|"
    r"(?:(?:intro|follow[- ]?up) )?e-?mail\s*(?:用|要)\s*(?:soft|gentle|friendly|warm) tone|"
    r"with (?:a )?(?:gentle|gentler|soft|softer|warm|warmer|friendly|polite) tone|"
    r"(?:i|we) (?:only |just )?(?:want|need) (?:the |a |an )?"
    r"(?:follow[- ]?up(?: e-?mail)?|introduction|draft|meeting questions)|"
    r"(?:drop|cancel|pause|discard|hold) (?:the |my |this )?(?:e-?mail|draft|outreach)|"
    r"(?:both|only|just) (?:a |the )?meeting(?: questions| agenda| prep)?)(?=,|$)"
)
_SOURCE_QUESTION = _pattern(
    r"\b(?:does|did) (?:this|the|our) (?:document|file|attachment|excerpt) say\b"
)
_SOURCE_TOPIC = _pattern(
    r"^(?:please )?(?:check|read|review|consult) (?:the|this|our) (?:document|file|attachment|excerpt) "
    r"for (?:approved |proposed )?(?:prices?|pricing|terms|certifications?|lead times?|channels?)(?:, |$)"
)
_OBJECTION_FROM_BUYER = _pattern(
    r"\b(?:to (?:handle|address)|(?:response|reply|answer) to) (?:a |an |the |this |their )?"
    r"(?:price |pricing )?(?:objection|concern) from (?:the )?(?=\ufffc(?:,|$))"
)
_NON_RECIPIENT = _pattern(
    r"\b(?:with more details?|wait(?:ing)? for (?:the|this|our) (?:document|file|attachment|source)|"
    r"(?:reply|response|respond) to (?:the|a|an|this|their) (?:price |pricing )?(?:objection|concern))(?=,|$)"
)
_UNKNOWN = _pattern(
    r"^(?!(?:from|using|use) (?:the |this )?(?:attachment|file|document|excerpt),)"
    r"(?!(?:please|now|draft|email|meeting|compare|prepare|prep|write|make|keep|follow|reply|"
    r"no|pause|cancel|resume|okay|yes|ok|sure|thanks|first|next|also|finally)\b)"
    r"[a-z0-9-]+(?: [a-z0-9-]+){0,2},\s*(?:\ufffc|draft|write|prepare|email|follow)|"
    r"(?:公司|商行|集團|企業)\s*(?:話|嫌|表示|覺得)|"
    r"\bb\d+\b|未知|其他公司|另一間公司|(?:畀|俾|給|致|準備同|為)\s*(?!\s|\ufffc|佢|對方|同一|呢間|我|嗰間)\S|"
    r"\b(?:to|for|with)\s+(?!(?:the )?\ufffc|(?:them|him|her|it|us|now|me|this|that|english|chinese|cantonese|"
    r"the same|the other|the meeting|our meeting|their|a meeting|a call|ask|draft|prepare|write)\b|同一|佢)\S|"
    r"\be-?mail\s+(?!(?:them|him|her|in|draft|it|this|again|please|for|to|and|with|first|now|"
    r"shorter|short|inquiry|outreach|introduction)\b|\ufffc)[a-z0-9]|"
    r"\b(?!(?:they|he|she|buyer|customer)\b)[a-z0-9]+\s+(?:(?:says?|said|thinks?|objects?)\b|話|嫌)|"
    r"\ufffc\s*(?:、|&|\bor\b|,)\s*(?!(?:a|an|ask|also|draft|write|make|prep|prepare|respond|"
    r"meeting|follow|please|how|what|do|keep|the|in|not|no|pick|explain|change|use)\b)[a-z0-9]|"
    r"\b(?:unknown|another company|another buyer|foods|ltd|limited|inc|corp)\b"
)


def _recipient(request, thread, previous, buyers, brief, text, named, positions, actions, batch):
    # "This time, Acme, draft ..." must still check Acme before using the active buyer.
    recipient_text = _ONE_OFF_PREFIX.sub("", text)
    recipient_text = _SOURCE_QUESTION.sub("file", _TASK_CLAUSE.sub("", recipient_text))
    recipient_text = _SOURCE_TOPIC.sub("", recipient_text)
    recipient_text = _NON_RECIPIENT.sub("task", recipient_text)
    # The objection is the topic. Keep the explicit buyer after "from" and
    # check for conflicting names below.
    recipient_text = _OBJECTION_FROM_BUYER.sub("objection from ", recipient_text)
    if not actions & (_TARGETED | {"compare"}) or batch or _UNKNOWN.search(recipient_text):
        return None
    if positions or p._OTHER.search(text):
        selected = request.selected
        if (selected != thread.get("selected") or selected != previous.get("order", selected)
                or len(positions) > 1 or named or len(selected) > brief.count):
            return None
        if positions:
            index = positions[0] - 1
            return selected[index] if 0 <= index < len(selected) else None
    if named:
        return next(iter(named)) if len(named) == 1 else None
    active = request.activeId or thread.get("activeId") or previous.get("buyerId")
    if active not in buyers:
        active = None
    context = request.model_copy(update={"activeId": active})
    # Resolve contextual pronouns only after ruling out an unresolved explicit
    # addressee. Keep the existing market, segment and shortlist checks.
    return p._recipient(context, brief, "另一間" if p._OTHER.search(text) else "", set(),
                        dict.fromkeys(actions), buyers)


def _validate_proposal(proposed: IntentProposal, actual: IntentProposal) -> None:
    if {s.action: s.requires for s in proposed.steps} != {s.action: s.requires for s in actual.steps}:
        raise ValueError("unsupported outcome or dependency")
    if proposed.ordinal is not None and proposed.ordinal != actual.ordinal:
        raise ValueError("unverified position")
    for supplied, verified in ((proposed.controls, actual.controls), (proposed.changes, actual.changes)):
        for key in supplied.model_fields_set:
            if getattr(supplied, key) != getattr(verified, key):
                raise ValueError("unsupported field change")


def _resolve(request: PlanRequest, project: dict, thread: dict, proposed: IntentProposal | None):
    buyers = {b["id"]: b for b in project["buyers"]}
    brand = project.get("brand", {})
    if (request.proposal is not None or brand.get("id", request.brandId) != request.brandId
            or thread.get("id", request.threadId) != request.threadId
            or len(set(request.selected)) != len(request.selected) or set(request.selected) - buyers.keys()
            or request.activeId is not None and request.activeId not in buyers):
        raise ValueError("invalid request scope")
    previous = (thread.get("plan") or {}).get("assistant") or {}
    state = previous.get("emailState")
    pending = state not in {"paused", "cancelled"} and (request.brief.email or state == "waiting")
    raw = _current_instruction(request.text)
    text, scope, controls, declined, _ = _clauses(raw, previous)
    explicit_count = p._count(scope.lower())
    text, named = p._mentions(text, buyers)
    text = _pattern(r"\ufffc first(?=,|$)").sub("\ufffc", text)
    outstanding = set(pending_choices(previous))
    named_choice = len(named) == 1 and bool(_pattern(
        r"(?:^|, )(?:(?:please |let['’]s |let us )?(?:choose|pick|select|use|go with|揀|選擇|用)\s*)?"
        r"\ufffc(?:\s*先| please)?(?=,|$)"
    ).search(text))
    if named_choice and outstanding:
        text = _pattern(r"(?:\b(?:choose|pick|select)\b|揀|選擇)\s*(?=\ufffc)").sub("", text)
    if proposed and proposed.controls.gentle and _pattern(
        r"唔好畀壓力|輕描淡寫|客氣|\b(?:low[- ]pressure|warm|friendly|understated|light touch)\b"
    ).search(text):
        controls["gentle"] = True
    scope, _ = p._mentions(scope, buyers)
    scope = _pattern(r"同一[間家個]|呢[間家個]|嗰[間家個]").sub("佢", scope)
    positions = [_position(m) for m in _ORDINAL.finditer(text)]
    ordinal = positions[0] if len(positions) == 1 and 1 <= positions[0] <= 1000 else None
    if positions:
        text = _ORDINAL.sub("\ufffc", text)
        scope = _ORDINAL.sub(" ", scope)
        text = _pattern(r"揀|選擇|\b(?:pick|choose|select)\b").sub(" ", text)
    stopped = controls["pause"] or controls["cancel"]
    invalid = (_UNSUPPORTED.search(text) or controls["resume"] and
               (stopped or state == "cancelled" or not (state in {"paused", "waiting", "ready"} or pending)))
    actions = _purposes(text, previous, proposed)
    if controls["resume"] and not invalid:
        held = held_mail_action(thread)
        if held and not _INTRO.search(text) and not actions.intersection({"followup", "objection"}):
            actions.discard("draft")
            actions.add(held)
    # Only an explicit request addressed to a recognised buyer can trigger this
    # local fallback. Recipient, refusal and permission checks still run below.
    if len(named) == 1 and _INTRO_NOTE.search(text):
        actions.add("draft")
        if _pattern(r"\b(?:warm|friendly)\b").search(text):
            controls["gentle"] = True
    revised = p._revise(request.brief, scope, None)
    changed = {k for k in revised.model_fields_set if getattr(revised, k) != getattr(request.brief, k)}
    segment = p._CHANNEL.search(scope) or p._MARKET.search(scope) or p._count(scope.lower()) or "product" in changed
    if not actions and (segment or p._OTHER.search(text) or _pattern(r"買家|名單|客戶|\b(?:list|buyers?|leads?|prospects?)\b").search(text)):
        actions.add("compare")
    if (not actions and (project.get("documentSelection") or project.get("hasBrandDocuments"))
            and (_DOC_QUESTION.search(text) or _DOC_TOPIC.search(text))):
        actions.add("document")
    # Resolve an answer to a choice as a continuation of the requested work.
    # "Second one" may unlock a follow-up and an agenda independently.
    limited = _limited_tasks(text)
    if (positions or named_choice) and not limited:
        actions.update(outstanding - declined)
    if stopped:
        actions.difference_update(p._WRITING)
    elif (not named and not positions and actions <= {"draft"} and not _INTRO.search(text)
          and translating_followup(request, thread)):
        actions = {"followup"}
    elif not actions and not named and not positions and (edit := active_length_edit(request, thread)):
        actions.add(edit)
    elif not limited and not (actions | declined).intersection(p._WRITING) and (controls["resume"] or pending and (
        positions or _GENTLE.search(raw) or changed & {"language", "concise"}
        or "compare" in actions and segment or named and not actions and not text.strip(" ,\ufffc先")
    )):
        # A length-only correction edits the current email, including a follow-up or reply.
        held = held_mail_action(thread) if "concise" in changed and not named and not positions else None
        actions.update((outstanding & p._WRITING) or {held or "draft"})
    if not request.source and "document" not in declined:
        actions.update(source_requirements(previous, actions))
    if not actions and (positions or named and not text.strip(" ,\ufffc先")):
        actions.add("compare")
    # Two deliverables do not imply two recipients. Retain other explicit batch cues.
    batch_text = _BOTH_OUTPUTS.sub("", text) if len(actions & _TARGETED) > 1 else text
    controls["batch"] = bool(actions & p._WRITING and _BATCH.search(batch_text))
    if invalid or not actions and not (stopped or controls["rememberShort"]):
        actions = {"clarify"}
        scope, ordinal = "", None
        controls.update(pause=False, cancel=False, resume=False, batch=False, rememberShort=False,
                        gentle=previous.get("gentle", False), clarification="request")
        stopped = False

    email = False if stopped else True if actions & p._WRITING else None
    brief = p._revise(request.brief, scope, email)
    if explicit_count is None and len(named) > 1 and "compare" in actions and brief.count != len(named):
        brief = brief.model_copy(update={"count": len(named), "revision": brief.revision + 1})
    in_market = not brand.get("market") or p._market_key(brand["market"]) == p._market_key(brief.market)
    target = _recipient(request, thread, previous, buyers, brief, text, named, positions, actions,
                        controls["batch"]) if in_market else None
    if "document" in actions and not p.document_source_ready(request, project):
        controls["clarification"] = "source"
    elif not target and (actions & _TARGETED or "compare" in actions and (positions or p._OTHER.search(text))):
        controls["clarification"] = "buyer"
    changes = {k: v for k, v in brief.model_dump().items()
               if k not in {"revision", "email"} and v != getattr(request.brief, k)}
    result = IntentProposal(steps=_sequence(actions), changes=changes, controls=controls, ordinal=ordinal)
    if proposed is not None:
        _validate_proposal(proposed, result)
    return result, brief, buyers.get(target), in_market


def propose(request: PlanRequest, project: dict, thread: dict) -> dict:
    """Produce a local, model-shaped response without reading evidence or running skills."""
    result, *_ = _resolve(request, project, thread, None)
    return result.model_dump(exclude_none=True)


def interpret(request: PlanRequest, project: dict, thread: dict, can_write: bool, *, proposal=None) -> dict:
    """Bind intent to scoped records, catalogue capabilities and current access."""
    if proposal is not None and not isinstance(proposal, dict):
        raise ValueError("expected a proposal object")
    proposed = IntentProposal.model_validate(proposal) if proposal is not None else None
    result, brief, buyer, in_market = _resolve(request, project, thread, proposed)
    steps = {}
    for item in result.steps:
        skill_id, capability = p._SKILLS[item.action]
        skill = p.load_skill(skill_id, "1")
        locale = "zh-HK" if request.lang == "zh" else "en"
        if locale not in skill.languages or capability not in skill.allowed_actions:
            raise ValueError("unsupported skill locale or capability")
        status, reason = p._status(item.action, request, project, buyer, can_write,
                                   [steps[k] for k in item.requires], False, in_market)
        if item.action == "compare" and result.controls.clarification == "buyer" and len(result.steps) == 1:
            status, reason = "choice", "select_buyer"
        steps[item.action] = Step(id=item.action, action=item.action, skill=skill.id,
                                  status=status, reason=reason, requires=item.requires)
    decision = next((s.action for s in steps.values() if s.status in {"ready", "choice"}), "clarify")
    plan = Plan(id=request.clientMessageId, brief=brief, steps=list(steps.values()),
                decision=decision, buyerId=buyer["id"] if buyer else None)
    return plan.model_dump(exclude_none=True) | {"controls": result.controls.model_dump(exclude_none=True)}
