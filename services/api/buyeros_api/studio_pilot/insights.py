"""Workspace analytics and per-brand knowledge health computed from visible state."""
from __future__ import annotations
from datetime import date
import re

from .collaboration import fingerprint
from .playbooks import STAGES, default_stage_gaps, default_stages
from .knowledge_lifecycle import knowledge_lifecycle
from .samples import DEMO_BUYER_ID, is_sample_buyer


OUTCOME_REASONS = ("budget", "timing", "fit", "scope", "price", "competitor", "approval", "other")


_KNOWLEDGE_HINTS = (
    ("profile", r"\babout\b|\bcompany\b|\bbackground\b|\bcertif\w*|\bexperience\b|公司|背景|認證|經驗|簡介"),
    ("offer", r"\bscope\b|\bdeliver\w*|\bservice\w*|\bprocess\b|\btimeline\b|範圍|交付|服務|流程|時間"),
    ("proof", r"\bcase stud\w*|\bproof\b|\bresult\w*|\btestimonial\w*|\bevidence\b|案例|成效|證明|見證"),
    ("objection", r"\bopposition\b|\bobjection\w*|\bconcern\w*|\bcompetitor\w*|\bprice\w*|\brisk\w*|異議|疑慮|競爭|價格|風險"),
    ("template", r"\bemail\b|\bproposal\b|\bwrite\b|\bwording\b|電郵|提案|撰寫|字句"),
)


def _document_citations(thread: dict) -> list[dict]:
    citations = []
    for line in thread.get("log", []):
        citations.extend(line.get("citations") or [])
    answer = ((thread.get("plan") or {}).get("assistant") or {}).get("document") or {}
    citations.extend(answer.get("citations") or ([answer["citation"]] if answer.get("citation") else []))
    return citations


def _current_stage(deal: dict) -> str | None:
    stack = []
    for event in deal.get("events", []):
        if event.get("kind") == "undo":
            if stack:
                stack.pop()
        else:
            stack.append(event)
    return next((event.get("stage") for event in reversed(stack) if event.get("kind") == "update"), None)


def _current_update(deal: dict) -> dict | None:
    stack = []
    for event in deal.get("events", []):
        if event.get("kind") == "undo":
            if stack:
                stack.pop()
        else:
            stack.append(event)
    return next((event for event in reversed(stack) if event.get("kind") == "update"), None)


def _latest_outcomes(followups: list[dict]) -> dict[str, str]:
    outcomes = {}
    for record in followups:
        if record.get("status") == "done" and record.get("result"):
            outcomes[record["dealId"]] = record["result"]
    return outcomes


def _stage_for_record(deal: dict | None, record: dict) -> str | None:
    if record.get("stage") in STAGES:
        return record["stage"]
    if deal:
        for event in deal.get("events", []):
            if event.get("id") == record.get("eventId") and event.get("kind") == "update":
                if event.get("stage") in STAGES:
                    return event["stage"]
        return _current_stage(deal)
    return None


def _empty_outcome_bucket() -> dict:
    return {"outreach": 0, "responses": 0, "replied": 0, "samples": 0, "quotes": 0,
            "won": 0, "lost": 0, "replyRate": 0, "eligible": False}


def _add_outcome(bucket: dict, result: str) -> None:
    if result in {"sent", "no_response"}:
        bucket["outreach"] += 1
        return
    bucket["responses"] += 1
    if result == "replied":
        bucket["replied"] += 1
    elif result == "sample_requested":
        bucket["samples"] += 1
    elif result == "quotation_requested":
        bucket["quotes"] += 1
    elif result == "won":
        bucket["won"] += 1
    elif result == "lost":
        bucket["lost"] += 1


def _finish_outcome_bucket(bucket: dict, *, sample_key: str = "outreach") -> dict:
    sample = bucket.get(sample_key, 0)
    bucket["replyRate"] = round(100 * bucket["responses"] / sample) if sample else 0
    bucket["eligible"] = sample >= 3
    return bucket


