"""Atomic per-message claims for the local live pilot. No raw provider content."""
from __future__ import annotations

from fastapi import HTTPException
from psycopg.types.json import Jsonb

from .domain import access_version
from .store import _request_hash


class LiveLedger:
    def __init__(self, store, actor, body):
        self.store, self.actor, self.body = store, actor, body
        self.identity = (actor.id, body.brandId, body.threadId, body.clientMessageId)
        self.request_hash = _request_hash(body.revision, body.model_dump(mode="json", exclude_none=True))

    def current(self, conn):
        row = self.store._load(conn, self.actor, lock=True)
        if (row["revision"] != self.body.revision or row["role"] != self.actor.role
                or row["policy"] != self.actor.policy):
            raise HTTPException(409, "conflict")

    def current_revision(self):
        with self.store.connect() as conn:
            self.current(conn)

    def begin(self):
        """Commit the message before any model call. A pending claim cannot dispatch again."""
        with self.store.connect() as conn:
            self.current(conn)
            old = conn.execute(
                """SELECT * FROM studio_pilot.go_turns
                   WHERE actor_id=%s AND brand_id=%s AND thread_id=%s AND message_id=%s""",
                self.identity,
            ).fetchone()
            if old:
                if old["request_hash"] != self.request_hash or old["access_version"] != access_version(self.actor):
                    raise HTTPException(409, "conflict")
                if old["result"] is None:
                    raise HTTPException(503, "go_pending")
                if old["result_hash"] != _request_hash(self.body.revision, old["result"]):
                    raise HTTPException(409, "conflict")
                return old["result"]
            if conn.execute(
                """SELECT 1 FROM studio_pilot.assistant_turns
                   WHERE actor_id=%s AND brand_id=%s AND thread_id=%s AND message_id=%s""", self.identity
            ).fetchone():
                raise HTTPException(409, "conflict")
            conn.execute(
                """INSERT INTO studio_pilot.go_turns
                   (actor_id,brand_id,thread_id,message_id,revision,access_version,request_hash)
                   VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                (*self.identity, self.body.revision, access_version(self.actor), self.request_hash),
            )
        return None

    def reserve(self, grant):
        with self.store.connect() as conn:
            self.current(conn)
            if conn.execute(
                """SELECT count(*) AS n FROM studio_pilot.go_calls
                   WHERE actor_id=%s AND started_at > clock_timestamp() - interval '1 minute'""",
                (self.actor.id,),
            ).fetchone()["n"] >= 30:
                raise HTTPException(429, "go_rate")
            claim = conn.execute(
                """INSERT INTO studio_pilot.go_calls
                   (actor_id,brand_id,thread_id,message_id,purpose,payload_hash,policy_hash,reserved_micros)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                   ON CONFLICT DO NOTHING RETURNING purpose""",
                (*self.identity, grant.purpose, grant.payload_sha256, grant.scope.policy_sha256, grant.reserved_micros),
            ).fetchone()
            return "claimed" if claim else None

    def abandon_unused(self):
        """A failed preflight must not consume a message that never dispatched."""
        with self.store.connect() as conn:
            conn.execute(
                "SELECT studio_pilot.release_unused_turn(%s,%s,%s,%s,%s,%s)",
                (self.actor._session_hash, *self.identity, self.request_hash),
            )

    def finish(self, purpose, status, usage):
        with self.store.connect() as conn:
            row = conn.execute(
                """UPDATE studio_pilot.go_calls
                   SET status=%s, input_tokens=%s, output_tokens=%s, allowance=%s, charge_micros=0
                   WHERE actor_id=%s AND brand_id=%s AND thread_id=%s AND message_id=%s AND purpose=%s
                     AND status='pending' RETURNING status""",
                (status, usage.input_tokens, usage.output_tokens, usage.allowance, *self.identity, purpose),
            ).fetchone()
            if not row or row["status"] != status:
                raise HTTPException(503, "go_pending")

    def save(self, result):
        with self.store.connect() as conn:
            self.current(conn)
            conn.execute(
                """UPDATE studio_pilot.go_turns SET result=%s, result_hash=%s
                   WHERE actor_id=%s AND brand_id=%s AND thread_id=%s AND message_id=%s AND request_hash=%s""",
                (Jsonb(result), _request_hash(self.body.revision, result), *self.identity, self.request_hash),
            )
