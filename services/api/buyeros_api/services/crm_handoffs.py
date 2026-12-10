"""Revision-bound CRM requests for the disposable connector rehearsal."""
from uuid import uuid4

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import bindparam

from ..api.deps import permission_for_roles
from ..api.errors import ApiError
from ..db.buyers import Company
from ..db.commercial import CommercialAccount, CommercialProspectLink
from ..db.models import Membership
from ..db.session import tenant_session
from .commercial_service import account_records, load_opportunity, require_project
from .confirm_service import request_fingerprint
from .project_access import current_project_unit, lock_unit_access, project_access_allowed, unit_access_fixture

CONNECTION = 'workspace_id=:ws AND unit_id=:unit AND connection_id=:connection'
ACCOUNT = f'{CONNECTION} AND project_id=:project AND account_id=:account'
OPPORTUNITY = f'{ACCOUNT} AND opportunity_id=:opportunity'
FIELDS = ('name', 'offer', 'currency', 'stage', 'owner')
REVIEW_PERMISSION = 'linkCommercialProspect'


async def current_unit(session, params):
    return await current_project_unit(session, params['ws'], params['project'])


async def account_evidence(session, params):
    query = account_records(params['ws'], params['project']).where(CommercialAccount.id == params['account']).with_only_columns(
        Company.legal_name, Company.registry_id, Company.domain, CommercialProspectLink.id.label('link_id'),
        CommercialProspectLink.created_at.label('reviewed_at'))
    row = (await session.execute(query)).mappings().one_or_none()
    if row is None:
        raise ApiError(404, 'NOT_FOUND', 'commercial account not found in the project')
    return {**row, 'link_id': str(row['link_id']), 'reviewed_at': row['reviewed_at'].isoformat()}


async def lock_connection(session, params):
    await session.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:lock,0))'),
        {'lock': f'crm-match:{params["ws"]}:{params["unit"]}:{params["connection"]}'})


async def opportunity(session, params, *, write=False):
    return await load_opportunity(session, params['ws'], params['project'], params['account'], params['opportunity'], write=write)


async def preview(session, params, source, link_id=None):
    if await current_unit(session, params) != params['unit']:
        raise ApiError(404, 'NOT_FOUND', 'CRM handoff unavailable')
    match = (await session.execute(text(f'''SELECT version, external_id, source_revision, local_evidence FROM crm_pilot.match_reviews
        WHERE {ACCOUNT} ORDER BY version DESC LIMIT 1'''), params)).mappings().one_or_none()
    if match is None or match['local_evidence'] != await account_evidence(session, params):
        return {'comparison': None, 'candidates': []}
    scope = {**params, 'company': match['external_id']}
    company = (await session.execute(text(f'''SELECT legal_name,registry_id,revision FROM crm_pilot.company_snapshots
        WHERE {CONNECTION} AND record_type='company' AND external_id=:company ORDER BY revision DESC LIMIT 1'''), scope)).mappings().one()
    if company['revision'] != match['source_revision']:
        return {'comparison': None, 'candidates': []}
    fields = ','.join(FIELDS)
    rows = (await session.execute(text(f'''WITH latest AS (
        SELECT DISTINCT ON (external_id) external_id,company_external_id,revision,source_at,{fields}
        FROM crm_pilot.deal_snapshots WHERE {CONNECTION} AND record_type='deal'
        ORDER BY external_id,revision DESC
    ) SELECT * FROM latest WHERE company_external_id=:company ORDER BY external_id'''), scope)).mappings().all()
    destination = next((dict(row) for row in rows if row['external_id'] == link_id), None)
    if link_id is not None and destination is None:
        raise ApiError(404, 'NOT_FOUND', 'CRM deal not found on the reviewed company')
    if destination:
        destination['source_at'] = destination['source_at'].isoformat()
    local = {'name': source.name, 'offer': source.offer, 'currency': source.currency, 'stage': source.stage,
             'owner': str(source.owner_membership_id)}
    comparison = {
        'connection': await session.scalar(text('SELECT label FROM crm_pilot.connections WHERE workspace_id=:ws AND unit_id=:unit AND id=:connection'), params),
        'company': {'external_id': match['external_id'], **company}, 'match_version': match['version'], 'opportunity_version': source.version,
        'action': 'link' if destination else 'create', 'deal': destination,
        'fields': [{'field': key, 'local': local[key], 'remote': destination[key] if destination else None,
                    'owner': 'crm' if key in ('stage', 'owner') else 'local',
                    'send': destination is None and key in ('name', 'offer', 'currency')} for key in FIELDS],
    }
    return {'comparison': comparison, 'digest': request_fingerprint(comparison),
            'candidates': [{'id': row['external_id'], 'name': row['name']} for row in rows]}


