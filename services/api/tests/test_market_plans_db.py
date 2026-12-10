"""Market plans keep a reviewed offer after edits and enforce project scope."""
from uuid import NAMESPACE_URL, uuid4, uuid5

import psycopg
import pytest
from alembic import command
from alembic.config import Config
from psycopg.types.json import Jsonb

from buyeros_api.db.icp import canonical_hash
from buyeros_api.settings import get_settings
from tests.conftest import ALEMBIC_INI, SERVICE_ROOT, runtime_role_dsn
from tests.test_buyer_review_db import OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h
from tests.test_commercial_records_db import base, value


@pytest.fixture
def plans(isolated_api, isolated_seeded):
    try:
        yield isolated_api, isolated_seeded
    finally:
        with psycopg.connect(isolated_seeded) as db:
            db.execute('DELETE FROM commercial_market_plans WHERE workspace_id=%s', (WORKSPACE_A,))


def reviewed_project(dsn):
    content = {'markets': ['SG'], 'requirements': []}
    profile, profile_hash = str(uuid4()), canonical_hash(content)
    reviewer_user = uuid5(NAMESPACE_URL, REVIEWER)
    with psycopg.connect(dsn) as db:
        db.execute('INSERT INTO icp_versions(id,workspace_id,project_id,number,basis_offer_revision,content,'
                   'content_hash,approved_by,approved_at) VALUES(%s,%s,%s,1,1,%s,%s,%s,now())',
                   (profile, WORKSPACE_A, PROJECT_A, Jsonb(content), profile_hash, reviewer_user))
        db.execute("UPDATE projects SET active_icp_version_id=%s, markets='{SG,MY}', offer='Chilled rice pallets' WHERE id=%s",
                   (profile, PROJECT_A))
        owner = str(db.execute('SELECT id FROM memberships WHERE workspace_id=%s AND user_id=%s',
                              (WORKSPACE_A, uuid5(NAMESPACE_URL, OPERATOR))).fetchone()[0])
    return {'market': 'SG', 'profile_id': profile, 'profile_hash': profile_hash, 'offer_revision': 1}, owner


def payload(owner):
    return {'owner_membership_id': owner, 'name': 'Singapore wholesale trial', 'segment': 'Regional wholesalers',
            'route_to_market': 'distributor', 'currency': 'SGD', 'price_assumptions': 'Compare two carton sizes.',
            'decision_notes': 'Compare distributor and direct routes.', 'target_measure': 'paid_trials',
            'target_count': 3, 'next_review_on': '2026-12-04'}


