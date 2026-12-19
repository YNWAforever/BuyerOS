"""Canonical thread/draft snapshots for version-bound review approvals."""
from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from .documents import approved_knowledge_documents
from .knowledge_lifecycle import _numeric_conflicts, unconfirmed_terms


GUARDRAIL_RULE_VERSION = "claim-gate-v1"


def fingerprint(value: dict) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(encoded.encode()).hexdigest()


def _plan_citations(thread: dict) -> list[dict]:
    assistant = ((thread.get("plan") or {}).get("assistant") or {})
    answer = assistant.get("document") or {}
    citations = answer.get("citations") or ([answer["citation"]] if answer.get("citation") else [])
    return [{
        "docId": citation.get("docId"),
        "docVersion": int(citation.get("docVersion") or 1),
        "chunkId": citation.get("chunkId"),
        "excerpt": citation.get("excerpt"),
    } for citation in citations]


def _source_map(room: dict, thread: dict) -> dict:
    selected = set(thread.get("sourceIds") or [])
    cited = {str(citation.get("docId")) for citation in _plan_citations(thread)
             if not str(citation.get("docId") or "").startswith("knowledge:")}
    return {document["id"]: document for document in room.get("documents", [])
            if document["id"] in selected | cited}


def _cited_knowledge_map(room: dict, thread: dict) -> dict:
    cited = {str(citation.get("docId")).split(":", 1)[1] for citation in _plan_citations(thread)
             if str(citation.get("docId") or "").startswith("knowledge:")}
    for line in thread.get("log") or []:
        for citation in line.get("citations") or []:
            document_id = str(citation.get("docId") or "")
            if document_id.startswith("knowledge:"):
                cited.add(document_id.split(":", 1)[1])
        citation = line.get("citation")
        if isinstance(citation, dict) and str(citation.get("docId") or "").startswith("knowledge:"):
            cited.add(str(citation["docId"]).split(":", 1)[1])
    return {entry["id"]: entry for entry in room.get("knowledgeEntries", []) if entry["id"] in cited}


def subject_changes(before: tuple[dict, dict] | None, after: tuple[dict, dict] | None) -> list[str]:
    """Describe what changed without retaining draft, source or reason text."""
    if after is None:
        return ["removed"]
    if before is None:
        return ["context"]
    old_thread, old_room = before
    new_thread, new_room = after
    old_working, new_working = old_thread.get("working") or {}, new_thread.get("working") or {}
    changes = []
    if any(old_working.get(key) != new_working.get(key)
           for key in ("subject", "body", "buyerId", "brief", "kind")):
        changes.append("draft")
    if (_source_map(old_room, old_thread) != _source_map(new_room, new_thread)
            or set(old_thread.get("sourceIds") or []) != set(new_thread.get("sourceIds") or [])
            or _cited_knowledge_map(old_room, old_thread) != _cited_knowledge_map(new_room, new_thread)):
        changes.append("source")
    return changes or ["context"]


