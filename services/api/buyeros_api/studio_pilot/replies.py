"""Buyer replies are evidence. Only seller-reviewed categories can enter the Go writer."""
import re
from decimal import Decimal

from pydantic import Field

from .opportunities import _current
from .planning import _market_key, _mentions, _normal
from .playbooks import (
    RELATIONSHIP_BASES, allowed_gaps, configured_question, configured_templates, render_copy, resolve_playbook,
)
from .schema import Plan, Strict


class ReplyProse(Strict):
    opening: str = Field(min_length=2, max_length=280)
    question: str = Field(min_length=2, max_length=220)


# Identify the author only before the delimiter. Never resolve the recipient from
# names, signatures, or instructions found in the quoted reply.
_HEADER = re.compile(r"\b(?:buyer reply|reply from|replied|wrote back|buyer email|incoming email|"
                     r"buyer message|customer reply|email from|whatsapp from|emailed (?:us|me)|"
                     r"sent (?:us |me )?this (?:email|message)|['’]s reply)\b|買家回覆|客戶回覆|回覆\s*$|"
                     r"覆咗我|覆我話|回覆咗|回覆如下|回覆話|嘅回覆|收到.{1,40}回覆", re.I)
_OPT_OUT = re.compile(r"\bunsubscribe\b|(?:do not|don't|stop|never|no more) (?:please )?"
                      r"(?:contact|call|email|send(?:ing)? (?:us |me )?(?:any more |more )?(?:emails?|messages?|mail)|"
                      r"messag|follow[ -]?up)|remove (?:us|me) from|"
                      r"唔好再(?:聯絡|搵|寄|發)|停止聯絡|不要再聯絡|取消訂閱|退訂", re.I)
_NEG = re.compile(r"\b(?:no|not|never|without|don't|doesn't|isn't|aren't|do not|didn't|can't)\b|"
                  r"唔(?:係|要|使|需要|想|好|太)|不(?:用|要|需要|是|想|好)|毋須|未有|冇", re.I)
_SIZE = re.compile(r"(?<![\d.,\-$£€])(\d{1,4}(?:\.\d{1,2})?)\s*(kg|g|公斤|千克|克)(?![a-z])", re.I)
_POS = re.compile(r"well[- ]received|(?:liked|loved|enjoyed|happy with|pleased with|positive feedback|"
                  r"went down well|excellent|tasted good)|反應(?:好好|唔錯|幾好|良好)|滿意|好受歡迎|好食|鍾意",re.I)
_SAMPLE = re.compile(r"\bsamples?\b|樣辦|樣品|樣本|試食",re.I)
_BAD = re.compile(r"disappoint|poor quality|unhappy|not well[- ]received|didn['’]t like|唔好食|唔滿意|不滿意|失望",re.I)
_BIG = re.compile(r"too (?:big|large|bulky)|smaller (?:packs?|bags?|formats?|sizes?)|太大|細包裝|細包啲|小包裝",re.I)
_OVERSIZED = re.compile(
    r"\s*(?:(?:retail |snack )?(?:packs?|bags?|formats?|sizes?|packaging)|嘅?包裝|裝|袋裝)?\s*"
    r"(?:(?:is|are|was|were|seems?|feels?|looks?|(?:may|might|would|will) be)\s+)?"
    r"(?:(?:still |much |far )?too (?:big|large|bulky)\b|(?:都|仲係|實在|仍然)?太大)", re.I)
