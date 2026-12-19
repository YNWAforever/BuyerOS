import pytest

from buyeros_api.studio_pilot.delivery_gateway import (
    DryRunGateway, DryRunProvider, delivery_idempotency_key,
)
from buyeros_api.studio_pilot.administration import validate_workspace_snapshot
from fastapi import HTTPException


def package():
    return {
        "simulation": True, "sent": False, "buyerId": "B01", "approvalDigest": "a" * 64,
        "reviewVersion": 2, "draft": {"id": "d1", "version": 0, "subject": "Approved subject", "body": "Approved body"},
    }


def test_dry_run_gateway_retries_bounded_failures_and_is_idempotent_without_network():
    data = package()
    digest = "b" * 64
    gateway = DryRunGateway(DryRunProvider(retryable_failures=2))
    result = gateway.dispatch(data, digest, recipient="buyer@example.test", suppressed=False)
    assert result["mode"] == "dry_run" and result["simulation"] is True
    assert result["status"] == "dry_run_accepted" and result["attempts"] == 3
    assert result["sent"] is False and result["deliveredByBuyerOS"] is False
    assert result["provider"] == "dry-run" and result["providerRef"].startswith("dry-")
    assert result["idempotencyKey"] == delivery_idempotency_key(data, digest)
    again = DryRunGateway(DryRunProvider()).dispatch(data, digest, recipient="buyer@example.test", suppressed=False)
    assert again["providerRef"] == result["providerRef"] and again["idempotencyKey"] == result["idempotencyKey"]


def test_dry_run_gateway_blocks_recipient_and_suppression_before_calling_provider():
    gateway = DryRunGateway(DryRunProvider())
    blocked = gateway.dispatch(package(), "b" * 64, recipient=None, suppressed=False)
    assert blocked["status"] == "blocked" and blocked["reason"] == "recipient_unavailable"
    assert blocked["attempts"] == 0 and gateway.provider.calls == 0
    suppressed = gateway.dispatch(package(), "b" * 64, recipient="buyer@example.test", suppressed=True)
    assert suppressed["status"] == "suppressed" and suppressed["reason"] == "recipient_suppressed"
    assert suppressed["sent"] is False and gateway.provider.calls == 0


def test_dry_run_gateway_exhausts_retries_and_rejects_external_mode():
    exhausted = DryRunGateway(DryRunProvider(retryable_failures=3)).dispatch(
        package(), "b" * 64, recipient="buyer@example.test", suppressed=False,
    )
    assert exhausted["status"] == "failed" and exhausted["reason"] == "retry_exhausted"
    assert exhausted["attempts"] == 3
    permanent = DryRunGateway(DryRunProvider(permanent_failure="invalid_sender")).dispatch(
        package(), "b" * 64, recipient="buyer@example.test", suppressed=False,
    )
    assert permanent["status"] == "failed" and permanent["reason"] == "permanent_provider_error"
    assert permanent["attempts"] == 1
    with pytest.raises(ValueError):
        DryRunGateway().dispatch(package(), "b" * 64, recipient="buyer@example.test", suppressed=False, mode="live")


def test_workspace_snapshot_validation_counts_content_without_writing_or_accepting_secrets():
    snapshot = {"format": "studio-workspace-v1", "rooms": [{"brand": {"name": "Northstar"},
        "documents": [{"name": "brief.md"}], "threads": [{"approvedDraft": {"subject": "Approved"}}],
        "knowledgeEntries": [{"status": "approved"}, {"status": "draft"}]}]}
    result = validate_workspace_snapshot(snapshot)
    assert result == {"valid": True, "format": "studio-workspace-v1", "rooms": 1, "documents": 1,
                      "threads": 1, "approvedDrafts": 1, "approvedKnowledge": 1,
                      "containsSecrets": False, "writePerformed": False}
    with pytest.raises(HTTPException):
        validate_workspace_snapshot({**snapshot, "rooms": [{"brand": {}, "documents": [{"api_key": "never"}]}]})
    with pytest.raises(HTTPException):
        validate_workspace_snapshot({"format": "other", "rooms": []})
