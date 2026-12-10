"""Independent fictional CRM storage for review and lost-acknowledgement tests."""
import psycopg
from psycopg.types.json import Jsonb

from tests.conftest import _require_disposable_test_dsn


class FictionalCrm:
    def __init__(self, dsn, workspace, unit, connection, *, delay_ack=False):
        _require_disposable_test_dsn(dsn)
        self.dsn = dsn
        self.scope = (workspace, unit, connection)
        self.delay_ack = delay_ack

    async def lookup(self, request_id, digest):
        async with await psycopg.AsyncConnection.connect(self.dsn) as db:
            cursor = await db.execute('SELECT deal_id,digest FROM crm_pilot.fake_receipts '
                'WHERE (workspace_id,unit_id,connection_id,request_id)=(%s,%s,%s,%s)', (*self.scope, request_id))
            receipt = await cursor.fetchone()
        if receipt and receipt[1] != digest:
            raise ValueError('Fictional CRM receipt refers to a different approved comparison')
        return receipt[0] if receipt else None

    async def submit(self, request_id, digest, preview):
        company = preview['company']['external_id']
        async with await psycopg.AsyncConnection.connect(self.dsn) as db:
            if preview['action'] == 'link':
                target = preview['deal']
                deal_id = target['external_id']
                cursor = await db.execute('SELECT company_external_id,fields FROM crm_pilot.fake_deals '
                    'WHERE (workspace_id,unit_id,connection_id,external_id)=(%s,%s,%s,%s) FOR SHARE', (*self.scope, deal_id))
                saved = await cursor.fetchone()
                remote = {row['field']: row['remote'] for row in preview['fields']}
                if saved != (company, remote):
                    return 'conflict', None
            else:
                deal_id = f'fixture-deal-{request_id}'
                fields = {row['field']: row['local'] for row in preview['fields'] if row['send']}
                await db.execute('INSERT INTO crm_pilot.fake_deals VALUES (%s,%s,%s,%s,%s,%s)',
                    (*self.scope, deal_id, company, Jsonb(fields)))
            cursor = await db.execute('INSERT INTO crm_pilot.fake_receipts VALUES (%s,%s,%s,%s,%s,%s) '
                'ON CONFLICT (workspace_id,unit_id,connection_id,deal_id) DO NOTHING RETURNING deal_id',
                (*self.scope, request_id, deal_id, digest))
            if not await cursor.fetchone():
                return 'conflict', None
        return ('unknown', None) if self.delay_ack else ('accepted', deal_id)
