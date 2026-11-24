import asyncio
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import psycopg
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.services.crm_handoffs import process
from tests.conftest import runtime_role_dsn
from tests.test_buyer_review_db import OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, _h
from tests.test_commercial_records_db import base, value
from tests.test_crm_matching_db import pilot, read, review
from tests.test_project_unit_access_db import grant, member
from tools.crm_connector_fixture import FictionalCrm


def new_opportunity(pilot, name='Sample order'):
    api, dsn, _, _, account, match_url = pilot
    with psycopg.connect(dsn) as db:
        owner = str(member(db, OPERATOR)[0])
    body = {'name':name, 'offer':'Wholesale samples', 'currency':'SGD', 'stage':'proposal',
            'owner_membership_id':owner, 'next_action':'Confirm shipping lead time'}
    opportunity_url = f'{base()}/accounts/{account}/opportunities'
    source = value(api.post(opportunity_url, headers=_h(OPERATOR,str(uuid4())), json=body), 201)
    return source['id'], f'{match_url}/opportunities/{source["id"]}/handoff', f'{opportunity_url}/{source["id"]}', body


def approve(api, url, prepared, *, link_id=None, actor=REVIEWER, key=None):
    return api.post(url, headers=_h(actor,key or str(uuid4())), json={'digest':prepared['digest'], 'link_id':link_id})


def advance(pilot, opportunity, handoff, *, delay=True):
    _, dsn, unit, connection, account, _ = pilot
    async def tick():
        workspace = UUID(WORKSPACE_A)
        engine = create_async_engine(runtime_role_dsn(dsn).replace('postgresql://','postgresql+psycopg://',1))
        try:
            connector = FictionalCrm(dsn, workspace, unit, connection, delay_ack=delay)
            return await process(engine, connector, {'ws':workspace,'project':UUID(PROJECT_A), 'unit':unit,
                'connection':connection,'account':account,'opportunity':UUID(opportunity)}, UUID(handoff['request_id']))
        finally:
            await engine.dispose()
    return asyncio.run(tick())


def test_reconcile_committed_deal_with_original_request_even_after_access_revocation(pilot):
    api, dsn, unit, _, _, match_url = pilot
    opportunity, url, canonical_url, body = new_opportunity(pilot)
    assert read(api, url)['comparison'] is None
    value(review(api, match_url, read(api, match_url), 'sg-103'), 201)
    prepared = read(api, url)
    assert prepared['comparison']['opportunity_version'] == 1
    assert prepared['comparison']['company']['external_id'] == 'sg-103'
    assert [f['field'] for f in prepared['comparison']['fields'] if f['send']] == ['name','offer','currency']
    assert approve(api,url,prepared,actor=OPERATOR).status_code == 403
    assert approve(api,url,prepared,actor=VIEWER).status_code == 403
    key = str(uuid4())
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, duplicate = [value(r,201) for r in pool.map(lambda _:approve(api,url,prepared,key=key), range(2))]
    assert first == duplicate and first['state'] == 'queued'
    assert value(approve(api,url,prepared),201)['request_id'] == first['request_id']
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM crm_pilot.fake_receipts').fetchone() == (0,)
        reviewer, version = member(db, REVIEWER)
    assert advance(pilot,opportunity,first) == 'unknown'
    assert read(api,url)['handoff']['state'] == 'unknown'
    value(api.put(canonical_url, headers=_h(OPERATOR,str(uuid4()),**{'If-Match':'"1"'}), json={**body,'name':'Later edit'}))
    grant(api,str(unit),reviewer,version,version=1,active=False)
    assert api.get(url,headers=_h(REVIEWER)).status_code == 404
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(lambda _:advance(pilot,opportunity,first), range(2))) == ['accepted','accepted']
    final = read(api,url)['handoff']
    assert final['request_id'] == first['request_id'] and final['preview']['opportunity_version'] == 1
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM crm_pilot.fake_receipts').fetchone() == (1,)
        assert db.execute('SELECT count(*) FROM crm_pilot.fake_deals').fetchone() == (2,)
        assert db.execute('SELECT fields FROM crm_pilot.fake_deals WHERE external_id=%s',(final['remote_deal_id'],)).fetchone()[0] == {
            'name':'Sample order','offer':'Wholesale samples','currency':'SGD'}


