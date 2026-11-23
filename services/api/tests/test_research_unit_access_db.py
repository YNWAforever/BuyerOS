"""Verify research and contact authorization with persisted, disposable fixture records."""
from contextlib import contextmanager
from uuid import uuid4

import psycopg
import pytest

from buyeros_api.api.routes.enrichment import selected_contact_status_capability
from tests.test_api_projects_db import api as project_api
from tests.test_business_units_db import PROJECT, ROOT, TABLES, write
from tests.test_buyer_review_db import ADMIN, OPERATOR, WORKSPACE_A, _h
from tests.test_commercial_records_db import value
from tests.test_contact_confirm_atomicity_db import _confirm, _counts, _limits
from tests.test_lookup_quotes_db import _body as quote_body, _capability, _post as quote
from tests.test_project_unit_access_db import enable_operator_scope, grant, member
from tests.test_run_admission_integration_db import _post as start_run, admission_case


@pytest.fixture
def seeded(isolated_seeded):
    return isolated_seeded


@contextmanager
def unit_scope(client, dsn):
    try:
        unit, operator, version = enable_operator_scope(client, dsn)
        with psycopg.connect(dsn) as db:
            admin, admin_version = member(db, ADMIN)
        grant(client, unit, admin, admin_version)
        yield (unit, operator, version), (unit, admin, admin_version)
    finally:
        with psycopg.connect(dsn) as db:
            for table in (*TABLES, 'raw_candidates'):
                db.execute(f'DELETE FROM {table} WHERE workspace_id=%s', (WORKSPACE_A,))


def test_research_readback_and_recovery_require_current_unit_grant(admission_case):
    client, dsn = admission_case
    with unit_scope(client, dsn) as (operator_scope, admin_scope):
        original = value(start_run(client, key='unit-research-run'), 202)
        cancellable = value(start_run(client, key='unit-research-cancellable'), 202)
        url = f"{ROOT}/runs/{original['id']}"
        cancel_url = f"{ROOT}/runs/{cancellable['id']}/cancel"
        cancel = {'reason': 'Stop this fixture run'}
        cancel_headers = {**write(OPERATOR), 'If-Match': '"1"'}
        value(client.post(cancel_url, headers=cancel_headers, json=cancel), 202)
        runs = PROJECT + '/runs'
        assert value(client.get(runs, headers=_h(OPERATOR), params={'limit': 1}))['total'] == 2
        stream_headers = {**_h(OPERATOR), 'Accept': 'text/event-stream'}
        assert 'id: 1\n' in client.get(url + '/events', headers=stream_headers).text
        raw_id = uuid4()
        with psycopg.connect(dsn) as db:
            db.execute("INSERT INTO raw_candidates(id,workspace_id,run_id,source_url,normalized_url,merge_state) "
                       "VALUES(%s,%s,%s,'https://fixture.example/supplier','https://fixture.example/supplier','unmapped')",
                       (raw_id, WORKSPACE_A, original['id']))
            db.execute("UPDATE outbox_events SET state='done' WHERE payload->>'run_id'=%s", (original['id'],))
            db.execute("UPDATE search_runs SET status='partial',stage='fit_review_required' WHERE id=%s", (original['id'],))
        candidates = value(client.get(url + '/candidates', headers=_h(OPERATOR)))
        assert candidates['total'] == 1 and candidates['items'][0]['raw_candidate_id'] == str(raw_id)
        review_url = url + f'/candidates/{raw_id}'
        company = {'company_id': str(uuid4())}
        context = client.get(review_url + '/review-context', headers=_h(ADMIN), params=company)
        assert context.status_code == 503 and context.json()['code'] == 'PROVIDER_CAPABILITY_BLOCKED'
        assert value(client.get(url, headers=_h(ADMIN)))['retryable'] is True

        grant(client, *operator_scope, version=1, active=False)
        for path in (runs, url, url + '/events', url + '/candidates'):
            response = client.get(path, headers=stream_headers)
            assert response.status_code == 404, (path, response.text)
        assert start_run(client, key='unit-research-run').status_code == 404
        assert start_run(client, key='unit-research-new').status_code == 404
        assert client.post(cancel_url, headers=cancel_headers, json=cancel).status_code == 404
        retry = {'reason': 'Resume a fixture checkpoint', 'resume_from_last_committed_checkpoint': True}
        for actor, status in ((OPERATOR, 404), (ADMIN, 409)):
            result = client.post(url + '/retry', json=retry, headers={**write(actor), 'If-Match': '"1"'})
            assert result.status_code == status, result.text
            if actor == ADMIN:
                assert result.json()['code'] == 'RETRY_UNSAFE'
        assert value(client.get(url, headers=_h(ADMIN)))['retryable'] is False
        grant(client, *admin_scope, version=1, active=False)
        context = client.get(review_url + '/review-context', headers=_h(ADMIN), params=company)
        assert context.status_code == 404, context.text
        review = client.post(review_url + '/review', headers=write(ADMIN), json={
            **company, 'page_source_id': str(uuid4()), 'expected_page_digest': 'a' * 64,
            'expected_company_hash': 'b' * 64, 'excerpt': 'Synthetic excerpt', 'reason': 'Review a fixture candidate',
        })
        assert review.status_code == 404, review.text
        with psycopg.connect(dsn) as db:
            assert db.execute('SELECT status,attempt FROM search_runs WHERE id=%s',
                              (original['id'],)).fetchone() == ('partial', 1)
            assert db.execute("SELECT count(*) FROM outbox_events WHERE event_type='run.fit'").fetchone() == (0,)


