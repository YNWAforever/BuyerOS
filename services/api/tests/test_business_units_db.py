"""Reviewed business-unit configuration is versioned, isolated, and staged."""
from concurrent.futures import ThreadPoolExecutor
from uuid import NAMESPACE_URL, uuid4, uuid5

import psycopg
import pytest
from alembic import command
from alembic.config import Config

from buyeros_api.settings import get_settings
from tests.conftest import ALEMBIC_INI, SERVICE_ROOT, runtime_role_dsn
from tests.test_buyer_review_db import ADMIN, OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h
from tests.test_commercial_records_db import value

ROOT = f'/v1/workspaces/{WORKSPACE_A}'
DIRECTORY = f'{ROOT}/business-units'
PROJECT = f'{ROOT}/projects/{PROJECT_A}'
REVIEWS = f'{PROJECT}/business-unit-reviews'
TABLES = ('planned_unit_grants', 'project_unit_reviews', 'business_units')


@pytest.fixture
def units(isolated_api, isolated_seeded):
    try:
        yield isolated_api, isolated_seeded
    finally:
        with psycopg.connect(isolated_seeded) as db:
            for table in TABLES:
                db.execute(f'DELETE FROM {table}')


def write(actor=ADMIN, key=None):
    return _h(actor, key or str(uuid4()))


def create(client, name, *, actor=ADMIN, key=None):
    return client.post(DIRECTORY, headers=write(actor, key), json={'name': name, 'reason': 'Prepare the unit pilot.'})


def assignment(reviews, unit_id):
    return {'expected_version': reviews['version'], 'project_version': reviews['project_version'],
            'unit_id': unit_id, 'reason': 'Reviewed the project scope for the pilot.'}


