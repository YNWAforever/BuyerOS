import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import psycopg
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.db.session import tenant_session
from buyeros_api.services.campaign_dispatch import record_receipt
from tests.conftest import runtime_role_dsn
from tests.test_buyer_review_db import PROJECT_A, REVIEWER, WORKSPACE_A, _h
from tests.test_business_units_db import REVIEWS, create, units
from tests.test_project_unit_access_db import grant, member, review_assignment
from tests.test_commercial_records_db import value
from tests.test_email_campaigns_db import DRAFT, ROOT, campaign_library, mutate, pilot
from tools.campaign_dispatch_fixture import FictionalProvider, run
from tools.seed_campaign_pilot import enable_dispatch

WS, PROJECT = UUID(WORKSPACE_A), UUID(PROJECT_A)
DUE = datetime(2026, 12, 2, 1, 30, tzinfo=timezone.utc)


class ObservedProvider(FictionalProvider):
    def __init__(self, dsn, connection):
        super().__init__(dsn, connection, delay_ack=True)
        self.submissions = []
        self.lookups = []

    async def lookup(self, request_id):
        self.lookups.append(request_id)
        return await super().lookup(request_id)

    async def submit(self, request_id, message):
        self.submissions.append(request_id)
        return await super().submit(request_id, message)


@pytest.fixture
def simulation(pilot):
    client, dsn, path = pilot
    with psycopg.connect(dsn) as db:
        enable_dispatch(db, WS, PROJECT)
        connection = db.execute('SELECT connection_id FROM campaign_pilot.dispatch_config').fetchone()[0]
    provider = ObservedProvider(dsn, connection)
    draft = value(mutate(client, path, 'save', draft=DRAFT))
    submitted = value(mutate(client, path, 'submit', draft))
    approved = value(mutate(client, path, 'approve', submitted, actor=REVIEWER))
    assert mutate(client, path, 'schedule', approved).status_code == 403
    key = str(uuid4())
    scheduled = value(mutate(client, path, 'schedule', approved, actor=REVIEWER, key=key))
    assert value(mutate(client, path, 'schedule', approved, actor=REVIEWER, key=key)) == scheduled
    assert scheduled['revision'] == approved['revision'] and scheduled['digest'] == approved['digest']
    assert mutate(client, path, 'schedule', approved, actor=REVIEWER).status_code == 412
    return client, dsn, path, provider, scheduled


def test_opt_in_required(pilot):
    client, _, path = pilot
    assert value(client.get(ROOT, headers=_h(REVIEWER)))['simulated_dispatch'] is False
    draft = value(mutate(client, path, 'save', draft=DRAFT))
    submitted = value(mutate(client, path, 'submit', draft))
    approved = value(mutate(client, path, 'approve', submitted, actor=REVIEWER))
    assert mutate(client, path, 'schedule', approved, actor=REVIEWER).json()['code'] == 'SENDER_UNAVAILABLE'


def test_unsubscribe_then_reconcile_original_request_and_duplicate_receipt(simulation):
    client, dsn, path, provider, scheduled = simulation
    def tick(now=DUE):
        return asyncio.run(run(dsn, WS, PROJECT, provider, now))
    assert tick(DUE - timedelta(microseconds=1)) == []
    with psycopg.connect(dsn) as db:
        db.execute('UPDATE campaign_pilot.dispatch_config SET paused=true')
        db.execute("UPDATE campaign_pilot.libraries SET catalog=jsonb_set(catalog,'{contacts,0,unsubscribed}','true')")
    assert tick() == ['paused','paused'] and not provider.submissions
    with psycopg.connect(dsn) as db:
        db.execute('UPDATE campaign_pilot.dispatch_config SET paused=false')
    assert sorted(tick()) == ['suppressed','unknown']
    original, = provider.submissions
    with psycopg.connect(dsn) as db:
        db.execute('UPDATE campaign_pilot.dispatch_config SET paused=true')
    # Revoking the revision cannot erase a message the provider already accepted.
    value(mutate(client, path, 'return', scheduled))
    assert tick() == ['accepted'] and tick() == []
    assert provider.lookups[-1] == original and provider.submissions == [original]
    detail = value(client.get(path, headers=_h(REVIEWER)))
    accepted, = [d for d in detail['deliveries'] if d['state'] == 'accepted']
    suppressed, = [d for d in detail['deliveries'] if d['state'] == 'suppressed']
    assert accepted['request_id'] == str(original) and accepted['event_id'] == 'accepted-' + str(original)
    assert suppressed['reason'] == 'unsubscribed' and suppressed['event_id'] is None
    async def replay():
        engine = create_async_engine(runtime_role_dsn(dsn).replace('postgresql://','postgresql+psycopg://',1))
        try:
            async with tenant_session(engine, WS) as session:
                row = (await session.execute(text('SELECT * FROM campaign_pilot.deliveries WHERE request_id=:id'), {'id':original})).mappings().one()
                await record_receipt(session, row, provider.connection_id, provider.receipt(original))
                with pytest.raises(ValueError):
                    await record_receipt(session, row, uuid4(), provider.receipt(original))
        finally:
            await engine.dispose()
    asyncio.run(replay())
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM campaign_pilot.receipts').fetchone() == (1,)
        [(message,)] = db.execute('SELECT message FROM campaign_pilot.fake_provider_messages').fetchall()
        assert message == {'from':'pilot@example.test','to':'ravi@example.test','subject':'Samples for Straits Trading',
                           'body':'Hello Ravi, may we send details?'}


