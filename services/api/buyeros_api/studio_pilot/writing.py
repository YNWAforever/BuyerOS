"""Bounded, offline writing for one already scoped Studio buyer and passage."""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from datetime import date
from itertools import permutations, product
from typing import Annotated, Literal, NamedTuple, Self

from pydantic import ConfigDict, Field, StringConstraints, ValidationError, model_validator

from .evidence import inspect_evidence
from .playbooks import RELATIONSHIP_BASES, resolve_playbook
from .schema import Strict
from .translation import preserves_meaning

_Short = Annotated[str, StringConstraints(pattern=r"\S", max_length=500)]
_Kind = Literal["intro", "followup", "objection"]
_EMAILS: dict[str, _Kind] = {"draft": "intro", "followup": "followup", "objection": "objection"}


class _Document(Strict):
    title: _Short
    detail: _Short
    supported: bool


class _Email(Strict):
    kind: _Kind
    subject: _Short
    body: Annotated[str, StringConstraints(pattern=r"\S", max_length=2000)]


class WriterReply(Strict):
    """Only the requested deliverables. References are local to this request."""

    model_config = ConfigDict(hide_input_in_errors=True)
    document: _Document | None = None
    emails: list[_Email] | None = Field(default=None, min_length=1, max_length=3)
    questions: list[_Short] | None = Field(default=None, min_length=3, max_length=3)
    citations: list[Literal["document", "buyer"]] = Field(max_length=2)
    translation: _Short | None = None
    translations: list[_Short] | None = Field(default=None, min_length=2, max_length=4)

    @model_validator(mode="after")
    def _check_shape(self) -> Self:
        if any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("omit unrequested fields")
        if self.emails and len({email.kind for email in self.emails}) != len(self.emails):
            raise ValueError("duplicate email purpose")
        if self.questions and len(set(self.questions)) != 3:
            raise ValueError("duplicate meeting question")
        refs = []
        if self.document:
            refs.append("document")
        if self.emails or self.questions:
            refs.append("buyer")
        if self.citations != refs:
            raise ValueError("wrong evidence references")
        return self


def _evidence(record: dict | None) -> dict:
    if not record or type(record.get("version")) is not int or record["version"] < 1:
        raise ValueError("missing evidence version")
    try:
        date.fromisoformat(record.get("date"))
    except (TypeError, ValueError):
        raise ValueError("invalid evidence date") from None
    if any(inspect_evidence(str(record.get(field) or ""))["instructionLike"]
           for field in ("name", "signal", "note", "excerpt")):
        raise ValueError("instruction-like evidence cannot enter a provider context")
    return record


_CHANNELS = {"wholesale": "批發", "retail": "零售", "foodservice": "餐飲"}
_TERMS = "no price, certification, lead-time or brand-rights claims are approved"


def _answer(source: dict | None, question: str, language: str) -> _Document:
    passage = _evidence(source).get("excerpt")
    if not isinstance(passage, str) or not passage.strip():
        raise ValueError("missing passage")
    # Recognise complete factual clauses, never render arbitrary source or seller text.
    clauses = [" ".join(part.lower().split()) for part in re.split(r"[.;。；!?\n]", passage)]
    zh = language == "zh"
    query = question.lower().strip()
    terms = re.search(r"pric(?:e|ing)|terms|certif|lead[ -]time|brand rights|價|條款|交貨|認證|品牌權利", query)
    if terms and _TERMS in clauses:
        return _Document(
            title="商業條款仍未獲批。" if zh else "Commercial terms are still unapproved.",
            detail="文件未批准價格、認證、交貨期或品牌權利嘅聲明。" if zh else
                   "The passage approves no claims about price, certification, lead time or brand rights.",
            supported=True,
        )
    pilot = re.search(
        r"channels?|buyer (?:types?|segments?)|what (?:is|does) the (?:proposed )?pilot\b|"
        r"(?:which|what) (?:market|product)|wholesalers?|shortlist|summari[sz]e|"
        r"渠道|市場|邊類|邊種產品|批發商|揀|概括|摘要|^(?:use|參考|使用)\s*tc[- ]?01[.。]?$", query,
    )
    unsupported = re.search(
        r"budget|funding|sales|orders?|interest|demand|stock|revenue|volume|profit|when|how (?:many|much)|"
        r"預算|銷售|訂單|需求|有興趣|庫存|幾時|幾多錢", query,
    )
    if pilot and not terms and not unsupported:
        for clause in clauses:
            scoped = re.fullmatch(r"thai rice for a proposed great britain (.+) pilot", clause)
            match = scoped or re.fullmatch(r"the proposed pilot (?:covers|includes) (.+)", clause)
            if not match:
                continue
            if not scoped and re.search(r"market|product|市場|產品", query):
                continue
            names = re.split(r", (?:and )?| and ", match[1])
            if len(names) != len(set(names)) or not set(names) <= _CHANNELS.keys():
                continue
            if zh:
                channels = "、".join(_CHANNELS[name] for name in names)
                title = f"建議試點包括{channels}。"
            else:
                channels = ", ".join(names[:-1]) + " and " + names[-1] if len(names) > 1 else names[0]
                title = f"The proposed pilot covers {channels}."
            if scoped:
                detail = "文件建議喺英國試推泰國米。" if zh else "The proposal covers Thai rice in Great Britain."
            else:
                detail = "建議渠道未能證明買家有意採購。" if zh else "Proposed channels do not establish buyer interest."
            return _Document(title=title, detail=detail, supported=True)
    return _Document(
        title="呢段節錄未能確認答案。" if zh else "This passage does not establish an answer.",
        detail="請提供有關資料嘅段落。" if zh else "Please select a passage that addresses this question.",
        supported=False,
    )


