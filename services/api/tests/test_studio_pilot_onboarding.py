"""Phase 10A clean-tenant separation, demo sandbox and activation milestones."""
import os
import uuid
from contextlib import contextmanager

from fastapi.testclient import TestClient
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.documents import extract_file
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_domain import fixture


ORIGIN = "http://127.0.0.1:55224"
HEADERS = {"Origin": ORIGIN, "X-Pilot-Request": "1"}
ONBOARDING_ID = "brand-00000000-0000-4000-8000-000000000001"


@contextmanager
def _client(monkeypatch, clean=True):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.setenv("STUDIO_PILOT_LEGACY_SAMPLE", "0" if clean else "1")
    monkeypatch.delenv("STUDIO_PILOT_WORKER", raising=False)
    monkeypatch.delenv("STUDIO_PILOT_HOSTED", raising=False)
    with TestClient(create_app(), base_url=ORIGIN, headers=HEADERS) as client:
        yield client, Store(dsn)


@pytest.fixture
def clean_client(monkeypatch):
    with _client(monkeypatch, clean=True) as pair:
        yield pair


@pytest.fixture
def legacy_client(monkeypatch):
    with _client(monkeypatch, clean=False) as pair:
        yield pair


def _account(client):
    body = {"name": "qa-" + uuid.uuid4().hex[:14], "passphrase": uuid.uuid4().hex, "role": "operator"}
    assert client.post("/api/pilot/register", json=body, headers=HEADERS).is_success
    return client.get("/api/pilot/workspace").json()


def _clean_room(name="Northstar Advisory", *, services=True):
    return {
        "brand": {
            "id": ONBOARDING_ID, "name": name,
            "project": name + " · Market development", "product": "Forecast model and operating cadence",
            "market": "United Kingdom", "positioning": "Advisory for growing B2B teams",
            "criteria": "COO and finance leaders in mid-market B2B teams",
            "tone": "Clear and practical", "exclusions": "No unapproved pricing or outcome claims",
            "playbook": "services" if services else "wholesale",
            "defaultLanguage": "en", "signature": name, "approvedClaims": "Weekly operating cadence",
            "glossary": "Operating cadence = 營運節奏", "aiModel": "mimo-v2.6-flash", "aiBudgetUsd": 0,
        },
        "enabled": True, "memories": [], "threads": [], "manual": [], "drafts": [], "saved": [],
    }


def _clean_archive(*, confirmed=False, sample=False, document=None, question=False):
    room = _clean_room()
    if document:
        room["documents"] = [document]
        thread_id = "clean-doc-thread"
        citation = {
            "docId": document["id"], "docName": document["name"], "sourceType": document["sourceType"],
            "docVersion": 1, "chunkId": document["chunks"][0]["id"],
            "heading": document["chunks"][0].get("heading"), "excerpt": document["chunks"][0]["text"],
        }
        room["threads"] = [{
            "id": thread_id, "title": "Northstar brief", "compose": "",
            "log": [{"by": "user", "text": "What deliverables are included in the brief?"}]
            + ([{"by": "assistant", "text": "Deliverables include a forecast model and weekly operating cadence.",
                 "citations": [citation]}] if question else []),
            "stage": "document", "brief": {
                "product": "Forecast model and operating cadence", "market": "United Kingdom",
                "count": 3, "email": False, "language": "en", "revision": 1,
            },
            "previous": [], "selected": [], "source": False, "sourceIds": [document["id"]],
        }]
    return {
        "version": 1, "current": ONBOARDING_ID, "lang": "en", "rooms": [room],
        "onboarding": {
            "mode": "clean", "profileConfirmed": confirmed,
            "demoOpen": False, "sampleReplyDone": sample,
        },
    }


def test_clean_tenant_hides_demo_catalog_until_explicitly_opened(clean_client, monkeypatch):
    client, _ = clean_client
    state = _account(client)
    assert state["projects"] == [] and state["archive"] is None
    demo = client.get("/api/pilot/demo").json()["projects"]
    assert [project["brand"]["id"] for project in demo] == ["golden", "harbour"]
    saved = client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": state["actor"]["id"], "expected": 0, "operation": uuid.uuid4().hex,
        "archive": _clean_archive(),
    })
    assert saved.is_success, saved.text
    clean = client.get("/api/pilot/workspace").json()
    assert clean["projects"] == []
    assert [room["brand"]["name"] for room in clean["archive"]["rooms"]] == ["Northstar Advisory"]
    assert "Golden Resources" not in clean["archive"]["rooms"][0]["brand"]["name"]

    with_demo = _clean_archive()
    monkeypatch.setenv("STUDIO_PILOT_LEGACY_SAMPLE", "1")
    demo_room = fixture()["rooms"][0]
    monkeypatch.setenv("STUDIO_PILOT_LEGACY_SAMPLE", "0")
    with_demo["rooms"].append(demo_room)
    with_demo["current"] = "golden"
    with_demo["onboarding"]["demoOpen"] = True
    opened = client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": state["actor"]["id"], "expected": 1, "operation": uuid.uuid4().hex, "archive": with_demo,
    })
    assert opened.is_success, opened.text
    snapshot = client.get("/api/pilot/workspace").json()
    assert {project["brand"]["id"] for project in snapshot["projects"]} == {"golden", "harbour"}
    assert any(room["brand"]["id"] == "golden" for room in snapshot["archive"]["rooms"])


