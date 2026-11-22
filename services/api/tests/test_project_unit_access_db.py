"""Exercise reviewed project scope against real API and bulk-handler entry points."""
import asyncio
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import psycopg
import pytest

from buyeros_api.api.deps import dispose_engines, tenant_scoped
from buyeros_api.execution.handlers.bulk_mutate import handle as process_bulk_job
from buyeros_api.services.project_access import unit_access_fixture
from tests.test_business_units_db import DIRECTORY, PROJECT, REVIEWS, ROOT, assignment, create, write
from tests.test_buyer_review_db import ADMIN, OPERATOR, PROJECT_A, REVIEWER, WORKSPACE_A, _h, _seed_buyer
from tests.test_commercial_records_db import base, link, value


@pytest.fixture
def access_case(isolated_api, isolated_seeded):
    try:
        yield isolated_api, isolated_seeded
    finally:
        with psycopg.connect(isolated_seeded) as db:
            for table in ('planned_unit_grants', 'project_unit_reviews', 'business_units',
                          'commercial_opportunities', 'commercial_prospect_links', 'commercial_accounts'):
                db.execute(f'DELETE FROM {table}')


def project(prefix, client):
    body = {'name': prefix, 'company_name': 'Fixture supplier', 'offer': 'Sample pallets',
            'markets': ['US'], 'language_preferences': ['en']}
    return value(client.post(ROOT + '/projects', headers=write(), json=body), 201)


def member(db, subject):
    return db.execute('SELECT id,version FROM memberships WHERE workspace_id=%s AND user_id=%s',
                      (WORKSPACE_A, uuid5(NAMESPACE_URL, subject))).fetchone()


def grant(client, unit, membership, member_version, *, version=0, active=True):
    return value(client.put(f'{DIRECTORY}/{unit}/planned-grants/{membership}', headers=write(), json={
        'expected_version': version, 'membership_version': member_version,
        'active': active, 'reason': 'Review the disposable unit rehearsal grant.',
    }), 201)


def review_assignment(client, url, unit):
    return value(client.post(url, headers=write(),
        json=assignment(value(client.get(url, headers=_h(ADMIN))), unit)), 201)


def permit_exports(db):
    db.execute("INSERT INTO policy_decisions(id,workspace_id,subject_type,subject_id,controller_scope_id,"
               "purpose,status,policy_version,basis_reference,provenance,countries,expires_at,retention_days,decision_author_id) "
               "VALUES(%s,%s,'project',%s,%s,'export_accounts','permitted','fixture-v1','fixture','fixture',"
               "ARRAY['US'],now()+interval '1 day',1,%s)",
               (uuid4(), WORKSPACE_A, PROJECT_A, WORKSPACE_A, uuid5(NAMESPACE_URL, REVIEWER)))


