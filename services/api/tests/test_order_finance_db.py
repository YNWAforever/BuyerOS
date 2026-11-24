from datetime import datetime
from uuid import UUID, uuid4

import psycopg
import pytest
from pydantic import ValidationError

from buyeros_api.api.routes.order_finance import router
from buyeros_api.services.order_finance import Snapshot
from tests.conftest import runtime_role_dsn
from tests.test_buyer_review_db import PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h
from tests.test_commercial_records_db import value
from tests.test_crm_matching_db import pilot
from tests.test_project_unit_access_db import grant, member
from tools.seed_order_finance import add_observation, install, samples, simulate_outage

PATH = f'/v1/workspaces/{WORKSPACE_A}/projects/{PROJECT_A}/order-finance'


@pytest.fixture
def finance(pilot, request):
    api, dsn, unit, _, account, _ = pilot
    connection = install(dsn,WORKSPACE_A,PROJECT_A,unit,account,confirmed=getattr(request, 'param', True))
    assert api.get(PATH,headers=_h(VIEWER)).status_code == 404
    api.app.state.order_finance_projects = {(UUID(WORKSPACE_A),UUID(PROJECT_A)):(unit,connection)}
    api.app.include_router(router)
    try:
        yield api,dsn,unit,connection,account
    finally:
        with psycopg.connect(dsn) as db:
            db.execute('DROP SCHEMA ops_pilot CASCADE')


def test_monthly_finance_keeps_currencies_and_document_dates_separate(finance):
    api,_,_,_,account = finance
    result = value(api.get(PATH,headers=_h(VIEWER)))
    assert result['status'] == 'current' and result['account_id'] == str(account) and result['revision'] == 1
    assert result['period'] == {'start':'2026-11-01','end':'2026-12-01'}
    report = result['report']
    summary = value(api.get(PATH,headers=_h(VIEWER),params={'summary':True}))
    assert 'evidence' not in summary and summary['period'] == result['period']
    assert summary['report'] == {'totals':report['totals'],'confirmed_orders':2,'orders_awaiting_fulfilment':2}
    sgd,usd = report['totals']
    assert sgd == {'currency':'SGD','forecast':180000,'booked':140000,'invoiced':70000,'credited':6000,'collected':40000,'net_invoiced':64000}
    assert usd == {'currency':'USD','forecast':0,'booked':0,'invoiced':0,'credited':0,'collected':7000,'net_invoiced':0}
    order = report['orders'][0]
    assert (order['id'],order['balance_minor']) == ('PO-SG-101',24000)
    assert [(row['line'],row['unit'],row['fulfilled'],row['cancelled'],row['outstanding']) for row in order['lines']] == [
        ('10','cartons',60,0,40),('20','cases',5,5,10)]
    assert result['evidence']['credits'][0]['invoice'] == 'INV-SG-101'
    assert result['evidence']['credits'][0]['lines'] == [{'order_line':'10','amount_minor':6000}]
    october = value(api.get(PATH,headers=_h(VIEWER),params={'start':'2026-10-01','end':'2026-11-01'}))['report']
    assert october['totals'] == [{'currency':'USD','forecast':0,'booked':20000,'invoiced':12000,'credited':0,'collected':0,'net_invoiced':12000}]
    assert october['orders'][1]['balance_minor'] == 5000
    assert api.get(PATH,headers=_h(VIEWER),params={'start':'2026-11-01'}).status_code == 422
    assert api.get(PATH,headers=_h(VIEWER),params={'start':'2026-11-01','end':'2026-11-01'}).status_code == 422


def test_outage_preserves_pinned_evidence_and_revocation_hides_it(finance):
    api,dsn,unit,connection,_ = finance
    original = value(api.get(PATH,headers=_h(VIEWER)))
    simulate_outage(dsn,WORKSPACE_A,unit,connection)
    simulate_outage(dsn,WORKSPACE_A,unit,connection)
    stale = value(api.get(PATH,headers=_h(VIEWER)))
    assert stale['status'] == 'unavailable' and stale['observed_at'] != stale['confirmed_at']
    assert stale['confirmed_at'] == original['confirmed_at'] and stale['report'] == original['report']
    assert api.get(PATH,headers=_h(VIEWER),params={'revision':2}).status_code == 404
    updated = samples().model_dump(mode='json')
    updated['payments'][0]['amount_minor'] = 42000
    with psycopg.connect(dsn) as db:
        add_observation(db,WORKSPACE_A,unit,connection,3,datetime.fromisoformat('2026-11-25T10:00:00+08:00'),Snapshot.model_validate(updated))
        viewer,version = member(db,VIEWER)
        assert db.execute('SELECT count(*) FROM ops_pilot.observations').fetchone() == (3,)
    recovered = value(api.get(PATH,headers=_h(VIEWER)))
    pinned = value(api.get(PATH,headers=_h(VIEWER),params={'revision':1}))
    assert (recovered['status'],recovered['revision'],recovered['report']['orders'][0]['balance_minor']) == ('current',3,22000)
    assert pinned['revision'] == 1 and pinned['evidence'] == original['evidence']
    for wrong in (PATH.replace(PROJECT_A,str(uuid4())),PATH.replace(WORKSPACE_A,WORKSPACE_B)):
        assert api.get(wrong,headers=_h(VIEWER),params={'revision':1}).status_code == 404
    grant(api,str(unit),viewer,version,version=1,active=False)
    assert api.get(PATH,headers=_h(VIEWER),params={'revision':1}).status_code == 404
    assert value(api.get(PATH,headers=_h(REVIEWER)))['revision'] == 3
    with psycopg.connect(runtime_role_dsn(dsn)) as db:
        assert db.execute("SELECT has_table_privilege('ops_pilot.observations','INSERT')").fetchone() == (False,)
        db.execute("SELECT set_config('app.workspace_id',%s,true)",(WORKSPACE_B,))
        assert db.execute('SELECT count(*) FROM ops_pilot.observations').fetchone() == (0,)


@pytest.mark.parametrize('finance',[False],indirect=True)
def test_outage_without_confirmation_has_no_financial_values(finance):
    api,dsn,unit,connection,_ = finance
    simulate_outage(dsn,WORKSPACE_A,unit,connection)
    data = value(api.get(PATH,headers=_h(VIEWER)))
    assert data['status'] == 'unavailable' and data['confirmed_at'] is None and data['report'] is None


@pytest.mark.parametrize(('collection','field','bad','message'),[
    ('shipments','order','missing','does not match its order'),
    ('credits','lines',[{'order_line':'10','amount_minor':90000}],'credit exceeds'),
    ('payments','currency','USD','does not match its invoice'),
])
def test_invalid_source_allocations_are_rejected(collection,field,bad,message):
    facts = samples().model_dump(mode='json')
    facts[collection][0][field] = bad
    with pytest.raises(ValidationError,match=message):
        Snapshot.model_validate(facts)
