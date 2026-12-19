from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import time
import uuid

from test_studio_pilot_domain import fixture
from test_studio_pilot_review_approval import HEADERS, register, review_api, save


def test_large_workspace_save_and_concurrent_read_benchmark(review_api):
    client, _ = review_api
    actor = register(client)
    assert client.post("/api/pilot/workspaces", json={"name": "Scale QA"}, headers=HEADERS).is_success
    archive = fixture()
    room = archive["rooms"][0]
    room["knowledgeEntries"] = [{
        "id": f"knowledge-{index}", "role": "offer", "title": f"Answer {index}",
        "body": f"Approved answer content {index} for scope and delivery.", "sensitive": False,
        "status": "approved", "version": 1, "authorId": "member-author", "approvedBy": "member-reviewer",
        "approvedAt": "2026-12-16T00:00:00Z",
    } for index in range(60)]
    room["opportunities"] = [{
        "id": f"deal-{index}", "buyerId": "B01", "brandId": "golden", "buyerVersion": 1,
        "ownerId": "member-owner", "name": f"Scale opportunity {index}", "events": [{
            "id": f"event-{index}", "kind": "update", "date": "2026-12-16T00:00:00Z",
            "stage": "identified", "note": "Synthetic scale record.", "requirements": "",
            "questions": "", "action": "Confirm next step", "timing": "", "gaps": ["needs"], "topics": [],
        }],
    } for index in range(120)]
    started = time.perf_counter()
    revision = save(client, actor, 0, archive)
    save_seconds = round(time.perf_counter() - started, 3)
    started = time.perf_counter()
    response = client.get("/api/pilot/workspace")
    read_seconds = round(time.perf_counter() - started, 3)
    assert response.status_code == 200
    stored = response.json()["archive"]["rooms"][0]
    assert len(stored["opportunities"]) == 120 and len(stored["knowledgeEntries"]) == 60
    assert revision == 1
    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=8) as pool:
        responses = list(pool.map(lambda _: client.get("/api/pilot/workspace"), range(8)))
    concurrent_seconds = round(time.perf_counter() - started, 3)
    assert all(item.status_code == 200 for item in responses)
    assert save_seconds < 10 and read_seconds < 10 and concurrent_seconds < 20
    metrics = {"opportunities": 120, "knowledgeEntries": 60, "saveSeconds": save_seconds,
               "readSeconds": read_seconds, "concurrentReads": 8, "concurrentSeconds": concurrent_seconds,
               "responseBytes": len(response.content)}
    target = Path(__file__).resolve().parents[3] / "test-results" / "phase14a-benchmark.json"
    if target.parent.exists():
        target.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
