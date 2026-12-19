"""Phase 21: approval-to-outcome trace and rule/reviewer tuning signals."""
import json
import uuid
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.outcomes import build_approval_trace
from buyeros_api.studio_pilot.review_metrics import summarize_review_friction
from test_studio_pilot_governance import REVIEW, TEAM, THREAD, decide, join, team
from test_studio_pilot_phase19a import acknowledge
from test_studio_pilot_review_approval import HEADERS, ORIGIN, register, review_api, save


def test_trace_links_approval_override_simulation_reply_outcome_meeting_and_stage():
    base = datetime(2026, 12, 16, 9, tzinfo=timezone.utc)
    digest = "f" * 64
    thread = {"id": "t1", "title": "Longdan draft"}
    room = {
        "brand": {"id": "northstar"},
        "documents": [{"id": "doc-1", "name": "brief.md", "version": 2}],
        "opportunities": [{
            "id": "deal-1", "name": "Sample opportunity", "buyerId": "b1",
            "events": [{"id": "evt-1", "kind": "update", "date": (base + timedelta(hours=3)).isoformat(),
                        "stage": "sample"}],
        }],
        "followups": [
            {"id": "sim-1", "dealId": "deal-1", "eventId": "evt-1", "dueDate": "2026-12-17",
             "status": "done", "result": "sent", "channel": "email", "simulation": True,
             "threadId": "t1", "draftId": "d1", "draftVersion": 1, "subject": "Approved note",
             "body": "PRIVATE DRAFT BODY", "approvalDigest": digest, "packageDigest": "a" * 64,
             "date": (base + timedelta(hours=1)).isoformat()},
            {"id": "out-1", "dealId": "deal-1", "eventId": "evt-1", "dueDate": "2026-12-17",
             "status": "done", "result": "sample_requested", "channel": "email",
             "replyToOutreachId": "sim-1", "outcomeReason": "timing", "stage": "sample",
             "date": (base + timedelta(hours=4)).isoformat()},
        ],
        "mailboxItems": [{
            "id": "mail-1", "threadId": "t1", "outreachId": "sim-1", "state": "recorded",
            "senderName": "Longdan Buyer", "subject": "Samples", "sender": "buyer@example.test",
            "receivedAt": (base + timedelta(hours=2)).isoformat(),
        }],
        "buyerNotes": [{
            "buyerId": "b1", "date": "2026-12-17", "topics": ["samples"], "done": True,
            "detail": "PRIVATE MEETING NOTE",
        }],
    }
    certificate = {
        "threadId": "t1", "brandId": "northstar", "subjectKind": "draft", "subjectId": "d1",
        "subjectVersion": 1, "subjectHash": "a" * 64, "wordingHash": "b" * 64,
        "approvedAt": base.isoformat(), "approvedByName": "Owner", "authorId": "author",
        "approvalPolicy": "separate_reviewer", "requireSecondApproval": True,
        "signatures": [
            {"actorId": "rev-1", "actorName": "Reviewer One", "createdAt": base.isoformat()},
            {"actorId": "rev-2", "actorName": "Reviewer Two", "createdAt": base.isoformat()},
        ],
        "guardrailRuleVersion": "claim-gate-v1", "guardrailIssueIds": ["i1", "i2"],
        "claimAcknowledgement": {
            "acknowledgedByName": "Owner", "acknowledgedAt": (base - timedelta(minutes=5)).isoformat(),
            "reason": "Checked wording",
        },
        "sources": [
            {"id": "doc-1", "version": 2, "sha256": "c" * 64},
            {"id": "doc-removed", "version": 1, "sha256": "d" * 64},
        ],
    }
    audit = [
        {"action": "thread.review", "created_at": base - timedelta(minutes=8), "actor": "Owner",
         "metadata": {"reviewState": "in_review", "subjectHash": "a" * 64}},
        {"action": "thread.claim_acknowledged", "created_at": base - timedelta(minutes=6),
         "actor": "Owner",
         "metadata": {"subjectHash": "a" * 64, "ruleVersion": "claim-gate-v1",
                      "issueCodes": ["banned_phrase", "unconfirmed_claim"], "issueCount": 2}},
    ]
    trace = build_approval_trace(thread, room, certificate, digest, 3, audit, currently_valid=True)
    assert trace["associationOnly"] is True
    assert trace["approval"]["digest"] == digest
    assert trace["approval"]["issueCodes"] == ["banned_phrase", "unconfirmed_claim"]
    assert trace["approval"]["signatures"][1]["actorName"] == "Reviewer Two"
    assert trace["approval"]["sources"][0]["name"] == "brief.md"
    assert trace["approval"]["sources"][1]["available"] is False
    assert trace["summary"]["simulatedOutreach"] == 1
    assert trace["summary"]["buyerReplies"] == 2
    assert trace["summary"]["outcomesLogged"] == 1
    assert trace["summary"]["meetingsCaptured"] == 1
    assert trace["summary"]["deals"][0]["stage"] == "sample"
    kinds = [event["kind"] for event in trace["events"]]
    assert kinds == ["review_state", "owner_acknowledgement", "approval", "simulated_outreach",
                     "buyer_reply", "opportunity_stage", "outcome", "meeting"]
    encoded = json.dumps(trace)
    assert "PRIVATE DRAFT BODY" not in encoded and "PRIVATE MEETING NOTE" not in encoded


