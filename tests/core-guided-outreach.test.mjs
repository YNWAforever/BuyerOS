import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) }
    catch (error) {
      if (specifier.startsWith('.')) try { return next(specifier + '.ts', context) } catch {}
      throw error
    }
  },
  load(url, context, next) {
    if (/\.ts$/.test(url)) {
      return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText }
    }
    return next(url, context)
  },
})

const { cadenceFor, cadenceState, logOutreach, markReplyOutcome, pauseCadence, priorityFor, recordSimulatedOutreach,
  resumeCadence, skipCadence, workloadByOwner } =
  await import('../features/live/conversation/guided/followup.ts')
const { assignOpportunityOwner } = await import('../features/live/conversation/guided/opportunities.ts')

const digest = character => character.repeat(64)
const deal = {
  id: 'deal-1', buyerId: 'B1', buyerVersion: 1, brandId: 'northstar', name: 'Advisory pilot',
  events: [{
    id: 'event-1', date: '2026-12-15T00:00:00Z', kind: 'update', stage: 'discovery',
    note: 'Buyer wants a pilot.', requirements: '', questions: '', action: 'Share scope', timing: '',
    gaps: ['scope'], topics: [],
  }],
}
const room = {
  brand: { id: 'northstar', name: 'Northstar Advisory', project: 'UK', market: 'UK', product: 'Advisory',
    positioning: '', criteria: '', tone: '', exclusions: '' },
  enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [], opportunities: [deal], followups: [],
}
const packageInput = {
  threadId: 'thread-1', draftId: 'draft-1', draftVersion: 0, subject: 'Approved introduction',
  body: 'A reviewed message.', approvalDigest: digest('a'), packageDigest: digest('b'),
  now: new Date('2026-12-16T01:00:00Z'),
}

test('simulated outreach stores approval provenance and schedules a follow-up without sending', () => {
  const next = recordSimulatedOutreach(room, deal, packageInput)
  assert.equal(next.followups.length, 2)
  const [sent, followUp] = next.followups
  assert.equal(sent.result, 'sent')
  assert.equal(sent.channel, 'email')
  assert.equal(sent.simulation, true)
  assert.equal(sent.draftVersion, 0)
  assert.equal(sent.draftId, 'draft-1')
  assert.equal(sent.approvalDigest, digest('a'))
  assert.equal(sent.packageDigest, digest('b'))
  assert.equal(followUp.status, 'open')
  assert.equal(followUp.dueDate, '2026-12-21')
  assert.equal(room.followups.length, 0)
})

test('invalid approval or package digests cannot create a simulation record', () => {
  for (const change of [{ approvalDigest: 'bad' }, { packageDigest: 'bad' }, { draftVersion: -1 }, { subject: '' }]) {
    assert.throws(() => recordSimulatedOutreach(room, deal, { ...packageInput, ...change }))
  }
})

test('reply updates attribute to the latest outbound email once and preserve the audit records', () => {
  const sent = recordSimulatedOutreach(room, deal, packageInput)
  const replied = markReplyOutcome(sent, deal, new Date('2026-12-17T01:00:00Z'))
  assert.equal(replied.followups.length, 3)
  const record = replied.followups[2]
  assert.equal(record.result, 'replied')
  assert.equal(record.replyToOutreachId, sent.followups[0].id)
  assert.equal(markReplyOutcome(replied, deal, new Date('2026-12-17T02:00:00Z')).followups.length, 3)
  const manual = logOutreach(sent, deal, { channel: 'email', result: 'replied', nextWorkingDays: 3, now: new Date('2026-12-17T03:00:00Z') })
  assert.equal(manual.followups.find(item => item.result === 'replied').replyToOutreachId, sent.followups[0].id)
  assert.equal(manual.followups[0].simulation, true)
})

test('playbook cadence advances after each touch and stops on reply or closure', () => {
  const initial = cadenceState(room, deal, '2026-12-16', 'wholesale')
  assert.equal(initial.active, true)
  assert.equal(initial.next.step, 1)
  assert.equal(initial.nextDate, '2026-12-16')
  const sent = recordSimulatedOutreach(room, deal, packageInput)
  const next = cadenceState(sent, deal, '2026-12-21', 'wholesale')
  assert.equal(next.next.step, 2)
  assert.equal(next.next.goal.en, 'Follow-up')
  assert.equal(next.nextDate, '2026-12-21')
  const replied = cadenceState(markReplyOutcome(sent, deal, new Date('2026-12-17T01:00:00Z')), deal, '2026-12-21', 'wholesale')
  assert.equal(replied.active, false)
  assert.equal(replied.reason, 'replied')
  const won = { ...deal, events: [...deal.events, { ...deal.events[0], id: 'won-event', stage: 'won' }] }
  assert.equal(cadenceState(room, won, '2026-12-16', 'services').reason, 'won')
})