def thread_subject(thread: dict, room: dict, actor=None) -> dict:
    """Hash current wording, context and source versions so approvals cannot drift."""
    working = thread.get("working")
    documents = {document["id"]: document for document in room.get("documents", [])}
    knowledge_documents = {document["id"]: document for document in approved_knowledge_documents(room.get("knowledgeEntries", []))}
    documents.update(knowledge_documents)
    source_ids = set(thread.get("sourceIds") or [])
    citations = _plan_citations(thread)
    cited_knowledge = {citation["docId"] for citation in citations
                       if str(citation.get("docId") or "").startswith("knowledge:")}
    for line in thread.get("log") or []:
        for citation in line.get("citations") or []:
            document_id = str(citation.get("docId") or "")
            if document_id.startswith("knowledge:"):
                cited_knowledge.add(document_id)
        citation = line.get("citation")
        if isinstance(citation, dict) and str(citation.get("docId") or "").startswith("knowledge:"):
            cited_knowledge.add(str(citation["docId"]))
    reviewable = source_ids <= {document["id"] for document in room.get("documents", [])} and thread.get("blockedBy") != "stale"
    for citation in citations:
        document = documents.get(citation["docId"], {})
        if ((citation["docId"] not in source_ids and citation["docId"] not in knowledge_documents)
                or document.get("version") != citation["docVersion"]
                or not any(chunk["id"] == citation["chunkId"] and chunk["text"] == citation["excerpt"]
                           for chunk in document.get("chunks", []))):
            reviewable = False
    buyers = set(thread.get("selected", [])) | {(working or {}).get("buyerId")}
    snapshot = {
        "brand": room["brand"],
        "buyers": [buyer for buyer in room["manual"] if buyer["id"] in buyers],
        "thread": {key: value for key, value in thread.items() if key != "compose"},
        "sources": {key: documents.get(key) for key in source_ids},
        "knowledge": {key: knowledge_documents.get(key)
                      for key in cited_knowledge & knowledge_documents.keys()},
    }
    copyable = False
    if working and actor:
        from .records import projects_for
        project = next((item for item in projects_for(actor, {"rooms": [room]})
                        if item["brand"]["id"] == room["brand"]["id"]), {})
        buyer = next((item for item in [*project.get("buyers", []), *room["manual"]]
                      if item["id"] == working["buyerId"]), {})
        reviewable = bool(reviewable and buyer.get("eligibility") == "accepted"
                          and not buyer.get("unclassified") and buyer.get("version") == working.get("buyerVersion")
                          and (not working.get("sourceVersion")
                               or working["sourceVersion"] == project.get("source", {}).get("version"))
                          and working["subject"].strip() and working["body"].strip())
        copyable = reviewable
    return {
        "kind": "draft" if working else "thread", "id": (working or thread)["id"],
        "version": working["version"] if working else None,
        "hash": fingerprint(snapshot), "reviewable": reviewable, "copyable": copyable,
    }


def threads_in_archive(archive: dict | None) -> dict[str, tuple[dict, dict]]:
    result = {}
    for room in (archive or {}).get("rooms", []):
        for thread in room.get("threads", []):
            result[thread["id"]] = (thread, room)
    return result


def _guardrail_issue(code: str, message: str, *, term: str | None = None, source_id: str | None = None,
                     source_name: str | None = None, values: list[str] | None = None,
                     category: str = "acknowledgeable", remediation: str = "edit_draft") -> dict:
    payload = {
        "code": code, "term": (term or "").casefold(), "sourceId": source_id,
        "sourceName": source_name, "values": sorted(values or []),
        "category": category, "remediation": remediation,
    }
    return {
        "id": fingerprint(payload)[:24], "code": code, "message": message,
        "term": term, "sourceId": source_id, "sourceName": source_name,
        "values": sorted(values or []),
        "category": category, "remediation": remediation,
    }


