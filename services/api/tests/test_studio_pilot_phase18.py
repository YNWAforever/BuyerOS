"""Phase 18A/18B: structured follow-up outcomes and sample-gated learning."""
from copy import deepcopy
import uuid

from fastapi import HTTPException
import pytest

from buyeros_api.studio_pilot.domain import validate_change
from buyeros_api.studio_pilot.insights import brand_insights
from test_studio_pilot_domain import fixture, writer
from test_studio_pilot_opportunities import deal


def test_structured_outcome_fields_validate_append_only_and_reject_bad_combinations():
    stored = validate_change(writer, None, fixture())
    base = deepcopy(stored)
    room = base["rooms"][0]
    room["opportunities"] = [deal("phase18", "Advisory pilot", "B01")]
    stored = validate_change(writer, stored, base)
    changed = deepcopy(stored)
    record = {
        "id": "out-phase18", "dealId": "phase18", "eventId": "one", "dueDate": "2026-12-16",
        "status": "done", "date": "2026-12-16T01:00:00Z", "channel": "email", "result": "lost",
        "stage": "evaluation", "touch": 2, "outcomeReason": "budget",
    }
    changed["rooms"][0]["followups"] = [record]
    validated = validate_change(writer, stored, changed)
    saved = validated["rooms"][0]["followups"][0]
    assert saved["stage"] == "evaluation" and saved["touch"] == 2 and saved["outcomeReason"] == "budget"

    bad = deepcopy(stored)
    bad["rooms"][0]["followups"] = [{**record, "status": "open", "touch": 1}]
    with pytest.raises(HTTPException):
        validate_change(writer, stored, bad)
    bad = deepcopy(stored)
    bad["rooms"][0]["followups"] = [{**record, "result": "sent", "outcomeReason": "budget"}]
    with pytest.raises(HTTPException):
        validate_change(writer, stored, bad)
    bad = deepcopy(stored)
    bad["rooms"][0]["followups"] = [{**record, "touch": 5}]
    with pytest.raises(HTTPException):
        validate_change(writer, stored, bad)


def _learning_room():
    brand = {
        "id": "northstar", "name": "Northstar Advisory", "project": "UK", "market": "UK",
        "product": "Advisory", "positioning": "Outcome-led", "criteria": "COOs", "tone": "Direct",
        "exclusions": "", "glossary": "Cadence = 節奏", "approvedClaims": "Weekly cadence",
        "bannedPhrases": "", "playbook": "services",
        "playbookConfig": {"version": 2, "base": "services", "name": "Northstar v2"},
    }
    history = [{"version": 1, "base": "services", "name": "Northstar v1"},
               {"version": 2, "base": "services", "name": "Northstar v2"}]
    opportunities = []
    followups = []
    cases = [
        ("d1", 1, "ev-d1", "discovery"), ("d2", 1, "ev-d2", "discovery"),
        ("d3", 1, "ev-d3", "discovery"), ("d4", 1, "ev-d4", "proposal"),
        ("d5", 2, "ev-d5", "discovery"), ("d6", 2, "ev-d6", "discovery"),
        ("d7", 2, "ev-d7", "discovery"),
    ]
    for deal_id, version, event_id, stage in cases:
        opportunities.append({
            "id": deal_id, "brandId": "northstar", "buyerId": "B01", "buyerVersion": 1,
            "name": f"Private {deal_id}", "playbookVersion": version,
            "events": [{"id": event_id, "kind": "update", "date": "2026-12-10T00:00:00Z",
                        "stage": stage, "note": "Private note", "requirements": "", "questions": "",
                        "action": "", "timing": "", "gaps": [], "topics": []}],
        })
        followups.append({
            "id": f"out1-{deal_id}", "dealId": deal_id, "eventId": event_id,
            "dueDate": "2026-12-10", "status": "done", "date": "2026-12-10T01:00:00Z",
            "channel": "email", "result": "sent", "stage": stage, "touch": 1,
        })
        if deal_id in {"d1", "d2", "d3"}:
            followups.append({
                "id": f"res-{deal_id}", "dealId": deal_id, "eventId": event_id,
                "dueDate": "2026-12-10", "status": "done", "date": "2026-12-11T01:00:00Z",
                "channel": "email", "result": "lost", "stage": "discovery", "touch": 1,
                "replyToOutreachId": f"out1-{deal_id}", "outcomeReason": "budget",
            })
        if deal_id == "d4":
            followups.append({
                "id": "out2-d4", "dealId": deal_id, "eventId": event_id,
                "dueDate": "2026-12-14", "status": "done", "date": "2026-12-14T01:00:00Z",
                "channel": "email", "result": "sent", "stage": "proposal", "touch": 2,
            })
            followups.append({
                "id": "res-d4", "dealId": deal_id, "eventId": event_id,
                "dueDate": "2026-12-14", "status": "done", "date": "2026-12-15T01:00:00Z",
                "channel": "email", "result": "replied", "stage": "proposal", "touch": 2,
                "replyToOutreachId": "out2-d4", "outcomeReason": "timing",
            })
        if deal_id == "d5":
            followups.append({
                "id": "res-d5", "dealId": deal_id, "eventId": event_id,
                "dueDate": "2026-12-10", "status": "done", "date": "2026-12-11T01:00:00Z",
                "channel": "email", "result": "won", "stage": "discovery", "touch": 1,
                "replyToOutreachId": f"out1-{deal_id}", "outcomeReason": "fit",
            })
    return {"brand": brand, "playbookHistory": history, "documents": [], "threads": [],
            "opportunities": opportunities, "followups": followups, "drafts": []}


def test_outcome_learning_by_stage_touch_version_and_reasons_with_sample_gates():
    room = _learning_room()
    result = brand_insights(room, room["brand"], 1)
    learning = result["metrics"]["outcomeLearning"]
    assert learning["minimumSample"] == 3 and learning["associationOnly"] is True
    assert learning["blockedBySample"] is False
    assert "Private" not in str(learning)
    stages = {item["stage"]: item for item in learning["stages"]}
    assert stages["discovery"]["eligible"] is True
    assert stages["discovery"]["outreach"] >= 6 and stages["discovery"]["responses"] >= 4
    assert stages["proposal"]["eligible"] is False
    touches = {item["touch"]: item for item in learning["touches"]}
    assert touches[1]["eligible"] is True and touches[2]["eligible"] is False
    reasons = {item["reason"]: item for item in learning["reasons"]}
    assert reasons["budget"]["lost"] == 3 and reasons["budget"]["eligible"] is True
    assert reasons["timing"]["eligible"] is False
    versions = {item["version"]: item for item in learning["versions"]}
    assert versions[1]["touches"][0]["outreach"] >= 4
    assert versions[2]["touches"][0]["outreach"] >= 3 and versions[2]["touches"][0]["eligible"] is True
    assert learning["recommendations"] and all(item["sample"] >= 3 for item in learning["recommendations"])
    assert any(item["kind"] == "reason" and item["key"] == "budget" for item in learning["recommendations"])
    small = {
        **room, "opportunities": room["opportunities"][:1], "followups": room["followups"][:1],
    }
    blocked = brand_insights(small, small["brand"], 1)["metrics"]["outcomeLearning"]
    assert blocked["blockedBySample"] is True and blocked["recommendations"] == []
