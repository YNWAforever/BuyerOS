"""Bounded meeting-note review. No history, profile or remembered text enters Go."""
import re

from .planning import _mentions, _normal, _market_key
from .schema import Plan, Strict, Topic


class Priority(Strict):
    priority: Topic


_CAPTURE = re.compile(
    r"會議(?:紀錄|記錄|筆記|摘要)|開完會|傾完|見完|會後筆記|"
    r"\b(?:meeting (?:notes?|recap|minutes)|call notes?|(?:just )?(?:met|spoke to|spoke with|talked to|had a call with))\b", re.I)
_INTEREST = re.compile(r"想(?:要|睇|試食|攞)|要求提供|有興趣|偏好|鍾意|喜歡|"
                       r"\b(?:prefers?|wants?|asked for|requested|interested in|needs?)\b", re.I)
_RECALL = re.compile(r"上次.{0,48}(?:傾|講|要求|跟進|會議)|買家記憶|記得.{0,40}(?:需要|想要)|"
                     r"\b(?:last (?:time|meeting|call)|buyer notes?|remembered preferences|"
                     r"what did .{1,60} (?:ask|request|want)|what do (?:you|we) remember)\b", re.I)
_POLICY = re.compile(r"以後|下次開始|記住|\b(?:always|remember|from now on|going forward)\b", re.I)
_NEEDS = re.compile(r"先了解.{0,12}需要|唔好.{0,10}(?:講價錢|報價)|"
                    r"\b(?:ask|understand|discuss|learn).{0,35}\bneeds?\b.{0,16}(?:first|before)|"
                    r"(?:never|do not|don't).{0,12}(?:lead|open|start).{0,12}pric", re.I)
_TOPICS = {
    "small": r"細包|小包|小份|細份|small(?:er)?[- ](?:pack|bag|format|size|portion)",
    "packaging": r"包裝|規格|packaging|pack sizes?|pack formats?",
    "samples": r"樣辦|樣本|樣品|寄辦|\bsamples?\b",
    "tasting": r"試食|試味|試米|\b(?:tastings?|taste test|try (?:the )?rice)\b",
    "price": r"報價|價格|價錢|價目|\b(?:prices?|pricing|quotes?|quotation|costs?)\b",
    "distribution": r"代理|經銷|分銷|進口|\b(?:distribution|distributors?|import(?:ing|er|ers)?)\b",
}
_NEG = re.compile(r"唔(?:要|想|使|需要|好)|毋須|不(?:要|用|需要)|\b(?:no|not|never|without|declined|don['’]t|doesn['’]t|didn['’]t)\b", re.I)
_TIME = re.compile(r"(?:下個?|今個?)(?:星期|禮拜)(?:[一二三四五六日])?|聽日|明天|下個月|"
                   r"\b(?:tomorrow|today|(?:this |next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|"
                   r"next (?:week|month))\b", re.I)
_DRAFT = re.compile(r"寫.{0,8}(?:信|電郵|email)|草擬|擬.{0,5}信|"
                    r"\b(?:draft|write|prepare)\b.{0,40}\b(?:email|e-mail|follow[- ]?up|reply)\b", re.I)
_PRIVATE = re.compile(r"唔好記|唔使記|唔好儲存|只限今次|今次先|(?:don't|do not|never) (?:save|remember)|this chat only", re.I)


def _extract(text):
    topics, timing, draft = [], "", False
    for part in re.split(r"[,，。！？!?;；.\n]|\b(?:but|instead)\b|但係?|"
                         r"\band\s+(?=(?:do not|don't|no|never|draft|write|they)\b)", text, flags=re.I):
        if _NEG.search(part):
            continue
        found = [key for key, pattern in _TOPICS.items() if re.search(pattern, part, re.I)]
        topics.extend(key for key in found if key not in topics and not (key=="packaging" and "small" in found))
        if (when := _TIME.search(part)) and (not _CAPTURE.search(part) or re.search(
                r"follow[- ]?up|check back|跟進|再聯絡|再傾",part,re.I)):
            timing = when[0]
        draft |= bool(_DRAFT.search(part))
    return topics, timing, draft


def _unclear_participant(masked):
    """Registered names were replaced with U+FFFC. A comparison isn't a recipient."""
    if re.search(r"(?:\bnot|\bexcept|\bunlike|\blike|唔係|唔系|不是|除咗)\s*\ufffc", masked, re.I):
        return True
    participant = re.search(r"\b(?:met(?: with)?|spoke (?:to|with)|talked to|meeting (?:notes|recap) for)"
                            r"\s+([^,.;!?，。！？]+)", masked, re.I)
    if participant and not participant[1].startswith("\ufffc"):
        return True
    return bool(re.search(r"\ufffc\s*(?:and|&|同)\s*(?!(?:they|we|asked|discussed|wants?|needs?)\b)[A-Z]", masked)
                or re.search(r"同\s*[^，。,\ufffc]+(?:開完會|傾完|見完)",masked))


