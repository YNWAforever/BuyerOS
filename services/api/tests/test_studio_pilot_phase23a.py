"""Phase 23A: approval-bound, sample-gated and category-only knowledge effectiveness."""
import json
import uuid

from buyeros_api.studio_pilot.collaboration import fingerprint
from buyeros_api.studio_pilot.insights import brand_insights
from test_studio_pilot_review_approval import HEADERS, draft_archive, register, review_api, save


BRAND = {
    "id": "brand-2301-0001", "name": "Harbour Advisory", "market": "Singapore",
    "positioning": "Revenue operations advisory", "product": "Revenue operations advisory",
    "tone": "Direct", "approvedClaims": "Forecast clarity", "glossary": "cadence = operating rhythm",
    "criteria": "Revenue leaders", "playbook": "services",
}
APPROVED_AT = "2026-12-17T09:00:00+00:00"


def note(buyer_id, date="2026-12-18"):
    return {
        "brandId": BRAND["id"], "buyerId": buyer_id, "buyerVersion": 1, "topics": ["scope"],
        "detail": "PRIVATE MEETING NOTE", "action": "Share notes", "timing": "",
        "date": date, "done": True,
    }


def knowledge_entries(actor_id="a"):
    return [
        {
            "id": "k-cited", "role": "offer", "language": "en", "title": "Forecast offer",
            "body": "Forecast model and cadence.", "sensitive": False, "status": "approved",
            "version": 1, "authorId": actor_id, "approvedBy": actor_id,
            "approvedAt": APPROVED_AT, "reviewBy": "2099-01-01",
        },
        {
            "id": "k-unused", "role": "proof", "language": "en", "title": "Unused proof",
            "body": "Case study.", "sensitive": False, "status": "approved", "version": 1,
            "authorId": actor_id, "approvedBy": actor_id, "approvedAt": APPROVED_AT,
            "reviewBy": "2099-01-01",
        },
        {
            "id": "k-sample", "role": "general", "language": "en", "title": "Sample answer",
            "body": "One sample answer.", "sensitive": False, "status": "approved", "version": 1,
            "authorId": actor_id, "approvedBy": actor_id, "approvedAt": APPROVED_AT,
            "reviewBy": "2099-01-01",
        },
    ]


def citation(entry):
    return {
        "docId": "knowledge:" + entry["id"], "docName": "Approved answer · " + entry["title"],
        "sourceType": "md", "docVersion": entry["version"], "chunkId": "approved",
        "heading": entry["title"], "excerpt": entry["body"],
    }


def approval(thread_id, entry, approved_at=APPROVED_AT):
    certificate = {
        "format": "studio-approval-v1", "workspaceId": "ws-1", "threadId": thread_id,
        "brandId": BRAND["id"], "reviewVersion": 1, "approvedAt": approved_at,
        "approvedByName": "QA Owner",
        "knowledgeSources": [{
            "id": "knowledge:" + entry["id"], "version": entry["version"],
            "sha256": fingerprint({
                "id": entry["id"], "title": entry["title"],
                "body": entry["body"], "version": entry["version"],
            }),
        }],
    }
    return {
        "threadId": thread_id, "reviewVersion": 1,
        "digest": fingerprint(certificate), "certificate": certificate,
    }


def thread(thread_id, entry=None, *, question="What is included?", meeting=None,
           reply_signals=None, unsupported=False, language_blocked=False, language="en"):
    log = [{"by": "user", "text": question}]
    if entry:
        log.append({
            "by": "assistant", "text": entry["body"],
            "citations": [citation(entry)],
        })
    assistant = {}
    if reply_signals is not None:
        assistant["reply"] = {
            "sourceId": "reply-1", "signals": reply_signals, "sizes": [],
            "evidence": {signal: "PRIVATE BUYER REPLY TEXT" for signal in reply_signals},
        }
    if unsupported:
        assistant["document"] = {
            "title": "No answer", "detail": "PRIVATE QUESTION DETAIL", "supported": False,
        }
    if language_blocked:
        assistant["blockedBy"] = "language"
    values = {
        "id": thread_id, "title": question[:80], "compose": "", "log": log,
        "stage": "report" if reply_signals is not None else "document",
        "brief": {
            "product": "Revenue operations advisory", "market": "Singapore", "count": 1,
            "email": False, "language": language, "revision": 1, "concise": False,
        },
        "previous": [], "selected": [], "source": False, "sourceIds": [],
        "plan": {
            "id": "plan-" + thread_id,
            "brief": {
                "product": "Revenue operations advisory", "market": "Singapore", "count": 1,
                "email": False, "language": language, "revision": 1, "concise": False,
            },
            "steps": [], "decision": "report", "assistant": assistant,
        },
    }
    if meeting:
        values["meeting"] = meeting
    if language_blocked:
        values["blockedBy"] = "language"
    return values


