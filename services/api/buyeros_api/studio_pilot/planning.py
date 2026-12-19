"""Deterministic Studio plans. Only the seller's instruction is parsed, never evidence."""
from __future__ import annotations

import re
import unicodedata
from typing import Literal

from pydantic import Field, field_validator

from ..sales.registry import load_skill
from ..sales.turn_contracts import MAX_TURN_STEPS, ShortText, Text, TurnRequest
from .schema import Action, Brief, Key, Lang, Plan, Step, Strict

Status = Literal["ready", "choice", "blocked", "done"]
_SKILLS = {
    "document": ("understand-documents", "documents.read"),
    "research": ("sales-research", "research.read"),
    "compare": ("review-buyers", "buyers.review"),
    "draft": ("sales-outreach", "drafts.prepare"),
    "meeting": ("sales-prep", "documents.prepare"),
    "objection": ("sales-objections", "documents.prepare"),
    "followup": ("sales-followup", "drafts.prepare"),
    "report": ("sales-report", "reports.read"),
    "clarify": ("sales-prospect", "tasks.plan"),
}
_MAIL_KINDS = {"draft": "intro", "objection": "objection", "followup": "followup"}
_WRITING = set(_MAIL_KINDS)


class ProposedStep(Strict):
    # IDs are local dependency labels only. They never address a project resource.
    id: Key
    action: Action
    requires: list[Key] = Field(default_factory=list, max_length=MAX_TURN_STEPS)
    skill: ShortText | None = None


class Proposal(Strict):
    steps: list[ProposedStep] = Field(min_length=1, max_length=MAX_TURN_STEPS)


class PlanRequest(Strict):
    brandId: Key
    threadId: Key
    clientMessageId: Key
    revision: int = Field(ge=0)
    text: Text
    lang: Lang
    brief: Brief
    source: bool
    selected: list[Key] = Field(max_length=1000)
    activeId: Key | None = None
    proposal: Proposal | None = None

    @field_validator("text")
    @classmethod
    def device_bound(cls, value: str) -> str:
        return TurnRequest.device_text_bound(value)


def _pattern(expression: str) -> re.Pattern:
    # ASCII word boundaries also match English beside Cantonese without a space.
    return re.compile(expression, re.I | re.ASCII)


def _normal(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).split())


def _mentions(text: str, buyers: dict) -> tuple[str, set[str]]:
    """Consume full names before matching words like Wholesale inside a name."""
    aliases: dict[str, set[str]] = {}
    for key, buyer in buyers.items():
        names = [buyer["name"], *buyer["name"].split("/")]
        # Only code-like IDs are safe in prose. A word such as "a" or "draft"
        # and a bare count must never silently override the selected buyer.
        if re.search(r"[A-Za-z]", key) and re.search(r"[0-9]", key):
            names.append(key)
        for name in names:
            name = _normal(name).lower()
            if name:
                aliases.setdefault(name, set()).add(key)

    found = set()
    for name in sorted(aliases, key=len, reverse=True):
        text, hits = _pattern(r"(?<![a-z0-9])" + re.escape(name) + r"(?![a-z0-9])").subn("\ufffc", text)
        if hits:
            found.update(aliases[name])
    return text, found


_CHAINS = _pattern(r"連鎖餐廳|連鎖食肆|餐廳集團|餐廳連鎖|\b(?:restaurant chains?|chain restaurants?)\b")
_CHANNEL = _pattern(
    r"(?P<f>餐飲|餐廳|食肆|\b(?:food[- ]?service|catering|restaurants?)"
    r"(?: (?:suppliers?|distributors?|wholesalers?))?\b)"
    r"|(?P<r>零售|超市|\b(?:retail(?:ers?)?|supermarkets?|grocers?)\b)"
    r"|(?P<w>批發|分銷|經銷|入口商|進口商|\b(?:wholesale(?:rs?)?|distributors?|importers?)\b)"
)
_NUMBERS = ("zero one two three four five six seven eight nine ten eleven twelve thirteen "
            "fourteen fifteen sixteen seventeen eighteen nineteen twenty").split()