def test_allowed_projects_scope_shared_account_and_owner_directory(access_case, monkeypatch):
    _, dsn = access_case
    # Build the app with the normal, gated shell route registered.
    monkeypatch.setenv('NEXT_PUBLIC_CONVERSATION_HOME', 'true')
    monkeypatch.setenv('BUYEROS_SALES_SKILLS_ENABLED', 'true')
    monkeypatch.setenv('BUYEROS_SALES_WORKSPACE_IDS', WORKSPACE_A)
    from fastapi.testclient import TestClient
    from buyeros_api.api.app import create_app
    client = TestClient(create_app(), raise_server_exceptions=False)
    other = project('Distributor project', client)['id']
    legacy = project('Legacy project', client)['id']
    buyer = _seed_buyer(dsn, name='Shared Supply', domain='shared.example.test')
    other_buyer, document = uuid4(), uuid4()
    with psycopg.connect(dsn) as db:
        company = db.execute('SELECT company_id FROM project_buyers WHERE id=%s', (buyer,)).fetchone()[0]
        db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)',
                   (other_buyer, WORKSPACE_A, other, company))
        db.execute("INSERT INTO offer_documents(id,workspace_id,project_id,kind,filename,media_type,status,retention_until) "
                   "VALUES(%s,%s,%s,'upload','Distributor terms.txt','text/plain','ready',now()+interval '1 day')",
                   (document, WORKSPACE_A, other))
        operator, operator_version = member(db, OPERATOR)
        reviewer, reviewer_version = member(db, REVIEWER)
    left = value(link(client, buyer), 201)
    right = value(link(client, str(other_buyer), other), 201)
    assert left['id'] == right['id'] and left['link_id'] != right['link_id']
    body = {'owner_membership_id': str(operator), 'name': 'Direct trial', 'offer': 'Sample pallets',
            'currency': 'SGD', 'stage': 'qualified', 'next_action': 'Confirm introduction'}
    deals = f"/accounts/{left['id']}/opportunities"
    direct_deal = value(client.post(base() + deals, headers=write(OPERATOR), json=body), 201)
    distributor_deal = value(client.post(base(other) + deals, headers=write(OPERATOR),
        json={**body, 'owner_membership_id': str(reviewer), 'name': 'Distributor negotiation'}), 201)
    east = value(create(client, 'Direct sales'), 201)['id']
    west = value(create(client, 'Distributors'), 201)['id']
    grant(client, east, operator, operator_version)
    grant(client, west, reviewer, reviewer_version)
    review_assignment(client, REVIEWS, east)
    review_assignment(client, f'{ROOT}/projects/{other}/business-unit-reviews', west)
    assert value(client.get(f'{ROOT}/projects', headers=_h(OPERATOR)))['total'] == 3

    client.app.state.unit_scope_fixture_workspace = UUID(WORKSPACE_A)
    projects = value(client.get(f'{ROOT}/projects', headers=_h(OPERATOR), params={'limit': 1}))
    assert projects['total'] == 2 and len(projects['items']) == 1
    all_projects = value(client.get(f'{ROOT}/projects', headers=_h(OPERATOR)))
    assert {row['id'] for row in all_projects['items']} == {PROJECT_A, legacy}
    other_url = f'{ROOT}/projects/{other}'
    for path in (other_url, f'{other_url}/work-queue', base(other) + deals,
                 f'{ROOT}/buyers/{other_buyer}', f'{ROOT}/offer-documents/{document}'):
        assert client.get(path, headers=_h(OPERATOR)).status_code == 404, path
        assert client.get(path, headers=_h(REVIEWER)).status_code == 200, path
    assert client.get(PROJECT, headers=_h(ADMIN)).status_code == 404
    assert client.get(f'{ROOT}/projects/{legacy}', headers=_h(OPERATOR)).status_code == 200
    assert value(client.get(base() + deals, headers=_h(OPERATOR)))['items'] == [direct_deal]
    assert value(client.get(base(other) + deals, headers=_h(REVIEWER)))['items'] == [distributor_deal]
    assert value(client.get(PROJECT + '/work-queue', headers=_h(OPERATOR)))['items']
    assert client.get(other_url + '/search', headers=_h(OPERATOR), params={'q': left['id'], 'include_commercial': True}).status_code == 404
    scoped = value(client.get(PROJECT + '/search', headers=_h(OPERATOR),
                              params={'q': left['id'], 'include_commercial': True}))
    assert [item['id'] for item in scoped['groups']['account']['items']] == [left['id']]
    assert value(client.get(PROJECT + '/search', headers=_h(OPERATOR),
        params={'q': distributor_deal['id'], 'include_commercial': True}))['groups']['opportunity']['items'] == []
    eligible = value(client.get(ROOT + '/eligible-assignees', headers=_h(OPERATOR), params={'project_id': PROJECT_A}))
    assert [item['membership_id'] for item in eligible['items']] == [str(operator)]
    assert client.post(base() + deals, headers=write(OPERATOR), json={**body,'owner_membership_id':str(reviewer)}).status_code == 422

    # A membership revision invalidates the inspected grant, even if it stays active.
    with psycopg.connect(dsn) as db:
        db.execute('UPDATE memberships SET version=version+1 WHERE id=%s', (operator,))
    assert client.get(PROJECT, headers=_h(OPERATOR)).status_code == 404
    grant(client, east, operator, operator_version + 1, version=1)
    assert client.get(PROJECT, headers=_h(OPERATOR)).status_code == 200


