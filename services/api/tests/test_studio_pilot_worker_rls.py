"""Phase 8A worker queue, retries and database tenant policies."""
import os
import threading
import time
import uuid

from fastapi.testclient import TestClient
import psycopg
import pytest

from buyeros_api.studio_pilot import worker
from buyeros_api.studio_pilot.app import create_app
from buyeros_api.studio_pilot.store import Store
from test_studio_pilot_domain import fixture


ORIGIN = "http://127.0.0.1:55224"
HEADERS = {"Origin": ORIGIN, "X-Pilot-Request": "1"}


@pytest.fixture
def pilot(monkeypatch):
    dsn = os.environ.get("STUDIO_PILOT_TEST_DSN")
    if not dsn:
        pytest.skip("Requires disposable pilot database")
    monkeypatch.setenv("BUYEROS_STUDIO_PILOT", "1")
    monkeypatch.setenv("STUDIO_PILOT_DSN", dsn)
    monkeypatch.setenv("STUDIO_PILOT_PORT", "55224")
    monkeypatch.delenv("STUDIO_PILOT_WORKER", raising=False)
    store = Store(dsn)
    with TestClient(create_app(), base_url=ORIGIN) as client:
        credentials = {"name": "qa-" + uuid.uuid4().hex[:14],
                       "passphrase": uuid.uuid4().hex, "role": "operator"}
        assert client.post("/api/pilot/register", json=credentials, headers=HEADERS).is_success
        yield client, store, dsn


def wait_completed(client, store, job_id):
    for _ in range(80):
        job = client.get(f"/api/pilot/jobs/{job_id}").json()["job"]
        if job["status"] == "completed":
            return job
        if job["status"] == "failed":
            raise AssertionError(job)
        worker.process_one(store)
        time.sleep(0.05)
    raise AssertionError("job did not complete")


def insert_job(store, actor_id, *, status="queued", attempts=1, payload=b"# Scope\n\nLease test.\n",
               lease_id=None, lease_seconds=None, source_name="lease.md",
               created_seconds_ago=86400):
    job_id = str(uuid.uuid4())
    with store.connect() as conn:
        conn.execute(
            """INSERT INTO studio_pilot.document_jobs
               (id, actor_id, kind, status, brand_id, source_name, payload, attempts,
                lease_id, lease_until, created_at)
               VALUES (%s, %s, 'document.extract', %s, 'golden', %s, %s, %s, %s::uuid,
                       CASE WHEN %s::integer IS NULL THEN NULL
                            ELSE clock_timestamp() + (%s::integer * interval '1 second') END,
                       clock_timestamp() - (%s::integer * interval '1 second'))""",
            (job_id, actor_id, status, source_name, payload, attempts, lease_id,
             lease_seconds, lease_seconds, created_seconds_ago),
        )
    return job_id


def test_async_document_jobs_complete_and_replace_with_version(pilot):
    client, store, _ = pilot
    queued = client.post(
        "/api/pilot/documents/jobs/file", headers=HEADERS, data={"brandId": "golden"},
        files={"file": ("brief.md", b"# Scope\n\nDiscovery workshop.\n", "text/markdown")},
    )
    assert queued.status_code == 202, queued.text
    job_id = queued.json()["job"]["id"]
    finished = wait_completed(client, store, job_id)
    document = finished["result"]
    assert document["version"] == 1 and document["name"] == "brief.md"
    document["role"] = "offer"

    archive = fixture()
    archive["rooms"][0]["documents"] = [document]
    actor_id = client.get("/api/pilot/workspace").json()["actor"]["id"]
    assert client.put("/api/pilot/workspace", headers=HEADERS, json={
        "actorId": actor_id, "expected": 0, "operation": str(uuid.uuid4()), "archive": archive,
    }).is_success
    replace = client.post(
        "/api/pilot/documents/jobs/file", headers=HEADERS,
        data={"brandId": "golden", "documentId": document["id"]},
        files={"file": ("brief.md", b"# Scope\n\nDiscovery workshop and pipeline review.\n", "text/markdown")},
    )
    assert replace.status_code == 202, replace.text
    replacement = wait_completed(client, store, replace.json()["job"]["id"])["result"]
    assert replacement["id"] == document["id"] and replacement["version"] == 2
    assert replacement["role"] == "offer"
    listed = client.get("/api/pilot/jobs").json()["items"]
    assert len(listed) == 2 and all(item["status"] == "completed" for item in listed)


