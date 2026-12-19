import uuid

import psycopg
import pytest
from fastapi.testclient import TestClient

from buyeros_api.studio_pilot.collaboration import fingerprint
from test_studio_pilot_domain import fixture
from test_studio_pilot_review_approval import HEADERS, ORIGIN, draft_archive, register, review_api, save

THREAD = "/api/pilot/threads/thread-1/"
REVIEW = THREAD + "collaboration"
PREFERENCES = "/api/pilot/notifications/preferences"
TEAM = "/api/pilot/workspaces"


def join(owner):
    editor = TestClient(owner.app, base_url=ORIGIN)
    member = register(editor)["actor"]
    token = owner.post(TEAM + "/invitations", headers=HEADERS, json={
        "alias": member["name"], "role": "editor",
    }).json()["token"]
    assert editor.post(TEAM + "/invitations/accept", headers=HEADERS, json={"token": token}).is_success
    return editor, member


def decide(client, review, state="approved", assignee=None):
    return client.patch(REVIEW, headers=HEADERS, json={
        "subjectHash": review["subjectHash"], "version": review["version"],
        "reviewState": state, "assignedActorId": assignee,
    })


def team(client, **policy):
    owner = register(client)
    workspace = client.post(TEAM, json={"name": "Review QA"}, headers=HEADERS).json()
    archive, _ = draft_archive()
    archive["rooms"][0]["brand"].update(policy)
    save(client, owner, 0, archive)
    return owner, workspace, archive


def test_two_independent_signers_and_offboarding(review_api):
    client, store = review_api
    owner, workspace, archive = team(client, approvalPolicy="separate_reviewer", requireSecondApproval=True)
    first, member = join(client)
    second, _ = join(client)
    initial = first.get(REVIEW).json()
    assert initial["draftAuthorId"] == owner["actor"]["id"]
    assert decide(client, initial).status_code == 403
    pending = decide(first, initial).json()
    assert pending["approvalPending"] and not pending["approvalValid"]
    assert decide(first, pending).status_code == 409
    assert decide(second, initial).status_code == 409
    approved = decide(second, pending).json()
    assert approved["approvalValid"] and len(approved["approvalSignatures"]) == 2
    record = approved["certificate"]
    assert fingerprint(record["payload"]) == record["sha256"]
    assert record["payload"]["subjectHash"] == initial["subjectHash"]
    assert record["payload"]["workspaceId"] == workspace["id"]
    assert len(record["payload"]["signatures"]) == 2
    changed = client.patch(TEAM + "/members/" + member["id"], headers=HEADERS,
                           json={"version": 1, "active": False, "role": "editor"})
    assert changed.is_success, changed.text
    revoked = client.get(REVIEW).json()
    assert not revoked["approvalValid"] and not revoked["certificate"] and not revoked["approvalSignatures"]
    assert not second.get("/api/pilot/reviews").json()["items"][0]["approvalValid"]
    with store.connect() as conn:
        assert conn.execute("SELECT digest FROM studio_pilot.approval_records WHERE workspace_id=%s",
                            (workspace["id"],)).fetchone()["digest"] == record["sha256"]
    assert {"teammate_joined", "first_review", "first_approval"} <= set(client.get("/api/pilot/onboarding").json()["events"])


def test_edits_reverts_owner_policy_and_reset_start_new_review(review_api):
    client, _ = review_api
    owner, _, archive = team(client, requireSecondApproval=True)
    editor, member = join(client)
    room = archive["rooms"][0]
    room["brand"]["requireSecondApproval"] = False
    blocked = editor.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": member["id"], "expected": 1, "operation": str(uuid.uuid4()), "archive": archive,
    })
    assert blocked.status_code == 403
    room["brand"]["requireSecondApproval"] = True
    pending = decide(editor, client.get(REVIEW).json()).json()
    assert decide(client, pending, "changes_requested").json()["approvalSignatures"] == []
    pending = decide(editor, client.get(REVIEW).json()).json()
    document = room["documents"][0]
    document["version"] = 2
    save(client, owner, 1, archive)
    document["version"] = 1
    save(client, owner, 2, archive)
    assert decide(client, pending).status_code == 409
    latest = client.get(REVIEW).json()
    assert not latest["approvalSignatures"] and latest["draftAuthorId"] == owner["actor"]["id"]
    assert decide(editor, latest).json()["approvalPending"]
    room["brand"]["approvalPolicy"] = "separate_reviewer"
    save(client, owner, 3, archive)
    assert client.get(REVIEW).json()["approvalSignatures"] == []


