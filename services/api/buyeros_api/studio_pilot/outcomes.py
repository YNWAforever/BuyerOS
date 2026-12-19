"""Approval-to-outcome traces. Associations only; no draft or source text."""
from __future__ import annotations

from datetime import datetime, timezone

from .opportunities import _current


def _when(value) -> float:
    if isinstance(value, datetime):
        return value.timestamp()
    text = str(value or "").replace("Z", "+00:00")
    if len(text) == 10:
        text += "T00:00:00+00:00"
    try:
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp()
    except ValueError:
        return 0.0


def _iso(value):
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat()
    return value


def empty_trace(thread_id: str) -> dict:
    return {
        "threadId": thread_id,
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "associationOnly": True,
        "minimumOutcomeSample": 3,
        "approval": None,
        "events": [],
        "summary": {"simulatedOutreach": 0, "buyerReplies": 0, "outcomesLogged": 0,
                    "meetingsCaptured": 0, "deals": []},
    }


def build_approval_trace(thread: dict, room: dict, certificate: dict, digest: str,
                         review_version: int, audit_events: list[dict], *,
                         currently_valid: bool = False) -> dict:
    """Build a metadata-only trace for one immutable approval certificate."""
    thread_id = thread.get("id") if isinstance(thread, dict) else None
    thread_title = thread.get("title") if isinstance(thread, dict) else None
    payload = certificate
    approved_at = payload.get("approvedAt")
    approved_day = str(approved_at or "")[:10]
    history: list[dict] = []
    review_states: list[dict] = []
    issue_codes: list[str] = []
    for event in audit_events:
        action = event.get("action")
        meta = event.get("metadata") if isinstance(event.get("metadata"), dict) else {}
        at = _iso(event.get("created_at"))
        actor = event.get("actor")
        if action == "thread.review":
            state = meta.get("reviewState")
            if state in {"in_review", "changes_requested"}:
                review_states.append({
                    "kind": "review_state", "at": at, "actor": actor, "state": state,
                    "requestedApproval": bool(meta.get("requestedApproval")),
                    "pendingSecondApproval": bool(meta.get("pendingSecondApproval")),
                })
        elif action == "thread.claim_acknowledged":
            codes = [str(code) for code in (meta.get("issueCodes") or [])]
            if (meta.get("subjectHash") == payload.get("subjectHash")
                    and meta.get("ruleVersion") == payload.get("guardrailRuleVersion")):
                issue_codes = codes
            history.append({
                "kind": "owner_acknowledgement", "at": at, "actor": actor,
                "ruleVersion": meta.get("ruleVersion"), "issueCodes": codes,
                "issueCount": meta.get("issueCount", len(codes)),
            })
        elif action == "thread.claim_ack_invalidated":
            history.append({
                "kind": "acknowledgement_invalidated", "at": at, "actor": actor,
                "reason": meta.get("reason"),
                "changes": meta.get("changes") if isinstance(meta.get("changes"), list) else [],
                "issueCodes": meta.get("issueCodes") if isinstance(meta.get("issueCodes"), list) else [],
            })
        elif action == "thread.approval_revoked":
            history.append({
                "kind": "approval_revoked", "at": at, "actor": actor,
                "reason": meta.get("reason"),
            })
    history = review_states[-8:] + history
    history.sort(key=lambda item: (_when(item.get("at")), {
        "review_state": 0, "owner_acknowledgement": 1, "acknowledgement_invalidated": 2,
        "approval_revoked": 3, "approval": 4,
    }.get(item["kind"], 0)))

    document_names = {document["id"]: document.get("name") or document["id"]
                      for document in room.get("documents", [])}
    knowledge_entries = {entry["id"]: entry for entry in room.get("knowledgeEntries", [])}
    sources = []
    for source in payload.get("sources") or []:
        source_id = source.get("id")
        sources.append({
            "id": source_id,
            "name": document_names.get(source_id, source_id),
            "version": source.get("version"),
            "sha256": source.get("sha256"),
            "available": source_id in document_names,
        })
    for source in payload.get("knowledgeSources") or []:
        source_id = source.get("id")
        entry_id = str(source_id or "").split(":", 1)[1] if str(source_id or "").startswith("knowledge:") else ""
        entry = knowledge_entries.get(entry_id)
        title = (entry or {}).get("title")
        sources.append({
            "id": source_id,
            "name": ("Approved answer · " + title) if title else source_id,
            "version": source.get("version"),
            "sha256": source.get("sha256"),
            "available": entry is not None,
        })

    followups = room.get("followups") or []
    deals = {deal["id"]: deal for deal in room.get("opportunities") or []}
    simulations = sorted(
        [record for record in followups
         if record.get("simulation") is True and record.get("result") == "sent"
         and record.get("approvalDigest") == digest],
        key=lambda record: _when(record.get("date")),
    )
    events: list[dict] = [{"kind": "approval", "at": approved_at,
                           "actor": payload.get("approvedByName"), "digest": digest,
                           "reviewVersion": review_version}]
    events.extend(history)
    simulation_ids = {record["id"] for record in simulations}
    for record in simulations:
        deal = deals.get(record.get("dealId"))
        events.append({
            "kind": "simulated_outreach", "at": _iso(record.get("date")),
            "dealId": record.get("dealId"), "dealName": deal.get("name") if deal else None,
            "followupId": record.get("id"), "channel": record.get("channel") or "email",
            "touch": record.get("touch"), "stage": record.get("stage"),
            "draftVersion": record.get("draftVersion"), "approvalDigest": digest,
        })
    mailbox_replies = 0
    for item in room.get("mailboxItems") or []:
        if item.get("state") != "recorded" or item.get("outreachId") not in simulation_ids:
            continue
        sim = next((record for record in simulations if record["id"] == item["outreachId"]), {})
        deal = deals.get(sim.get("dealId"))
        mailbox_replies += 1
        events.append({
            "kind": "buyer_reply", "at": _iso(item.get("receivedAt")),
            "dealId": sim.get("dealId"), "dealName": deal.get("name") if deal else None,
            "senderName": item.get("senderName"), "subject": item.get("subject"),
            "outreachId": item.get("outreachId"), "source": "mailbox",
        })
    reply_outcomes = 0
    handled: set[str] = set()
    for sim in simulations:
        for record in followups:
            if record.get("replyToOutreachId") == sim["id"]:
                handled.add(record["id"])
                if record.get("status") == "done" and record.get("result") not in (None, "sent", "no_response"):
                    reply_outcomes += 1
                    deal = deals.get(record.get("dealId"))
                    events.append({
                        "kind": "outcome", "at": _iso(record.get("date")),
                        "dealId": record.get("dealId"), "dealName": deal.get("name") if deal else None,
                        "result": record.get("result"), "stage": record.get("stage"),
                        "outcomeReason": record.get("outcomeReason"),
                        "channel": record.get("channel"), "touch": record.get("touch"),
                        "replyToOutreachId": sim["id"], "source": "outreach_reply",
                    })
    outcomes_logged = 0
    seen_outcomes = set(handled)
    for record in followups:
        if record["id"] in seen_outcomes or record["id"] in simulation_ids:
            continue
        if record.get("status") != "done" or not record.get("result"):
            continue
        related = [sim for sim in simulations
                   if sim.get("dealId") == record.get("dealId")
                   and _when(record.get("date")) >= _when(sim.get("date"))]
        if not related:
            continue
        seen_outcomes.add(record["id"])
        outcomes_logged += 1
        deal = deals.get(record.get("dealId"))
        events.append({
            "kind": "outcome", "at": _iso(record.get("date")),
            "dealId": record.get("dealId"), "dealName": deal.get("name") if deal else None,
            "result": record.get("result"), "stage": record.get("stage"),
            "outcomeReason": record.get("outcomeReason"),
            "channel": record.get("channel"), "touch": record.get("touch"),
            "source": "followup",
        })

    linked_deals = list(dict.fromkeys(record.get("dealId") for record in simulations
                                      if record.get("dealId")))
    buyer_ids = {deals[deal_id]["buyerId"] for deal_id in linked_deals
                 if deal_id in deals and deals[deal_id].get("buyerId")}
    meetings = []
    seen_meetings = set()
    for note in room.get("buyerNotes") or []:
        if note.get("buyerId") not in buyer_ids or not approved_day:
            continue
        if str(note.get("date") or "")[:10] < approved_day:
            continue
        key = (note.get("buyerId"), note.get("date"), tuple(note.get("topics") or []), bool(note.get("done")))
        if key in seen_meetings:
            continue
        seen_meetings.add(key)
        meetings.append({
            "kind": "meeting", "at": _iso(note.get("date")), "buyerId": note.get("buyerId"),
            "topics": list(note.get("topics") or []), "done": bool(note.get("done")),
        })
    events.extend(meetings)

    deal_summaries = []
    for deal_id in linked_deals:
        deal = deals.get(deal_id)
        current = _current(deal) if deal else None
        stage = current.get("stage") if current else None
        if current and approved_day and str(current.get("date") or "")[:10] >= approved_day:
            events.append({
                "kind": "opportunity_stage", "at": _iso(current.get("date")),
                "dealId": deal_id, "dealName": deal.get("name") if deal else None,
                "stage": stage,
            })
        deal_summaries.append({
            "dealId": deal_id, "dealName": deal.get("name") if deal else deal_id,
            "stage": stage, "stageUpdatedAt": _iso(current.get("date")) if current else None,
            "simulatedOutreach": sum(1 for record in simulations if record.get("dealId") == deal_id),
            "outcomesLogged": sum(1 for event in events
                                  if event.get("kind") == "outcome" and event.get("dealId") == deal_id),
        })
    order = {"review_state": 0, "owner_acknowledgement": 1, "acknowledgement_invalidated": 2,
             "approval_revoked": 3, "approval": 4, "simulated_outreach": 5, "buyer_reply": 6,
             "outcome": 7, "meeting": 8, "opportunity_stage": 9}
    events.sort(key=lambda item: (_when(item.get("at")), order.get(item["kind"], 10)))
    acknowledgement = payload.get("claimAcknowledgement")
    return {
        "threadId": payload.get("threadId") or thread_id,
        "threadTitle": thread_title,
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "associationOnly": True,
        "minimumOutcomeSample": 3,
        "approval": {
            "digest": digest, "reviewVersion": review_version,
            "subjectKind": payload.get("subjectKind"), "subjectId": payload.get("subjectId"),
            "subjectVersion": payload.get("subjectVersion"), "subjectHash": payload.get("subjectHash"),
            "wordingHash": payload.get("wordingHash"), "approvedAt": approved_at,
            "approvedByName": payload.get("approvedByName"), "authorId": payload.get("authorId"),
            "approvalPolicy": payload.get("approvalPolicy"),
            "requireSecondApproval": bool(payload.get("requireSecondApproval")),
            "currentlyValid": bool(currently_valid), "signatures": payload.get("signatures") or [],
            "guardrailRuleVersion": payload.get("guardrailRuleVersion"),
            "issueIds": payload.get("guardrailIssueIds") or [], "issueCodes": issue_codes,
            "acknowledgement": acknowledgement if isinstance(acknowledgement, dict) else None,
            "sources": sources,
        },
        "events": events[-80:],
        "summary": {
            "simulatedOutreach": len(simulations),
            "buyerReplies": mailbox_replies + reply_outcomes,
            "outcomesLogged": outcomes_logged + reply_outcomes,
            "meetingsCaptured": len(meetings),
            "deals": deal_summaries,
        },
    }
