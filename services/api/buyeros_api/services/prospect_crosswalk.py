"""Review existing prospects against accounts visible to the reviewer on a database copy."""
from collections import defaultdict
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import and_, bindparam, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError

from ..api.commercial_schemas import ProspectLinkInput, TrimmedText
from ..api.deps import permission_for_roles, read_current_membership
from ..api.errors import ApiError
from ..db.buyers import Company, ProjectBuyer
from ..db.commercial import CommercialAccount, CommercialProspectLink
from ..db.icp import canonical_hash
from ..db.session import tenant_session
from .audit_service import append_audit
from .commercial_service import link_prospect, require_project
from .membership_admin import lock_membership_admin
from .project_access import allowed_project


class Decision(BaseModel):
    model_config = ConfigDict(extra='forbid')
    project_id: UUID
    buyer_id: UUID
    account_id: UUID
    fingerprint: str = Field(pattern=r'^sha256:[0-9a-f]{64}$')
    reason: TrimmedText = Field(min_length=3, max_length=1000)


class Withdrawal(Decision):
    link_id: UUID


class ReviewedBatch(BaseModel):
    model_config = ConfigDict(extra='forbid')
    workspace_id: UUID
    batch_id: UUID
    rows: list[Decision] = Field(min_length=1, max_length=100)

    @field_validator('rows')
    @classmethod
    def distinct_buyers(cls, rows):
        if len({r.buyer_id for r in rows}) != len(rows):
            raise ValueError('duplicate prospect in batch')
        return rows


class WithdrawalBatch(ReviewedBatch):
    rows: list[Withdrawal] = Field(min_length=1, max_length=100)


async def reviewer(session, workspace, principal, *, write=False):
    role, db = (await session.execute(text('SELECT current_user,current_database()'))).one()
    if role != 'buyeros_api' or not db.startswith('buyeros_test_crosswalk_'):
        raise ApiError(403, 'WRONG_DATABASE', 'a disposable crosswalk copy and API login are required')
    if write:
        # Order copy-only crosswalk mutations with grant changes and other withdrawals.
        await lock_membership_admin(session, workspace)
    member = await read_current_membership(session, workspace_id=workspace, principal=principal)
    if not permission_for_roles(member['roles'], 'linkCommercialProspect'):
        raise ApiError(403, 'PERMISSION_DENIED', 'current reviewer required')
    return member['user_id']


def prospects_query(workspace, actor):
    return select(ProjectBuyer, Company, CommercialProspectLink).join(Company, and_(
        Company.workspace_id == workspace, Company.id == ProjectBuyer.company_id,
    )).outerjoin(CommercialProspectLink, and_(CommercialProspectLink.workspace_id == workspace,
        CommercialProspectLink.buyer_id == ProjectBuyer.id, CommercialProspectLink.project_id == ProjectBuyer.project_id,
    )).where(ProjectBuyer.workspace_id == workspace, allowed_project(workspace, ProjectBuyer.project_id, actor))


def accounts_query(workspace, actor):
    return select(CommercialAccount, Company).join(Company, and_(Company.workspace_id == workspace,
        Company.id == CommercialAccount.company_id)).join(CommercialProspectLink, and_(
        CommercialProspectLink.workspace_id == workspace, CommercialProspectLink.account_id == CommercialAccount.id,
    )).where(CommercialAccount.workspace_id == workspace, allowed_project(workspace, CommercialProspectLink.project_id, actor))


def company_evidence(company):
    return {'company_id': str(company.id), 'legal_name': company.legal_name, 'display_name': company.display_name,
            'registry_id': company.registry_id, 'domain': company.domain}


def hint_keys(company):
    for kind, value in [('name', company.legal_name), ('name', company.display_name), ('domain', company.domain)]:
        if value and value.strip():
            yield kind, ' '.join(value.casefold().split())


def manifest_row(workspace, buyer, company, link, exact_account, hints):
    account_id = link.account_id if link else exact_account
    if link:
        status = 'already_linked'
    elif exact_account:
        status = 'candidate'
    else:
        status = 'ambiguous' if hints else 'unmatched'
    evidence = {'workspace_id': str(workspace), 'project_id': str(buyer.project_id), 'buyer_id': str(buyer.id),
                'buyer_version': buyer.version, **company_evidence(company), 'status': status,
                'account_id': str(account_id) if account_id else None,
                'link_id': str(link.id) if link else None, 'possible_accounts': hints}
    return {**evidence, 'fingerprint': canonical_hash(evidence)}


async def manifest(engine, workspace, principal):
    # Both queries see the same assignments, grants and account links.
    snapshot = engine.execution_options(isolation_level='REPEATABLE READ')
    async with tenant_session(snapshot, workspace, read_only=True) as session:
        actor = await reviewer(session, workspace, principal)
        exact, hints, catalog = {}, defaultdict(set), {}
        for account, company in await session.execute(accounts_query(workspace, actor).distinct()):
            exact[company.id] = account.id
            catalog[account.id] = {'account_id': str(account.id), **company_evidence(company)}
            for key in hint_keys(company):
                hints[key].add(account.id)
        rows = []
        for buyer, company, link in await session.execute(prospects_query(workspace, actor).order_by(ProjectBuyer.project_id, ProjectBuyer.id)):
            possible = set()
            if not link and company.id not in exact:
                for key in hint_keys(company):
                    possible.update(hints[key])
            rows.append(manifest_row(workspace, buyer, company, link, exact.get(company.id), [catalog[i] for i in sorted(possible)]))
        counts = dict.fromkeys(('already_linked', 'candidate', 'ambiguous', 'unmatched'), 0)
        for row in rows:
            counts[row['status']] += 1
        return {'workspace_id': str(workspace), 'total': len(rows), 'counts': counts, 'rows': rows}


