"""Deterministic knowledge lifecycle, source-change and claim guardrails."""
from __future__ import annotations

from datetime import date, timedelta
import re
from .documents import approved_knowledge_documents


REVIEW_WINDOW_DAYS = 14
NUMBERED_FACT = re.compile(
    r"(?<![\w.])(\d+(?:\.\d+)?)\s*(%|(?:hours?|days?|weeks?|months?|years?|usd|hkd|sgd|eur|gbp)\b)",
    re.I,
)
CLAIM_TERM = re.compile(
    r"(?<!\w)(?:(?:guarantee\w*|warrant\w*|certif\w*|organic|in stock|lowest price|"
    r"discount|free delivery|lead[ -]time|award[ -]winning|proven|best[- ]in[- ]class|"
    r"risk[- ]free|leading)\b|100%)|百分之百|保證|認證|有機|現貨|有貨|最低價|折扣|免運費|交貨期|獲獎",
    re.I,
)
WORD = re.compile(r"[a-z]{4,}|[\u4e00-\u9fff]{2,}", re.I)
STOP_WORDS = {
    "that", "this", "with", "from", "have", "will", "your", "their", "they", "them",
    "were", "been", "into", "about", "which", "when", "where", "what", "more", "most",
    "than", "then", "also", "over", "within", "under", "between", "after", "before",
    "should", "would", "could", "there", "these", "those", "each", "only", "just",
    "一般", "以及", "或者", "我們", "你們", "他們", "可以", "包括", "服務",
}


def _parse_date(value) -> date | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _snippet(text: str, term: str, limit: int = 160) -> str:
    clean = re.sub(r"\s+", " ", text or "").strip()
    if len(clean) <= limit:
        return clean
    position = clean.casefold().find(term.casefold())
    start = max(0, position - 50) if position >= 0 else 0
    end = min(len(clean), start + limit)
    return (("…" if start else "") + clean[start:end].strip() + ("…" if end < len(clean) else ""))


def _sentences(text: str) -> list[str]:
    return [part.strip() for part in re.split(r"\.(?!\d)|[!?。！？\n;；]+", text or "") if part.strip()]


def unconfirmed_terms(text: str, approved_claims: str):
    def normalized(statement: str) -> str:
        return " ".join(statement.casefold().split())

    approved = {normalized(statement) for statement in _sentences(approved_claims)}
    for statement in _sentences(text):
        if normalized(statement) not in approved:
            for match in CLAIM_TERM.finditer(statement):
                yield match.group(0)


def _sources(room: dict, brand: dict) -> list[dict]:
    result = []
    claims = str(brand.get("approvedClaims") or "").strip()
    if claims:
        result.append({"kind": "claim", "id": "brand-claims", "name": "Approved claims", "text": claims})
    for document in room.get("documents", []):
        for chunk in document.get("chunks", []):
            result.append({
                "kind": "document", "id": f"{document['id']}:{chunk.get('id', '')}",
                "name": document.get("name") or document["id"],
                "text": str(chunk.get("text") or ""),
            })
    for entry in room.get("knowledgeEntries", []):
        if entry.get("status") == "approved" and not entry.get("sensitive"):
            result.append({
                "kind": "knowledge", "id": entry["id"],
                "name": entry.get("title") or entry["id"],
                "text": str(entry.get("body") or ""),
            })
    return result