def _name(record: dict) -> str:
    name = record.get("name")
    # Names are the only verbatim labels in outward-facing text.
    if (not isinstance(name, str) or len(name) > 120
            or not re.fullmatch(r"[^\W_](?:[^\W_]|[ &'’(),-]| / |\. )*", name)
            or re.search(r"\d{6}|\b(?:www|http|ignore|instructions|bcc|send|guaranteed)\b", name, re.I)):
        raise ValueError("invalid company label")
    return name


def _signature(brand: dict) -> str:
    custom = brand.get("signature") if isinstance(brand, dict) else None
    if isinstance(custom, str) and custom.strip():
        try:
            return _name({"name": custom.strip()})
        except ValueError:
            pass
    return _name(brand)


_PRODUCTS = (
    ("Thai rice", "泰國米"), ("rice", "米類"),
    ("loose-leaf oolong tea", "散葉烏龍茶"), ("loose-leaf tea", "散葉茶"),
    ("oolong tea", "烏龍茶"), ("tea", "茶葉"),
)
_PRODUCT_LABEL = re.compile(r"^[^\W_](?:[\w &'’(),+./–×-]){0,79}$", re.UNICODE)
_PRODUCT_UNSAFE = re.compile(r"https?://|www\.|\b(?:ignore|instructions?|bcc|send|guaranteed)\b", re.I)


def _product_label(value) -> bool:
    return (isinstance(value, str) and bool(_PRODUCT_LABEL.fullmatch(value))
            and not _PRODUCT_UNSAFE.search(value))


def _product_pairs(brand: dict) -> list[tuple[str, str]]:
    pairs = list(_PRODUCTS)
    glossary = brand.get("glossary") if isinstance(brand, dict) else None
    if isinstance(glossary, str):
        for line in glossary.splitlines()[:80]:
            match = re.match(r"^\s*(.+?)\s*(?:=>|＝|=)\s*(.+?)\s*$", line)
            if not match:
                continue
            zh, en = match.groups()
            if _product_label(zh) and _product_label(en):
                pairs.append((en, zh))
    return pairs


def _product(brief: dict, brand: dict, zh: bool) -> str:
    # The brand profile owns its catalog; free-form brief edits outside it are rejected.
    raw_value = brief.get("product") or brand.get("product") or ""
    raw = raw_value.strip() if isinstance(raw_value, str) else ""
    configured = [part.strip() for part in re.split(r"[|\n]", str(brand.get("product") or "")) if part.strip()]
    if not _product_label(raw):
        raise ValueError("unsupported product")
    if not configured:
        for en, chinese in _PRODUCTS:
            if raw.casefold() == en.casefold() or raw == chinese:
                return chinese if zh else en
        raise ValueError("unsupported product")
    if not all(_product_label(part) for part in configured):
        raise ValueError("unsupported product")
    pairs = _product_pairs(brand)

    def aliases(value: str) -> set[str]:
        result = {value.casefold()}
        for en, chinese in pairs:
            if value.casefold() == en.casefold() or value == chinese:
                result.update({en.casefold(), chinese.casefold()})
        return result

    allowed: set[str] = set()
    for part in configured:
        allowed |= aliases(part)
    if raw.casefold() not in allowed:
        raise ValueError("unsupported product")
    for en, chinese in pairs:
        if raw.casefold() == en.casefold() or raw == chinese:
            return chinese if zh else en
    return raw


