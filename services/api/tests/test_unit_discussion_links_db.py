"""Project-owned discussion references and revocation across offline I/O."""
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb

from buyeros_api.api.app import create_app
from buyeros_api.db.icp import canonical_hash
from buyeros_api.services import drive_mcp
from tests.icp_fixtures import FACT_ID, valid_icp_payload
from tests.test_buyer_review_db import ADMIN, OPERATOR, PROJECT_A, WORKSPACE_A, _h
from tests.test_conversation_connections_api import FixtureDrive, PATH, PRIVATE, ROOT, selected
from tests.test_conversation_threads_api import BODY, ROOT as THREADS, headers
from tests.test_conversation_turns_api import post_turn, turn_body
from tests.test_project_unit_access_db import project
from tests.unit_access_fixtures import reviewed_project_unit


@pytest.fixture
def discussion(isolated_api, isolated_seeded, monkeypatch):
    monkeypatch.setenv('NEXT_PUBLIC_CONVERSATION_HOME', 'true')
    monkeypatch.setenv('BUYEROS_SALES_SKILLS_ENABLED', 'true')
    monkeypatch.setenv('BUYEROS_SALES_WORKSPACE_IDS', WORKSPACE_A)
    with TestClient(create_app()) as client:
        client.app.state.unit_scope_fixture_workspace = UUID(WORKSPACE_A)
        try:
            yield client, isolated_seeded
        finally:
            with psycopg.connect(isolated_seeded) as db:
                for table in ('conversation_threads', 'conversation_drive_connections', 'search_runs', 'offer_documents'):
                    db.execute(f'DELETE FROM {table} WHERE workspace_id=%s', (WORKSPACE_A,))


def review(dsn, subject=OPERATOR):
    return reviewed_project_unit(dict(workspace=UUID(WORKSPACE_A), project=UUID(PROJECT_A),
                                      actor=uuid5(NAMESPACE_URL, subject), dsn=dsn))


def sources(dsn, project_id):
    doc, profile, run = (str(uuid4()) for _ in range(3))
    content = valid_icp_payload()
    content['offer_document_ids'] = [doc]
    with psycopg.connect(dsn) as db:
        db.execute("INSERT INTO offer_documents(id,workspace_id,project_id,kind,filename,media_type,status,fact_candidates) "
                   "VALUES(%s,%s,%s,'upload','sample.txt','text/plain','ready',%s)",
                   (doc, WORKSPACE_A, project_id, Jsonb(content['offer_facts'])))
        db.execute('INSERT INTO icp_versions(id,workspace_id,project_id,number,basis_offer_revision,content,content_hash) '
                   'VALUES(%s,%s,%s,1,1,%s,%s)', (profile, WORKSPACE_A, project_id, Jsonb(content), canonical_hash(content)))
        db.execute("INSERT INTO search_runs(id,workspace_id,project_id,icp_version_id,status) VALUES(%s,%s,%s,%s,'completed')",
                   (run, WORKSPACE_A, project_id, profile))
    rows = [(f'document:{doc}', 'Offer document'), (f'document:{doc}:v1:profile:{profile}', 'Offer document'),
            (f'fact:profile:{profile}:{FACT_ID}', 'Candidate offer fact'),
            (f'fact:document:{doc}:{FACT_ID}', 'Candidate offer fact'),
            (f'run:{run}', 'Research run'), (f'results:{project_id}', 'Results summary')]
    return [dict(id=identity, label=label) for identity, label in rows], dict(id=run, label='Research run', status='completed')


def test_import_selection_append_and_historical_projection(discussion):
    client, dsn = discussion
    other_project = project('Second project', client)['id']
    own, own_run = sources(dsn, PROJECT_A)
    other, other_run = sources(dsn, other_project)
    h = headers()
    body = dict(BODY, sources=own, runs=[own_run])
    with review(dsn) as revoke:
        saved = client.post(THREADS, headers=h, json=body)
        assert saved.status_code == 201, saved.text
        row = saved.json()['data']
        assert row['sources'] == own and row['runs'] == [own_run]
        path = f"{THREADS}/{row['id']}"
        invalid = [*other, dict(own[1], id=own[1]['id'].replace(':v1:', ':v2:')),
                   dict(own[2], id=own[2]['id'].replace(FACT_ID, str(uuid4())))]
        for item in invalid:
            response = client.put(path + '/sources', headers=headers(), json={'sources': [item]})
            assert (response.status_code, response.json()['code']) == (422, 'CONVERSATION_SOURCE_UNAVAILABLE')
        assert client.post(THREADS, headers=headers(), json=dict(BODY, sources=[own[0], other[0]])).status_code == 422
        assert client.post(THREADS, headers=headers(), json=dict(BODY, runs=[other_run])).status_code == 422
        assert client.post(path + '/runs', headers=headers(), json=other_run).status_code == 422
        assert client.post(path + '/runs', headers=headers(), json=own_run).status_code == 200
        old_sources = [{'id': 'document:legacy-device-id', 'label': 'Offer document'}, *own, *other]
        old_runs = [own_run, other_run]
        with psycopg.connect(dsn) as db:
            db.execute('UPDATE conversation_threads SET sources=%s,runs=%s WHERE id=%s',
                       (Jsonb(old_sources), Jsonb(old_runs), row['id']))
            db.execute('UPDATE offer_documents SET version=2 WHERE id=%s', (own[0]['id'].split(':')[1],))
        visible = client.get(path, headers=_h()).json()['data']
        assert visible['sources'] == [own[0], *own[2:]] and visible['runs'] == [own_run]
        assert visible['messages'] == row['messages']
        assert client.post(THREADS, headers=h, json=body).status_code == 422
        with psycopg.connect(dsn) as db:
            assert db.execute('SELECT sources,runs FROM conversation_threads WHERE id=%s', (row['id'],)).fetchone() == (old_sources, old_runs)
        revoke()
        assert client.get(path, headers=_h()).status_code == 404
        assert client.post(THREADS, headers=h, json=body).status_code == 404


