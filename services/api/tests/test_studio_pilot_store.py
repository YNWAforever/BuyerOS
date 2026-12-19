"""Pilot-only tests. Database cases require an explicit disposable pilot DSN."""

import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, replace
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from buyeros_api.studio_pilot.identity import (
    COOKIE_NAME,
    _hash_passphrase,
    _verify_passphrase,
    install_identity,
    require_actor,
)
from buyeros_api.studio_pilot.store import Actor, Store, _request_hash


LOCAL = "postgresql://127.0.0.1/buyeros_test_studio_pilot"
LOGIN = "/api/pilot/login"
REGISTER = "/api/pilot/register"
LOGOUT = "/api/pilot/logout"
PASSPHRASE = "a synthetic passphrase"


def client_for(store):
    app = FastAPI()
    install_identity(app, store)
    return TestClient(app)


def actor_for(store, client):
    token = client.cookies.get(COOKIE_NAME, "")
    request = Request({"type": "http", "headers": [(b"cookie", f"{COOKIE_NAME}={token}".encode())]})
    return require_actor(request, store)


@pytest.mark.parametrize("dsn", [
    LOCAL.replace("127.0.0.1", "localhost"),
    LOCAL.replace("127.0.0.1", "127.0.0.2"),
    LOCAL.replace("127.0.0.1", "127.0.0.1,192.0.2.1"),
    LOCAL.replace("studio_pilot", "api"),
    LOCAL + "production",
    LOCAL + "/other",
    LOCAL + "?hostaddr=192.0.2.1",
    LOCAL + "?dbname=other",
    LOCAL + "?service=other",
    LOCAL + "\x00ignored",
    LOCAL.replace("127.0.0.1", "127.0.0.1:65536"),
    LOCAL.replace("127.0.0.1", "192.0.2.1") + "?host=127.0.0.1",
    "host=127.0.0.1 hostaddr=192.0.2.1 dbname=buyeros_test_studio_pilot",
    "",
])
def test_rejects_foreign_and_indirect_targets_before_connect(dsn):
    with pytest.raises(ValueError):
        Store(dsn)


def test_accepts_disposable_pilot_names_without_connecting():
    Store(LOCAL)
    Store("postgresql://tester:{{PASSWORD_kffZPmTy}}@127.0.0.1:5433/buyeros_test_studio_pilot_run_2")


def test_request_digest_preserves_revision_and_content_but_ignores_object_key_order():
    original = _request_hash(0, {"choice": {"a": 1, "b": 2}, "text": "改"})
    assert original == _request_hash(0, {"text": "改", "choice": {"b": 2, "a": 1}})
    assert original != _request_hash(1, {"choice": {"a": 1, "b": 2}, "text": "改"})
    assert original != _request_hash(0, {"choice": {"a": 1, "b": 2}, "text": "新"})
    with pytest.raises(HTTPException) as error:
        _request_hash(0, {"score": float("nan")})
    assert error.value.status_code == 422


def test_actor_serialization_keeps_session_private_and_default_policy_is_per_owner():
    actor = Actor("one", "first", "viewer", _session_hash="private")
    actor.policy["blocked"] = True
    assert Actor("two", "second", "operator").policy == {}
    assert asdict(actor) == {
        "id": "one", "name": "first", "role": "viewer", "policy": {"blocked": True},
        "workspace_id": None, "workspace_name": None, "workspace_role": None,
        "account_role": "viewer",
    }


def test_passphrase_hash_is_salted_and_checks_the_whole_value():
    phrase = "測試" * 64
    hashed = _hash_passphrase(phrase)
    assert hashed != _hash_passphrase(phrase)
    assert phrase.encode() not in hashed
    assert _verify_passphrase(phrase, hashed)
    assert not _verify_passphrase(phrase[:-1], hashed)
    assert not _verify_passphrase(phrase, None)


@pytest.mark.parametrize("changes", [
    {"name": "ab"}, {"name": "a" * 33}, {"name": "a/b"}, {"name": "a b"},
    {"name": "abc\n"}, {"name": 123}, {"role": "admin"}, {"policy": {}},
    {"passphrase": "1234567"}, {"passphrase": "a" * 129}, {"passphrase": 12345678},
])
def test_bad_registration_never_echoes_credentials_or_contacts_db(changes):
    body = {"name": "abc", "passphrase": PASSPHRASE, "role": "viewer", **changes}
    response = client_for(None).post(REGISTER, json=body)
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str)
    assert str(body["passphrase"]) not in response.text


def test_rejects_role_injection_bad_json_and_missing_session():
    client = client_for(None)
    for response in [
        client.post(LOGIN, json={"name": "abc", "passphrase": PASSPHRASE, "role": "operator"}),
        client.post(LOGIN, content=b"{", headers={"Content-Type": "application/json"}),
        client.post(LOGOUT, json={"id": "other"}),
    ]:
        assert response.status_code == 422
        assert isinstance(response.json()["detail"], str)
    with pytest.raises(HTTPException) as error:
        actor_for(None, client)
    assert error.value.status_code == 401


@pytest.fixture
def store():
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("requires STUDIO_PILOT_TEST_DSN")
    pilot = Store(dsn)
    pilot.setup()
    return pilot


