"""Phase 16B/17B: portable brand kits and stage-aware cadence safeguards."""
from copy import deepcopy
import json
import os
import uuid
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest
from fastapi import HTTPException

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.brand_kits import (
    build_brand_kit, room_from_brand_kit, validate_brand_kit,
)
from buyeros_api.studio_pilot.domain import validate_change
from buyeros_api.studio_pilot.playbooks import (
    configured_cadence, configured_cadence_stops, default_cadence, default_gap_actions,
    default_gap_questions, default_stage_gaps, default_stages, default_templates,
)
from test_studio_pilot_domain import fixture, viewer, writer
from test_studio_pilot_playbooks import playbook_config
from test_studio_pilot_workspaces import HEADERS, ORIGIN, account, new_workspace
from buyeros_api.studio_pilot.store import Store, Actor


def workspace_owner():
    return Actor(
        "00000000-0000-4000-8000-0000000000aa", "Owner", "operator",
        workspace_id="00000000-0000-4000-8000-0000000000bb", workspace_role="owner",
    )


def test_brand_kit_allowlist_and_clean_workspace_room_creation():
    owner = workspace_owner()
    stored = validate_change(owner, None, fixture())
    room = stored["rooms"][0]
    config = playbook_config(base="services", version=1, name="Northstar kit")
    config["cadence"][1]["stageCopy"] = [{
        "stage": "discovery",
        "goal": {"en": "Discovery goal", "zh": "需求了解目標"},
        "question": {"en": "What outcome matters?", "zh": "最重視邊個成果？"},
    }]
    config["cadenceStops"] = ["proposal"]
    room["brand"].update({
        "playbook": "services", "playbookConfig": config,
        "glossary": "Cadence = 節奏", "approvedClaims": "Weekly cadence",
        "bannedPhrases": "Guarantee", "tone": "Direct", "signature": "Northstar Team",
    })
    room["playbookHistory"] = [config]
    room["knowledgeEntries"] = [
        {"id": "k-approved", "role": "proof", "title": "Approved", "body": "Advisory outcome",
         "sensitive": False, "status": "approved", "version": 1, "authorId": owner.id,
         "approvedBy": owner.id, "approvedAt": "2026-12-16T00:00:00Z"},
        {"id": "k-sensitive", "role": "proof", "title": "Sensitive", "body": "Private",
         "sensitive": True, "status": "approved", "version": 1, "authorId": owner.id,
         "approvedBy": owner.id, "approvedAt": "2026-12-16T00:00:00Z"},
        {"id": "k-expired", "role": "proof", "title": "Expired", "body": "Old",
         "sensitive": False, "status": "approved", "version": 1, "authorId": owner.id,
         "approvedBy": owner.id, "approvedAt": "2026-12-16T00:00:00Z", "reviewBy": "2025-01-01"},
        {"id": "k-draft", "role": "proof", "title": "Draft", "body": "Draft",
         "sensitive": False, "status": "draft", "version": 1, "authorId": owner.id},
    ]
    stored = validate_change(owner, None, stored)
    kit = build_brand_kit(stored, "golden", include_knowledge=True)
    assert kit["format"] == "buyeros-brand-kit-v1"
    assert kit["profile"]["glossary"] == "Cadence = 節奏"
    assert kit["profile"]["approvedClaims"] == "Weekly cadence"
    assert kit["playbook"]["cadenceStops"] == ["proposal"]
    assert kit["playbook"]["cadence"][1]["stageCopy"][0]["stage"] == "discovery"
    assert [item["title"] for item in kit["knowledge"]] == ["Approved"]
    encoded = json.dumps(kit)
    for forbidden in ("B01", "thread-1", "k-sensitive", "k-expired", "manual", "drafts"):
        assert forbidden not in encoded
    with pytest.raises(HTTPException):
        validate_brand_kit({**kit, "buyers": []})
    with pytest.raises(HTTPException):
        validate_brand_kit({**kit, "knowledge": [{**kit["knowledge"][0], "sensitive": True}]})

    built = room_from_brand_kit(
        kit, actor_id=owner.id, actor_name="Owner", workspace_role="owner",
        brand_id="brand-00000000-0000-4000-8000-000000000999",
    )
    new_room = built["room"]
    assert built["playbookState"] == "published"
    assert new_room["brand"]["playbookConfig"]["version"] == 1
    assert new_room["brand"]["playbookConfig"]["cadenceStops"] == ["proposal"]
    assert new_room["knowledgeEntries"][0]["status"] == "approved"
    assert new_room["opportunities"] == [] and new_room["threads"] == [] and new_room["manual"] == []
    clean_archive = {
        "version": 1, "current": new_room["brand"]["id"], "rooms": [new_room], "lang": "en",
        "personal": [], "onboarding": {"mode": "clean", "profileConfirmed": True},
    }
    checked = validate_change(owner, None, clean_archive)
    roundtrip = build_brand_kit(checked, new_room["brand"]["id"], include_knowledge=True)
    assert roundtrip["profile"] == kit["profile"]
    assert roundtrip["playbook"] == kit["playbook"]
    assert roundtrip["knowledge"] == kit["knowledge"]
    editor_room = room_from_brand_kit(
        kit, actor_id="editor-1", actor_name="Editor", workspace_role="editor",
        brand_id="brand-00000000-0000-4000-8000-000000000998",
    )["room"]
    assert editor_room["brand"].get("playbookConfig") is None
    assert editor_room["playbookProposal"]["authorId"] == "editor-1"