def draft_guardrails(thread: dict, room: dict, *, today: str | None = None) -> dict:
    """Deterministic claim, numeric and source-freshness gate for the current draft."""
    working = thread.get("working")
    if not isinstance(working, dict):
        return {"ruleVersion": GUARDRAIL_RULE_VERSION, "issues": [], "blockingIssueIds": []}
    brand = room.get("brand") or {}
    text = f"{working.get('subject', '')}\n{working.get('body', '')}"
    current = today or date.today().isoformat()
    issues: list[dict] = []
    seen: set[str] = set()

    def add(issue: dict) -> None:
        if issue["id"] in seen or len(issues) >= 24:
            return
        seen.add(issue["id"])
        issues.append(issue)

    approved_claims = str(brand.get("approvedClaims") or "")
    for phrase in re.split(r"[\n,，;；]+", brand.get("bannedPhrases") or ""):
        clean = phrase.strip()
        if clean and clean.casefold() in text.casefold():
            add(_guardrail_issue("banned_phrase", f"Banned phrase: {clean}", term=clean,
                                 remediation="edit_draft"))
    for term in unconfirmed_terms(text, approved_claims):
        add(_guardrail_issue("unconfirmed_claim", f"Unconfirmed claim: {term}", term=term,
                             remediation="verify_claim"))

    documents = {document["id"]: document for document in room.get("documents", [])}
    knowledge_documents = {
        document["id"]: document
        for document in approved_knowledge_documents(room.get("knowledgeEntries", []), today=current)
    }
    all_documents = {**documents, **knowledge_documents}
    citations = _plan_citations(thread)
    source_ids = list(dict.fromkeys([*(thread.get("sourceIds") or []),
                                     *(citation["docId"] for citation in citations if citation.get("docId"))]))
    sources = [
        {"kind": "draft", "id": working.get("id") or "draft", "name": "Draft", "text": text},
        {"kind": "claim", "id": "brand-claims", "name": "Approved claims",
         "text": approved_claims},
    ]
    for source_id in source_ids:
        document = all_documents.get(source_id)
        if document is None:
            continue
        sources.append({
            "kind": "knowledge" if source_id.startswith("knowledge:") else "document",
            "id": source_id, "name": document.get("name") or source_id,
            "text": "\n".join(str(chunk.get("text") or "") for chunk in document.get("chunks", [])),
        })
    for conflict in _numeric_conflicts(sources, draft_only=True):
        draft_side, other = conflict["sources"]
        add(_guardrail_issue(
            "numeric_conflict",
            f"Numeric conflict: {conflict['sharedTerm']} ({conflict['unit']}) "
            f"{draft_side['values']} vs {other['name']} {other['values']}",
            term=conflict["sharedTerm"], source_id=other["id"], source_name=other["name"],
            values=[*draft_side["values"], *other["values"]],
            remediation="reconcile_numbers",
        ))

    if thread.get("blockedBy") == "stale":
        add(_guardrail_issue("stale_source", "The selected source changed. Ask again before approving.",
                             category="structural", remediation="refresh_answer"))
    for source_id in thread.get("sourceIds") or []:
        document = documents.get(source_id)
        if document is None:
            add(_guardrail_issue("source_missing", "A selected source is no longer available.",
                                 source_id=source_id, category="structural", remediation="select_source"))
            continue
        review_by = document.get("reviewBy")
        if isinstance(review_by, str) and review_by and review_by < current:
            add(_guardrail_issue(
                "expired_source",
                f"Expired source: {document.get('name')} (review by {review_by})",
                source_id=source_id, source_name=document.get("name"),
                remediation="renew_source",
            ))
    knowledge_by_id = {entry["id"]: entry for entry in room.get("knowledgeEntries", [])}
    for citation in citations:
        doc_id = citation.get("docId")
        if not isinstance(doc_id, str):
            continue
        document = all_documents.get(doc_id)
        if doc_id.startswith("knowledge:"):
            entry = knowledge_by_id.get(doc_id.split(":", 1)[1])
            if entry is None or entry.get("status") != "approved":
                add(_guardrail_issue("stale_source", "A cited source changed. Ask again before approving.",
                                     source_id=doc_id, source_name=(entry or {}).get("title"),
                                     category="structural", remediation="refresh_answer"))
                continue
            if entry.get("reviewBy") and entry["reviewBy"] < current:
                add(_guardrail_issue(
                    "expired_source",
                    f"Expired knowledge: {entry.get('title')} (review by {entry['reviewBy']})",
                    source_id=doc_id, source_name=entry.get("title"),
                    remediation="renew_source",
                ))
                continue
        if (document is None or citation["docVersion"] != document.get("version", 1)
                or (doc_id not in knowledge_documents and doc_id not in (thread.get("sourceIds") or []))
                or not any(chunk["id"] == citation["chunkId"] and chunk["text"] == citation["excerpt"]
                           for chunk in document["chunks"])):
            add(_guardrail_issue("stale_source", "A cited source changed. Ask again before approving.",
                                 source_id=doc_id, source_name=(document or {}).get("name"),
                                 category="structural", remediation="refresh_answer"))
            continue
        review_by = document.get("reviewBy")
        if isinstance(review_by, str) and review_by and review_by < current:
            add(_guardrail_issue(
                "expired_source",
                f"Expired source: {document.get('name')} (review by {review_by})",
                source_id=doc_id, source_name=document.get("name"),
                remediation="renew_source",
            ))
    return {
        "ruleVersion": GUARDRAIL_RULE_VERSION,
        "issues": issues,
        "blockingIssueIds": sorted(issue["id"] for issue in issues),
    }


