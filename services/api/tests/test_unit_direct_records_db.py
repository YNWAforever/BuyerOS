"""Reviewed unit access on direct record reads, writes, pages and replays."""
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import psycopg
import pytest

from tests.icp_fixtures import valid_icp_payload
from tests.policy_activation_fixtures import policy_api, policy_case, policy_headers
from tests.test_buyer_review_db import ADMIN, REVIEWER, PROJECT_A, WORKSPACE_A, _h, _seed_buyer
from tests.test_delivery_admission_db import admission_case, counts
from tests.test_delivery_public_admission_db import public_case, body as admission_body, url as admission_url, selected
from tests.test_delivery_reconcile_public_db import reconcile_case, select as select_reader, url as reconciliation_url
from tests.test_policy_activation_requests_db import request_data
from tests.test_policy_lifecycle_db import _expiry
from tests.test_project_unit_access_db import project
from tests.unit_access_fixtures import reviewed_project_unit

ROOT = f'/v1/workspaces/{WORKSPACE_A}'
PROJECT = f'{ROOT}/projects/{PROJECT_A}'


def review(client, dsn, subject, *, actor=None):
    client.app.state.unit_scope_fixture_workspace = UUID(WORKSPACE_A)
    return reviewed_project_unit(dict(workspace=UUID(WORKSPACE_A), project=UUID(PROJECT_A),
        actor=actor or uuid5(NAMESPACE_URL, subject), dsn=dsn))


def data(response, status=200):
    assert response.status_code == status, response.text
    return response.json()['data']


def test_profile_reads_save_and_approval_replays(isolated_api, isolated_seeded):
    client = isolated_api
    path = PROJECT + '/icp-versions'
    save = _h(ADMIN, key='reviewed-profile-save')
    approve = _h(ADMIN, key='reviewed-profile-approve', **{'If-Match': '"1"'})
    payload = valid_icp_payload()
    with review(client, isolated_seeded, ADMIN) as change:
        profile = data(client.post(path, headers=save, json=payload), 201)
        approval = dict(content_hash=profile['content_hash'], confirmation=True, expected_project_version=1)
        receipt = ROOT + f"/icp-versions/{profile['id']}/approve"
        data(client.post(receipt, headers=approve, json=approval))
        assert data(client.get(path, headers=_h(ADMIN)))['total'] == 1
        change()
        for response in (client.post(path, headers=save, json=payload), client.get(path, headers=_h(ADMIN)),
                         client.post(receipt, headers=approve, json=approval)):
            assert response.status_code == 404 and profile['content_hash'] not in response.text
        change(True)
        assert data(client.post(receipt, headers=approve, json=approval))['id'] == profile['id']


@pytest.fixture
def run_budget(isolated_api, isolated_seeded):
    from buyeros_api.services.budget_service import ensure_period_accounts
    from tests.test_conversation_admission_db import run_db

    run = uuid4()
    profile = data(isolated_api.post(PROJECT + '/icp-versions', headers=_h(ADMIN, key='run-budget-profile'),
                                     json=valid_icp_payload()), 201)
    with psycopg.connect(isolated_seeded) as db:
        db.execute('INSERT INTO search_runs(id,workspace_id,project_id,icp_version_id) VALUES(%s,%s,%s,%s)',
                   (run, WORKSPACE_A, PROJECT_A, profile['id']))
    try:
        async def accounts(session):
            await ensure_period_accounts(session, UUID(WORKSPACE_A), UUID(PROJECT_A), run, None)
        run_db(isolated_seeded, accounts)
        yield str(run)
    finally:
        with psycopg.connect(isolated_seeded) as db:
            db.execute('DELETE FROM search_runs WHERE id=%s', (run,))


def test_budget_pages_and_cached_update_use_owning_project(isolated_api, isolated_seeded, run_budget):
    client = isolated_api
    other = project('Visible project', client)['id']
    path = ROOT + '/budgets'
    h = _h(ADMIN, key='reviewed-budget-change', **{'If-Match': '"1"'})
    body = {'approved_limit': {'amount': '1.000000', 'currency': 'USD'}, 'reason': 'Local rehearsal ceiling'}
    with review(client, isolated_seeded, ADMIN) as change:
        rows = data(client.get(path, headers=_h(ADMIN), params={'limit': 100}))['items']
        budget = next(row for row in rows if row['scope'] == 'project' and row['scope_id'] == PROJECT_A)
        run_account = next(row for row in rows if row['scope'] == 'run' and row['scope_id'] == run_budget)
        update = path + '/' + budget['id']
        data(client.patch(update, headers=h, json=body))
        change()
        visible = data(client.get(path, headers=_h(ADMIN), params={'limit': 100}))
        assert visible['total'] == len(visible['items']) == sum(row['scope_id'] not in {PROJECT_A, run_budget} for row in rows)
        assert {row['scope_id'] for row in visible['items']} == {WORKSPACE_A, other}
        empty = data(client.get(path, headers=_h(ADMIN), params={'offset': visible['total'], 'limit': 1}))
        assert empty['total'] == visible['total'] and empty['items'] == []
        assert client.patch(update, headers=h, json=body).status_code == 404
        assert client.patch(path + '/' + run_account['id'], headers=h, json=body).status_code == 404