def register(store, client, role="operator"):
    name = "test_" + uuid4().hex[:24]
    response = client.post(REGISTER, json={"name": name, "passphrase": PASSPHRASE, "role": role})
    assert response.status_code == 200 and response.json() == {"ok": True}
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "max-age=" in cookie
    actor = actor_for(store, client)
    assert (actor.name, actor.role, actor.policy) == (name, role, {})
    return actor


def test_login_failure_duplicate_alias_logout_and_independent_device(store):
    first, second = client_for(store), client_for(store)
    actor = register(store, first, "viewer")
    credentials = {"name": actor.name.upper(), "passphrase": PASSPHRASE}
    wrong = {**credentials, "passphrase": "wrong passphrase"}
    assert second.post(REGISTER, json={**wrong, "role": "operator"}).status_code == 409
    denied = second.post(LOGIN, json=wrong)
    unknown = second.post(LOGIN, json={**credentials, "name": uuid4().hex})
    assert denied.status_code == unknown.status_code == 401
    assert denied.json() == unknown.json()
    assert COOKIE_NAME not in second.cookies
    assert second.post(LOGIN, json=credentials).json() == {"ok": True}
    assert actor_for(store, second) == actor
    token = second.cookies[COOKIE_NAME]
    assert token != first.cookies[COOKIE_NAME]
    assert second.post(LOGOUT, json={}).json() == {"ok": True}
    assert COOKIE_NAME not in second.cookies
    second.cookies.set(COOKIE_NAME, token)
    with pytest.raises(HTTPException) as error:
        actor_for(store, second)
    assert error.value.status_code == 401
    assert actor_for(store, first) == actor


def test_expiry_and_account_switch_invalidate_outstanding_requests(store):
    client = client_for(store)
    old = register(store, client)
    current = register(store, client)
    assert old.id != current.id
    with pytest.raises(HTTPException) as error:
        store.write(old, 0, "late", {}, keep)
    assert error.value.status_code == 401
    assert store.read(current) == (0, None)
    with store.connect() as conn:
        conn.execute(
            "UPDATE studio_pilot.sessions SET expires_at = now() - interval '1 second' "
            "WHERE actor_id = %s", (current.id,),
        )
    for check in (lambda: actor_for(store, client), lambda: store.read(current)):
        with pytest.raises(HTTPException) as error:
            check()
        assert error.value.status_code == 401


def keep(actor, old, payload):
    return payload


def test_receipts_are_request_and_owner_scoped_and_survive_later_edits(store):
    a = register(store, client_for(store))
    b = register(store, client_for(store))
    assert store.read(a) == (0, None)
    payload = {"text": "草稿", "buyer": "sample"}
    assert store.write(a, 0, "op", payload, keep) == 1
    assert store.read(b) == (0, None)
    with pytest.raises(HTTPException) as error:
        store.read(replace(b, id=a.id))
    assert error.value.status_code == 401
    assert store.write(b, 0, "op", {"text": "other"}, keep) == 1
    assert store.write(a, 1, "next", {"text": "edited"}, keep) == 2
    store.setup()
    retry = {"buyer": "sample", "text": "草稿"}
    assert store.write(a, 0, "op", retry, pytest.fail) == 1
    for expected, operation, changed in [
        (1, "stale", payload), (2, "op", payload), (0, "op", {"text": "changed"}),
    ]:
        with pytest.raises(HTTPException) as error:
            store.write(a, expected, operation, changed, pytest.fail)
        assert (error.value.status_code, error.value.detail) == (409, "conflict")
    assert store.read(a) == (2, {"text": "edited"})
    assert store.read(b) == (1, {"text": "other"})


def test_validation_sees_locked_current_permissions_and_rolls_back_on_denial(store):
    client = client_for(store)
    original = register(store, client)
    assert store.write(original, 0, "start", {"draft": "private"}, keep) == 1
    with store.connect() as conn:
        conn.execute(
            """UPDATE studio_pilot.actors SET role = 'viewer', policy = '{"revoked": true}'
               WHERE id = %s""", (original.id,),
        )
    refreshed = actor_for(store, client)
    assert refreshed == Actor(original.id, original.name, "viewer", {"revoked": True})
    with pytest.raises(HTTPException) as error:
        store.read(original)
    assert error.value.status_code == 409

    def deny(actor, old, payload):
        assert actor == refreshed
        assert old == {"draft": "private"}
        assert payload == {"edit": "new"}
        raise HTTPException(403, "denied")

    with pytest.raises(HTTPException) as error:
        store.write(original, 1, "save", {"edit": "new"}, deny)
    assert error.value.status_code == 403
    assert store.read(refreshed) == (1, {"draft": "private"})
    assert store.write(refreshed, 1, "save", {"edit": "new"}, lambda *_: {"checked": True}) == 2
    assert store.read(refreshed) == (2, {"checked": True})


def test_concurrent_writers_share_a_revision_lock(store):
    actor = register(store, client_for(store))
    barrier = Barrier(2)

    def write(operation):
        barrier.wait(timeout=5)
        try:
            return store.write(actor, 0, operation, {"winner": operation}, keep)
        except HTTPException as exc:
            return exc.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(write, ["left", "right"]))
    assert sorted(results) == [1, 409]
    winner = ["left", "right"][results.index(1)]
    assert store.read(actor) == (1, {"winner": winner})
