import asyncio
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.api.errors import ApiError
from buyeros_api.db.session import tenant_session
from buyeros_api.services.campaign_replies import ProviderReply, receive
from tests.conftest import runtime_role_dsn
from tests.test_buyer_review_db import ADMIN, OPERATOR, REVIEWER, VIEWER, _h
from tests.test_business_units_db import REVIEWS, create, units
from tests.test_campaign_dispatch_db import DUE, PROJECT, WS
from tests.test_commercial_records_db import value
from tests.test_email_campaigns_db import DRAFT, ROOT, campaign_library, mutate, pilot
from tests.test_project_unit_access_db import grant, member, review_assignment
from tools.campaign_dispatch_fixture import FictionalProvider, run
from tools.campaign_reply_fixture import seed_accounts
from tools.seed_campaign_pilot import enable_dispatch

INBOX = ROOT + '/reply-inbox'


@pytest.fixture
def reply_case(pilot, request):
    client, dsn, path = pilot
    with psycopg.connect(dsn) as db:
        owner = member(db, OPERATOR)[0]
        seed_accounts(db, WS, PROJECT, member(db, REVIEWER)[0], owner)
        if getattr(request, 'param', None) == 'legacy':
            db.execute("UPDATE campaign_pilot.libraries SET catalog=catalog #- '{contacts,0,account_id}' "
                       'WHERE workspace_id=%s AND project_id=%s', (WS, PROJECT))
        enable_dispatch(db, WS, PROJECT)
        connection = db.execute('SELECT connection_id FROM campaign_pilot.dispatch_config').fetchone()[0]
    try:
        draft = value(mutate(client, path, 'save', draft=DRAFT))
        review = value(mutate(client, path, 'submit', draft))
        approved = value(mutate(client, path, 'approve', review, actor=REVIEWER))
        scheduled = value(mutate(client, path, 'schedule', approved, actor=REVIEWER))
        assert asyncio.run(run(dsn, WS, PROJECT, FictionalProvider(dsn, connection), DUE)) == ['accepted','accepted']
        original = value(client.get(path, headers=_h(REVIEWER)))
        mei = original['history'][-1]['snapshot']['recipients'][0]
        delivery = next(d for d in original['deliveries'] if d['recipient_id'] == mei['id'])
        event = ProviderReply(event_id='inbound-103', request_id=delivery['request_id'], received_at=DUE,
                              sender=mei['email'], subject='Wholesale samples', body='Please send the sample quantities.')
        value(mutate(client, path, 'save', scheduled, {**DRAFT, 'subject':'Later draft'}))
        yield client, dsn, connection, event, mei, str(owner), path
    finally:
        with psycopg.connect(dsn) as db:
            for table in ('campaign_pilot.reply_assignments','commercial_opportunities','commercial_prospect_links','commercial_accounts'):
                db.execute(f'DELETE FROM {table} WHERE workspace_id=%s', (WS,))


def ingest(dsn, connection, event, *, workspace=WS, project=PROJECT):
    async def record():
        engine = create_async_engine(runtime_role_dsn(dsn).replace('postgresql://','postgresql+psycopg://',1))
        try:
            async with tenant_session(engine, workspace) as session:
                return str(await receive(session, workspace, project, connection, event))
        finally:
            await engine.dispose()
    return asyncio.run(record())


def test_replayed_reply_preserves_original_and_one_sales_handoff(reply_case):
    api, dsn, connection, event, mei, owner, campaign = reply_case
    with ThreadPoolExecutor(max_workers=2) as pool:
        ids = list(pool.map(lambda _: ingest(dsn, connection, event), range(2)))
    assert ids[0] == ids[1]
    url = INBOX + '/' + ids[0]
    read = lambda who=OPERATOR: value(api.get(url, headers=_h(who)))
    original = read()
    assert original['request_id'] == str(event.request_id) and original['source_account_id'] == mei['account_id']
    assert original['campaign_id'] == campaign.rsplit('/',1)[1] and original['revision'] == 1
    assert original['original']['body'] == 'Hello Mei, may we send details?' and original['original']['subject'] == 'Samples for Harbour Foods'
    assert value(api.get(INBOX, headers=_h(VIEWER)))['items'][0]['id'] == ids[0]
    options = value(api.get(url + '/options', headers=_h(REVIEWER)))
    [opportunity] = options['opportunities']
    assert [i['id'] for i in options['accounts']] == [mei['account_id']]
    command = dict(owner_id=owner, account_id=mei['account_id'], opportunity_id=opportunity['id'])
    assign = lambda who, cmd: api.put(url+'/assignment', headers=_h(who), json=cmd)
    assert assign(VIEWER, command).status_code == 403
    with psycopg.connect(dsn) as db:
        other = db.execute('SELECT id,account_id FROM commercial_opportunities WHERE id<>%s', (opportunity['id'],)).fetchone()
        viewer = member(db, VIEWER)[0]
    for diff, status in [({'account_id':str(other[1])},422),({'opportunity_id':str(other[0])},404),({'owner_id':str(viewer)},422)]:
        assert assign(REVIEWER, {**command, **diff}).status_code == status
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert all(r.status_code == 200 for r in pool.map(lambda _:assign(REVIEWER, command), range(2)))
    assert assign(REVIEWER, {**command, 'opportunity_id':None}).status_code == 409
    assert value(api.get(INBOX+'?mine=true', headers=_h(ADMIN)))['items'] == []
    assert len(value(api.get(INBOX+'?mine=true', headers=_h(OPERATOR)))['items']) == 1
    assert api.put(url+'/acceptance', headers=_h(ADMIN)).status_code == 403
    assert api.put(url+'/acceptance', headers=_h(OPERATOR)).status_code == 200
    accepted = read()
    assert accepted['accepted_by'] == accepted['owner_user_id'] and accepted['accepted_by'] != accepted['assigned_by']
    assert accepted['opportunity_id'] == opportunity['id'] and accepted['account_id'] == mei['account_id']
    assert api.put(url+'/acceptance', headers=_h(OPERATOR)).status_code == 200 and read()['accepted_at'] == accepted['accepted_at']
    assert ingest(dsn, connection, event) == ids[0]
    with psycopg.connect(dsn) as db:
        for table in ('campaign_pilot.replies', 'campaign_pilot.reply_assignments'):
            assert db.execute(f'SELECT count(*) FROM {table}').fetchone() == (1,)
        assert db.execute('SELECT count(*) FROM outcome_events').fetchone() == (0,)
        assert db.execute('SELECT stage FROM commercial_opportunities WHERE id=%s', (opportunity['id'],)).fetchone() == ('discovery',)


