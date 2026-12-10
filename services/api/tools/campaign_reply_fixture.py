"""Fictional commercial identities and original-reference inbound email for the local rehearsal."""
from datetime import timedelta
from uuid import UUID, uuid5

from psycopg.types.json import Jsonb
from sqlalchemy import text

from buyeros_api.api.errors import ApiError
from buyeros_api.services.campaign_replies import ProviderReply, receive


def seed_accounts(db, workspace, project, reviewer, owner, *, reviewed_buyers=None):
    catalog = db.execute('SELECT catalog FROM campaign_pilot.libraries WHERE workspace_id=%s AND project_id=%s FOR UPDATE',
                         (workspace, project)).fetchone()[0]
    for index, contact in enumerate(catalog['contacts'][:2]):
        identity = UUID(contact['id'])
        company, buyer, account, link, opportunity = [uuid5(identity, key) for key in ('company','buyer','account','link','opportunity')]
        name = contact['company']
        if reviewed_buyers:
            buyer = UUID(reviewed_buyers[index])
            company, name = db.execute('SELECT b.company_id,c.display_name FROM project_buyers b JOIN companies c '
                'ON c.id=b.company_id AND c.workspace_id=b.workspace_id WHERE b.id=%s AND b.workspace_id=%s AND b.project_id=%s',
                (buyer, workspace, project)).fetchone()
            contact['company'] = name
        else:
            db.execute('INSERT INTO companies(id,workspace_id,legal_name,display_name) VALUES(%s,%s,%s,%s)', (company,workspace,name,name))
            db.execute('INSERT INTO project_buyers(id,workspace_id,project_id,company_id) VALUES(%s,%s,%s,%s)', (buyer,workspace,project,company))
        db.execute('INSERT INTO commercial_accounts(id,workspace_id,company_id) VALUES(%s,%s,%s)', (account,workspace,company))
        db.execute('INSERT INTO commercial_prospect_links(id,workspace_id,project_id,buyer_id,company_id,account_id,buyer_version,'
                   "reviewer_membership_id,reason) VALUES(%s,%s,%s,%s,%s,%s,1,%s,'Reviewed fictional contact identity')",
                   (link,workspace,project,buyer,company,account,reviewer))
        db.execute('INSERT INTO commercial_opportunities(id,workspace_id,project_id,account_id,owner_membership_id,name,offer,stage,currency,next_action) '
                   "VALUES(%s,%s,%s,%s,%s,%s,'Wholesale samples','discovery','SGD','Confirm sample quantities')",
                   (opportunity,workspace,project,account,owner,f'{name} sample order'))
        contact['account_id'] = str(account)
    db.execute('UPDATE campaign_pilot.libraries SET catalog=%s WHERE workspace_id=%s AND project_id=%s', (Jsonb(catalog),workspace,project))


async def deliver_sample_reply(session, workspace, project, connection, request_id):
    params = {'ws': workspace, 'project': project, 'connection': connection, 'request': request_id}
    row = (await session.execute(text('SELECT r.recorded_at,d.recipient_id,h.snapshot FROM campaign_pilot.receipts r '
        'JOIN campaign_pilot.deliveries d USING (workspace_id,project_id,connection_id,request_id) '
        'JOIN campaign_pilot.history h ON (h.workspace_id,h.project_id,h.campaign_id,h.version)=(d.workspace_id,d.project_id,d.campaign_id,d.revision) '
        'WHERE r.workspace_id=:ws AND r.project_id=:project AND r.connection_id=:connection AND r.request_id=:request'), params)).mappings().one_or_none()
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'Fictional provider has no receipt for this message')
    recipient = next(c for c in row['snapshot']['recipients'] if c['id'] == str(row['recipient_id']))
    event = ProviderReply(event_id=f'reply-{request_id}', request_id=request_id, received_at=row['recorded_at'] + timedelta(seconds=1),
                          sender=recipient['email'], subject='Re: ' + recipient['subject'],
                          body='Please send the wholesale sample quantities and lead times.')
    return await receive(session, workspace, project, connection, event)
