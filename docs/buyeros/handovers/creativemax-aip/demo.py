"""Network-free design example. Synthetic business payloads, no MCP transport.

Only two predetermined framings and exact source texts can appear in this
exercise. It is neither a general claim checker nor a production spend ledger.
"""
from dataclasses import dataclass, replace
import json

BUYER = "Harbour Retail now offers in-store pickup at three locations."
OFFER = "We offer a guided online-order pickup workflow review."
SLUG = "fixture-only-first-touch"
KEY = "advisor:advice"
TOKEN = "synthetic-history-01"
CHOICES = {
    "route": ("Who handles pickup at Harbour Retail?",
              "Which team would be best to speak with about that process?"),
    "permission": ("In-store pickup at Harbour Retail",
                   "Would it help if I shared the steps we review?"),
}


class Blocked(ValueError):
    """Stay in BuyerOS and keep existing edits."""


def check(condition, reason):
    if not condition:
        raise Blocked(reason)


@dataclass(frozen=True)
class Snapshot:
    workspace: str = "training"
    actor: str = "demo-seller"
    project: str = "retail"
    draft: str = "sample-1"
    revision: int = 3
    evidence_version: int = 1
    fact_version: int = 1
    evidence: str = BUYER
    fact: str = OFFER
    durable_support: bool = True
    approved_offer: bool = True
    release_grant: str = "fixture-grant-v1"
    locale: str = "en"
    payer: str = "synthetic-personal-wallet"
    mapping: str = "fixture-map-v1"


def preview(s):
    check(s.durable_support is True and s.approved_offer is True, "source ineligible")
    check(s.evidence == BUYER and s.fact == OFFER and s.locale == "en", "fixture only")
    brief = {"locale": s.locale, "buyer": {"ref": "E1", "text": s.evidence},
             "offer": {"ref": "F1", "text": s.fact},
             "allowed_angles": sorted(CHOICES)}
    # Tool-call arguments only. Field and slug are illustrative, never discovered.
    return {"tool_slug": SLUG, "form_data": {"brief_json": json.dumps(brief, sort_keys=True)}}


def sample_result(angle="route"):
    return {"status": "completed", "history_token": TOKEN, "duration": 4,
            "result": {KEY: {"angle": angle, "refs": ["E1", "F1"]}}}


@dataclass(frozen=True)
class Approval:
    snapshot: Snapshot
    quoted: int = 2        # invented AIP credits, no relation to a real tariff
    max_credits: int = 2
    approved: bool = True


class Rehearsal:
    """One in-memory operation. Real workers need atomic, durable transitions."""
    def __init__(self, approval):
        self.approval = approval
        self.state = "preview"
        self.held = self.calls = self.polls = 0
        self.angle = self.token = None

    def current(self, s):
        check(self.approval.snapshot == s, "scope, inputs, mapping or payer changed")
        check(s.release_grant == "fixture-grant-v1" and s.payer == "synthetic-personal-wallet"
              and s.mapping == "fixture-map-v1", "no release, mapping or payer")
        return preview(s)

    def submit(self, s, *, tariff=2, balance=3, remaining=3, price_lock=True,
               ack=TOKEN, enabled=True):
        check(self.state == "preview", "one submission per operation")
        payload = self.current(s)
        a = self.approval
        check(enabled is True and a.approved is True and price_lock is True, "admission blocked")
        check(all(type(i) is int for i in (tariff, balance, remaining, a.max_credits, a.quoted)),
              "missing or invalid price")
        check(tariff == a.quoted and 0 < tariff <= min(balance, remaining, a.max_credits),
              "tariff changed or over cap")
        self.held = tariff
        self.calls += 1  # simulation only
        self.token = ack if ack == TOKEN else None
        self.state = "pending" if self.token else "reconcile"
        return payload

    def poll(self, response):
        check(self.state == "pending", "no active token")
        self.polls += 1
        self.state = "reconcile"  # default on any uncertainty
        check(type(response) is dict and response.get("history_token") == self.token,
              "unmatched history")
        status = response.get("status")
        if status == "pending" and self.polls < 3:
            self.state = "pending"
        elif status == "completed":
            self.state = "quarantined"
            result = response.get("result")
            check(type(result) is dict and set(result) == {KEY}, "unexpected end node")
            advice = result[KEY]
            check(type(advice) is dict and set(advice) == {"angle", "refs"}
                  and advice["refs"] == ["E1", "F1"]
                  and type(advice["angle"]) is str and advice["angle"] in CHOICES,
                  "unsupported content or references")
            self.angle = advice["angle"]
            self.state = "review"
        # A failed job does not prove a refund. Settlement is a separate step.
        return self.state

    def settle(self, token, charged, *, confirmed=False):
        # Invented authoritative receipt, absent from the reviewed result contract.
        check(self.token and self.token == token and self.state in
              ("review", "quarantined", "reconcile") and self.held > 0
              and confirmed is True and type(charged) is int and 0 <= charged <= self.held,
              "keep hold, investigate")
        self.held = 0

    def apply(self, s, *, confirm=False, dirty=False, replied=False):
        self.current(s)
        check(self.state == "review" and confirm is True and dirty is False and replied is False,
              "manual review required")
        subject, cta = CHOICES[self.angle]
        self.state = "unsaved"
        return {"subject": subject, "body": " ".join((s.evidence, s.fact, cta)),
                "dirty": True, "approved": False}


if __name__ == "__main__":
    s = Snapshot()
    run = Rehearsal(Approval(s))
    print("SYNTHETIC ONLY | local comparison:", s.evidence, s.fact, CHOICES["permission"][1])
    print("Proposed arguments:", json.dumps(run.submit(s), indent=2))
    print("Simulated result:", run.poll(sample_result()), "| reserved:", run.held)
    run.settle(TOKEN, 2, confirmed=True)
    print("Local editor:", run.apply(s, confirm=True))
    print("No network, spend, persistence or external send.")

