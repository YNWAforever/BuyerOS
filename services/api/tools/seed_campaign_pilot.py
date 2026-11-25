"""Install a sender, two saved audiences and reusable templates on an owned fixture."""
from uuid import UUID, uuid5

import psycopg
from psycopg.types.json import Jsonb

from tests.conftest import _require_disposable_test_dsn
from tools.pilot_schema import install_schema


def install(dsn, workspace_id, project_id, *, simulated_dispatch=False):
    _require_disposable_test_dsn(dsn)
    contacts = []
    for name, company, consent, unsubscribed, bounced in (
        ('Mei', 'Harbour Foods', 'permitted', False, False),
        ('Ravi', 'Straits Trading', 'permitted', False, False),
        ('Lin', 'North Quay', 'permitted', True, False),
        ('Ada', 'Canal Foods', 'unknown', False, False),
        ('Sam', 'West Port', 'permitted', False, True),
    ):
        contacts.append(dict(id=str(uuid5(UUID(str(project_id)), name)), version=1, name=name, company=company,
                             email=f'{name.lower()}@example.test', consent=consent,
                             purpose='wholesale_intro', unsubscribed=unsubscribed, hard_bounce=bounced))
    catalog = dict(contacts=contacts, senders=[dict(id='pilot', version=1, name='Pilot team', email='pilot@example.test')],
        audiences=[dict(id='shortlist', version=1, name='Review shortlist', contacts=[c['id'] for c in contacts]),
                   dict(id='direct', version=1, name='Direct buyers', contacts=[contacts[0]['id']])],
        templates=[dict(id='intro', version=1, name='Introduction', subject='Introduction for {{company}}',
                        body='Hello {{name}},\n\nWould you like to review our wholesale offer?'),
                   dict(id='followup', version=1, name='Follow-up', subject='Following up', body='Hello {{name}},\n\nMay we follow up?')])
    with psycopg.connect(dsn) as db:
        install_schema(db, 'campaign_pilot', 'campaign_pilot.sql', 'campaign_pilot_fixture.sql')
        db.execute('INSERT INTO campaign_pilot.libraries VALUES (%s,%s,%s)', (workspace_id, project_id, Jsonb(catalog)))
        if simulated_dispatch:
            enable_dispatch(db, workspace_id, project_id)


def enable_dispatch(db, workspace_id, project_id):
    connection = uuid5(UUID(str(project_id)), 'fictional-email-provider')
    db.execute("INSERT INTO campaign_pilot.dispatch_config(workspace_id,project_id,connection_id,sender,purpose,paused) "
               "SELECT workspace_id,project_id,%s,catalog->'senders'->0,'wholesale_intro',false "
               "FROM campaign_pilot.libraries WHERE workspace_id=%s AND project_id=%s",
               (connection, workspace_id, project_id))
