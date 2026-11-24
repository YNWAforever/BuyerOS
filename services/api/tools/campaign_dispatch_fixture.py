"""Run one due batch or pause/resume simulated dispatch on the owned campaign fixture.

BUYEROS_TEST_DATABASE_URL selects the disposable loopback database.
python -m tools.campaign_dispatch_fixture {run,pause,resume} WORKSPACE_UUID PROJECT_UUID
"""
import argparse
import asyncio
import json
import os
import sys
from datetime import datetime, timezone
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.providers.delivery import DeliveryStatusResult
from buyeros_api.services.campaign_dispatch import process_due
from tests.conftest import _require_disposable_test_dsn, runtime_role_dsn


class FictionalProvider:
    def __init__(self, dsn, connection_id, *, delay_ack=False):
        _require_disposable_test_dsn(dsn)
        self.dsn = dsn
        self.connection_id = connection_id
        self.delay_ack = delay_ack

    @staticmethod
    def receipt(request_id):
        return DeliveryStatusResult('accepted', str(request_id), f'accepted-{request_id}')

    async def lookup(self, request_id):
        async with await psycopg.AsyncConnection.connect(self.dsn) as db:
            cursor = await db.execute('SELECT 1 FROM campaign_pilot.fake_provider_messages '
                                      'WHERE connection_id=%s AND request_id=%s', (self.connection_id, request_id))
            return self.receipt(request_id) if await cursor.fetchone() else None

    async def submit(self, request_id, message):
        async with await psycopg.AsyncConnection.connect(self.dsn) as db:
            await db.execute('INSERT INTO campaign_pilot.fake_provider_messages VALUES (%s,%s,%s) '
                             'ON CONFLICT (connection_id,request_id) DO NOTHING', (self.connection_id, request_id, Jsonb(message)))
            saved = await db.execute('SELECT message FROM campaign_pilot.fake_provider_messages '
                                     'WHERE connection_id=%s AND request_id=%s', (self.connection_id, request_id))
            if (await saved.fetchone())[0] != message:
                raise ValueError('Original request differs from the stored fictional message')
        return None if self.delay_ack else self.receipt(request_id)


async def run(dsn, workspace, project, provider, now):
    runtime = runtime_role_dsn(dsn)
    if runtime == dsn:
        raise ValueError('Expected the owned fixture and its separate API database role')
    engine = create_async_engine(runtime.replace('postgresql://', 'postgresql+psycopg://', 1))
    try:
        return await process_due(engine, provider, workspace, project, now)
    finally:
        await engine.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('run','pause','resume'))
    parser.add_argument('workspace', type=UUID)
    parser.add_argument('project', type=UUID)
    args = parser.parse_args()
    dsn = os.environ['BUYEROS_TEST_DATABASE_URL']
    _require_disposable_test_dsn(dsn)
    with psycopg.connect(dsn) as db:
        target = (args.workspace, args.project)
        connection = db.execute('SELECT connection_id FROM campaign_pilot.dispatch_config '
                                'WHERE workspace_id=%s AND project_id=%s', target).fetchone()
        if not connection:
            parser.error('Project has no fictional dispatch connection')
        if args.action != 'run':
            paused = args.action == 'pause'
            db.execute('UPDATE campaign_pilot.dispatch_config SET paused=%s WHERE workspace_id=%s AND project_id=%s',
                       (paused, *target))
            print(json.dumps({'paused': paused}))
            return
    if sys.platform == 'win32':
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    provider = FictionalProvider(dsn, connection[0])
    print(json.dumps(asyncio.run(run(dsn, *target, provider, datetime.now(timezone.utc)))))


if __name__ == '__main__':
    main()
