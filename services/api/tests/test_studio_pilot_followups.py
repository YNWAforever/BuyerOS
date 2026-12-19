from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from buyeros_api.studio_pilot.domain import read_view, validate_change
from test_studio_pilot_domain import fixture, writer


def with_followup():
    data = fixture()
    room = data["rooms"][0]
    room["opportunities"] = [{
        "id": "deal-jasmine", "buyerId": "B01", "brandId": "golden", "buyerVersion": 1,
        "name": "Jasmine rice", "events": [{
            "id": "update-one", "kind": "update", "date": "2026-12-14T00:00:00Z",
            "stage": "evaluation", "note": "Samples received", "requirements": "",
            "questions": "", "action": "Ask for tasting feedback", "timing": "",
            "gaps": ["feedback"], "topics": ["samples"],
        }],
    }]
    room["followups"] = [{
        "id": "followup-one", "dealId": "deal-jasmine", "eventId": "update-one",
        "dueDate": "2026-12-15", "status": "open", "date": "2026-12-14T10:00:00Z",
    }]
    return data


def test_append_only_followup_is_accepted_and_preserved():
    initial = with_followup()
    stored = validate_change(writer, None, initial)
    assert stored["rooms"][0]["followups"] == initial["rooms"][0]["followups"]

    changed = deepcopy(stored)
    changed["rooms"][0]["followups"].append({
        "id": "followup-two", "dealId": "deal-jasmine", "eventId": "update-one",
        "dueDate": "2026-12-16", "status": "open", "date": "2026-12-15T10:00:00Z",
    })
    assert validate_change(writer, stored, changed)["rooms"][0]["followups"][-1]["id"] == "followup-two"


@pytest.mark.parametrize("patch", [
    {"dueDate": "2026-13-40"},
    {"eventId": "missing"},
    {"dealId": "missing"},
    {"status": "paused"},
])
def test_invalid_followups_fail_closed(patch):
    data = with_followup()
    data["rooms"][0]["followups"][0].update(patch)
    with pytest.raises(HTTPException):
        validate_change(writer, None, data)


def test_existing_followup_records_cannot_be_rewritten():
    stored = validate_change(writer, None, with_followup())
    changed = deepcopy(stored)
    changed["rooms"][0]["followups"][0]["dueDate"] = "2026-12-20"
    with pytest.raises(HTTPException):
        validate_change(writer, stored, changed)


def test_viewer_cannot_change_followups():
    viewer = SimpleNamespace(id="alex", role="viewer", policy={})
    with pytest.raises(HTTPException):
        validate_change(viewer, None, with_followup())


def test_revoked_buyer_hides_opportunity_and_followup():
    stored = validate_change(writer, None, with_followup())
    restricted = SimpleNamespace(id="sam", role="operator", policy={"revokedBuyers": ["B01"]})
    visible = read_view(restricted, stored)["rooms"][0]
    assert visible.get("opportunities", []) == []
    assert visible.get("followups", []) == []


def test_outreach_outcome_and_channel_are_stored_together():
    data = with_followup()
    data["rooms"][0]["followups"][0].update(status="done", channel="email", result="no_response")
    stored = validate_change(writer, None, data)
    assert stored["rooms"][0]["followups"][0] == data["rooms"][0]["followups"][0]

    for patch in ({"result": "maybe"}, {"channel": "fax"},
                  {"status": "open", "channel": "email", "result": "replied"},
                  {"status": "done", "channel": "email"}):
        broken = with_followup()
        broken["rooms"][0]["followups"][0].update(patch)
        with pytest.raises(HTTPException):
            validate_change(writer, None, broken)


def simulated_outreach():
    data = with_followup()
    data["rooms"][0]["followups"][0].update(
        status="done", channel="email", result="sent", simulation=True,
        threadId="thread-1", draftId="d1", draftVersion=0, subject="Approved subject", body="Approved body",
        approvalDigest="a" * 64, packageDigest="b" * 64,
    )
    return data