def test_approval_and_opportunity_trace_endpoints_are_scoped_and_metadata_only(review_api):
    client, _ = review_api
    owner, _, archive = team(client, bannedPhrases="private")
    current = client.get(REVIEW).json()
    acked = acknowledge(client, current)
    assert acked.is_success, acked.text
    pending = decide(client, acked.json(), "in_review")
    assert pending.is_success, pending.text
    approved = decide(client, pending.json())
    assert approved.is_success and approved.json()["approvalValid"] is True
    approved = approved.json()
    digest = approved["certificate"]["sha256"]

    trace = client.get(THREAD + "approval-trace")
    assert trace.is_success, trace.text
    trace = trace.json()
    assert trace["approval"]["digest"] == digest and trace["approval"]["currentlyValid"] is True
    assert trace["approval"]["issueCodes"] == ["banned_phrase"]
    assert trace["approval"]["acknowledgement"]["reason"] == "Reviewed test wording."
    assert "A private edit" not in trace["approval"]["wordingHash"]
    assert "A private edit" not in json.dumps(trace)

    other = TestClient(client.app, base_url=ORIGIN)
    register(other)
    assert other.get(THREAD + "approval-trace", headers=HEADERS).status_code in (403, 404)

    state = client.get("/api/pilot/workspace").json()
    room = state["archive"]["rooms"][0]
    thread = next(item for item in room["threads"] if item["id"] == "thread-1")
    working = thread["working"]
    now = datetime.now(timezone.utc)
    later = now + timedelta(hours=2)
    due = (now + timedelta(days=1)).date().isoformat()
    deal_id, event_id, sim_id, reply_id = (str(uuid.uuid4()) for _ in range(4))
    room["opportunities"] = [{
        "id": deal_id, "buyerId": working["buyerId"], "brandId": room["brand"]["id"],
        "buyerVersion": working.get("buyerVersion", 1), "name": "Trace opportunity",
        "events": [{
            "id": event_id, "kind": "update", "date": later.isoformat(), "stage": "sample",
            "note": "Sample requested after outreach.", "requirements": "", "questions": "",
            "action": "Follow up on sample feedback.", "timing": "", "gaps": ["needs"],
            "topics": ["samples"],
        }],
    }]
    room["followups"] = [
        {"id": sim_id, "dealId": deal_id, "eventId": event_id, "dueDate": due,
         "status": "done", "result": "sent", "channel": "email", "simulation": True,
         "threadId": "thread-1", "draftId": working["id"], "draftVersion": working["version"],
         "subject": working["subject"], "body": working["body"], "approvalDigest": digest,
         "packageDigest": "a" * 64, "date": now.isoformat()},
        {"id": reply_id, "dealId": deal_id, "eventId": event_id, "dueDate": due,
         "status": "done", "result": "sample_requested", "channel": "email",
         "replyToOutreachId": sim_id, "outcomeReason": "timing", "stage": "sample",
         "date": later.isoformat()},
    ]
    room["buyerNotes"] = [{
        "brandId": room["brand"]["id"], "buyerId": working["buyerId"],
        "buyerVersion": working.get("buyerVersion", 1), "topics": ["samples"],
        "detail": "Meeting details", "action": "Follow up", "timing": "",
        "date": later.date().isoformat(), "done": True,
    }]
    save(client, owner, state["revision"], state["archive"])
    deal_trace = client.get(f"/api/pilot/opportunities/{deal_id}/approval-trace")
    assert deal_trace.is_success, deal_trace.text
    deal_trace = deal_trace.json()
    assert len(deal_trace["traces"]) == 1
    trace = deal_trace["traces"][0]
    assert trace["approval"]["digest"] == digest
    assert trace["summary"]["simulatedOutreach"] == 1
    assert trace["summary"]["outcomesLogged"] == 1
    assert trace["summary"]["meetingsCaptured"] == 1
    assert trace["summary"]["deals"][0]["stage"] == "sample"
    kinds = {event["kind"] for event in trace["events"]}
    assert {"approval", "simulated_outreach", "outcome", "meeting", "opportunity_stage"} <= kinds
    assert "A private edit" not in json.dumps(deal_trace)
    assert "Meeting details" not in json.dumps(deal_trace)


