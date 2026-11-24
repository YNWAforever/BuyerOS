"""Run the staff crosswalk against a physical clone of populated, synthetic records."""
import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID, uuid4

import psycopg
from psycopg import sql
import pytest

from buyeros_api.api import auth
from buyeros_api.api.errors import ApiError
from buyeros_api.api.jwks import JwksKeyCache
from buyeros_api.api.verifier import TokenVerifier
from buyeros_api.settings import get_settings
from tests import auth_fixtures as fx
from tests.conftest import SERVICE_ROOT, runtime_role_dsn
from tests.test_buyer_review_db import PROJECT_A, WORKSPACE_A, WORKSPACE_B, _seed_buyer
from tools import prospect_crosswalk as cli


@pytest.fixture
def copy(isolated_seeded, monkeypatch):
    source = isolated_seeded
    buyer = _seed_buyer(source, name='Harbour Group', domain='harbour.example', fit='match', review='accepted')
    second = _seed_buyer(source, name='Harbour Systems', domain='systems.example')
    _seed_buyer(source, name='Harbour Group', domain='different.example')
    _seed_buyer(source, name='Harbour Components Subsidiary', domain='HARBOUR.EXAMPLE')
    _seed_buyer(source, name='No identifier or account')
    actor, member, visible, hidden, unit = [uuid4() for _ in range(5)]
    with psycopg.connect(source) as db:
        for subject, role in [('reviewer','reviewer'), ('viewer','viewer')]:
            user_id = actor if role == 'reviewer' else uuid4()
            db.execute('INSERT INTO users(id,issuer,subject) VALUES(%s,%s,%s)', (user_id,fx.ISSUER,subject))
            db.execute('INSERT INTO memberships(id,workspace_id,user_id,roles,active,version) VALUES(%s,%s,%s,%s,true,1)',
                       (member if role == 'reviewer' else uuid4(), WORKSPACE_A, user_id, [role]))
        for project in (visible,hidden):
            db.execute("INSERT INTO projects(id,workspace_id,name,company_name,offer,markets,language_preferences,version) "
                       "VALUES(%s,%s,'Source project','Fixture','Fixture','{US}','{en}',1)", (project,WORKSPACE_A))
        secret = uuid4()
        db.execute("INSERT INTO companies(id,workspace_id,legal_name,display_name,domain) "
                   "VALUES(%s,%s,'Private Account','Private Account','harbour.example')", (secret,WORKSPACE_A))
        company = db.execute('SELECT company_id FROM project_buyers WHERE id=%s', (buyer,)).fetchone()[0]
        other = db.execute('SELECT company_id FROM project_buyers WHERE id=%s', (second,)).fetchone()[0]
        db.execute("UPDATE companies SET registry_id='HK-EXAMPLE-1' WHERE id=%s", (company,))
        for cid, project in [(company,visible), (other,visible), (secret,hidden)]:
            account, prospect = uuid4(), uuid4()
            db.execute('INSERT INTO commercial_accounts(id,workspace_id,company_id) VALUES(%s,%s,%s)', (account,WORKSPACE_A,cid))
            db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)',
                       (prospect,WORKSPACE_A,project,cid))
            db.execute("INSERT INTO commercial_prospect_links(id,workspace_id,project_id,buyer_id,company_id,account_id,"
                       "buyer_version,reviewer_membership_id,reason) VALUES(%s,%s,%s,%s,%s,%s,1,%s,'Prior review')",
                       (uuid4(),WORKSPACE_A,project,prospect,cid,account,member))
        db.execute("INSERT INTO business_units(id,workspace_id,name) VALUES(%s,%s,'Restricted')", (unit,WORKSPACE_A))
        assign(db, hidden, unit, actor)
        person, list_id = uuid4(), uuid4()
        db.execute('INSERT INTO people(id,workspace_id,company_id) VALUES(%s,%s,%s)', (person,WORKSPACE_A,company))
        db.execute("INSERT INTO contact_points(id,workspace_id,company_id,person_id,type,normalized_value,validity) "
                   "VALUES(%s,%s,%s,%s,'business_email','pilot@example.test','provider_marked_valid')", (uuid4(),WORKSPACE_A,company,person))
        db.execute("INSERT INTO buyer_lists(id,workspace_id,project_id,name) VALUES(%s,%s,%s,'Historical shortlist')",
                   (list_id,WORKSPACE_A,PROJECT_A))
        db.execute('INSERT INTO list_memberships(id,workspace_id,project_id,list_id,buyer_id) VALUES(%s,%s,%s,%s,%s)',
                   (uuid4(),WORKSPACE_A,PROJECT_A,list_id,buyer))
        db.execute("INSERT INTO evidence(id,workspace_id,project_id,company_id,stance,excerpt,is_inference) "
                   "VALUES(%s,%s,%s,%s,'supports','Registry extract',false)", (uuid4(),WORKSPACE_A,PROJECT_A,company))
        db.execute("INSERT INTO outcome_events(id,workspace_id,buyer_id,project_id,stage,source,actor_user_id,occurred_at) "
                   "VALUES(%s,%s,%s,%s,'meeting','manual',%s,now())", (uuid4(),WORKSPACE_A,buyer,PROJECT_A,actor))
    address = urlsplit(source)
    catalog = urlunsplit(address._replace(path='/postgres'))
    name = 'buyeros_test_crosswalk_' + uuid4().hex
    with psycopg.connect(catalog, autocommit=True) as db:
        db.execute(sql.SQL('CREATE DATABASE {} TEMPLATE {}').format(sql.Identifier(name), sql.Identifier(address.path[1:])))
    target = urlunsplit(address._replace(path='/'+name))
    try:
        with psycopg.connect(target, autocommit=True) as db:
            db.execute((SERVICE_ROOT/'tools/prospect_crosswalk_copy.sql').read_text(encoding='utf-8'))
        monkeypatch.setenv('BUYEROS_CROSSWALK_DATABASE_URL',runtime_role_dsn(target))
        monkeypatch.setenv('BUYEROS_CROSSWALK_REVIEWER_TOKEN',fx.make_token(sub='reviewer'))
        monkeypatch.setenv('BUYEROS_AUTH_MODE','auth0')
        monkeypatch.setenv('BUYEROS_AUTH0_ISSUER',fx.ISSUER)
        monkeypatch.setenv('BUYEROS_AUTH0_AUDIENCE',fx.AUDIENCE)
        get_settings.cache_clear()
        def verifier():
            keys = JwksKeyCache(lambda: asyncio.sleep(0,result=fx.jwks_document()),cache_seconds=300)
            return TokenVerifier(keys,issuer=fx.ISSUER,audience=fx.AUDIENCE)
        monkeypatch.setattr(auth,'_verifier_from_settings',verifier)
        yield SimpleNamespace(source=source, dsn=target, buyer=buyer, second=second, member=member, actor=actor,
                              visible=visible, unit=unit)
    finally:
        get_settings.cache_clear()
        assert urlsplit(target).path == '/'+name and name.startswith('buyeros_test_crosswalk_')
        with psycopg.connect(catalog, autocommit=True) as db:
            db.execute(sql.SQL('DROP DATABASE {} WITH (FORCE)').format(sql.Identifier(name)))