def _outcome_learning(opportunities: list[dict], followups: list[dict], history: list[dict]) -> dict:
    deals = {deal["id"]: deal for deal in opportunities if isinstance(deal.get("id"), str)}
    stages = {stage: _empty_outcome_bucket() for stage in STAGES}
    stage_deals = {stage: set() for stage in STAGES}
    touches = {str(touch): _empty_outcome_bucket() for touch in range(1, 5)}
    reasons = {reason: {"reason": reason, "won": 0, "lost": 0, "replied": 0,
                        "total": 0, "eligible": False}
               for reason in OUTCOME_REASONS}
    versions: dict[int | None, dict] = {}
    for item in history:
        if not isinstance(item, dict) or not isinstance(item.get("version"), int):
            continue
        versions[item["version"]] = {
            "version": item["version"], "name": item.get("name"),
            "opportunities": 0, "outreach": 0, "responses": 0,
            "replied": 0, "samples": 0, "quotes": 0, "won": 0, "lost": 0,
            "touches": {str(touch): _empty_outcome_bucket() for touch in range(1, 5)},
        }
    for deal in opportunities:
        key = deal.get("playbookVersion") if isinstance(deal.get("playbookVersion"), int) else None
        bucket = versions.get(key)
        if bucket is None:
            bucket = versions[key] = {
                "version": key, "name": None, "opportunities": 0, "outreach": 0,
                "responses": 0, "replied": 0, "samples": 0, "quotes": 0, "won": 0, "lost": 0,
                "touches": {str(touch): _empty_outcome_bucket() for touch in range(1, 5)},
            }
        bucket["opportunities"] += 1

    outreach_count: dict[str, int] = {}
    last_touch: dict[str, str] = {}
    touch_lookup: dict[str, str] = {}
    for record in followups:
        if record.get("status") != "done" or not record.get("result"):
            continue
        deal_id = record.get("dealId")
        deal = deals.get(deal_id)
        result = record["result"]
        stage = _stage_for_record(deal, record)
        linked = touch_lookup.get(record.get("replyToOutreachId"))
        if result in {"sent", "no_response"} and record.get("channel") == "email":
            outreach_count[deal_id] = outreach_count.get(deal_id, 0) + 1
            explicit = record.get("touch")
            touch = str(explicit if isinstance(explicit, int) and 1 <= explicit <= 4
                        else min(outreach_count[deal_id], 4))
            last_touch[deal_id] = touch
            touch_lookup[record["id"]] = touch
        else:
            explicit = record.get("touch")
            touch = str(explicit if isinstance(explicit, int) and 1 <= explicit <= 4
                        else linked or last_touch.get(deal_id) or 0)
            if touch != "0":
                touch_lookup[record["id"]] = touch
        if stage:
            _add_outcome(stages[stage], result)
            if result in {"sent", "no_response"} and record.get("channel") == "email":
                stage_deals[stage].add(deal_id)
        version_key = deal.get("playbookVersion") if deal and isinstance(deal.get("playbookVersion"), int) else None
        version_bucket = versions.get(version_key)
        if version_bucket is not None:
            _add_outcome(version_bucket, result)
        if touch != "0":
            _add_outcome(touches[touch], result)
            if version_bucket is not None:
                _add_outcome(version_bucket["touches"][touch], result)
        reason = record.get("outcomeReason")
        if reason in reasons and result in {"replied", "sample_requested", "quotation_requested", "won", "lost"}:
            entry = reasons[reason]
            entry["total"] += 1
            if result == "won":
                entry["won"] += 1
            elif result == "lost":
                entry["lost"] += 1
            elif result == "replied":
                entry["replied"] += 1
    stage_rows = []
    for stage in STAGES:
        bucket = _finish_outcome_bucket(stages[stage])
        stage_rows.append({"stage": stage, **bucket, "opportunities": len(stage_deals[stage])})
    touch_rows = []
    for touch in range(1, 5):
        bucket = _finish_outcome_bucket(touches[str(touch)])
        touch_rows.append({"touch": touch, **bucket})
    reason_rows = []
    for reason in OUTCOME_REASONS:
        entry = reasons[reason]
        entry["eligible"] = entry["total"] >= 3
        if entry["total"]:
            reason_rows.append(entry)
    reason_rows.sort(key=lambda item: (-item["total"], item["reason"]))
    version_rows = []
    for key, item in sorted(versions.items(), key=lambda pair: (pair[0] is None, -(pair[0] or 0))):
        touch_rows_version = []
        for touch in range(1, 5):
            touch_rows_version.append({"touch": touch,
                                       **_finish_outcome_bucket(item["touches"][str(touch)])})
        version_rows.append({
            "version": item["version"], "name": item["name"], "opportunities": item["opportunities"],
            "outreach": item["outreach"], "responses": item["responses"],
            "touches": touch_rows_version,
            "eligible": item["opportunities"] >= 3 and item["outreach"] >= 3,
        })
    recommendations = _learning_recommendations(stage_rows, touch_rows, reason_rows)
    return {
        "minimumSample": 3, "associationOnly": True,
        "stages": stage_rows, "touches": touch_rows, "reasons": reason_rows,
        "versions": version_rows, "recommendations": recommendations,
        "blockedBySample": not recommendations,
    }


