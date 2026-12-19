"""Phase 26C — isolated local cohort seeding, verification and cleanup."""
import json
import os
import secrets
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import psycopg
import psycopg.sql
import pytest
from fastapi.testclient import TestClient
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from buyeros_api.studio_pilot.app import create_app, pilot_origin
from buyeros_api.studio_pilot.cohort_seed import (
    SEED_FORMAT, SEED_PACKS, _app_environment, build_seed_archive, cleanup_cohort, seed_cohort, status_cohort,
)
from buyeros_api.studio_pilot.schema import Archive


def _dsn():
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    return dsn


@pytest.fixture
def isolated_dsn():
    """Seed and verify a fresh cohort database, independent of other tests' rows."""
    base = _dsn()
    parts = conninfo_to_dict(base)
    admin = {key: parts[key] for key in ("user", "password", "host", "port") if key in parts}
    name = f"buyeros_test_studio_pilot_iso_{secrets.token_hex(4)}"
    with psycopg.connect(**admin, dbname="postgres", autocommit=True) as conn:
        conn.execute(psycopg.sql.SQL("CREATE DATABASE {}").format(psycopg.sql.Identifier(name)))
    try:
        yield make_conninfo(**{**parts, "dbname": name})
    finally:
        with psycopg.connect(**admin, dbname="postgres", autocommit=True) as conn:
            conn.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                "WHERE datname = %s AND pid <> pg_backend_pid()", (name,),
            )
            conn.execute(psycopg.sql.SQL("DROP DATABASE IF EXISTS {}").format(psycopg.sql.Identifier(name)))


def test_human_cohort_requires_offline_isolated_services(monkeypatch):
    monkeypatch.setenv("STUDIO_PILOT_DB_MODE", "local")
    monkeypatch.setenv("BUYEROS_GMAIL_OFFLINE", "1")
    monkeypatch.setenv("STUDIO_PILOT_LEGACY_SAMPLE", "0")
    monkeypatch.setenv("STUDIO_PILOT_GO", "0")
    mail = SimpleNamespace(public_url="http://127.0.0.1:55222", mode="capture")
    cohort = SimpleNamespace(_params={"dbname": "buyeros_test_studio_pilot_cohort_demo27"})
    personal = SimpleNamespace(_params={"dbname": "buyeros_test_studio_pilot"})
    assert pilot_origin(55227, None, mail, cohort, cohort) == "http://127.0.0.2:55227"
    for port in (55222, 55224, 55226, 443):
        with pytest.raises(ValueError, match="isolated cohort service"):
            pilot_origin(port, None, mail, cohort, cohort)
    for web, worker in [(cohort, personal), (personal, personal)]:
        with pytest.raises(ValueError):
            pilot_origin(55227, None, mail, web, worker)
    for key, value in [("BUYEROS_GMAIL_OFFLINE", "0"), ("STUDIO_PILOT_GO", "1"), ("STUDIO_PILOT_DB_MODE", "managed")]:
        with monkeypatch.context() as environment:
            environment.setenv(key, value)
            with pytest.raises(ValueError):
                pilot_origin(55227, None, mail, cohort, cohort)
    mail.mode = "resend"
    with pytest.raises(ValueError):
        pilot_origin(55227, None, mail, cohort, cohort)


def test_seed_packs_build_valid_isolated_archives():
    assert [pack["id"] for pack in SEED_PACKS] == ["P01", "P02", "P03", "P04", "P05"]
    brand_ids, names = set(), set()
    for pack in SEED_PACKS:
        archive = build_seed_archive(pack, "2026-12-18")
        validated = Archive.model_validate(archive)
        room = validated.rooms[0]
        assert validated.current == pack["brand"]["id"] == room.brand.id
        assert room.brand.name == pack["brand"]["name"]
        assert room.brand.playbook == pack["playbook"]
        assert room.brand.defaultLanguage == pack["lang"]
        assert validated.lang == pack["lang"]
        assert room.brand.aiBudgetUsd == 0
        assert len(room.documents) == 1
        assert room.documents[0].name == pack["brief"]["name"]
        assert len(room.documents[0].chunks) == len(pack["brief"]["sections"])
        assert len(room.manual) == 2
        assert all(len(buyer.id) == 36 for buyer in room.manual)
        assert all(buyer.eligibility == "accepted" and buyer.sample is False for buyer in room.manual)
        assert room.threads == [] and room.drafts == [] and room.opportunities == []
        assert archive["onboarding"]["mode"] == "clean" and archive["onboarding"]["profileConfirmed"] is True
        brand_ids.add(room.brand.id)
        names.add(room.brand.name)
    assert len(brand_ids) == 5 and len(names) == 5
    assert {pack["playbook"] for pack in SEED_PACKS} == {"services", "wholesale", "partnership", "agency"}
    assert [pack["language"] for pack in SEED_PACKS] == ["en", "zh", "en", "mixed", "zh"]
    assert all(pack["brand"]["project"] for pack in SEED_PACKS)