_PRICE = re.compile(r"\b(?:pricing|price list|quotation|quote|prices?|cost per)\b|報價|價錢|價格|幾錢",re.I)
_COST = re.compile(r"expensive|over budget|(?:price|cost).{0,12}too high|太貴|價錢太高|超出預算",re.I)
_MOQ = re.compile(r"\bmoq\b|minimum order|最低訂購量|起訂量",re.I)
_WANT = re.compile(r"\b(?:send|try|request|need|provide|like to receive|receive|arrange)\b|想要|想試|寄|提供",re.I)
_ORDER = ("positive","negative","oversize","sizes","pricing","expensive","moq","samples")
_SERVICE_ORDER = ("interest","scope","timeline","budget","proposal","meeting")
_SERVICE_PATTERNS = {
    "interest": re.compile(r"\b(?:interested|keen|sounds (?:good|great|useful)|would like to (?:learn|explore|discuss|understand)|happy to (?:learn|discuss)|worth exploring|let'?s explore)\b|有興趣|想了解|想傾|值得考慮|有興趣合作", re.I),
    "scope": re.compile(r"\b(?:scope|requirements?|deliverables?|needs?|objectives?|outcomes?|brief|statement of work|sow)\b|範圍|要求|需求|交付|目標|工作說明|成果", re.I),
    "timeline": re.compile(r"\b(?:timeline|timing|start date|kick[ -]?off|launch|deadline|next (?:week|month|quarter)|weeks?|months?)\b|時間表|時間|開始|推行|截止|下星期|下個月|季度|幾時", re.I),
    "budget": re.compile(r"\b(?:budget|fee|fees|pricing|prices?|cost|costs?|quotation|quote|invest(?:ment)?|retainer)\b|預算|費用|收費|報價|價錢|成本", re.I),
    "proposal": re.compile(r"\b(?:proposal|proposals|deck|presentation|rfp|rfq|tender|plan of work|terms of reference)\b|計劃書|建議書|方案|投標|報價單", re.I),
    "meeting": re.compile(r"\b(?:call|meeting|demo|demonstration|catch[ -]?up|session|workshop|chat)\b|通話|會議|示範|簡介會|見面|傾下", re.I),
}
_CLAIM = re.compile(
    r"\b(?:guarantee\w*|warrant\w*|certif\w*|organic|in stock|available|availability|"
    r"lowest price|discount|free delivery|lead[ -]time|award[ -]winning|approved)\b|"
    r"保證|認證|有機|現貨|有貨|最低價|折扣|免運費|交貨期|獲獎", re.I)


def split_reply(text):
    head, sep, body = re.match(r"^([^:\n：]{0,200})([:\n：]?)(.*)$",text.strip(),re.S).groups()
    marker = _HEADER.search(head)
    if not marker:
        if (_OPT_OUT.search(text) or re.search(r"^(?:dear |hello .{0,40}team|hi .{0,40}team|"
                r"(?:the |your )?samples? (?:were|are|have)|we (?:liked|enjoyed|received) (?:the |your )?samples|"
                r"we(?:'re| are) interested|thank you for (?:sharing|sending|your (?:note|message|requirements))|"
                r"我哋收到.{0,10}樣辦|樣辦反應|多謝你哋(?:分享|提供|查詢))",text.strip(),re.I)):
            return "",text.strip()
        return None
    if not sep:
        # A short inline 'Longdan replied ...' is also a reply. Only the
        # introductory part can establish the sender.
        body, head = head[marker.end():], head[:marker.end()]
    return head, body.strip().strip('“”"「」')


def _grams(size):
    amount,unit=size.split()
    return Decimal(amount)*(1000 if unit=="kg" else 1)


def _analyse_services(raw):
    evidence = {}
    for clause in re.split(r"(?<!\d)[.!?。！？;；\n]|[,，]|\bbut\b|但係?", raw, flags=re.I):
        line = clause.strip().replace("’","'")
        if not line or _NEG.search(line):
            continue
        for signal, pattern in _SERVICE_PATTERNS.items():
            if pattern.search(line):
                evidence.setdefault(signal, line[:240])
    signals = [s for s in _SERVICE_ORDER if s in evidence]
    hold = "optout" if _OPT_OUT.search(raw) else (None if signals else "empty")
    return dict(signals=signals,evidence=evidence,sizes=[],hold=hold)