def _learning_recommendations(stage_rows: list[dict], touch_rows: list[dict], reason_rows: list[dict]) -> list[dict]:
    recommendations: list[dict] = []
    eligible_stages = [row for row in stage_rows if row["eligible"]]
    strong_stages = [row for row in eligible_stages if row["responses"] > 0]
    if strong_stages:
        best = max(strong_stages, key=lambda row: (row["replyRate"], row["responses"],
                                                   -STAGES.index(row["stage"])))
        recommendations.append({
            "kind": "stage", "key": best["stage"], "sample": best["outreach"],
            "responses": best["responses"], "rate": best["replyRate"], "direction": "strength",
        })
    silent = next((row for row in eligible_stages if row["responses"] == 0), None)
    if silent:
        recommendations.append({
            "kind": "stage", "key": silent["stage"], "sample": silent["outreach"],
            "responses": 0, "rate": 0, "direction": "gap",
        })
    eligible_touches = [row for row in touch_rows if row["eligible"]]
    if eligible_touches:
        best = max(eligible_touches, key=lambda row: (row["replyRate"], row["responses"], -row["touch"]))
        recommendations.append({
            "kind": "touch", "key": str(best["touch"]), "sample": best["outreach"],
            "responses": best["responses"], "rate": best["replyRate"], "direction": "strength",
        })
        weak = min(eligible_touches, key=lambda row: (row["replyRate"], -row["outreach"], row["touch"]))
        if weak["touch"] != best["touch"] and weak["replyRate"] < best["replyRate"]:
            recommendations.append({
                "kind": "touch", "key": str(weak["touch"]), "sample": weak["outreach"],
                "responses": weak["responses"], "rate": weak["replyRate"], "direction": "gap",
            })
    for row in [item for item in reason_rows if item["eligible"]][:2]:
        gap = row["lost"] >= row["won"]
        count = row["lost"] if gap else row["won"]
        recommendations.append({
            "kind": "reason", "key": row["reason"], "sample": row["total"],
            "responses": count, "rate": round(100 * count / row["total"]) if row["total"] else 0,
            "direction": "gap" if gap else "strength",
        })
    return recommendations[:5]


REPLY_SIGNAL_ROLES = {
    "pricing": "objection", "expensive": "objection", "moq": "objection",
    "oversize": "objection", "negative": "objection", "samples": "proof",
    "positive": "proof", "sizes": "offer", "scope": "offer", "timeline": "offer",
    "budget": "offer", "meeting": "offer", "proposal": "template", "interest": "profile",
}


def _question_role(question: str) -> str:
    return next((key for key, pattern in _KNOWLEDGE_HINTS if re.search(pattern, question, re.I)), "general")


def _verified_approvals(approvals: list[dict] | None, brand: dict) -> list[dict]:
    result = []
    brand_id = brand.get("id")
    for item in approvals or []:
        if not isinstance(item, dict):
            continue
        certificate = item.get("certificate")
        if not isinstance(certificate, dict):
            continue
        digest = str(item.get("digest") or "")
        if not digest or (brand_id and certificate.get("brandId") not in (None, brand_id)):
            continue
        try:
            if fingerprint(certificate) != digest:
                continue
        except (TypeError, ValueError):
            continue
        thread_id = item.get("threadId") or certificate.get("threadId")
        if not isinstance(thread_id, str) or not thread_id:
            continue
        result.append({
            "threadId": thread_id, "digest": digest,
            "reviewVersion": item.get("reviewVersion"), "certificate": certificate,
        })
    return result


def _buyer_note_rows(room: dict) -> list[tuple[str, str]]:
    rows = []
    seen = set()
    notes = []
    for note in room.get("buyerNotes") or []:
        if isinstance(note, dict):
            notes.append(note)
    for thread in room.get("threads") or []:
        if not isinstance(thread, dict):
            continue
        if isinstance(thread.get("meeting"), dict):
            notes.append(thread["meeting"])
        previous = thread.get("previousMeetings")
        if isinstance(previous, dict):
            notes.extend(note for note in previous.values() if isinstance(note, dict))
        elif isinstance(previous, list):
            notes.extend(note for note in previous if isinstance(note, dict))
    for note in notes:
        buyer_id = note.get("buyerId")
        day = str(note.get("date") or "")[:10]
        if not isinstance(buyer_id, str) or not buyer_id or not day:
            continue
        key = (buyer_id, day, tuple(str(topic) for topic in note.get("topics") or []),
               bool(note.get("done")))
        if key in seen:
            continue
        seen.add(key)
        rows.append((buyer_id, day))
    return rows


