"""A designated fixture reviewer verifies one paid trial across multiple receipts."""
from concurrent.futures import ThreadPoolExecutor
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import psycopg
import pytest
from alembic import command
from alembic.config import Config

from buyeros_api.services.synthetic_trials import SyntheticPaymentSource, selected_synthetic_payment_source
from buyeros_api.settings import get_settings
from tests.conftest import ALEMBIC_INI, SERVICE_ROOT, runtime_role_dsn
from tests.test_accepted_deals_db import fixture, handoffs  # noqa: F401
from tests.test_buyer_review_db import ADMIN, OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h
from tests.test_commercial_records_db import base, value
from tests.test_market_plans_db import plans  # noqa: F401
from tests.test_plan_accounts_db import participation  # noqa: F401

SOURCE = SyntheticPaymentSource(UUID(WORKSPACE_A), uuid5(NAMESPACE_URL, REVIEWER))
RECEIPT_A1, RECEIPT_A2, RECEIPT_B1 = SOURCE.receipts(UUID(PROJECT_A))


@pytest.fixture
def trials(handoffs):
    client, dsn = handoffs
    try:
        yield client, dsn
    finally:
        client.app.dependency_overrides.pop(selected_synthetic_payment_source, None)
        with psycopg.connect(dsn) as db:
            db.execute('DELETE FROM commercial_synthetic_trial_decisions WHERE workspace_id=%s', (WORKSPACE_A,))
            db.execute('DELETE FROM commercial_synthetic_trial_proposals WHERE workspace_id=%s', (WORKSPACE_A,))


def enable(client, source=SOURCE):
    client.app.dependency_overrides[selected_synthetic_payment_source] = lambda: source


def path(plan):
    return base() + f'/market-plans/{plan}/paid-trials'


def read(client, plan, actor=VIEWER):
    return value(client.get(path(plan), headers=_h(actor)))


def propose(client, plan, opportunity, receipt, *, actor=OPERATOR, key=None, **overrides):
    body = {'account_id': opportunity['account_id'], 'opportunity_id': opportunity['id'],
            'opportunity_version': opportunity['version'], 'receipt_id': str(receipt.id),
            'action': 'verify', 'reason': 'Confirm the synthetic payment evidence.'}
    return client.post(path(plan), headers=_h(actor, key or str(uuid4())), json={**body, **overrides})


def review(client, plan, proposal, *, actor=REVIEWER, key=None, approved=True):
    return client.post(path(plan) + f'/{proposal}/decision', headers=_h(actor, key or str(uuid4())),
                       json={'approved': approved, 'reason': 'Checked the exact simulated payment receipt.'})


def test_live_runtime_has_no_payment_authority_or_paid_count(trials):
    client, dsn = trials
    plan, _, first, _, _ = fixture(client, dsn)
    assert read(client, plan) == {'mode': 'awaiting_source', 'can_propose': False, 'receipts': [], 'items': [],
                                  'offset': 0, 'limit': 20, 'total': 0, 'paid_trials': None}
    assert propose(client, plan, first, RECEIPT_A1).status_code == 403
    assert review(client, plan, uuid4()).status_code == 403
    enable(client, SyntheticPaymentSource(UUID(WORKSPACE_B), SOURCE.reviewer_id))
    assert read(client, plan)['paid_trials'] is None
    assert propose(client, plan, first, RECEIPT_A1).status_code == 403
    enable(client)
    pending = value(propose(client, plan, first, RECEIPT_A1), 201)
    key = str(uuid4())
    value(review(client, plan, pending['id'], key=key), 201)
    client.app.dependency_overrides.pop(selected_synthetic_payment_source)
    assert review(client, plan, pending['id'], key=key).status_code == 403
    assert read(client, plan)['items'] == [] and read(client, plan)['paid_trials'] is None


