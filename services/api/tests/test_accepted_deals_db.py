"""Accepted milestones require exact attribution and an independent reviewer."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest
from alembic import command
from alembic.config import Config

from buyeros_api.settings import get_settings
from tests.conftest import ALEMBIC_INI, SERVICE_ROOT, runtime_role_dsn
from tests.test_buyer_review_db import ADMIN, OPERATOR, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h, _seed_buyer
from tests.test_commercial_records_db import base, link, value
from tests.test_market_plans_db import plans, reviewed_project  # noqa: F401
from tests.test_plan_accounts_db import create_plan, participation, set_account  # noqa: F401


@pytest.fixture
def handoffs(participation):
    try:
        yield participation
    finally:
        with psycopg.connect(participation[1]) as db:
            db.execute('DELETE FROM commercial_deal_decisions WHERE workspace_id=%s', (WORKSPACE_A,))
            db.execute('DELETE FROM commercial_deal_proposals WHERE workspace_id=%s', (WORKSPACE_A,))
            db.execute('DELETE FROM commercial_opportunities WHERE workspace_id=%s', (WORKSPACE_A,))


def fixture(client, dsn):
    basis, owner = reviewed_project(dsn)
    direct = create_plan(client, basis, owner, 'Direct sales')['id']
    partner = create_plan(client, basis, owner, 'Distributor plan')['id']
    buyer = _seed_buyer(dsn, name='Harbour Foods')
    account = value(link(client, buyer), 201)['id']
    for plan in (direct, partner):
        value(set_account(client, plan, account))
    opportunity_body = {'owner_membership_id': owner, 'name': 'Regional supplier trial', 'offer': '100 cartons',
                        'stage': 'qualified', 'currency': 'SGD', 'next_action': 'Confirm handoff'}
    opportunities = base() + f'/accounts/{account}/opportunities'
    first = value(client.post(opportunities, headers=_h(key=str(uuid4())), json=opportunity_body), 201)
    second = value(client.post(opportunities, headers=_h(key=str(uuid4())),
                               json={**opportunity_body, 'name': 'Annual contract'}), 201)
    return direct, partner, first, second, opportunity_body


def path(plan):
    return base() + f'/market-plans/{plan}/accepted-deals'


def propose(client, plan, opportunity, *, actor=OPERATOR, key=None, **overrides):
    body = {'account_id': opportunity['account_id'], 'opportunity_id': opportunity['id'],
            'opportunity_version': opportunity['version'], 'action': 'accept', 'accepting_person': 'Regional sales owner',
            'occurred_at': '2026-01-10T14:00:00+08:00', 'source_reference': 'https://source.example.test/handoff/44',
            'reason': 'Sales accepted the trial handoff.'}
    return client.post(path(plan), headers=_h(actor, key or str(uuid4())), json={**body, **overrides})


def review(client, plan, proposal, *, actor=REVIEWER, key=None, approved=True):
    return client.post(path(plan) + f'/{proposal}/decision', headers=_h(actor, key or str(uuid4())),
                       json={'approved': approved, 'reason': 'Checked the exact handoff and acceptance source.'})


def read(client, plan, actor=VIEWER):
    return value(client.get(path(plan), headers=_h(actor)))


def test_accept_correction_and_withdrawal_do_not_double_count(handoffs):
    client, dsn = handoffs
    direct, partner, first, second, _ = fixture(client, dsn)
    assert propose(client, direct, first, actor=VIEWER).status_code == 403
    assert propose(client, direct, first, account_id=str(uuid4())).status_code == 404
    assert propose(client, direct, first, opportunity_version=99).status_code == 412
    propose_key = str(uuid4())
    initial = value(propose(client, direct, first, actor=ADMIN, key=propose_key), 201)
    competing = value(propose(client, partner, first), 201)
    separate = value(propose(client, partner, second), 201)
    assert read(client, direct)['deals_accepted'] == 0
    assert read(client, direct)['items'][0]['can_review'] is False
    assert read(client, direct, REVIEWER)['items'][0]['can_review'] is True
    assert review(client, direct, initial['id'], actor=ADMIN).status_code == 403
    assert review(client, partner, initial['id']).status_code == 404
    key = str(uuid4())
    decision = value(review(client, direct, initial['id'], key=key), 201)
    assert decision['status'] == 'accepted'
    assert decision['opportunity_version'] == 1 and decision['source_reference'] == initial['source_reference']
    assert value(review(client, direct, initial['id'], key=key), 201) == decision
    assert value(propose(client, direct, first, actor=ADMIN, key=propose_key), 201) == initial
    assert review(client, partner, competing['id']).status_code == 412
    value(review(client, partner, competing['id'], approved=False), 201)
    value(review(client, partner, separate['id']), 201)
    assert read(client, direct)['deals_accepted'] == read(client, partner)['deals_accepted'] == 1
    changed = value(propose(client, direct, first, supersedes_id=initial['id'],
                            source_reference='Handoff memo 45', reason='Source reference correction.'), 201)
    value(review(client, direct, changed['id']), 201)
    assert read(client, direct)['deals_accepted'] == 1
    withdrawal = value(propose(client, direct, first, supersedes_id=changed['id'], action='withdraw'), 201)
    value(review(client, direct, withdrawal['id']), 201)
    ledger = read(client, direct)
    assert ledger['deals_accepted'] == 0
    assert {row['id']: row['status'] for row in ledger['items']} == {
        withdrawal['id']: 'withdrawn', changed['id']: 'superseded', initial['id']: 'superseded',
    }
    assert read(client, partner)['deals_accepted'] == 1
    reattributed = value(propose(client, partner, first), 201)
    assert reattributed['supersedes_id'] == withdrawal['id']
    value(review(client, partner, reattributed['id']), 201)
    assert read(client, partner)['deals_accepted'] == 2
    with psycopg.connect(runtime_role_dsn(dsn)) as db:
        db.execute("SELECT set_config('app.workspace_id',%s,true)", (WORKSPACE_B,))
        assert db.execute('SELECT count(*) FROM commercial_deal_decisions').fetchone() == (0,)


def test_stale_opportunity_and_simultaneous_attribution(handoffs):
    client, dsn = handoffs
    direct, partner, first, second, body = fixture(client, dsn)
    stale = value(propose(client, direct, first), 201)
    versioned = base() + f"/accounts/{first['account_id']}/opportunities/{first['id']}"
    value(client.put(versioned, json={**body, 'offer': '120 cartons'},
                     headers=_h(key=str(uuid4()), **{'If-Match': '"1"'})))
    assert review(client, direct, stale['id']).status_code == 412
    a = value(propose(client, direct, second), 201)
    b = value(propose(client, partner, second), 201)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [pool.submit(review, client, plan, proposal['id']) for plan, proposal in ((direct, a), (partner, b))]
        assert sorted(result.result().status_code for result in results) == [201, 412]
    assert read(client, direct)['deals_accepted'] + read(client, partner)['deals_accepted'] == 1


def test_downgrade_preserves_proposal_history(handoffs, monkeypatch):
    client, dsn = handoffs
    direct, _, opportunity, _, _ = fixture(client, dsn)
    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option('script_location', str(SERVICE_ROOT / 'alembic'))
    with monkeypatch.context() as env:
        env.setenv('BUYEROS_DATABASE_MIGRATION_URL', dsn)
        get_settings.cache_clear()
        command.downgrade(cfg, '0075_plan_accounts')
        with psycopg.connect(dsn) as db:
            assert db.execute("SELECT to_regclass('commercial_deal_proposals'),"
                              'public.buyeros_xverum_connections_ready()').fetchone() == (None, True)
        command.upgrade(cfg, 'head')
        value(propose(client, direct, opportunity), 201)
        with pytest.raises(RuntimeError, match='Preserve accepted deal proposals'):
            command.downgrade(cfg, '0075_plan_accounts')
        get_settings.cache_clear()
    with psycopg.connect(dsn) as db:
        assert db.execute("SELECT count(*) FROM commercial_deal_proposals").fetchone() == (1,)
        assert db.execute("SELECT has_table_privilege('buyeros_api','commercial_deal_proposals','UPDATE'),"
                          "has_table_privilege('buyeros_worker','commercial_deal_decisions','SELECT')").fetchone() == (False, False)
