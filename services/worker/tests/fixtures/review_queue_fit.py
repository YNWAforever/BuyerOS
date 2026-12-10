"""Two unassessed prospects and a pending fit stage for the R1 browser case."""
import asyncio
from hashlib import sha256
import json
import sys
from uuid import UUID, uuid4

import psycopg
from psycopg.types.json import Jsonb
from langgraph.checkpoint.memory import MemorySaver
from sqlalchemy.ext.asyncio import create_async_engine

from buyeros_api.db.icp import canonical_hash
from buyeros_worker.fit_runner import FitDomainRunner
from buyeros_worker.research_graph import build_research_graph, checkpoint_config
from tests.controlled_policy_fixtures import api_fixture_helpers, fixture_research_binding
from tests.fixtures.run_browser_research import WORKSPACE, owner_dsn


OPERATOR = UUID('e0000000-0000-4000-8000-000000000002')
PROJECT_NAME = 'R1 fit return fixture'


def seed(dsn):
    project, run, icp, target, adjacent, source, evidence = (uuid4() for _ in range(7))
    requirement = str(uuid4())
    content = {'markets': ['US'], 'languages': ['en'], 'buyer_types': ['distributor'],
               'desired_roles': [], 'offer_facts': [],
               'requirements': [{'id': requirement, 'category': 'must', 'hard_exclusion': False,
                                 'text': 'Industrial sensor distributor'}]}
    snapshot = {'actor_id': str(OPERATOR), 'offer_revision': 1, 'icp_content_hash': canonical_hash(content)}
    excerpt = 'The fictional catalog distributes industrial sensors.'
    digest = sha256(excerpt.encode()).hexdigest()
    with psycopg.connect(dsn) as db:
        db.execute("INSERT INTO projects(id,workspace_id,name,company_name,offer,markets,language_preferences,version) "
                   "VALUES (%s,%s,%s,'Fictional seller','Industrial sensors','{US}','{en}',1)",
                   (project, WORKSPACE, PROJECT_NAME))
        db.execute('INSERT INTO icp_versions(id,workspace_id,project_id,number,content,content_hash,'
                   'basis_offer_revision,approved_at,approved_by) VALUES (%s,%s,%s,1,%s,%s,1,now(),%s)',
                   (icp, WORKSPACE, project, Jsonb(content), snapshot['icp_content_hash'], OPERATOR))
        db.execute('UPDATE projects SET active_icp_version_id=%s WHERE workspace_id=%s AND id=%s',
                   (icp, WORKSPACE, project))
        db.execute("INSERT INTO search_runs(id,workspace_id,project_id,icp_version_id,status,stage,limits,"
                   "target_companies,raw_result_count,execution_snapshot) VALUES (%s,%s,%s,%s,'running','fit','{}',1,1,%s)",
                   (run, WORKSPACE, project, icp, Jsonb(snapshot)))
        for buyer, label in [(target, 'Alpha'), (adjacent, 'Beta')]:
            company = uuid4()
            name = f'{label} Fixture Buyer'
            db.execute('INSERT INTO companies(id,workspace_id,legal_name,display_name,domain) VALUES (%s,%s,%s,%s,%s)',
                       (company, WORKSPACE, name, name, f'{label.lower()}-{project.hex}.example.test'))
            db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES (%s,%s,%s,%s)',
                       (buyer, WORKSPACE, project, company))
            if buyer == target:
                db.execute("INSERT INTO source_documents(id,workspace_id,project_id,run_id,permission_purpose,canonical_url,"
                           "digest,retrieved_at,language,storage_mode,excerpt,retention_until) VALUES "
                           "(%s,%s,%s,%s,'account_research','https://fixture.example.test/catalog',%s,now(),'en',"
                           "'excerpt_only',%s,now()+interval '1 day')", (source, WORKSPACE, project, run, digest, excerpt))
                db.execute("INSERT INTO evidence(id,workspace_id,project_id,run_id,company_id,source_document_id,requirement_id,"
                           "stance,excerpt,is_inference,observed_at,content_hash) VALUES (%s,%s,%s,%s,%s,%s,%s,'supports',%s,false,now(),%s)",
                           (evidence, WORKSPACE, project, run, company, source, requirement, excerpt, digest))
    api_fixture_helpers().approve_research_fixture(dsn, WORKSPACE, project, domains=('fixture.example.test',),
        search=fixture_research_binding('search'), transaction_role=True, countries=('US',))
    return {'project': project, 'run': run, 'target': target, 'adjacent': adjacent, 'evidence': evidence}


async def assess(dsn, project, run, buyer):
    with psycopg.connect(dsn) as db:
        scope = db.execute('SELECT 1 FROM projects p JOIN search_runs r ON r.workspace_id=p.workspace_id '
                           'AND r.project_id=p.id JOIN project_buyers b ON b.workspace_id=p.workspace_id '
                           'AND b.project_id=p.id WHERE p.workspace_id=%s AND p.id=%s AND p.name=%s '
                           'AND r.id=%s AND b.id=%s', (WORKSPACE, project, PROJECT_NAME, run, buyer)).fetchone()
        if scope != (1,):
            raise ValueError('expected a buyer and fit run from the same R1 fixture project')
    runtime = api_fixture_helpers().runtime_role_dsn(dsn)
    engine = create_async_engine(runtime.replace('postgresql://', 'postgresql+psycopg://', 1))
    try:
        graph = build_research_graph(MemorySaver(), FitDomainRunner(engine, WORKSPACE, run, buyer))
        result = await graph.ainvoke({'workspace_id': str(WORKSPACE), 'run_id': str(run), 'buyer_id': str(buyer),
                                     'workflow_version': 'fit-v1', 'attempt': 1},
                                    checkpoint_config(str(WORKSPACE), str(run), 'fit-v1', 1, buyer))
    finally:
        await engine.dispose()
    with psycopg.connect(dsn) as db:
        row = db.execute('SELECT project_buyer_id,verdict,evidence_ids FROM fit_assessments WHERE workspace_id=%s '
                         'AND project_id=%s AND run_id=%s AND id=%s',
                         (WORKSPACE, project, run, result['assessment_id'])).fetchone()
        if row is None:
            raise ValueError('worker assessment missing after commit')
    return {'buyer': row[0], 'verdict': row[1], 'evidence_ids': row[2]}


if __name__ == '__main__':
    if sys.argv[1:] == ['seed']:
        report = seed(owner_dsn())
    elif len(sys.argv) == 5 and sys.argv[1] == 'assess':
        task = assess(owner_dsn(), *(UUID(arg) for arg in sys.argv[2:]))
        report = asyncio.run(task, loop_factory=asyncio.SelectorEventLoop) if sys.platform == 'win32' else asyncio.run(task)
    else:
        raise SystemExit('usage: review_queue_fit seed | assess PROJECT RUN BUYER')
    print(json.dumps(report, default=str))