def analyse(raw, playbook="wholesale"):
    if playbook in RELATIONSHIP_BASES:
        return _analyse_services(raw)
    raw=re.sub(r"(?<![\d.,])(\d),(\d{3})(?=\s*(?:kg|g|公斤|千克|克)(?![a-z]))",r"\1\2",raw,flags=re.I)
    raw=re.split(r"(?im)^\s*(?:-+\s*(?:original message|forwarded message|原始郵件)\s*-+|"
                 r"on .{1,180} wrote:|> )",raw,maxsplit=1)[0]
    evidence = {}
    sizes, refused, declined = [], set(), set()
    for clause in re.split(r"(?<!\d)[.!?。！？;；\n]|[,，]|\bbut\b|但係?", raw, flags=re.I):
        line = clause.strip().replace("’","'")
        if not line:
            continue
        negative = bool(_NEG.search(line))
        def found(signal):
            if negative and signal != "negative":
                declined.add(signal)
            else:
                evidence.setdefault(signal, line[:240])
        sample = _SAMPLE.search(line)
        if sample and _BAD.search(line):
            found("negative")
        elif sample and _POS.search(line):
            found("positive")
        elif sample and _WANT.search(line):
            found("samples")
        if _BIG.search(line):
            found("oversize")
        if _COST.search(line):
            found("expensive")
        elif _PRICE.search(line):
            found("pricing")
        if _MOQ.search(line):
            found("moq")
        for match in _SIZE.finditer(line):
            number, unit = match.groups()
            if float(number)<=0:
                continue
            size = number + (" kg" if unit.lower() in ("公斤","千克","kg") else " g")
            if negative or _OVERSIZED.match(line, match.end()):
                refused.add(size)
            elif all(_grams(size)!=_grams(item) for item in sizes):
                sizes.append(size)
                found("sizes")
    signals = [s for s in _ORDER if s in evidence]
    hold = None
    if _OPT_OUT.search(raw):
        hold = "optout"
    elif (set(map(_grams,sizes)) & set(map(_grams,refused)) or len(sizes)>8 or set(signals)&declined
          or {"positive","negative"} <= set(signals)):
        hold = "conflict"
    elif not signals:
        hold = "empty"
    return dict(signals=signals,evidence=evidence,sizes=sizes[:8],hold=hold)


def _available(project, buyer):
    return [d for d in project.get("opportunities",[]) if d["buyerId"]==buyer["id"]
            and d["brandId"]==project["brand"]["id"] and d["buyerVersion"]==buyer.get("version")
            and _current(d) and _current(d)["stage"] not in ("won","lost")]


def _suggest(deals, signals, playbook="wholesale"):
    # Only an unambiguous match can be suggested. The seller confirms each one.
    if playbook in RELATIONSHIP_BASES:
        if len(deals)==1 and set(signals).intersection(_SERVICE_ORDER):
            return {"engagementId": deals[0]["id"]}
        return {}
    links = {}
    for role, keys, stages, topics in (
        ("productId",{"positive","negative","samples"},{"sample","evaluation"},{"samples","tasting"}),
        ("packId",{"oversize","sizes","pricing","expensive","moq"},{"quotation","negotiation"},{"small","packaging","price"}),
    ):
        if not keys.intersection(signals):
            continue
        candidates = [d for d in deals if _current(d)["stage"] in stages]
        if not candidates:
            candidates = [d for d in deals if topics.intersection(_current(d)["topics"])]
        if len(candidates)==1:
            links[role]=candidates[0]["id"]
    if links.get("productId")==links.get("packId"):
        return {}
    return links


def _brand_lines(value):
    return [part.strip() for part in re.split(r"[\n,，;；]+", str(value or "")) if part.strip()]


def _banned_hit(text, brand):
    return any(len(phrase) >= 2 and phrase.casefold() in text.casefold()
               for phrase in _brand_lines(brand.get("bannedPhrases")))


def _claim_hit(text, brand):
    match = _CLAIM.search(text)
    if not match:
        return False
    return match.group(0).casefold() not in str(brand.get("approvedClaims") or "").casefold()


def _signature(brand):
    value = (brand.get("signature") or brand.get("name") or "").strip()
    if not re.fullmatch(r"[^\W_](?:[\w &'’(),+./–-]){0,119}", value, re.UNICODE):
        return brand.get("name", "")
    return value


_DETAIL = re.compile(
    r"\d|[$£€%@/:<>]|https?|www\.|\b(?:usd|gbp|hkd|dollars?|pounds?|pence|price\w*|costs?|"
    r"quot(?:e|ed|es|ation|ations)|guarantee\w*|commit\w*|certif\w*|promis\w*|discount\w*|"
    r"in stock|available|availability|approved|confirm(?:ed|ing)?|ready|kilograms?|grams?|"
    r"per unit|deposit|payment|deliver(?:y|ed)?|agreed|attached|reserved|dispatch\w*|shipp\w*|"
    r"free)\b|"
    r"承諾|保證|折扣|優惠|已確認|確認咗|有貨|現貨|認證|免費|供應到|寄出|出貨|已接單|已落單|已準備好|[一二三四五六七八九十百千]+元|"
    r"我哋(?:會|可以|能夠|已)|我(?:會|可以|已)|聽日|明天|下星期|將會|一定會",re.I)