def test_link_preserves_remote_fields_and_stale_source_never_submits(pilot):
    api, dsn, _, _, _, match_url = pilot
    value(review(api, match_url, read(api, match_url), 'sg-103'), 201)
    opportunity, url, canonical_url, body = new_opportunity(pilot)
    data = value(api.get(url, headers=_h(VIEWER), params={'link_id':'existing-sg'}))
    assert data['comparison']['action'] == 'link' and not any(row['send'] for row in data['comparison']['fields'])
    stage = next(row for row in data['comparison']['fields'] if row['field'] == 'stage')
    assert stage == {'field':'stage','local':'proposal','remote':'Qualification','owner':'crm','send':False}
    assert api.get(url, headers=_h(VIEWER), params={'link_id':'another-company'}).status_code == 404
    assert approve(api,url,data).status_code == 412
    pending = value(approve(api,url,data,link_id='existing-sg'),201)
    value(api.put(canonical_url,headers=_h(OPERATOR,str(uuid4()),**{'If-Match':'"1"'}),json={**body,'name':'Updated offer'}))
    assert advance(pilot,opportunity,pending) == 'superseded'
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM crm_pilot.fake_receipts').fetchone() == (0,)
    assert approve(api,url,data,link_id='existing-sg').status_code == 412
    refreshed = value(api.get(url, headers=_h(VIEWER), params={'link_id':'existing-sg'}))
    linked = value(approve(api,url,refreshed,link_id='existing-sg'),201)
    assert linked['request_id'] != pending['request_id'] and advance(pilot,opportunity,linked,delay=False) == 'accepted'
    assert read(api,url)['handoff']['remote_deal_id'] == 'existing-sg'
    _, second_url, _, _ = new_opportunity(pilot,'Second opportunity')
    same = value(api.get(second_url, headers=_h(VIEWER), params={'link_id':'existing-sg'}))
    assert approve(api,second_url,same,link_id='existing-sg').status_code == 409
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM crm_pilot.fake_deals').fetchone() == (1,)
        assert db.execute("SELECT fields->>'stage' FROM crm_pilot.fake_deals").fetchone() == ('Qualification',)


def test_pause_blocks_new_crm_submission_and_keeps_old_receipt_readable(pilot):
    api, dsn, _, _, _, match_url = pilot
    value(review(api, match_url, read(api, match_url), 'sg-103'), 201)
    sent, sent_url, _, _ = new_opportunity(pilot, 'In-flight deal')
    queued, queued_url, _, _ = new_opportunity(pilot, 'Queued deal')
    first = value(approve(api,sent_url,read(api,sent_url)),201)
    second = value(approve(api,queued_url,read(api,queued_url)),201)
    assert advance(pilot,sent,first) == 'unknown'
    with psycopg.connect(dsn) as db:
        db.execute('UPDATE crm_pilot.connections SET paused=true')
    assert advance(pilot,sent,first) == 'accepted'
    assert advance(pilot,sent,first) == 'accepted'
    assert advance(pilot,queued,second) == 'paused'
    assert read(api,sent_url)['handoff']['request_id'] == first['request_id']
    assert read(api,queued_url)['handoff']['state'] == 'queued'
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT request_id FROM crm_pilot.fake_receipts').fetchall() == [(UUID(first['request_id']),)]


def test_revoked_review_blocks_first_submission(pilot):
    api, dsn, unit, _, _, match_url = pilot
    opportunity, url, _, _ = new_opportunity(pilot)
    value(review(api, match_url, read(api, match_url), 'sg-103'), 201)
    pending = value(approve(api,url,read(api,url)),201)
    with psycopg.connect(dsn) as db:
        reviewer, version = member(db, REVIEWER)
    grant(api,str(unit),reviewer,version,version=1,active=False)
    assert advance(pilot,opportunity,pending) == 'superseded'
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM crm_pilot.fake_receipts').fetchone() == (0,)
