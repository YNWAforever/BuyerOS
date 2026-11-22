"""Plan progress reuses the pinned assessment and current project records."""
from uuid import NAMESPACE_URL, uuid4, uuid5

import psycopg
import pytest
from psycopg.types.json import Jsonb

from tests.test_buyer_review_db import PROJECT_A, REVIEWER, VIEWER, WORKSPACE_A, WORKSPACE_B, _h, _seed_buyer
from tests.test_commercial_records_db import base, link, value
from tests.test_market_plans_db import plans, reviewed_project  # noqa: F401
from tests.test_plan_accounts_db import create_plan, participation, set_account  # noqa: F401


@pytest.fixture
def progress(participation):
    try:
        yield participation
    finally:
        with psycopg.connect(participation[1]) as db:
            while db.execute('DELETE FROM outcome_events AS event WHERE workspace_id=%s AND NOT EXISTS '
                             '(SELECT 1 FROM outcome_events AS successor WHERE successor.supersedes_id=event.id)',
                             (WORKSPACE_A,)).rowcount:
                pass


def plan_path(plan, project=PROJECT_A):
    return base(project) + f'/market-plans/{plan}'


def account(client, dsn, name, domain):
    buyer = _seed_buyer(dsn, name=name, domain=domain)
    return buyer, value(link(client, buyer), 201)['id']


def add_fit(db, buyer, profile, ids=(), refs=(), *, state=None, verdict='match'):
    fit = uuid4()
    db.execute('INSERT INTO fit_assessments(id,workspace_id,project_id,project_buyer_id,icp_version_id,'
               'evidence_set_hash,verdict,rationale,evidence_ids,assessment_details) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)',
               (fit, WORKSPACE_A, PROJECT_A, buyer, profile, 'a'*64, verdict, 'Local assessment fixture',
                Jsonb(list(ids)), Jsonb({'evidence_refs': list(refs)})))
    if state:
        add_review(db, buyer, fit, state)
    return str(fit)


def add_review(db, buyer, fit, state):
    db.execute('INSERT INTO human_reviews(id,workspace_id,project_buyer_id,fit_assessment_id,state,actor_user_id) '
               'VALUES(%s,%s,%s,%s,%s,%s)', (uuid4(), WORKSPACE_A, buyer, fit, state, uuid5(NAMESPACE_URL, REVIEWER)))


def add_evidence(db, buyer, excerpt, *, expires=False, version=1):
    source, evidence = uuid4(), uuid4()
    db.execute('INSERT INTO source_documents(id,workspace_id,project_id,canonical_url,digest,excerpt,permission_purpose,retention_until) '
               "VALUES(%s,%s,%s,'https://regional.example.test/source','fixture-digest',%s,'account_research',now()+%s::interval)",
               (source, WORKSPACE_A, PROJECT_A, excerpt, '-1 day' if expires else '5 days'))
    db.execute('INSERT INTO evidence(id,workspace_id,project_id,company_id,source_document_id,stance,excerpt,version) '
               "SELECT %s,workspace_id,project_id,company_id,%s,'supports',%s,%s FROM project_buyers WHERE id=%s",
               (evidence, source, excerpt, version, buyer))
    return str(evidence)