def assign(db, project, unit, actor):
    db.execute("INSERT INTO project_unit_reviews(id,workspace_id,project_id,unit_id,project_version,version,reviewed_by,reason) "
               "VALUES(%s,%s,%s,%s,1,1,%s,'Review the source scope')", (uuid4(),WORKSPACE_A,project,unit,actor))


def dry(workspace=WORKSPACE_A):
    return asyncio.run(cli.execute(SimpleNamespace(action='manifest',workspace=UUID(workspace))))


def review(rows):
    return {'workspace_id':WORKSPACE_A, 'batch_id':str(uuid4()), 'rows':[
        {**{k:row[k] for k in ('project_id','buyer_id','account_id','fingerprint')}, 'reason':'Verified exact company identity.'}
        for row in rows]}


def save(path, data):
    path.write_text(json.dumps(data),encoding='utf-8')
    return path


def run(action, path):
    return asyncio.run(cli.execute(SimpleNamespace(action=action,review=path)))['rows']


def records(dsn, tables):
    with psycopg.connect(dsn) as db:
        return [db.execute(sql.SQL('SELECT * FROM {} ORDER BY id').format(sql.Identifier(t))).fetchall() for t in tables]


def test_copy_reconciles_review_replay_reverse_and_preserves_sources(copy, tmp_path):
    protected = ['companies','project_buyers','evidence','fit_assessments','human_reviews','buyer_lists',
                 'list_memberships','outcome_events','commercial_accounts','people','contact_points']
    before = records(copy.source, protected)
    assert all(before) and records(copy.dsn, protected) == before
    prior_links = records(copy.source,['commercial_prospect_links'])
    report = dry()
    assert report['total'] == 7 and report['counts'] == {'already_linked':2,'candidate':2,'ambiguous':2,'unmatched':1}
    ambiguous = [row for row in report['rows'] if row['status']=='ambiguous']
    assert all([r['registry_id'] for r in row['possible_accounts']] == ['HK-EXAMPLE-1'] for row in ambiguous)
    assert 'Private Account' not in json.dumps(report)
    assert records(copy.dsn,['commercial_prospect_links']) == prior_links
    with psycopg.connect(copy.dsn) as db:
        assert db.execute('SELECT count(*) FROM prospect_crosswalk.history').fetchone() == (0,)
        assert db.execute('SELECT count(*) FROM audit_events').fetchone() == (0,)
    candidates = sorted((r for r in report['rows'] if r['status']=='candidate'),key=lambda r:r['buyer_id']!=copy.buyer)
    batch = review(candidates)
    path = tmp_path/'review.json'
    # Simulate interruption after the first committed prospect, then replay the full file.
    first = run('apply',save(path,{**batch,'rows':batch['rows'][:1]}))[0]
    assert first['status'] == 'applied'
    applied = run('apply',save(path,batch))
    assert [r['status'] for r in applied] == ['replayed','applied']
    assert applied[0]['link_id'] == first['link_id']
    assert [r['status'] for r in run('apply',path)] == ['replayed','replayed']
    assert dry()['counts'] == {**report['counts'],'already_linked':4,'candidate':0}
    withdrawal = {**batch,'rows':[{**batch['rows'][0], 'link_id':first['link_id'], 'reason':'Withdraw mistaken project association.'}]}
    result = run('reverse',save(path,withdrawal))[0]
    assert result['status']=='reversed' and run('reverse',path)==[result]
    assert [r['status'] for r in run('apply',save(path,batch))] == ['reversed','replayed']
    assert dry()['counts'] == {**report['counts'],'already_linked':3,'candidate':1}
    assert records(copy.source,protected)==records(copy.dsn,protected)==before
    assert records(copy.source,['commercial_prospect_links'])==prior_links
    with psycopg.connect(copy.dsn) as db:
        assert db.execute('SELECT action,count(*) FROM prospect_crosswalk.history GROUP BY action ORDER BY action').fetchall()==[('applied',2),('reversed',1)]
        assert db.execute("SELECT count(*) FROM audit_events WHERE action LIKE 'commercial.crosswalk_%'").fetchone()==(3,)
        assert db.execute('SELECT DISTINCT actor_id FROM prospect_crosswalk.history').fetchall()==[(copy.actor,)]
        assert db.execute("SELECT evidence->>'buyer_id' FROM prospect_crosswalk.history WHERE action='reversed'").fetchone()==(copy.buyer,)