def test_policy_and_suppression_subject_ownership(isolated_api, isolated_seeded):
    client, dsn = isolated_api, isolated_seeded
    buyer = _seed_buyer(dsn, name='Shared company', domain='shared.test')
    other = project('Second project', client)['id']
    contact = str(uuid4())
    with psycopg.connect(dsn) as db:
        company = str(db.execute('SELECT company_id FROM project_buyers WHERE id=%s', (buyer,)).fetchone()[0])
        db.execute("INSERT INTO contact_points(id,workspace_id,company_id,type,normalized_value,validity) "
                   "VALUES (%s,%s,%s,'business_email','fixture@shared.test','provider_marked_valid')", (contact, WORKSPACE_A, company))
    decisions, suppressions = ROOT + '/policy-decisions', ROOT + '/suppressions'
    body = dict(subject_type='project', subject_id=PROJECT_A, controller_scope_id=WORKSPACE_A, purpose='contact_research',
                status='blocked', policy_version='local-v1', basis_reference='local review', provenance='human_fixture',
                countries=['US'], expires_at=_expiry(), retention_days=30)
    h = _h(ADMIN, key='unit-policy-decision')
    with review(client, dsn, ADMIN) as change:
        data(client.post(decisions, headers=h, json=body), 201)
        suppress = dict(controller_scope_id=WORKSPACE_A, purposes=['contact_research'], reason='Reviewed local suppression')
        for kind, identity in [('company', company), ('contact_point', contact), ('domain', 'sample.test')]:
            subject = {'normalized_domain': identity} if kind == 'domain' else {'subject_id': identity}
            item = data(client.post(suppressions, headers=_h(ADMIN, key='unit-suppression-' + kind),
                        json=dict(suppress, subject_type=kind, **subject)), 201)
            if kind == 'company':
                remove_path = suppressions + '/' + item['id'] + '/remove'
        assert data(client.get(suppressions, headers=_h(ADMIN)))['total'] == 3
        change()
        assert data(client.get(decisions, headers=_h(ADMIN)))['total'] == 0
        assert client.post(decisions, headers=h, json=body).status_code == 404
        assert [row['subject_type'] for row in data(client.get(suppressions, headers=_h(ADMIN)))['items']] == ['domain']
        with psycopg.connect(dsn) as db:
            db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)',
                       (uuid4(), WORKSPACE_A, other, company))
        assert data(client.get(suppressions, headers=_h(ADMIN)))['total'] == 3
        remove = dict(headers=_h(ADMIN, key='unit-suppression-remove', **{'If-Match': '"1"'}), json={'reason': 'Review complete'})
        assert client.post(remove_path, **remove).status_code == 404
        change(True)
        assert data(client.post(remove_path, **remove))['active'] is False
        change()
        assert client.post(remove_path, **remove).status_code == 404


def test_policy_activation_lookup_and_replay(policy_api, policy_case):
    case = policy_case
    payload = request_data(case).model_dump(mode='json')
    headers = policy_headers(case, key='unit-activation-request')
    path = ROOT + '/policy-activation-requests'
    with review(policy_api, case['dsn'], None, actor=case['actors']['requester']) as revoke:
        row = data(policy_api.post(path, headers=headers, json=payload), 201)
        record = path + '/' + row['id']
        assert data(policy_api.get(record, headers=headers))['id'] == row['id']
        withdrawal = dict(json={'terms_hash': row['terms_hash'], 'reason': 'Local request withdrawn'},
                          headers=policy_headers(case, key='unit-activation-withdraw'))
        data(policy_api.post(record + '/withdrawals', **withdrawal))
        revoke()
        assert policy_api.post(record + '/withdrawals', **withdrawal).status_code == 404
        assert policy_api.get(path + '/' + row['id'], headers=headers).status_code == 404
        assert policy_api.post(path, headers=headers, json=payload).status_code == 404
        for collection in (path, ROOT + '/policy-controller-authorities'):
            assert policy_api.get(collection, headers=headers, params={'project_id': PROJECT_A}).status_code == 404


def test_delivery_admission_replay_and_history(public_case, monkeypatch):
    client, dsn, args, authorization = public_case
    selected(monkeypatch, authorization)
    request = dict(headers=_h(REVIEWER, key=args['key']), json=admission_body(args))
    history = PROJECT + f"/drafts/{args['draft_id']}/delivery-messages"
    with review(client, dsn, REVIEWER) as revoke:
        message = data(client.post(admission_url(args), **request), 202)['message_id']
        assert data(client.get(history, headers=_h(REVIEWER)))['items'][0]['id'] == message
        before = counts(dsn)
        revoke()
        assert client.post(admission_url(args), **request).status_code == 404
        assert client.get(history, headers=_h(REVIEWER)).status_code == 404 and counts(dsn) == before


def test_delivery_observation_rechecks_access_and_keeps_original_event(reconcile_case, monkeypatch):
    client, dsn, *_ = reconcile_case
    with review(client, dsn, ADMIN) as revoke:
        _, calls, built = select_reader(monkeypatch, reconcile_case, hook=revoke)
        for _ in range(2):
            response = client.post(reconciliation_url(reconcile_case), headers=_h(ADMIN), json={})
            assert response.status_code == 404, response.text
        assert calls == built == ['original-ref']
        with psycopg.connect(dsn) as db:
            assert db.execute('SELECT count(*) FROM delivery_events WHERE message_id=%s', (reconcile_case[4].message_id,)).fetchone() == (1,)