def deal(deal_id, buyer_id, *, stage="meeting"):
    return {
        "id": deal_id, "buyerId": buyer_id, "brandId": BRAND["id"], "buyerVersion": 1,
        "playbookVersion": 1, "name": "Opportunity " + deal_id,
        "events": [{
            "id": "event-" + deal_id, "date": "2026-12-16T00:00:00.000Z",
            "kind": "update", "stage": stage, "note": "Qualified",
            "requirements": "", "questions": "", "action": "Follow up",
            "timing": "", "gaps": ["needs"], "topics": ["scope"],
        }],
    }


def simulation(record_id, deal_id, thread_id, approval_row):
    return {
        "id": record_id, "dealId": deal_id, "eventId": "event-" + deal_id,
        "dueDate": "2026-12-17", "status": "done", "result": "sent",
        "channel": "email", "touch": 1, "simulation": True, "threadId": thread_id,
        "draftId": "draft-" + thread_id, "draftVersion": 1,
        "subject": "PRIVATE DRAFT SUBJECT", "body": "PRIVATE DRAFT BODY",
        "approvalDigest": approval_row["digest"], "packageDigest": "a" * 64,
        "date": "2026-12-17T00:00:00.000Z",
    }


def outcome(record_id, deal_id, result, *, reply_to=None, date="2026-12-18T00:00:00.000Z"):
    return {
        "id": record_id, "dealId": deal_id, "eventId": "event-" + deal_id,
        "dueDate": "2026-12-17", "status": "done", "result": result,
        "channel": "email", "date": date,
        **({"replyToOutreachId": reply_to} if reply_to else {}),
    }


def fixture():
    entries = knowledge_entries()
    by_id = {entry["id"]: entry for entry in entries}
    approvals = {
        "t1": approval("t1", by_id["k-cited"]),
        "t2": approval("t2", by_id["k-cited"]),
        "t3": approval("t3", by_id["k-cited"]),
        "t-sample": approval("t-sample", by_id["k-sample"]),
    }
    room = {
        "brand": BRAND, "enabled": True, "memories": [], "documents": [], "manual": [],
        "drafts": [], "saved": [], "knowledgeEntries": entries,
        "buyerNotes": [note("b1")],
        "opportunities": [
            deal("d1", "b1", stage="won"), deal("d2", "b2"), deal("d3", "b3"), deal("d4", "b4"),
        ],
        "followups": [
            simulation("f1", "d1", "t1", approvals["t1"]),
            outcome("r1", "d1", "won", reply_to="f1"),
            simulation("f2", "d2", "t2", approvals["t2"]),
            outcome("r2", "d2", "sample_requested", reply_to="f2"),
            simulation("f3", "d3", "t3", approvals["t3"]),
            outcome("r3", "d3", "replied", reply_to="f3"),
            simulation("f4", "d4", "t-sample", approvals["t-sample"]),
            outcome("r4", "d4", "replied", reply_to="f4"),
            simulation("f-rogue", "d4", "t3", {"digest": "e" * 64}),
        ],
        "threads": [
            thread("t1", by_id["k-cited"], meeting=note("b1")),
            thread("t2", by_id["k-cited"]),
            thread("t3", by_id["k-cited"]),
            thread("t4", question="Do you provide warehouse support?", unsupported=True),
            thread("t5", question="Can you provide on-site training?", unsupported=True),
            thread("t6", question="交付包括啲咩？", language_blocked=True, language="zh"),
            thread("t7", reply_signals=["pricing", "samples"]),
            thread("t8", reply_signals=["pricing", "samples"]),
            thread("t-sample", by_id["k-sample"]),
        ],
        "playbookHistory": [{"version": 1, "name": "Services v1", "base": "services"}],
    }
    return room, list(approvals.values())


