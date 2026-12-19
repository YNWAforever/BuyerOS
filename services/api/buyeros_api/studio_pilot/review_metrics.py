"""Owner-only review friction metrics derived from aggregate audit metadata."""
from __future__ import annotations

from datetime import datetime, timezone
from statistics import mean, median


def summarize_review_friction(events: list[dict], decisions: list[dict], *,
                              stalled_reviews: int = 0,
                              generated_at: str | None = None) -> dict:
    """Count workflow events only. Draft, source and reason text are never inputs here."""
    ordered = sorted(events, key=lambda item: (item["created_at"], item["id"]))
    open_requests: dict[str, dict] = {}
    durations: list[float] = []
    approvals = 0
    acknowledgements = 0
    edits_after_acknowledgement = 0
    invalidated_by_access = 0
    abandoned = 0
    revocations = 0
    rules: dict[str, dict] = {}

    def rule_bucket(code: str) -> dict:
        return rules.setdefault(code, {
            "code": code, "acknowledgements": 0, "invalidations": 0, "editsAfterAcknowledgement": 0,
        })

    for event in ordered:
        action = event.get("action")
        meta = event.get("metadata") if isinstance(event.get("metadata"), dict) else {}
        target = event.get("target")
        moment = event["created_at"]
        if action == "thread.review":
            state = meta.get("reviewState")
            subject_hash = meta.get("subjectHash")
            open_request = open_requests.get(target)
            if open_request and subject_hash and open_request["hash"] and subject_hash != open_request["hash"]:
                abandoned += 1
                open_requests.pop(target, None)
                open_request = None
            if state in {"in_review", "changes_requested"} and subject_hash:
                if open_request is None:
                    open_requests[target] = {"hash": subject_hash, "started": moment}
            elif state == "draft" and open_request is not None:
                abandoned += 1
                open_requests.pop(target, None)
        elif action == "thread.approved":
            approvals += 1
            subject_hash = meta.get("subjectHash")
            open_request = open_requests.pop(target, None)
            if open_request and subject_hash and open_request["hash"] == subject_hash:
                seconds = (moment - open_request["started"]).total_seconds()
                if seconds >= 0:
                    durations.append(seconds)
            elif open_request:
                abandoned += 1
        elif action == "thread.claim_acknowledged":
            acknowledgements += 1
            for code in meta.get("issueCodes") or []:
                rule_bucket(str(code))["acknowledgements"] += 1
        elif action == "thread.claim_ack_invalidated":
            reason = meta.get("reason")
            for code in meta.get("issueCodes") or []:
                bucket = rule_bucket(str(code))
                bucket["invalidations"] += 1
                if reason == "content_changed":
                    bucket["editsAfterAcknowledgement"] += 1
            if reason == "content_changed":
                edits_after_acknowledgement += 1
                if target in open_requests:
                    abandoned += 1
                    open_requests.pop(target, None)
            elif reason == "owner_access_changed":
                invalidated_by_access += 1
        elif action == "thread.approval_revoked":
            revocations += 1

    reopened = sum(1 for item in decisions if item.get("action") == "reopened")
    return {
        "generatedAt": generated_at or datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "policy": "aggregate-event-metadata-only",
        "approvals": approvals,
        "approvalSamples": len(durations),
        "averageApprovalSeconds": round(mean(durations)) if durations else None,
        "medianApprovalSeconds": round(median(durations)) if durations else None,
        "acknowledgements": acknowledgements,
        "editsAfterAcknowledgement": edits_after_acknowledgement,
        "acknowledgementsInvalidatedByAccess": invalidated_by_access,
        "abandonedReviews": abandoned,
        "approvalRevocations": revocations,
        "reopenedAnswers": reopened,
        "stalledReviews": max(0, int(stalled_reviews)),
        "pendingRequests": len(open_requests),
        "rules": sorted(rules.values(), key=lambda item: (
            -item["acknowledgements"], -item["invalidations"], item["code"]))[:16],
    }