@pytest.mark.parametrize('change,reason', [('edit','revision_changed'),('role','authorization_revoked'),
    ('purpose','purpose_changed'),('bounce','hard_bounce'),('consent','permission_unknown'),
    ('sender','sender_changed'),('archive','authorization_revoked')])
def test_changed_authority_or_recipient_prevents_dispatch(simulation, change, reason):
    client, dsn, path, provider, scheduled = simulation
    if change == 'edit':
        value(mutate(client, path, 'save', scheduled, {**DRAFT, 'subject':'Requires another review'}))
    with psycopg.connect(dsn) as db:
        if change == 'role':
            db.execute("UPDATE memberships SET roles=ARRAY['viewer'] WHERE user_id IN "
                       "(SELECT actor_id FROM campaign_pilot.history WHERE state='approved')")
        if change == 'archive':
            db.execute("UPDATE projects SET status='archived' WHERE workspace_id=%s AND id=%s", (WS, PROJECT))
        changes = {'purpose': ('purpose','"other"'), 'bounce': ('hard_bounce','true'), 'consent': ('consent','"unknown"')}
        if change in changes:
            field, new = changes[change]
            for index in ('0','1'):
                db.execute('UPDATE campaign_pilot.libraries SET catalog=jsonb_set(catalog,%s,%s::jsonb)',
                           (['contacts',index,field],new))
        if change == 'sender':
            db.execute("UPDATE campaign_pilot.libraries SET catalog=jsonb_set(catalog,'{senders,0,version}','2')")
    assert asyncio.run(run(dsn, WS, PROJECT, provider, DUE)) == ['suppressed','suppressed']
    assert not provider.submissions
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT DISTINCT reason FROM campaign_pilot.deliveries').fetchall() == [(reason,)]


def test_revoked_unit_grant_blocks_worker_after_scheduling(simulation, units):
    client, dsn, path, provider, _ = simulation
    with psycopg.connect(dsn) as db:
        reviewer, version = member(db, REVIEWER)
    unit = value(create(client, 'Campaign review'), 201)['id']
    grant(client, unit, reviewer, version)
    review_assignment(client, REVIEWS, unit)
    assert client.get(path, headers=_h(REVIEWER)).status_code == 200
    grant(client, unit, reviewer, version, version=1, active=False)
    assert client.get(path, headers=_h(REVIEWER)).status_code == 404
    assert asyncio.run(run(dsn, WS, PROJECT, provider, DUE)) == ['suppressed','suppressed']
    assert not provider.submissions
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT DISTINCT reason FROM campaign_pilot.deliveries').fetchall() == [('authorization_revoked',)]


def test_crash_after_provider_commit_and_competing_workers(simulation):
    _, dsn, _, provider, _ = simulation
    submit = provider.submit
    async def interrupted(request_id, message):
        await submit(request_id, message)
        raise RuntimeError('process stopped after provider acceptance')
    provider.submit = interrupted
    with pytest.raises(RuntimeError, match='process stopped'):
        asyncio.run(run(dsn, WS, PROJECT, provider, DUE))
    provider.submit = submit
    provider.delay_ack = False
    def tick(_):
        return asyncio.run(run(dsn, WS, PROJECT, provider, DUE))
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(tick, range(2)))
    assert len(set(provider.submissions)) == len(provider.submissions) == 2
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM campaign_pilot.receipts').fetchone() == (2,)
        assert db.execute('SELECT count(*) FROM campaign_pilot.fake_provider_messages').fetchone() == (2,)