def valid_acknowledgement(row: dict | None, subject: dict, guardrails: dict) -> dict | None:
    ack = row.get("claim_ack") if isinstance(row, dict) else None
    if not isinstance(ack, dict):
        return None
    if (ack.get("subjectHash") != subject["hash"] or ack.get("ruleVersion") != guardrails["ruleVersion"]
            or sorted(ack.get("issueIds") or []) != guardrails["blockingIssueIds"]
            or not ack.get("acknowledgedBy") or not ack.get("acknowledgedAt")
            or not str(ack.get("reason") or "").strip()):
        return None
    return ack


def guardrail_history(activity: list[dict], subject: dict, guardrails: dict) -> list[dict]:
    """Explain prior owner overrides and why they no longer cover the current subject."""
    result = []
    for event in activity:
        action = event.get("action")
        meta = event.get("metadata") if isinstance(event.get("metadata"), dict) else {}
        if action == "thread.claim_acknowledged":
            issue_ids = meta.get("issueIds") if isinstance(meta.get("issueIds"), list) else []
            current = bool(
                meta.get("subjectHash") == subject["hash"]
                and meta.get("ruleVersion") == guardrails["ruleVersion"]
                and sorted(issue_ids) == guardrails["blockingIssueIds"]
            )
            result.append({
                "kind": "acknowledged", "at": event.get("createdAt"), "actor": event.get("actor"),
                "ruleVersion": meta.get("ruleVersion"), "issueCount": meta.get("issueCount", len(issue_ids)),
                "issueCodes": meta.get("issueCodes") if isinstance(meta.get("issueCodes"), list) else [],
                "current": current,
            })
        elif action in {"thread.claim_ack_invalidated", "thread.approval_revoked"}:
            result.append({
                "kind": "invalidated", "at": event.get("createdAt"), "actor": event.get("actor"),
                "reason": meta.get("reason") or action,
                "ruleVersion": meta.get("ruleVersion"),
                "issueCount": meta.get("issueCount"),
                "issueCodes": meta.get("issueCodes") if isinstance(meta.get("issueCodes"), list) else [],
                "changes": meta.get("changes") if isinstance(meta.get("changes"), list) else [],
            })
    return result[:12]


def review_warnings(thread: dict, room: dict, guardrails: dict | None = None) -> list[dict]:
    """Deterministic reviewer warnings derived from the draft guardrail gate."""
    working = thread.get("working")
    if not isinstance(working, dict):
        return []
    warnings = [{"code": issue["code"], "message": issue["message"]}
                for issue in (guardrails or draft_guardrails(thread, room))["issues"]]
    brand = room.get("brand") or {}
    seen = {(item["code"], item["message"]) for item in warnings}

    def warn(code: str, message: str) -> None:
        if (code, message) not in seen and len(warnings) < 24:
            seen.add((code, message))
            warnings.append({"code": code, "message": message})

    glossary: dict[str, str] = {}
    for line in (brand.get("glossary") or "").splitlines():
        parts = re.split(r"[=＝]", line, maxsplit=1)
        if len(parts) != 2:
            continue
        left, right = parts[0].strip(), parts[1].strip()
        if not left or not right:
            continue
        if left in glossary and glossary[left].casefold() != right.casefold():
            warn("glossary_conflict", f"Conflicting glossary mapping for {left}")
        glossary[left] = right
    return warnings
