"""Install the owned, fictional CRM matching rehearsal on a disposable database."""
from uuid import UUID, uuid5

import psycopg
from psycopg.types.json import Jsonb

from tests.conftest import _require_disposable_test_dsn
from tools.pilot_schema import install_schema


def install(dsn, workspace, project, reviewer, memberships):
    _require_disposable_test_dsn(dsn)
    unit, connection, company, buyer, account, link, review = (
        uuid5(UUID(str(project)), name) for name in ('crm-unit', 'crm-connection', 'crm-company', 'crm-buyer',
                                                     'crm-account', 'crm-account-link', 'crm-project-review'))
    with psycopg.connect(dsn) as db:
        install_schema(db, 'crm_pilot', 'crm_matching_pilot.sql', 'crm_matching_pilot_fixture.sql')
        db.execute("INSERT INTO business_units(id,workspace_id,name) VALUES(%s,%s,'Fixture exports')", (unit,workspace))
        db.execute('INSERT INTO project_unit_reviews(id,workspace_id,project_id,unit_id,project_version,version,reviewed_by,reason) '
                   "SELECT %s,%s,id,%s,version,1,%s,'Pilot scope reviewed' FROM projects WHERE workspace_id=%s AND id=%s",
                   (review,workspace,unit,reviewer,workspace,project))
        for member in memberships:
            db.execute('INSERT INTO planned_unit_grants(id,workspace_id,unit_id,membership_id,membership_version,version,active,reviewed_by,reason) '
                       "SELECT %s,%s,%s,id,version,1,true,%s,'Fictional pilot grant' FROM memberships WHERE workspace_id=%s AND id=%s",
                       (uuid5(unit,str(member)),workspace,unit,reviewer,workspace,member))
        db.execute('INSERT INTO companies(id,workspace_id,legal_name,display_name,registry_id,domain) '
                   "VALUES(%s,%s,'Harbour Supply','Harbour Supply','SG-FIXTURE-103','harbour-sg.example.test')", (company,workspace))
        db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)', (buyer,workspace,project,company))
        db.execute('INSERT INTO commercial_accounts(id,workspace_id,company_id) VALUES(%s,%s,%s)', (account,workspace,company))
        db.execute('INSERT INTO commercial_prospect_links(id,workspace_id,project_id,buyer_id,company_id,account_id,buyer_version,reviewer_membership_id,reason) '
                   "VALUES(%s,%s,%s,%s,%s,%s,1,%s,'Reviewed fictional company registry')", (link,workspace,project,buyer,company,account,memberships[0]))
        db.execute("INSERT INTO crm_pilot.connections VALUES(%s,%s,%s,'Fictional CRM')", (workspace,unit,connection))
        for external_id, registry, country, domain in (('sg-103','SG-FIXTURE-103','SG','harbour-sg.example.test'),
                                                        ('hk-204','HK-FIXTURE-204','HK','harbour-hk.example.test')):
            db.execute("INSERT INTO crm_pilot.company_snapshots VALUES(%s,%s,%s,'company',%s,1,'2026-11-24T09:00:00+08:00',"
                       "'Harbour Supply',%s,%s,%s)", (workspace,unit,connection,external_id,registry,country,domain))
        deal = {'name':'Existing wholesale deal', 'offer':'Initial carton samples', 'currency':'SGD',
                'stage':'Qualification', 'owner':'CRM sales desk'}
        db.execute('INSERT INTO crm_pilot.deal_snapshots(workspace_id,unit_id,connection_id,external_id,company_external_id,'
                   'revision,source_at,name,offer,currency,stage,owner) '
                   "VALUES(%s,%s,%s,'existing-sg','sg-103',1,'2026-11-24T09:00:00+08:00',%s,%s,%s,%s,%s)",
                   (workspace,unit,connection,*deal.values()))
        db.execute("INSERT INTO crm_pilot.fake_deals VALUES(%s,%s,%s,'existing-sg','sg-103',%s)",
                   (workspace,unit,connection,Jsonb(deal)))
    return unit, connection, account
