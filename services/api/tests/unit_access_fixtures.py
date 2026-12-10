"""Disposable grant review shared by native worker tests."""
from contextlib import contextmanager
from hashlib import sha256
from uuid import uuid4

import psycopg

from buyeros_api.services.project_access import unit_access_fixture


@contextmanager
def reviewed_project_unit(c):
    unit = uuid4()
    workspace = c['workspace']
    with psycopg.connect(c['dsn']) as db:
        db.execute("INSERT INTO business_units(id,workspace_id,name) VALUES (%s,%s,'Worker test')", (unit, workspace))
        db.execute('INSERT INTO project_unit_reviews(id,workspace_id,project_id,unit_id,project_version,version,'
                   "reviewed_by,reason) VALUES (%s,%s,%s,%s,1,1,%s,'Worker review')",
                   (uuid4(), workspace, c['project'], unit, c['actor']))

    def grant(version, active):
        key = int.from_bytes(sha256(f'membership-admin:{workspace}'.encode()).digest()[:8], 'big', signed=True)
        with psycopg.connect(c['dsn']) as db:
            assert db.execute('SELECT pg_try_advisory_xact_lock(%s)', (key,)).fetchone() == (True,)
            db.execute('INSERT INTO planned_unit_grants(id,workspace_id,unit_id,membership_id,membership_version,'
                       'version,active,reviewed_by,reason) SELECT %s,%s,%s,id,version,%s,%s,%s,\'Review\' '
                       'FROM memberships WHERE workspace_id=%s AND user_id=%s',
                       (uuid4(), workspace, unit, version, active, c['actor'], workspace, c['actor']))
    grant(1, True)
    token = unit_access_fixture.set(workspace)
    try:
        version = 1

        def review(active=False):
            nonlocal version
            version += 1
            grant(version, active)

        yield review
    finally:
        unit_access_fixture.reset(token)
        with psycopg.connect(c['dsn']) as db:
            db.execute('DELETE FROM planned_unit_grants WHERE workspace_id=%s AND unit_id=%s', (workspace, unit))
            db.execute('DELETE FROM project_unit_reviews WHERE workspace_id=%s AND unit_id=%s', (workspace, unit))
            db.execute('DELETE FROM business_units WHERE workspace_id=%s AND id=%s', (workspace, unit))
