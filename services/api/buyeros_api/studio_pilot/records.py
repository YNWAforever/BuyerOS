"""Local-only fixtures. Statuses are synthetic and confer no rights outside this pilot."""
from copy import deepcopy
from functools import lru_cache
from pathlib import Path
import json
import os

from fastapi import HTTPException

from ..api.deps import permission_for_roles

ROOT = Path(__file__).resolve().parents[4]
WORKSPACE = "studio-pilot-v2"
PROJECT_IDS = {"golden": "golden-uk", "harbour": "harbour-sg"}


def may_write(actor):
    return all(permission_for_roles([actor.role], operation)
               for operation in ("generateDraft", "editDraft", "createBuyerList"))


def require_member(actor):
    if actor.policy.get("disabled") or not permission_for_roles([actor.role], "getProject"):
        raise HTTPException(403, "access_changed")


@lru_cache
def examples():
    return json.loads((ROOT / "features/studio-preview/records.json").read_text(encoding="utf-8"))


def _brands():
    golden = dict(id="golden", name="Golden Resources", project="UK · Buyer discovery", market="UK",
                  product="Thai rice", positioning="Proposed UK pilot", criteria="Importers and food distributors",
                  tone="Brief and helpful", exclusions="No pricing, timing or certification claims.")
    tea = dict(id="harbour", name="Harbour Tea", project="Singapore · Foodservice", market="Singapore",
               product="Loose-leaf oolong tea", positioning="", criteria="Foodservice", tone="", exclusions="")
    return golden, tea


def _has_demo_room(archive):
    return bool(archive and any(
        (room.get("brand") or {}).get("id") in PROJECT_IDS
        for room in archive.get("rooms", []) if isinstance(room, dict)
    ))


def demo_projects(actor):
    """Sample Golden Resources and Harbour Tea workspaces for the explicit demo sandbox."""
    policy = actor.policy
    source_data = deepcopy(examples())
    golden, tea = _brands()
    first = dict(brand=golden, projectId=PROJECT_IDS["golden"], buyers=source_data["buyers"])
    if not policy.get("sourceRevoked"):
        first["source"] = dict(source_data["source"], version=policy.get("sourceVersion", 1))
    # Deliberately overlapping name, distinct ID and evidence.
    second = dict(brand=tea, projectId=PROJECT_IDS["harbour"], buyers=[dict(
        id="TEA1", name="Longdan", channel="f", region=dict(en="Singapore", zh="新加坡"),
        signal=dict(en="Synthetic tea sample for checking brand isolation.", zh="測試茶葉品牌隔離嘅模擬資料。"),
        question=dict(en="Who reviews tea samples?", zh="邊位負責試茶？"), date="2026-12-12")])
    results=[]
    for project in (first, second):
        brand=project["brand"]["id"]
        if brand in policy.get("deniedBrands", []):
            continue
        project["buyers"] = [b for b in project["buyers"] if b["id"] not in policy.get("revokedBuyers", [])]
        for buyer in project["buyers"]:
            key = buyer["id"]
            buyer["version"] = policy.get("buyerVersions", {}).get(key, 1)
            # These explicit fixtures model the evidence, fit, sender, profile and preparation checks.
            state = "accepted" if key in {"B01","B02","B07","B10","B12","B17","B20","B16","TEA1"} else "pending"
            if key=="B04" or key in policy.get("staleBuyers", []):
                state = "stale"
            if (key=="B05" or key in policy.get("blockedBuyers", []) or
                    any(policy.get(flag) for flag in ("senderUnreviewed","profileStale","policyBlocked","projectArchived"))):
                state = "blocked"
            buyer["eligibility"]=state
            if key in policy.get("untaggedBuyers", []):
                buyer["unclassified"]=True
        if policy.get("clipped"):
            project["clipped"]=True
        results.append(project)
    if not results:
        raise HTTPException(403,"access_changed")
    return results


def projects_for(actor, archive=None):
    require_member(actor)
    legacy = os.environ.get("STUDIO_PILOT_LEGACY_SAMPLE") == "1"
    if legacy or _has_demo_room(archive):
        return demo_projects(actor)
    return []


def private_project(room):
    return dict(brand=room["brand"],projectId="private-"+room["brand"]["id"],buyers=[])
