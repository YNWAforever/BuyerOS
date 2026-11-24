"""Revision-bound single-email campaign drafts on the pilot catalog."""
import re
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field
from sqlalchemy import bindparam, select, text
from sqlalchemy.dialects.postgresql import JSONB

from ..api.errors import ApiError
from ..api.lead_schemas import LeadStrict
from ..db.icp import canonical_hash
from ..db.lead_workflow import LeadPreparation
from .lead_evidence_service import resolve_lead_scope
from .lead_preparation_service import get_preparation


class PreparationSource(LeadStrict):
    preparation_id: UUID
    revision_id: UUID


class EmailDraft(LeadStrict):
    audience: str = Field(min_length=1, max_length=100)
    template: str = Field(min_length=1, max_length=100)
    sender: str = Field(min_length=1, max_length=100)
    subject: str = Field(min_length=1, max_length=300, pattern=r'^[^\r\n]+$')
    body: str = Field(min_length=1, max_length=12000)
    local_time: str = Field(pattern=r'^\d{4}-\d\d-\d\dT\d\d:\d\d$')
    zone: str = Field(min_length=1, max_length=120)
    occurrence: Literal['earlier','later'] | None = None
    preparation: PreparationSource | None = None


class CampaignChange(LeadStrict):
    action: Literal['save','submit','approve','return','schedule']
    expected_version: int = Field(ge=0, strict=True)
    draft: EmailDraft | None = None
    digest: str | None = Field(default=None, max_length=100)


def resolve_instant(draft):
    try:
        wall = datetime.fromisoformat(draft.local_time)
        zone = ZoneInfo(draft.zone)
    except (ValueError, ZoneInfoNotFoundError):
        raise ApiError(422, 'INVALID_LOCAL_TIME', 'Enter a local date and IANA time zone')
    instants = sorted({wall.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc) for fold in (0, 1)})
    valid = [instant for instant in instants if instant.astimezone(zone).replace(tzinfo=None) == wall]
    if not valid:
        raise ApiError(422, 'NONEXISTENT_LOCAL_TIME', 'This local time does not exist')
    if len(valid) == 2 and draft.occurrence is None:
        raise ApiError(422, 'AMBIGUOUS_LOCAL_TIME', 'Choose the earlier or later occurrence')
    return valid[-1 if draft.occurrence == 'later' else 0].isoformat()


def selected(rows, identity):
    for row in rows:
        if row['id'] == identity:
            return row
    raise ApiError(422, 'INVALID_SELECTION', 'Selected library record is unavailable')


def render(message, contact):
    def substitute(match):
        field = match.group(1).strip()
        if field not in ('name', 'company'):
            raise ApiError(422, 'INVALID_PERSONALIZATION', 'Use name or company for personalization')
        return contact[field]
    return re.sub(r'\{\{([^{}]+)\}\}', substitute, message)


def exclusion(contact):
    if contact.get('unsubscribed') is not False:
        return 'unsubscribed'
    if contact.get('hard_bounce') is not False:
        return 'hard_bounce'
    if contact.get('consent') != 'permitted':
        return 'permission_unknown'
    return None


def snapshot(draft, library, source):
    if not draft.subject.strip() or not draft.body.strip():
        raise ApiError(422, 'EMPTY_MESSAGE', 'Subject and body are required')
    audience = selected(library['audiences'], draft.audience)
    recipients = []
    for identity in audience['contacts']:
        contact = selected(library['contacts'], identity)
        recipients.append({**contact, 'exclusion': exclusion(contact), 'subject': render(draft.subject, contact),
                           'body': render(draft.body, contact)})
    return {'draft': draft.model_dump(mode='json'), 'audience': audience, 'template': selected(library['templates'], draft.template),
            'sender': selected(library['senders'], draft.sender), 'send_at': resolve_instant(draft),
            'source': source, 'recipients': recipients}


async def preparation_sources(session, workspace, project, principal, selection=None):
    scope = await resolve_lead_scope(session, workspace_id=workspace, project_id=project, buyer_id=None, principal=principal)
    query = select(LeadPreparation.id).where(LeadPreparation.workspace_id == workspace,
        LeadPreparation.project_id == project, LeadPreparation.state == 'reviewed')
    if selection:
        query = query.where(LeadPreparation.id == selection.preparation_id)
    result = []
    for identity in await session.scalars(query.order_by(LeadPreparation.id)):
        view = await get_preparation(session, scope=scope, preparation_id=identity, now=datetime.now(timezone.utc))
        if not (view['state'] == 'reviewed' and view['context_current'] and view['content']):
            continue
        revision_id = str(view['revision_id'])
        if selection and revision_id != str(selection.revision_id):
            continue
        content = view['content']
        result.append({'preparation_id': str(identity), 'buyer_id': str(view['buyer_id']), 'revision_id': revision_id,
                       'origin': content.get('origin_discussion'), 'label': content['subject'], 'brief': content['body']})
    return result