@pytest.mark.parametrize('reply_case', ['legacy'], indirect=True)
def test_older_delivery_requires_an_explicit_project_account(reply_case):
    api, dsn, connection, event, _, owner, _ = reply_case
    url = INBOX + '/' + ingest(dsn, connection, event)
    original = value(api.get(url, headers=_h(REVIEWER)))
    assert original['source_account_id'] is None and original['account_id'] is None
    options = value(api.get(url+'/options', headers=_h(REVIEWER)))
    assert len(options['accounts']) == 2 and options['opportunities'] == []
    account = next(row['id'] for row in options['accounts'] if row['name'] == 'Harbour Foods')
    assert api.put(url+'/assignment', headers=_h(REVIEWER), json={'owner_id':owner}).status_code == 422
    assert api.put(url+'/assignment', headers=_h(REVIEWER), json={'owner_id':owner, 'account_id':account}).status_code == 200
    assigned = value(api.get(url, headers=_h(OPERATOR)))
    assert assigned['mine'] and assigned['account_id'] == account and assigned['opportunity_id'] is None


def test_event_collision_and_foreign_original_reference(reply_case):
    _, dsn, connection, event, _, _, _ = reply_case
    first = ingest(dsn, connection, event)
    with pytest.raises(ApiError, match='different reply'):
        ingest(dsn, connection, event.model_copy(update={'body':'Changed reply'}))
    for ws, project, conn, request in [(uuid4(),PROJECT,connection,event.request_id),(WS,uuid4(),connection,event.request_id),
                                       (WS,PROJECT,uuid4(),event.request_id),(WS,PROJECT,connection,uuid4())]:
        with pytest.raises(ApiError, match='original message'):
            ingest(dsn, conn, event.model_copy(update={'request_id':request}), workspace=ws, project=project)
    assert ingest(dsn, connection, event.model_copy(update={'event_id':'another-reply'})) != first
    api = reply_case[0]
    scope = {'start':'2026-12-02','end':'2026-12-03'}
    report = value(api.get(ROOT+'/overview', headers=_h(VIEWER), params=scope))
    assert report['period'] == scope and report['zone'] == 'Asia/Singapore'
    assert (report['scheduled'], report['accepted'], report['replied']) == (2, 2, 1)
    assert report['pending'] == report['awaiting_receipt'] == report['suppressed'] == 0
    earlier = value(api.get(ROOT+'/overview', headers=_h(VIEWER), params={'start':'2026-12-01','end':'2026-12-02'}))
    assert earlier['scheduled'] == 0
    assert api.get(ROOT+'/overview', headers=_h(VIEWER), params={'end':'2026-12-02'}).status_code == 422


def test_revoked_owner_cannot_receive_or_open_handoff(reply_case, units):
    api, dsn, connection, event, mei, owner, _ = reply_case
    url = INBOX + '/' + ingest(dsn, connection, event)
    unit = value(create(api, 'Campaign sales'), 201)['id']
    with psycopg.connect(dsn) as db:
        for who in (OPERATOR, REVIEWER):
            membership, version = member(db, who)
            grant(api, unit, membership, version)
        _, version = member(db, OPERATOR)
    review_assignment(api, REVIEWS, unit)
    grant(api, unit, owner, version, version=1, active=False)
    assert api.get(url, headers=_h(OPERATOR)).status_code == 404
    assert api.get(ROOT+'/overview', headers=_h(OPERATOR)).status_code == 404
    assert api.put(url+'/assignment', headers=_h(REVIEWER), json={'owner_id':owner, 'account_id':mei['account_id']}).status_code == 422
    assert owner not in [m['id'] for m in value(api.get(url+'/options', headers=_h(REVIEWER)))['owners']]