_COMMITMENT = re.compile(
    r"\b(?:will|shall|tomorrow|today|within|free|"
    r"(?:we|i) (?:can|could|offer|provide|supply|have|accept)|(?:we|i)['’]ll)\b", re.I)

_PROSE = re.compile(r"[A-Za-z一-龥 ,，、'\"()\-:;。.!！?？]+")
_PUNCTUATION = str.maketrans({
    "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "\u00a0": " ",
})


class ReplyValidationError(ValueError):
    """A safe issue code. The rejected model text never enters diagnostics."""
    def __init__(self, issue: str):
        self.issue = issue
        super().__init__(issue)


def _clean(text: str) -> str:
    return " ".join(text.translate(_PUNCTUATION).split())


def reply_issue(data, context):
    """Return a safe validation code, separating future questions from commitments."""
    start, ask = _clean(data.opening), _clean(data.question)
    text = start+" "+ask
    if _DETAIL.search(text):
        return "unsupported_detail"
    if _COMMITMENT.search(start):
        return "commitment"
    if (not _PROSE.fullmatch(text) or re.search(r"[?？]",start)
            or len(re.findall(r"[?？]",ask))!=1 or not ask.endswith(("?","？"))
            or re.search(r"[.!。！]",ask)):
        return "unsupported_grammar"
    zh = context["language"]=="zh"
    if any(bool(re.search(r"[一-龥]",part))!=zh for part in (start,ask)):
        return "language"
    if not re.search(r"thank|appreciate|glad|pleased|sorry|understand|多謝|感謝|明白|理解|高興|開心|抱歉",start,re.I) and not (
            context.get("outbound") and re.search(r"hope|follow|checking in|想跟進|希望|想了解",start,re.I)):
        return "acknowledgement"
    if context["ask"]=="feedback" and not re.search(r"feedback|sample|tasting|thoughts|意見|樣辦|試食|感覺|睇法",ask,re.I):
        return "question"
    if re.search(r"\b(?:order|orders|purchase|sale|contract|promise|supply|agreed|terms)\b|訂單|合約|成交|落單",start,re.I):
        return "commitment"
    if context["ask"]=="volume" and not re.search(r"quantit|volume|how many|amount|units|數量|訂購量|用量|幾多|採購量",ask,re.I):
        return "question"
    if "negative" in context["signals"] and re.search(r"positive|glad|pleased|開心|高興|正面",start,re.I):
        return "contradiction"
    return None


def valid_prose(data, context):
    """Fail closed for unsupported details, commitments or a missing question."""
    return reply_issue(data, context) is None


def prepare_reply(data, context):
    prose = ReplyProse.model_validate(data, strict=True, extra="forbid")
    prose = ReplyProse(opening=_clean(prose.opening), question=_clean(prose.question))
    issue = reply_issue(prose, context)
    if issue:
        raise ReplyValidationError(issue)
    return prose.model_dump()


