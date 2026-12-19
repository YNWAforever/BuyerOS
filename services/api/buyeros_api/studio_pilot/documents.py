"""Brand-scoped document extraction, chunking and local keyword retrieval."""
from __future__ import annotations

from datetime import date
from hashlib import sha256
from html.parser import HTMLParser
import io
import ipaddress
import json
import math
import re
import socket
from urllib.parse import urlparse
from uuid import uuid4
import zipfile

from defusedxml import ElementTree as ET
import httpx
from pypdf import PdfReader

from .evidence import inspect_evidence

MAX_BYTES = 2_000_000
MAX_TEXT = 80_000
MAX_CHUNKS = 60
CHUNK_TARGET = 700


class DocumentError(ValueError):
    """Safe document failure code without document content."""


class _HTMLText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.title_parts: list[str] = []
        self.skip = 0
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in {"script", "style", "noscript", "svg", "template"}:
            self.skip += 1
        elif tag == "title":
            self.in_title = True
        elif tag in {"p", "div", "li", "tr", "section", "article", "h1", "h2", "h3", "h4", "br"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in {"script", "style", "noscript", "svg", "template"} and self.skip:
            self.skip -= 1
        elif tag == "title":
            self.in_title = False
        elif tag in {"p", "div", "li", "tr", "section", "article", "h1", "h2", "h3", "h4"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if self.skip:
            return
        if self.in_title:
            self.title_parts.append(data)
        self.parts.append(data)


def _clean_text(value: str) -> str:
    value = value.replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in value.split("\n")]
    text = "\n".join(lines)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if len(text) > MAX_TEXT:
        raise DocumentError("document_too_long")
    return text


def _html_text(raw: str) -> tuple[str, str]:
    parser = _HTMLText()
    parser.feed(raw)
    parser.close()
    title = re.sub(r"\s+", " ", "".join(parser.title_parts)).strip()[:200]
    return title, _clean_text("".join(parser.parts))


def _pdf_text(raw: bytes) -> str:
    try:
        reader = PdfReader(io.BytesIO(raw))
        if reader.is_encrypted:
            raise DocumentError("encrypted_document")
        parts = []
        for page in list(reader.pages)[:80]:
            try:
                parts.append(page.extract_text() or "")
            except Exception:
                continue
        return _clean_text("\n\n".join(parts))
    except DocumentError:
        raise
    except Exception:
        raise DocumentError("invalid_pdf") from None


def _docx_text(raw: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            info = archive.getinfo("word/document.xml")
            if info.file_size > 4_000_000:
                raise DocumentError("document_too_long")
            root = ET.fromstring(archive.read(info))
    except DocumentError:
        raise
    except Exception:
        raise DocumentError("invalid_docx") from None
    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    paragraphs = []
    for paragraph in root.iter(namespace + "p"):
        pieces = []
        for node in paragraph.iter():
            if node.tag == namespace + "t" and isinstance(node.text, str):
                pieces.append(node.text)
        if pieces:
            paragraphs.append("".join(pieces))
    return _clean_text("\n\n".join(paragraphs))


def _plain_text(raw: bytes) -> str:
    try:
        return _clean_text(raw.decode("utf-8-sig"))
    except UnicodeDecodeError:
        return _clean_text(raw.decode("utf-8", "replace"))


def _pieces(paragraph: str) -> list[str]:
    if len(paragraph) <= CHUNK_TARGET:
        return [paragraph]
    sentences = [part.strip() for part in re.split(r"(?<=[.!?。！？])\s+", paragraph) if part.strip()]
    result = []
    current = ""
    for sentence in sentences or [paragraph]:
        words = sentence.split() if len(sentence) > CHUNK_TARGET else [sentence]
        for word in words:
            if current and len(current) + len(word) + 1 > CHUNK_TARGET:
                result.append(current)
                current = ""
            while len(word) > CHUNK_TARGET:
                result.append(word[:CHUNK_TARGET])
                word = word[CHUNK_TARGET:]
            current = (current + " " + word).strip() if current else word
    if current:
        result.append(current)
    return result


def chunks_for(text: str) -> list[dict]:
    paragraphs = [part.strip() for part in re.split(r"\n{2,}", text) if part.strip()]
    chunks: list[dict] = []
    current = ""
    heading = None
    current_heading = None

    def flush():
        nonlocal current
        if not current.strip():
            return
        if len(chunks) >= MAX_CHUNKS:
            raise DocumentError("document_too_long")
        chunks.append({"id": f"c{len(chunks) + 1}", "heading": current_heading, "text": current.strip()[:1800]})
        current = ""

    for paragraph in paragraphs:
        heading_match = re.match(r"^#{1,4}\s+(.+)$", paragraph)
        if heading_match:
            flush()
            heading = re.sub(r"\s+", " ", heading_match.group(1)).strip()[:200]
            current_heading = heading
            continue
        for piece in _pieces(paragraph):
            if current and len(current) + len(piece) + 1 > CHUNK_TARGET:
                flush()
                current_heading = heading
            current = (current + "\n" + piece).strip() if current else piece
    flush()
    if not chunks:
        raise DocumentError("empty_document")
    return chunks


def _document(name: str, kind: str, source_type: str, text: str, url: str | None = None) -> dict:
    cleaned = _clean_text(text)
    if not cleaned:
        raise DocumentError("empty_document")
    return {
        "id": str(uuid4()),
        "name": (name or "Untitled document").strip()[:200] or "Untitled document",
        "kind": kind,
        "sourceType": source_type,
        "url": url[:600] if isinstance(url, str) else None,
        "role": "general",
        "date": date.today().isoformat(),
        "version": 1,
        "characters": len(cleaned),
        "chunks": chunks_for(cleaned),
    }


def extract_file(filename: str, raw: bytes) -> dict:
    if not isinstance(raw, bytes) or not raw:
        raise DocumentError("empty_document")
    if len(raw) > MAX_BYTES:
        raise DocumentError("file_too_large")
    safe_name = re.sub(r"[\x00-\x1f]", "", filename or "document").replace("\\", "/").split("/")[-1].strip()
    safe_name = safe_name[:200] or "document"
    extension = safe_name.rsplit(".", 1)[-1].lower() if "." in safe_name else ""
    if extension == "pdf":
        text, source_type = _pdf_text(raw), "pdf"
    elif extension == "docx":
        text, source_type = _docx_text(raw), "docx"
    elif extension in {"md", "markdown"}:
        text, source_type = _plain_text(raw), "md"
    elif extension in {"txt", "csv"}:
        text, source_type = _plain_text(raw), "txt"
    else:
        raise DocumentError("unsupported_document")
    return _document(safe_name, "file", source_type, text)


def _safe_url(url: str) -> str:
    if not isinstance(url, str):
        raise DocumentError("invalid_url")
    value = url.strip()
    if not value or len(value) > 500:
        raise DocumentError("invalid_url")
    parsed = urlparse(value)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or "@" in parsed.netloc:
        raise DocumentError("invalid_url")
    host = parsed.hostname.lower()
    if host in {"localhost", "localhost.localdomain"} or host.endswith(".local"):
        raise DocumentError("url_blocked")
    try:
        entries = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
    except OSError:
        raise DocumentError("url_unavailable") from None
    for entry in entries:
        address = ipaddress.ip_address(entry[4][0])
        if (address.is_private or address.is_loopback or address.is_link_local
                or address.is_multicast or address.is_reserved or address.is_unspecified):
            raise DocumentError("url_blocked")
    return value


def extract_url(url: str) -> dict:
    safe_url = _safe_url(url)
    parsed = urlparse(safe_url)
    headers = {"User-Agent": "BuyerOS-Documents/1.0", "Accept": "text/html,text/plain,text/markdown;q=0.9"}
    try:
        with httpx.Client(trust_env=False, follow_redirects=False, timeout=12, headers=headers) as http:
            with http.stream("GET", safe_url) as response:
                if response.status_code != 200:
                    raise DocumentError("url_unavailable")
                content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
                if content_type and not (content_type.startswith("text/") or content_type in {
                        "application/xhtml+xml", "application/json"}):
                    raise DocumentError("unsupported_url_content")
                raw = bytearray()
                for chunk in response.iter_bytes():
                    raw.extend(chunk)
                    if len(raw) > MAX_BYTES:
                        raise DocumentError("file_too_large")
                charset = response.charset_encoding or "utf-8"
    except DocumentError:
        raise
    except Exception:
        raise DocumentError("url_unavailable") from None
    try:
        decoded = bytes(raw).decode(charset, "replace")
    except LookupError:
        decoded = bytes(raw).decode("utf-8", "replace")
    if content_type in {"text/html", "application/xhtml+xml"} or re.search(r"<html|<body|<title", decoded[:2000], re.I):
        title, text = _html_text(decoded)
        name = title or (parsed.hostname or "Web document")
    else:
        text = _plain_text(bytes(raw))
        name = parsed.hostname or "Web document"
    if not text:
        raise DocumentError("empty_document")
    return _document(name, "url", "url", text, safe_url)


_SEARCH_STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can", "could", "did", "do",
    "does", "for", "from", "had", "has", "have", "how", "in", "into", "is", "it", "its", "of",
    "on", "or", "our", "should", "that", "the", "their", "these", "they", "this", "those", "to",
    "was", "we", "were", "what", "when", "where", "which", "who", "why", "with", "would", "you",
    "your", "please", "tell", "me", "us", "about",
}


def _variant(term: str) -> set[str]:
    values = {term}
    if len(term) > 4 and term.endswith("ies"):
        values.add(term[:-3] + "y")
    if len(term) > 4 and term.endswith("es"):
        values.add(term[:-2])
    if len(term) > 3 and term.endswith("s"):
        values.add(term[:-1])
    if term.endswith("y"):
        values.add(term[:-1] + "ies")
    else:
        values.add(term + "s")
    return values


def _terms(query: str) -> list[str]:
    text = query.casefold()
    raw = re.findall(r"[a-z0-9][a-z0-9_-]{1,}", text)
    for run in re.findall(r"[\u4e00-\u9fff]+", text):
        if len(run) == 1:
            raw.append(run)
        else:
            raw.extend(run[i:i + 2] for i in range(len(run) - 1))
    terms = list(dict.fromkeys(raw))
    filtered = [term for term in terms if term not in _SEARCH_STOPWORDS]
    return (filtered or terms)[:48]


def contextual_query(question: str, previous_questions: list[str], *, max_context: int = 600) -> str:
    """Resolve short follow-ups locally without sending transcript text to a provider."""
    current = " ".join(question.split())[:1000]
    if not isinstance(previous_questions, list):
        return current
    previous = next((" ".join(item.split()) for item in reversed(previous_questions)
                     if isinstance(item, str) and item.strip() and item.strip() != question.strip()), "")
    if not previous:
        return current
    weak = len(_terms(current)) <= 1 or bool(re.search(
        r"\b(?:it|this|that|these|those|they|them|same|second|first|another|also|then)\b|"
        r"咁|呢個|嗰個|佢哋|同一|第二|第一|另外|仲有|亦都",
        current, re.I,
    ))
    if not weak:
        return current
    return (previous[-max_context:] + "\n" + current).strip()


_QUESTION_EXPANSIONS = (
    (r"\bhow long\b|\bduration\b|\bhow many (?:days|weeks|months|years)\b", "duration timeline days weeks months years"),
    (r"\bexclud\w*|\bexclusion\w*|\bnot included\b", "exclusions excluded not included"),
    (r"\bresponse time\b|\breply\b|\breplies\b|\brespond\b", "response reply replies within business day"),
    (r"\bvalid\w*|\bvalidity\b", "valid validity"),
    (r"\bproducts?\b|\bvarieties\b", "product range varieties"),
    (r"\bretain\w*|\bretention\b", "retain retention records"),
    (r"\bminimum\b|\bmoq\b", "minimum order moq"),
    (r"\bsales channels?\b|\bsell\b", "sales channels sell supply"),
)


def expand_query(query: str, glossary: str | None = None) -> str:
    """Widen local retrieval with generic question phrases and the brand glossary."""
    haystack = query.casefold()
    additions = [terms for pattern, terms in _QUESTION_EXPANSIONS if re.search(pattern, query, re.I)]
    if isinstance(glossary, str) and glossary.strip():
        for line in glossary.splitlines():
            parts = [part.strip() for part in re.split(r"\s*(?:=>|=|＝)\s*", line, maxsplit=1)]
            if len(parts) != 2 or not parts[0] or not parts[1]:
                continue
            if parts[0].casefold() in haystack or parts[1].casefold() in haystack:
                additions.extend([parts[0], parts[1]])
    if not additions:
        return query
    return (query + "\n" + " ".join(dict.fromkeys(" ".join(additions).split()))).strip()


_KNOWLEDGE_ROLES = ("profile", "offer", "proof", "objection", "template")
_ROLE_HINTS = {
    "profile": r"\babout\b|\bcompany\b|\bbackground\b|\bcertif\w*|\bexperience\b|公司|背景|認證|經驗|簡介",
    "offer": r"\bscope\b|\bdeliver\w*|\bservice\w*|\bprocess\b|\btimeline\b|範圍|交付|服務|流程|時間",
    "proof": r"\bcase stud\w*|\bproof\b|\bresult\w*|\btestimonial\w*|\bevidence\b|案例|成效|證明|見證",
    "objection": r"\bobjection\w*|\bconcern\w*|\bcompetitor\w*|\bprice\w*|\brisk\w*|\bhesitat\w*|異議|疑慮|競爭|價格|風險",
    "template": r"\bemail\b|\bproposal\b|\bwrite\b|\bwording\b|電郵|提案|撰寫|字句",
}


def _query_roles(query: str) -> set[str]:
    return {role for role, pattern in _ROLE_HINTS.items() if re.search(pattern, query, re.I)}


def retrieve(documents: list[dict], query: str, *, limit: int = 3, doc_ids: list[str] | None = None) -> list[dict]:
    if not isinstance(query, str) or not query.strip():
        return []
    allowed = set(doc_ids) if doc_ids else None
    terms = _terms(query)
    phrase = re.sub(r"\s+", " ", query.casefold().strip())
    query_roles = _query_roles(query)
    results = []
    for document in documents:
        if allowed is not None and document.get("id") not in allowed:
            continue
        name = str(document.get("name") or "")
        role = str(document.get("role") or "general")
        role_bonus = 4.0 if role in query_roles else 0.0
        for chunk in document.get("chunks", []):
            heading = str(chunk.get("heading") or "")
            text = str(chunk.get("text") or "")
            fields = ((name.casefold(), 4.0), (heading.casefold(), 3.0), (text.casefold(), 1.0))
            score = 0.0
            matched = set()
            for term in terms:
                variants = _variant(term)
                term_score = 0.0
                for value, weight in fields:
                    count = sum(value.count(variant) for variant in variants)
                    if count:
                        term_score += weight * (1 + math.log1p(count))
                if term_score:
                    matched.add(term)
                    score += term_score
            if matched:
                score += 6 * len(matched) / len(terms)
            haystack = " ".join([name, heading, text]).casefold()
            if phrase and len(phrase) >= 4 and phrase in haystack:
                score += 8
            if len(terms) > 1 and " ".join(terms[:2]) in haystack:
                score += 3
            if score <= 0:
                continue
            score += role_bonus
            results.append({
                "docId": document.get("id"), "docName": name, "sourceType": document.get("sourceType"),
                "url": document.get("url"), "role": role if role in _KNOWLEDGE_ROLES else "general",
                "chunkId": chunk.get("id"), "heading": heading or None,
                "text": text, "score": round(score, 2),
            })
    results.sort(key=lambda row: (-row["score"], row["docName"], row["chunkId"] or ""))
    return results[:max(1, min(int(limit), 10))]


def selected_documents(documents: list[dict], doc_ids: list[str] | None) -> list[dict]:
    """Resolve only document IDs owned by the current brand room."""
    if not isinstance(doc_ids, list) or not doc_ids:
        return []
    by_id = {item.get("id"): item for item in documents if isinstance(item, dict) and item.get("id")}
    resolved: list[dict] = []
    seen: set[str] = set()
    for item in doc_ids:
        if not isinstance(item, str) or item in seen:
            continue
        seen.add(item)
        document = by_id.get(item)
        if document is not None:
            resolved.append(document)
    return resolved


def approved_knowledge_documents(entries: list[dict] | None, *, today: str | None = None,
                                 language: str | None = None) -> list[dict]:
    """Represent only current, approved knowledge entries as citable virtual documents."""
    current = today or date.today().isoformat()
    result = []
    for entry in entries or []:
        if entry.get("status") != "approved":
            continue
        if entry.get("reviewBy") and entry["reviewBy"] < current:
            continue
        entry_language = entry.get("language")
        if language is not None and entry_language and entry_language != language:
            continue
        title = str(entry.get("title") or "").strip()
        body = str(entry.get("body") or "").strip()
        if not title or not body:
            continue
        language_label = ({"en": "English", "zh": "繁體中文"}.get(entry_language)
                          if entry_language else None)
        name = "Approved answer · " + title
        heading = title[:200]
        if language_label:
            name = f"{name} · {language_label}"
            heading = f"{title[:180]} · {language_label}"
        result.append({
            "id": "knowledge:" + entry["id"], "name": name[:240],
            "kind": "file", "sourceType": "md", "url": None, "role": entry.get("role") or "general",
            "date": entry.get("approvedAt") or current[:10], "version": int(entry.get("version") or 1),
            "characters": len(body),
            "chunks": [{"id": "approved", "heading": heading[:200], "text": body[:1800]}],
            "language": entry_language,
        })
    return result


_QUERY_WORDS = {
    "what", "which", "who", "whom", "when", "where", "why", "how", "is", "are", "was", "were",
    "be", "been", "the", "a", "an", "in", "on", "of", "to", "for", "and", "or", "does", "do",
    "did", "can", "could", "would", "should", "about", "from", "with", "into", "that", "this",
    "these", "those", "please", "tell", "me", "us", "our", "their", "it", "its",
}


def _sentences(text: str) -> list[str]:
    parts = [part.strip() for part in re.split(r"(?<=[.!?。！？])\s+|\n+", text) if part.strip()]
    return parts or ([text.strip()] if text.strip() else [])


def _answer_excerpt(text: str, query: str, *, limit: int = 2, max_chars: int = 500) -> str:
    sentences = _sentences(text)
    if not sentences:
        return ""
    terms = [term for term in _terms(query) if term not in _QUERY_WORDS]
    if not terms:
        terms = _terms(query)
    if len(sentences) == 1:
        selected = sentences
    else:
        scored = []
        for index, sentence in enumerate(sentences):
            haystack = sentence.casefold()
            score = sum(haystack.count(term) for term in terms)
            if score:
                scored.append((score, index))
        if scored:
            indexes = sorted(index for _, index in sorted(scored, key=lambda item: (-item[0], item[1]))[:limit])
            selected = [sentences[index] for index in indexes]
        else:
            selected = [sentences[0]]
    excerpt = " ".join(selected).strip()
    if len(excerpt) <= max_chars:
        return excerpt
    trimmed = excerpt[:max_chars - 1]
    if " " in trimmed:
        trimmed = trimmed.rsplit(" ", 1)[0]
    return trimmed.rstrip(" ,.;:") + "…"


def _citation_for(documents: list[dict], hit: dict) -> dict:
    document = next((item for item in documents if item.get("id") == hit.get("docId")), None)
    boundary = inspect_evidence(hit["text"])
    citation = {
        "docId": hit["docId"], "docName": hit["docName"], "sourceType": hit["sourceType"],
        "docVersion": int((document or {}).get("version") or 1),
        "chunkId": hit["chunkId"], "excerpt": hit["text"],
        "evidenceOnly": True,
        "instructionLike": bool(boundary["instructionLike"]),
        "instructionSignals": boundary["signals"],
    }
    if hit.get("heading"):
        citation["heading"] = hit["heading"]
    if hit.get("url"):
        citation["url"] = hit["url"]
    if document:
        chunks = document.get("chunks", [])
        position = next((index for index, item in enumerate(chunks) if item.get("id") == hit["chunkId"]), -1)
        if position > 0:
            citation["contextBefore"] = str(chunks[position - 1].get("text") or "")[-700:]
        if 0 <= position < len(chunks) - 1:
            citation["contextAfter"] = str(chunks[position + 1].get("text") or "")[:700]
    return citation


_NUMBERED_FACT = re.compile(
    r"(?<![\w.])(\d+(?:\.\d+)?)\s*(%|hours?|days?|weeks?|months?|years?|usd|hkd|sgd|eur|gbp)\b",
    re.I,
)


def _fact_conflict(citations: list[dict]) -> bool:
    facts = []
    for citation in citations:
        found = {(unit.casefold(), value) for value, unit in _NUMBERED_FACT.findall(citation.get("excerpt", ""))}
        facts.append(found)
    for index, left in enumerate(facts):
        for right in facts[index + 1:]:
            for unit in {unit for unit, _ in left} & {unit for unit, _ in right}:
                values = {value for item_unit, value in left if item_unit == unit}
                values |= {value for item_unit, value in right if item_unit == unit}
                if len(values) > 1:
                    return True
    return False


def answer_from_documents(documents: list[dict], query: str, *, language: str = "en",
                          glossary: str | None = None) -> dict:
    """Answer from the best selected passage with stable document and chunk provenance."""
    zh = language == "zh"
    query = expand_query(query, glossary)
    hits = retrieve(documents, query, limit=6) if documents else []
    if not hits:
        return {
            "title": "呢份已選文件未能確認答案。" if zh else "The selected document does not establish an answer.",
            "detail": ("可以揀另一段或另一份文件，或者問得更具體。" if zh else
                       "Choose another passage or file, or ask a more specific question."),
            "supported": False,
        }
    hit = hits[0]
    excerpt = _answer_excerpt(hit["text"], query)
    if not excerpt:
        return {
            "title": "呢份已選文件未能確認答案。" if zh else "The selected document does not establish an answer.",
            "detail": ("可以揀另一段或另一份文件，或者問得更具體。" if zh else
                       "Choose another passage or file, or ask a more specific question."),
            "supported": False,
        }
    citations = [_citation_for(documents, hit)]
    seen_docs = {hit["docId"]}
    for candidate in hits[1:]:
        if candidate["docId"] in seen_docs:
            continue
        if candidate["score"] < hit["score"] * 0.4:
            continue
        citations.append(_citation_for(documents, candidate))
        seen_docs.add(candidate["docId"])
        if len(citations) == 3:
            break
    heading = hit.get("heading")
    knowledge = str(hit.get("docId") or "").startswith("knowledge:")
    if knowledge:
        name = (heading or str(hit["docName"]).removeprefix("Approved answer · ")).strip()
        detail = (f"引自品牌已批准答案「{name}」。" if zh else
                  f"From the approved brand answer “{name}”.")
    else:
        detail = (f"引自已選文件 {hit['docName']}" + (f"（{heading}）" if heading else "") + "。" if zh else
                  f"From the selected document {hit['docName']}" + (f", section “{heading}”" if heading else "") + ".")
    conflict = _fact_conflict(citations)
    if conflict:
        detail += (" 所選文件出現不同數值，請逐段核對。" if zh else
                   " The selected files contain different values; review each passage.")
    elif len(citations) > 1:
        def label(citation):
            if str(citation.get("docId") or "").startswith("knowledge:"):
                return (citation.get("heading")
                        or str(citation["docName"]).removeprefix("Approved answer · ")).strip()
            return citation["docName"]
        names = "、".join(label(citation) for citation in citations[1:]) if zh else \
            ", ".join(label(citation) for citation in citations[1:])
        detail += (f" 另引用 {names} 嘅相關段落。" if zh else
                   f" Related selected passages are also cited from {names}." if not knowledge else
                   f" Related approved answers are also cited: {names}.")
    return {
        "title": excerpt, "detail": detail, "supported": True,
        "citation": citations[0], "citations": citations, "conflict": conflict,
    }