def test_reviewed_units_grants_and_assignment_preserve_current_access(units):
    client, dsn = units
    for actor in (VIEWER, OPERATOR, REVIEWER):
        assert client.get(DIRECTORY, headers=_h(actor)).status_code == 403
        assert create(client, 'Direct', actor=actor).status_code == 403
    key = str(uuid4())
    direct = value(create(client, '  Direct Sales  ', key=key), 201)
    assert value(create(client, '  Direct Sales  ', key=key), 201) == direct
    assert create(client, 'Another unit', key=key).status_code == 409
    assert create(client, 'direct sales').status_code == 409
    distributor = value(create(client, 'Distributor'), 201)
    directory = value(client.get(DIRECTORY, headers=_h(ADMIN), params={'limit': 1, 'offset': 1}))
    assert directory['items'] == [distributor] and directory['total'] == 2 and directory['mode'] == 'planned'
    foreign_unit, foreign_membership = str(uuid4()), str(uuid4())
    with psycopg.connect(dsn) as db:
        db.execute('INSERT INTO business_units(id,workspace_id,name) VALUES (%s,%s,%s)', (foreign_unit, WORKSPACE_B, 'Other tenant'))
        membership, version = db.execute('SELECT id,version FROM memberships WHERE workspace_id=%s AND user_id=%s',
                                         (WORKSPACE_A, uuid5(NAMESPACE_URL, OPERATOR))).fetchone()
        db.execute("INSERT INTO memberships(id,workspace_id,user_id,roles,active) VALUES (%s,%s,%s,'{operator}',true)",
                   (foreign_membership, WORKSPACE_B, uuid5(NAMESPACE_URL, OPERATOR)))
    grants = f"{DIRECTORY}/{direct['id']}/planned-grants"
    grant = f'{grants}/{membership}'
    body = {'expected_version': 0, 'membership_version': version, 'active': True, 'reason': 'Reviewed the pilot operator.'}
    assert client.put(grant, headers=write(REVIEWER), json=body).status_code == 403
    assert client.put(grants + f'/{foreign_membership}', headers=write(), json=body).status_code == 404
    assert client.put(grant, headers=write(), json={**body, 'membership_version': version + 1}).status_code == 412
    grant_key = str(uuid4())
    initial = value(client.put(grant, headers=write(key=grant_key), json=body), 201)
    assert value(client.put(grant, headers=write(key=grant_key), json=body), 201) == initial
    assert initial['version'] == 1 and initial['active']
    assert client.put(grant, headers=write(), json=body).status_code == 412
    revoked = value(client.put(grant, headers=write(), json={**body, 'expected_version': 1, 'active': False}), 201)
    assert revoked['version'] == 2 and not revoked['active']
    assert value(client.get(grants, headers=_h(ADMIN)))['items'] == [revoked]
    original = value(client.get(PROJECT, headers=_h(VIEWER)))
    reviews = value(client.get(REVIEWS, headers=_h(ADMIN)))
    assert reviews['version'] == 0 and reviews['mode'] == 'planned'
    assert client.post(REVIEWS, headers=write(), json=assignment(reviews, foreign_unit)).status_code == 404
    checked = value(client.post(REVIEWS, headers=write(), json=assignment(reviews, direct['id'])), 201)
    assert checked['unit_id'] == direct['id'] and checked['unit_name'] == direct['name']
    assert checked['project_version'] == original['version']
    assert value(client.get(PROJECT, headers=_h(VIEWER))) == original
    assert client.post(REVIEWS, headers=write(), json=assignment(reviews, None)).status_code == 412
    reviewed = value(client.get(REVIEWS, headers=_h(ADMIN)))
    cleared = value(client.post(REVIEWS, headers=write(), json=assignment(reviewed, None)), 201)
    assert cleared['version'] == 2 and cleared['unit_id'] is None
    assert value(client.get(REVIEWS, headers=_h(ADMIN)))['items'] == [cleared, checked]
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT version,active FROM planned_unit_grants ORDER BY version').fetchall() == [(1, True), (2, False)]
        assert db.execute("SELECT count(*) FROM audit_events WHERE action LIKE 'business_unit.%'").fetchone() == (6,)
    with psycopg.connect(runtime_role_dsn(dsn)) as db:
        db.execute("SELECT set_config('app.workspace_id',%s,true)", (WORKSPACE_B,))
        assert db.execute('SELECT name FROM business_units').fetchall() == [('Other tenant',)]
        assert db.execute('SELECT count(*) FROM planned_unit_grants').fetchone() == (0,)
        assert db.execute('SELECT count(*) FROM project_unit_reviews').fetchone() == (0,)


def test_simultaneous_assignment_reviews_serialize_and_downgrade_preserves_history(units, monkeypatch):
    client, dsn = units
    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option('script_location', str(SERVICE_ROOT / 'alembic'))
    with monkeypatch.context() as env:
        env.setenv('BUYEROS_DATABASE_MIGRATION_URL', dsn)
        get_settings.cache_clear()
        command.downgrade(cfg, '0077_synthetic_trials')
        command.upgrade(cfg, 'head')
        first = value(create(client, 'First'), 201)
        second = value(create(client, 'Second'), 201)
        baseline = value(client.get(REVIEWS, headers=_h(ADMIN)))
        with ThreadPoolExecutor(max_workers=2) as pool:
            requests = [pool.submit(client.post, REVIEWS, headers=write(), json=assignment(baseline, unit['id']))
                        for unit in (first, second)]
            assert sorted(result.result().status_code for result in requests) == [201, 412]
        with pytest.raises(RuntimeError, match='Preserve reviewed business-unit configuration'):
            command.downgrade(cfg, '0077_synthetic_trials')
        get_settings.cache_clear()
    assert value(client.get(REVIEWS, headers=_h(ADMIN)))['version'] == 1
    with psycopg.connect(dsn) as db:
        assert db.execute("SELECT has_table_privilege('buyeros_api','planned_unit_grants','UPDATE'),"
                          "has_table_privilege('buyeros_worker','project_unit_reviews','SELECT')").fetchone() == (False, False)