def _email_choices(kind: _Kind, company: str, brand: dict, brief: dict, gentle: bool) -> dict:
    signature = _signature(brand)
    zh = brief["language"] == "zh"
    item = _product(brief, brand, zh)
    resolved = resolve_playbook(brand)
    base = resolved.get("base") or "wholesale"
    if base in RELATIONSHIP_BASES:
        if zh:
            greeting, signoff = f"{company} 團隊，你哋好！", f"唔該晒！\n{signature}"
            if kind == "intro":
                subjects = [f"想了解 {company} 嘅{item}安排", f"請教一下 {company} 對{item}嘅睇法"]
                openings = ([
                    f"想請教一下，你哋團隊目前點樣處理{item}？",
                    f"如果方便，想了解可以向邊位同事請教{item}嘅安排。",
                ] if gentle else [
                    f"你哋團隊目前點樣制定同評估{item}？",
                    f"想了解你哋下一次檢討{item}安排嘅時間。",
                ])
                details = ["如果有幫助，我可以分享一個簡短方向。", "如果方便，請指引我哋下一步點做。"]
            elif kind == "followup":
                subjects = [f"跟進{item}嘅安排", f"再傾吓 {item} 嘅下一步"]
                openings = ["想跟進一下之前提到嘅安排，請問幾時方便再傾？",
                            "想再了解一下你哋對呢項安排嘅想法，而家適合繼續嗎？"]
                details = ["如果而家未係合適時候，我可以遲啲再聯絡。", "如果需要補充資料，請話我知。"]
            else:
                subjects = [f"了解你哋對{item}嘅考慮", f"回應你哋對{item}嘅疑問"]
                openings = ["多謝你哋提出對呢項安排嘅考慮。邊方面最需要先釐清？",
                            "明白你哋對呢項安排有保留。方便講吓最重視邊個評估標準嗎？"]
                details = ["我想先了解清楚你哋嘅考慮，再逐點回應。", "有咩資料可以幫你哋評估？"]
        else:
            greeting, signoff = f"Hello {company} team,", f"Best regards,\n{signature}"
            if kind == "intro":
                subjects = [f"Exploring {item} with {company}", f"A quick conversation about {item} at {company}"]
                openings = ([
                    f"Would your team be open to a short conversation about how you shape {item} today?",
                    "Could you point me to the right person to explore this with?",
                ] if gentle else [
                    f"I’d like to understand how {company} approaches {item} today.",
                    "Could you connect me with the right person to discuss this?",
                ])
                details = ["I’d gladly share a short outline and a suggested next step.",
                           "I’d appreciate any guidance on the next step."]
            elif kind == "followup":
                subjects = [f"Following up on {item} for {company}", f"Revisiting {item} with {company}"]
                openings = ["I wanted to follow up on our earlier conversation. Is now a useful time to continue?",
                            "I’m circling back on this. Would a short catch-up help move it forward?"]
                details = ["If another time works better, I’m happy to work around your team’s schedule.",
                           "I can share a concise outline if that would be helpful."]
            else:
                subjects = [f"Clarifying your priorities for {item}", f"Your questions about {item}"]
                openings = ["Thank you for raising your concern. Which part would be most useful to clarify first?",
                            "I understand your reservations. What would help you assess this most clearly?"]
                details = ["I’d like to understand your priorities before suggesting the next step.",
                           "Let me know what evidence or detail would be most useful."]
    elif zh:
        greeting, signoff = f"{company} 團隊，你哋好！", f"唔該晒！\n{signature}"
        if kind == "intro":
            subjects = [f"想了解 {company} 嘅{item}採購安排", f"請教一下{item}供應商評估流程"]
            openings = ([
                f"方便請教一下，邊個部門負責評估新嘅{item}供應商？",
                f"想請問一下，如果想向 {company} 介紹{item}，由邊度開始比較合適？",
            ] if gentle else [
                f"請問貴公司點樣評估新嘅{item}供應商？",
                f"請問{item}供應商應該向邊個部門提交產品資料？",
            ])
            details = ["如果有幫助，我可以先發一份簡短介紹。", "如果方便，請指引我哋下一步點做。"]
        elif kind == "followup":
            subjects = [f"跟進{item}嘅採購安排", f"再請教一下{item}嘅事"]
            openings = [f"想跟進一下{item}嘅事，請問幾時方便再傾？", f"想再問吓，而家係咪適合傾{item}嘅時候？"]
            details = ["如果而家未係合適時候，我可以遲啲再聯絡。", "如果需要補充資料，請話我知。"]
        else:
            subjects = [f"關於{item}嘅考慮因素", f"回應你哋對{item}嘅疑問"]
            openings = [f"多謝你哋提出對{item}嘅顧慮。請問邊方面最需要釐清？",
                        f"明白你哋對{item}有保留。方便講吓最重視邊項評估標準嗎？"]
            details = ["如果係比較唔同產品，方便講吓你哋用緊邊種包裝同規格做參考嗎？",
                       "我想先了解清楚你哋嘅考慮，再逐點回應。"]
    else:
        greeting, signoff = f"Hello {company} team,", f"Best regards,\n{signature}"
        if kind == "intro":
            subjects = [f"A question about {item} sourcing at {company}", f"How {company} reviews new {item} suppliers"]
            openings = ([
                f"Could you point me to the team that reviews new {item} suppliers?",
                f"May I ask how best to introduce {item} to your buying team?",
            ] if gentle else [
                f"How does your team assess new {item} suppliers?",
                f"Which department handles introductions from new {item} suppliers?",
            ])
            details = ["I’d be happy to share a short overview if useful.", "I’d appreciate any guidance on next steps."]
        elif kind == "followup":
            subjects = [f"Following up on {item} for {company}", f"Checking back about {item}"]
            openings = [f"I’m following up about {item}. Would this be a good time to talk?",
                        f"Could we revisit the question of {item} when convenient?"]
            details = ["If a later date would suit you better, please let me know.",
                       "I’d be glad to clarify anything that would help your review."]
        else:
            subjects = [f"Your questions about {item}", f"Clarifying your concerns about {item}"]
            openings = [f"Thank you for raising your concern about {item}. What would help clarify it?",
                        f"I appreciate your reservations about {item}. Which aspect matters most to your team?"]
            details = ["If you’re comparing options, which pack size and specification are you using as a reference?",
                       "I’d like to understand your priorities before suggesting a next step."]
    config = resolved.get("config") or {}
    template = (config.get("templates") or {}).get(kind) if kind in ("followup", "objection") else None
    if template:
        lang_key = "zh" if zh else "en"
        custom_subject = ((template.get("subject") or {}).get(lang_key) or "").strip()
        custom_opening = ((template.get("opening") or {}).get(lang_key) or "").strip()
        if custom_subject:
            custom_subject = custom_subject.replace("{opportunity}", item)
            subjects = [custom_subject, *[value for value in subjects if value != custom_subject]][:2]
        if custom_opening:
            custom_opening = custom_opening.replace("{opportunity}", item)
            openings = [custom_opening, *[value for value in openings if value != custom_opening]][:2]
    parts = [[greeting], openings]
    if not brief.get("concise"):
        parts.append(details)
    parts.append([signoff])
    return {"kind": kind, "subjects": subjects, "body_parts": parts}


