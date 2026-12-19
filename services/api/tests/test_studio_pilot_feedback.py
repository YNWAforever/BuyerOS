from fastapi.testclient import TestClient

from test_studio_pilot_review_approval import HEADERS, ORIGIN, draft_archive, register, review_api, save


def feedback_team(client):
    owner = register(client)
    workspace = client.post("/api/pilot/workspaces", json={"name": "Feedback Pilot"}, headers=HEADERS).json()
    editor_client = TestClient(client.app, base_url=ORIGIN)
    editor = register(editor_client)
    invitation = client.post("/api/pilot/workspaces/invitations", headers=HEADERS, json={
        "alias": editor["actor"]["name"], "role": "editor",
    }).json()
    assert editor_client.post("/api/pilot/workspaces/invitations/accept", headers=HEADERS,
                              json={"token": invitation["token"]}).is_success
    return owner, editor, workspace, editor_client


def test_pilot_feedback_is_workspace_member_scoped_and_owner_summary_aggregates(review_api):
    client, store = review_api
    owner, editor, workspace, editor_client = feedback_team(client)
    first = client.post("/api/pilot/feedback", headers=HEADERS, json={
        "task": "setup", "confidence": 5, "friction": "Setup labels were clear.",
    })
    assert first.status_code == 201 and first.json()["item"]["task"] == "setup"
    second = editor_client.post("/api/pilot/feedback", headers=HEADERS, json={
        "task": "review", "confidence": 3, "friction": "Approval status needed a second look.",
    })
    assert second.status_code == 201
    assert [item["task"] for item in client.get("/api/pilot/feedback").json()["items"]] == ["setup"]
    assert [item["task"] for item in editor_client.get("/api/pilot/feedback").json()["items"]] == ["review"]
    assert editor_client.get("/api/pilot/feedback/summary").status_code == 403
    summary = client.get("/api/pilot/feedback/summary").json()
    assert summary["tasks"] == [
        {"task": "review", "responses": 1, "averageConfidence": 3.0},
        {"task": "setup", "responses": 1, "averageConfidence": 5.0},
    ]
    assert {item["actorName"] for item in summary["comments"]} == {owner["actor"]["name"], editor["actor"]["name"]}
    with store.connect() as conn:
        assert conn.execute("SELECT count(*) AS total FROM studio_pilot.pilot_feedback WHERE workspace_id=%s",
                            (workspace["id"],)).fetchone()["total"] == 2
    outsider = TestClient(client.app, base_url=ORIGIN)
    register(outsider)
    outsider.post("/api/pilot/workspaces", json={"name": "Other Pilot"}, headers=HEADERS)
    assert outsider.get("/api/pilot/feedback").json()["items"] == []
    assert outsider.get("/api/pilot/feedback/summary").json() == {"tasks": [], "comments": []}
    other = feedback_team(outsider)
    assert other[3].get("/api/pilot/feedback").json()["items"] == []
    assert outsider.get("/api/pilot/feedback/summary").json()["tasks"] == []


def test_pilot_feedback_rejects_invalid_values_and_oversized_notes(review_api):
    client, _ = review_api
    register(client)
    client.post("/api/pilot/workspaces", json={"name": "Feedback Validation"}, headers=HEADERS)
    for body in (
        {"task": "unknown", "confidence": 4},
        {"task": "overall", "confidence": 6},
        {"task": "overall", "confidence": 0},
        {"task": "overall", "confidence": "4"},
        {"task": "overall", "confidence": 4, "friction": "x" * 1001},
    ):
        assert client.post("/api/pilot/feedback", headers=HEADERS, json=body).status_code == 422, body


def test_feedback_links_to_a_visible_thread_and_keeps_summary_category_only(review_api):
    client, _ = review_api
    owner, _, _, editor = feedback_team(client)
    archive, _ = draft_archive()
    save(client, owner, 0, archive)
    form = {"task": "review", "confidence": 4, "friction": "Clear review step.", "threadId": "thread-1"}
    assert editor.post("/api/pilot/feedback", headers=HEADERS,
                       json={**form, "threadId": "missing-thread"}).status_code == 404
    saved = editor.post("/api/pilot/feedback", headers=HEADERS, json=form)
    assert saved.status_code == 201, saved.text
    assert saved.json()["item"]["stage"] == "draft"
    assert editor.get("/api/pilot/feedback").json()["items"][0]["threadId"] == "thread-1"
    summary = client.get("/api/pilot/feedback/summary").json()
    assert summary["tasks"][0]["responses"] == 1
    assert "thread-1" not in str(summary)