def test_bound_suggestion_snapshot_and_sensitive_wording(review_api):
    client, _ = review_api
    owner, _, archive = team(client, bannedPhrases="risk-free")
    review = decide(client, client.get(REVIEW).json()).json()
    draft = archive["rooms"][0]["threads"][0]["working"]
    comment = {"body": "Please simplify", "subjectHash": review["subjectHash"], "suggestion": "small",
               "anchor": {"field": "body", "text": "private"}}
    assert client.post(THREAD + "comments", json={**comment, "anchor": {"field": "body", "text": "absent"}},
                       headers=HEADERS).status_code == 409
    assert client.post(THREAD + "comments", json=comment, headers=HEADERS).is_success
    original = draft["body"]
    draft.update(body="100% risk-free", needsReview=True)
    save(client, owner, 1, archive)
    current = client.get(REVIEW).json()
    assert current["previousApproval"]["body"] == original
    assert current["comments"][0]["outdated"] and current["comments"][0]["suggestion"] == "small"
    assert {item["code"] for item in current["warnings"]} >= {"banned_phrase", "unconfirmed_claim"}
    assert not current["reviewable"] and decide(client, current).status_code == 409
    assert not current["certificate"]


def test_notification_preferences_transfer_and_audit_isolation(review_api):
    client, _ = review_api
    owner, workspace, _ = team(client)
    editor, member = join(client)
    assert not editor.get(PREFERENCES).json()["email"]
    assert editor.patch(PREFERENCES, headers=HEADERS, json={"quietStart": 12}).status_code == 422
    prefs = {"assignment": False, "quietStart": 22, "quietEnd": 8, "timezone": "Asia/Hong_Kong"}
    assert editor.patch(PREFERENCES, headers=HEADERS, json=prefs).is_success
    assert not editor.get(PREFERENCES).json()["assignment"] and client.get(PREFERENCES).json()["assignment"]
    decide(client, client.get(REVIEW).json(), "in_review", member["id"])
    assert not editor.get("/api/pilot/notifications").json()["items"]
    transfer = {"actorId": member["id"], "workspaceId": workspace["id"], "version": 1}
    assert editor.post(TEAM + "/transfer", headers=HEADERS, json=transfer).status_code == 403
    assert client.post(TEAM + "/transfer", headers=HEADERS, json={**transfer, "version": 99}).status_code == 409
    assert client.post(TEAM + "/transfer", headers=HEADERS, json=transfer).is_success
    assert client.get("/api/pilot/audit?export=true").status_code == 403
    log = editor.get("/api/pilot/audit?export=true&action=workspace.ownership_transferred").json()
    assert len(log["items"]) == 1 and log["items"][0]["actor"] == owner["actor"]["name"]
    assert editor.get("/api/pilot/audit?dateFrom=2026-02-31").status_code == 422
    assert editor.post(TEAM, json={"name": "Different team"}, headers=HEADERS).is_success
    assert editor.get(PREFERENCES).json()["assignment"]
    assert editor.get("/api/pilot/audit?action=workspace.ownership_transferred").json()["items"] == []
    assert not editor.get(REVIEW).is_success