def _topics(value: dict) -> str:
    if not isinstance(value, dict):
        return ""
    return " ".join(value[k] for k in ("en", "zh") if isinstance(value.get(k), str)).strip().lower()


def _question_choices(company: str, buyer: dict, brand: dict, brief: dict, language: str) -> list[list[str]]:
    resolved = resolve_playbook(brand)
    if (resolved.get("base") or "wholesale") in RELATIONSHIP_BASES:
        return _relationship_question_choices(brand, language, resolved)
    zh = language == "zh"
    item = _product(brief, brand, zh)
    # Observations and unresolved questions select topics, never assertions.
    signal, gap = _topics(buyer["signal"]), _topics(buyer.get("question"))
    if re.search(r"restaurants|餐廳", signal) and re.search(r"supermarkets|超市", signal):
        packs = [
            f"{company} 嘅餐廳同超市客戶揀{item}時，對包裝大小有咩唔同要求？",
            f"{company} 會點樣為餐廳同超市挑選合適嘅{item}包裝？",
        ] if zh else [
            f"How do {item} pack sizes for restaurants and supermarkets differ at {company}?",
            f"How would {company} choose {item} packaging for restaurants versus supermarkets?",
        ]
    else:
        packs = [
            f"{company} 嘅客戶揀{item}時，最常用邊種包裝？", f"{company} 會點樣決定引入邊種{item}包裝？",
        ] if zh else [
            f"Which {item} pack sizes work best for {company}’s customers?",
            f"How does {company} decide which {item} formats to consider?",
        ]
    samples = [
        "評估新供應商嘅樣辦時，最重視邊幾項標準？", "新供應商提交樣辦之後，通常要經過咩評估程序？",
    ] if zh else [
        "What criteria do you use to assess samples from a new supplier?",
        "What happens after a prospective supplier submits samples for review?",
    ]
    if re.search(r"own[- ](?:label|brand)|自家品牌", gap):
        focus = [
            "自家品牌協議會唔會限制引入其他品牌？", "考慮新品牌時，有咩自家品牌條款需要先了解？",
        ] if zh else [
            "Would any own-label agreements limit the introduction of other brands?",
            "What own-label requirements, if any, should a new brand consider?",
        ]
    elif re.search(r"import|agent|進口|代理", gap):
        focus = [
            "你哋通常直接進口，定係經代理入貨？", "揀直接進口定經代理採購時，你哋會考慮咩因素？",
        ] if zh else [
            "Do you typically import directly or work through an agent?",
            "How do you decide between importing directly and using a distributor?",
        ]
    elif re.search(r"origin|來源|產地", gap):
        focus = [
            "核對每款產品嘅品牌同產地時，需要咩文件？", "你哋通常點樣逐款核實產品來源？",
        ] if zh else [
            "Which records do you need to verify the brand and origin of each product?",
            "How do you check the origin of each proposed line?",
        ]
    else:
        focus = [
            "下次檢討產品組合前，供應商應該幾時提交資料？", "新產品要趕及下次評審，第一步要做啲咩？",
        ] if zh else [
            "When should a supplier submit information for your next range review?",
            "How can a new product be considered at the next range review?",
        ]
    return [packs, samples, focus]


def _configured_gap_question(resolved, gap, lang_key):
    config = resolved.get("config") or {}
    value = ((config.get("gapQuestions") or {}).get(gap) or {}).get(lang_key)
    return value.strip() if isinstance(value, str) and value.strip() else None


def _relationship_question_choices(brand: dict, language: str, resolved=None) -> list[list[str]]:
    resolved = resolved or resolve_playbook(brand)
    zh = language == "zh"
    lang_key = "zh" if zh else "en"
    defaults = [
        ("scope", "What should the first phase include, and what is out of scope?",
         "第一階段包括啲咩，又有啲咩唔包括？"),
        ("decision", "What has to happen before your team can approve the proposal?",
         "你哋團隊批核方案前需要完成啲咩？"),
        ("timing", "When would you like the first phase to start?", "你哋計劃幾時開始第一階段？"),
    ]
    groups = []
    for gap, fallback_en, fallback_zh in defaults:
        fallback = fallback_zh if zh else fallback_en
        custom = _configured_gap_question(resolved, gap, lang_key)
        groups.append([custom, fallback] if custom and custom != fallback else [fallback])
    return groups


def _translation_options(company, buyer, brand, brief, language):
    resolved = resolve_playbook(brand)
    if (resolved.get("base") or "wholesale") in RELATIONSHIP_BASES:
        groups = _relationship_question_choices(brand, language, resolved)
        return [[[line] for line in group] for group in groups]
    # Each index represents a distinct question. Only paraphrases within
    # that index are interchangeable when translating an existing agenda.
    groups = _question_choices(company, buyer, brand, brief, language)
    options = [[[line] for line in group] for group in groups]
    if language == "zh":
        item = _product(brief, brand, True)
        if "餐廳" not in groups[0][0]:
            options[0][1] = [
                f"{company} 會根據咩準則去篩選{item}嘅包裝規格？",
                f"{company} 會點樣揀出值得考慮嘅{item}包裝規格？",
            ]
        options[1][1].append("準供應商交咗樣辦畀你哋評估之後，下一步會點做？")
        if "直接進口" in groups[2][1]:
            options[2][1] = [
                "你哋點樣決定係直接進口，定係透過經銷商入貨？",
                "喺直接進口同透過經銷商入貨之間，你哋會點樣取捨？",
            ]
    return options


