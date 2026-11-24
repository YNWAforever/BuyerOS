from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import psycopg
import pytest

from buyeros_api.api.errors import ApiError
from buyeros_api.api.routes.email_campaigns import router
from buyeros_api.services.email_campaigns import EmailDraft, resolve_instant
from tests.test_buyer_review_db import OPERATOR, PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, _h
from tests.test_commercial_records_db import value
from tests.lead_fixtures import ACTORS, headers, lead_api, lead_case
from tests.test_lead_preparation_db import create_preparation, ready_preparation, review_preparation
from tools.seed_campaign_pilot import install

ROOT = f'/v1/workspaces/{WORKSPACE_A}/projects/{PROJECT_A}/email-campaigns'
DRAFT = dict(audience='shortlist', sender='pilot', template='intro', subject='Samples for {{company}}',
             body='Hello {{name}}, may we send details?', local_time='2026-12-02T09:30', zone='Asia/Singapore')


@pytest.fixture
def campaign_library(isolated_seeded):
    install(isolated_seeded, WORKSPACE_A, PROJECT_A)
    yield isolated_seeded
    with psycopg.connect(isolated_seeded) as db:
        db.execute('DELETE FROM campaign_pilot.history WHERE workspace_id=%s', (WORKSPACE_A,))
        db.execute('DELETE FROM campaign_pilot.dispatch_config WHERE workspace_id=%s', (WORKSPACE_A,))
        db.execute('DELETE FROM campaign_pilot.libraries WHERE workspace_id=%s', (WORKSPACE_A,))


def enable_pilot(client):
    client.app.include_router(router)
    client.app.state.campaign_projects = {(UUID(WORKSPACE_A), UUID(PROJECT_A))}
    client.app.state.unit_scope_fixture_workspace = UUID(WORKSPACE_A)


@pytest.fixture
def pilot(isolated_api, campaign_library):
    assert isolated_api.get(ROOT, headers=_h(OPERATOR)).status_code == 404
    enable_pilot(isolated_api)
    return isolated_api, campaign_library, f'{ROOT}/{uuid4()}'


def mutate(client, path, action, previous=None, draft=None, actor=OPERATOR, key=None):
    body = dict(action=action, expected_version=previous['version'] if previous else 0,
                digest=previous['digest'] if previous else None, draft=draft)
    return client.post(path, headers=_h(actor, key or str(uuid4())), json=body)


def test_five_contact_review_is_replayable_and_bound_to_immutable_revisions(pilot):
    client, dsn, path = pilot
    catalog = value(client.get(ROOT, headers=_h(OPERATOR)))
    assert catalog['items'] == [] and catalog['dispatch_enabled'] is False
    assert len(catalog['audiences']) == len(catalog['templates']) == 2
    assert mutate(client, path, 'save', draft=DRAFT, actor=VIEWER).status_code == 403
    key = str(uuid4())
    draft = value(mutate(client, path, 'save', draft=DRAFT, key=key))
    assert value(mutate(client, path, 'save', draft=DRAFT, key=key)) == draft
    first = value(client.get(path, headers=_h(REVIEWER)))['history'][0]['snapshot']
    assert first['send_at'] == '2026-12-02T01:30:00+00:00'
    assert [r['exclusion'] for r in first['recipients']] == [None,None,'unsubscribed','permission_unknown','hard_bounce']
    assert first['recipients'][0]['body'].startswith('Hello Mei,')
    submitted = value(mutate(client, path, 'submit', draft))
    assert mutate(client, path, 'approve', submitted).status_code == 403
    approved = value(mutate(client, path, 'approve', submitted, actor=REVIEWER))
    assert approved['revision'] == 1 and approved['digest'] == draft['digest']
    changed = {**DRAFT, 'subject': 'New subject', 'audience': 'direct'}
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: mutate(client, path, 'save', approved, changed), range(2)))
    assert sorted(r.status_code for r in responses) == [200,412]
    edited = value(next(r for r in responses if r.status_code == 200))
    assert edited['state'] == 'draft' and edited['digest'] != approved['digest']
    assert mutate(client, path, 'approve', submitted, actor=REVIEWER).status_code == 412
    history = value(client.get(path, headers=_h(REVIEWER)))['history']
    assert len(history[0]['snapshot']['recipients']) == 1 and history[-1]['snapshot'] == first
    assert [r['state'] for r in history] == ['draft','approved','in_review','draft']
    second = value(mutate(client, path, 'submit', edited))
    returned = value(mutate(client, path, 'return', second))
    assert returned['state'] == 'draft' and returned['revision'] > second['revision']
    assert client.post(path + '/send', headers=_h(REVIEWER)).status_code == 404
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT count(*) FROM campaign_pilot.history').fetchone()[0] == 6