_NUMBER = _pattern(
    r"(?<![a-z0-9.-])(?:\d{1,4}|" + "|".join(_NUMBERS) +
    r")(?![a-z0-9-]|\.\d)|[一二兩三四五六七八九]?十[一二兩三四五六七八九]?|[一二兩三四五六七八九]"
)


def _count(text: str) -> int | None:
    for match in reversed(list(_NUMBER.finditer(text))):
        before = text[:match.start()].rstrip()
        after = text[match.end():].lstrip()
        if re.search(r"(?:第|另|另外|\bfrom|\bof|\bother)$", before) or re.match(
            r"kg|g\b|ml|公斤|封|頁|份|包|e-?mails?\b|letters?\b", after
        ):
            continue
        # "較合適嘅一間" / "其中一間" refers to one choice, not a requested shortlist size.
        if re.search(r"(?:嘅|的|哪|邊|其中|係|是)$", before):
            continue
        if (not before and not after or
                re.search(r"揀$|搵$|選$|要$|改[做為成]$|只睇$|\b(?:pick|choose|find|shortlist|top|only|"
                          r"select|make it|change (?:it |count )?to|just)$", before) or
                re.match(r"間|家|名|個買家|買家|零售|批發|餐飲|(?:[a-z-]+\s+){0,3}"
                         r"(?:buyers?|companies|wholesalers?|retailers?|suppliers?|prospects?|distributors?)\b", after)):
            word = match[0].replace("兩", "二")
            if word in _NUMBERS:
                return _NUMBERS.index(word)
            if word.isdecimal():
                return int(word)
            tens, _, ones = word.partition("十")
            digits = "零一二三四五六七八九"
            if "十" in word:
                return 10 * digits.index(tens or "一") + digits.index(ones or "零")
            return digits.index(word)
    return None


_MARKET = _pattern(
    r"英國|大不列顛|新加坡|香港|澳門|台灣|臺灣|中國|日本|韓國|馬來西亞|美國|加拿大|澳洲|法國|德國"
    r"|\b(?:United Kingdom|Great Britain|Britain|British|U\.?K|GB|Singapore|SG|Hong Kong|HK|"
    r"Taiwan|China|Japan|South Korea|Malaysia|United States|USA|Canada|Australia|France|Germany|Vietnam|Thailand)\b"
)
_PRODUCT = _pattern(
    r"(?:泰國?|越南|日本)?(?:茉莉香?|香|糙|白|大)?米|(?:散裝|散葉|即溶|速溶|即飲|瓶裝|樽裝)?(?:烏龍|綠|紅|茉莉)?茶(?:葉|包|飲品)?"
    r"|\b(?:(?:Thai|Vietnamese|Japanese) )?(?:(?:jasmine|fragrant|white|brown) )?rice\b"
    r"|\b(?:(?:instant|loose[- ]leaf|ready[- ]to[- ]drink|bottled|RTD) )?(?:(?:oolong|green|black|jasmine) )?"
    r"tea(?: bags?| leaves)?\b|\bloose[- ](?:leaf|leaves)\b"
)


def _market_key(value: str) -> str:
    key = value.lower().replace(".", "").strip()
    if key in {"英國", "大不列顛", "gb", "united kingdom", "british", "great britain", "britain"}:
        return "uk"
    if key in {"新加坡", "singapore"}:
        return "sg"
    return key


_STANDARD_LENGTH = (
    r"(?:標準|一般|正常)(?:嘅|的)?(?:篇幅|長度)|"
    r"\b(?:standard|normal|regular)[ \u2010\u2011-]length\b"
)


