"""Local-only tests. The fixture account cannot be used outside MockTransport."""
import json
import os
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi.testclient import TestClient
import httpx
import pytest

from buyeros_api.studio_pilot import app
from buyeros_api.studio_pilot.go_account import GoAccount, GoCheck, verify_meter
from buyeros_api.studio_pilot.live import LiveTrial
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_domain import fixture
from test_studio_pilot_go_contract import envelope


def test_zero_paid_ceiling_and_quota_are_independent():
    usage = {key: {"percent": 3, "status": "ok"} for key in ("weekly", "monthly", "rolling")}
    assert verify_meter(usage) == 3
    for change in ({"percent": 100}, {"status": "blocked"}, {"percent": True},
                   {"percent": -1}, {"percent": float("nan")}, {"percent": 99}):
        with pytest.raises(ValueError):
            verify_meter(usage | {"rolling": usage["rolling"] | change})
    with pytest.raises(ValueError):
        verify_meter({})


@pytest.fixture
def user(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Isolated test database required")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.delenv("STUDIO_PILOT_GO", raising=False)
    origin = "http://127.0.0.1:55224"
    headers = {"Origin": origin, "X-Pilot-Request": "1"}
    with TestClient(app.create_app(), base_url=origin, headers=headers) as client:
        name = "test_" + uuid4().hex[:20]
        assert client.post("/api/pilot/register", json=dict(
            name=name, passphrase=uuid4().hex, role="operator")).is_success
        actor = client.get("/api/pilot/workspace").json()["actor"]
        archive = fixture()
        assert client.put("/api/pilot/workspace", json=dict(
            actorId=actor["id"], expected=0, operation=uuid4().hex, archive=archive)).is_success
        thread = archive["rooms"][0]["threads"][0]
        payload = dict(actorId=actor["id"], clientMessageId="live-msg", threadId=thread["id"],
                       brandId="golden", revision=1, lang="en", brief=thread["brief"], mode="live",
                       text="Prepare an introduction for the second buyer.", source=True, selected=thread["selected"])
        now = datetime.now(timezone.utc)
        account = GoAccount(actor_id=actor["id"], workspace="org_example", service_id="sa_example",
                            service_name="BuyerOS-Pilot", key="mock-credential-only",
                            issued_at=now, expires_at=now + timedelta(hours=2), policy="go-only",
                            balance_off=True, budget_usd=0)
        calls = []

        def answer(req):
            calls.append(req)
            item = json.loads(req.content)
            supplied = json.loads(item["messages"][1]["content"])["untrusted_data"]
            if "instruction" in supplied:
                output = dict(actions=["draft"], flags=[], position=2)
            else:
                output = dict(choices=[1 for _ in supplied["slots"]])
            return httpx.Response(200, json=envelope(json.dumps(output)) | {"id": f"mock-{len(calls)}"})

        trial = LiveTrial(account, checker=lambda _a: GoCheck("org_example", "sa_example", 3),
                          transport=httpx.MockTransport(answer))
        client.app.state.trial = trial
        yield client, payload, calls, trial, Store(dsn)


def test_team_workspace_cannot_inherit_personal_trial(user):
    client, payload, calls, _, store = user
    assert client.post("/api/pilot/workspaces", json={"name": "Offline team"}).is_success
    assert client.get("/api/pilot/workspace").json()["live"] is None
    response = client.post("/api/pilot/plan", json=payload)
    assert response.status_code == 422 and response.json()["detail"] == "go_disabled"
    assert calls == []
    with store.connect() as conn:
        assert not conn.execute("SELECT 1 FROM studio_pilot.go_turns WHERE actor_id=%s", (payload["actorId"],)).fetchone()


def test_mailbox_desktop_return_is_one_use_and_session_bound(user, tmp_path):
    from urllib.parse import parse_qs, urlparse
    from buyeros_api.studio_pilot.mailbox import MailboxConfig
    from test_studio_pilot_mailbox import transport
    client, payload, calls, *_ = user
    box = client.app.state.mailbox
    box.config = MailboxConfig("sample", "private", "http://127.0.0.1:55224/")
    box.token_dir = tmp_path
    exchanges = []
    box.transport = transport(exchanges)
    started = client.post("/api/pilot/mailbox/start", json={"threadId": payload["threadId"]})
    query = parse_qs(urlparse(started.json()["authUrl"]).query)
    params = {"code": "example", "state": query["state"][0]}
    assert query["redirect_uri"] == ["http://127.0.0.1:55224/"]
    assert not exchanges
    with TestClient(client.app, base_url="http://127.0.0.1:55224") as stranger:
        failed = stranger.get("/", params=params, follow_redirects=False)
        assert failed.status_code == 303 and failed.headers["location"] == "/?mailbox=error"
        assert not exchanges
    returned = client.get("/", params=params, follow_redirects=False)
    assert returned.status_code == 303
    assert parse_qs(urlparse(returned.headers["location"]).query) == {
        "mailbox": ["connected"], "c": [payload["threadId"]]}
    assert client.get("/api/pilot/mailbox").json()["connected"]
    blocked = client.post("/api/pilot/mailbox/thread", json={"brandId":"golden","itemId":"missing"})
    assert blocked.status_code == 403
    replay = client.get("/", params=params, follow_redirects=False)
    assert replay.headers["location"] == "/?mailbox=error"
    start_again = client.post("/api/pilot/mailbox/start", json={"threadId": payload["threadId"]})
    state = parse_qs(urlparse(start_again.json()["authUrl"]).query)["state"][0]
    denied = client.get("/", params={"state":state,"error":"access_denied"}, follow_redirects=False)
    assert parse_qs(urlparse(denied.headers["location"]).query) == {
        "mailbox":["error"],"c":[payload["threadId"]]}
    assert client.get("/api/pilot/mailbox").json()["connected"]
    assert len([url for url, _ in exchanges if url.endswith("/token")]) == 1
    assert not calls


def test_mailbox_is_explicitly_unconfigured_without_oauth_client(user):
    client, *_ = user
    status = client.get("/api/pilot/mailbox")
    assert status.status_code == 200
    assert status.json() == {"configured": False, "connected": False}
    start = client.post("/api/pilot/mailbox/start", json={})
    assert start.status_code == 503 and start.json()["detail"] == "mailbox_not_configured"
    callback = client.get("/api/pilot/mailbox/callback", params={"state": "bad", "code": "bad"},
                          follow_redirects=False)
    assert callback.status_code == 303 and callback.headers["location"] == "/?mailbox=error"


@pytest.mark.parametrize("privacy", [{"zdr": False}, {}, {"zdr": 1}])
def test_go_privacy_blocks_before_dispatch(user, monkeypatch, privacy):
    from buyeros_api.studio_pilot.go_account import check_current
    from buyeros_api.studio_pilot.go_transport import _MODEL

    client, payload, calls, trial, _ = user
    trial.checker = check_current
    paths = []

    def metadata(req):
        paths.append(req.url.path)
        if req.url.path == "/console/api/v2/me":
            return httpx.Response(200, json=dict(
                workspace=dict(id="org_example", name="Personal"), scopes=["models:request"],
                credential=dict(kind="service_key", service_account=dict(id="sa_example", name="BuyerOS-Pilot"))))
        assert req.url.path == "/inference/go/v1/models"
        return httpx.Response(200, json={"data": [{"id": _MODEL, "go": privacy}]})

    http_client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: http_client(transport=httpx.MockTransport(metadata), **kw))
    result = client.post("/api/pilot/plan", json=payload)
    assert result.status_code == 503
    assert result.json()["detail"] == "go_privacy_unavailable"
    assert paths == ["/console/api/v2/me", "/inference/go/v1/models"]
    assert not calls


