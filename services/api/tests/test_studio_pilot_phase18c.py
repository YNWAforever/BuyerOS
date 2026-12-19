"""Phase 18C: knowledge lifecycle, source-change alerts and claim guardrails."""
from copy import deepcopy

from fastapi import HTTPException
import pytest

from buyeros_api.studio_pilot.domain import validate_change
from buyeros_api.studio_pilot.insights import brand_insights
from buyeros_api.studio_pilot.knowledge_lifecycle import knowledge_lifecycle
from test_studio_pilot_domain import fixture, writer


def lifecycle_room():
    brand = {
        "id": "northstar", "name": "Northstar Advisory", "project": "UK", "market": "UK",
        "product": "Advisory", "positioning": "Outcome-led", "criteria": "COOs", "tone": "Direct",
        "exclusions": "", "approvedClaims": "99% uptime", "bannedPhrases": "guarantee",
        "glossary": "", "playbook": "services",
    }
    room = {
        "threads": [
            {"id": "t1", "title": "Old brief chat", "stage": "document", "log": [
                {"by": "user", "text": "What uptime?", "citations": [
                    {"docId": "d1", "docName": "brief.md", "docVersion": 1, "chunkId": "c1",
                     "excerpt": "Old fact"}]}]},
            {"id": "t2", "title": "Removed source chat", "stage": "document", "log": [
                {"by": "user", "text": "What changed?", "citations": [
                    {"docId": "gone", "docName": "gone.md", "docVersion": 1, "chunkId": "c1",
                     "excerpt": "Removed fact"}]}]},
        ],
        "documents": [
            {"id": "d1", "name": "brief.md", "kind": "file", "sourceType": "md", "date": "2026-12-01",
             "version": 2, "reviewBy": "2026-12-01", "owner": "A", "characters": 50,
             "chunks": [{"id": "c1", "text": "We guarantee 95% uptime within 12 hours."}]},
            {"id": "d2", "name": "current.md", "kind": "file", "sourceType": "md", "date": "2026-12-01",
             "version": 1, "reviewBy": "2026-12-30", "characters": 20,
             "chunks": [{"id": "c1", "text": "Current approved information."}]},
            {"id": "d3", "name": "noreview.md", "kind": "file", "sourceType": "md", "date": "2026-12-01",
             "version": 1, "characters": 20, "chunks": [{"id": "c1", "text": "No review date."}]},
        ],
        "knowledgeEntries": [
            {"id": "k1", "role": "offer", "title": "Stale answer", "body": "We offer certified delivery.",
             "sensitive": False, "status": "approved", "version": 1, "authorId": "a",
             "approvedBy": "b", "approvedAt": "2026-12-01T00:00:00Z", "reviewBy": "2026-12-05"},
            {"id": "k2", "role": "offer", "title": "Due soon answer", "body": "Due soon.",
             "sensitive": False, "status": "approved", "version": 1, "authorId": "a",
             "approvedBy": "b", "approvedAt": "2026-12-01T00:00:00Z", "reviewBy": "2026-12-30"},
            {"id": "k3", "role": "offer", "title": "Pending answer", "body": "Waiting.",
             "sensitive": False, "status": "in_review", "version": 1, "authorId": "a"},
            {"id": "k4", "role": "offer", "title": "Expired answer", "body": "Old.",
             "sensitive": False, "status": "expired", "version": 1, "authorId": "a"},
            {"id": "k5", "role": "offer", "title": "Missing review", "body": "No date.",
             "sensitive": False, "status": "approved", "version": 1, "authorId": "a",
             "approvedBy": "b", "approvedAt": "2026-12-01T00:00:00Z"},
        ],
    }
    return room, brand


def test_knowledge_lifecycle_flags_stale_items_source_changes_claims_and_numeric_conflicts():
    room, brand = lifecycle_room()
    lifecycle = knowledge_lifecycle(room, brand, today="2026-12-20")
    assert lifecycle["reviewWindowDays"] == 14
    assert [item["id"] for item in lifecycle["staleDocuments"]] == ["d1"]
    assert [item["id"] for item in lifecycle["dueSoonDocuments"]] == ["d2"]
    assert [item["id"] for item in lifecycle["missingReviewDocuments"]] == ["d3"]
    assert [item["id"] for item in lifecycle["staleKnowledge"]] == ["k1"]
    assert [item["id"] for item in lifecycle["dueSoonKnowledge"]] == ["k2"]
    assert [item["id"] for item in lifecycle["pendingKnowledgeReview"]] == ["k3"]
    assert [item["id"] for item in lifecycle["expiredKnowledge"]] == ["k4"]
    assert [item["id"] for item in lifecycle["missingReviewKnowledge"]] == ["k5"]
    assert {(item["threadId"], item["state"]) for item in lifecycle["sourceChanges"]} == {
        ("t1", "updated"), ("t2", "removed"),
    }
    kinds = {(item["kind"], item["term"].casefold()) for item in lifecycle["claimConflicts"]}
    assert ("banned_phrase", "guarantee") in kinds
    assert ("unapproved_claim", "certified") in kinds
    assert lifecycle["numericConflicts"]
    conflict = lifecycle["numericConflicts"][0]
    assert conflict["unit"] == "%" and set(conflict["values"]) == {"95", "99"}
    assert "uptime" in conflict["sharedTerm"]
    counts = lifecycle["counts"]
    assert counts["sourceChanges"] == 2
    assert counts["claimConflicts"] >= 2
    assert counts["totalAlerts"] > 0

    insights = brand_insights({**room, "opportunities": [], "followups": []}, brand, 1)
    assert insights["documents"]["lifecycle"]["counts"] == counts
    assert "knowledge_review_overdue" in insights["warnings"]
    assert "knowledge_review_due_soon" in insights["warnings"]
    assert "knowledge_pending_review" in insights["warnings"]
    assert "source_changed_in_chat" in insights["warnings"]
    assert "claim_guardrail" in insights["warnings"]
    assert "numeric_conflict" in insights["warnings"]


def test_conversation_knowledge_suggestions_must_enter_review_with_a_known_thread():
    stored = validate_change(writer, None, fixture())
    base = deepcopy(stored)
    entry = {
        "id": "ks-1", "role": "objection", "title": "Pricing question from chat",
        "body": "Approved response draft", "owner": "Owner", "reviewBy": "2026-12-31",
        "sensitive": False, "status": "in_review", "version": 1, "authorId": "sam",
        "suggestedFrom": "thread-1",
    }
    base["rooms"][0]["knowledgeEntries"] = [entry]
    validated = validate_change(writer, stored, base)
    assert validated["rooms"][0]["knowledgeEntries"][0]["status"] == "in_review"
    approved = deepcopy(base)
    approved["rooms"][0]["knowledgeEntries"][0].update({
        "status": "approved", "approvedBy": "sam", "approvedAt": "2026-12-20T00:00:00Z",
    })
    with pytest.raises(HTTPException) as denied:
        validate_change(writer, stored, approved)
    assert denied.value.detail == "knowledge_suggestion_review"
    bad_source = deepcopy(base)
    bad_source["rooms"][0]["knowledgeEntries"][0]["suggestedFrom"] = "missing-thread"
    with pytest.raises(HTTPException) as denied:
        validate_change(writer, stored, bad_source)
    assert denied.value.detail == "knowledge_source"
    # Owner snapshots retain already-approved legacy entries that originally came from chat.
    imported = validate_change(writer, None, approved, importing=True)
    assert imported["rooms"][0]["knowledgeEntries"][0]["status"] == "approved"