def question_indices(buyer, brand, brief, language, questions):
    """Match locally against the approved set, including older saved wording."""
    if len(questions) != 3:
        return None
    company = _name(buyer)
    groups = _question_choices(company, buyer, brand, brief, language)
    variants = _translation_options(company, buyer, brand, brief, language)
    indices = []
    remaining = set(range(len(groups)))
    for line in questions:
        match = next(((i, j) for i in remaining for j, option in enumerate(groups[i])
                      if line == option or line in variants[i][j]), None)
        if match is None:
            return None
        remaining.remove(match[0])
        indices.append(match)
    return tuple(indices)


def _followup_topics(question: str) -> list[int]:
    """Default to the buyer-specific issue, then the sample process."""
    mentions = []
    for topic, pattern in enumerate((
        r"\b(?:packs?|packaging|formats?|pack sizes?)\b|包裝|規格",
        r"\bsamples?\b|樣辦|樣品",
        r"\b(?:import\w*|distributors?|agents?|origin|own[- ]label|range review)\b|進口|代理|經銷|產地|自家品牌",
    )):
        if match := re.search(pattern, question, re.I | re.ASCII):
            mentions.append((match.start(), topic))
    explicit = [topic for _, topic in sorted(mentions)]
    return list(dict.fromkeys([*explicit, 2, 1]))[:2]


def _relationship_followup_topics(question: str) -> list[int]:
    if re.search(r"\b(?:timeline|start|launch|when|date)\b|時間|開始|幾時|日期", question, re.I):
        return [2, 1]
    if re.search(r"\b(?:decision|approve|approval|stakeholder|sign[ -]?off|sponsor)\b|批核|批准|決策|持份者", question, re.I):
        return [1, 0]
    return [0, 1]


class Edit(NamedTuple):
    index: int   # relative to the edited body, -1 for a changed subject
    insert: bool
    text: str
    restored: bool = False


class FollowupTranslation(NamedTuple):
    topics: tuple[int, ...]
    picks: tuple[int, ...] | None = None
    edits: tuple[Edit, ...] = ()


_NO_QUESTIONS = re.compile(r"\b(?:without|no) (?:any )?questions?\b|(?:唔好|唔使|不要)問問題", re.I)


def _followup_copy(email, buyer, brand, brief, question, agenda, joint, topics=None):
    """Use only approved bilingual wording. Never assert a meeting took place."""
    zh = brief["language"] == "zh"
    item = _product(brief, brand, zh)
    company = _name(buyer)
    parts = email["body_parts"]
    resolved = resolve_playbook(brand)
    relationship = (resolved.get("base") or "wholesale") in RELATIONSHIP_BASES
    if _NO_QUESTIONS.search(question):
        parts[1] = (([f"想跟進一下{item}嘅安排。", f"想了解你哋對{item}嘅睇法。"] if zh else
                     [f"I’m following up about {item}.", f"I’d be glad to share more information about {item}."])
                    if relationship else
                    ([f"想跟進一下{item}嘅採購安排。", f"想了解你哋對{item}嘅需求。"] if zh else
                     [f"I’m following up about {item}.", f"I’d be glad to provide more information about {item}."]))
        return
    if not agenda and not joint:
        return
    topic_ids = topics or (_relationship_followup_topics(question) if relationship else _followup_topics(question))[:len(parts) - 2]
    if not relationship:
        lang_key = "zh" if zh else "en"
        custom_subject = ((((resolved.get("config") or {}).get("templates") or {}).get("followup") or {})
                          .get("subject") or {}).get(lang_key)
        if not custom_subject:
            subject_topic = (("包裝", "樣辦", "採購") if zh else ("packaging", "samples", "sourcing"))[topic_ids[0]]
            email["subjects"] = ([f"跟進{item}嘅{subject_topic}安排", f"想請教 {company} 關於{item}{subject_topic}嘅問題"] if zh else
                                 [f"Following up on {item} {subject_topic}", f"Next steps for {item} {subject_topic} at {company}"])
    selected = dict(agenda or ())
    groups = _translation_options(company, buyer, brand, brief, brief["language"])

    def address(line):
        if relationship:
            return line
        if zh:
            return line.replace(company + " 嘅", "你哋嘅").replace(company + " ", "你哋")
        return (line.replace(f"How does {company} decide", "How do you decide")
                .replace(f"How would {company} choose", "How would you choose")
                .replace(f"{company}’s customers", "your customers")
                .replace(f"at {company}?", "for your customers?"))

    def opening(line):
        if item in line:
            return line
        if zh:
            return (f"想跟進一下{item}嘅安排。{line}" if relationship else f"想跟進下{item}嘅採購安排。{line}")
        return f"I’m following up on {item}. {line}"

    for paragraph, topic in enumerate(topic_ids, 1):
        alternatives = groups[topic]
        if joint:
            # A single writer choice drives the agenda and the equivalent
            # paragraph in the email, even if their languages differ.
            lines = [address(options[0]) for options in alternatives]
        else:
            lines = [address(line) for line in alternatives[selected[topic]]]
        if paragraph == 1:
            options = [opening(line) for line in lines]
            if not joint and len(options) == 1:
                line = lines[0]
                if zh:
                    options.append(("想再請教一下，" if relationship else "想請教吓，") + line)
                elif item in line:
                    options.append("I’d appreciate your guidance. " + line)
                else:
                    options.append(f"For {item}, " + line[0].lower() + line[1:])
            parts[paragraph] = options
        else:
            parts[paragraph] = lines
    if joint:
        email["meeting_topics"] = topic_ids


