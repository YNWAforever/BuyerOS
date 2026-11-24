"""Pause the disposable connectors before the fixture restores the previous workspace landing."""
import psycopg

from tests.conftest import _require_disposable_test_dsn


def pause_connectors(dsn, workspace, project, unit, connection):
    _require_disposable_test_dsn(dsn)
    with psycopg.connect(dsn) as db:
        # Match the CRM worker's lock. The campaign config trigger takes its own input gate.
        db.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s,0))', (f'crm-match:{workspace}:{unit}:{connection}',))
        crm = db.execute('UPDATE crm_pilot.connections SET paused=true WHERE workspace_id=%s AND unit_id=%s AND id=%s',
                         (workspace,unit,connection))
        email = db.execute('UPDATE campaign_pilot.dispatch_config SET paused=true WHERE workspace_id=%s AND project_id=%s',
                           (workspace,project))
        if crm.rowcount != 1 or email.rowcount != 1:
            raise ValueError('The disposable rollout fixture requires both selected connectors')
