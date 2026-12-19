"""HTTP-level tests for bounded chat continuation and untrusted browser input."""
from copy import deepcopy
import os
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.go_transport import GoTransport
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_domain import fixture


@pytest.fixture
def session(monkeypatch):
    def reject_provider_call(self, **kwargs):
        pytest.fail("Signed-in Studio must stay offline for both planning and writing")

    monkeypatch.setattr(GoTransport, "complete", reject_provider_call)
    dsn=os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Disposable pilot database required")
    store=Store(dsn)
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT","1")
    monkeypatch.setenv("STUDIO_PILOT_DSN",dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT","55224")
    origin="http://127.0.0.1:55224"
    headers={"Origin":origin,"X-Pilot-Request":"1"}
    with TestClient(create_app(),base_url=origin,headers=headers) as client:
        assert client.post("/api/pilot/register",json=dict(name="p3-"+uuid4().hex[:12],
            passphrase=uuid4().hex,role="operator")).is_success
        actor=client.get("/api/pilot/workspace").json()["actor"]["id"]
        yield client,store,actor


def test_turn_is_bound_to_authorised_archive_revision_and_actor(session):
    client,store,actor=session
    data=fixture()
    t=data["rooms"][0]["threads"][0]
    def save(archive,rev):
        return client.put("/api/pilot/workspace",json=dict(actorId=actor,operation=str(uuid4()),expected=rev,archive=archive))
    assert save(data,0).is_success
    payload=dict(actorId=actor,threadId=t["id"],brandId="golden",revision=1,clientMessageId="one",
                 lang="zh",brief={**t["brief"]},text="第二間先，寫封英文開發信，再準備三條會議問題。",
                 source=True,selected=t["selected"])
    route="/api/pilot/plan"
    assert client.post(route,json={**payload,"mode":"live"}).status_code==422
    assert client.post(route,json={**payload,"proposal":{"steps":[{"action":"draft","id":"x"}]}}).status_code==422
    assert client.post(route,json={**payload,"selected":t["selected"][::-1]}).status_code==409
    assert client.post(route,json={**payload,"actorId":"other"}).status_code==403
    p=client.post(route,json=payload)
    assert p.is_success
    result=p.json()
    assert result["assistant"]["mode"]=="simulation"
    assert result["buyerId"]=="B02" and len(result["assistant"]["questions"])==3
    assert client.post(route,json=payload).json()==result
    assert client.post(route,json={**payload,"text":"Change company"}).status_code==409
    t["plan"]=result
    edited=deepcopy(data)
    edited["rooms"][0]["threads"][0]["plan"]["assistant"]["emails"][0]["body"]="Injected copy"
    assert save(edited,1).status_code==422
    assert save(data,1).is_success
    assert client.post(route,json=payload).status_code==409
    with store.connect() as conn:
        count=conn.execute("SELECT count(*) AS n FROM studio_pilot.assistant_turns WHERE actor_id=%s",(actor,)).fetchone()
        assert count["n"]==1
        conn.execute("""UPDATE studio_pilot.actors SET policy='{"revokedBuyers":["B02"]}' WHERE id=%s""",(actor,))
    assert "Hoo Hing" not in client.get("/api/pilot/workspace").text


def test_temporary_request_does_not_leave_a_receipt_or_archive(session):
    client,store,actor=session
    t=fixture()["rooms"][0]["threads"][0]
    payload=dict(actorId=actor,threadId="temp",brandId="golden",revision=0,clientMessageId="test",
                 lang="en",brief=t["brief"],text="Write an email to Longdan",source=False,
                 selected=[],temporary=True)
    p=client.post("/api/pilot/plan",json=payload)
    assert p.json()["assistant"]["mode"]=="rules"
    assert client.get("/api/pilot/workspace").json()["archive"] is None
    with store.connect() as conn:
        assert not conn.execute("SELECT 1 FROM studio_pilot.assistant_turns WHERE actor_id=%s",(actor,)).fetchone()
