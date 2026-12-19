"""Signed-in, operator-only Go trial. No access through production or the public preview."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json

from fastapi import HTTPException

from .assistant import run_turn
from .domain import access_version
from .go_account import GoAccount, GoPrivacyUnavailable, check_current
from .go_transport import GoAdmission, GoScope, GoTransport, GoTransportError, payload_digest
from .live_store import LiveLedger
from .planning import _market_key
from .records import PROJECT_IDS, may_write
from .schema import Plan

BRAND = "golden"
PROJECT = PROJECT_IDS[BRAND]
# Allowance units, not a cash budget. 6,000 input + 1,000 output at the
# checked rates, with a 2x maximum multiplier. No balance charge is allowed.
RESERVE = 3000


def _unavailable():
    return HTTPException(503, "go_unavailable")


class LiveTrial:
    def __init__(self, account: GoAccount, *, checker=check_current, transport=None):
        self.account = account
        self.checker = checker
        self.transport = transport

    def permits(self, actor):
        return (self.account.active() and actor.id == self.account.actor_id and actor.role == "operator"
                and may_write(actor) and not any(actor.policy.get(flag) for flag in (
                    "disabled", "policyBlocked", "projectArchived", "profileStale", "senderUnreviewed"))
                and BRAND not in actor.policy.get("deniedBrands", []))

    def describe(self, actor):
        if self.permits(actor):
            return dict(brandId=BRAND, expiresAt=self.account.expires_at.isoformat())

    def plan(self, store, actor, body, project, thread):
        if (not self.permits(actor) or body.brandId != BRAND or body.temporary
                or project.get("projectId") != PROJECT or project["brand"]["id"] != BRAND
                or _market_key(body.brief.market) != "uk"):
            raise _unavailable()
        ledger = LiveLedger(store, actor, body)
        cached = ledger.begin()
        if cached is not None:
            return Plan.model_validate(cached).model_dump(exclude_none=True)
        backend = TrialBackend(self, ledger)
        try:
            result = run_turn(body, project, thread, True, backend=backend)
        except Exception:
            if not backend.used:
                ledger.abandon_unused()
            raise
        if not backend.used:
            # Direct local controls, for example pause, can skip both purposes.
            result["assistant"]["mode"] = "rules"
        if not self.permits(actor):
            raise _unavailable()
        store.attest(actor, body, result)
        ledger.save(result)
        return result


class TrialBackend:
    """One server-built projection per purpose, tied to the signed-in archive."""
    def __init__(self, trial, ledger):
        self.trial = trial
        self.ledger = ledger
        self.used = set()
        self.grant = None
        self.client = GoTransport(bindings=self, transport=trial.transport)
        account = trial.account
        self.scope = GoScope(
            workspace_id=account.workspace, project_id=PROJECT, brand_id=BRAND, actor_id=ledger.actor.id,
            role="operator", account="Personal/" + account.service_name, market="GB",
            languages=frozenset({"en", "zh-HK"}),
            policy_sha256=sha256(json.dumps([
                account.workspace, account.service_id, account.policy, account.expires_at.isoformat(),
                account.budget_usd, account.balance_off, access_version(ledger.actor),
            ]).encode()).hexdigest(),
        )

    def _check(self):
        if not self.trial.permits(self.ledger.actor):
            raise _unavailable()
        self.ledger.current_revision()

    def complete(self, *, thread_id, turn_id, purpose, context, response_model):
        body = self.ledger.body
        account = self.trial.account
        if (purpose not in {"planner", "writer"} or purpose in self.used or thread_id != body.threadId
                or turn_id != body.clientMessageId or body.temporary or body.mode != "live"):
            raise _unavailable()
        self._check()
        try:
            digest = payload_digest(purpose=purpose, context=context, response_model=response_model)
            check = self.trial.checker(account)
            if (check.workspace != account.workspace or check.service_id != account.service_id
                    or not 0 <= check.percent < 99):
                raise _unavailable()
        except GoPrivacyUnavailable:
            raise HTTPException(503, "go_privacy_unavailable") from None
        except Exception:
            raise _unavailable() from None
        self._check()
        now = datetime.now(timezone.utc)
        # Browser-supplied thread IDs are scoped to this account before hashing.
        thread = sha256((self.scope.actor_id + "/" + BRAND + "/" + thread_id).encode()).hexdigest()
        self.grant = GoAdmission(
            scope=self.scope, thread_id=thread, turn_id=turn_id, purpose=purpose, payload_sha256=digest,
            verified_at=now, expires_at=min(account.expires_at, now + timedelta(seconds=90)),
            region="global", account_verified=True, route_verified=True, workload_approved=True,
            policy_approved=True, allowance_verified=True, balance_fallback=False, rate_allowed=True,
            liability_micros=RESERVE, reserved_micros=RESERVE,
        )
        try:
            return self.client.complete(thread_id=thread, turn_id=turn_id, purpose=purpose,
                                        context=context, response_model=response_model)
        except GoTransportError as exc:
            if exc.rejected_usage is not None:
                self._record(purpose, "rejected", exc.rejected_usage)
                # Only a verified, zero-charge schema rejection can fall back locally.
                raise
            raise _unavailable() from None

    def admit(self, *, thread_id, turn_id, purpose):
        grant = self.grant
        if grant and (thread_id, turn_id, purpose) == (grant.thread_id, grant.turn_id, grant.purpose):
            return grant

    def current(self, admission):
        return (admission == self.grant and datetime.now(timezone.utc) < admission.expires_at
                and self.trial.permits(self.ledger.actor))

    def claim(self, admission):
        if not self.current(admission) or admission.purpose in self.used:
            return None
        self.used.add(admission.purpose)
        return self.ledger.reserve(admission)

    def credential(self, admission):
        if admission.purpose not in self.used or not self.current(admission):
            raise _unavailable()
        self._check()
        return self.trial.account.key

    def _record(self, purpose, status, usage):
        if (usage.cost != 0 or usage.billing_source != "go" or usage.allowance is None
                or not 0 <= usage.allowance <= RESERVE / 1_000_000):
            raise _unavailable()
        self.ledger.finish(purpose, status, usage)
        self._check()

    def finish(self, admission, receipt):
        if receipt is None:
            return None  # An uncertain operation remains claimed and cannot be retried.
        if not self.current(admission):
            raise _unavailable()
        self._record(admission.purpose, "verified", receipt)
        return receipt