async def request_row(session, params, *, request_id=None, lock=False):
    exact = 'AND request_id=:request' if request_id is not None else ''
    row = (await session.execute(text(f'''SELECT request_id,approved_by,approved_at,preview,digest,state,remote_deal_id,reconciled_at
        FROM crm_pilot.handoffs WHERE {OPPORTUNITY} {exact}
        ORDER BY approved_at DESC,request_id LIMIT 1 {'FOR UPDATE' if lock else ''}'''),
        {**params, 'request': request_id})).mappings().one_or_none()
    return dict(row) if row is not None else None


async def queue(session, params, actor, command):
    # Same lock order as the worker, after the unit and project locks.
    source = await opportunity(session, params, write=True)
    await lock_connection(session, params)
    prior = await request_row(session, params)
    if prior and prior['state'] in ('queued', 'unknown', 'accepted'):
        deal = prior['preview']['deal']
        if prior['digest'] == command.digest and command.link_id == (deal['external_id'] if deal else None):
            return prior
        raise ApiError(409, 'CRM_HANDOFF_CONFLICT', 'This opportunity already has a CRM handoff.')
    prepared = await preview(session, params, source, command.link_id)
    approved = prepared['comparison']
    if not approved or prepared['digest'] != command.digest:
        raise ApiError(412, 'STALE_REVISION', 'Reopen the comparison before approving the CRM handoff.')
    if command.link_id and await session.scalar(text(f'''SELECT 1 FROM crm_pilot.handoffs WHERE {CONNECTION}
        AND link_id=:link AND state IN ('queued','unknown','accepted')'''), {**params, 'link': command.link_id}):
        raise ApiError(409, 'CRM_HANDOFF_CONFLICT', 'This CRM deal already has a local handoff.')
    request_id = uuid4()
    await session.execute(text('''INSERT INTO crm_pilot.handoffs
        (request_id,workspace_id,project_id,account_id,opportunity_id,opportunity_version,unit_id,connection_id,match_version,approved_by,preview,digest,link_id)
        VALUES (:request,:ws,:project,:account,:opportunity,:version,:unit,:connection,:match,:actor,:preview,:digest,:link)''')
        .bindparams(bindparam('preview', type_=JSONB)),
        {**params, 'request': request_id, 'version': source.version, 'match': approved['match_version'], 'actor': actor,
         'preview': approved, 'digest': command.digest, 'link': command.link_id})
    return await request_row(session, params, request_id=request_id)


async def process(engine, provider, params, request_id):
    token = unit_access_fixture.set(params['ws'])
    try:
        async with tenant_session(engine, params['ws']) as session:
            await lock_unit_access(session, params['ws'])
            try:
                await require_project(session, params['ws'], params['project'], write=True)
                active = True
            except ApiError as exc:
                if exc.code != 'INVALID_STATE':
                    raise
                active = False
            source = await opportunity(session, params, write=True)
            await lock_connection(session, params)
            row = await request_row(session, params, request_id=request_id, lock=True)
            if row is None:
                raise ApiError(404, 'NOT_FOUND', 'CRM handoff not found')
            if row['state'] not in ('queued', 'unknown'):
                return row['state']
            deal = await provider.lookup(request_id, row['digest'])
            if deal:
                return await record_state(session, params, request_id, 'accepted', deal)
            if row['state'] == 'unknown':
                return 'unknown'
            paused = await session.scalar(text('SELECT paused FROM crm_pilot.connections WHERE workspace_id=:ws AND unit_id=:unit AND id=:connection'), params)
            if paused:
                return 'paused'
            roles = await session.scalar(select(Membership.roles).where(Membership.workspace_id == params['ws'],
                Membership.user_id == row['approved_by'], Membership.active.is_(True)))
            if not active or not permission_for_roles(roles or [], REVIEW_PERMISSION) or not await project_access_allowed(
                session, params['ws'], params['project'], row['approved_by'],
            ) or await current_unit(session, params) != params['unit']:
                return await record_state(session, params, request_id, 'superseded')
            approved_deal = row['preview']['deal']
            try:
                current = await preview(session, params, source, approved_deal['external_id'] if approved_deal else None)
            except ApiError as exc:
                if exc.status_code != 404:
                    raise
                current = {}
            if current.get('digest') != row['digest']:
                return await record_state(session, params, request_id, 'superseded')
            status, deal_id = await provider.submit(request_id, row['digest'], row['preview'])
            return await record_state(session, params, request_id, status, deal_id)
    finally:
        unit_access_fixture.reset(token)


async def record_state(session, params, request_id, state, deal_id=None):
    await session.execute(text(f'''UPDATE crm_pilot.handoffs SET state=:state,remote_deal_id=:deal,
        reconciled_at=CASE WHEN :state='accepted' THEN clock_timestamp() END WHERE {OPPORTUNITY} AND request_id=:request'''),
        {**params, 'request': request_id, 'state': state, 'deal': deal_id})
    return state