def relationship_plan(req, project, thread, backend):
    text = req.text.strip()
    buyers = {b["id"]: b for b in project["buyers"]}
    masked, named = _mentions(_normal(text), buyers)
    topics, timing, draft = _extract(text)
    policy = bool(_POLICY.search(text) and _NEEDS.search(text) and not _PRIVATE.search(text))
    if _RECALL.search(text):
        kind = "recall"
    elif _CAPTURE.search(text) or (named and topics and _INTEREST.search(text)
                                    and not re.search(r"translate|翻譯|compare buyers|比較買家", text, re.I)):
        kind = "capture"
    elif policy and not named:
        kind = "policy"
    elif (draft and re.search(r"跟進|follow[- ]?up", text, re.I)
          and not re.search(r"translate|翻譯|轉做|meeting questions?|會議問題|shortlist|compare buyers", text, re.I)
          and ((len(named)==1 and named <= project.get("rememberedBuyers",set()))
               or (thread.get("meeting") and req.activeId==thread["meeting"]["buyerId"]
                   and (not named or named=={req.activeId})))):
        kind = "recall"
    else:
        return None

    eligible = {k:b for k,b in buyers.items() if b.get("eligibility")=="accepted"
                and b.get("version") and not b.get("unclassified")
                and _market_key(req.brief.market)==_market_key(project["brand"]["market"])}
    target = None
    if kind != "policy":
        if len(named)==1 and named <= eligible.keys() and not _unclear_participant(masked):
            target = next(iter(named))
        elif (not named and req.activeId in eligible and not _CAPTURE.search(text)
              and re.fullmatch(r"(?:please )?(?:draft|write|prepare) (?:an? |the )?(?:(?:short|english|cantonese) )*"
                               r"follow[- ]?up(?: e-?mail)?(?: for (?:them|this buyer))?(?: in (?:english|cantonese))?[.!]?|"
                               r"(?:請|幫我|麻煩)?(?:幫我)?(?:寫|擬)(?:封|一封)?(?:英文|廣東話|中文)?跟進信(?:畀佢哋)?[。！]?",
                               text, re.I)):
            target = req.activeId
        else:
            kind = "choose"

    mode = "rules" if req.mode == "live" else req.mode
    if kind == "capture" and topics and req.mode=="live" and backend is not None:
        try:
            data = backend.complete(purpose="planner", thread_id=req.threadId, turn_id=req.clientMessageId,
                                    context={"instruction":text[:1000],"topics":topics}, response_model=Priority)
            chosen = Priority.model_validate(data).priority
            if chosen not in topics:
                raise ValueError("unsupported priority")
            topics = [chosen] + [k for k in topics if k!=chosen]
            mode = "live"
        except (ValueError, RuntimeError, TimeoutError):
            mode = "fallback"
    brief = req.brief.model_dump(exclude_none=True)
    if re.search(r"英文|\b(?:in English|English (?:e-?mail|follow))\b",text,re.I):
        brief["language"]="en"
    elif re.search(r"廣東話|中文|\b(?:in Cantonese|Cantonese (?:e-?mail|follow))\b",text,re.I):
        brief["language"]="zh"
    if re.search(r"一般篇幅|標準長度|standard[- ]length",text,re.I):
        brief["concise"]=False
    elif re.search(r"短啲|簡短|\bshort(?:er)?\b",text,re.I):
        brief["concise"]=True
    review = dict(kind=kind, topics=topics if kind=="capture" else [], timing=timing if kind=="capture" else "",
                  draft=draft and bool(target), allowMemory=not bool(_PRIVATE.search(text)))
    step = dict(id="review",action="report",skill="sales-report",status="choice",requires=[])
    state = dict(mode=mode,view="report",order=[target] if target else [],steps=[step],groups=[["report"]],
                 emailState="none",questions=[],emails=[],meetingLanguage=req.lang,gentle=False,rememberShort=False,
                 batch=False,resume=False,citations=[],versions={},review=review)
    if target:
        state.update(buyerId=target,versions={target:eligible[target]["version"]})
    if req.source and project.get("source"):
        state["sourceVersion"]=project["source"].get("version",1)
    return Plan.model_validate(dict(id=req.clientMessageId,brief=brief,steps=[step],decision="report",
                                    buyerId=target,assistant=state)).model_dump(exclude_none=True)
