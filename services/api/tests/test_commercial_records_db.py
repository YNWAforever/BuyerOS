"""Commercial records use exact IDs, current membership and independent deal versions."""
from uuid import NAMESPACE_URL, uuid4, uuid5

import psycopg
import pytest
from alembic import command
from alembic.config import Config

from tests.conftest import ALEMBIC_INI, SERVICE_ROOT, runtime_role_dsn
from tests.test_buyer_review_db import ADMIN, OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h, _seed_buyer

TABLES = ('commercial_opportunities', 'commercial_prospect_links', 'commercial_accounts')


def base(project=PROJECT_A, workspace=WORKSPACE_A):
    return f'/v1/workspaces/{workspace}/projects/{project}/commercial'


def value(response, status=200):
    assert response.status_code == status, response.text
    return response.json()['data']


def link(client, buyer, project=PROJECT_A, *, actor=REVIEWER, version=1, key=None):
    return client.post(base(project) + '/prospect-links', headers=_h(actor, key or str(uuid4()), **{'If-Match': f'"{version}"'}),
                       json={'buyer_id': buyer, 'reason': 'Confirmed the original company identity and domain.'})


@pytest.fixture
def commercial(isolated_api, isolated_seeded):
    try:
        yield isolated_api, isolated_seeded
    finally:
        with psycopg.connect(isolated_seeded) as conn:
            for table in TABLES:
                conn.execute(f'DELETE FROM {table} WHERE workspace_id=%s', (WORKSPACE_A,))


def test_reviewed_links_distinguish_namesakes_and_reuse_company_only_after_review(commercial):
    api, dsn = commercial
    buyer_a = _seed_buyer(dsn, name='Harbour Supply', domain='harbour-east.example')
    buyer_b = _seed_buyer(dsn, name='Harbour Supply', domain='harbour-west.example')
    project_b, same_company = str(uuid4()), str(uuid4())
    with psycopg.connect(dsn) as conn:
        company_a, company_b = [str(conn.execute('SELECT company_id FROM project_buyers WHERE id=%s', (buyer,)).fetchone()[0])
                                for buyer in (buyer_a, buyer_b)]
        conn.execute("INSERT INTO projects(id,workspace_id,name,company_name,offer,markets,language_preferences,version) "
                     "VALUES(%s,%s,'Commercial fixture','Fixture','Test offer','{US}','{en}',1)", (project_b, WORKSPACE_A))
        conn.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)',
                     (same_company, WORKSPACE_A, project_b, company_a))
    for actor in (OPERATOR, VIEWER):
        assert link(api, buyer_a, actor=actor).status_code == 403
    assert link(api, buyer_a, version=2).status_code == 412
    key = str(uuid4())
    first = value(link(api, buyer_a, key=key), 201)
    assert first == value(link(api, buyer_a, key=key), 201)
    assert link(api, buyer_b, key=key).status_code == 409
    assert link(api, buyer_a).status_code == 409
    second = value(link(api, buyer_b), 201)
    assert first['id'] != second['id']
    assert (first['company_id'], second['company_id']) == (company_a, company_b)
    assert first['display_name'] == second['display_name']
    assert value(api.get(base(project_b) + '/accounts', headers=_h(VIEWER)))['items'] == []
    assert api.get(base(project_b) + f"/accounts/{first['id']}/opportunities", headers=_h(OPERATOR)).status_code == 404
    assert link(api, buyer_a, project_b).status_code == 404
    reused = value(link(api, same_company, project_b), 201)
    assert reused['id'] == first['id'] and reused['link_id'] != first['link_id']
    assert value(api.get(base() + '/accounts', headers=_h(VIEWER), params={'buyer_id': buyer_b}))['items'] == [second]
    assert api.get(base(workspace=WORKSPACE_B) + '/accounts', headers=_h(VIEWER)).status_code == 404
    with psycopg.connect(dsn) as conn:
        assert conn.execute('SELECT count(*) FROM commercial_accounts').fetchone() == (2,)
        assert conn.execute('SELECT count(*) FROM commercial_prospect_links').fetchone() == (3,)
        assert conn.execute('SELECT version FROM project_buyers WHERE id=%s', (buyer_a,)).fetchone() == (1,)
        assert conn.execute("SELECT count(*) FROM audit_events WHERE action='commercial.prospect_linked'").fetchone() == (3,)


