"""Exercise account isolation in the standalone local review API."""
import os
import uuid

from fastapi.testclient import TestClient
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_domain import fixture, working


def test_standalone_server_is_disabled_by_default(monkeypatch):
    monkeypatch.delenv("BUYEROS_STUDIO_PILOT",raising=False)
    with pytest.raises(RuntimeError,match="disabled"):
        create_app()


def test_account_switch_role_change_and_source_withdrawal(monkeypatch):
    dsn=os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    store=Store(dsn)
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT","1")
    monkeypatch.setenv("STUDIO_PILOT_DSN",dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT","55224")
    origin="http://127.0.0.1:55224"
    path="/api/pilot/workspace"
    headers={"Origin":origin,"X-Pilot-Request":"1"}
    def register(client):
        body={"name":"qa-"+uuid.uuid4().hex[:14],"passphrase":uuid.uuid4().hex,"role":"operator"}
        assert client.post("/api/pilot/register",json=body,headers=headers).is_success
        return client.get(path).json()["actor"]["id"]
    with TestClient(create_app(),base_url=origin) as client:
        assert client.get(path).status_code==401
        assert client.post("/api/pilot/register",json={}).status_code==403
        actor=register(client)
        payload=dict(actorId=actor,archive=working(fixture()),expected=0,operation=str(uuid.uuid4()))
        for _ in range(2):
            assert client.put(path,headers=headers,json=payload).json()=={"revision":1}
        assert client.get(path).json()["revision"]==1
        with store.connect() as conn:
            conn.execute("UPDATE studio_pilot.actors SET role='viewer' WHERE id=%s",(actor,))
        payload.update(expected=1,operation=str(uuid.uuid4()))
        payload["archive"]["rooms"][0]["threads"][0]["working"]["body"]="Must not be committed"
        assert client.put(path,headers=headers,json=payload).status_code==403
        with store.connect() as conn:
            conn.execute("""UPDATE studio_pilot.actors SET policy='{"sourceRevoked":true}' WHERE id=%s""",(actor,))
        state=client.get(path)
        assert state.status_code==200 and "A private edit" not in state.text
        assert "TC-01-Golden-Resources" not in state.text
        assert state.headers["cache-control"]=="private, no-store"
        other=register(client)
        assert actor!=other
        assert client.put(path,headers=headers,json=payload).status_code==403
        assert client.get(path).json()["archive"] is None


def test_document_replace_keeps_stable_id_and_increments_version(monkeypatch):
    dsn=os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT","1")
    monkeypatch.setenv("STUDIO_PILOT_DSN",dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT","55224")
    origin="http://127.0.0.1:55224"
    headers={"Origin":origin,"X-Pilot-Request":"1"}
    path="/api/pilot/workspace"
    with TestClient(create_app(),base_url=origin) as client:
        body={"name":"qa-"+uuid.uuid4().hex[:14],"passphrase":uuid.uuid4().hex,"role":"operator"}
        assert client.post("/api/pilot/register",json=body,headers=headers).is_success
        workspace=client.get(path).json()
        actor=workspace["actor"]["id"]
        uploaded=client.post(
            "/api/pilot/documents/extract-file",headers=headers,
            data={"brandId":"golden"},
            files={"file":("brief.md",b"# Timeline\n\nImplementation takes 14 days after approval.\n","text/markdown")},
        )
        assert uploaded.is_success,uploaded.text
        document=uploaded.json()["document"]
        archive=working(fixture())
        room=archive["rooms"][0]
        room["documents"]=[document]
        saved=client.put(path,headers=headers,json={
            "actorId":actor,"expected":0,"operation":str(uuid.uuid4()),"archive":archive,
        })
        assert saved.is_success and saved.json()=={"revision":1}
        forbidden=client.post(
            "/api/pilot/documents/replace-file",headers=headers,
            data={"brandId":"golden","documentId":str(uuid.uuid4())},
            files={"file":("brief.md",b"# Timeline\n\nChanged.\n","text/markdown")},
        )
        assert forbidden.status_code==403
        replaced=client.post(
            "/api/pilot/documents/replace-file",headers=headers,
            data={"brandId":"golden","documentId":document["id"]},
            files={"file":("brief.md",b"# Timeline\n\nImplementation takes 21 days after approval.\n","text/markdown")},
        )
        assert replaced.is_success,replaced.text
        replacement=replaced.json()["document"]
        assert replacement["id"]==document["id"] and replacement["version"]==2
        assert "21 days" in replacement["chunks"][0]["text"]
        current=client.get(path).json()
        current["archive"]["rooms"][0]["documents"]=[replacement]
        assert client.put(path,headers=headers,json={
            "actorId":actor,"expected":current["revision"],"operation":str(uuid.uuid4()),
            "archive":current["archive"],
        }).is_success
        stored=client.get(path).json()["archive"]["rooms"][0]["documents"][0]
        assert stored["id"]==document["id"] and stored["version"]==2