def test_no_draft_review_and_unattributed_legacy_content(review_api):
    client, store = review_api
    owner = register(client)
    workspace = client.post(TEAM, json={"name": "Legacy QA"}, headers=HEADERS).json()
    save(client, owner, 0, fixture())
    assert client.get(REVIEW).json()["draftAuthorId"] is None
    archive, _ = draft_archive()
    save(client, owner, 1, archive)
    with store.connect() as conn:
        conn.execute("DELETE FROM studio_pilot.draft_authors WHERE workspace_id=%s", (workspace["id"],))
    archive["rooms"][0]["brand"]["approvalPolicy"] = "separate_reviewer"
    save(client, owner, 2, archive)
    review = client.get(REVIEW).json()
    assert review["draftAuthorId"] is None and decide(client, review).status_code == 403


def test_only_current_selected_source_passages_can_be_attached(review_api):
    client, _ = review_api
    owner, _, archive = team(client)
    room = archive["rooms"][0]
    document = room["documents"][0]
    chunk = document["chunks"][0]
    anchor = {"field": "passage", "text": chunk["text"], "docId": document["id"],
              "docVersion": 1, "chunkId": chunk["id"]}
    comment = {"body": "Check this passage", "subjectHash": client.get(REVIEW).json()["subjectHash"]}
    response = client.post(THREAD + "comments", json={**comment, "anchor": anchor}, headers=HEADERS)
    assert response.json()["comment"]["anchor"] == anchor
    for change in ({"text": "Different"}, {"docVersion": 2}, {"docId": "other"}, {"chunkId": "missing"}):
        assert client.post(THREAD + "comments", json={**comment, "anchor": {**anchor, **change}},
                           headers=HEADERS).status_code == 409
    room["threads"][0]["sourceIds"] = []
    save(client, owner, 1, archive)
    current = client.get(REVIEW).json()
    assert current["comments"][0]["outdated"]
    assert client.post(THREAD + "comments", json={**comment, "anchor": anchor, "subjectHash": current["subjectHash"]},
                       headers=HEADERS).status_code == 409


def test_reviewer_loses_brand_access_and_record_stays_immutable(review_api):
    client, store = review_api
    _, workspace, _ = team(client, approvalPolicy="separate_reviewer")
    editor, member = join(client)
    assert decide(editor, editor.get(REVIEW).json()).json()["approvalValid"]
    with store.connect() as conn:
        conn.execute("UPDATE studio_pilot.actors SET policy = %s WHERE id = %s",
                     ('{"deniedBrands":["golden"]}', member["id"]))
    assert not client.get(REVIEW).json()["approvalValid"]
    assert not editor.get(REVIEW).is_success
    with store.connect() as conn:
        conn.execute("SET LOCAL ROLE studio_pilot_app")
        store._scope(conn, member["id"], str(uuid.uuid4()))
        assert conn.execute("SELECT 1 FROM studio_pilot.approval_records").fetchone() is None
        store._scope(conn, member["id"], workspace["id"])
        assert conn.execute("SELECT count(*) AS total FROM studio_pilot.approval_records").fetchone()["total"] == 1
        with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
            conn.execute("UPDATE studio_pilot.approval_records SET digest = 'invalid'")


def test_same_member_preferences_isolated_by_workspace(review_api):
    client, store = review_api
    owner, workspace, _ = team(client)
    assert client.patch(PREFERENCES, headers=HEADERS, json={"digest": False}).is_success
    assert client.patch(PREFERENCES, headers=HEADERS, json={"email": True}).status_code == 422
    other = client.post(TEAM, json={"name": "Other workspace"}, headers=HEADERS).json()
    assert client.get(PREFERENCES).json()["digest"]
    with store.connect() as conn:
        conn.execute("SET LOCAL ROLE studio_pilot_app")
        store._scope(conn, owner["actor"]["id"], other["id"])
        assert conn.execute("SELECT 1 FROM studio_pilot.notification_preferences WHERE workspace_id=%s",
                            (workspace["id"],)).fetchone() is None


