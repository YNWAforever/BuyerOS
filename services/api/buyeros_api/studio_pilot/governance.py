"""Current review authority and historical approval evidence."""
from fastapi import HTTPException
from psycopg.types.json import Jsonb

from .collaboration import draft_guardrails, fingerprint, valid_acknowledgement


def policy(brand):
    return {
        "approvalPolicy": brand.get("approvalPolicy") or "author_allowed",
        "requireSecondApproval": bool(brand.get("requireSecondApproval")),
    }


def wording_hash(draft):
    return fingerprint({key: draft[key] for key in ("buyerId", "brandId", "subject", "body")})


def context_hash(thread, room):
    draft = thread.get("working") or {}
    assistant = (thread.get("plan") or {}).get("assistant") or {}
    opportunity = (assistant.get("opportunity") or {}).get("dealId")
    if not opportunity and thread.get("lastDealEvent"):
        opportunity = next((deal["id"] for deal in room.get("opportunities", [])
                            if deal["buyerId"] == draft.get("buyerId")
                            and any(event["id"] == thread["lastDealEvent"] for event in deal["events"])), None)
    return fingerprint({"brandId": room["brand"]["id"], "buyerId": draft.get("buyerId"),
                        "kind": draft.get("kind", "intro"), "opportunity": opportunity})


def clear_signatures(conn, workspace_id, thread_id):
    conn.execute(
        "DELETE FROM studio_pilot.thread_approval_signatures WHERE workspace_id = %s AND thread_id = %s",
        (workspace_id, thread_id),
    )


def signers(conn, workspace_id, thread_id, subject, room):
    from .collaboration import thread_subject, threads_in_archive
    from .domain import read_view
    from .store import Actor

    rows = conn.execute(
        """SELECT s.actor_id::text AS actor_id, a.name, s.created_at, a.policy
           FROM studio_pilot.thread_approval_signatures s
           JOIN studio_pilot.actors a ON a.id = s.actor_id
           JOIN studio_pilot.workspace_members m ON m.workspace_id = s.workspace_id AND m.actor_id = s.actor_id
           WHERE s.workspace_id = %s AND s.thread_id = %s AND s.subject_hash = %s
             AND m.active AND m.role IN ('owner', 'editor') AND a.role = 'operator'
           ORDER BY s.created_at, s.actor_id""",
        (workspace_id, thread_id, subject["hash"]),
    ).fetchall()
    result = []
    for row in rows:
        if row["policy"]:
            reviewer = Actor(row["actor_id"], row["name"], "operator", row["policy"])
            try:
                visible = threads_in_archive(read_view(reviewer, {"rooms": [room], "current": room["brand"]["id"]}))
            except HTTPException:
                continue
            if thread_id not in visible:
                continue
            binding = thread_subject(*visible[thread_id], reviewer)
            if not binding["reviewable"] or binding["hash"] != subject["hash"]:
                continue
        result.append({"actorId": row["actor_id"], "actorName": row["name"], "createdAt": row["created_at"].isoformat()})
    return result


def record_approval(conn, actor, thread, room, subject, version, approved_at, signatures, author_id,
                    *, guardrails=None, claim_ack=None):
    draft = thread.get("working") or {}
    wording = {key: draft[key] for key in ("subject", "body", "version")} if draft else {}
    guardrails = guardrails or draft_guardrails(thread, room)
    claim_ack = claim_ack if isinstance(claim_ack, dict) else None
    acknowledgement = None
    if claim_ack is not None:
        acknowledgement = {key: claim_ack.get(key) for key in (
            "subjectHash", "ruleVersion", "issueIds", "acknowledgedBy",
            "acknowledgedByName", "acknowledgedAt", "reason",
        )}
    knowledge_entries = {entry["id"]: entry for entry in room.get("knowledgeEntries", [])}
    knowledge_sources = []
    citations = []
    answer = (((thread.get("plan") or {}).get("assistant") or {}).get("document") or {})
    citations.extend(answer.get("citations") or ([answer["citation"]] if answer.get("citation") else []))
    for line in thread.get("log") or []:
        if not isinstance(line, dict):
            continue
        citations.extend(line.get("citations") or [])
        if isinstance(line.get("citation"), dict):
            citations.append(line["citation"])
    seen_knowledge = set()
    for citation in citations:
        if not isinstance(citation, dict):
            continue
        document_id = str(citation.get("docId") or "")
        if not document_id.startswith("knowledge:"):
            continue
        entry_id = document_id.split(":", 1)[1]
        entry = knowledge_entries.get(entry_id)
        if entry is None:
            continue
        source_version = int(citation.get("docVersion") or entry.get("version") or 1)
        if (document_id, source_version) in seen_knowledge:
            continue
        seen_knowledge.add((document_id, source_version))
        knowledge_sources.append({
            "id": document_id,
            "version": source_version,
            "sha256": fingerprint({
                "id": entry["id"], "title": entry.get("title"), "body": entry.get("body"),
                "version": entry.get("version"),
            }),
        })
    certificate = {
        "format": "studio-approval-v1", "workspaceId": actor.workspace_id, "threadId": thread["id"],
        "brandId": room["brand"]["id"], "reviewVersion": version, "subjectHash": subject["hash"],
        "subjectId": subject["id"], "subjectKind": subject["kind"], "subjectVersion": subject["version"],
        "authorId": author_id, "signatures": signatures, "approvedByName": actor.name,
        "approvedAt": approved_at.isoformat(), "wordingHash": fingerprint(wording),
        "sources": [{"id": document["id"], "version": document.get("version", 1),
                     "sha256": fingerprint(document)} for document in room.get("documents", [])
                    if document["id"] in thread.get("sourceIds", [])],
        "knowledgeSources": knowledge_sources,
        "guardrailRuleVersion": guardrails["ruleVersion"],
        "guardrailIssueIds": list(guardrails["blockingIssueIds"]),
        "claimAcknowledgement": acknowledgement,
        **policy(room["brand"]),
    }
    digest = fingerprint(certificate)
    conn.execute(
        """INSERT INTO studio_pilot.approval_records
           (workspace_id, thread_id, review_version, context_hash, wording, certificate, digest)
           VALUES (%s,%s,%s,%s,%s,%s,%s)""",
        (actor.workspace_id, thread["id"], version, context_hash(thread, room), Jsonb(wording),
         Jsonb(certificate), digest),
    )
    return digest