def test_knowledge_effectiveness_uses_verified_approvals_and_category_only_gaps():
    room, approvals = fixture()
    data = brand_insights(room, BRAND, 4, approvals=approvals)
    effect = data["knowledgeEffectiveness"]
    assert effect["evidenceBasis"] == "approval_certificates"
    assert effect["minimumSample"] == 3 and effect["associationOnly"] is True
    assert effect["coverage"] == {
        "activeAnswers": 3, "citedAnswers": 2, "unusedAnswers": 1,
        "totalCitations": 4, "outcomeEligibleAnswers": 1,
        "approvalCertifiedAnswers": 2, "approvalLinkedOutreach": 4,
    }

    cited = next(row for row in effect["answers"] if row["knowledgeId"] == "k-cited")
    assert cited["threadCount"] == 3 and cited["citationCount"] == 3
    assert cited["approvalCertificateCount"] == 3
    assert cited["linkedOpportunities"] == 3
    assert cited["outreach"] == 3 and cited["responses"] == 3
    assert cited["won"] == 1 and cited["lost"] == 0 and cited["meetings"] == 1
    assert cited["outcomeEligible"] is True

    sample = next(row for row in effect["answers"] if row["knowledgeId"] == "k-sample")
    assert sample["threadCount"] == 1 and sample["citationCount"] == 1
    assert sample["approvalCertificateCount"] == 1
    assert sample["linkedOpportunities"] == 1 and sample["outreach"] == 1
    assert sample["responses"] == 1 and sample["outcomeEligible"] is False

    assert [row["knowledgeId"] for row in effect["unused"]] == ["k-unused"]
    categories = {(row["kind"], row["role"], row["language"]): row
                  for row in effect["unansweredCategories"]}
    unsupported = categories[("unsupported", "general", None)]
    assert unsupported["count"] == 2 and unsupported["eligible"] is True
    language = next(row for row in effect["unansweredCategories"]
                    if row["kind"] == "language_unavailable")
    assert language["role"] == "offer" and language["language"] == "zh"
    assert language["count"] == 1 and language["eligible"] is False

    gaps = {(row["source"], row["topic"]): row for row in effect["knowledgeGaps"]}
    assert gaps[("unsupported_answer", "general")]["count"] == 2
    assert gaps[("buyer_reply_signal", "pricing")]["count"] == 2
    assert not any(row["source"] == "language_unavailable" for row in effect["knowledgeGaps"])

    encoded = json.dumps(data)
    for private in ("warehouse support", "on-site training", "交付包括",
                    "PRIVATE BUYER REPLY TEXT", "PRIVATE MEETING NOTE",
                    "PRIVATE DRAFT SUBJECT", "PRIVATE DRAFT BODY", "PRIVATE QUESTION DETAIL"):
        assert private not in encoded


def test_knowledge_effectiveness_requires_current_version_and_valid_certificate_digest():
    room, approvals = fixture()
    room["knowledgeEntries"][0]["version"] = 2
    effect = brand_insights(room, BRAND, 4, approvals=approvals)["knowledgeEffectiveness"]
    cited = next(row for row in effect["answers"] if row["knowledgeId"] == "k-cited")
    assert cited["threadCount"] == 3 and cited["citationCount"] == 3
    assert cited["approvalCertificateCount"] == 0
    assert cited["linkedOpportunities"] == 0 and cited["outreach"] == 0
    assert cited["responses"] == 0 and cited["outcomeEligible"] is False

    sample = next(row for row in effect["answers"] if row["knowledgeId"] == "k-sample")
    assert sample["approvalCertificateCount"] == 1 and sample["outreach"] == 1

    room, approvals = fixture()
    for item in approvals:
        if item["threadId"] == "t-sample":
            item["certificate"]["approvedByName"] = "Tampered"
    effect = brand_insights(room, BRAND, 4, approvals=approvals)["knowledgeEffectiveness"]
    sample = next(row for row in effect["answers"] if row["knowledgeId"] == "k-sample")
    assert sample["approvalCertificateCount"] == 0
    assert sample["outreach"] == 0 and sample["responses"] == 0