def test_refuses_weak_stale_revoked_and_unreviewed_rows(copy,tmp_path,monkeypatch):
    path=tmp_path/'review.json'
    report=dry()
    candidate=next(r for r in report['rows'] if r['buyer_id']==copy.buyer)
    ambiguous=next(r for r in report['rows'] if r['status']=='ambiguous')
    proposed=review([{**ambiguous,'account_id':candidate['account_id']}])
    assert run('apply',save(path,proposed))[0]['code']=='REVIEW_REQUIRED'
    batch=review([candidate])
    with psycopg.connect(copy.dsn) as db:
        db.execute("UPDATE companies SET registry_id='corrected' WHERE id=%s",(candidate['company_id'],))
    assert run('apply',save(path,batch))[0]['code']=='STALE_REVISION'
    fresh=next(r for r in dry()['rows'] if r['buyer_id']==copy.buyer)
    batch=review([fresh])
    with psycopg.connect(copy.dsn) as db:
        assign(db,copy.visible,copy.unit,copy.actor)
    assert run('apply',save(path,batch))[0]['code']=='REVIEW_REQUIRED'
    assert dry()['counts']['candidate']==0
    with pytest.raises(ApiError,match='workspace not found'):
        dry(WORKSPACE_B)
    monkeypatch.setenv('BUYEROS_CROSSWALK_REVIEWER_TOKEN',fx.make_token(sub='viewer'))
    assert run('apply',path)[0]['code']=='PERMISSION_DENIED'
    monkeypatch.setenv('BUYEROS_CROSSWALK_REVIEWER_TOKEN','invalid')
    with pytest.raises(ApiError,match='token rejected'):
        dry()
    with psycopg.connect(copy.dsn) as db:
        assert db.execute('SELECT count(*) FROM prospect_crosswalk.history').fetchone()==(0,)


def test_concurrent_reviews_and_withdrawal_of_a_used_link(copy,tmp_path):
    row=next(r for r in dry()['rows'] if r['buyer_id']==copy.buyer)
    batch=review([row]); path=save(tmp_path/'review.json',batch)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(lambda _:run('apply',path)[0],range(2)))
    assert sorted(r['status'] for r in results)==['applied','replayed']
    assert results[0]['link_id']==results[1]['link_id']
    with psycopg.connect(copy.dsn) as db:
        db.execute("INSERT INTO commercial_opportunities(id,workspace_id,project_id,account_id,owner_membership_id,name,offer,stage,currency,next_action) "
                   "VALUES(%s,%s,%s,%s,%s,'Pilot','Trial','qualified','HKD','Follow up')",(uuid4(),WORKSPACE_A,PROJECT_A,row['account_id'],copy.member))
    original=records(copy.dsn,['commercial_prospect_links','commercial_opportunities'])
    decision={**batch['rows'][0], 'link_id':results[0]['link_id'], 'reason':'Correct mistaken approval.'}
    assert run('reverse',save(path,{**batch,'rows':[decision]}))[0]['code']=='LINK_IN_USE'
    assert run('reverse',save(path,{**batch,'batch_id':str(uuid4()),'rows':[decision]}))[0]['code']=='NO_CURRENT_RECEIPT'
    assert original==records(copy.dsn,['commercial_prospect_links','commercial_opportunities'])
    with psycopg.connect(copy.dsn) as db:
        assert db.execute('SELECT action FROM prospect_crosswalk.history').fetchall()==[('applied',)]