def test_pinned_qualification_uses_exact_review_and_cited_versions(progress):
    client, dsn = progress
    basis, owner = reviewed_project(dsn)
    plan = create_plan(client, basis, owner, 'Read-through trial')['id']
    east_buyer, east = account(client, dsn, 'Harbour Foods', 'east.example.test')
    west_buyer, west = account(client, dsn, 'Harbour Foods', 'west.example.test')
    value(set_account(client, plan, east))
    value(set_account(client, plan, west))
    with psycopg.connect(dsn) as db:
        visible = add_evidence(db, east_buyer, 'Exact cited source text')
        expired = add_evidence(db, east_buyer, 'Expired quotation', expires=True)
        changed = add_evidence(db, east_buyer, 'Replacement quotation', version=2)
        legacy = add_evidence(db, east_buyer, 'Unversioned legacy quotation')
        foreign = add_evidence(db, west_buyer, 'Wrong company quotation')
        with pytest.raises(psycopg.errors.ForeignKeyViolation), db.transaction():
            add_fit(db, east_buyer, basis['profile_id'], [foreign], [{'id': foreign, 'version': 1}])
        deleted = add_evidence(db, east_buyer, 'Deleted quotation')
        ids = [visible, expired, changed, legacy, deleted]
        fit = add_fit(db, east_buyer, basis['profile_id'], ids,
                      [{'id': ident, 'version': 1} for ident in ids if ident != legacy], state='accepted')
        db.execute('DELETE FROM evidence WHERE id=%s', (deleted,))
        west_fit = add_fit(db, west_buyer, basis['profile_id'], state='needs_information')
        other_profile = uuid4()
        db.execute('INSERT INTO icp_versions(id,workspace_id,project_id,number,basis_offer_revision,content,content_hash) '
                   "VALUES(%s,%s,%s,2,1,'{}'::jsonb,%s)", (other_profile, WORKSPACE_A, PROJECT_A, 'sha256:'+'b'*64))
    with psycopg.connect(dsn) as db:
        later_fit = add_fit(db, east_buyer, other_profile, state='rejected', verdict='not_a_match')
    path = plan_path(plan) + '/qualification'
    page = value(client.get(path, headers=_h(VIEWER), params={'limit': 1}))
    assert (page['accounts_assessed'], page['total']) == (1, 2)
    next_page = value(client.get(path, headers=_h(VIEWER), params={'offset': 1, 'limit': 1}))
    assert len(page['items']) == len(next_page['items']) == 1
    entries = {row['account']['id']: row for row in page['items'] + next_page['items']}
    assert set(entries) == {east, west}
    entry, other = entries[east], entries[west]
    assert (entry['assessment_id'], entry['review_state'], entry['verdict']) == (fit, 'accepted', 'match')
    assert (other['assessment_id'], other['review_state']) == (west_fit, 'needs_information')
    endpoint = path + f'/{east}/evidence'
    evidence = value(client.get(endpoint, headers=_h(VIEWER), params={'assessment_id': fit}))
    assert [item['status'] for item in evidence['items']] == ['available', 'expired', 'changed', 'unverified', 'deleted']
    assert [item['excerpt'] for item in evidence['items']] == ['Exact cited source text', None, None, None, None]
    assert evidence['items'][-1]['id'] is None
    assert all(item['source_url'] is None for item in evidence['items'][1:])
    assert client.get(endpoint, headers=_h(VIEWER), params={'assessment_id': later_fit}).status_code == 404
    assert client.get(endpoint, headers=_h(VIEWER), params={'assessment_id': west_fit}).status_code == 404
    assert client.get(base(workspace=WORKSPACE_B) + f'/market-plans/{plan}/qualification', headers=_h(VIEWER)).status_code == 404
    with psycopg.connect(dsn) as db:
        add_review(db, east_buyer, fit, 'needs_information')
    assert value(client.get(path, headers=_h(VIEWER)))['accounts_assessed'] == 0
    value(set_account(client, plan, east, False, 1))
    assert client.get(endpoint, headers=_h(VIEWER), params={'assessment_id': fit}).status_code == 404


def test_outcomes_are_current_project_activity_for_participants(progress):
    client, dsn = progress
    basis, owner = reviewed_project(dsn)
    first = create_plan(client, basis, owner, 'Direct trial')['id']
    second = create_plan(client, basis, owner, 'Distributor trial')['id']
    buyer, member = account(client, dsn, 'Harbour Foods', 'east.example.test')
    other_buyer, outside = account(client, dsn, 'Harbour Foods', 'west.example.test')
    for plan, account_id in ((first, member), (second, member), (second, outside)):
        value(set_account(client, plan, account_id))
    headers = lambda: _h(key=str(uuid4()))
    root = f'/v1/workspaces/{WORKSPACE_A}'
    endpoint = root + f'/projects/{PROJECT_A}/outcomes'
    manual = {'stage': 'opportunity', 'source': 'manual', 'occurred_at': '2026-01-11T00:00:00Z',
              'notes': 'No agreement yet', 'provenance_reference': 'staff fixture'}
    prior = value(client.post(endpoint, headers=headers(), json={**manual, 'buyer_id': buyer}), 201)
    outside_event = value(client.post(endpoint, headers=headers(), json={**manual, 'buyer_id': other_buyer}), 201)
    correction = {'stage': 'meeting', 'occurred_at': '2026-01-10T00:00:00Z',
                  'notes': 'Held a discovery call', 'reason': 'Corrected the sales stage'}
    current = value(client.post(root + f"/outcomes/{prior['id']}/corrections", json=correction,
                                headers={**headers(), 'If-Match': '"1"'}), 201)
    direct = value(client.get(plan_path(first) + '/outcomes', headers=_h(VIEWER)))
    assert direct['total'] == 1
    assert direct['items'][0]['id'] == current['id'] and direct['items'][0]['supersedes_id'] == prior['id']
    assert direct['items'][0]['stage'] == 'meeting' and direct['items'][0]['account']['id'] == member
    assert direct['items'][0]['provenance_reference'] == 'staff fixture'
    indirect = value(client.get(plan_path(second) + '/outcomes', headers=_h(VIEWER), params={'limit': 1}))
    assert indirect['total'] == 2 and indirect['items'][0]['id'] == outside_event['id']
    value(set_account(client, first, member, False, 1))
    assert value(client.get(plan_path(first) + '/outcomes', headers=_h(VIEWER)))['items'] == []
    assert value(client.get(plan_path(second) + '/outcomes', headers=_h(VIEWER)))['total'] == 2
