import asyncio
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from buyeros_api.services.policy_service import PURPOSES, effective_decision


def test_unknown_when_no_decision():
    assert effective_decision([], "contact_research") == "unknown"


def test_most_restrictive_wins():
    decisions = [
        {"purpose": "contact_research", "status": "permitted"},
        {"purpose": "contact_research", "status": "blocked"},
    ]
    assert effective_decision(decisions, "contact_research") == "blocked"


def test_purposes_are_separate(monkeypatch):
    decisions = [{"purpose": "account_research", "status": "permitted"}]
    assert effective_decision(decisions, "outreach") == "unknown"
    from buyeros_api.services import policy_service

    async def scenario():
        now = datetime.now(timezone.utc)
        workspace_id, project_id, company_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        contacts = [uuid.uuid4() for _ in range(100)]
        blocked, suppressed = contacts[7], contacts[42]
        calls = {"execute": 0, "terms": 0, "match": 0}

        class Result:
            def __init__(self, scalar=None, rows=None):
                self.scalar, self.rows = scalar, rows or []

            def scalar_one_or_none(self):
                return self.scalar

            def scalars(self):
                return SimpleNamespace(all=lambda: self.rows)

            def all(self):
                return self.rows

        async def execute(statement, parameters=None):
            calls["execute"] += 1
            if calls["execute"] == 1:
                return None
            if calls["execute"] == 2:
                return Result(scalar=SimpleNamespace(domain="buyer.example"))
            if calls["execute"] == 3:
                return Result(rows=[
                    SimpleNamespace(id=uuid.uuid4(), subject_type="project", subject_id=project_id,
                                    status="permitted", expires_at=now + timedelta(hours=1)),
                    SimpleNamespace(id=uuid.uuid4(), subject_type="contact_point", subject_id=blocked,
                                    status="blocked", expires_at=now + timedelta(hours=1)),
                ])
            return Result(rows=[("contact_point", suppressed)])

        async def terms(session, row, at):
            calls["terms"] += 1
            return SimpleNamespace(row=row.id)

        def matches(value, context, at):
            calls["match"] += 1
            return True

        monkeypatch.setattr(policy_service, "resolve_approved_policy_terms", terms)
        monkeypatch.setattr(policy_service, "match_policy_use", matches)
        session = SimpleNamespace(execute=execute)
        result = await policy_service.evaluate_contact_policies(
            session, workspace_id=workspace_id, project_id=project_id, company_id=company_id,
            contact_ids=contacts, purpose="contact_research", now=now,
            use_contexts={contact: object() for contact in contacts},
        )
        assert calls == {"execute": 4, "terms": 1, "match": 99}
        assert set(result) == set(contacts)
        assert sum(gate["allowed"] for gate in result.values()) == 98
        assert result[blocked] == {"status": "blocked", "allowed": False, "reason_codes": ["policy_blocked"]}
        assert result[suppressed] == {"status": "suppressed", "allowed": False, "reason_codes": ["suppression_active"]}

    asyncio.run(scenario())


def test_requires_review_beats_permitted():
    decisions = [
        {"purpose": "export_contacts", "status": "permitted"},
        {"purpose": "export_contacts", "status": "requires_review"},
    ]
    assert effective_decision(decisions, "export_contacts") == "requires_review"


def test_purpose_registry():
    assert set(PURPOSES) == {"account_research", "contact_research", "draft_preparation", "outreach", "export_accounts", "export_contacts", "offer_research"}


def test_offer_research_permission_does_not_grant_account_research():
    decisions = [{"purpose": "offer_research", "status": "permitted"}]
    assert effective_decision(decisions, "account_research") == "unknown"