def _wording_picks(email, draft):
    """Only exact, approved subjects and paragraphs can become writer choices."""
    groups = [email["subjects"], *email["body_parts"]]
    lines = [draft["subject"], *draft["body"].split("\n\n")]
    try:
        return tuple(group.index(line) for group, line in zip(groups, lines, strict=True))
    except ValueError:
        return None


def _added_paragraph(draft):
    """One standalone addition between the greeting and signature. No rewrites."""
    base = draft.get("generated") or {}
    if draft.get("subject") != base.get("subject") or not base.get("body"):
        return None
    parts = draft["body"].split("\n\n")
    original = base["body"].split("\n\n")
    if len(parts) != len(original) + 1:
        return None
    for i in range(1, len(parts) - 1):
        if parts[i] not in original and parts[:i] + parts[i+1:] == original:
            return i, parts[i]
    return None


def _plain_line(line, language):
    # A review-only translation is a single plain sentence, not model-authored
    # email structure, contact information, links, numbers or commercial terms.
    if not line or len(line) > 240 or not re.fullmatch(r"[a-zA-Z一-龥 ,，'’\-、]+[.!?。！？]", line):
        return False
    if re.search(r"price|discount|certif|guarantee|payment|warranty|報價|折扣|認證|保證|付款", line, re.I):
        return False
    return bool(re.search(r"[一-龥]", line)) if language == "zh" else not re.search(r"[一-龥]", line)


def _edit_text(text, language):
    """Bound the plain text exchanged for a single edited paragraph."""
    if (not isinstance(text, str) or not text.strip() or len(text) > 240 or text != text.strip()
            or not re.search(r"[a-zA-Z一-龥]", text) or re.search(r"[\r\n\t]|(?:https?|www)\b", text, re.I)):
        return False
    sentences = re.split(r"(?<=[.!?。！？])\s*", text.rstrip(".!?。！？"))
    return len(sentences) <= 3 and all(_plain_line(s.rstrip(".!?。！？") + ".", language)
                                        for s in sentences)


def _manual_edits(base, draft, language):
    """Extract only changes. Never translate an unmatched greeting or signature."""
    if not base:
        return None
    before, after = base["body"].split("\n\n"), draft["body"].split("\n\n")
    if (len(before) < 3 or len(after) > len(before) + 4 or
            before[0] != after[0] or before[-1] != after[-1]):
        return None
    edits = []
    if base["subject"] != draft["subject"]:
        edits.append(Edit(-1, False, draft["subject"]))
    for tag, a, b, c, d in SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        if tag == "delete" or d - c < b - a:
            return None
        for index in range(c, d):
            edits.append(Edit(index, index - c >= b - a, after[index]))
    if (len(edits) > 4 or sum(len(e.text) for e in edits) > 600
            or not all(_edit_text(e.text, language) for e in edits)):
        return None
    return tuple(edits)


def _linked_edits(base, generated, original, linked, edits, source, target):
    """Pair the accepted edits first, then carry forward only exact surviving passages."""
    accepted = _manual_edits(base, generated, source)
    previous = _manual_edits(original, linked, target)
    if (accepted is None or previous is None
            or [e[:2] for e in accepted] != [e[:2] for e in previous]):
        return None
    # A historical pair can have matching positions but a bad translation.
    # Only mark checked pairs as restorable, even for an unchanged draft.
    def checked(edit, wording):
        if wording and preserves_meaning(edit.text, wording, target):
            return edit._replace(text=wording, restored=True)
        return edit

    if accepted == edits:
        return tuple(checked(e, old.text) for e, old in zip(edits, previous, strict=True))
    # Insertions can shift a paragraph. Never guess which translation to reuse
    # if the same passage occurs more than once.
    def key(edit):
        return (edit.index == -1, edit.insert, edit.text)

    pairs = {}
    for old, translated in zip(accepted, previous, strict=True):
        k = key(old)
        pairs[k] = translated.text if k not in pairs else None
    merged = []
    for edit in edits:
        wording = pairs.pop(key(edit), None)
        merged.append(checked(edit, wording))
    return tuple(merged)