def _knowledge_effectiveness(room: dict, brand: dict, today: str | None = None,
                             approvals: list[dict] | None = None) -> dict:
    """Associate answer usage with outreach and outcomes bound to immutable approvals."""
    current = today or date.today().isoformat()
    entries = [entry for entry in room.get("knowledgeEntries", [])
               if isinstance(entry, dict) and isinstance(entry.get("id"), str)]
    active = [entry for entry in entries
              if entry.get("status") == "approved"
              and (not entry.get("reviewBy") or entry["reviewBy"] >= current)]
    active_by_id = {entry["id"]: entry for entry in active}
    deals = {deal["id"]: deal for deal in room.get("opportunities", [])
             if isinstance(deal, dict) and isinstance(deal.get("id"), str)}
    followups = [record for record in room.get("followups", []) if isinstance(record, dict)]
    threads = [thread for thread in room.get("threads", []) if isinstance(thread, dict)]
    by_document = {f"knowledge:{entry['id']}": entry for entry in active}
    stats = {
        entry["id"]: {
            "threads": set(), "citations": 0, "versions": set(),
            "certificates": set(), "outreach": set(), "deals": set(),
            "buyer_days": {},
        } for entry in active
    }

    for thread_index, thread in enumerate(threads):
        seen = set()
        citations = []
        for citation in _document_citations(thread):
            if not isinstance(citation, dict):
                continue
            document_id = str(citation.get("docId") or "")
            if document_id not in by_document:
                continue
            identity = (document_id, str(citation.get("chunkId") or ""),
                        int(citation.get("docVersion") or 1))
            if identity in seen:
                continue
            seen.add(identity)
            citations.append(citation)
        if not citations:
            continue
        thread_key = thread.get("id") if isinstance(thread.get("id"), str) else f"_{thread_index}"
        for citation in citations:
            entry = by_document[citation["docId"]]
            stats_row = stats[entry["id"]]
            stats_row["threads"].add(thread_key)
            stats_row["citations"] += 1
            stats_row["versions"].add(int(citation.get("docVersion") or 1))

    verified = _verified_approvals(approvals, brand)
    simulations_by_digest: dict[str, list[dict]] = {}
    for record in followups:
        if (record.get("simulation") is True and record.get("result") == "sent"
                and isinstance(record.get("approvalDigest"), str)):
            simulations_by_digest.setdefault(record["approvalDigest"], []).append(record)
    source_hashes = {
        entry["id"]: fingerprint({
            "id": entry["id"], "title": entry.get("title"),
            "body": entry.get("body"), "version": entry.get("version"),
        }) for entry in active
    }
    for approval in verified:
        certificate = approval["certificate"]
        digest = approval["digest"]
        thread_id = approval["threadId"]
        approved_day = str(certificate.get("approvedAt") or "")[:10]
        linked_sources = []
        for source in certificate.get("knowledgeSources") or []:
            if not isinstance(source, dict):
                continue
            document_id = str(source.get("id") or "")
            if not document_id.startswith("knowledge:"):
                continue
            entry_id = document_id.split(":", 1)[1]
            entry = active_by_id.get(entry_id)
            if entry is None:
                continue
            if int(source.get("version") or 1) != int(entry.get("version") or 1):
                continue
            if source.get("sha256") != source_hashes[entry_id]:
                continue
            linked_sources.append(entry_id)
        if not linked_sources:
            continue
        bound = [record for record in simulations_by_digest.get(digest, [])
                 if not record.get("threadId") or record.get("threadId") == thread_id]
        for entry_id in dict.fromkeys(linked_sources):
            row = stats[entry_id]
            row["certificates"].add(digest)
            for record in bound:
                record_id = record.get("id")
                if not isinstance(record_id, str) or not record_id:
                    continue
                row["outreach"].add(record_id)
                deal = deals.get(record.get("dealId"))
                if deal is None:
                    continue
                row["deals"].add(deal["id"])
                buyer_id = deal.get("buyerId")
                if isinstance(buyer_id, str) and buyer_id and approved_day:
                    row["buyer_days"].setdefault(buyer_id, set()).add(approved_day)

    note_rows = _buyer_note_rows(room)
    answers = []
    for entry in active:
        stats_row = stats[entry["id"]]
        linked_deals = stats_row["deals"]
        outreach_ids = stats_row["outreach"]
        bound_sims = [record for record in followups if record.get("id") in outreach_ids]
        related = []
        seen_outcomes = set()
        for record in followups:
            record_id = record.get("id")
            if (isinstance(record_id, str) and record.get("status") == "done"
                    and record.get("result") not in (None, "sent", "no_response")
                    and record.get("replyToOutreachId") in outreach_ids
                    and record_id not in seen_outcomes):
                seen_outcomes.add(record_id)
                related.append(record)
        for record in followups:
            record_id = record.get("id")
            result = record.get("result")
            if (not isinstance(record_id, str) or record_id in seen_outcomes
                    or record_id in outreach_ids or record.get("simulation") is True):
                continue
            if record.get("status") != "done" or not result or result in {"sent", "no_response"}:
                continue
            deal_id = record.get("dealId")
            if deal_id not in linked_deals:
                continue
            record_date = str(record.get("date") or "")
            if not any(sim.get("dealId") == deal_id
                       and str(sim.get("date") or "") <= record_date for sim in bound_sims):
                continue
            seen_outcomes.add(record_id)
            related.append(record)
        won = sum(
            1 for deal_id in linked_deals
            if deal_id in deals and (
                _current_stage(deals[deal_id]) == "won"
                or any(record.get("dealId") == deal_id and record.get("result") == "won"
                       for record in related))
        )
        lost = sum(
            1 for deal_id in linked_deals
            if deal_id in deals and (
                _current_stage(deals[deal_id]) == "lost"
                or any(record.get("dealId") == deal_id and record.get("result") == "lost"
                       for record in related))
        )
        meetings = sum(
            1 for buyer_id, day in note_rows
            if stats_row["buyer_days"].get(buyer_id)
            and any(day >= approved for approved in stats_row["buyer_days"][buyer_id])
        )
        answers.append({
            "knowledgeId": entry["id"], "title": entry.get("title") or entry["id"],
            "role": entry.get("role") or "general", "language": entry.get("language"),
            "version": entry.get("version", 1),
            "threadCount": len(stats_row["threads"]),
            "citationCount": stats_row["citations"],
            "citedVersions": sorted(stats_row["versions"]),
            "approvalCertificateCount": len(stats_row["certificates"]),
            "linkedOpportunities": len(linked_deals),
            "outreach": len(outreach_ids),
            "responses": len(related),
            "won": won, "lost": lost,
            "meetings": meetings,
            "outcomeEligible": len(linked_deals) >= 3 and len(outreach_ids) >= 3,
        })
    answers.sort(key=lambda row: (-row["threadCount"], -row["citationCount"],
                                  row["title"].casefold(), row["knowledgeId"]))
    frequently_cited = [row for row in answers if row["threadCount"] > 0][:5]
    unused = [{"knowledgeId": row["knowledgeId"], "title": row["title"], "role": row["role"],
               "language": row["language"], "version": row["version"]}
              for row in answers if row["threadCount"] == 0]

    return {
        "minimumSample": 3, "associationOnly": True, "evidenceBasis": "approval_certificates",
        "answers": answers,
        "frequentlyCited": frequently_cited,
        "unused": unused[:20],
        **_knowledge_gap_counts(threads, active),
        "coverage": {
            "activeAnswers": len(active),
            "citedAnswers": sum(1 for row in answers if row["threadCount"] > 0),
            "unusedAnswers": len(unused),
            "totalCitations": sum(row["citationCount"] for row in answers),
            "outcomeEligibleAnswers": sum(1 for row in answers if row["outcomeEligible"]),
            "approvalCertifiedAnswers": sum(1 for row in answers if row["approvalCertificateCount"] > 0),
            "approvalLinkedOutreach": sum(row["outreach"] for row in answers),
        },
    }


