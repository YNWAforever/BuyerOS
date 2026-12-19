"""Replay the full signed-in TC-01 path using an offline provider double."""
import json
from uuid import uuid4

import httpx

from studio_pilot_chat_scenario import PROMPTS
from test_studio_pilot_assistant import BASE, ORDERS
from test_studio_pilot_go_contract import envelope
from test_studio_pilot_live import user  # noqa: F401 - isolated signed-in fixture
from test_studio_pilot_tc01_chat import PLANS


def test_file_confirmation_buyer_edit_pause_and_resume_share_one_ledger(user):
    client, original, calls, trial, store = user
    actor = original["actorId"]
    route = "/api/pilot/workspace"
    room = client.get(route).json()["archive"]["rooms"][0]
    thread = dict(id="tc01-chat", title="TC-01", stage="home", log=[], compose="",
                  brief=BASE, source=False, selected=[], previous=[])
    room["threads"] = [thread]
    room["active"] = thread["id"]
    revision = 1
    requests = []
    private = "Local edit only, never a model instruction."

    def fake(req):
        body = json.loads(req.content)
        assert private.encode() not in req.content
        data = json.loads(body["messages"][1]["content"])["untrusted_data"]
        if "instruction" in data:
            requests.append("planner")
            selection = PLANS[PROMPTS.index(data["instruction"])]
        else:
            requests.append("writer")
            selection = dict(choices=[1 for _ in data["slots"]])
        calls.append(req)
        return httpx.Response(200, json=envelope(json.dumps(selection)) | {"id": f"sample-{len(calls)}"})

    trial.transport = httpx.MockTransport(fake)

    def save():
        nonlocal revision
        body = dict(actorId=actor, expected=revision, operation=str(uuid4()),
                    archive=dict(version=1, current="golden", lang="zh", rooms=[room]))
        response = client.put(route, json=body)
        assert response.is_success, response.text
        revision = response.json()["revision"]

    def submit(text, command=None):
        body = dict(actorId=actor, brandId="golden", threadId=thread["id"], clientMessageId=str(uuid4()),
                    text=text, selected=thread["selected"], brief=thread["brief"], revision=revision,
                    lang="zh", source=thread["source"] or command == "source", mode="live")
        if command:
            body["command"] = dict(kind=command)
        if thread.get("activeId"):
            body["activeId"] = thread["activeId"]
        response = client.post("/api/pilot/plan", json=body)
        assert response.is_success, response.text
        plan = response.json()
        assert client.post("/api/pilot/plan", json=body).json() == plan
        result = plan["assistant"]
        if not command:
            thread["log"].append(dict(by="user", text=text))
        thread.update(stage=result["view"], plan=plan, brief=plan["brief"], selected=result["order"],
                      source=body["source"], awaitingSource=result["view"] == "document" and not body["source"])
        if result.get("sourceVersion"):
            thread["citationVersion"] = result["sourceVersion"]
        if plan.get("buyerId"):
            thread["activeId"] = plan["buyerId"]
        return result

    first = submit(PROMPTS[0])
    assert first["mode"] == "live" and first["view"] == "document"
    assert not first["emails"] and requests == ["planner"]
    save()
    cited = submit(PROMPTS[0], "source")
    assert cited["mode"] == "live" and cited["order"] == ORDERS
    assert cited["document"]["supported"] and cited["citations"] == ["document"]
    assert not cited["emails"] and cited["emailState"] == "waiting"
    save()
    draft = submit(PROMPTS[1])
    assert draft["mode"] == "live" and draft["buyerId"] == "B02" and draft["gentle"]
    assert draft["meetingLanguage"] == "zh" and len(draft["questions"]) == 3
    email = draft["emails"][0]
    assert email["body"].startswith("Hello Hoo Hing team,")
    thread["working"] = dict(**email, id="draft-2", brandId="golden", brandName=room["brand"]["name"],
                             buyerVersion=1, sourceVersion=1, brief=thread["brief"], date="2026-12-13",
                             needsReview=True, version=0, generated=dict(subject=email["subject"], body=email["body"]))
    save()
    thread["working"]["body"] += "\n" + private
    save()
    paused = submit(PROMPTS[2])
    assert paused["mode"] == "live" and paused["emailState"] == "paused" and paused["rememberShort"]
    assert paused["meetingLanguage"] == "en" and len(paused["questions"]) == 3
    assert not paused["emails"] and private not in str(paused)
    save()
    stored = client.get(route).json()["archive"]["rooms"][0]
    assert stored["threads"][0]["working"]["body"].endswith(private)
    assert not stored["memories"]
    resumed = submit("Resume email", "resume")
    assert resumed["mode"] == "rules" and resumed["buyerId"] == "B02" and not resumed["emails"]
    assert len(thread["log"]) == 3
    assert requests == ["planner", "writer"] * 3
    assert len({r.headers["x-opencode-session"] for r in calls}) == 1
    with store.connect() as conn:
        receipts = conn.execute("SELECT status,charge_micros FROM studio_pilot.go_calls WHERE actor_id=%s",
                                (actor,)).fetchall()
    assert len(receipts) == 6 and all(r["status"] == "verified" and r["charge_micros"] == 0 for r in receipts)