async def process_row(session, batch, row, principal, reverse):
    ws = batch.workspace_id
    actor = await reviewer(session, ws, principal, write=True)
    # Serialize reviews and replay on the same prospect, including the existing interactive link path.
    current = (await session.execute(prospects_query(ws, actor).where(ProjectBuyer.project_id == row.project_id,
        ProjectBuyer.id == row.buyer_id).with_for_update(of=[ProjectBuyer, Company]))).one_or_none()
    if not current:
        raise ApiError(404, 'NOT_FOUND', 'prospect not found')
    buyer, company, link = current
    params = {'workspace_id': ws, 'batch_id': batch.batch_id, 'buyer_id': row.buyer_id}
    history = (await session.execute(text('SELECT * FROM prospect_crosswalk.history '
        'WHERE workspace_id=:workspace_id AND batch_id=:batch_id AND buyer_id=:buyer_id'), params)).mappings()
    receipts = {entry['action']: entry for entry in history}
    prior = receipts.get('applied')
    if prior:
        if (prior['evidence_digest'] != row.fingerprint or prior['account_id'] != row.account_id or
                (reverse and prior['link_id'] != row.link_id) or (not reverse and prior['reason'] != row.reason)):
            raise ApiError(409, 'REVIEW_CONFLICT', 'batch row differs from its receipt')
        if 'reversed' in receipts:
            if reverse and receipts['reversed']['reason'] != row.reason:
                raise ApiError(409, 'REVIEW_CONFLICT', 'withdrawal reason differs from its receipt')
            return {'status': 'reversed', 'link_id': str(prior['link_id'])}
        if not reverse:
            if not link or link.id != prior['link_id']:
                raise ApiError(409, 'NO_CURRENT_RECEIPT', 'the recorded association is no longer current')
            return {'status': 'replayed', 'link_id': str(prior['link_id'])}
    await require_project(session, ws, row.project_id, write=True)
    if reverse:
        if not prior or not link or link.id != prior['link_id']:
            raise ApiError(409, 'NO_CURRENT_RECEIPT', 'this batch does not own the current association')
        evidence, link_id, action = prior['evidence'], link.id, 'reversed'
    else:
        # The workspace lock holds grant changes and withdrawals until this transaction commits.
        source = (await session.execute(accounts_query(ws, actor).where(CommercialAccount.company_id == company.id,
            CommercialAccount.id == row.account_id).limit(1))).first()
        if link or not source:
            raise ApiError(409, 'REVIEW_REQUIRED', 'current prospect requires another review')
        evidence = manifest_row(ws, buyer, company, None, row.account_id, [])
        if evidence['fingerprint'] != row.fingerprint:
            raise ApiError(412, 'STALE_REVISION', 'reviewed prospect or company evidence changed')
        result = await link_prospect(session, ws, row.project_id, actor,
            ProspectLinkInput(buyer_id=buyer.id, reason=row.reason), buyer.version)
        link_id, action = UUID(result['link_id']), 'applied'
    await session.execute(text('INSERT INTO prospect_crosswalk.history '
        '(workspace_id,batch_id,buyer_id,project_id,company_id,account_id,link_id,actor_id,action,evidence_digest,reason,evidence) '
        'VALUES (:workspace_id,:batch_id,:buyer_id,:project,:company,:account,:link,:actor,:action,:digest,:reason,:evidence)'
        ).bindparams(bindparam('evidence', type_=JSONB)), {**params, 'project': row.project_id, 'company': company.id,
        'account': row.account_id, 'link': link_id, 'actor': actor, 'action': action, 'digest': row.fingerprint,
        'reason': row.reason, 'evidence': evidence})
    append_audit(session, workspace_id=ws, actor_id=actor, action=f'commercial.crosswalk_{action}',
                 entity_type='commercial_prospect_link', entity_id=link_id, request_id=str(batch.batch_id),
                 detail_digest=canonical_hash(row.model_dump(mode='json')))
    return {'status': action, 'link_id': str(link_id)}


async def run_batch(engine, batch, principal, *, reverse=False):
    results = []
    for row in batch.rows:
        try:
            async with tenant_session(engine, batch.workspace_id) as session:
                result = await process_row(session, batch, row, principal, reverse)
        except ApiError as exc:
            result = {'status': 'refused', 'code': exc.code}
        except IntegrityError as exc:
            if not reverse or getattr(exc.orig, 'sqlstate', None) != '23503':
                raise
            result = {'status': 'refused', 'code': 'LINK_IN_USE'}
        results.append({'project_id': str(row.project_id), 'buyer_id': str(row.buyer_id), **result})
    return {'workspace_id': str(batch.workspace_id), 'batch_id': str(batch.batch_id), 'rows': results}