def _revise(brief: Brief, text: str, email: bool | None) -> Brief:
    changes = {}
    channels = [match.lastgroup for match in _CHANNEL.finditer(_CHAINS.sub(" ", text))]
    if len(set(channels)) == 1 or channels and _pattern(r"改[做為成睇]|轉做|\b(?:switch|change)\b").search(text):
        changes["channel"] = channels[-1]
    if count := _count(text.lower()):
        changes["count"] = count
    if markets := _MARKET.findall(text):
        market = markets[-1]
        if _market_key(market) != _market_key(brief.market):
            changes["market"] = "UK" if _market_key(market) == "uk" else market
    if products := _PRODUCT.findall(text):
        changes["product"] = "Thai rice" if products[-1].lower() in {"泰國米", "thai rice"} else products[-1]
    elif product := _pattern(r"(?:產品\s*(?:改做|改為|轉做|係|是|:)|\bproduct\s*(?:to|is|:))\s*([^,.;。!?]+)").search(text):
        changes["product"] = product[1].strip()
    if languages := _pattern(r"英文|英語|中文|廣東話|粵語|繁中|\b(?:english|chinese|cantonese)\b").findall(text):
        changes["language"] = "en" if languages[-1].lower() in {"english", "英文", "英語"} else "zh"
    if _pattern(r"短啲|簡短|精簡|簡潔|\b(?:short|shorter|concise|brief email)\b").search(text):
        changes["concise"] = True
    if _pattern(_STANDARD_LENGTH + r"|詳細|長啲|\b(?:longer|more details?|detailed)\b").search(text):
        changes["concise"] = False
    if email is not None:
        changes["email"] = email
    if any(getattr(brief, key) != value for key, value in changes.items()):
        return Brief(**(brief.model_dump() | changes | {"revision": brief.revision + 1}))
    return brief


_DOCUMENT = _pattern(r"文件|摘錄|附件|試點計劃|\b(?:documents?|attachments?|pdf|file|tc[- ]?01|excerpt|pilot)\b")
_RESEARCH = _pattern(r"研究|調研|搜尋|搜索|上網|補全資料|\b(?:research|search|look up|enrich(?:ment)?)\b")
_COMPARE = _pattern(r"揀|搵|篩選|挑選|列出|比較|對比|邊間|\b(?:shortlist|pick|choose|select|find|identify|rank|compare|comparison|versus|vs)\b")
_OTHER = _pattern(r"另一[間家]|另外一[間家]|\b(?:the )?other (?:one|buyer|company)\b")
_NO = r"(?:唔使|不用|唔好|暫時唔|\bno\b|\bwithout\b|\bdon['’]t\b|\bdo not\b)[^,.;。!?]{0,14}"
_NO_EMAIL = _pattern(_NO + r"(?:信|電郵|郵件|e-?mail|outreach|draft)")
_NO_RESEARCH = _pattern(_NO + r"(?:搜尋|搜索|研究|調研|research|search)")
_SPECIFIC = {
    "objection": _pattern(r"太貴|嫌貴|異議|拒絕|點覆|\b(?:objections?|too expensive|too high|too pricey|pushback|price response)\b"),
    "followup": _pattern(r"跟進信|跟進電郵|跟進郵件|^跟進|再跟進|\bfollow[- ]?up\b"),
    "meeting": _pattern(r"會議|開會|見客|會面|個會|見面|\b(?:meeting|agenda|talking points)\b"),
    "report": _pattern(r"報告|匯報|進度|周報|週報|\b(?:reports?|progress update|status update)\b"),
    "draft": _pattern(r"電郵|郵件|開發信|介紹信|草稿|(?:寫|擬|起草|草擬).{0,10}信|\b(?:e-?mails?|draft|outreach|introduction|reach out)\b"),
}


