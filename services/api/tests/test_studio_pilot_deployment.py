import base64

import pytest

from buyeros_api.studio_pilot.deployment import (
    database_mode, open_portable, portable_key, seal_portable, managed_database_params,
)
from buyeros_api.studio_pilot.store import Store


def test_database_mode_defaults_local_and_managed_requires_safe_external_dsn(monkeypatch):
    assert database_mode({}) == "local"
    assert database_mode({"STUDIO_PILOT_DB_MODE": "managed"}) == "managed"
    with pytest.raises(ValueError):
        database_mode({"STUDIO_PILOT_DB_MODE": "sqlite"})
    valid = "postgresql://buyeros_app:fake-pass-123@db.staging.example.test:5432/buyeros_staging?sslmode=require"
    params = managed_database_params(valid)
    assert params["host"] == "db.staging.example.test" and params["sslmode"] == "require"
    assert params["user"] == "buyeros_app" and params["dbname"] == "buyeros_staging"
    for invalid in (
        "postgresql://postgres:fake-pass-123@db.staging.example.test:5432/buyeros_staging?sslmode=require",
        "postgresql://buyeros_app:fake-pass-123@127.0.0.1:5432/buyeros_staging?sslmode=require",
        "postgresql://buyeros_app:fake-pass-123@db.staging.example.test:5432/buyeros_staging",
        "postgresql://buyeros_app:fake-pass-123@db.staging.example.test:5432/production?sslmode=require",
        valid + "&options=-csearch_path=public",
    ):
        with pytest.raises(ValueError):
            managed_database_params(invalid)


def test_store_managed_mode_is_opt_in_and_does_not_connect(monkeypatch):
    monkeypatch.setenv("STUDIO_PILOT_DB_MODE", "managed")
    store = Store("postgresql://buyeros_worker:fake-pass-123@db.pilot.example.test:5432/buyeros_pilot?sslmode=verify-full")
    assert store._params["host"] == "db.pilot.example.test"
    assert store._params["sslmode"] == "verify-full"


def test_portable_backup_envelope_round_trips_and_rejects_wrong_key_or_tampering():
    key = b"\x11" * 32
    encoded = base64.urlsafe_b64encode(key).decode().rstrip("=")
    assert portable_key({"STUDIO_PILOT_BACKUP_KEY": encoded}) == key
    sealed = seal_portable(b"PGDMP-test-payload", key)
    assert sealed.startswith(b"v2.")
    assert open_portable(sealed, key) == b"PGDMP-test-payload"
    with pytest.raises(ValueError):
        open_portable(sealed, b"\x22" * 32)
    with pytest.raises(ValueError):
        open_portable(sealed[:-1] + bytes([sealed[-1] ^ 1]), key)
    with pytest.raises(ValueError):
        portable_key({"STUDIO_PILOT_BACKUP_KEY": "not-valid-base64!"})