def test_two_opportunities_have_separate_owners_versions_and_replay(commercial):
    api, dsn = commercial
    buyer_a = _seed_buyer(dsn, name='Account A')
    buyer_b = _seed_buyer(dsn, name='Account B')
    first = value(link(api, buyer_a), 201)
    second = value(link(api, buyer_b), 201)
    with psycopg.connect(dsn) as conn:
        def member(subject):
            return str(conn.execute('SELECT id FROM memberships WHERE workspace_id=%s AND user_id=%s',
                                    (WORKSPACE_A, uuid5(NAMESPACE_URL, subject))).fetchone()[0])
        operator, admin, reviewer = [member(subject) for subject in (OPERATOR, ADMIN, REVIEWER)]
    account = base() + f"/accounts/{first['id']}/opportunities"
    other_account = base() + f"/accounts/{second['id']}/opportunities"
    initial = {'name': 'Trial shipment', 'offer': 'Test pallets', 'owner_membership_id': operator,
               'currency': 'SGD', 'stage': 'discovery', 'next_action': 'Confirm volume'}
    for actor in (REVIEWER, VIEWER):
        assert api.post(account, headers=_h(actor, str(uuid4())), json=initial).status_code == 403
    assert api.post(account, headers=_h(key=str(uuid4())), json={**initial, 'owner_membership_id': str(uuid4())}).status_code == 422
    headers = _h(key=str(uuid4()))
    a = value(api.post(account, headers=headers, json=initial), 201)
    assert value(api.post(account, headers=headers, json=initial), 201) == a
    b = value(api.post(account, headers=_h(key=str(uuid4())), json={**initial, 'name': 'Annual supply',
              'stage': 'qualified', 'owner_membership_id': admin, 'currency': 'USD'}), 201)
    target = account + '/' + a['id']
    changed = {**initial, 'stage': 'negotiation', 'owner_membership_id': reviewer}
    if_match = _h(key=str(uuid4()), **{'If-Match': '"1"'})
    assert api.put(other_account + '/' + a['id'], headers=if_match, json=changed).status_code == 404
    response = api.put(target, headers=if_match, json=changed)
    updated = value(response)
    assert response.headers['ETag'] == '"2"'
    assert updated['owner_membership_id'] == reviewer and updated['stage'] == 'negotiation'
    assert value(api.put(target, headers=if_match, json=changed)) == updated
    assert api.put(target, headers=_h(key=str(uuid4()), **{'If-Match': '"1"'}), json=initial).status_code == 412
    rows = value(api.get(account, headers=_h(VIEWER)))['items']
    assert {row['id']: row for row in rows} == {a['id']: updated, b['id']: b}
    with psycopg.connect(runtime_role_dsn(dsn)) as runtime:
        runtime.execute("SELECT set_config('app.workspace_id',%s,true)", (WORKSPACE_B,))
        for table in TABLES:
            assert runtime.execute(f'SELECT count(*) FROM {table}').fetchone() == (0,)
    with psycopg.connect(dsn) as conn:
        assert conn.execute("SELECT count(*) FROM audit_events WHERE action LIKE 'commercial.opportunity_%'").fetchone() == (3,)
        conn.execute("UPDATE projects SET status='archived' WHERE id=%s", (PROJECT_A,))
    assert api.post(account, headers=_h(key=str(uuid4())), json=initial).status_code == 409
    assert value(api.get(account, headers=_h(VIEWER)))['total'] == 2


def test_migration_preserves_existing_runtime_fences_and_refuses_to_abandon_data(commercial):
    api, dsn = commercial
    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option('script_location', str(SERVICE_ROOT / 'alembic'))
    import os
    from unittest.mock import patch
    with patch.dict(os.environ, {'BUYEROS_DATABASE_URL': dsn}):
        command.downgrade(cfg, '0072_turn_event_boundaries')
        with psycopg.connect(dsn) as conn:
            assert conn.execute("SELECT to_regclass('public.commercial_accounts')").fetchone() == (None,)
            assert conn.execute('SELECT public.buyeros_xverum_connections_ready()').fetchone() == (True,)
        command.upgrade(cfg, 'head')
        with psycopg.connect(dsn) as conn:
            for table in TABLES:
                assert conn.execute('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=%s::regclass',
                                    (table,)).fetchone() == (True, True)
                assert conn.execute("SELECT has_table_privilege('buyeros_worker',%s,'SELECT'), "
                                    "has_table_privilege('buyeros_api',%s,'DELETE')", (table, table)).fetchone() == (False, False)
            assert conn.execute("SELECT has_column_privilege('buyeros_api','commercial_prospect_links','account_id','UPDATE'), "
                                "has_column_privilege('buyeros_api','commercial_opportunities','account_id','UPDATE'), "
                                "has_column_privilege('buyeros_api','commercial_opportunities','stage','UPDATE')").fetchone() == (False, False, True)
            assert conn.execute('SELECT public.buyeros_xverum_connections_ready(),public.buyeros_search_receipts_writable(),'
                                'public.buyeros_model_receipts_writable(),public.buyeros_contact_receipts_writable()').fetchone() == (True,)*4
        buyer = _seed_buyer(dsn, name='Preserved account')
        value(link(api, buyer), 201)
        with pytest.raises(RuntimeError, match='Preserve populated commercial'):
            command.downgrade(cfg, '0072_turn_event_boundaries')
    with psycopg.connect(dsn) as conn:
        assert conn.execute('SELECT version_num FROM alembic_version').fetchone() == ('0078_business_unit_review',)
        assert conn.execute('SELECT count(*) FROM commercial_prospect_links').fetchone() == (1,)