def test_worker_retries_unexpected_failure_then_completes(pilot):
    client, store, _ = pilot
    actor_id = client.get("/api/pilot/workspace").json()["actor"]["id"]
    job_id = str(uuid.uuid4())
    payload = b"# Scope\n\nRetry test.\n"
    with store.connect() as conn:
        conn.execute(
            """INSERT INTO studio_pilot.document_jobs
               (id, actor_id, kind, status, brand_id, source_name, payload, attempts)
               VALUES (%s, %s, 'document.extract', 'running', 'golden', 'retry.md', %s, 1)""",
            (job_id, actor_id, payload),
        )
    job = {"id": job_id, "workspace_id": None, "actor_id": actor_id, "kind": "document.extract",
           "brand_id": "golden", "source_name": "retry.md", "payload": payload, "target_id": None, "attempts": 1}
    calls = 0

    def flaky(name, raw):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("transient")
        return worker.extract_file(name, raw)

    assert worker.process_job(store, job, extractor=flaky) == "queued"
    assert calls == 1
    final = None
    assert worker.process_one(store, extractor=flaky) == "completed"
    final = client.get(f"/api/pilot/jobs/{job_id}").json()["job"]
    assert final and final["status"] == "completed" and final["attempts"] >= 2


def test_worker_lease_completion_clears_payload(pilot):
    client, store, _ = pilot
    actor_id = client.get("/api/pilot/workspace").json()["actor"]["id"]
    payload = b"# Scope\n\nLease completion.\n"
    job_id = insert_job(store, actor_id, payload=payload)
    claimed = worker._claim(store)
    assert claimed and claimed["id"] == job_id and claimed["status"] == "running"
    assert claimed["attempts"] == 1 and claimed["lease_id"]
    with store.connect() as conn:
        active = conn.execute(
            """SELECT lease_id::text AS lease_id, lease_until > clock_timestamp() AS active
               FROM studio_pilot.document_jobs WHERE id = %s""",
            (job_id,),
        ).fetchone()
    assert active["lease_id"] == claimed["lease_id"] and active["active"]
    seen = []

    def extractor(name, raw):
        seen.append((name, raw))
        return {"id": str(uuid.uuid4()), "name": name, "version": 1, "chunks": []}

    assert worker.process_job(store, claimed, extractor=extractor) == "completed"
    assert seen == [("lease.md", payload)]
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, attempts, payload, result, error, lease_id, lease_until,
                      dead_lettered_at
               FROM studio_pilot.document_jobs WHERE id = %s""",
            (job_id,),
        ).fetchone()
    assert row["status"] == "completed" and row["attempts"] == 1
    assert row["payload"] is None and row["result"]["name"] == "lease.md"
    assert row["error"] is None and row["lease_id"] is None and row["lease_until"] is None
    assert row["dead_lettered_at"] is None


def test_worker_recovers_expired_running_job_under_lock(pilot):
    client, store, _ = pilot
    actor_id = client.get("/api/pilot/workspace").json()["actor"]["id"]
    old_lease = str(uuid.uuid4())
    job_id = insert_job(store, actor_id, status="running", attempts=1,
                        lease_id=old_lease, lease_seconds=-30)
    with store.connect() as conn:
        conn.execute(
            "SELECT id FROM studio_pilot.document_jobs WHERE id = %s FOR UPDATE",
            (job_id,),
        )
        assert worker._claim(store) is None
    claimed = worker._claim(store)
    assert claimed and claimed["id"] == job_id and claimed["status"] == "running"
    assert claimed["attempts"] == 2 and claimed["lease_id"] != old_lease
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, attempts, lease_id::text AS lease_id,
                      lease_until > clock_timestamp() AS active
               FROM studio_pilot.document_jobs WHERE id = %s""",
            (job_id,),
        ).fetchone()
    assert row["status"] == "running" and row["attempts"] == 2
    assert row["lease_id"] == claimed["lease_id"] and row["active"]
    assert worker.process_job(
        store, claimed, extractor=lambda name, raw: {"name": name}
    ) == "completed"