def test_stage_aware_cadence_and_stops_validate_and_pin_with_history():
    config = playbook_config(base="services", version=1)
    config["cadence"][1]["stageCopy"] = [{
        "stage": "discovery",
        "goal": {"en": "Discovery goal", "zh": "需求了解目標"},
        "question": {"en": "Which outcome matters?", "zh": "最重視邊個成果？"},
    }]
    config["cadenceStops"] = ["proposal"]
    payload = fixture()
    payload["rooms"][0]["brand"].update({"playbook": "services", "playbookConfig": config})
    payload["rooms"][0]["playbookHistory"] = [config]
    stored = validate_change(writer, None, payload)
    active = stored["rooms"][0]["brand"]["playbookConfig"]
    assert active["cadenceStops"] == ["proposal"]
    assert active["cadence"][1]["stageCopy"][0]["stage"] == "discovery"
    resolved = {"base": "services", "config": active}
    assert configured_cadence_stops(resolved) == ["proposal"]
    assert configured_cadence(resolved, "discovery")[1]["question"]["en"] == "Which outcome matters?"

    bad_stage = deepcopy(payload)
    bad_stage["rooms"][0]["brand"]["playbookConfig"]["cadence"][1]["stageCopy"][0]["stage"] = "won"
    with pytest.raises(HTTPException):
        validate_change(writer, None, bad_stage)
    bad_stop = deepcopy(payload)
    bad_stop["rooms"][0]["brand"]["playbookConfig"]["cadenceStops"] = ["identified"]
    with pytest.raises(HTTPException):
        validate_change(writer, None, bad_stop)
    influenced = validate_change(writer, None, payload)
    assert influenced["rooms"][0]["playbookHistory"][0]["cadence"][1]["stageCopy"][0]["stage"] == "discovery"


@pytest.fixture
def api_lab(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.delenv("STUDIO_PILOT_WORKER", raising=False)
    with TestClient(create_app(), base_url=ORIGIN, headers=HEADERS) as client:
        yield client, Store(dsn)


def test_brand_kit_export_import_endpoints_audit_and_role_guard(api_lab):
    client, store = api_lab
    actor = account(client)["actor"]
    workspace = new_workspace(client, "Kit workspace")
    archive = validate_change(
        Actor(actor["id"], actor["name"], "operator", workspace_id=workspace["id"], workspace_role="owner"),
        None, fixture(),
    )
    save = client.put("/api/pilot/workspace", json={
        "actorId": actor["id"], "expected": 0, "operation": str(uuid.uuid4()), "archive": archive,
    })
    assert save.is_success and save.json()["revision"] == 1
    exported = client.post("/api/pilot/brand-kit/export", json={
        "brandId": "golden", "includeKnowledge": False,
    })
    assert exported.is_success
    kit = exported.json()["kit"]
    assert kit["format"] == "buyeros-brand-kit-v1"
    assert kit["profile"]["name"] == "Golden Resources"
    assert "buyers" not in kit and "threads" not in kit and "drafts" not in kit
    imported = client.post("/api/pilot/brand-kit/import", json={
        "expected": 1, "operation": str(uuid.uuid4()), "kit": kit,
    })
    assert imported.is_success, imported.text
    body = imported.json()
    assert body["revision"] == 2
    new_room = next(room for room in body["archive"]["rooms"]
                    if room["brand"]["id"] != "golden")
    assert new_room["brand"]["name"] == "Golden Resources"
    assert new_room["brand"]["playbookConfig"]["version"] == 1
    audit = client.get("/api/pilot/audit").json()["items"]
    actions = [item["action"] for item in audit]
    assert "brand.kit_exported" in actions
    assert "brand.kit_imported" in actions
    with store.connect() as conn:
        rows = conn.execute(
            """SELECT action, metadata FROM studio_pilot.audit_events
               WHERE workspace_id = %s AND action IN ('brand.kit_exported','brand.kit_imported')""",
            (workspace["id"],),
        ).fetchall()
    assert {row["action"] for row in rows} == {"brand.kit_exported", "brand.kit_imported"}
    assert all("Golden Resources" not in json.dumps(row["metadata"]) for row in rows)
    viewer_client = TestClient(client.app, base_url=ORIGIN, headers=HEADERS)
    viewer_account = account(viewer_client, role="viewer")
    invitation = client.post("/api/pilot/workspaces/invitations", json={
        "alias": viewer_account["actor"]["name"], "role": "viewer",
    })
    assert invitation.is_success
    assert viewer_client.post("/api/pilot/workspaces/invitations/accept", json={
        "token": invitation.json()["token"],
    }).is_success
    viewer_revision = viewer_client.get("/api/pilot/workspace").json()["revision"]
    denied = viewer_client.post("/api/pilot/brand-kit/import", json={
        "expected": viewer_revision, "operation": str(uuid.uuid4()), "kit": kit,
    })
    assert denied.status_code == 403 and denied.json()["detail"] == "brand_kit_access"