def test_review_queue_exposes_second_signature_bottleneck_and_rule_friction(review_api):
    client, _ = review_api
    owner, _, archive = team(client, approvalPolicy="separate_reviewer",
                             requireSecondApproval=True, bannedPhrases="private")
    first, _ = join(client)
    second, _ = join(client)
    acked = acknowledge(client, client.get(REVIEW).json())
    assert acked.is_success, acked.text
    pending = decide(client, acked.json(), "in_review")
    assert pending.is_success, pending.text
    signed = decide(first, pending.json())
    assert signed.is_success, signed.text
    signed = signed.json()
    assert signed["approvalPending"] and not signed["approvalValid"]
    queue = client.get("/api/pilot/reviews").json()["items"]
    item = next(entry for entry in queue if entry["threadId"] == "thread-1")
    assert item["approvalPending"] is True
    assert item["signatureCount"] == 1 and item["requiredSignatures"] == 2
    metrics = client.get("/api/pilot/review-metrics").json()
    rule = next(entry for entry in metrics["rules"] if entry["code"] == "banned_phrase")
    assert rule["acknowledgements"] == 1
    approved = decide(second, signed)
    assert approved.is_success, approved.text
    item = next(entry for entry in client.get("/api/pilot/reviews").json()["items"]
                if entry["threadId"] == "thread-1")
    assert item["approvalPending"] is False and item["signatureCount"] == 2


def test_rule_friction_groups_only_guardrail_issue_codes():
    base = datetime(2026, 12, 16, 1, tzinfo=timezone.utc)
    events = [
        {"id": 1, "action": "thread.claim_acknowledged", "target": "t1", "created_at": base,
         "metadata": {"issueCodes": ["banned_phrase", "unconfirmed_claim"]}},
        {"id": 2, "action": "thread.claim_ack_invalidated", "target": "t1",
         "created_at": base + timedelta(seconds=5),
         "metadata": {"reason": "content_changed", "issueCodes": ["banned_phrase"]}},
    ]
    summary = summarize_review_friction(events, [])
    rules = {item["code"]: item for item in summary["rules"]}
    assert rules["banned_phrase"]["acknowledgements"] == 1
    assert rules["banned_phrase"]["invalidations"] == 1
    assert rules["banned_phrase"]["editsAfterAcknowledgement"] == 1
    assert rules["unconfirmed_claim"]["acknowledgements"] == 1
    assert "A private edit" not in json.dumps(summary)