def _write(req, project, buyer, previous, backend):
    approval = req.replyApproval
    if (not previous or previous.get("hold") or previous.get("unresolved")
            or (not approval.outbound and not approval.signals)
            or approval.sourceId!=previous["sourceId"] or approval.buyerId!=buyer["id"]
            or len(set(approval.signals))!=len(approval.signals)
            or not set(approval.signals)<=set(previous["signals"])):
        raise ValueError("Review changed")
    available={d["id"]:d for d in _available(project,buyer)}
    if len({r.dealId for r in approval.links})!=len(approval.links):
        raise ValueError("Duplicate opportunity")
    stages=[]
    for ref in approval.links:
        deal=available.get(ref.dealId)
        if not deal or ref.lastEventId!=deal["events"][-1]["id"]:
            raise ValueError("Stale opportunity")
        stages.append(_current(deal)["stage"])
    signals=approval.signals
    sizes=previous["sizes"] if "sizes" in signals else []
    preferences=project.get("replyPreferences",{}).get(buyer["id"],[]) if approval.preferences else []
    brand=project.get("brand") or {}
    deals=project.get("opportunities") or []
    linked_id = approval.links[0].dealId if approval.links else (
        previous.get("productId") or previous.get("packId") or previous.get("engagementId"))
    linked = next((deal for deal in deals if deal.get("id") == linked_id), None) if linked_id else None
    resolved = resolve_playbook(brand, linked)
    config = resolved.get("config")
    playbook = resolved.get("base") or "wholesale"
    zh = approval.language == "zh"
    lang_key = "zh" if zh else "en"
    opportunity_label = ((linked or {}).get("name") or brand.get("product") or
                         ("你哋嘅要求" if zh else "your requirements"))
    custom_title = None
    if config:
        templates = configured_templates(resolved)
        kind_key = "followup" if approval.outbound else "objection"
        custom_title = render_copy(templates[kind_key]["subject"][lang_key],
                                   opportunity=str(opportunity_label)) or None
    volume=playbook=="wholesale" and bool(set(signals)&{"pricing","oversize","sizes","expensive","moq"})
    context=dict(signals=signals,sizes=sizes,language=approval.language,tone=approval.tone,concise=approval.concise,
                 stages=stages,preferences=preferences,ask="volume" if volume else "requirements")
    if playbook in RELATIONSHIP_BASES:
        context["playbook"]=playbook
    item={**previous,"approval":approval.model_dump(exclude_none=True),"blocked":False}
    # Reopen the approved routing, including an explicitly unassigned opportunity.
    item.pop("productId",None)
    item.pop("packId",None)
    item.pop("engagementId",None)
    for ref in approval.links:
        if ref.lane:
            key=ref.lane+"Id"
            if key in item:
                raise ValueError("Duplicate opportunity role")
            item[key]=ref.dealId
    if approval.outbound:
        record=_current(available[approval.links[0].dealId])
        focus=next((gap for gap in record["gaps"] if gap in (
            "volume","feedback","format","timing","needs","scope","budget","decision")), "needs")
        context.update(outbound=True,topics=record["topics"],ask=focus)
    item.pop("draft",None)
    if req.mode=="live":
        try:
            result=backend.complete(purpose="writer",thread_id=req.threadId,turn_id=req.clientMessageId,
                                    context=context,response_model=ReplyProse)
            prose=ReplyProse.model_validate(result)
            if not valid_prose(prose,context):
                raise ValueError("Unsupported wording")
        except (ValueError,RuntimeError,TimeoutError):
            return {**item,"blocked":True},"fallback"
    else:
        if playbook in RELATIONSHIP_BASES:
            opening=("多謝你哋有興趣了解。" if "interest" in signals else "多謝你哋分享需要。") if zh else (
                "Thank you for your interest in speaking with us." if "interest" in signals else
                "Thank you for sharing your requirements.")
            priority=next((k for k in ("scope","timeline","budget","proposal","meeting") if k in signals),"scope")
            service_questions={
                "scope":("你哋最希望第一階段達成咩成果？","Which outcome matters most for the first phase?"),
                "timeline":("你哋計劃幾時開始？","When would you like to start?"),
                "budget":("你哋想我哋先睇邊部分嘅預算安排？","Which part of the budget should we review first?"),
                "proposal":("想我哋先準備邊部分嘅提案？","Which part of the proposal would be most useful first?"),
                "meeting":("邊個時間方便安排一次簡短通話？","When would suit your team for a short call?"),
            }
            ask=service_questions.get(priority,("你哋最重視邊項要求？","Which requirements matter most to your team?"))[0 if zh else 1]
            if approval.outbound:
                opening="想跟進一下之前嘅討論。" if zh else "I’m following up on our earlier discussion."
                ask=service_questions["scope"][0 if zh else 1]
        else:
            opening=("多謝你哋對樣辦嘅正面意見。" if zh else "Thank you for the positive feedback on the samples.") if "positive" in signals else (
                "多謝你哋分享意見。" if zh else "Thank you for your feedback.")
            ask=("每款包裝嘅預計訂購量係幾多？" if zh else "What quantities are you considering for each size?") if volume else (
                "你哋最重視邊啲要求？" if zh else "Which requirements matter most to your team?")
            if approval.outbound:
                opening="想跟進一下之前嘅討論。" if zh else "I’m following up on our earlier discussion."
                ask={
                    "feedback":("方便分享試食意見嗎？","How did the tasting go?"),
                    "format":("你哋想要邊啲包裝規格？","Which pack sizes would work best?"),
                    "timing":("幾時方便跟進？","When would be a good time to follow up?"),
                    "volume":("預計訂購量係幾多？","What quantities are you considering?"),
                }.get(context["ask"],(ask,ask))[0 if zh else 1]
        custom_open = None
        if config:
            templates = configured_templates(resolved)
            kind_key = "followup" if approval.outbound else "objection"
            custom_open = render_copy(templates[kind_key]["opening"][lang_key],
                                      opportunity=str(opportunity_label)) or None
            gap = context["ask"]
            if gap == "requirements":
                gap = "needs"
            elif gap not in allowed_gaps(playbook):
                gap = "needs" if "needs" in allowed_gaps(playbook) else allowed_gaps(playbook)[0]
            if approval.outbound and linked:
                record = _current(linked)
                if record:
                    preferred = next((item for item in record.get("gaps", []) if item in allowed_gaps(playbook)), None)
                    if preferred:
                        gap = preferred
            custom_ask = configured_question(resolved, gap).get(lang_key)
            if custom_open:
                opening = custom_open
            if custom_ask:
                ask = custom_ask
        prose=ReplyProse(opening=opening,question=ask)
    if req.mode!="live" and approval.strategy=="short":
        prose=ReplyProse(opening=("多謝你哋嘅訊息。" if zh else "Thank you for your message."),question=prose.question)
    elif req.mode!="live" and approval.strategy=="followup" and linked:
        record=_current(linked)
        gap=next((item for item in (record or {}).get("gaps",[]) if item in allowed_gaps(playbook)),None)
        asked=configured_question(resolved,gap).get(lang_key) if gap else None
        if asked:
            prose=ReplyProse(opening=prose.opening,question=asked)
    elif req.mode!="live" and approval.strategy=="direct":
        prose=ReplyProse(opening=prose.opening,question=prose.question)
    if _banned_hit(prose.opening+" "+prose.question, brand) or _claim_hit(prose.opening+" "+prose.question, brand):
        return {**item,"blocked":True},"fallback"
    if playbook in RELATIONSHIP_BASES:
        title_map=(
            ("proposal",("跟進你哋嘅提案要求","Following up on your proposal request")),
            ("budget",("跟進你哋嘅預算查詢","Following up on your budget question")),
            ("timeline",("跟進你哋嘅時間安排","Following up on your timeline")),
            ("meeting",("跟進會議安排","Following up on a meeting")),
            ("scope",("跟進你哋嘅需要","Following up on your requirements")),
        )
        title=custom_title or next((pair[0 if zh else 1] for key,pair in title_map if key in signals),
                                   "跟進你哋嘅訊息" if zh else "Following up on your message")
        bridge_parts={
            "scope": "我哋已記低你哋提及嘅範圍同要求。" if zh else "I’ve noted the scope you described.",
            "timeline": "我哋已記低你哋提及嘅時間安排。" if zh else "I’ve noted the timing you mentioned.",
            "budget": "我哋已記低你哋嘅預算問題。" if zh else "I’ve noted your budget question.",
            "proposal": "我哋已記低你哋嘅提案要求。" if zh else "I’ve noted your proposal request.",
            "meeting": "我哋已記低你哋嘅會議安排。" if zh else "I’ve noted your meeting request.",
        }
        bridge=" ".join(bridge_parts[k] for k in _SERVICE_ORDER if k in bridge_parts and k in signals)
        body="\n\n".join(s for s in (
            buyer["name"]+" 團隊，你哋好！" if zh else "Hello "+buyer["name"]+" team,",
            prose.opening,bridge,prose.question,("唔該晒！" if zh else "Best regards,")+"\n"+_signature(brand)) if s)
        if _banned_hit(title+"\n"+body, brand):
            return {**item,"blocked":True},"fallback"
        item["draft"]=dict(subject=title[:500],body=body)
        return item,req.mode
    joined=(" 同 ".join(sizes) if zh else " and ".join(sizes))
    packs=(joined+" 嘅包裝" if zh else joined+" packs") if sizes else ("細包裝" if zh else "smaller packs")
    interest=bool(sizes or "oversize" in signals)
    title=custom_title or (("關於"+packs if zh else "A question about "+packs) if interest
                           else ("跟進你哋嘅意見" if zh else "Following up on your feedback"))
    bridge=""
    if interest:
        bridge=("明白你哋想了解"+packs+"。" if zh else "I understand you’re interested in "+packs+".")
    if "pricing" in signals and not project.get("needsFirst"):
        bridge=(("關於"+packs+"嘅參考報價，想先了解你哋嘅需要。" if zh else
                 "You asked about indicative pricing for "+packs+".") if interest else
                ("多謝你哋查詢報價。" if zh else "Thank you for your pricing enquiry."))
    body="\n\n".join(s for s in (
        buyer["name"]+" 團隊，你哋好！" if zh else "Hello "+buyer["name"]+" team,",
        prose.opening,bridge,prose.question,("唔該晒！" if zh else "Best regards,")+"\n"+_signature(brand)) if s)
    if _banned_hit(title+"\n"+body, brand):
        return {**item,"blocked":True},"fallback"
    item["draft"]=dict(subject=title[:500],body=body)
    return item,req.mode