def _knowledge_gap_counts(threads, active):
    unanswered: dict[tuple[str, str, str], dict] = {}
    for thread in threads:
        assistant = ((thread.get("plan") or {}).get("assistant") or {})
        answer = assistant.get("document") or {}
        language_blocked = (thread.get("blockedBy") == "language"
                            or assistant.get("blockedBy") == "language")
        unsupported = isinstance(answer, dict) and answer.get("supported") is False
        if not unsupported and not language_blocked:
            continue
        question = next((str(line.get("text") or "").strip()
                         for line in reversed(thread.get("log") or [])
                         if isinstance(line, dict) and line.get("by") == "user"), "")
        if not question:
            continue
        role = _question_role(question)
        language = None
        if language_blocked:
            brief_language = ((thread.get("brief") or {}).get("language")
                              or (((thread.get("plan") or {}).get("brief") or {}).get("language")))
            language = str(brief_language) if brief_language in {"en", "zh"} else None
        kind = "language_unavailable" if language_blocked else "unsupported"
        key = (kind, role, language or "")
        row = unanswered.setdefault(key, {
            "kind": kind, "role": role, "language": language, "count": 0,
        })
        row["count"] += 1
    unanswered_rows = sorted(
        unanswered.values(),
        key=lambda item: (-item["count"], item["kind"], item["role"], item["language"] or ""),
    )[:10]
    unanswered_rows = [{**row, "eligible": row["count"] >= 2} for row in unanswered_rows]

    signal_counts: dict[str, int] = {}
    for thread in threads:
        reply = ((thread.get("plan") or {}).get("assistant") or {}).get("reply") or {}
        signals = reply.get("signals") if isinstance(reply, dict) else None
        if not isinstance(signals, list):
            continue
        for signal in dict.fromkeys(str(item) for item in signals if isinstance(item, str)):
            if signal not in REPLY_SIGNAL_ROLES:
                continue
            signal_counts[signal] = signal_counts.get(signal, 0) + 1
    active_roles = {entry.get("role") or "general" for entry in active}
    buyer_reply_signals = []
    for signal, count in sorted(signal_counts.items(), key=lambda item: (-item[1], item[0])):
        role = REPLY_SIGNAL_ROLES[signal]
        buyer_reply_signals.append({
            "signal": signal, "count": count, "role": role,
            "covered": role in active_roles, "eligible": count >= 2,
        })
    buyer_reply_gaps = [row for row in buyer_reply_signals if not row["covered"]][:8]

    knowledge_gaps = []
    for row in unanswered_rows:
        if not row["eligible"]:
            continue
        topic = row["role"] if row["kind"] == "unsupported" else f"{row['role']}:{row['language'] or 'unknown'}"
        knowledge_gaps.append({
            "source": "language_unavailable" if row["kind"] == "language_unavailable" else "unsupported_answer",
            "topic": topic, "language": row["language"], "count": row["count"],
            "role": row["role"], "eligible": True,
        })
    for row in buyer_reply_gaps:
        if row["count"] < 2:
            continue
        knowledge_gaps.append({
            "source": "buyer_reply_signal", "topic": row["signal"], "language": None,
            "count": row["count"], "role": row["role"], "eligible": row["eligible"],
        })
    knowledge_gaps.sort(key=lambda item: (-item["count"], item["source"], item["topic"]))
    return {
        "unansweredCategories": unanswered_rows,
        "buyerReplySignals": buyer_reply_signals[:12],
        "buyerReplyGaps": buyer_reply_gaps,
        "knowledgeGaps": knowledge_gaps[:10],
    }


