"""Phase 24: legacy demo isolation, pack-native wording and historical outcomes."""
from copy import deepcopy
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from buyeros_api.studio_pilot.administration import workspace_export
from buyeros_api.studio_pilot.insights import brand_insights
from buyeros_api.studio_pilot.samples import DEMO_BUYER_ID, is_sample_buyer
from buyeros_api.studio_pilot.schema import FollowupRecord


BRAND = {
    "id": "brand-2401-0001", "name": "Northstar Advisory", "market": "UK",
    "positioning": "Revenue operations advisory", "product": "Forecast model",
    "tone": "Clear", "approvedClaims": "", "glossary": "", "criteria": "COOs",
    "playbook": "services",
}


def legacy_demo_buyer():
    return {
        "id": DEMO_BUYER_ID, "name": "Demo buyer", "channel": "w",
        "region": {"en": "UK", "zh": "英國"}, "signal": {"en": "Sample only.", "zh": "只作示範。"},
        "question": {"en": "What matters?", "zh": "最重視咩？"}, "date": "2026-12-16",
        "eligibility": "accepted", "version": 1,
    }


def deal(deal_id, buyer_id, topic="scope"):
    return {
        "id": deal_id, "buyerId": buyer_id, "buyerVersion": 1, "brandId": BRAND["id"],
        "name": "Forecast advisory pilot",
        "events": [{
            "id": "event-" + deal_id, "kind": "update", "date": "2026-12-16T00:00:00Z",
            "stage": "identified", "note": "Scoped update", "requirements": "", "questions": "",
            "action": "", "timing": "", "gaps": ["scope"], "topics": [topic],
        }],
    }


def followup(record_id, deal_id, result="replied", *, playbook_base=None):
    return {
        "id": record_id, "dealId": deal_id, "eventId": "event-" + deal_id,
        "dueDate": "2026-12-16", "status": "done", "result": result, "channel": "email",
        "date": "2026-12-16T00:00:00Z",
        **({"playbookBase": playbook_base} if playbook_base else {}),
    }


def test_legacy_demo_buyer_and_followup_base_schema():
    demo = legacy_demo_buyer()
    assert is_sample_buyer(demo) is True
    assert is_sample_buyer({**demo, "id": "real-buyer"}) is False
    assert is_sample_buyer({"id": "tagged", "sample": True}) is True
    record = FollowupRecord.model_validate(followup("f1", "d1", playbook_base="wholesale"))
    assert record.playbookBase == "wholesale"
    with pytest.raises(ValidationError):
        FollowupRecord.model_validate(followup("f2", "d1", playbook_base="unknown"))


def test_insights_exclude_legacy_demo_opportunity_and_outcomes():
    real_deal = deal("real-deal", "b1", "scope")
    room = {
        "brand": BRAND, "enabled": True, "memories": [], "documents": [], "manual": [],
        "drafts": [], "saved": [], "knowledgeEntries": [], "threads": [],
        "opportunities": [real_deal], "followups": [followup("real-f", "real-deal")],
    }
    baseline = brand_insights(room, BRAND, 1)
    assert baseline["metrics"]["opportunities"] == 1
    assert baseline["metrics"]["outreachLogged"] == 1

    with_demo = deepcopy(room)
    with_demo["manual"].append(legacy_demo_buyer())
    with_demo["opportunities"].append(deal("demo-deal", DEMO_BUYER_ID, "packaging"))
    with_demo["followups"].append(followup("demo-f", "demo-deal", "sample_requested"))
    result = brand_insights(with_demo, BRAND, 2)
    assert result["metrics"]["opportunities"] == baseline["metrics"]["opportunities"] == 1
    assert result["metrics"]["outreachLogged"] == baseline["metrics"]["outreachLogged"] == 1
    assert result["metrics"]["outcomeLearning"] == baseline["metrics"]["outcomeLearning"]
    assert result["playbookImpact"] == baseline["playbookImpact"]
    assert all(row["topic"] != "packaging"
               for row in result["metrics"]["outcomeLearning"]["topics"])


class _EmptyApprovals:
    def execute(self, *args, **kwargs):
        return SimpleNamespace(fetchall=lambda: [])


def test_workspace_export_drops_legacy_demo_buyer_opportunity_and_followups():
    real_buyer = {**legacy_demo_buyer(), "id": "real-buyer", "name": "Real Buyer"}
    brand = {**BRAND, "project": "UK advisory", "exclusions": ""}
    room = {
        "brand": brand, "enabled": True, "memories": [], "drafts": [], "saved": [],
        "manual": [legacy_demo_buyer(), real_buyer],
        "opportunities": [deal("demo-deal", DEMO_BUYER_ID, "packaging"), deal("real-deal", "real-buyer")],
        "followups": [followup("demo-f", "demo-deal", "sample_requested"),
                      followup("real-f", "real-deal", "replied")],
        "threads": [{
            "id": "demo-thread", "title": "Sample onboarding", "stage": "draft", "log": [], "compose": "",
            "brief": {"product": "Advisory", "market": "UK", "count": 1, "language": "en", "email": True,
                      "revision": 1},
            "previous": [], "selected": [], "source": False,
            "working": {"id": "demo-draft", "buyerId": DEMO_BUYER_ID, "brandId": brand["id"], "version": 0},
        }],
        "cadenceEvents": [
            {"id": "demo-c", "dealId": "demo-deal", "action": "pause", "reason": "Demo", "date": "2026-12-16"},
            {"id": "real-c", "dealId": "real-deal", "action": "pause", "reason": "Real", "date": "2026-12-16"},
        ],
    }
    archive = {"version": 1, "current": brand["id"], "lang": "en", "rooms": [room]}
    actor = SimpleNamespace(id="sam", role="operator", policy={},
                            workspace_id="00000000-0000-4000-8000-000000000099")
    exported = workspace_export(_EmptyApprovals(), actor, {
        "archive": archive, "revision": 1, "workspace_name": "QA workspace",
    })
    exported_room = exported["rooms"][0]
    assert [buyer["id"] for buyer in exported_room["buyers"]] == ["real-buyer"]
    assert [item["id"] for item in exported_room["opportunities"]] == ["real-deal"]
    assert [item["id"] for item in exported_room["followups"]] == ["real-f"]
    assert exported_room["threads"] == []
    assert [event["id"] for event in exported_room["cadenceEvents"]] == ["real-c"]
