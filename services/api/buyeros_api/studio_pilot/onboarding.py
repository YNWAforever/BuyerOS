"""Local activation milestones for clean-tenant onboarding. No prompts or content are stored."""
from __future__ import annotations

from fastapi import Request

from .domain import read_view
from .identity import require_actor
from .records import PROJECT_IDS, demo_projects, require_member


EVENTS = (
    "signup", "brand_confirmed", "document_added", "document_selected",
    "first_sourced_answer", "sample_reply_confirmed", "teammate_invited",
)
CORE_STEPS = ("brand_confirmed", "document_added", "document_selected",
              "first_sourced_answer", "sample_reply_confirmed")


def _has_real_profile(room: dict) -> bool:
    brand = room.get("brand") or {}
    return all(str(brand.get(field) or "").strip() for field in
               ("name", "market", "positioning", "product", "criteria"))


def _has_sourced_answer(thread: dict) -> bool:
    if any(line.get("citations") or line.get("citation") for line in thread.get("log", [])):
        return True
    assistant = (thread.get("plan") or {}).get("assistant") or {}
    document = assistant.get("document") or {}
    return bool(document.get("supported") and (document.get("citations") or document.get("citation")))


def _detected(archive: dict | None, onboarding: dict, view: dict, *, team: bool, teammate: bool) -> dict:
    rooms = view.get("rooms", [])
    real = [room for room in rooms if (room.get("brand") or {}).get("id") not in PROJECT_IDS]
    threads = [thread for room in real for thread in room.get("threads", [])]
    documents = [document for room in real for document in room.get("documents", [])]
    return {
        "brand_confirmed": bool(onboarding.get("profileConfirmed"))
        or any(_has_real_profile(room) for room in real),
        "document_added": bool(documents),
        "document_selected": any(thread.get("sourceIds") for thread in threads),
        "first_sourced_answer": any(_has_sourced_answer(thread) for thread in threads),
        "sample_reply_confirmed": bool(onboarding.get("sampleReplyDone")),
        "teammate_invited": bool(team and teammate),
    }


def onboarding_summary(conn, store, actor) -> dict:
    row = store._load(conn, actor, lock=False)
    view = read_view(actor, row["archive"]) or {}
    onboarding = (row["archive"] or {}).get("onboarding") or {}
    tenant = actor.workspace_id or f"personal:{actor.id}"
    if actor.workspace_id:
        signup_at = conn.execute(
            "SELECT created_at FROM studio_pilot.workspaces WHERE id = %s", (actor.workspace_id,),
        ).fetchone()["created_at"]
        members = conn.execute(
            "SELECT count(*) AS total FROM studio_pilot.workspace_members WHERE workspace_id = %s AND active",
            (actor.workspace_id,),
        ).fetchone()["total"]
        invitations = conn.execute(
            """SELECT count(*) AS total FROM studio_pilot.workspace_invitations
               WHERE workspace_id = %s AND accepted_at IS NULL AND revoked_at IS NULL
                 AND expires_at > clock_timestamp()""", (actor.workspace_id,),
        ).fetchone()["total"]
        teammate = members > 1 or invitations > 0
    else:
        signup_at = conn.execute(
            "SELECT created_at FROM studio_pilot.actors WHERE id = %s", (actor.id,),
        ).fetchone()["created_at"]
        teammate = False
    detected = _detected(row["archive"], onboarding, view, team=bool(actor.workspace_id), teammate=teammate)
    conn.execute(
        """INSERT INTO studio_pilot.onboarding_events (tenant_key, event, workspace_id, actor_id, occurred_at)
           VALUES (%s, 'signup', %s, %s, %s) ON CONFLICT (tenant_key, event) DO NOTHING""",
        (tenant, actor.workspace_id, actor.id, signup_at),
    )
    for event in EVENTS:
        if event == "signup":
            continue
        if event == "teammate_invited" and not actor.workspace_id:
            continue
        if detected.get(event):
            conn.execute(
                """INSERT INTO studio_pilot.onboarding_events (tenant_key, event, workspace_id, actor_id)
                   VALUES (%s, %s, %s, %s) ON CONFLICT (tenant_key, event) DO NOTHING""",
                (tenant, event, actor.workspace_id, actor.id),
            )
    stored = conn.execute(
        """SELECT event, occurred_at FROM studio_pilot.onboarding_events
           WHERE tenant_key = %s ORDER BY occurred_at, event""", (tenant,),
    ).fetchall()
    events = {item["event"]: item["occurred_at"].isoformat() for item in stored}
    steps = list(CORE_STEPS) + (["teammate_invited"] if actor.workspace_id else [])
    first_value = next((item["occurred_at"] for item in stored if item["event"] == "first_sourced_answer"), None)
    return {
        "tenantKey": tenant,
        "workspaceScoped": bool(actor.workspace_id),
        "startedAt": signup_at.isoformat(),
        "events": events,
        "steps": [{"key": event, "done": event in events} for event in steps],
        "completed": [event for event in events],
        "nextAction": next((event for event in steps if event not in events), None),
        "firstValueAt": first_value.isoformat() if first_value else None,
        "secondsToFirstValue": int((first_value - signup_at).total_seconds())
        if first_value is not None and first_value >= signup_at else None,
    }


def install_onboarding(app, store):
    @app.get("/api/pilot/onboarding")
    def onboarding_get(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        with store.connect() as conn:
            return onboarding_summary(conn, store, actor)

    @app.get("/api/pilot/demo")
    def demo_get(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        return {"projects": demo_projects(actor)}