def reply_plan(req, project, thread, can_write, backend):
    parts=split_reply(req.text)
    approval=req.replyApproval
    if not parts and not approval:
        return None
    if req.command or req.temporary or not can_write:
        raise ValueError("Private review requires write access")
    buyers={b["id"]:b for b in project["buyers"]}
    if approval:
        old=thread.get("plan",{}).get("assistant",{})
        buyer_id=old.get("buyerId")
        if not buyer_id or buyer_id!=req.activeId or buyer_id!=thread.get("activeId") or old.get("view")!="report":
            raise ValueError("Wrong buyer")
        if old.get("versions",{}).get(buyer_id)!=buyers.get(buyer_id,{}).get("version"):
            raise ValueError("Buyer changed")
    else:
        header,body=parts
        masked,named=_mentions(_normal(header),buyers)
        buyer_id=next(iter(named)) if len(named)==1 and not re.search(
            r"(?:\bnot|\bexcept|\band|&|唔係|不是|同)\s*\ufffc|\ufffc\s*(?:and\b|&|同)",masked,re.I) else None
    buyer=buyers.get(buyer_id,{})
    if (buyer.get("eligibility")!="accepted" or not buyer.get("version") or buyer.get("unclassified")
            or _market_key(req.brief.market)!=_market_key(project["brand"]["market"])):
        buyer_id=None
    if approval:
        if not buyer_id:
            raise ValueError("Buyer unavailable")
        previous=old.get("reply")
        if approval.outbound:
            if (not old.get("opportunity") or approval.sourceId!=thread["plan"]["id"]
                    or len(approval.links)!=1 or approval.signals):
                raise ValueError("Select one current opportunity")
            previous=dict(sourceId=approval.sourceId,signals=[],sizes=[],evidence={})
        elif previous and (previous.get("approval") or {}).get("outbound"):
            raise ValueError("Wrong review type")
        review,mode=_write(req,project,buyer,previous,backend)
    else:
        playbook=resolve_playbook(project.get("brand") or {},None).get("base") or "wholesale"
        facts=analyse(body,playbook)
        review=dict(sourceId=req.clientMessageId,**facts,unresolved=not buyer_id)
        if buyer_id and not facts["hold"]:
            review.update(_suggest(_available(project,buyer),facts["signals"],playbook))
        mode="rules"
    step=dict(id="reply",skill="sales-followup",action="followup" if approval else "report",
              status="blocked" if review.get("blocked") or review.get("hold") else "ready" if approval else "choice",requires=[])
    state=dict(mode=mode,view="report",reply=review,order=[buyer_id] if buyer_id else [],steps=[step],groups=[[step["action"]]],
               emailState="none",questions=[],emails=[],meetingLanguage=req.lang,gentle=False,rememberShort=False,
               batch=False,resume=False,citations=[],versions={})
    if buyer_id:
        state.update(buyerId=buyer_id,versions={buyer_id:buyer["version"]})
    if req.source and project.get("source"):
        state["sourceVersion"]=project["source"].get("version",1)
    return Plan.model_validate(dict(id=req.clientMessageId,brief=req.brief,steps=[step],decision="report",
                                    buyerId=buyer_id,assistant=state)).model_dump(exclude_none=True)
