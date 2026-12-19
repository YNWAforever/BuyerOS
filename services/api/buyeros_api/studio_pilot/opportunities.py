"""Opportunity routing and bounded strategy for a single confirmed buyer."""
import re

from .planning import _market_key, _mentions, _normal
from .playbooks import STAGES, configured_stage_gaps, configured_stages, resolve_playbook
from .relationship import _DRAFT, _NEG, _extract, _unclear_participant
from .schema import Gap, Plan, Strict


class Strategy(Strict):
    priority: Gap


_DEAL = re.compile(r"\b(?:opportunit(?:y|ies)|deals?|pipeline)\b|商機|銷售進度", re.I)
_NEW = re.compile(r"(?:new|create|add|open a new)\s+(?:an? )?(?:opportunity|deal)|(?:新增|建立|開|加)(?:一?個)?(?:新)?商機", re.I)
_ADVICE = re.compile(r"how likely|chance.{0,15}order|sales strategy|how (?:should|can) (?:I|we) follow|"
                     r"next (?:best )?(?:step|move|action)|幾大機會|點(?:樣)?跟進|下一步|銷售策略", re.I)
_STAGES = (
    ("lost", r"\b(?:lost the deal|deal lost|declined the quote|rejected the offer)\b|拒絕.{0,100}報價|商機失敗|落單失敗"),
    ("won", r"\b(?:confirmed (?:the |an? )?order|placed (?:an? |the )?order|deal won)\b|已(?:經)?落單|確認訂單|成功成交"),
    ("negotiation", r"\bnegotiat(?:e|ing|ions?)\b|議價|洽談條款|磋商"),
    ("evaluation", r"(?:received|evaluating|testing|reviewing).{0,100}samples?|\bsample evaluation\b|收到.{0,100}樣辦|內部試食|評估緊樣辦"),
    ("quotation", r"(?:requested|wants?|asked for|needs?).{0,100}(?:quote|quotation|pricing)|quotation requested|想.{0,100}報價|要求報價"),
    ("sample", r"(?:requested|wants?|asked for|needs?).{0,100}samples?|samples? requested|想.{0,100}樣辦|要求樣辦"),
    ("meeting", r"\b(?:met|meeting completed|had a meeting)\b|開完會|傾完"),
    ("interested", r"\binterested\b|有興趣"),
    ("contacted", r"\bcontacted\b|已聯絡"),
    ("identified", r"\bidentified\b|已識別"),
)
_DEFAULT_GAPS = {
    "identified":["needs","approver"], "contacted":["needs","timing"], "interested":["needs","format","volume"],
    "meeting":["needs","approver","timing"], "sample":["format","timing"], "evaluation":["feedback","volume","approver"],
    "quotation":["volume","format","timing"], "negotiation":["terms","approver","timing"], "won":[], "lost":[],
}


def _current(deal):
    stack = []
    for event in deal["events"]:
        if event["kind"] == "undo":
            stack.pop()
        else:
            stack.append(event)
    return next((e for e in reversed(stack) if e["kind"]=="update"), None)


def _stage(text):
    for key, pattern in _STAGES:
        for clause in re.split(r"(?<=[.!?;,\n。！？；，])|\bbut\b|\band (?=will\b)|但係?", text, flags=re.I):
            uncertain = re.search(r"[?？]|未|可能|假如|如果|聽講|係咪|會唔會|"
                                  r"\b(?:may|might|could|if|possibly|maybe|would|will|whether)\b",clause,re.I)
            if not uncertain and not _NEG.search(clause) and re.search(pattern, clause, re.I):
                return key
    return None


def _title(masked):
    if not _NEW.search(masked):
        return None
    tail = _NEW.split(masked, maxsplit=1)[1]
    tail = re.sub(r"(?:for|with|畀|俾|同)?\s*\ufffc", "", tail, flags=re.I)
    tail = re.sub(r"^[\s:：,，-]*(?:called |named |名叫|叫做|叫)?", "", tail, flags=re.I)
    return re.split(r"[,，.。;；!！?\n]", tail)[0].strip(' "\'「」')[:100] or None


def _visible_stage(stage, resolved):
    if not stage:
        return None
    visible = configured_stages(resolved)
    if stage in visible:
        return stage
    if stage not in STAGES:
        return None
    index = STAGES.index(stage)
    active = [item for item in visible if item not in {"won", "lost"}]
    previous = [item for item in active if STAGES.index(item) < index]
    if previous:
        return previous[-1]
    following = [item for item in active if STAGES.index(item) > index]
    return following[0] if following else None


