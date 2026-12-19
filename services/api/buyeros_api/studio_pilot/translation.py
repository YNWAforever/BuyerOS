"""Local meaning checks for edited English and Hong Kong Cantonese sourcing copy."""
from __future__ import annotations

import re
from typing import NamedTuple


class Term(NamedTuple):
    zh: str
    en: str
    hint: str


# Only static hints go into the instructions. Keep the seller's text in the data field.
_TERMS = (
    Term(r"樣辦(?!理|事|法|公|得到|到|妥)|樣本|樣品", r"\bsamples?\b",
         "樣辦, 樣本 and 樣品 mean product samples. 同 before this noun means 'and'."),
    Term(r"試食|試味|試(?=泰國米)", r"\b(?:taste|tastes|tasting|tastings)\b",
         "試食 means tasting. 試食安排 means tasting arrangements."),
    Term(r"泰國米", r"\bthai(?:\s+(?:jasmine|glutinous|white|brown|fragrant))?\s+rice\b",
         "泰國米 means Thai rice."),
    Term(r"包裝|細包|大包", r"\b(?:packaging|packs?|packets?|packages?)\b",
         "包裝 refers to packaging or packs."),
    Term(r"(?:重複|重新|再|重|反覆)封(?:好|口)?|密實袋|夾鏈袋", r"\bre-?sealable\b",
         "Resealable packaging means 可重封嘅包裝."),
    Term(r"經銷商|分銷商", r"\bdistributors?\b", "經銷商 and 分銷商 mean distributors."),
    Term(r"香味|香氣", r"\b(?:aroma|fragrance|scent|smell)\b", "香味 means aroma."),
    Term(r"口感", r"\b(?:texture|mouthfeel|mouth feel)\b", "口感 means texture or mouthfeel."),
)
_CONDITION = Term(r"如果|假如|若果|如有|有需要嘅話", r"\b(?:if|should you|provided that)\b", "")
_CONFIRMATION = Term(r"確認|確定|落實|承諾", r"\b(?:confirmed|guaranteed|promised|committed)\b", "")
_PICKUP = Term(
    r"(?:提取|領取|自取|攞|拎|取回)(?:埋|返|啲|個|貨品|產品|泰國米|包裝){0,3}樣辦|樣辦(?:嘅)?(?:提取|領取|自取)",
    r"\b(?:sample (?:collection|pick[ -]?up)|(?:collect|pick up) (?:the |your |our |some )?"
    r"(?:product |packaging |rice )?samples?|pick (?:the |your )?samples? up)\b",
    "For sample collection use 提取樣辦 in a subject and 攞樣辦 for pickup in a question.",
)
_NON_PICKUP = re.compile(r"\b(?:lab|laboratory|research|clinical|survey|specimens?|for analysis|for testing)\b", re.I)
_SEPARATE = Term(
    r"(?:分開|獨立|另行|單獨|另外|另作)(?:作出|進行|做|去|再|嚟|作)?(?:評估|審視|審核|檢視|睇)",
    r"\b(?:separate (?:review|assessment|evaluation)|(?:review(?:ed)?|assess(?:ed)?|evaluated?)"
    r"(?: it| them)? separately)\b",
    "Use 分開評估 for a separate review. Keep it distinct from a repeated review.",
)
_REPEAT = Term(r"再睇|再評估|再審|重新(?:評估|審視|睇)|多一次|再.{0,3}一次|第二次",
               r"\b(?:again|repeat|second|another look|once more)\b", "")


def _has(term: Term, text: str, lang: str) -> bool:
    if term is _PICKUP and lang == "en" and _NON_PICKUP.search(text):
        return False
    return bool(re.search(getattr(term, lang), text, re.I))


def glossary(lines: list[str], target: str) -> str:
    source = "zh" if target == "en" else "en"
    hints = [term.hint for term in (*_TERMS, _PICKUP, _SEPARATE) if any(_has(term, text, source) for text in lines)]
    if target == "zh" and any(re.search(r"\bsamples?\b", line, re.I) and not _NON_PICKUP.search(line)
                              for line in lines):
        hints.append("Use 樣辦 for trade samples and 你哋 for the buyer team throughout.")
    if not hints:
        return ""
    return " Hong Kong buyer terminology: " + " ".join(hints)


def preserves_meaning(source: str, translated: str, target: str) -> bool:
    """Reject specific meaning changes, without treating a round trip as proof."""
    lang = "zh" if target == "en" else "en"
    for term in (*_TERMS, _CONDITION, _PICKUP, _SEPARATE):
        if _has(term, source, lang) and not _has(term, translated, target):
            return False
    if (_has(_SEPARATE, source, lang) and not _has(_REPEAT, source, lang)
            and _has(_REPEAT, translated, target)):
        return False
    if _has(_CONFIRMATION, translated, target) and not _has(_CONFIRMATION, source, lang):
        return False
    if len(re.findall(r"[?？]", source)) != len(re.findall(r"[?？]", translated)):
        return False
    if target == "en":
        if re.search(r"試食安排|試味安排", source) and not re.search(
                r"\b(?:arrangements?|plans?|schedule|logistics)\b", translated, re.I):
            return False
        if re.search(r"同樣辦(?!理|事|法|公|得到|到|妥)", source) and re.search(
                r"\b(?:same way|same manner|likewise|similarly)\b", translated, re.I):
            return False
    return True