def _numeric_conflicts(sources: list[dict], *, draft_only: bool = False) -> list[dict]:
    conflicts = []
    seen = set()
    prepared = []
    for source in sources:
        for sentence in _sentences(source["text"]):
            facts = {(unit.casefold(), value) for value, unit in NUMBERED_FACT.findall(sentence)}
            if not facts:
                continue
            tokens = {token.casefold() for token in WORD.findall(sentence)} - STOP_WORDS
            prepared.append((source, facts, tokens, sentence))
    for left_index, (left, left_facts, left_tokens, left_sentence) in enumerate(prepared):
        if draft_only and left["kind"] != "draft":
            continue
        for right, right_facts, right_tokens, right_sentence in prepared[left_index + 1:]:
            if (left["kind"], left["id"]) == (right["kind"], right["id"]):
                continue
            shared = sorted(left_tokens & right_tokens)
            if not shared:
                continue
            for unit in sorted({unit for unit, _ in left_facts} & {unit for unit, _ in right_facts}):
                left_values = sorted({value for item_unit, value in left_facts if item_unit == unit})
                right_values = sorted({value for item_unit, value in right_facts if item_unit == unit})
                if left_values == right_values:
                    continue
                key = (unit, shared[0], tuple(sorted(left_values)), tuple(sorted(right_values)),
                       left["id"], right["id"])
                if key in seen:
                    continue
                seen.add(key)
                conflicts.append({
                    "unit": unit,
                    "values": sorted(set(left_values) | set(right_values)),
                    "sharedTerm": shared[0],
                    "sources": [
                        {"kind": left["kind"], "id": left["id"], "name": left["name"],
                         "values": left_values, "excerpt": _snippet(left_sentence, shared[0])},
                        {"kind": right["kind"], "id": right["id"], "name": right["name"],
                         "values": right_values, "excerpt": _snippet(right_sentence, shared[0])},
                    ],
                })
                if len(conflicts) >= 20:
                    return conflicts
    return conflicts