def test_review_rechecks_recipient_consent_and_scope(pilot):
    client, dsn, path = pilot
    draft = value(mutate(client, path, 'save', draft=DRAFT))
    submitted = value(mutate(client, path, 'submit', draft))
    with psycopg.connect(dsn) as db:
        db.execute("UPDATE campaign_pilot.libraries SET catalog=jsonb_set(catalog,'{contacts,0,unsubscribed}','true')")
    assert mutate(client, path, 'approve', submitted, actor=REVIEWER).json()['code'] == 'STALE_AUDIENCE'
    assert client.get(path.replace(PROJECT_A,str(uuid4())), headers=_h(REVIEWER)).status_code == 404
    client.app.state.campaign_projects.clear()
    assert client.get(path, headers=_h(REVIEWER)).status_code == 404
    assert mutate(client, path, 'approve', submitted, actor=REVIEWER).status_code == 404


def test_reviewed_preparation_seeds_brief_and_pins_private_origin(lead_api, lead_case, campaign_library):
    dsn = campaign_library
    enable_pilot(lead_api)
    content = ready_preparation(lead_api, lead_case)
    thread = uuid4()
    with psycopg.connect(dsn) as db:
        db.execute('INSERT INTO conversation_threads(id,workspace_id,project_id,buyer_id,owner_user_id,template_id,title,'
                   "version,sources,runs) VALUES (%s,%s,%s,%s,%s,'check-company','Pilot discussion',2,'[]','[]')",
                   (thread, WORKSPACE_A, PROJECT_A, lead_case['buyer_id'], ACTORS['operator']))
    origin = {'discussion_id': str(thread), 'discussion_version': 2}
    prep, _ = create_preparation(lead_api, lead_case, {**content, 'origin_discussion':origin})
    assert review_preparation(lead_api, lead_case, prep).status_code == 200
    source, = value(lead_api.get(ROOT, headers=headers()))['preparations']
    assert source['origin'] == origin and source['brief'] == content['body']
    path = f'{ROOT}/{uuid4()}'
    pinned = {k:source[k] for k in ('preparation_id','revision_id')}
    def post(body, role='operator'):
        return lead_api.post(path, json=body, headers=headers(role,key=str(uuid4())))
    assert post(dict(action='save', expected_version=0, draft={**DRAFT,'preparation':{**pinned,'revision_id':str(uuid4())}})).status_code == 412
    draft = value(post(dict(action='save', expected_version=0, draft={**DRAFT,'preparation':pinned})))
    submitted = value(post(dict(action='submit', expected_version=draft['version'],digest=draft['digest'])))
    value(post(dict(action='approve', expected_version=submitted['version'],digest=submitted['digest']), 'reviewer'))
    for role, visible in [('operator',origin), ('reviewer',None)]:
        saved = value(lead_api.get(path,headers=headers(role)))['history'][-1]['snapshot']['source']
        assert saved == {**pinned, 'origin':visible, 'buyer_id':lead_case['buyer_id']}


def test_repeated_and_nonexistent_local_times():
    draft = EmailDraft(**{**DRAFT, 'zone':'America/New_York','local_time':'2026-11-01T01:30'})
    with pytest.raises(ApiError) as ambiguous:
        resolve_instant(draft)
    assert ambiguous.value.code == 'AMBIGUOUS_LOCAL_TIME'
    earlier, later = [resolve_instant(draft.model_copy(update={'occurrence':o})) for o in ('earlier','later')]
    assert earlier.endswith('05:30:00+00:00') and later.endswith('06:30:00+00:00')
    with pytest.raises(ApiError) as missing:
        resolve_instant(draft.model_copy(update={'local_time':'2026-03-08T02:30'}))
    assert missing.value.code == 'NONEXISTENT_LOCAL_TIME'