def test_simulation_outreach_is_bound_to_an_approval_and_reply_links_to_it():
    stored = validate_change(writer, None, simulated_outreach())
    first = stored["rooms"][0]["followups"][0]
    assert first["simulation"] is True and first["approvalDigest"] == "a" * 64
    reply = {**first, "id": "followup-reply", "result": "replied", "replyToOutreachId": first["id"],
             "date": "2026-12-16T09:00:00Z", "simulation": None, "threadId": None, "draftId": None,
             "draftVersion": None, "subject": None, "body": None, "approvalDigest": None, "packageDigest": None}
    reply.pop("simulation")
    stored = validate_change(writer, stored, {**stored, "rooms": [{**stored["rooms"][0],
        "followups": [first, reply]}]})
    assert stored["rooms"][0]["followups"][-1]["replyToOutreachId"] == first["id"]
    for patch in (
        {"draftVersion": None}, {"channel": "whatsapp"}, {"result": "no_response"},
        {"approvalDigest": None}, {"simulation": False}, {"packageDigest": None},
    ):
        broken = simulated_outreach()
        broken["rooms"][0]["followups"][0].update(patch)
        with pytest.raises(HTTPException):
            validate_change(writer, None, broken)
    for patch in ({"replyToOutreachId": "missing"}, {"replyToOutreachId": first["id"]}, {"result": "sent"}):
        broken = {"rooms": [{**stored["rooms"][0], "followups": [first, {**reply, **patch}]}]}
        if patch.get("replyToOutreachId") == first["id"]:
            broken["rooms"][0]["followups"][1] = {**reply, **patch, "id": first["id"], "replyToOutreachId": first["id"]}
        with pytest.raises(HTTPException):
            validate_change(writer, stored, {**stored, **broken})


def with_cadence_event():
    data = with_followup()
    data["rooms"][0]["opportunities"][0]["ownerId"] = "member-11111111-1111-1111-1111-111111111111"
    data["rooms"][0]["cadenceEvents"] = [{
        "id": "cadence-one", "dealId": "deal-jasmine", "action": "pause", "reason": "Buyer requested a pause",
        "date": "2026-12-16T01:00:00Z",
    }]
    return data


def test_cadence_events_are_append_only_and_validate_actions():
    stored = validate_change(writer, None, with_cadence_event())
    assert stored["rooms"][0]["opportunities"][0]["ownerId"].startswith("member-")
    assert stored["rooms"][0]["cadenceEvents"][0]["action"] == "pause"
    changed = deepcopy(stored)
    changed["rooms"][0]["cadenceEvents"].append({
        "id": "cadence-two", "dealId": "deal-jasmine", "touch": 1, "action": "skip",
        "reason": "Not relevant for this buyer", "date": "2026-12-16T02:00:00Z",
    })
    assert validate_change(writer, stored, changed)["rooms"][0]["cadenceEvents"][-1]["id"] == "cadence-two"
    rewritten = deepcopy(stored)
    rewritten["rooms"][0]["cadenceEvents"][0]["reason"] = "Changed"
    with pytest.raises(HTTPException):
        validate_change(writer, stored, rewritten)
    for bad in (
        {"dealId": "missing"}, {"reason": " "}, {"action": "skip"},
        {"action": "pause", "touch": 1}, {"action": "delete"},
    ):
        invalid = with_cadence_event()
        invalid["rooms"][0]["cadenceEvents"][0].update(bad)
        with pytest.raises(HTTPException):
            validate_change(writer, None, invalid)


def knowledge_entry(**changes):
    entry = {
        "id": "knowledge-one", "role": "objection", "title": "Pricing concern",
        "body": "Offer a scoped discovery call before discussing fees.", "sensitive": True,
        "status": "approved", "version": 1, "authorId": "member-author",
        "approvedBy": "member-reviewer", "approvedAt": "2026-12-16T01:00:00Z",
    }
    entry.update(changes)
    return entry