def learning_proposals(room, today=None):
    if not room.get("enabled"):
        return []
    current = today or date.today().isoformat()
    brand = room["brand"]
    config = brand.get("playbookConfig") or {}
    base = config.get("base") or brand.get("playbook") or "wholesale"
    version = config.get("version")
    entries = room.get("knowledgeEntries") or []
    active = [entry for entry in entries if entry["status"] == "approved"
              and (not entry.get("reviewBy") or entry["reviewBy"] >= current)]
    pending = [entry for entry in entries if entry.get("status") in {"draft", "in_review"}
               and not entry.get("retiredAt")]
    proposals = []

    def add(evidence, revision):
        key = "learning-" + fingerprint({"brand": brand["id"], "evidence": evidence, "revision": revision})[:32]
        proposals.append({"key": key, "evidence": evidence})

    for gap in _knowledge_gap_counts(room.get("threads", []), active)["knowledgeGaps"]:
        role, language = gap["role"], gap["language"]
        if any(entry.get("role") == role and (language is None or entry.get("language") == language)
               for entry in pending):
            continue
        coverage = [entry for entry in active if entry["role"] == role]
        localized = [entry for entry in coverage if entry.get("language") == language]
        if language and localized:
            continue
        siblings = [entry for entry in coverage if entry.get("language") and entry["language"] != language]
        source = siblings[0] if language and len(siblings) == 1 else None
        if source and source.get("variantGroupId") and any(
            entry.get("variantGroupId") == source["variantGroupId"]
            and entry.get("language") == language for entry in entries
        ):
            source = None
        evidence = {
            "source": gap["source"], "topic": gap["topic"] if gap["source"] == "buyer_reply_signal" else role,
            "count": gap["count"], "role": role,
            "currentAnswers": len(localized if language else coverage), "base": base,
        }
        if version is not None:
            evidence["playbookVersion"] = version
        if language:
            evidence["language"] = language
        if source:
            evidence.update(sourceId=source["id"], sourceVersion=source["version"])
        add(evidence, sorted((entry["id"], entry["version"]) for entry in coverage))

    deals = [deal for deal in room.get("opportunities", []) if deal.get("playbookVersion") == version]
    deal_ids = {deal["id"] for deal in deals}
    followups = [record for record in room.get("followups", []) if record["dealId"] in deal_ids]
    if followups and not room.get("playbookProposal"):
        learning = _outcome_learning(deals, followups, [])
        visible_stages = set(config.get("visibleStages") or default_stages(base))
        for stage in learning["stages"]:
            name = stage["stage"]
            gaps = config.get("stageGaps", {}).get(name, default_stage_gaps(base, name))
            if name not in visible_stages or name in {"won", "lost"} or not gaps:
                continue
            if stage["eligible"] and stage["responses"] == 0:
                evidence = {
                    "source": "outcome_stage", "topic": name, "count": stage["outreach"],
                    "opportunities": stage.get("opportunities", 0),
                    "responses": stage["responses"], "gap": gaps[0], "base": base,
                }
                if version is not None:
                    evidence["playbookVersion"] = version
                add(evidence, None)
    return proposals


