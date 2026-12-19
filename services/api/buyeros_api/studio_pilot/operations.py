"""Scheduled workspace retention for the local Studio worker."""
from __future__ import annotations

from psycopg.types.json import Jsonb


def run_retention(conn, workspace_id: str, days: int) -> dict:
    params = (workspace_id, int(days))
    jobs = conn.execute(
        """DELETE FROM studio_pilot.document_jobs WHERE workspace_id = %s AND status IN ('completed','failed')
           AND updated_at < clock_timestamp() - make_interval(days => %s)""", params,
    ).rowcount
    invitations = conn.execute(
        """DELETE FROM studio_pilot.workspace_invitations WHERE workspace_id = %s
           AND expires_at < clock_timestamp() - make_interval(days => %s)""", params,
    ).rowcount
    notifications = conn.execute(
        """DELETE FROM studio_pilot.notifications WHERE workspace_id = %s
           AND read_at < clock_timestamp() - make_interval(days => %s)""", params,
    ).rowcount
    return {"jobs": jobs, "invitations": invitations, "notifications": notifications}


def scheduled_retention(store, *, force: bool = False) -> dict | None:
    """Run workspace retention at most once per day and record the result."""
    with store.connect() as conn:
        conn.execute(
            """INSERT INTO studio_pilot.worker_heartbeat (singleton) VALUES (true)
               ON CONFLICT (singleton) DO NOTHING"""
        )
        heartbeat = conn.execute(
            """SELECT last_retention_at,
                      last_retention_at IS NULL
                      OR last_retention_at <= clock_timestamp() - interval '24 hours' AS due
               FROM studio_pilot.worker_heartbeat WHERE singleton FOR UPDATE"""
        ).fetchone()
        if not force and not heartbeat["due"]:
            return None
        workspaces = conn.execute(
            "SELECT id::text, retention_days FROM studio_pilot.workspaces ORDER BY created_at, id"
        ).fetchall()
        totals = {"jobs": 0, "invitations": 0, "notifications": 0}
        for workspace in workspaces:
            result = run_retention(conn, workspace["id"], workspace["retention_days"])
            for key in totals:
                totals[key] += result[key]
            if any(result.values()):
                conn.execute(
                    """INSERT INTO studio_pilot.audit_events
                       (workspace_id, actor_id, action, target, metadata)
                       VALUES (%s, NULL, 'workspace.retention', %s, %s)""",
                    (workspace["id"], workspace["id"], Jsonb({**result, "scheduled": True})),
                )
        conn.execute(
            """UPDATE studio_pilot.worker_heartbeat
               SET last_retention_at = clock_timestamp(), last_retention = %s
               WHERE singleton""",
            (Jsonb(totals),),
        )
        return totals