def knowledge_lifecycle(room: dict | None, brand: dict, *, today: str | None = None) -> dict:
    room = room or {}
    current_text = today or date.today().isoformat()
    current = _parse_date(current_text) or date.today()
    horizon = (current + timedelta(days=REVIEW_WINDOW_DAYS)).isoformat()
    documents = room.get("documents", [])
    knowledge = room.get("knowledgeEntries", [])
    stale_documents = []
    due_documents = []
    missing_document_review = []
    for document in documents:
        item = {"id": document["id"], "name": document.get("name") or document["id"],
                "reviewBy": document.get("reviewBy"), "owner": document.get("owner")}
        review_by = document.get("reviewBy")
        if not review_by:
            missing_document_review.append(item)
        elif review_by < current_text:
            stale_documents.append(item)
        elif review_by <= horizon:
            due_documents.append(item)
    stale_knowledge = []
    due_knowledge = []
    pending_review = []
    expired_knowledge = []
    missing_knowledge_review = []
    for entry in knowledge:
        item = {"id": entry["id"], "title": entry.get("title") or entry["id"],
                "reviewBy": entry.get("reviewBy"), "status": entry.get("status"),
                "version": entry.get("version", 1)}
        if entry.get("status") == "in_review":
            pending_review.append(item)
        elif entry.get("status") == "expired":
            expired_knowledge.append(item)
        if entry.get("status") == "approved":
            review_by = entry.get("reviewBy")
            if not review_by:
                missing_knowledge_review.append(item)
            elif review_by < current_text:
                stale_knowledge.append(item)
            elif review_by <= horizon:
                due_knowledge.append(item)
    current_documents = {document["id"]: document for document in documents}
    current_documents.update({item["id"]: item for item in approved_knowledge_documents(knowledge, today=current_text)})
    source_changes = []
    seen_changes = set()
    for thread in room.get("threads", []):
        citations = []
        for line in thread.get("log", []):
            citations.extend(line.get("citations") or [])
            if isinstance(line.get("citation"), dict):
                citations.append(line["citation"])
        plan_answer = (((thread.get("plan") or {}).get("assistant") or {}).get("document") or {})
        citations.extend(plan_answer.get("citations") or [])
        if isinstance(plan_answer.get("citation"), dict):
            citations.append(plan_answer["citation"])
        for citation in citations:
            doc_id = citation.get("docId")
            if not isinstance(doc_id, str):
                continue
            key = (thread.get("id"), doc_id)
            if key in seen_changes:
                continue
            current_document = current_documents.get(doc_id)
            cited_version = int(citation.get("docVersion") or 1)
            if current_document is None:
                seen_changes.add(key)
                source_changes.append({
                    "threadId": thread.get("id"), "threadTitle": thread.get("title") or "Chat",
                    "docId": doc_id, "docName": citation.get("docName") or doc_id,
                    "citedVersion": cited_version, "currentVersion": None, "state": "removed",
                })
            elif cited_version != int(current_document.get("version") or 1):
                seen_changes.add(key)
                source_changes.append({
                    "threadId": thread.get("id"), "threadTitle": thread.get("title") or "Chat",
                    "docId": doc_id, "docName": current_document.get("name") or doc_id,
                    "citedVersion": cited_version,
                    "currentVersion": int(current_document.get("version") or 1), "state": "updated",
                })
    approved_claims = str(brand.get("approvedClaims") or "").casefold()
    banned = [phrase.strip() for phrase in re.split(r"[\n,，;；]+", brand.get("bannedPhrases") or "")
              if len(phrase.strip()) >= 2]
    claim_conflicts = []
    seen_conflicts = set()
    for source in _sources(room, brand):
        if source["kind"] == "claim":
            continue
        text = source["text"]
        for phrase in banned:
            if phrase.casefold() in text.casefold():
                key = ("banned_phrase", source["id"], phrase.casefold())
                if key not in seen_conflicts:
                    seen_conflicts.add(key)
                    claim_conflicts.append({
                        "kind": "banned_phrase", "term": phrase, "sourceKind": source["kind"],
                        "sourceId": source["id"], "sourceName": source["name"],
                        "excerpt": _snippet(text, phrase),
                    })
        for term in unconfirmed_terms(text, approved_claims):
            key = ("unapproved_claim", source["id"], term.casefold())
            if key in seen_conflicts:
                continue
            seen_conflicts.add(key)
            claim_conflicts.append({
                "kind": "unapproved_claim", "term": term, "sourceKind": source["kind"],
                "sourceId": source["id"], "sourceName": source["name"],
                "excerpt": _snippet(text, term),
            })
            if len(claim_conflicts) >= 50:
                break
        if len(claim_conflicts) >= 50:
            break
    numeric_conflicts = _numeric_conflicts(_sources(room, brand))
    counts = {
        "staleDocuments": len(stale_documents),
        "dueSoonDocuments": len(due_documents),
        "missingReviewDocuments": len(missing_document_review),
        "staleKnowledge": len(stale_knowledge),
        "dueSoonKnowledge": len(due_knowledge),
        "pendingReview": len(pending_review),
        "expiredKnowledge": len(expired_knowledge),
        "missingReviewKnowledge": len(missing_knowledge_review),
        "sourceChanges": len(source_changes),
        "claimConflicts": len(claim_conflicts),
        "numericConflicts": len(numeric_conflicts),
    }
    counts["totalAlerts"] = (counts["staleDocuments"] + counts["dueSoonDocuments"]
                             + counts["staleKnowledge"] + counts["pendingReview"]
                             + counts["expiredKnowledge"] + counts["sourceChanges"]
                             + counts["claimConflicts"] + counts["numericConflicts"])
    return {
        "today": current_text,
        "reviewWindowDays": REVIEW_WINDOW_DAYS,
        "staleDocuments": stale_documents,
        "dueSoonDocuments": due_documents,
        "missingReviewDocuments": missing_document_review[:20],
        "staleKnowledge": stale_knowledge,
        "dueSoonKnowledge": due_knowledge,
        "pendingKnowledgeReview": pending_review,
        "expiredKnowledge": expired_knowledge,
        "missingReviewKnowledge": missing_knowledge_review[:50],
        "sourceChanges": source_changes[:50],
        "claimConflicts": claim_conflicts,
        "numericConflicts": numeric_conflicts,
        "counts": counts,
    }