def test_outreach_package_requires_live_approval_and_only_prepares_simulation(review_api):
    client, store = review_api
    owner, workspace, archive = team(client)
    approved = decide(client, client.get(REVIEW).json()).json()
    path = THREAD + "outreach-package"
    body = {"version": approved["version"], "subjectHash": approved["subjectHash"]}
    response = client.post(path, json=body, headers=HEADERS)
    assert response.is_success, response.text
    result = response.json()
    package = result["package"]
    assert package["simulation"] is True and package["sent"] is False and package["channel"] == "email"
    assert package["draft"]["subject"] == archive["rooms"][0]["threads"][0]["working"]["subject"]
    assert package["draft"]["body"] == archive["rooms"][0]["threads"][0]["working"]["body"]
    assert package["approvalDigest"] == approved["certificate"]["sha256"]
    assert package["threadId"] == "thread-1" and package["recipientName"]
    assert result["digest"] == fingerprint(package)
    assert package["sources"][0]["version"] == 1
    dry = client.post(THREAD + "delivery/dry-run", json=body, headers=HEADERS)
    assert dry.is_success, dry.text
    blocked = dry.json()
    assert blocked["status"] == "blocked" and blocked["reason"] == "recipient_unavailable"
    assert blocked["attempts"] == 0 and blocked["sent"] is False and blocked["mode"] == "dry_run"
    with store.connect() as conn:
        assert conn.execute("SELECT count(*) AS total FROM studio_pilot.mail_outbox WHERE workspace_id=%s",
                            (workspace["id"],)).fetchone()["total"] == 0
    archive["rooms"][0]["threads"][0]["working"]["body"] += " Changed."
    archive["rooms"][0]["threads"][0]["working"]["needsReview"] = True
    save(client, owner, 1, archive)
    assert client.post(path, json=body, headers=HEADERS).status_code == 409
    assert client.post(THREAD + "delivery/dry-run", json=body, headers=HEADERS).status_code == 409


def test_delivery_dry_run_accepts_local_provider_after_confirmed_recipient(review_api):
    client, store = review_api
    owner, workspace, archive = team(client)
    archive["rooms"][0]["buyerContacts"] = [{
        "buyerId": "B01", "buyerVersion": 1, "email": "buyer@example.test", "date": "2026-12-15",
    }]
    save(client, owner, 1, archive)
    approved = decide(client, client.get(REVIEW).json()).json()
    body = {"version": approved["version"], "subjectHash": approved["subjectHash"]}
    first = client.post(THREAD + "delivery/dry-run", json=body, headers=HEADERS)
    assert first.is_success, first.text
    receipt = first.json()
    assert receipt["status"] == "dry_run_accepted" and receipt["provider"] == "dry-run"
    assert receipt["simulation"] is True and receipt["sent"] is False and receipt["deliveredByBuyerOS"] is False
    assert receipt["checks"] == {"approval": True, "recipient": True, "suppressed": True, "dryRunOnly": True}
    second = client.post(THREAD + "delivery/dry-run", json=body, headers=HEADERS).json()
    assert second["providerRef"] == receipt["providerRef"]
    assert second["idempotencyKey"] == receipt["idempotencyKey"]
    with store.connect() as conn:
        assert conn.execute("SELECT count(*) AS total FROM studio_pilot.mail_outbox WHERE workspace_id=%s",
                            (workspace["id"],)).fetchone()["total"] == 0


def test_health_live_and_ready_expose_no_tenant_data(review_api):
    client, _ = review_api
    identified = client.get("/health/live", headers={"X-Request-ID": "qa-request-123"})
    assert identified.json() == {"status": "live", "service": "buyeros-studio"}
    assert identified.headers["x-request-id"] == "qa-request-123"
    untrusted = client.get("/health/live", headers={"X-Request-ID": "bad value with spaces"})
    assert untrusted.headers["x-request-id"] != "bad value with spaces" and len(untrusted.headers["x-request-id"]) == 32
    ready = client.get("/health/ready")
    assert ready.status_code == 200
    assert ready.json()["status"] == "ready" and ready.json()["database"] is True
    assert set(ready.json()) == {"status", "database", "worker"}