def _interpret(text: str, request: PlanRequest, named: set[str]) -> tuple[Brief, list[Action]]:
    previous = request.brief
    explicit_count = _count(text.lower())
    if _pattern(r"寄出|發送|傳送|幫我寄|匯出|\b(?:send|export|publish)\b").search(text):
        if request.proposal:
            raise ValueError("unsupported pilot operation")
        return previous, ["clarify"]
    specific = next((action for action, pattern in _SPECIFIC.items() if pattern.search(text)), None)
    proposes_writing = request.proposal and any(s.action in _WRITING for s in request.proposal.steps)
    email = True if specific in _WRITING or proposes_writing else None
    if _NO_EMAIL.search(text):
        if proposes_writing:
            raise ValueError("proposal contradicts seller instruction")
        email = False
        if specific in _WRITING:
            specific = None
    brief = _revise(previous, text, email)
    actions = []
    if _DOCUMENT.search(text):
        actions.append("document")
    if _RESEARCH.search(text) and not _NO_RESEARCH.search(text):
        actions.append("research")
    # Direct questions and named recipients need no new shortlist.
    scope = _CHANNEL.search(text) or _MARKET.search(text) or _count(text.lower()) or brief.product != previous.product
    asks_for_buyers = _pattern(r"買家|名單|客戶|\b(?:list|buyers?|prospects?|leads?)\b").search(text)
    if (_COMPARE.search(text) or _OTHER.search(text)
            or not specific and not actions and (named or scope or asks_for_buyers)):
        actions.append("compare")
    if specific:
        actions.append(specific)
    elif brief.email and (("compare" in actions and scope and not _OTHER.search(text)) or
                          previous.language != brief.language or previous.concise != brief.concise):
        actions.append("draft")
    if explicit_count is None and len(named) > 1 and "compare" in actions and brief.count != len(named):
        brief = brief.model_copy(update={"count": len(named), "revision": brief.revision + 1})
    return brief, actions or ["clarify"]


def _sequence(actions: list[Action], proposal: Proposal | None) -> dict[Action, list[Action]]:
    """Only earlier steps can be dependencies, ruling out cycles and dangling labels."""
    steps = {}
    if proposal is not None:
        labels = {}
        for step in proposal.steps:
            if step.id in labels or step.action in steps or len(set(step.requires)) != len(step.requires):
                raise ValueError("duplicate proposal step or dependency")
            if step.skill is not None and step.skill != _SKILLS[step.action][0]:
                raise ValueError("skill does not support this pilot action")
            if any(label not in labels for label in step.requires):
                raise ValueError("unknown or cyclic proposal dependency")
            steps[step.action] = [labels[label] for label in step.requires]
            labels[step.id] = step.action
        return steps

    # Fresh research is optional. Local reads never depend on it.
    previous = []
    for action in actions:
        if action == "research":
            steps[action] = []
        else:
            steps[action] = previous
            previous = [action]
    return steps


def _recipient(request: PlanRequest, brief: Brief, text: str, named: set[str],
               actions: dict, buyers: dict) -> str | None:
    if not (actions.keys() & (_WRITING | {"compare", "meeting"})):
        return None
    if _pattern(r"\bb\d+\b|兩間都|全部公司|\b(?:both|everyone|all of them|another company)\b").search(text):
        return None
    if named:
        # A recognised name alongside another, unknown company is still ambiguous.
        if _pattern(r"\ufffc\s*(?:同埋|以及|、|&|\band\b|\bor\b)\s*(?!\b(?:ask|draft|write)\b)\S"
                    r"|(?:同埋|以及|、|&|\band\b|\bor\b)\s*\ufffc").search(text):
            return None
        return next(iter(named)) if len(named) == 1 else None
    if any(getattr(brief, key) != getattr(request.brief, key) for key in ("market", "product", "channel")):
        return None
    selected = request.selected[:brief.count]
    if _OTHER.search(text):
        others = [key for key in selected if key != request.activeId]
        return others[0] if request.activeId in selected and len(others) == 1 else None
    if "compare" in actions or _pattern(
        r"其他公司|(?:畀|俾|給|致)\s*(?!佢哋|佢|對方)\S|"
        r"\be-?mail\s+(?!(?:them|him|her|in|draft|it|this|again|please)\b)[\w一-龥]|"
        r"\b(?:to|for|with)\s+(?!(?:them|him|her|this (?:buyer|company)|the same (?:buyer|company))\b)\S"
    ).search(text):
        return None
    candidate = request.activeId or (selected[0] if len(selected) == 1 else None)
    if candidate and brief.channel and buyers[candidate].get("channel") != brief.channel:
        return None
    if candidate in request.selected and candidate not in selected:
        return None
    return candidate