def test_knowledge_entries_enforce_separate_reviewer_for_sensitive_claims_and_new_versions():
    data = with_followup()
    data["rooms"][0]["brand"]["approvalPolicy"] = "separate_reviewer"
    data["rooms"][0]["knowledgeEntries"] = [knowledge_entry()]
    stored = validate_change(writer, None, data)
    assert stored["rooms"][0]["knowledgeEntries"][0]["approvedBy"] == "member-reviewer"
    for bad in (
        knowledge_entry(approvedBy="member-author"),
        knowledge_entry(approvedBy=None, approvedAt=None),
        knowledge_entry(status="draft"),
    ):
        invalid = with_followup()
        invalid["rooms"][0]["brand"]["approvalPolicy"] = "separate_reviewer"
        invalid["rooms"][0]["knowledgeEntries"] = [bad]
        with pytest.raises(HTTPException):
            validate_change(writer, None, invalid)
    changed = deepcopy(stored)
    changed["rooms"][0]["knowledgeEntries"][0].update(body="Updated wording.", status="draft",
                                                       approvedBy=None, approvedAt=None)
    with pytest.raises(HTTPException):
        validate_change(writer, stored, changed)
    changed["rooms"][0]["knowledgeEntries"][0]["version"] = 2
    assert validate_change(writer, stored, changed)["rooms"][0]["knowledgeEntries"][0]["version"] == 2


def with_mailbox():
    data = with_followup()
    room = data["rooms"][0]
    room["buyerContacts"] = [{
        "buyerId": "B01", "buyerVersion": 1, "email": "buyer@example.com",
        "date": "2026-12-14T10:00:00Z",
    }]
    room["mailboxItems"] = [{
        "id": "mail-item-one", "threadId": "thread-one", "sender": "buyer@example.com",
        "senderName": "Buyer", "subject": "Samples", "receivedAt": "2026-12-14T09:00:00Z",
        "buyerId": "B01", "state": "review",
    }]
    return data


def test_confirmed_mailbox_contact_and_metadata_are_accepted():
    data = validate_change(writer, None, with_mailbox())
    changed = deepcopy(data)
    changed["rooms"][0]["mailboxItems"][0]["state"] = "dismissed"
    stored = validate_change(writer, data, changed)
    assert stored["rooms"][0]["mailboxItems"][0]["state"] == "dismissed"


def test_mailbox_reply_requires_prior_email_and_cannot_be_reassigned():
    data = with_mailbox()
    room = data["rooms"][0]
    room["mailboxItems"][0].update(messageId="message-one")
    room["followups"][0].update(status="done",channel="email",result="no_response",date="2026-12-13T09:00:00Z")
    original = validate_change(writer, None, data)
    changed = deepcopy(original)
    changed["rooms"][0]["mailboxItems"][0].update(state="recorded", outreachId="followup-one")
    saved = validate_change(writer, original, changed)
    assert saved["rooms"][0]["followups"] == room["followups"]
    with pytest.raises(HTTPException):
        validate_change(writer, saved, original)
    for patch in ({"channel":"call"}, {"date":"2026-12-15T01:00:00Z"}, {"result":"lost"}):
        initial = deepcopy(original)
        initial["rooms"][0]["followups"][0].update(patch)
        invalid = deepcopy(initial)
        invalid["rooms"][0]["mailboxItems"] = changed["rooms"][0]["mailboxItems"]
        with pytest.raises(HTTPException):
            validate_change(writer, initial, invalid)


def test_mailbox_rejects_unconfirmed_sender_and_identity_changes():
    broken = with_mailbox()
    broken["rooms"][0]["mailboxItems"][0]["sender"] = "other@example.com"
    with pytest.raises(HTTPException):
        validate_change(writer, None, broken)
    stored = validate_change(writer, None, with_mailbox())
    changed = deepcopy(stored)
    changed["rooms"][0]["mailboxItems"][0]["subject"] = "Rewritten"
    with pytest.raises(HTTPException):
        validate_change(writer, stored, changed)


def test_revoked_buyer_hides_contact_and_assigned_mail():
    stored = validate_change(writer, None, with_mailbox())
    restricted = SimpleNamespace(id="sam", role="operator", policy={"revokedBuyers": ["B01"]})
    visible = read_view(restricted, stored)["rooms"][0]
    assert visible.get("buyerContacts", []) == []
    assert visible.get("mailboxItems", []) == []


def test_one_sender_address_cannot_be_assigned_to_two_buyers():
    data = with_mailbox()
    room = data["rooms"][0]
    room["buyerContacts"].append({
        "buyerId": "B02", "buyerVersion": 1, "email": "BUYER@example.com",
        "date": "2026-12-14T11:00:00Z",
    })
    with pytest.raises(HTTPException):
        validate_change(writer, None, data)