def test_brand_insights_endpoint_uses_persisted_verified_approval_records(review_api):
    client, _ = review_api
    owner = register(client)
    assert client.post("/api/pilot/workspaces", json={"name": "Phase 23A API team"},
                       headers=HEADERS).is_success
    archive, _ = draft_archive()
    room = archive["rooms"][0]
    brand_id = room["brand"]["id"]
    entry = {
        "id": "k-api", "role": "offer", "title": "Forecast API answer",
        "body": "Forecast model and cadence.", "sensitive": False, "status": "approved",
        "version": 1, "authorId": owner["actor"]["id"], "approvedBy": owner["actor"]["id"],
        "approvedAt": APPROVED_AT, "reviewBy": "2099-01-01",
    }
    room["knowledgeEntries"] = [entry]
    thread = room["threads"][0]
    thread["log"].append({
        "by": "assistant", "text": entry["body"], "citations": [citation(entry)],
    })
    save(client, owner, 0, archive)

    review = client.get(f"/api/pilot/threads/{thread['id']}/collaboration").json()
    assert review["reviewable"] is True, review
    approved = client.patch(
        f"/api/pilot/threads/{thread['id']}/collaboration", headers=HEADERS,
        json={
            "subjectHash": review["subjectHash"], "assignedActorId": None,
            "reviewState": "approved", "version": review["version"],
        },
    )
    assert approved.is_success, approved.text
    approved = approved.json()
    assert approved["approvalValid"] is True
    digest = approved["certificate"]["sha256"]
    assert approved["certificate"]["payload"]["knowledgeSources"][0]["id"] == "knowledge:k-api"

    state = client.get("/api/pilot/workspace").json()
    archive = state["archive"]
    room = next(item for item in archive["rooms"] if item["brand"]["id"] == brand_id)
    thread = next(item for item in room["threads"] if item["id"] == thread["id"])
    working = thread["working"]
    room["opportunities"] = [{
        "id": "deal-api-1", "buyerId": working["buyerId"], "brandId": brand_id,
        "buyerVersion": working["buyerVersion"], "name": "API opportunity",
        "events": [{
            "id": "event-api-1", "date": "2026-12-16T00:00:00.000Z", "kind": "update",
            "stage": "meeting", "note": "Qualified opportunity.",
            "requirements": "Review forecast cadence.", "questions": "",
            "action": "Follow up next week.", "timing": "", "gaps": ["needs"],
            "topics": ["scope"],
        }],
    }]
    room["followups"] = [{
        "id": "f-api-1", "dealId": "deal-api-1", "eventId": "event-api-1",
        "dueDate": "2026-12-17", "status": "done", "result": "sent", "channel": "email",
        "touch": 1, "stage": "meeting", "simulation": True, "threadId": thread["id"],
        "draftId": working["id"], "draftVersion": working["version"],
        "subject": working["subject"], "body": working["body"],
        "approvalDigest": digest, "packageDigest": "b" * 64,
        "date": "2026-12-17T00:00:00.000Z",
    }]
    saved = client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": owner["actor"]["id"], "expected": state["revision"],
        "operation": str(uuid.uuid4()), "archive": archive,
    })
    assert saved.is_success, saved.text

    insights = client.get(f"/api/pilot/insights/{brand_id}")
    assert insights.is_success, insights.text
    effect = insights.json()["knowledgeEffectiveness"]
    row = next(item for item in effect["answers"] if item["knowledgeId"] == "k-api")
    assert row["approvalCertificateCount"] == 1
    assert row["outreach"] == 1 and row["linkedOpportunities"] == 1
    assert row["outcomeEligible"] is False
    assert effect["coverage"]["approvalLinkedOutreach"] == 1