@pytest.mark.parametrize('stage', ['before', 'list', 'read'])
def test_drive_revocation_blocks_next_io_or_publication(discussion, monkeypatch, stage):
    client, dsn = discussion
    gateway = FixtureDrive()
    monkeypatch.setattr(drive_mcp, 'adapter', lambda: gateway)
    monkeypatch.setattr(drive_mcp, 'configured', lambda: True)
    _, source = selected(client)
    payload = dict(question='Review the selected file', source_ids=[source['id']], language='en')
    from buyeros_api.api.routes import conversation
    monkeypatch.setattr(conversation, 'prepare_conversation', lambda *args, **kwargs: pytest.fail('reached admission'))
    listed = []
    with review(dsn) as revoke:
        async def items(*args):
            listed.append(True)
            result = await FixtureDrive.items(gateway, *args)
            if stage == 'list':
                revoke()
            return result

        async def read(*args):
            value = await FixtureDrive.read(gateway, *args)
            revoke()
            return value

        monkeypatch.setattr(gateway, 'items', items)
        monkeypatch.setattr(gateway, 'read', read)
        if stage == 'before':
            revoke()
        response = client.post(ROOT + '/conversation-reply', headers=_h(), json=payload)
        assert response.status_code == 404, response.text
        assert PRIVATE not in response.text and gateway.reads == int(stage == 'read')
        assert len(listed) == int(stage != 'before')
        for path in (PATH, PATH + '/items'):
            assert client.get(path, headers=_h()).status_code == 404
        assert len(listed) == int(stage != 'before')
        with psycopg.connect(dsn) as db:
            for table in ('model_receipts', 'budget_reservations', 'provider_operations'):
                assert db.execute(f'SELECT count(*) FROM {table}').fetchone() == (0,)


def test_native_source_listing_discards_batch_after_revocation(discussion, monkeypatch):
    from buyeros_api.sales import native_sources
    from tests.test_buyer_review_db import _seed_buyer
    client, dsn = discussion
    _seed_buyer(dsn, name='Synthetic source candidate')
    with review(dsn) as revoke:
        original = native_sources.resolve_native_source
        calls = []

        async def revoked_during_batch(*args):
            calls.append(True)
            revoke()
            return await original(*args)

        monkeypatch.setattr(native_sources, 'resolve_native_source', revoked_during_batch)
        path = ROOT + '/sales-tasks/native-sources'
        for _ in range(2):
            assert client.get(path, headers=_h()).status_code == 404
        assert calls == [True]


def test_event_stream_checks_access_after_open(discussion, monkeypatch):
    from buyeros_api.api.routes import conversation_turns
    client, dsn = discussion
    with review(dsn) as revoke:
        result = post_turn(client)
        assert result.status_code == 200, result.text
        turn = result.json()['data']['turn']['id']
        path = ROOT + f'/conversation-turns/{turn}/events'
        assert 'turn.final' in client.get(path, headers=_h()).text
        original = conversation_turns._stream_events

        async def after_open(*args):
            revoke()
            async for event in original(*args):
                yield event

        monkeypatch.setattr(conversation_turns, '_stream_events', after_open)
        response = client.get(path, headers=_h())
        assert response.status_code == 200 and response.text == ''
        assert client.get(path, headers=_h()).status_code == 404


def test_model_revocation_before_turn_publication(discussion, monkeypatch):
    from buyeros_api.services import conversation_admission, conversation_turns
    client, dsn = discussion
    thread = client.post(THREADS, headers=headers(), json=BODY).json()['data']
    monkeypatch.setattr(conversation_admission, 'configured_for', lambda *args, **kwargs: True)
    with review(dsn) as revoke:
        async def completed(*args, **kwargs):
            revoke()
            return None
        monkeypatch.setattr(conversation_turns, 'prepare_context_answer', completed)
        response = post_turn(client, turn_body(thread_id=thread['id']), version=1)
        assert response.status_code == 404, response.text
        with psycopg.connect(dsn) as db:
            assert db.execute('SELECT version FROM conversation_threads WHERE id=%s', (thread['id'],)).fetchone() == (1,)
            assert db.execute('SELECT count(*) FROM conversation_turns').fetchone() == (0,)