def test_seed_creates_isolated_accounts_and_cleanup_removes_only_seeded_ones(tmp_path, isolated_dsn):
    dsn = isolated_dsn
    run_id = secrets.token_hex(4)
    now = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)
    result = seed_cohort(dsn, run_id, port=55224, output_dir=tmp_path, now=now)
    assert result["ok"] is True and result["ready"] is True
    assert [account["code"] for account in result["accounts"]] == ["P01", "P02", "P03", "P04", "P05", "LEAD"]
    assert len(result["credentials"]) == 6
    assert all(check["ok"] for check in result["checks"])
    assert result["ledger"]["goCallsAdded"] == 0
    assert result["ledger"]["chargedMicrosAdded"] == 0
    assert result["ledger"]["after"]["mailActive"] == 0
    manifest_path = Path(result["manifest"])
    sheet_path = Path(result["runSheet"])
    assert manifest_path.exists() and sheet_path.exists()
    manifest_text = manifest_path.read_text(encoding="utf-8")
    sheet_text = sheet_path.read_text(encoding="utf-8")
    manifest = json.loads(manifest_text)
    assert manifest["format"] == SEED_FORMAT and manifest["runId"] == run_id
    assert manifest["mode"] == "simulation" and manifest["ready"] is True
    assert "Simulation only" in sheet_text and "Passphrases" in sheet_text
    for entry in result["credentials"]:
        assert entry["passphrase"] not in manifest_text
        assert entry["passphrase"] not in sheet_text
        assert entry["alias"] in sheet_text
        assert entry["alias"].startswith(f"pilot-{run_id}-")
    assert {account["brandName"] for account in result["accounts"][:5]} == {pack["brand"]["name"] for pack in SEED_PACKS}

    with psycopg.connect(dsn) as conn:
        rows = conn.execute(
            "SELECT id::text, name, archive->'rooms'->0->'brand'->>'name' FROM studio_pilot.actors WHERE name LIKE %s",
            (f"pilot-{run_id}-%",),
        ).fetchall()
        assert len(rows) == 6
        assert len({row[0] for row in rows}) == 6
        seeded_brands = [row[2] for row in rows if row[2]]
        assert len(seeded_brands) == 5 and len(set(seeded_brands)) == 5
        outsider = f"qa-outsider-{secrets.token_hex(4)}"
        conn.execute(
            "INSERT INTO studio_pilot.actors (name, passphrase_hash, role) VALUES (%s, decode('00','hex'), 'operator')",
            (outsider,),
        )
        conn.commit()

    with _app_environment(dsn, 55224):
        headers = {"Origin": "http://127.0.0.1:55224", "X-Pilot-Request": "1"}
        with TestClient(create_app(), base_url="http://127.0.0.1:55224", headers=headers) as client:
            for account, entry in zip(result["accounts"], result["credentials"]):
                client.cookies.clear()
                login = client.post("/api/pilot/login", json={
                    "name": entry["alias"], "passphrase": entry["passphrase"],
                })
                assert login.is_success
                view = client.get("/api/pilot/workspace").json()
                assert view["projects"] == []
                if account["code"] == "LEAD":
                    assert view["archive"] is None
                    continue
                room = view["archive"]["rooms"][0]
                assert room["brand"]["name"] == account["brandName"]
                assert room["brand"]["playbook"] == account["playbook"]
                assert [document["name"] for document in room["documents"]] == [account["briefName"]]
                assert sorted(buyer["name"] for buyer in room["manual"]) == sorted(account["buyers"])
                assert room["threads"] == [] and room["drafts"] == []

    status = status_cohort(dsn, run_id, output_dir=tmp_path)
    assert status["ready"] is True and status["accountsAlive"] == 6 and status["accounts"] == 6

    cleaned = cleanup_cohort(dsn, run_id, output_dir=tmp_path)
    assert cleaned["ok"] is True
    assert cleaned["actorsDeleted"] == 6
    assert cleaned["remainingActors"] == 0 and cleaned["remainingWorkspaces"] == 0
    with psycopg.connect(dsn) as conn:
        remaining = conn.execute(
            "SELECT count(*) FROM studio_pilot.actors WHERE name LIKE %s", (f"pilot-{run_id}-%",),
        ).fetchone()[0]
        assert remaining == 0
        outsider_exists = conn.execute(
            "SELECT count(*) FROM studio_pilot.actors WHERE name = %s", (outsider,),
        ).fetchone()[0]
        assert outsider_exists == 1
        conn.execute("DELETE FROM studio_pilot.actors WHERE name = %s", (outsider,))
        conn.commit()

    after = status_cohort(dsn, run_id, output_dir=tmp_path)
    assert after["ready"] is False and after["accountsAlive"] == 0
    with pytest.raises(FileExistsError):
        seed_cohort(dsn, run_id, port=55224, output_dir=tmp_path, now=now)


def test_seed_rejects_bad_run_ids_and_missing_manifests(tmp_path):
    with pytest.raises(ValueError):
        seed_cohort("postgresql://invalid", "BAD ID", output_dir=tmp_path)
    with pytest.raises(FileNotFoundError):
        status_cohort("postgresql://invalid", "abcd", output_dir=tmp_path)