def guardrail_summary(conn, workspace_id, thread, room, row, subject):
    guardrails = draft_guardrails(thread, room)
    acknowledgement = valid_acknowledgement(row, subject, guardrails)
    if acknowledgement:
        owner = conn.execute(
            """SELECT a.policy FROM studio_pilot.workspace_members m
               JOIN studio_pilot.actors a ON a.id = m.actor_id
               WHERE m.workspace_id = %s AND m.actor_id = %s AND m.active
                 AND m.role = 'owner' AND a.role = 'operator'""",
            (workspace_id, acknowledgement["acknowledgedBy"]),
        ).fetchone()
        if (not owner or owner["policy"].get("disabled")
                or room["brand"]["id"] in owner["policy"].get("deniedBrands", [])):
            acknowledgement = None
    reviewable = bool(subject["reviewable"] and (not guardrails["blockingIssueIds"] or acknowledgement))
    return guardrails, acknowledgement, reviewable


def valid_approval(conn, workspace_id, row, subject, thread, room, *, checks=None):
    if (not row or row["review_state"] != "approved" or not subject["reviewable"]
            or row["approved_hash"] != subject["hash"] or row["approved_kind"] != subject["kind"]
            or row["approved_subject_id"] != subject["id"] or row["approved_subject_version"] != subject["version"]):
        return False
    guardrails, acknowledgement, reviewable = checks or guardrail_summary(
        conn, workspace_id, thread, room, row, subject)
    if not reviewable:
        return False
    brand = room["brand"]
    signatory_ids = {person["actorId"] for person in signers(conn, workspace_id, thread["id"], subject, room)}
    if str(row["approved_by"]) not in signatory_ids or len(signatory_ids) < (2 if brand.get("requireSecondApproval") else 1):
        return False
    record = conn.execute(
        """SELECT certificate, digest FROM studio_pilot.approval_records
           WHERE workspace_id = %s AND thread_id = %s AND review_version = %s""",
        (workspace_id, thread["id"], row["version"]),
    ).fetchone()
    if not record or fingerprint(record["certificate"]) != record["digest"]:
        return False
    payload = record["certificate"]
    expected_ack = None if acknowledgement is None else {key: acknowledgement.get(key) for key in (
        "subjectHash", "ruleVersion", "issueIds", "acknowledgedBy",
        "acknowledgedByName", "acknowledgedAt", "reason",
    )}
    if (payload.get("guardrailRuleVersion") != guardrails["ruleVersion"]
            or sorted(payload.get("guardrailIssueIds") or []) != guardrails["blockingIssueIds"]
            or payload.get("claimAcknowledgement") != expected_ack):
        return False
    if (brand.get("approvalPolicy") == "separate_reviewer" and subject["kind"] == "draft"
            and (not payload["authorId"] or payload["authorId"] in signatory_ids)):
        return False
    return (payload["subjectHash"] == subject["hash"]
            and signatory_ids == {person["actorId"] for person in payload["signatures"]})


def approval_history(conn, workspace_id, thread, room, current_version):
    previous = certificate = None
    rows = conn.execute(
        """SELECT wording, certificate, digest, review_version FROM studio_pilot.approval_records
           WHERE workspace_id = %s AND thread_id = %s AND context_hash = %s
           ORDER BY review_version DESC LIMIT 2""", (workspace_id, thread["id"], context_hash(thread, room)),
    ).fetchall()
    for row in rows:
        payload = row["certificate"]
        if fingerprint(payload) != row["digest"] or fingerprint(row["wording"]) != payload["wordingHash"]:
            continue
        if row["review_version"] == current_version:
            certificate = {"payload": payload, "sha256": row["digest"]}
        elif not previous and row["wording"]:
            previous = {**row["wording"], "approvedAt": payload["approvedAt"],
                        "approvedByName": payload["approvedByName"]}
    return previous, certificate


def validate_anchor(thread, room, anchor, suggestion):
    if anchor is None:
        if suggestion is not None:
            raise HTTPException(422, "missing_anchor")
        return
    field = anchor["field"]
    if field == "passage":
        if suggestion is not None:
            raise HTTPException(422, "invalid_suggestion")
        for doc in room.get("documents", []):
            if (doc["id"] == anchor.get("docId") and doc["id"] in thread.get("sourceIds", [])
                    and doc.get("version", 1) == anchor.get("docVersion")
                    and any(chunk["id"] == anchor.get("chunkId") and chunk["text"] == anchor["text"]
                            for chunk in doc["chunks"])):
                return
    else:
        working = thread.get("working") or {}
        if set(anchor) != {"field", "text"} or not anchor["text"].strip():
            raise HTTPException(422, "invalid_anchor")
        if working.get(field, "").count(anchor["text"]) == 1:
            if suggestion is not None:
                updated = working[field].replace(anchor["text"], suggestion, 1)
                if not updated.strip() or len(updated) > (500 if field == "subject" else 8000):
                    raise HTTPException(422, "invalid_suggestion")
            return
    raise HTTPException(409, "review_changed")
