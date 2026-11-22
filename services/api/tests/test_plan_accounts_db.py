"""Market plan account participation uses the exact reviewed account and audited versions."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest
from alembic import command
from alembic.config import Config

from buyeros_api.settings import get_settings
from tests.conftest import ALEMBIC_INI, SERVICE_ROOT, runtime_role_dsn
from tests.test_buyer_review_db import OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h, _seed_buyer
from tests.test_commercial_records_db import base, link, value
from tests.test_market_plans_db import plans, payload, reviewed_project  # noqa: F401


@pytest.fixture
def participation(plans):
    try:
        yield plans
    finally:
        with psycopg.connect(plans[1]) as db:
            for table in ('commercial_plan_accounts', 'commercial_prospect_links', 'commercial_accounts'):
                db.execute(f'DELETE FROM {table} WHERE workspace_id=%s', (WORKSPACE_A,))


def create_plan(client, basis, owner, name):
    return value(client.post(base() + '/market-plans', headers=_h(key=str(uuid4())),
                             json={**basis, **payload(owner), 'name': name}), 201)


def path(plan, project=PROJECT_A):
    return base(project) + f'/market-plans/{plan}/accounts'


def set_account(client, plan, account, active=True, version=0, *, actor=OPERATOR, key=None, project=PROJECT_A):
    return client.put(path(plan, project) + '/' + account, headers=_h(actor, key or str(uuid4())),
                      json={'active': active, 'expected_version': version})


def rows(client, plan, *, project=PROJECT_A, **params):
    return value(client.get(path(plan, project), headers=_h(VIEWER), params=params))


def test_namesakes_are_exact_and_one_account_can_have_independent_plan_links(participation):
    client, dsn = participation
    basis, owner = reviewed_project(dsn)
    direct = create_plan(client, basis, owner, 'Direct sales')['id']
    distributor = create_plan(client, basis, owner, 'Distributor trial')['id']
    east = _seed_buyer(dsn, name='Harbour Foods', domain='east.example.com')
    west = _seed_buyer(dsn, name='Harbour Foods', domain='west.example.com')
    unreviewed = _seed_buyer(dsn, name='Unreviewed Foods')
    first = value(link(client, east), 201)
    second = value(link(client, west), 201)
    a, b = first['id'], second['id']
    assert rows(client, direct)['total'] == 0
    assert rows(client, direct, state='available', q='Harbour', limit=1)['total'] == 2
    assert rows(client, direct, state='available', q='west.example')['items'] == [{'account': second, 'version': 0}]
    assert rows(client, direct, state='available', q='%')['total'] == 0
    assert set_account(client, direct, unreviewed).status_code == 404
    for actor in (VIEWER, REVIEWER):
        assert set_account(client, direct, a, actor=actor).status_code == 403
    key = str(uuid4())
    first_add = set_account(client, direct, a, key=key)
    original = value(first_add)
    assert first_add.headers['ETag'] == '"1"'
    assert original['active'] and original['version'] == 1
    assert set_account(client, direct, a).status_code == 412
    assert set_account(client, distributor, a, key=key).status_code == 409
    assert value(set_account(client, distributor, a))['id'] != original['id']
    assert value(set_account(client, direct, b))['id'] != original['id']
    assert {row['account']['id'] for row in rows(client, direct)['items']} == {a, b}
    removed = value(set_account(client, direct, a, False, 1))
    assert removed == {**original, 'active': False, 'version': 2}
    assert value(set_account(client, direct, a, key=key)) == original
    assert rows(client, direct)['items'] == [{'account': second, 'version': 1}]
    assert rows(client, distributor)['items'] == [{'account': first, 'version': 1}]
    assert rows(client, direct, state='available')['items'] == [{'account': first, 'version': 2}]
    assert set_account(client, direct, a, True, 1).status_code == 412
    assert value(set_account(client, direct, a, True, 2)) == {**original, 'version': 3}
    assert value(client.get(base() + '/market-plans', headers=_h(VIEWER), params={'plan_id': direct}))['items'][0]['version'] == 1
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM commercial_plan_accounts').fetchone() == (3,)
        assert db.execute("SELECT count(*) FROM audit_events WHERE action LIKE 'commercial.plan_account_%'").fetchone() == (5,)


def test_cross_project_accounts_fail_and_concurrent_adds_record_one_change(participation):
    client, dsn = participation
    basis, owner = reviewed_project(dsn)
    plan = create_plan(client, basis, owner, 'Concurrent participation')['id']
    buyer = _seed_buyer(dsn, name='Regional importer')
    account = value(link(client, buyer), 201)['id']
    other_project, other_buyer, other_company = (str(uuid4()) for _ in range(3))
    with psycopg.connect(dsn) as db:
        db.execute("INSERT INTO projects(id,workspace_id,name,company_name,offer,markets,language_preferences,version) "
                   "VALUES(%s,%s,'Other project','Fixture','Other offer','{SG}','{en}',1)", (other_project, WORKSPACE_A))
        db.execute("INSERT INTO companies(id,workspace_id,legal_name,display_name) VALUES(%s,%s,'Other','Other')",
                   (other_company, WORKSPACE_A))
        db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)',
                   (other_buyer, WORKSPACE_A, other_project, other_company))
    other_account = value(link(client, other_buyer, other_project), 201)['id']
    assert set_account(client, plan, other_account).status_code == 404
    assert set_account(client, plan, account, project=other_project).status_code == 404
    assert client.get(path(plan, other_project), headers=_h(VIEWER)).status_code == 404
    assert client.get(base(workspace=WORKSPACE_B) + f'/market-plans/{plan}/accounts', headers=_h(VIEWER)).status_code == 404
    with psycopg.connect(dsn) as db:
        with pytest.raises(psycopg.errors.ForeignKeyViolation), db.transaction():
            db.execute('INSERT INTO commercial_plan_accounts(id,workspace_id,project_id,plan_id,account_id) '
                       'VALUES(%s,%s,%s,%s,%s)', (uuid4(), WORKSPACE_A, PROJECT_A, plan, other_account))
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(set_account, client, plan, account) for _ in range(2)]
        assert sorted(future.result().status_code for future in futures) == [200, 412]
    assert rows(client, plan)['total'] == 1
    with psycopg.connect(runtime_role_dsn(dsn)) as runtime:
        runtime.execute("SELECT set_config('app.workspace_id',%s,true)", (WORKSPACE_B,))
        assert runtime.execute('SELECT count(*) FROM commercial_plan_accounts').fetchone() == (0,)
    with psycopg.connect(dsn) as db:
        assert db.execute("SELECT count(*) FROM audit_events WHERE action='commercial.plan_account_added'").fetchone() == (1,)
        db.execute("UPDATE projects SET status='archived' WHERE id=%s", (PROJECT_A,))
    assert set_account(client, plan, account, False, 1).status_code == 409
    assert rows(client, plan)['total'] == 1


def test_rollback_preserves_removed_association_history(participation, monkeypatch):
    client, dsn = participation
    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option('script_location', str(SERVICE_ROOT / 'alembic'))
    basis, owner = reviewed_project(dsn)
    plan = create_plan(client, basis, owner, 'Persistent plan')['id']
    with monkeypatch.context() as setup:
        setup.setenv('BUYEROS_DATABASE_MIGRATION_URL', dsn)
        get_settings.cache_clear()
        command.downgrade(cfg, '0074_market_plans')
        with psycopg.connect(dsn) as db:
            assert db.execute("SELECT to_regclass('commercial_plan_accounts'),"
                              'public.buyeros_xverum_connections_ready()').fetchone() == (None, True)
            assert db.execute('SELECT count(*) FROM commercial_market_plans').fetchone() == (1,)
        command.upgrade(cfg, 'head')
        buyer = _seed_buyer(dsn, name='Previously participating')
        account = value(link(client, buyer), 201)['id']
        value(set_account(client, plan, account))
        value(set_account(client, plan, account, False, 1))
        with pytest.raises(RuntimeError, match='Preserve market plan participation history'):
            command.downgrade(cfg, '0074_market_plans')
        get_settings.cache_clear()
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT active,version FROM commercial_plan_accounts').fetchone() == (False, 2)
        assert db.execute("SELECT has_column_privilege('buyeros_api','commercial_plan_accounts','account_id','UPDATE'),"
                          "has_table_privilege('buyeros_worker','commercial_plan_accounts','SELECT')").fetchone() == (False, False)
        assert db.execute('SELECT public.buyeros_xverum_connections_ready(),public.buyeros_search_receipts_writable(),'
                          'public.buyeros_model_receipts_writable(),public.buyeros_contact_receipts_writable()').fetchone() == (True,)*4