def test_contact_recovery_replay_and_history_require_current_unit_grant(isolated_quote_case):
    client, dsn, buyers = isolated_quote_case
    client.app.dependency_overrides[selected_contact_status_capability] = lambda: (_capability(), 'test', True)
    with unit_scope(client, dsn) as (operator_scope, admin_scope):
        _limits(client, dsn)
        body = quote_body(buyers)
        stored = value(quote(client, body, key='unit-contact-quote'), 201)
        job = value(_confirm(client, stored, key='unit-contact-confirm'), 202)
        quote_url = f"{ROOT}/enrichment-quotes/{stored['id']}"
        job_url = f"{ROOT}/enrichment-jobs/{job['id']}"
        provider_url = PROJECT + '/provider-operations'
        with psycopg.connect(dsn) as db:
            db.execute("UPDATE enrichment_jobs SET state='unknown' WHERE id=%s", (job['id'],))
            db.execute("UPDATE provider_operations SET status='unknown',provider_name='fixture',provider_ref='fixture-contact-status' "
                       "WHERE job_id=%s", (job['id'],))
        assert value(client.get(quote_url, headers=_h(OPERATOR)))['id'] == stored['id']
        assert value(client.get(job_url, headers=_h(OPERATOR)))['unknown_count'] == 1
        operations = value(client.get(provider_url, headers=_h(OPERATOR), params={'acceptance': 'unknown', 'limit': 1}))
        assert operations['total'] == 1
        assert [item['id'] for item in operations['items']] == job['provider_operation_ids']
        reconcile_headers = write(ADMIN)
        request = {'reason': 'Recover the existing fixture receipt'}
        attempt = value(client.post(job_url + '/reconcile', headers=reconcile_headers, json=request), 202)
        assert value(client.post(job_url + '/reconcile', headers=reconcile_headers, json=request), 202)['id'] == attempt['id']
        original = _counts(dsn)

        grant(client, *operator_scope, version=1, active=False)
        for path in (quote_url, job_url, provider_url):
            assert client.get(path, headers=_h(OPERATOR)).status_code == 404, path
        assert quote(client, body, key='unit-contact-quote').status_code == 404
        assert _confirm(client, stored, key='unit-contact-confirm').status_code == 404
        for path in (quote_url, job_url):
            response = client.post(path + '/cancel', headers={**write(OPERATOR), 'If-Match': '"1"'},
                                   json={'reason': 'Stop this fixture request'})
            assert response.status_code == 404, response.text
        assert value(client.get(job_url, headers=_h(ADMIN)))['unknown_count'] == 1

        grant(client, *admin_scope, version=1, active=False)
        for path in (job_url, provider_url):
            assert client.get(path, headers=_h(ADMIN)).status_code == 404, path
        assert client.post(job_url + '/reconcile', headers=reconcile_headers, json=request).status_code == 404
        assert client.post(job_url + '/reconcile', headers=write(ADMIN), json=request).status_code == 404
        assert _counts(dsn) == original
        with psycopg.connect(dsn) as db:
            assert db.execute('SELECT status FROM provider_operations WHERE job_id=%s', (job['id'],)).fetchone() == ('unknown',)
            hold = db.execute('SELECT remaining_hold FROM budget_reservations WHERE id=%s', (job['reservation_id'],)).fetchone()[0]
            assert str(hold) == job['held_cost']['amount']
