"""Phase 19A: claim-safe drafts, owner acknowledgement and bound approval."""
from copy import deepcopy

from fastapi.testclient import TestClient

from buyeros_api.studio_pilot.collaboration import (
    GUARDRAIL_RULE_VERSION, draft_guardrails, fingerprint, review_warnings,
)
from test_studio_pilot_review_approval import HEADERS, draft_archive, register, review_api, save
from test_studio_pilot_governance import REVIEW, TEAM, THREAD, decide, join, team


def test_claim_matching_checks_every_statement_and_preserves_decimal_facts():
    room = {"brand": {"approvedClaims": "Certified weekly review.\nUptime is 99.9%"}}
    draft = {"subject": "Review", "body": "CERTIFIED   weekly review."}
    assert not draft_guardrails({"working": draft}, room)["issues"]
    draft["body"] += "\nCertified delivery. 百分之百準時。 Uptime is 99.1%."
    issues = draft_guardrails({"working": draft}, room)["issues"]
    assert {issue["term"] for issue in issues if issue["code"] == "unconfirmed_claim"} == {"Certified", "百分之百"}
    assert next(item for item in issues if item["code"] == "numeric_conflict")["values"] == ["99.1", "99.9"]


def acknowledge(client, current):
    return client.post(THREAD + "claim-ack", headers=HEADERS, json={
        "version": current["version"], "subjectHash": current["subjectHash"],
        "ruleVersion": current["guardrails"]["ruleVersion"],
        "issueIds": current["guardrails"]["blockingIssueIds"], "reason": "Reviewed test wording.",
    })


def test_acknowledgement_needs_current_owner_and_never_replaces_two_reviewers(review_api):
    client, _ = review_api
    _, workspace, _ = team(client, approvalPolicy="separate_reviewer", requireSecondApproval=True,
                           bannedPhrases="private")
    first, member = join(client)
    second, _ = join(client)
    acknowledged = acknowledge(client, client.get(REVIEW).json()).json()
    assert not acknowledged["approvalSignatures"] and not acknowledged["approvalValid"]
    assert decide(client, acknowledged).status_code == 403
    pending = decide(first, acknowledged).json()
    assert pending["approvalPending"]
    approved = decide(second, pending).json()
    assert approved["approvalValid"]
    assert client.post(TEAM + "/transfer", headers=HEADERS, json={
        "actorId": member["id"], "workspaceId": workspace["id"], "version": 1,
    }).is_success
    current = first.get(REVIEW).json()
    assert not current["approvalValid"] and current["guardrails"]["requiresAcknowledgement"]
    assert not current["approvalSignatures"]


def test_acknowledgement_cannot_be_restored_by_reverting_a_source(review_api):
    client, _ = review_api
    owner, _, archive = team(client, bannedPhrases="private")
    current = client.get(REVIEW).json()
    assert acknowledge(client, current).is_success
    revised = deepcopy(archive)
    revised["rooms"][0]["documents"][0]["version"] += 1
    save(client, owner, 1, revised)
    save(client, owner, 2, archive)
    restored = client.get(REVIEW).json()
    assert restored["subjectHash"] == current["subjectHash"]
    assert not restored["reviewable"] and not restored["guardrails"]["acknowledged"]
    assert acknowledge(client, current).status_code == 409


def test_missing_source_cannot_be_waived_by_an_owner(review_api):
    client, _ = review_api
    owner, _, archive = team(client, bannedPhrases="private")
    archive["rooms"][0]["documents"] = []
    save(client, owner, 1, archive)
    blocked = client.get(REVIEW).json()
    assert not blocked["reviewable"] and not blocked["guardrails"]["requiresAcknowledgement"]
    assert any(issue["code"] == "source_missing" for issue in blocked["guardrails"]["issues"])
    assert acknowledge(client, blocked).status_code == 409
    assert decide(client, blocked).status_code == 409


def test_draft_guardrails_detect_claims_numeric_conflicts_and_source_freshness():
    document = {
        "id": "doc-1", "name": "brief.md", "kind": "file", "sourceType": "md",
        "date": "2026-12-01", "version": 2, "reviewBy": "2026-12-01", "characters": 30,
        "chunks": [{"id": "c1", "text": "We guarantee 95% uptime within 12 hours."}],
    }
    room = {
        "brand": {
            "id": "northstar", "name": "Northstar", "product": "Advisory",
            "approvedClaims": "99% uptime", "bannedPhrases": "guarantee",
        },
        "documents": [document],
        "knowledgeEntries": [],
        "manual": [], "threads": [],
    }
    thread = {
        "id": "thread-1", "working": {
            "id": "draft-1", "version": 0, "subject": "Uptime",
            "body": "We guarantee 95% uptime and certified delivery.",
        },
        "sourceIds": ["doc-1"],
        "plan": {"assistant": {"document": {"citations": [
            {"docId": "doc-1", "docVersion": 1, "chunkId": "c1", "excerpt": "Old"},
        ]}}},
    }
    result = draft_guardrails(thread, room, today="2026-12-20")
    codes = {issue["code"] for issue in result["issues"]}
    assert result["ruleVersion"] == GUARDRAIL_RULE_VERSION
    assert {"banned_phrase", "unconfirmed_claim", "numeric_conflict", "expired_source", "stale_source"} <= codes
    assert len(result["blockingIssueIds"]) == len(result["issues"])
    assert result["blockingIssueIds"] == sorted(result["blockingIssueIds"])
    warnings = review_warnings(thread, room)
    assert {item["code"] for item in warnings} >= {"banned_phrase", "unconfirmed_claim", "stale_source"}

    changed = deepcopy(thread)
    changed["working"]["body"] = "A clean sentence."
    clean = draft_guardrails(changed, room, today="2026-12-20")
    assert {issue["code"] for issue in clean["issues"]} == {"expired_source", "stale_source"}