async def build_snapshot(session, params, principal, draft, library):
    source = None
    if draft.preparation:
        matches = await preparation_sources(session, params['ws'], params['project'], principal, draft.preparation)
        if not matches:
            raise ApiError(412, 'STALE_PREPARATION', 'Open the current reviewed preparation')
        # The private message stays at the reviewed source. Keep only its pinned references.
        source = {key: matches[0][key] for key in ('preparation_id', 'buyer_id', 'revision_id', 'origin')}
    return snapshot(draft, library, source)


SCOPE = 'workspace_id=:ws AND project_id=:project'
HISTORY = 'campaign_pilot.history'


async def catalog(session, params):
    library = await session.scalar(text(f'SELECT catalog FROM campaign_pilot.libraries WHERE {SCOPE}'), params)
    if library is None:
        raise ApiError(404, 'NOT_FOUND', 'campaign library unavailable')
    return library


async def history(session, params):
    rows = (await session.execute(text(f'SELECT version, revision, state, actor_id, recorded_at, digest, snapshot '
        f'FROM {HISTORY} WHERE {SCOPE} AND campaign_id=:campaign ORDER BY version DESC'), params)).mappings()
    return [dict(row) for row in rows]


async def lock_campaign(session, params):
    await session.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:lock,0))'),
                          {'lock': 'campaign:' + str(params['campaign'])})


async def change(session, params, actor, principal, command):
    await lock_campaign(session, params)
    rows = await history(session, params)
    current = rows[0] if rows else None
    version = current['version'] if current else 0
    if version != command.expected_version:
        raise ApiError(412, 'STALE_REVISION', 'The campaign changed')
    if (command.action == 'save') != (command.draft is not None):
        raise ApiError(422, 'INVALID_REQUEST', 'Save requires draft content')
    version += 1
    library = await catalog(session, params)
    stored = None
    if command.action == 'save':
        stored = await build_snapshot(session, params, principal, command.draft, library)
        state, revision, digest = 'draft', version, canonical_hash(stored)
    else:
        if not current or command.digest != current['digest']:
            raise ApiError(412, 'STALE_REVISION', 'Review the exact saved campaign')
        states = {'submit': ('draft',), 'approve': ('in_review',), 'schedule': ('approved',),
                  'return': ('in_review','approved','scheduled')}
        if current['state'] not in states[command.action]:
            raise ApiError(409, 'INVALID_STATE', 'Open the current campaign state')
        revision, digest = current['revision'], current['digest']
        original = next(row['snapshot'] for row in rows if row['version'] == revision)
        if command.action == 'return':
            state, stored, revision = 'draft', original, version
        elif command.action == 'schedule':
            from .campaign_dispatch import schedule
            await schedule(session, params, original, revision)
            state = 'scheduled'
        else:
            fresh = await build_snapshot(session, params, principal, EmailDraft.model_validate(original['draft']), library)
            # The preparation revision is immutable. Its discussion has separate per-user visibility.
            # Review the origin pinned at save time after checking the preparation is still current.
            if fresh['source']:
                fresh['source']['origin'] = original['source']['origin']
            if canonical_hash(fresh) != digest:
                raise ApiError(412, 'STALE_AUDIENCE', 'Save the current audience and request another review')
            if not any(row['exclusion'] is None for row in fresh['recipients']):
                raise ApiError(409, 'NO_ELIGIBLE_RECIPIENTS', 'The audience has no eligible recipients')
            state = 'approved' if command.action == 'approve' else 'in_review'
    await session.execute(text(f'INSERT INTO {HISTORY} (workspace_id,project_id,campaign_id,version,revision,state,'
        'actor_id,digest,snapshot) VALUES (:ws,:project,:campaign,:version,:revision,:state,:actor,:digest,:snapshot)'
        ).bindparams(bindparam('snapshot', type_=JSONB(none_as_null=True))),
        {**params, 'version': version, 'revision': revision, 'state': state, 'actor': actor, 'digest': digest, 'snapshot': stored})
    return {'version': version, 'revision': revision, 'state': state, 'digest': digest}