def brand_insights(room: dict | None, brand: dict, buyer_count: int, *,
                   approvals: list[dict] | None = None) -> dict:
    room = room or {}
    sample_buyer_ids = {DEMO_BUYER_ID} | {
        buyer["id"] for buyer in room.get("manual", [])
        if isinstance(buyer, dict) and is_sample_buyer(buyer) and isinstance(buyer.get("id"), str)
    }
    sample_deal_ids = {
        deal["id"] for deal in room.get("opportunities", [])
        if isinstance(deal, dict) and deal.get("buyerId") in sample_buyer_ids
    }
    opportunities = [
        deal for deal in room.get("opportunities", [])
        if isinstance(deal, dict) and deal.get("id") not in sample_deal_ids
    ]
    followups = [
        record for record in room.get("followups", [])
        if isinstance(record, dict) and record.get("dealId") not in sample_deal_ids
    ]
    threads = room.get("threads", [])
    documents = room.get("documents", [])
    citations = [citation for thread in threads for citation in _document_citations(thread)]
    cited_ids = {citation.get("docId") for citation in citations if citation.get("docId")}
    uncited = [document["name"] for document in documents if document.get("id") not in cited_ids]
    roles: dict[str, int] = {}
    uncited_by_role: dict[str, int] = {}
    for document in documents:
        role = document.get("role") or "general"
        roles[role] = roles.get(role, 0) + 1
        if document.get("id") not in cited_ids:
            uncited_by_role[role] = uncited_by_role.get(role, 0) + 1
    recommended = {
        "services": ["profile", "offer", "proof", "objection", "template"],
        "partnership": ["profile", "offer", "proof", "template"],
        "agency": ["profile", "offer", "proof", "objection", "template"],
        "saas": ["profile", "offer", "proof", "objection", "template"],
    }.get(brand.get("playbook"), ["profile", "offer", "proof", "objection"])
    unanswered_by_role: dict[str, int] = {}
    for thread in threads:
        answer = (((thread.get("plan") or {}).get("assistant") or {}).get("document") or {})
        if answer.get("supported") is False:
            question = next((str(line.get("text") or "") for line in reversed(thread.get("log", []))
                             if line.get("by") == "user"), "")
            role = _question_role(question)
            unanswered_by_role[role] = unanswered_by_role.get(role, 0) + 1
        reply = (((thread.get("plan") or {}).get("assistant") or {}).get("reply") or {})
        for signal in reply.get("signals") or []:
            if signal in {"pricing", "expensive", "moq", "oversize"}:
                unanswered_by_role["objection"] = unanswered_by_role.get("objection", 0) + 1
    knowledge_gaps = []
    for role, count in sorted(unanswered_by_role.items(), key=lambda item: (-item[1], item[0])):
        total = roles.get(role, 0)
        state = "missing_role" if total == 0 else "uncited_role" if uncited_by_role.get(role, 0) == total else "content_gap"
        knowledge_gaps.append({"role": role, "count": count, "state": state})
    today = date.today().isoformat()
    due_reviews = [{"name": document["name"], "owner": document.get("owner"), "reviewBy": document["reviewBy"]}
                   for document in documents if document.get("reviewBy") and document["reviewBy"] <= today]
    lifecycle = knowledge_lifecycle(room, brand, today=today)
    revisioned = sum(1 for document in documents if int(document.get("version", 1)) > 1)
    conflicts = sum(
        1 for thread in threads
        if (((thread.get("plan") or {}).get("assistant") or {}).get("document") or {}).get("conflict")
    )
    pending_sources = sum(
        1 for thread in threads
        if thread.get("awaitingSource")
        or (thread.get("stage") == "document"
            and not ((((thread.get("plan") or {}).get("assistant") or {}).get("document") or {}).get("supported")))
    )
    profile = bool((brand.get("name") or "").strip() and (brand.get("market") or "").strip()
                   and (brand.get("positioning") or "").strip())
    products = any(item.strip() for item in (brand.get("product") or "").split("|"))
    criteria = bool((brand.get("criteria") or "").strip())
    voice = bool((brand.get("tone") or "").strip() and (brand.get("approvedClaims") or "").strip())
    glossary = bool((brand.get("glossary") or "").strip())
    document_ready = bool(documents)
    have_buyers = buyer_count > 0
    steps = [
        {"key": "profile", "done": profile},
        {"key": "products", "done": products},
        {"key": "criteria", "done": criteria},
        {"key": "voice", "done": voice},
        {"key": "glossary", "done": glossary},
        {"key": "documents", "done": document_ready},
        {"key": "buyers", "done": have_buyers},
    ]
    score = round(100 * sum(1 for step in steps if step["done"]) / len(steps))
    outcomes = _latest_outcomes(followups)
    outreach_logged = len(outcomes)
    buyer_replies = sum(1 for result in outcomes.values() if result not in {"sent", "no_response"})
    simulated_outreach = sum(1 for record in followups if record.get("simulation") and record.get("result") == "sent")
    simulated_ids = {record["id"] for record in followups if record.get("simulation") and record.get("result") == "sent"}
    attributed_replies = sum(
        1 for record in followups
        if record.get("replyToOutreachId") in simulated_ids and record.get("status") == "done"
        and record.get("result") not in (None, "sent", "no_response")
    )
    topic_samples: dict[str, dict[str, int]] = {}
    for deal in opportunities:
        update = _current_update(deal) or {}
        result = outcomes.get(deal.get("id"))
        for topic in dict.fromkeys(update.get("topics") or []):
            stats = topic_samples.setdefault(topic, {"sample": 0, "replies": 0})
            stats["sample"] += 1
            if result and result not in {"sent", "no_response"}:
                stats["replies"] += 1
    learning_topics = [{
        "topic": topic, "sample": stats["sample"], "replies": stats["replies"],
        "replyRate": round(100 * stats["replies"] / stats["sample"]) if stats["sample"] else 0,
        "eligible": stats["sample"] >= 3,
    } for topic, stats in sorted(topic_samples.items(),
                                 key=lambda item: (item[1]["sample"] < 3, -item[1]["replies"], item[0]))]
    won = sum(
        1 for deal in opportunities
        if _current_stage(deal) == "won" or outcomes.get(deal.get("id")) == "won"
    )
    active_config = brand.get("playbookConfig") or {}
    active_version = active_config.get("version") if isinstance(active_config, dict) else None
    history = room.get("playbookHistory") or []
    buckets: dict[int | None, dict] = {}
    for item in history:
        if not isinstance(item, dict) or not isinstance(item.get("version"), int):
            continue
        buckets[item["version"]] = {
            "version": item["version"], "name": item.get("name"),
            "base": item.get("base") or brand.get("playbook") or "wholesale",
            "active": item["version"] == active_version,
            "opportunities": 0, "outreach": 0, "responses": 0,
            "samples": 0, "quotes": 0, "won": 0, "replyRate": 0, "eligible": False,
        }
    for deal in opportunities:
        version = deal.get("playbookVersion")
        key = int(version) if isinstance(version, int) else None
        if key not in buckets:
            buckets[key] = {
                "version": key, "name": None,
                "base": brand.get("playbook") or "wholesale",
                "active": key == active_version,
                "opportunities": 0, "outreach": 0, "responses": 0,
                "samples": 0, "quotes": 0, "won": 0, "replyRate": 0, "eligible": False,
            }
        stats = buckets[key]
        stats["opportunities"] += 1
        result = outcomes.get(deal.get("id"))
        if result:
            stats["outreach"] += 1
            if result not in {"sent", "no_response"}:
                stats["responses"] += 1
            if result == "sample_requested":
                stats["samples"] += 1
            if result == "quotation_requested":
                stats["quotes"] += 1
        if _current_stage(deal) == "won" or result == "won":
            stats["won"] += 1
    playbook_versions = []
    for stats in buckets.values():
        stats["replyRate"] = round(100 * stats["responses"] / stats["outreach"]) if stats["outreach"] else 0
        stats["eligible"] = stats["opportunities"] >= 3 and stats["outreach"] >= 3
        playbook_versions.append(stats)
    playbook_versions.sort(key=lambda item: (item["version"] is None, -(item["version"] or 0)))
    outcome_learning = _outcome_learning(opportunities, followups, history)
    metrics = {
        "threads": len(threads),
        "drafts": len(room.get("drafts", [])),
        "shortlists": len(room.get("saved", [])),
        "opportunities": len(opportunities),
        "won": won,
        "outreachLogged": outreach_logged,
        "buyerReplies": buyer_replies,
        "replyRate": round(100 * buyer_replies / outreach_logged) if outreach_logged else 0,
        "meetings": len(room.get("buyerNotes", [])),
        "citations": len(citations),
        "simulatedOutreach": simulated_outreach,
        "attributedSimulationReplies": attributed_replies,
        "outcomeLearning": {"minimumSample": 3, "associationOnly": True,
                            "topics": learning_topics, **outcome_learning},
    }
    scorecard = {
        "setupCompletion": score,
        "firstValueEvidence": bool(citations),
        "readyDrafts": sum(1 for thread in threads if thread.get("working")),
        "knowledgeGaps": len(knowledge_gaps),
        "uncitedDocuments": len(uncited),
        "simulatedOutreach": simulated_outreach,
        "attributedReplies": attributed_replies,
        "replyRate": metrics["replyRate"],
        "overdueDocuments": len(due_reviews),
    }
    warnings = []
    if not profile:
        warnings.append("missing_profile")
    if not documents:
        warnings.append("no_documents")
    elif uncited:
        warnings.append("uncited_documents")
    if revisioned:
        warnings.append("revisioned_documents")
    if pending_sources:
        warnings.append("pending_source_questions")
    if conflicts:
        warnings.append("source_conflicts")
    if documents and any(role not in roles for role in recommended):
        warnings.append("missing_knowledge_roles")
    if due_reviews:
        warnings.append("documents_due_review")
    if lifecycle["counts"]["staleDocuments"] or lifecycle["counts"]["staleKnowledge"]:
        warnings.append("knowledge_review_overdue")
    if lifecycle["counts"]["dueSoonDocuments"] or lifecycle["counts"]["dueSoonKnowledge"]:
        warnings.append("knowledge_review_due_soon")
    if lifecycle["counts"]["pendingReview"]:
        warnings.append("knowledge_pending_review")
    if lifecycle["counts"]["sourceChanges"]:
        warnings.append("source_changed_in_chat")
    if lifecycle["counts"]["claimConflicts"]:
        warnings.append("claim_guardrail")
    if lifecycle["counts"]["numericConflicts"]:
        warnings.append("numeric_conflict")
    if not have_buyers:
        warnings.append("no_buyers")
    return {
        "brandId": brand.get("id"),
        "score": score,
        "steps": steps,
        "documents": {
            "total": len(documents),
            "uncited": uncited[:10],
            "revisioned": revisioned,
            "conflicts": conflicts,
            "pendingSourceQuestions": pending_sources,
            "roles": roles,
            "recommendedRoles": recommended,
            "uncitedByRole": uncited_by_role,
            "knowledgeGaps": knowledge_gaps,
            "dueReview": due_reviews[:10],
            "lifecycle": lifecycle,
        },
        "metrics": metrics,
        "scorecard": scorecard,
        "warnings": warnings,
        "playbookImpact": {
            "minimumSample": 3,
            "associationOnly": True,
            "versions": playbook_versions,
        },
        "knowledgeEffectiveness": _knowledge_effectiveness(room, brand, today=today, approvals=approvals),
        "learningProposals": learning_proposals(room, today=today),
    }