def opportunity_plan(req, project, thread, backend):
    text = req.text.strip()
    normal = _normal(text)
    buyers = {b["id"]: b for b in project["buyers"]}
    masked, named = _mentions(normal, buyers)
    detected_stage = _stage(text)
    explicit = bool(_DEAL.search(text))
    advice = bool(_ADVICE.search(text))
    create = bool(_NEW.search(text))
    progress = any(re.search(pattern, text, re.I) for _, pattern in _STAGES[:6])
    draft = bool(_DRAFT.search(text) and re.search(r"follow[- ]?up|跟進", text, re.I))
    deals = project.get("opportunities", [])
    if not explicit and not advice and not progress and not (draft and deals):
        return None
    if not explicit and re.search(r"translate|翻譯|會議筆記|開完會|meeting notes|just met|spoke to|^met\b", text, re.I):
        return None
    mixed = re.search(r"(?:\band\b|&|[a-z]同)\s*\ufffc|(?:for|with)\s+[^,。:：\ufffc]+\s+\ufffc", masked, re.I)
    buyer_id = next(iter(named)) if len(named)==1 and not mixed and not _unclear_participant(masked) else None
    # Only clear, context-only requests may refer implicitly to the active buyer.
    if not named and re.fullmatch(r"(?:show (?:my )?(?:opportunities|deals)|next (?:step|action)|"
                                  r"what should (?:we|i) do next|下一步|點跟進|睇商機)[?？.!。]?", text, re.I):
        buyer_id = req.activeId
    buyer = buyers.get(buyer_id, {})
    if (buyer.get("eligibility")!="accepted" or not buyer.get("version") or buyer.get("unclassified")
            or _market_key(req.brief.market)!=_market_key(project["brand"]["market"])):
        buyer_id = None
    scoped = [d for d in deals if buyer_id and d["buyerId"]==buyer_id and d["brandId"]==req.brandId
              and d["buyerVersion"]==buyer.get("version") and _current(d)]
    if not explicit and not advice and not scoped and not (progress and re.search(
            r"received|收到|quotation requested|negotiat|議價|確認訂單|落單|confirmed the order", text, re.I)):
        return None
    if not buyer_id and not (explicit or progress or advice):
        return None
    if not explicit and not named and not buyer_id and not progress:
        return None
    topics, timing, _ = _extract(text)
    intent = ("choose" if not buyer_id else "new" if create else "advice" if advice else
              "update" if progress or re.search(r"更新|update|進度", text, re.I) else "draft" if draft else "open")
    matches = [d for d in scoped if re.search(r"(?<![a-z0-9])"+re.escape(_normal(d["name"]))+r"(?![a-z0-9])",
                                            normal, re.I)]
    # Never guess which of several deals a buyer-only update concerns.
    chosen = matches[0] if len(matches)==1 else scoped[0] if len(scoped)==1 and not explicit else None
    if create or intent=="choose":
        chosen = None
    current = _current(chosen) if chosen else None
    resolved = resolve_playbook(project.get("brand") or {}, chosen)
    stage = _visible_stage(detected_stage, resolved)
    review = dict(intent=intent, topics=topics, timing=timing)
    if intent=="new":
        review["title"] = _title(masked)
        parts = re.split(r"[。.!！;；\n]", text, maxsplit=1)
        if len(parts)>1 and parts[1].strip():
            review["evidence"] = parts[1].strip()[:2000]
    elif intent=="update":
        review["evidence"] = text[:2000]
    if stage and intent in ("new","update"):
        review["stage"] = stage
    if current and current["stage"] in ("won","lost") and intent=="draft":
        review["intent"]="open"
    if chosen:
        review.update(dealId=chosen["id"], lastEventId=chosen["events"][-1]["id"])
    mode = "rules" if req.mode=="live" else req.mode
    focus = review.get("stage") or (current or {}).get("stage")
    if focus and intent in ("advice","new","update") and (chosen or create or not scoped):
        options = (current["gaps"] if current and current["stage"]==focus
                   else configured_stage_gaps(resolved, focus))
        if options and focus not in ("won","lost"):
            review["priority"] = options[0]
            if req.mode=="live" and backend is not None:
                try:
                    # The model sees only controlled categories, never notes, names, drafts or amounts.
                    context = dict(stage=focus, options=options, topics=topics or (current or {}).get("topics",[]))
                    answer = backend.complete(purpose="planner",thread_id=req.threadId,turn_id=req.clientMessageId,
                                              context=context,response_model=Strategy)
                    priority = Strategy.model_validate(answer).priority
                    if priority not in options:
                        raise ValueError("unsupported priority")
                    review["priority"] = priority
                    mode = "live"
                except (ValueError, RuntimeError, TimeoutError):
                    mode = "fallback"
    step = dict(id="opportunity", action="report", skill="sales-report", status="choice", requires=[])
    state = dict(mode=mode, view="report", opportunity=review, order=[buyer_id] if buyer_id else [],
                 steps=[step], groups=[["report"]], emailState="none", questions=[], emails=[],
                 meetingLanguage=req.lang, gentle=False, rememberShort=False, batch=False, resume=False,
                 citations=[], versions={})
    if buyer_id:
        state.update(buyerId=buyer_id, versions={buyer_id:buyer["version"]})
    if req.source and project.get("source"):
        state["sourceVersion"]=project["source"].get("version",1)
    return Plan.model_validate(dict(id=req.clientMessageId, brief=req.brief, steps=[step], decision="report",
                                    buyerId=buyer_id, assistant=state)).model_dump(exclude_none=True)