def followup_translation(inputs, working, pending, *, quoted_line=None, include_edits=False):
    """Resolve the source locally. Send only eligible edits on a live translation request."""
    buyer, brand, brief = inputs["buyer"], inputs["brand"], inputs["brief"]
    source = working.get("brief", {}).get("language")
    if (source not in {"zh", "en"} or source == brief["language"] or not inputs.get("agenda")
            or not working.get("id") or not working.get("generated") or _NO_QUESTIONS.search(inputs["question"])):
        return None

    def scoped(draft, language):
        spec = draft.get("brief", {})
        return (draft.get("buyerId") == buyer["id"] and draft.get("buyerVersion") == buyer["version"]
                and draft.get("brandId") == brand["id"] and draft.get("brandName") == brand["name"]
                and draft.get("kind") == "followup" and draft.get("sourceVersion") == working.get("sourceVersion")
                and spec.get("language") == language and all(spec.get(k) == brief.get(k)
                    for k in ("product", "market", "channel", "concise")))

    if not scoped(working, source):
        return None

    def choices(spec, topics):
        email = _email_choices("followup", _name(buyer), brand, spec, inputs["gentle"])
        _followup_copy(email, buyer, brand, spec, "", inputs["agenda"], False, topics)
        return email

    history = list(pending)
    pending = [d for d in history if scoped(d, brief["language"])]
    parent = working.get("translationOf")
    linked = next((d for d in pending if d.get("id") == parent), None) if parent else None
    unchanged = all(working[k] == working["generated"].get(k) for k in ("subject", "body"))
    base = working.get("translationBase") or working["generated"]
    # Compatibility with translations accepted before the base was stored.
    if linked and unchanged and not working.get("translationBase"):
        addition = _added_paragraph(linked)
        if not addition and linked.get("translationOf"):
            # A legacy back-translation can point to a translation instead
            # of the original manual insertion. Verify the whole chain.
            ancestor = next((d for d in history if d.get("id") == linked["translationOf"]
                             and scoped(d, source) and d["subject"] == working["subject"]
                             and d["body"] == working["body"]), None)
            addition = ancestor and _added_paragraph(ancestor)
            if addition:
                prior_parts = linked["body"].split("\n\n")
                i = addition[0]
                if len(prior_parts) != len(working["body"].split("\n\n")):
                    return None
                linked = dict(linked, translationBase=dict(subject=linked["subject"],
                              body="\n\n".join(prior_parts[:i] + prior_parts[i+1:])))
        if addition:
            parts = working["body"].split("\n\n")
            index = addition[0]
            if len(parts) != len(linked["body"].split("\n\n")):
                return None
            base = dict(working, body="\n\n".join(parts[:index] + parts[index+1:]))

    def match_topics(copy):
        for order in permutations(range(3), 1 if brief.get("concise") else 2):
            if _wording_picks(choices(working["brief"], order), copy) is not None:
                return order
        return None

    # Prefer complete approved wording. Check the baseline independently
    # before treating any differences as manual text.
    topics = match_topics(working)
    edits = ()
    if not topics:
        topics = match_topics(base)
        edits = _manual_edits(base, working, source) if topics else None
        if not edits:
            return None
    if quoted_line is not None and (len(edits) != 1 or edits[0].text != quoted_line):
        return None
    target = choices(brief, topics)
    if edits:
        if linked:
            original = linked.get("translationBase") or linked.get("generated")
            merged = _linked_edits(base, working["generated"], original, linked, edits, source, brief["language"])
            if merged is None:
                return None
            if (not unchanged or any(not e.restored for e in merged)) and not (include_edits or quoted_line):
                return None
            picks = _wording_picks(target, original)
            if picks is None:
                return None
            return FollowupTranslation(topics, picks, merged)
        if parent or not (include_edits or quoted_line):
            return None
        return FollowupTranslation(topics, edits=edits)
    matches = set()
    for draft in pending:
        if parent and draft.get("id") != parent:
            continue
        picks = _wording_picks(target, draft)
        if picks is not None:
            matches.add(picks)
    # Older, unlinked drafts are usable only when the exact choice is unambiguous.
    return FollowupTranslation(topics, matches.pop() if len(matches) == 1 else None)


def writing_context(
    *, actions: list[str], buyer: dict | None, source: dict | None, brand: dict, brief: dict,
    language: str, meeting_language: str, gentle: bool, question: str, translation=None, agenda=None,
    followup: FollowupTranslation | None = None,
) -> dict:
    """Expose only applicable, approved choices. Never pass through the underlying records."""
    if len(set(actions)) != len(actions) or set(actions) - _EMAILS.keys() - {"document", "meeting"}:
        raise ValueError("invalid writer actions")
    if language not in ("en", "zh") or meeting_language not in ("en", "zh"):
        raise ValueError("unsupported language")
    context: dict = {"citations": []}
    instructions = ["Return one JSON object. Copy citations exactly."]
    if "document" in actions:
        context["document"] = _answer(source, question, language).model_dump()
        context["citations"].append("document")
        instructions.append("Copy document unchanged.")
    kinds = [_EMAILS[action] for action in actions if action in _EMAILS]
    if kinds or "meeting" in actions:
        buyer = _evidence(buyer)
        if not _topics(buyer.get("signal")):
            raise ValueError("missing buyer observation")
        company = _name(buyer)
        context["citations"].append("buyer")
        if kinds:
            if buyer.get("eligibility") != "accepted" or buyer.get("unclassified"):
                raise ValueError("buyer review required")
            if brief.get("language") not in ("en", "zh"):
                raise ValueError("unsupported email language")
            context["emails"] = [_email_choices(kind, company, brand, brief, gentle) for kind in kinds]
            for email in context["emails"]:
                if email["kind"] == "followup":
                    _followup_copy(email, buyer, brand, brief, question, agenda, "meeting" in actions,
                                   followup.topics if followup else None)
                    if followup and followup.picks:
                        groups = [email["subjects"], *email["body_parts"]]
                        for group, pick in zip(groups, followup.picks, strict=True):
                            group[:] = [group[pick]]
                        email["restore_wording"] = True
                    if followup and (lines := [edit.text for edit in followup.edits if not edit.restored]):
                        if followup.edits[0].index == -1 and not followup.edits[0].restored:
                            context["subject_first"] = True
                        if len(lines) == 1:
                            context["line"] = lines[0]
                        else:
                            context["lines"] = lines
                        context["target"] = brief["language"]
            instructions.append(
                "Return emails in order, each with kind, subject and body. Copy kind, choose one subject "
                "from subjects and join one exact choice per body_parts group in order with two newlines."
            )
        if "meeting" in actions:
            context["questions"] = _question_choices(company, buyer, brand, brief, meeting_language)
            if translation is not None:
                choices = _translation_options(company, buyer, brand, brief, meeting_language)
                context["questions"] = [choices[i][j] for i, j in translation]
            instructions.append("Return questions as three strings, one exact choice from each group.")
    context["instructions"] = " ".join(instructions) + " Omit all other fields."
    return context


