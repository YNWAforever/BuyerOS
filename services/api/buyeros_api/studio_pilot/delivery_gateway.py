"""Provider-neutral delivery contract with a dry-run provider only.

There is deliberately no network provider in this module. Dry-run receipts are
local test evidence and must never be presented as external delivery.
"""
from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
import json
from typing import Protocol


@dataclass(frozen=True)
class DeliveryRequest:
    idempotency_key: str
    recipient: str
    subject: str
    body: str
    approval_digest: str
    package_digest: str


@dataclass(frozen=True)
class ProviderReceipt:
    provider: str
    provider_ref: str
    status: str
    attempts: int


class ProviderError(ValueError):
    def __init__(self, code: str, *, retryable: bool = False):
        super().__init__(code)
        self.code = code
        self.retryable = retryable


class DeliveryProvider(Protocol):
    name: str

    def send(self, request: DeliveryRequest) -> ProviderReceipt:
        ...


class DryRunProvider:
    """Deterministic local provider. It cannot open sockets or send messages."""
    name = "dry-run"

    def __init__(self, *, retryable_failures: int = 0, permanent_failure: str | None = None):
        if type(retryable_failures) is not int or not 0 <= retryable_failures <= 3:
            raise ValueError("Invalid dry-run failure schedule")
        self.retryable_failures = retryable_failures
        self.permanent_failure = permanent_failure
        self.calls = 0

    def send(self, request: DeliveryRequest) -> ProviderReceipt:
        self.calls += 1
        if self.permanent_failure:
            raise ProviderError(self.permanent_failure, retryable=False)
        if self.calls <= self.retryable_failures:
            raise ProviderError("provider_unavailable", retryable=True)
        reference = "dry-" + sha256(
            (request.idempotency_key + "|" + request.approval_digest + "|" + request.package_digest).encode()
        ).hexdigest()[:20]
        return ProviderReceipt(provider=self.name, provider_ref=reference, status="accepted", attempts=1)


def delivery_idempotency_key(package: dict, digest: str) -> str:
    material = json.dumps({
        "digest": digest,
        "draftId": package["draft"]["id"],
        "draftVersion": package["draft"]["version"],
        "approvalDigest": package["approvalDigest"],
        "buyerId": package["buyerId"],
    }, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "dry-run-" + sha256(material.encode()).hexdigest()


class DryRunGateway:
    max_attempts = 3

    def __init__(self, provider: DeliveryProvider | None = None):
        self.provider = provider or DryRunProvider()
        if self.provider.name != "dry-run":
            raise ValueError("Only the dry-run provider is enabled")

    def dispatch(self, package: dict, digest: str, *, recipient: str | None,
                 suppressed: bool, mode: str = "dry_run") -> dict:
        key = delivery_idempotency_key(package, digest)
        checks = {"approval": bool(package.get("approvalDigest") and package.get("reviewVersion")),
                  "recipient": bool(recipient), "suppressed": not suppressed, "dryRunOnly": True}
        if mode != "dry_run" or package.get("simulation") is not True or package.get("sent") is not False:
            raise ValueError("External delivery is not implemented")
        base = {"mode": "dry_run", "simulation": True, "sent": False, "deliveredByBuyerOS": False,
                "idempotencyKey": key, "provider": self.provider.name, "checks": checks,
                "approvalDigest": package["approvalDigest"], "packageDigest": digest}
        if suppressed:
            return {**base, "status": "suppressed", "reason": "recipient_suppressed", "attempts": 0}
        if not recipient:
            return {**base, "status": "blocked", "reason": "recipient_unavailable", "attempts": 0}
        request = DeliveryRequest(key, recipient, package["draft"]["subject"], package["draft"]["body"],
                                  package["approvalDigest"], digest)
        last_error = "provider_unavailable"
        permanent = False
        for attempt in range(1, self.max_attempts + 1):
            try:
                receipt = self.provider.send(request)
            except ProviderError as error:
                last_error = error.code
                permanent = not error.retryable
                if permanent:
                    return {**base, "status": "failed", "reason": "permanent_provider_error",
                            "error": error.code, "attempts": attempt}
                continue
            return {**base, "status": "dry_run_accepted", "reason": None,
                    "providerRef": receipt.provider_ref, "attempts": attempt}
        return {**base, "status": "failed", "reason": "retry_exhausted", "error": last_error,
                "attempts": self.max_attempts}
