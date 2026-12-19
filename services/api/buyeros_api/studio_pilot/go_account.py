"""OpenCode Go trial. Only server-side, read-only checks use this account."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import math

import httpx

from .go_transport import _ENDPOINT, _MODEL, _object


@dataclass(frozen=True)
class GoAccount:
    actor_id: str
    workspace: str
    service_id: str
    service_name: str
    key: str = field(repr=False)
    issued_at: datetime
    expires_at: datetime
    policy: str
    balance_off: bool
    budget_usd: int

    def active(self) -> bool:
        now = datetime.now(timezone.utc)
        return (self.issued_at <= now < self.expires_at <= self.issued_at + timedelta(days=7)
                and self.balance_off is True and type(self.budget_usd) is int and self.budget_usd == 0
                and self.service_name == "BuyerOS-Pilot" and bool(self.service_id and self.workspace)
                and bool(self.actor_id and self.policy and self.key))


@dataclass(frozen=True)
class GoCheck:
    workspace: str
    service_id: str
    percent: float


class GoPrivacyUnavailable(ValueError):
    """The selected Go model does not confirm zero data retention."""


def verify_meter(windows: dict) -> float:
    """Leave headroom for rounded usage and simultaneous requests elsewhere."""
    levels = []
    for name in ("rolling", "weekly", "monthly"):
        entry = windows.get(name)
        if not isinstance(entry, dict) or entry.get("status") != "ok":
            raise ValueError("Go allowance unavailable")
        used = entry.get("percent")
        if type(used) not in (int, float) or not math.isfinite(used) or not 0 <= used < 99:
            raise ValueError("Go allowance unavailable")
        levels.append(used)
    return max(levels)


def verify_account(key: str, workspace: str, name: str) -> GoCheck:
    """Verify identity, model, Go-only route, rate, privacy and remaining capacity."""
    with httpx.Client(base_url="https://opencode.ai", follow_redirects=False, trust_env=False, timeout=10,
                      headers={"Authorization": "Bearer " + key, "Accept": "application/json",
                               "User-Agent": "BuyerOS-Pilot/1.0"}) as http:
        def read(path):
            response = http.get(path)
            if response.status_code != 200 or len(response.content) > 2_000_000:
                raise ValueError("OpenCode metadata unavailable")
            return _object(response.content.decode())

        me = read("/console/api/v2/me")
        credential = me["credential"]
        service = credential["service_account"]
        if (me["workspace"]["id"] != workspace or me["workspace"]["name"] != "Personal"
                or credential["kind"] != "service_key" or name != "BuyerOS-Pilot"
                or service["name"] != name or not service["id"] or "models:request" not in me["scopes"]):
            raise ValueError("Wrong trial account")
        models = read("/inference/go/v1/models")["data"]
        model = next((item for item in models if item["id"] == _MODEL), None)
        if model and (not isinstance(model.get("go"), dict) or model["go"].get("zdr") is not True):
            raise GoPrivacyUnavailable("Unverified zero data retention")
        if not model or not (
            model["api"]["chat-completions"]["base_url"].rstrip("/") + "/chat/completions" == _ENDPOINT
            and model["go"]["training"] is False
            and model["go"]["monthly_usage"]["go"] >= 10
            and model["cost"]["text"]["input"]["price"] <= 0.15
            and model["cost"]["text"]["output"]["price"] <= 0.60
            and all(multiplier["factor"] <= 2 for multiplier in model["cost"].get("multipliers", []))
        ):
            raise ValueError("Unverified model or rate")
        usage = read("/inference/go/v1/usage")
        return GoCheck(workspace, service["id"], verify_meter(usage["usage"]))


def check_current(account: GoAccount) -> GoCheck:
    return verify_account(account.key, account.workspace, account.service_name)