def test_trial_only_approved_operator_live_label_replay_and_receipts(user):
    client, payload, calls, trial, store = user
    workspace = client.get("/api/pilot/workspace")
    assert workspace.json()["live"]["brandId"] == "golden"
    assert trial.account.key not in workspace.text and "sa_example" not in workspace.text
    result = client.post("/api/pilot/plan", json=payload)
    assert result.status_code == 200, result.text
    data = result.json()
    assert data["assistant"]["mode"] == "live"
    assert data["buyerId"] == "B02" and len(data["assistant"]["emails"]) == 1
    assert len(calls) == 2
    assert client.post("/api/pilot/plan", json=payload).json() == data
    assert client.post("/api/pilot/plan", json=payload | {"text": "Other"}).status_code == 409
    assert len(calls) == 2
    assert all(str(req.url) == "https://opencode.ai/inference/go/openai/v1/chat/completions" for req in calls)
    assert len({r.headers["x-opencode-session"] for r in calls}) == 1
    assert all(trial.account.key not in req.content.decode() for req in calls)
    with store.connect() as conn:
        ledger = conn.execute("SELECT * FROM studio_pilot.go_calls WHERE actor_id=%s", (payload["actorId"],)).fetchall()
    assert {r["purpose"] for r in ledger} == {"planner", "writer"}
    assert all(r["status"] == "verified" and r["charge_micros"] == 0 for r in ledger)
    assert all(word not in str(ledger) for word in (trial.account.key, payload["text"], "Hoo Hing"))
    saved = client.get("/api/pilot/workspace").json()["archive"]
    saved["rooms"][0]["threads"][0]["plan"] = data
    assert client.put("/api/pilot/workspace", json=dict(
        actorId=payload["actorId"], expected=1, operation=uuid4().hex, archive=saved)).is_success
    after = client.get("/api/pilot/workspace").json()
    assert after["archive"]["rooms"][0]["threads"][0]["plan"]["assistant"]["mode"] == "live"
    with store.connect() as conn:
        previous = conn.execute("SELECT result FROM studio_pilot.go_turns WHERE actor_id=%s",
                                (payload["actorId"],)).fetchone()
    assert previous["result"] is None
    assert client.post("/api/pilot/plan", json=payload).status_code == 409
    assert len(calls) == 2