def test_worker_dead_letters_expired_attempt_three(pilot):
    client, store, _ = pilot
    actor_id = client.get("/api/pilot/workspace").json()["actor"]["id"]
    old_lease = str(uuid.uuid4())
    payload = b"# Scope\n\nExpired exhausted job.\n"
    job_id = insert_job(store, actor_id, status="running", attempts=3, payload=payload,
                        lease_id=old_lease, lease_seconds=-30)
    assert worker._claim(store) is None
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, attempts, error, dead_lettered_at, lease_id, lease_until,
                      payload, result
               FROM studio_pilot.document_jobs WHERE id = %s""",
            (job_id,),
        ).fetchone()
    assert row["status"] == "failed" and row["attempts"] == 3
    assert row["error"] == "worker_failed" and row["dead_lettered_at"] is not None
    assert row["lease_id"] is None and row["lease_until"] is None
    assert row["payload"] == payload and row["result"] is None


def test_worker_unexpected_failure_at_max_attempts_dead_letters(pilot):
    client, store, _ = pilot
    actor_id = client.get("/api/pilot/workspace").json()["actor"]["id"]
    payload = b"# Scope\n\nFinal failed attempt.\n"
    job_id = insert_job(store, actor_id, attempts=3, payload=payload)
    claimed = worker._claim(store)
    assert claimed and claimed["id"] == job_id and claimed["attempts"] == 3

    def failing(name, raw):
        raise RuntimeError("transient")

    assert worker.process_job(store, claimed, extractor=failing) == "failed"
    with store.connect() as conn:
        row = conn.execute(
            """SELECT status, attempts, error, dead_lettered_at, lease_id, lease_until,
                      payload, result
               FROM studio_pilot.document_jobs WHERE id = %s""",
            (job_id,),
        ).fetchone()
    assert row["status"] == "failed" and row["attempts"] == 3
    assert row["error"] == "worker_failed" and row["dead_lettered_at"] is not None
    assert row["lease_id"] is None and row["lease_until"] is None
    assert row["payload"] == payload and row["result"] is None


def test_worker_rejects_late_completion_after_lease_recovery(pilot):
    client, store, _ = pilot
    actor_id = client.get("/api/pilot/workspace").json()["actor"]["id"]
    payload = b"# Scope\n\nLate completion test.\n"
    old_lease = str(uuid.uuid4())
    job_id = insert_job(store, actor_id, status="running", attempts=1, payload=payload,
                        lease_id=old_lease, lease_seconds=-30)
    first = worker._claim(store)
    assert first and first["id"] == job_id and first["attempts"] == 2
    with store.connect() as conn:
        conn.execute(
            """UPDATE studio_pilot.document_jobs
               SET lease_until = clock_timestamp() - interval '1 second'
               WHERE id = %s""",
            (job_id,),
        )
    assert worker.process_job(store, first, extractor=lambda name, raw: {"name": "expired"}) == "stale"
    second = worker._claim(store)
    assert second and second["id"] == job_id and second["attempts"] == 3
    assert second["lease_id"] != first["lease_id"]
    assert worker.process_job(
        store, first, extractor=lambda name, raw: {"name": "late"}
    ) == "stale"
    with store.connect() as conn:
        pending = conn.execute(
            """SELECT status, attempts, result, payload, lease_id::text AS lease_id
               FROM studio_pilot.document_jobs WHERE id = %s""",
            (job_id,),
        ).fetchone()
    assert pending["status"] == "running" and pending["attempts"] == 3
    assert pending["result"] is None and pending["payload"] == payload
    assert pending["lease_id"] == second["lease_id"]
    assert worker.process_job(
        store, second, extractor=lambda name, raw: {"name": "current"}
    ) == "completed"
    with store.connect() as conn:
        done = conn.execute(
            """SELECT status, result, payload, lease_id, lease_until
               FROM studio_pilot.document_jobs WHERE id = %s""",
            (job_id,),
        ).fetchone()
    assert done["status"] == "completed" and done["result"]["name"] == "current"
    assert done["payload"] is None and done["lease_id"] is None and done["lease_until"] is None


def test_run_worker_upserts_heartbeat(pilot, monkeypatch):
    _, store, _ = pilot
    monkeypatch.setattr(worker, "daily_reviews", lambda store, now: 0)
    monkeypatch.setattr(worker, "process_one", lambda store: None)
    with store.connect() as conn:
        conn.execute(
            """INSERT INTO studio_pilot.worker_heartbeat (singleton)
               VALUES (true) ON CONFLICT (singleton) DO NOTHING"""
        )
        conn.execute(
            """UPDATE studio_pilot.worker_heartbeat
               SET last_seen = clock_timestamp() - interval '1 hour'
               WHERE singleton"""
        )
    stop = threading.Event()
    thread = threading.Thread(
        target=worker.run_worker, args=(store, stop), kwargs={"interval": 0.01}, daemon=True
    )
    thread.start()
    fresh = False
    try:
        for _ in range(100):
            with store.connect() as conn:
                row = conn.execute(
                    """SELECT last_seen > clock_timestamp() - interval '5 seconds' AS fresh
                       FROM studio_pilot.worker_heartbeat WHERE singleton"""
                ).fetchone()
            if row and row["fresh"]:
                fresh = True
                break
            time.sleep(0.01)
    finally:
        stop.set()
        thread.join(timeout=2)
    assert fresh
    assert not thread.is_alive()


def test_database_rls_policies_isolate_workspace_rows(pilot):
    _, store, _ = pilot
    actor = str(uuid.uuid4())
    workspace_a, workspace_b = str(uuid.uuid4()), str(uuid.uuid4())
    with store.connect() as conn:
        conn.execute(
            "INSERT INTO studio_pilot.actors (id, name, passphrase_hash, role) VALUES (%s, %s, %s, 'operator')",
            (actor, "rls-" + uuid.uuid4().hex[:12], b"x"),
        )
        for workspace_id, label in ((workspace_a, "A"), (workspace_b, "B")):
            conn.execute(
                "INSERT INTO studio_pilot.workspaces (id, name, created_by) VALUES (%s, %s, %s)",
                (workspace_id, "RLS " + label, actor),
            )
            conn.execute(
                "INSERT INTO studio_pilot.workspace_members (workspace_id, actor_id, role) VALUES (%s, %s, 'owner')",
                (workspace_id, actor),
            )
            conn.execute(
                "INSERT INTO studio_pilot.audit_events (workspace_id, actor_id, action) VALUES (%s, %s, 'rls.test')",
                (workspace_id, actor),
            )
            conn.execute(
                """INSERT INTO studio_pilot.workspace_invitations
                   (workspace_id, email, role, token_hash, invited_by, expires_at)
                   VALUES (%s, 'rls@example.test', 'viewer', %s, %s, clock_timestamp() + interval '1 day')""",
                (workspace_id, uuid.uuid4().hex + uuid.uuid4().hex, actor),
            )
            conn.execute(
                """INSERT INTO studio_pilot.document_jobs
                   (workspace_id, actor_id, kind, status, attempts) VALUES (%s, %s, 'document.extract', 'completed', 1)""",
                (workspace_id, actor),
            )
            conn.execute(
                """INSERT INTO studio_pilot.thread_collaboration
                   (workspace_id, thread_id, assigned_actor_id, review_state, updated_by)
                   VALUES (%s, %s, %s, 'in_review', %s)""",
                (workspace_id, "thread-" + label, actor, actor),
            )
            conn.execute(
                """INSERT INTO studio_pilot.thread_comments
                   (workspace_id, thread_id, actor_id, body) VALUES (%s, %s, %s, 'RLS comment')""",
                (workspace_id, "thread-" + label, actor),
            )
            conn.execute(
                """INSERT INTO studio_pilot.notifications
                   (workspace_id, actor_id, kind, thread_id) VALUES (%s, %s, 'assignment', %s)""",
                (workspace_id, actor, "thread-" + label),
            )
        conn.execute("SET LOCAL ROLE studio_pilot_app")
        conn.execute("SELECT set_config('app.workspace_id', %s, true)", (workspace_a,))
        assert [row["id"] for row in conn.execute("SELECT id::text FROM studio_pilot.workspaces").fetchall()] == [workspace_a]
        assert {row["workspace_id"] for row in conn.execute(
            "SELECT workspace_id::text FROM studio_pilot.workspace_members").fetchall()} == {workspace_a}
        assert {row["workspace_id"] for row in conn.execute(
            "SELECT workspace_id::text FROM studio_pilot.audit_events").fetchall()} == {workspace_a}
        assert {row["workspace_id"] for row in conn.execute(
            "SELECT workspace_id::text FROM studio_pilot.workspace_invitations").fetchall()} == {workspace_a}
        assert {row["workspace_id"] for row in conn.execute(
            "SELECT workspace_id::text FROM studio_pilot.document_jobs").fetchall()} == {workspace_a}
        assert {row["workspace_id"] for row in conn.execute(
            "SELECT workspace_id::text FROM studio_pilot.thread_collaboration").fetchall()} == {workspace_a}
        assert {row["workspace_id"] for row in conn.execute(
            "SELECT workspace_id::text FROM studio_pilot.thread_comments").fetchall()} == {workspace_a}
        assert {row["workspace_id"] for row in conn.execute(
            "SELECT workspace_id::text FROM studio_pilot.notifications").fetchall()} == {workspace_a}
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO studio_pilot.audit_events (workspace_id, actor_id, action) VALUES (%s, %s, 'cross')",
                    (workspace_b, actor),
                )
            raise AssertionError("RLS allowed a cross-workspace insert")
        except psycopg.Error:
            pass
        conn.execute("SELECT set_config('app.workspace_id', %s, true)", (workspace_b,))
        assert [row["id"] for row in conn.execute("SELECT id::text FROM studio_pilot.workspaces").fetchall()] == [workspace_b]