def test_claim_guardrails_require_owner_ack_and_bind_digest_handoff_and_dry_run(review_api):
    client, store = review_api
    actor = register(client)
    assert client.post("/api/pilot/workspaces", json={"name": "Claim Gate Lab"}, headers=HEADERS).is_success
    archive, _ = draft_archive()
    room = archive["rooms"][0]
    room["brand"]["bannedPhrases"] = "purchasing"
    thread = room["threads"][0]
    thread["working"].update(
        subject="A question about Thai rice for Longdan",
        body="Hello Longdan team,\n\nI’m writing to ask about Thai rice.\n\n"
             "Who handles purchasing for this category on your team? Would a short product overview be useful?"
             "\n\nBest regards,\nGolden Resources",
    )
    revision = save(client, actor, 0, archive)
    path = "/api/pilot/threads/thread-1/"
    first = client.get(path + "collaboration").json()
    assert first["workspaceRevision"] == revision
    assert first["guardrails"]["requiresAcknowledgement"] is True
    assert first["guardrails"]["ruleVersion"] == GUARDRAIL_RULE_VERSION
    assert any(issue["code"] == "banned_phrase" for issue in first["guardrails"]["issues"])
    assert not first["reviewable"]
    approve = {"version": first["version"], "reviewState": "approved", "subjectHash": first["subjectHash"]}
    assert client.patch(path + "collaboration", headers=HEADERS, json=approve).status_code == 409

    editor = TestClient(client.app, base_url="http://127.0.0.1:55224")
    editor_member = register(editor)["actor"]
    token = client.post("/api/pilot/workspaces/invitations", headers=HEADERS, json={
        "alias": editor_member["name"], "role": "editor",
    }).json()["token"]
    assert editor.post("/api/pilot/workspaces/invitations/accept", headers=HEADERS, json={"token": token}).is_success
    ack = {
        "version": first["version"], "subjectHash": first["subjectHash"],
        "ruleVersion": first["guardrails"]["ruleVersion"],
        "issueIds": first["guardrails"]["blockingIssueIds"],
        "reason": "Reviewed template phrasing against approved brand rules.",
    }
    denied = editor.post(path + "claim-ack", headers=HEADERS, json=ack)
    assert denied.status_code == 403
    wrong = client.post(path + "claim-ack", headers=HEADERS, json={**ack, "issueIds": []})
    assert wrong.status_code == 409
    acked = client.post(path + "claim-ack", headers=HEADERS, json=ack)
    assert acked.is_success, acked.text
    acked = acked.json()
    assert acked["guardrails"]["acknowledged"] is True and acked["reviewable"] is True
    assert acked["guardrails"]["acknowledgement"]["acknowledgedByName"] == actor["actor"]["name"]

    approved = client.patch(path + "collaboration", headers=HEADERS, json={
        "version": acked["version"], "reviewState": "approved", "subjectHash": acked["subjectHash"],
    })
    assert approved.is_success, approved.text
    approved = approved.json()
    certificate = approved["certificate"]
    assert certificate["payload"]["guardrailRuleVersion"] == GUARDRAIL_RULE_VERSION
    assert certificate["payload"]["guardrailIssueIds"] == first["guardrails"]["blockingIssueIds"]
    assert certificate["payload"]["claimAcknowledgement"]["reason"] == ack["reason"]
    assert fingerprint(certificate["payload"]) == certificate["sha256"]
    handoff = client.post(path + "handoff", headers=HEADERS, json={
        "version": approved["version"], "subjectHash": approved["subjectHash"],
    })
    assert handoff.is_success, handoff.text
    package = client.post(path + "outreach-package", headers=HEADERS, json={
        "version": approved["version"], "subjectHash": approved["subjectHash"],
    })
    assert package.is_success, package.text
    dry = client.post(path + "delivery/dry-run", headers=HEADERS, json={
        "version": approved["version"], "subjectHash": approved["subjectHash"],
    })
    assert dry.is_success, dry.text
    audit = client.get("/api/pilot/audit?action=thread.claim_acknowledged").json()["items"]
    assert audit and audit[0]["metadata"]["ruleVersion"] == GUARDRAIL_RULE_VERSION
    assert "purchasing" not in str(audit[0]["metadata"]) and "Hello Longdan" not in str(audit[0]["metadata"])

    assert "reason" not in audit[0]["metadata"]
    archive["rooms"][0]["threads"][0]["working"]["body"] += "\n\nPurchasing update."
    archive["rooms"][0]["threads"][0]["working"]["needsReview"] = True
    save(client, actor, revision, archive)
    after = client.get(path + "collaboration").json()
    assert not after["approvalValid"] and not after["guardrails"]["acknowledged"]
    assert after["guardrails"]["requiresAcknowledgement"] is True