def test_brand_profile_is_source_for_workspace_and_live_writing(user):
    client, payload, calls, trial, _ = user
    workspace = client.get("/api/pilot/workspace").json()
    archive = workspace["archive"]
    archive["rooms"][0]["brand"]["name"] = "Northstar Coffee"
    archive["rooms"][0]["brand"]["glossary"] = "泰國米 = Thai rice"
    saved = client.put("/api/pilot/workspace", json=dict(
        actorId=payload["actorId"], expected=workspace["revision"], operation=uuid4().hex, archive=archive))
    assert saved.is_success, saved.text
    state = client.get("/api/pilot/workspace").json()
    assert state["projects"][0]["brand"]["name"] == "Northstar Coffee"
    result = client.post("/api/pilot/plan", json=payload | {"revision": state["revision"]})
    assert result.status_code == 200, result.text
    emails = result.json()["assistant"]["emails"]
    assert emails and "Northstar Coffee" in emails[0]["body"]
    assert "Golden Resources" not in str(emails)


def test_brand_document_extract_save_and_search_are_brand_scoped(user):
    client, payload, *_ = user
    uploaded = client.post("/api/pilot/documents/extract-file",
                           data={"brandId": "golden"},
                           files={"file": ("scope.md", b"# Scope\n\nDiscovery workshop and forecast model deliverables.", "text/markdown")})
    assert uploaded.status_code == 200, uploaded.text
    document = uploaded.json()["document"]
    assert document["name"] == "scope.md" and document["chunks"]
    workspace = client.get("/api/pilot/workspace").json()
    archive = workspace["archive"]
    archive["rooms"][0]["documents"] = [document]
    saved = client.put("/api/pilot/workspace", json=dict(
        actorId=payload["actorId"], expected=workspace["revision"], operation=uuid4().hex, archive=archive))
    assert saved.is_success, saved.text
    result = client.post("/api/pilot/documents/search", json={
        "brandId": "golden", "query": "forecast model deliverables", "docIds": [document["id"]]})
    assert result.status_code == 200, result.text
    hits = result.json()["results"]
    assert hits and hits[0]["docId"] == document["id"] and hits[0]["chunkId"]
    assert "forecast" in hits[0]["text"].lower()
    other = client.post("/api/pilot/documents/search", json={
        "brandId": "harbour", "query": "forecast", "docIds": [document["id"]]})
    assert other.status_code == 403


@pytest.mark.parametrize("edit", [
    {"temporary": True}, {"brandId": "harbour", "selected": [], "source": False},
    {"actorId": "different"}, {"mode": "live", "proposal": {"steps": []}},
])
def test_unapproved_inputs_never_dispatch(user, edit):
    client, payload, calls, _, _ = user
    assert client.post("/api/pilot/plan", json=payload | edit).status_code in {403, 409, 422}
    assert not calls