def test_plan_pins_reviewed_offer_and_rejects_stale_or_cross_project_writes(plans):
    client, dsn = plans
    path = base() + '/market-plans'
    assert value(client.get(path, headers=_h(VIEWER)))['reviewed_basis'] is None
    basis, owner = reviewed_project(dsn)
    chosen = value(client.get(path, headers=_h(VIEWER)))['reviewed_basis']
    assert chosen['markets'] == ['SG']
    assert chosen['profile_id'] == basis['profile_id']
    initial = {**basis, **payload(owner)}
    assert client.post(path, headers=_h(REVIEWER, str(uuid4())), json=initial).status_code == 403
    assert client.post(path, headers=_h(VIEWER, str(uuid4())), json=initial).status_code == 403
    for fields, status in (({'market': 'MY'}, 422), ({'target_count': True}, 422),
                           ({'owner_membership_id': str(uuid4())}, 422),
                           ({'offer_revision': 2}, 412), ({'profile_hash': 'sha256:' + '0' * 64}, 412)):
        assert client.post(path, headers=_h(key=str(uuid4())), json={**initial, **fields}).status_code == status
    headers = _h(key=str(uuid4()))
    response = client.post(path, headers=headers, json=initial)
    plan = value(response, 201)
    assert response.headers['ETag'] == '"1"'
    assert plan['offer_snapshot'] == 'Chilled rice pallets'
    assert plan['next_review_on'] == '2026-12-04'
    assert value(client.post(path, headers=headers, json=initial), 201) == plan
    other = str(uuid4())
    with psycopg.connect(dsn) as db:
        db.execute("INSERT INTO projects(id,workspace_id,name,company_name,offer,markets,language_preferences,version) "
                   "VALUES(%s,%s,'Other project','Fixture','Different offer','{SG}','{en}',1)", (other, WORKSPACE_A))
    assert value(client.get(base(other) + '/market-plans', headers=_h(VIEWER), params={'plan_id': plan['id']}))['total'] == 0
    assert client.get(base(workspace=WORKSPACE_B) + '/market-plans', headers=_h(VIEWER)).status_code == 404
    update = _h(key=str(uuid4()), **{'If-Match': '"1"'})
    assert client.put(base(other) + '/market-plans/' + plan['id'], headers=update, json=payload(owner)).status_code == 404
    with psycopg.connect(dsn) as db:
        db.execute("UPDATE projects SET offer='Dry rice sacks', version=version+1, offer_revision=2 WHERE id=%s", (PROJECT_A,))
    assert client.post(path, headers=_h(key=str(uuid4())), json=initial).status_code == 412
    assert value(client.post(path, headers=headers, json=initial), 201) == plan
    assert value(client.get(path, headers=_h(VIEWER)))['reviewed_basis'] is None
    target = path + '/' + plan['id']
    revised = {**payload(owner), 'target_measure': 'accounts_assessed', 'target_count': 14, 'decision_notes': 'Qualify the shortlist first.'}
    assert client.put(target, headers=update, json={**revised, **basis}).status_code == 422
    response = client.put(target, headers=update, json=revised)
    new = value(response)
    assert response.headers['ETag'] == '"2"'
    assert {key: new[key] for key in (*basis, 'offer_snapshot')} == {**basis, 'offer_snapshot': plan['offer_snapshot']}
    assert new['target_measure'] == 'accounts_assessed' and new['target_count'] == 14
    assert value(client.put(target, headers=update, json=revised)) == new
    assert client.put(target, headers=_h(key=str(uuid4()), **{'If-Match': '"1"'}), json=revised).status_code == 412
    assert value(client.get(path, headers=_h(VIEWER), params={'plan_id': plan['id']}))['items'] == [new]
    with psycopg.connect(dsn) as db:
        legacy, legacy_id = {'markets': None}, uuid4()
        db.execute('INSERT INTO icp_versions(id,workspace_id,project_id,number,basis_offer_revision,content,'
                   'content_hash,approved_by,approved_at) VALUES(%s,%s,%s,2,2,%s,%s,%s,now())',
                   (legacy_id, WORKSPACE_A, PROJECT_A, Jsonb(legacy), canonical_hash(legacy), uuid5(NAMESPACE_URL, REVIEWER)))
        db.execute('UPDATE projects SET active_icp_version_id=%s WHERE id=%s', (legacy_id, PROJECT_A))
    assert value(client.get(path, headers=_h(VIEWER)))['reviewed_basis'] is None
    with psycopg.connect(runtime_role_dsn(dsn)) as runtime:
        runtime.execute("SELECT set_config('app.workspace_id',%s,true)", (WORKSPACE_B,))
        assert runtime.execute('SELECT count(*) FROM commercial_market_plans').fetchone() == (0,)
    with psycopg.connect(dsn) as db:
        assert db.execute("SELECT count(*) FROM audit_events WHERE action LIKE 'commercial.market_plan_%'").fetchone() == (2,)
        db.execute("UPDATE projects SET status='archived' WHERE id=%s", (PROJECT_A,))
    assert client.put(target, headers=_h(key=str(uuid4()), **{'If-Match': '"2"'}), json=revised).status_code == 409
    assert value(client.get(path, headers=_h(VIEWER)))['items'] == [new]


def test_market_plan_downgrade_keeps_history_and_existing_readiness(plans, monkeypatch):
    client, dsn = plans
    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option('script_location', str(SERVICE_ROOT / 'alembic'))
    with monkeypatch.context() as setup:
        setup.setenv('BUYEROS_DATABASE_MIGRATION_URL', dsn)
        get_settings.cache_clear()
        command.downgrade(cfg, '0073_commercial_records')
        with psycopg.connect(dsn) as db:
            assert db.execute("SELECT to_regclass('public.commercial_market_plans'),"
                              'public.buyeros_xverum_connections_ready()').fetchone() == (None, True)
        command.upgrade(cfg, 'head')
        basis, owner = reviewed_project(dsn)
        value(client.post(base() + '/market-plans', headers=_h(key=str(uuid4())), json={**basis, **payload(owner)}), 201)
        with pytest.raises(RuntimeError, match='Preserve populated market plans'):
            command.downgrade(cfg, '0073_commercial_records')
        get_settings.cache_clear()
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM commercial_market_plans').fetchone() == (1,)
        assert db.execute("SELECT has_column_privilege('buyeros_api','commercial_market_plans','profile_id','UPDATE'), "
                          "has_column_privilege('buyeros_api','commercial_market_plans','name','UPDATE'), "
                          "has_table_privilege('buyeros_worker','commercial_market_plans','SELECT')").fetchone() == (False, True, False)
        assert db.execute('SELECT public.buyeros_xverum_connections_ready(),public.buyeros_search_receipts_writable(),'
                          'public.buyeros_model_receipts_writable(),public.buyeros_contact_receipts_writable()').fetchone() == (True,)*4