test('service cadence uses outcomes and stakeholders instead of pack-size or sample wording', () => {
  const touches = cadenceFor('services')
  assert.equal(touches.length, 4)
  assert.equal(touches[2].afterDays, 7)
  assert.match(touches[1].question.en, /stakeholders|scope|success measures/)
  assert.doesNotMatch(touches.map(touch => touch.question.en).join(' '), /pack size|sample|order volume/i)
})

test('cadence pause, resume and skip are explicit and skip advances to the next touch', () => {
  const now = new Date('2026-12-16T01:00:00Z')
  const paused = pauseCadence(room, deal, 'Buyer requested a pause', now)
  const pausedState = cadenceState(paused, deal, '2026-12-16', 'wholesale')
  assert.equal(pausedState.active, true)
  assert.equal(pausedState.paused, true)
  assert.equal(pausedState.pauseReason, 'Buyer requested a pause')
  assert.throws(() => skipCadence(paused, deal, 1, 'Not now', now))
  const resumed = resumeCadence(paused, deal, 'Buyer is ready again', now)
  assert.equal(cadenceState(resumed, deal, '2026-12-16', 'wholesale').paused, false)
  const skipped = skipCadence(resumed, deal, 1, 'Not relevant for this buyer', now)
  const afterSkip = cadenceState(skipped, deal, '2026-12-16', 'wholesale')
  assert.deepEqual(afterSkip.skipped, [1])
  assert.equal(afterSkip.next.step, 2)
  assert.throws(() => skipCadence(skipped, deal, 1, 'Again', now))
})

test('opportunity ownership changes without rewriting event history', () => {
  const owned = assignOpportunityOwner(room, deal, 'member-1')
  assert.equal(owned.opportunities[0].ownerId, 'member-1')
  assert.deepEqual(owned.opportunities[0].events, deal.events)
  assert.equal(room.opportunities[0].ownerId, undefined)
  assert.equal(assignOpportunityOwner(owned, owned.opportunities[0], 'member-2').opportunities[0].ownerId, 'member-2')
  const unassigned = assignOpportunityOwner(owned, owned.opportunities[0], null)
  assert.equal(unassigned.opportunities[0].ownerId, undefined)
})

test('priority scores explain reply, overdue, stalled and unassigned work and workloads aggregate', () => {
  const reply = priorityFor({ kind: 'reply' }, '2026-12-16')
  const overdue = priorityFor({ kind: 'followup', dueDate: '2026-12-10', ownerId: 'member-1' }, '2026-12-16')
  const today = priorityFor({ kind: 'followup', dueDate: '2026-12-16', ownerId: 'member-1' }, '2026-12-16')
  const unassigned = priorityFor({ kind: 'followup', updateDate: '2026-11-01' }, '2026-12-16')
  assert.equal(reply.reasons[0], 'buyer_reply')
  assert.ok(reply.score > overdue.score && overdue.score > today.score)
  assert.ok(overdue.reasons.includes('overdue'))
  assert.ok(today.reasons.includes('due_today'))
  assert.ok(unassigned.reasons.includes('unassigned') && unassigned.reasons.includes('stalled_14'))
  const rows = workloadByOwner([
    { key: 'a', kind: 'followup', buyerId: 'b', buyerName: 'A', dueDate: '2026-12-15', ownerId: 'member-1', action: '', evidence: '' },
    { key: 'b', kind: 'reply', buyerId: 'b', buyerName: 'B', ownerId: 'member-1', action: '', evidence: '' },
    { key: 'c', kind: 'followup', buyerId: 'c', buyerName: 'C', ownerId: null, action: '', evidence: '' },
  ], '2026-12-16')
  assert.deepEqual(rows[0], { ownerId: 'member-1', total: 2, due: 1, overdue: 1, replies: 1 })
  assert.equal(rows[1].ownerId, null)
})