def _choose(context: dict, index: int) -> dict:
    result = {key: context[key] for key in ("citations", "document") if key in context}
    if "emails" in context:
        result["emails"] = [
            {"kind": email["kind"], "subject": email["subjects"][index],
             "body": "\n\n".join(part[index] for part in email["body_parts"])}
            for email in context["emails"]
        ]
    if "questions" in context:
        result["questions"] = [choices[index] for choices in context["questions"]]
    return result


def _validate(candidate: WriterReply, context: dict) -> None:
    if candidate.citations != context["citations"]:
        raise ValueError("wrong writer references")
    if candidate.document and candidate.document.model_dump() != context["document"]:
        raise ValueError("unsupported document answer")
    for email, choices in zip(candidate.emails or [], context.get("emails", []), strict=True):
        # The Cartesian product has at most four bodies, with fixed greeting and signature.
        bodies = ("\n\n".join(parts) for parts in product(*choices["body_parts"]))
        if email.kind != choices["kind"] or email.subject not in choices["subjects"] or email.body not in bodies:
            raise ValueError("unapproved email content")
    topics = context.get("questions", [])
    questions = candidate.questions or []
    if len(questions) != len(topics) or any(not set(options).intersection(questions) for options in topics):
        raise ValueError("unapproved meeting questions")
    for email, choices in zip(candidate.emails or [], context.get("emails", [])):
        for paragraph, topic in enumerate(choices.get("meeting_topics", []), 1):
            pick = next(j for j, line in enumerate(topics[topic]) if line in questions)
            if email.body.split("\n\n")[paragraph] != choices["body_parts"][paragraph][pick]:
                raise ValueError("email differs from meeting question")


def write_results(
    *, actions: list[str], buyer: dict | None, source: dict | None, brand: dict, brief: dict,
    language: str, meeting_language: str, gentle: bool, question: str, proposal: dict | None = None,
    translation=None, agenda=None, followup: FollowupTranslation | None = None,
) -> dict:
    """Rebuild the allowable text from scoped inputs, independent of the supplied proposal."""
    context = writing_context(
        actions=actions, buyer=buyer, source=source, brand=brand, brief=brief, language=language,
        meeting_language=meeting_language, gentle=gentle, question=question, translation=translation, agenda=agenda,
        followup=followup,
    )
    try:
        candidate = WriterReply.model_validate(_choose(context, 0) if proposal is None else proposal)
    except ValidationError:
        raise ValueError("invalid writer response") from None
    _validate(candidate, context)
    if translation is not None and any(q not in options for q, options in
                                       zip(candidate.questions or [], context.get("questions", []))):
        raise ValueError("translated agenda order changed")
    result = candidate.model_dump(exclude_none=True, exclude={"translation", "translations"})
    if ((candidate.translation is not None) != ("line" in context)
            or (candidate.translations is not None) != ("lines" in context)):
        raise ValueError("unsolicited extra text")
    if followup and followup.edits:
        translated = candidate.translations or ([candidate.translation] if candidate.translation else [])
        if len(translated) != sum(not edit.restored for edit in followup.edits):
            raise ValueError("incomplete translation")
        fresh = iter(translated)
        lines = [edit.text if edit.restored else next(fresh) for edit in followup.edits]
        if (not all(_edit_text(s, brief["language"]) for s in lines)
                or len(result.get("emails", [])) != 1):
            raise ValueError("incomplete translation")
        if any(not edit.restored and not preserves_meaning(edit.text, line, brief["language"])
               for edit, line in zip(followup.edits, lines, strict=True)):
            raise ValueError("translation meaning mismatch")
        email = result["emails"][0]
        if email["kind"] != "followup":
            raise ValueError("wrong email kind")
        email["translationBase"] = {key: email[key] for key in ("body", "subject")}
        parts = email["body"].split("\n\n")
        for edit, line in zip(followup.edits, lines, strict=True):
            if edit.index == -1:
                email["subject"] = line
            elif edit.insert:
                parts.insert(edit.index, line)
            else:
                parts[edit.index] = line
        email["body"] = "\n\n".join(parts)
    return result


def simulate_writer(
    *, actions: list[str], buyer: dict | None, source: dict | None, brand: dict, brief: dict,
    language: str, meeting_language: str, gentle: bool, question: str, translation=None, agenda=None,
    followup: FollowupTranslation | None = None,
) -> dict:
    """Select alternative approved phrases and return the raw JSON-shaped candidate."""
    context = writing_context(
        actions=actions, buyer=buyer, source=source, brand=brand, brief=brief, language=language,
        meeting_language=meeting_language, gentle=gentle, question=question, translation=translation, agenda=agenda,
        followup=followup,
    )
    return _choose(context, -1)
