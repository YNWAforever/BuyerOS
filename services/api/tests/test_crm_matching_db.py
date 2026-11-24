from concurrent.futures import ThreadPoolExecutor
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import psycopg
import pytest

from buyeros_api.api.routes.crm_matching import router
from tests.conftest import runtime_role_dsn
from tests.test_buyer_review_db import OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h, _seed_buyer
from tests.test_commercial_records_db import base, link, value
from tests.test_project_unit_access_db import grant, member
from tools.seed_crm_matching import install


@pytest.fixture
def pilot(isolated_api, isolated_seeded):
    api, dsn = isolated_api, isolated_seeded
    with psycopg.connect(dsn) as db:
        memberships = [member(db, who)[0] for who in (REVIEWER, OPERATOR, VIEWER)]
    unit, connection, account = install(dsn, WORKSPACE_A, PROJECT_A, uuid5(NAMESPACE_URL, REVIEWER), memberships)
    url = f'{base()}/accounts/{account}/crm-match'
    assert api.get(url, headers=_h(REVIEWER)).status_code == 404
    api.app.state.unit_scope_fixture_workspace = UUID(WORKSPACE_A)
    api.app.state.crm_matching_projects = {(UUID(WORKSPACE_A), UUID(PROJECT_A)): (unit, connection)}
    api.app.include_router(router)
    try:
        yield api, dsn, unit, connection, account, url
    finally:
        with psycopg.connect(dsn) as db:
            db.execute('DROP SCHEMA crm_pilot CASCADE')
            for table in ('commercial_opportunities', 'commercial_prospect_links', 'commercial_accounts', 'planned_unit_grants',
                          'project_unit_reviews', 'business_units'):
                db.execute(f'DELETE FROM {table} WHERE workspace_id=%s', (WORKSPACE_A,))


def read(api, url, who=VIEWER):
    return value(api.get(url, headers=_h(who)))


def review(api, url, data, external_id, *, source_revision=1, key=None, who=REVIEWER):
    return api.post(url, headers=_h(who, key or str(uuid4())), json={'external_id': external_id, 'source_revision': source_revision,
        'expected_version': data['current_version'], 'local_digest': data['local_digest'], 'reason': 'Compare registry and country evidence.'})


def test_review_pins_same_name_subsidiary_and_retains_exact_history(pilot):
    api, dsn, unit, connection, _, url = pilot
    initial = read(api, url)
    assert initial['connection'] == 'Fictional CRM'
    assert initial['local']['registry_id'] == 'SG-FIXTURE-103'
    assert [(candidate['legal_name'], candidate['country']) for candidate in initial['candidates']] == [('Harbour Supply','HK'),('Harbour Supply','SG')]
    assert not initial['history']
    for who in (OPERATOR, VIEWER):
        assert review(api, url, initial, 'sg-103', who=who).status_code == 403
    assert review(api, url, initial, 'sg-103', source_revision=2).status_code == 412
    for scope in (url.replace(WORKSPACE_A,WORKSPACE_B), url.replace(PROJECT_A,str(uuid4()))):
        assert api.get(scope, headers=_h(REVIEWER)).status_code == 404
    key = str(uuid4())
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, duplicate = [value(response, 201) for response in pool.map(lambda _:review(api, url, initial, 'sg-103', key=key), range(2))]
    assert first == duplicate and first['version'] == 1 and first['source']['country'] == 'SG'
    assert review(api, url, initial, 'hk-204', key=key).status_code == 409
    assert review(api, url, initial, 'hk-204').status_code == 412
    with psycopg.connect(dsn) as db:
        db.execute("INSERT INTO crm_pilot.company_snapshots VALUES(%s,%s,%s,'company','sg-103',2,now(),"
                   "'Harbour Supply','SG-FIXTURE-103','SG','changed.example.test')", (WORKSPACE_A,unit,connection))
        db.execute("UPDATE companies SET domain='local.example.test' WHERE registry_id='SG-FIXTURE-103'")
    refreshed = read(api, url)
    assert refreshed['history'] == [first]
    assert review(api, url, {**initial, 'current_version':1}, 'sg-103', source_revision=2).status_code == 412
    assert review(api, url, refreshed, 'sg-103').status_code == 412
    correction = value(review(api, url, refreshed, 'sg-103', source_revision=2), 201)
    assert correction['source']['domain'] == 'changed.example.test' and correction['local_evidence']['domain'] == 'local.example.test'
    assert read(api, url)['history'] == [correction, first]
    with psycopg.connect(runtime_role_dsn(dsn)) as runtime:
        runtime.execute("SELECT set_config('app.workspace_id',%s,true)", (WORKSPACE_B,))
        assert runtime.execute('SELECT count(*) FROM crm_pilot.company_snapshots').fetchone() == (0,)
        assert runtime.execute('SELECT count(*) FROM crm_pilot.match_reviews').fetchone() == (0,)
        for operation in ('INSERT','UPDATE','DELETE'):
            assert runtime.execute("SELECT has_table_privilege('crm_pilot.company_snapshots',%s)", (operation,)).fetchone() == (False,)


def test_scoped_source_and_decision_disappear_after_revocation(pilot):
    api, dsn, unit, connection, _, url = pilot
    data = read(api, url)
    value(review(api, url, data, 'sg-103'), 201)
    other_buyer = _seed_buyer(dsn, name='Harbour Supply', domain='different.example.test')
    other = value(link(api, other_buyer), 201)
    other_url = f'{base()}/accounts/{other["id"]}/crm-match'
    assert review(api, other_url, read(api, other_url), 'sg-103').status_code == 409
    with psycopg.connect(dsn) as db:
        separate = uuid4()
        db.execute("INSERT INTO crm_pilot.connections VALUES(%s,%s,%s,'Other connection')", (WORKSPACE_A,unit,separate))
        db.execute("INSERT INTO crm_pilot.company_snapshots VALUES(%s,%s,%s,'company','sg-103',8,now(),"
                   "'Harbour Supply','WRONG-SCOPE','SG',NULL)", (WORKSPACE_A,unit,separate))
        reviewer, version = member(db, REVIEWER)
    assert all(row['revision'] == 1 for row in read(api, url)['candidates'])
    assert review(api, url, read(api, url), 'sg-103', source_revision=8).status_code == 412
    grant(api, str(unit), reviewer, version, version=1, active=False)
    assert api.get(url, headers=_h(REVIEWER)).status_code == 404
    assert review(api, url, data, 'hk-204').status_code == 404
    assert read(api, url, VIEWER)['history'][0]['source']['external_id'] == 'sg-103'