def test_revocation_blocks_export_replay_and_queued_buyer_mutation(access_case):
    client, dsn = access_case
    one_buyer = _seed_buyer(dsn, name='Fixture buyer one')
    buyer_ids = [one_buyer]
    with psycopg.connect(dsn) as db:
        operator, version = member(db, OPERATOR)
        permit_exports(db)
        for count in range(100):
            buyer_id, company_id = uuid4(), uuid4()
            db.execute('INSERT INTO companies(id,workspace_id,legal_name,display_name) VALUES(%s,%s,%s,%s)',
                       (company_id, WORKSPACE_A, f'Batch company {count}', f'Batch company {count}'))
            db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)',
                       (buyer_id, WORKSPACE_A, PROJECT_A, company_id))
            buyer_ids.append(str(buyer_id))
    unit = value(create(client, 'Direct sales'), 201)['id']
    grant(client, unit, operator, version)
    review_assignment(client, REVIEWS, unit)
    workspace = UUID(WORKSPACE_A)
    client.app.state.unit_scope_fixture_workspace = workspace
    export_key, assignment_key = str(uuid4()), str(uuid4())
    export = {'selection': {'kind': 'explicit', 'buyers': [{'id': one_buyer, 'version': 1}]},
              'purpose': 'export_accounts', 'include_contact_data': False, 'format': 'csv'}
    export_url = PROJECT + '/exports'
    created = value(client.post(export_url, headers=write(OPERATOR, export_key), json=export), 202)
    export_path = f"{ROOT}/exports/{created['id']}"
    assert client.get(export_path + '/content', headers=_h(OPERATOR)).status_code == 200
    bulk = {'selection': {'kind': 'explicit', 'buyers': [{'id': buyer, 'version': 1} for buyer in buyer_ids]},
            'owner_membership_id': str(operator), 'reason': 'Review a durable owner assignment.'}
    bulk_url = PROJECT + '/buyer-owner-assignments'
    job = value(client.post(bulk_url, headers=write(OPERATOR, assignment_key), json=bulk), 202)
    job_path = f"{ROOT}/jobs/{job['id']}"
    assert value(client.get(ROOT + '/jobs', headers=_h(OPERATOR)))['total'] == 1
    assert client.get(job_path + '/summary', headers=_h(OPERATOR)).status_code == 200

    grant(client, unit, operator, version, version=1, active=False)
    for path in (export_path, export_path + '/content', job_path, job_path + '/summary', PROJECT):
        assert client.get(path, headers=_h(OPERATOR)).status_code == 404, path
    assert value(client.get(ROOT + '/jobs', headers=_h(OPERATOR)))['total'] == 0
    assert client.post(export_url, headers=write(OPERATOR, export_key), json=export).status_code == 404
    assert client.post(bulk_url, headers=write(OPERATOR, assignment_key), json=bulk).status_code == 404
    for action in ('cancel', 'retry-failed', 'exports'):
        assert client.post(job_path + '/' + action, headers=write(OPERATOR)).status_code == 404

    async def consume():
        marker = unit_access_fixture.set(workspace)
        try:
            for _ in range(3):
                async with tenant_scoped(workspace) as session:
                    result = await process_bulk_job(session, None, {'job_id': job['id']})
                    assert result.state == 'done'
        finally:
            unit_access_fixture.reset(marker)
            await dispose_engines()

    asyncio.run(consume())
    with psycopg.connect(dsn) as db:
        assert db.execute('SELECT status,reason_code,count(*) FROM async_job_items WHERE job_id=%s GROUP BY 1,2',
                          (job['id'],)).fetchall() == [('blocked', 'project_access_revoked', len(buyer_ids))]
        assert db.execute('SELECT status,processed,updated FROM async_jobs WHERE id=%s', (job['id'],)).fetchone() == (
            'completed', len(buyer_ids), 0,
        )
        assert db.execute('SELECT count(*) FROM project_buyers WHERE project_id=%s AND owner_user_id IS NOT NULL',
                          (PROJECT_A,)).fetchone() == (0,)
