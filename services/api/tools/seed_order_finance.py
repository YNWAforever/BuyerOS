"""Fictional source documents and outage observations for the owned fixture."""
from datetime import datetime
from pathlib import Path
from uuid import UUID, uuid5

import psycopg
from psycopg.types.json import Jsonb

from buyeros_api.services.order_finance import DOCUMENT_KINDS, Snapshot
from tests.conftest import _require_disposable_test_dsn

CONFIRMED_AT = datetime.fromisoformat('2026-11-24T10:00:00+08:00')
OUTAGE_AT = datetime.fromisoformat('2026-11-25T09:00:00+08:00')


def samples():
    def doc(external_id, day, **fields):
        return dict(external_id=external_id, date=day, source_at=f'{day}T08:30:00+08:00', **fields)

    return Snapshot.model_validate(dict(business_date='2026-11-24',
        orders=[doc('PO-SG-101','2026-11-04',currency='SGD',lines=[
            dict(line='10',sku='CARTON-A',unit='cartons',ordered=100,booked_minor=100000),
            dict(line='20',sku='CASE-B',unit='cases',ordered=20,cancelled=5,booked_minor=40000)]),
            doc('PO-US-202','2026-10-14',currency='USD',lines=[
                dict(line='10',sku='CASE-C',unit='cases',ordered=10,booked_minor=20000)])],
        shipments=[doc('SHIP-101','2026-11-07',order='PO-SG-101',lines=[
            dict(order_line='10',quantity=60),dict(order_line='20',quantity=5)])],
        invoices=[doc('INV-SG-101','2026-11-08',order='PO-SG-101',currency='SGD',lines=[
            dict(order_line='10',amount_minor=60000),dict(order_line='20',amount_minor=10000)]),
            doc('INV-US-202','2026-10-20',order='PO-US-202',currency='USD',lines=[dict(order_line='10',amount_minor=12000)])],
        credits=[doc('CN-SG-101','2026-11-10',order='PO-SG-101',invoice='INV-SG-101',currency='SGD',lines=[
            dict(order_line='10',amount_minor=6000)])],
        payments=[doc('PAY-SG-101','2026-11-15',invoice='INV-SG-101',currency='SGD',amount_minor=40000),
                  doc('PAY-US-202','2026-11-22',invoice='INV-US-202',currency='USD',amount_minor=7000)],
        forecasts=[doc('FC-SG-101','2026-11-29',currency='SGD',amount_minor=180000) |
                   {'source_at':'2026-11-24T09:30:00+08:00'}]))


def add_observation(db, workspace, unit, connection, revision, observed_at, facts):
    if facts and (facts.business_date > observed_at.date() or any(doc.source_at > observed_at
            for kind in DOCUMENT_KINDS for doc in getattr(facts, kind))):
        raise ValueError('Source evidence cannot post after confirmation')
    db.execute('INSERT INTO ops_pilot.observations VALUES(%s,%s,%s,%s,%s,%s)',
               (workspace,unit,connection,revision,observed_at,Jsonb(facts.model_dump(mode='json')) if facts else None))


def install(dsn, workspace, project, unit, account, *, confirmed=True):
    _require_disposable_test_dsn(dsn)
    connection = uuid5(UUID(str(project)), 'fictional-order-finance-feed')
    with psycopg.connect(dsn) as db:
        db.execute(Path(__file__).with_name('order_finance_pilot.sql').read_text(encoding='utf-8'))
        db.execute("INSERT INTO ops_pilot.feeds VALUES(%s,%s,%s,%s,%s,'Fictional ERP and finance')",
                   (workspace,project,unit,connection,account))
        if confirmed:
            add_observation(db,workspace,unit,connection,1,CONFIRMED_AT,samples())
    return connection


def simulate_outage(dsn, workspace, unit, connection):
    _require_disposable_test_dsn(dsn)
    with psycopg.connect(dsn) as db:
        db.execute('INSERT INTO ops_pilot.observations VALUES(%s,%s,%s,2,%s,NULL) ON CONFLICT DO NOTHING',
                   (workspace,unit,connection,OUTAGE_AT))