def test_legacy_sample_flag_keeps_existing_fixture_behavior(legacy_client):
    client, _ = legacy_client
    state = _account(client)
    assert [project["brand"]["id"] for project in state["projects"]] == ["golden", "harbour"]


def test_clean_activation_milestones_store_timestamps_only(clean_client):
    client, store = clean_client
    state = _account(client)
    actor_id = state["actor"]["id"]
    document = extract_file(
        "northstar-brief.md",
        b"# Deliverables\n\nDeliverables include a forecast model and weekly operating cadence.\n",
    )
    payload = _clean_archive(confirmed=True, sample=True, document=document, question=True)
    saved = client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": actor_id, "expected": 0, "operation": uuid.uuid4().hex, "archive": payload,
    })
    assert saved.is_success, saved.text
    summary = client.get("/api/pilot/onboarding").json()
    assert summary["workspaceScoped"] is False
    assert summary["tenantKey"] == f"personal:{actor_id}"
    expected = {"signup", "brand_confirmed", "document_added", "document_selected",
                "first_sourced_answer", "sample_reply_confirmed"}
    assert expected <= set(summary["events"])
    assert summary["firstValueAt"] and summary["secondsToFirstValue"] is not None
    assert summary["nextAction"] is None
    with store.connect() as conn:
        columns = {row["column_name"] for row in conn.execute(
            """SELECT column_name FROM information_schema.columns
               WHERE table_schema='studio_pilot' AND table_name='onboarding_events'"""
        ).fetchall()}
        assert columns == {"tenant_key", "event", "workspace_id", "actor_id", "occurred_at"}
        rows = conn.execute(
            "SELECT tenant_key, event FROM studio_pilot.onboarding_events WHERE actor_id=%s", (actor_id,)
        ).fetchall()
        assert expected <= {row["event"] for row in rows}


def test_team_onboarding_tracks_invitation_without_personal_event_leak(clean_client):
    client, _ = clean_client
    _account(client)
    created = client.post("/api/pilot/workspaces", json={"name": "Clean Team"}, headers=HEADERS)
    assert created.is_success
    team = created.json()
    snapshot = client.get("/api/pilot/workspace").json()
    assert snapshot["workspaceId"] == team["id"] and snapshot["projects"] == []
    invite = client.post("/api/pilot/workspaces/invitations", json={
        "email": "clean-teammate@example.test", "role": "editor",
    }, headers=HEADERS)
    assert invite.is_success, invite.text
    summary = client.get("/api/pilot/onboarding").json()
    assert summary["workspaceScoped"] is True and summary["tenantKey"] == team["id"]
    assert "teammate_invited" in summary["events"]
    assert "signup" in summary["events"]


def test_clean_wholesale_brand_stays_isolated_from_demo_and_other_documents(clean_client):
    client, _ = clean_client
    state = _account(client)
    services_archive = _clean_archive()
    services_archive["rooms"].append(_clean_room("Northstar Advisory", services=True))
    services_archive["rooms"][1]["brand"] = {**services_archive["rooms"][1]["brand"],
        "id": "brand-00000000-0000-4000-8000-000000000002", "name": "Northstar Advisory"}
    services_archive["rooms"][1]["documents"] = [extract_file("northstar.md", b"# Scope\n\nAdvisory workshop.")]
    wholesale_room = _clean_room("Harbour Wholesale", services=False)
    wholesale_room["brand"]["id"] = "brand-00000000-0000-4000-8000-000000000003"
    wholesale_room["brand"]["product"] = "Smaller wholesale packs"
    wholesale_room["documents"] = [extract_file("wholesale.md", b"# Offer\n\nSmaller wholesale packs for independent shops.")]
    services_archive["rooms"].append(wholesale_room)
    saved = client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": state["actor"]["id"], "expected": 0, "operation": uuid.uuid4().hex,
        "archive": services_archive,
    })
    assert saved.is_success, saved.text
    snapshot = client.get("/api/pilot/workspace").json()
    assert snapshot["projects"] == []
    names = {room["brand"]["name"] for room in snapshot["archive"]["rooms"]}
    assert names == {"Northstar Advisory", "Harbour Wholesale"}
    assert all("Golden Resources" not in name and "Thai rice" not in str(snapshot) for name in names)
    search = client.post("/api/pilot/documents/search", headers=HEADERS, json={
        "brandId": "brand-00000000-0000-4000-8000-000000000003",
        "query": "smaller wholesale packs",
    })
    assert search.is_success and search.json()["results"][0]["docName"] == "wholesale.md"