def test_review_serializes_trial_attribution_and_preserves_corrections(trials):
    client, dsn = trials
    direct, partner, first, second, _ = fixture(client, dsn)
    enable(client)
    assert propose(client, direct, first, RECEIPT_A1, actor=VIEWER).status_code == 403
    assert propose(client, direct, first, RECEIPT_A1, receipt_id=str(uuid4())).status_code == 422
    assert propose(client, direct, first, RECEIPT_A1, account_id=str(uuid4())).status_code == 404
    assert propose(client, direct, first, RECEIPT_A1, opportunity_version=99).status_code == 412
    key = str(uuid4())
    first_pending = value(propose(client, direct, first, RECEIPT_A1, key=key), 201)
    assert value(propose(client, direct, first, RECEIPT_A1, key=key), 201) == first_pending
    assert propose(client, direct, first, RECEIPT_A1).status_code == 409
    alternative = value(propose(client, partner, second, RECEIPT_A2), 201)
    assert first_pending['trial_id'] == alternative['trial_id'] and first_pending['receipt_id'] != alternative['receipt_id']
    assert read(client, direct)['paid_trials'] == 0
    assert not read(client, direct)['items'][0]['can_review']
    assert read(client, direct, REVIEWER)['items'][0]['can_review']
    assert review(client, direct, first_pending['id'], actor=ADMIN).status_code == 403
    assert review(client, partner, first_pending['id']).status_code == 404
    with ThreadPoolExecutor(max_workers=2) as pool:
        targets = ((direct, first_pending), (partner, alternative))
        responses = [pool.submit(review, client, plan, proposal['id']) for plan, proposal in targets]
        statuses = [response.result().status_code for response in responses]
    assert sorted(statuses) == [201, 412]
    winner = statuses.index(201)
    plan, current = targets[winner]
    opportunity = (first, second)[winner]
    other_plan = (partner, direct)[winner]
    correction_receipt = (RECEIPT_A2, RECEIPT_A1)[winner]
    assert read(client, plan)['paid_trials'] == 1 and read(client, other_plan)['paid_trials'] == 0
    assert propose(client, plan, opportunity, correction_receipt).status_code == 412
    corrected = value(propose(client, plan, opportunity, correction_receipt, supersedes_id=current['id']), 201)
    review_key = str(uuid4())
    decision = value(review(client, plan, corrected['id'], key=review_key), 201)
    assert value(review(client, plan, corrected['id'], key=review_key), 201) == decision
    assert decision['status'] == 'verified' and decision['paid_on'] == correction_receipt.paid_on.isoformat()
    assert read(client, plan)['paid_trials'] == 1
    distinct = value(propose(client, plan, opportunity, RECEIPT_B1), 201)
    value(review(client, plan, distinct['id']), 201)
    assert read(client, plan)['paid_trials'] == 2
    withdrawal = value(propose(client, plan, opportunity, correction_receipt, action='withdraw', supersedes_id=corrected['id']), 201)
    assert value(review(client, plan, withdrawal['id']), 201)['status'] == 'withdrawn'
    page = read(client, plan)
    assert page['paid_trials'] == 1 and page['total'] == 4
    assert {record['id']: record['status'] for record in page['items']} == {
        current['id']: 'superseded', corrected['id']: 'superseded', distinct['id']: 'verified', withdrawal['id']: 'withdrawn',
    }
    reopened = value(propose(client, other_plan, (second, first)[winner], correction_receipt), 201)
    assert reopened['supersedes_id'] == withdrawal['id']
    value(review(client, other_plan, reopened['id']), 201)
    assert read(client, plan)['paid_trials'] == read(client, other_plan)['paid_trials'] == 1
    with psycopg.connect(runtime_role_dsn(dsn)) as db:
        db.execute("SELECT set_config('app.workspace_id',%s,true)", (WORKSPACE_B,))
        assert db.execute('SELECT count(*) FROM commercial_synthetic_trial_proposals').fetchone() == (0,)
        assert db.execute('SELECT count(*) FROM commercial_synthetic_trial_decisions').fetchone() == (0,)


def test_downgrade_preserves_synthetic_review_history(trials, monkeypatch):
    client, dsn = trials
    direct, _, opportunity, _, _ = fixture(client, dsn)
    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option('script_location', str(SERVICE_ROOT / 'alembic'))
    with monkeypatch.context() as env:
        env.setenv('BUYEROS_DATABASE_MIGRATION_URL', dsn)
        get_settings.cache_clear()
        command.downgrade(cfg, '0076_accepted_deals')
        command.upgrade(cfg, 'head')
        enable(client)
        pending = value(propose(client, direct, opportunity, RECEIPT_A1), 201)
        value(review(client, direct, pending['id']), 201)
        with pytest.raises(RuntimeError, match='Preserve synthetic trial review history'):
            command.downgrade(cfg, '0076_accepted_deals')
        get_settings.cache_clear()
    assert read(client, direct)['paid_trials'] == 1
    with psycopg.connect(dsn) as db:
        assert db.execute("SELECT has_table_privilege('buyeros_api','commercial_synthetic_trial_proposals','UPDATE'),"
                          "has_table_privilege('buyeros_worker','commercial_synthetic_trial_decisions','SELECT')").fetchone() == (False, False)
        assert db.execute('SELECT version_num FROM alembic_version').fetchone() == ('0078_business_unit_review',)