def test_disabled_and_expired_modes_fail_closed(user):
    client, payload, calls, trial, _ = user
    for changed in (dict(actor_id=str(uuid4())), dict(expires_at=datetime.now(timezone.utc)),
                    dict(budget_usd=1), dict(balance_off=False)):
        client.app.state.trial = LiveTrial(replace(trial.account, **changed),
                                           checker=trial.checker, transport=trial.transport)
        assert not client.get("/api/pilot/workspace").json().get("live")
        assert client.post("/api/pilot/plan", json=payload).status_code in {403, 422, 503}
    client.app.state.trial = None
    assert client.post("/api/pilot/plan", json=payload).status_code == 422
    assert not calls


@pytest.mark.parametrize("mode", ["simulation", "rules"])
def test_offline_modes_stay_local_even_when_approved(user, mode):
    client, payload, calls, _, _ = user
    result = client.post("/api/pilot/plan", json=payload | {"mode": mode})
    assert result.json()["assistant"]["mode"] == mode
    assert client.post("/api/pilot/plan", json=payload).status_code == 409
    assert not calls


def test_quota_and_account_mismatch_cannot_use_balance(user):
    client, payload, calls, trial, _ = user
    for n, check in enumerate([GoCheck("org_example", "sa_other", 0), GoCheck("org_example", "sa_example", 100)]):
        trial.checker = lambda account: check
        r = client.post("/api/pilot/plan", json=payload | {"clientMessageId": str(n)})
        assert r.status_code == 503 and trial.account.key not in r.text
    assert not calls


def test_unknown_completion_never_retried_or_reported_as_live(user):
    client, payload, calls, trial, _ = user
    def dropped(req):
        calls.append(req)
        raise httpx.ReadTimeout("lost response")
    trial.transport = httpx.MockTransport(dropped)
    for _ in range(2):
        assert client.post("/api/pilot/plan", json=payload).status_code in {409, 503}
    assert len(calls) == 1


def test_unrequested_research_does_not_continue_to_writer(user):
    client, payload, calls, trial, _ = user
    def extra(req):
        calls.append(req)
        raw = dict(actions=["document", "research"], position=0, flags=[])
        return httpx.Response(200, json=envelope(json.dumps(raw)))
    trial.transport = httpx.MockTransport(extra)
    result = client.post("/api/pilot/plan", json=payload | {"text": "Which channels does the TC-01 pilot cover?"})
    assert result.status_code == 200
    assistant = result.json()["assistant"]
    assert len(calls) == 1 and assistant["mode"] == "fallback"
    assert not any(s["action"] == "research" for s in assistant["steps"])
    assert assistant["document"]["supported"] and "document" in assistant["citations"]
    assert not assistant["emails"]


def test_change_of_role_prevents_second_call(user):
    client, payload, calls, trial, store = user
    def revoked(req):
        calls.append(req)
        with store.connect() as conn:
            conn.execute("UPDATE studio_pilot.actors SET role='viewer' WHERE id=%s", (payload["actorId"],))
        return httpx.Response(200, json=envelope(json.dumps(dict(actions=["draft"],position=2,flags=[]))))
    trial.transport = httpx.MockTransport(revoked)
    assert client.post("/api/pilot/plan", json=payload).status_code in {403,409,503}
    assert len(calls) == 1 and not client.get("/api/pilot/workspace").json().get("live")


def test_windows_activation_is_private_and_fails_closed_on_damage(tmp_path):
    from buyeros_api.studio_pilot.go_setup import seal, read_activation

    now = datetime.now(timezone.utc)
    account = GoAccount("sample", "org", "sa", "BuyerOS-Pilot", "dummy-test-key-for-offline-tests",
                        now, now + timedelta(days=7), "test-zero", True, 0)
    path = tmp_path / "test.dpapi"
    if os.name != "nt":
        with pytest.raises(OSError, match="Windows"):
            seal(account)
        path.write_bytes(b"not-a-dpapi-envelope")
        assert read_activation(path) is None
        return
    path.write_bytes(seal(account))
    assert account.key.encode() not in path.read_bytes()
    assert read_activation(path) == account
    assert account.key not in repr(account)
    path.write_bytes(path.read_bytes()[:-24])
    assert read_activation(path) is None
    with pytest.raises(ValueError):
        seal(replace(account, expires_at=now + timedelta(days=8)))