def document_source_ready(request: PlanRequest, project: dict) -> bool:
    """Use explicitly selected brand documents, otherwise the legacy TC-01 source."""
    if project.get("documentSelection"):
        return bool(project.get("sourceDocuments"))
    return bool(request.source and project.get("source"))


def _status(action: Action, request: PlanRequest, project: dict, buyer: dict | None, can_write: bool,
            dependencies: list[Step], compound: bool, in_market: bool) -> tuple[Status, str | None]:
    if action == "research":
        return "blocked", "research_disabled"
    if action == "clarify":
        return "choice", "clarify_request"
    if action in _WRITING:
        if not can_write:
            return "blocked", "write_access_required"
        if buyer and (buyer.get("eligibility") != "accepted" or buyer.get("unclassified")
                      or not buyer.get("date") or not buyer.get("signal")):
            return "blocked", "buyer_review_required"
    if any(step.status == "blocked" for step in dependencies):
        return "blocked", "dependency_blocked"
    if any(step.status != "done" for step in dependencies):
        return "choice", "awaiting_previous_step"
    if action == "document":
        if project.get("documentSelection"):
            if project.get("knowledgeLanguageMissing"):
                return "blocked", "language_unavailable"
            if project.get("sourceDocuments"):
                return ("done" if compound else "ready"), None
            if project.get("hasBrandDocuments"):
                return "choice", "select_source"
            return "blocked", "source_unavailable"
        if not project.get("source"):
            if project.get("hasBrandDocuments"):
                return "choice", "select_source"
            return "blocked", "source_unavailable"
        if not request.source:
            return "choice", "select_source"
        return ("done" if compound else "ready"), None
    if action in _WRITING | {"meeting"} and not buyer:
        return "choice", "select_buyer"
    if action == "compare":
        if not in_market or not project["buyers"]:
            return "blocked", "no_market_records"
        if _CHAINS.search(request.text):
            return "choice", "no_confirmed_chains"
        if _OTHER.search(request.text) and not buyer:
            return "choice", "select_buyer"
    return "ready", None


def plan_turn(request: PlanRequest, project: dict, can_write: bool) -> dict:
    """Plan against the caller's scoped snapshot without dispatching or modifying it."""
    brand = project.get("brand", {})
    buyers = {buyer["id"]: buyer for buyer in project["buyers"]}
    if brand.get("id", request.brandId) != request.brandId:
        raise ValueError("brand outside project")
    if (len(set(request.selected)) != len(request.selected) or set(request.selected) - buyers.keys()
            or request.activeId is not None and request.activeId not in buyers):
        raise ValueError("invalid buyer reference")

    text = _pattern(r"(?:\binstead of\b|\brather than\b|而唔係|唔係|唔要|不要|(?<!do )\bnot\b(?! only))"
                    r"[^,。.?!;]*?(?=改做|改為|轉做|係|而是|\bbut\b|[,。.?!;]|$)").sub(" ", _normal(request.text))
    text, named = _mentions(text, buyers)
    brief, actions = _interpret(text, request, named)
    sequence = _sequence(actions, request.proposal)
    target = _recipient(request, brief, text, named, sequence, buyers)
    in_market = not brand.get("market") or _market_key(brand["market"]) == _market_key(brief.market)
    if not in_market:
        target = None

    steps = {}
    for action, requires in sequence.items():
        skill_id, capability = _SKILLS[action]
        skill = load_skill(skill_id, "1")
        locale = "zh-HK" if request.lang == "zh" else "en"
        if locale not in skill.languages or capability not in skill.allowed_actions:
            raise ValueError("unsupported skill locale or capability")
        status, reason = _status(action, request, project, buyers.get(target), can_write,
                                 [steps[key] for key in requires], len(sequence) > 1, in_market)
        steps[action] = Step(id=action, skill=skill.id, action=action, status=status,
                             requires=requires, reason=reason)
    decision = next((s.action for s in steps.values() if s.status in {"ready", "choice"}), "clarify")
    return Plan(id=request.clientMessageId, brief=brief, steps=list(steps.values()),
                decision=decision, buyerId=target).model_dump(exclude_none=True)
