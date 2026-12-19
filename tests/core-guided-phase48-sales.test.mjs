import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.[a-z]+$/.test(name) ? `${name}.ts` : name, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context)
    return {
      format: 'module', shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    }
  },
})

const { salesFocus, focusableSalesItems } = await import('../features/live/conversation/guided/followup.ts')
const { buildDailyBrief } = await import('../features/live/conversation/guided/followup.ts')
const { PILOT_ROSTER } = await import('../features/live/conversation/guided/pilot-cohort.ts')

const today = '2026-12-18'
const owner = 'member-1'
const deal = (id, dueDate, extra = {}) => ({
  key: `deal:${id}`, kind: 'followup', buyerId: `buyer-${id}`, buyerName: `QA ${id}`,
  dealId: `deal-${id}`, dealName: `QA sample ${id}`, dueDate, updateDate: '2026-12-17',
  action: 'QA sample action', evidence: 'QA sample evidence', ownerId: owner, ...extra,
})
const reply = {
  key: 'reply:thread-1', kind: 'reply', buyerId: 'buyer-r', buyerName: 'QA reply',
  threadId: 'qa-thread-1', action: 'Review reply', evidence: 'Buyer asked for a sample',
}
const cockpit = {
  replies: [reply], due: [deal('today', today), deal('overdue', '2026-12-12')], upcoming: [deal('future', '2026-12-22')],
  undated: [deal('undated')], stalled: [deal('stalled', undefined, { updateDate: '2026-11-20' })],
  priority: [reply, deal('today', today), deal('overdue', '2026-12-12'), deal('stalled', undefined, { updateDate: '2026-11-20' })],
  counts: { active: 5, due: 2, upcoming: 1, stalled: 1, replies: 1, completedWeek: 0, attempts: 0, responses: 0, replyRate: 0, samples: 0, quotes: 0, won: 0, lost: 0 },
}

test('one focused item recommends a real next action and mode, without sending or changing data', () => {
  const focus = salesFocus(cockpit, today, owner)
  assert.equal(focus.mode, 'act')
  assert.equal(focus.item.key, 'reply:thread-1')
  assert.equal(focus.action, 'review_reply')
  assert.equal(focus.counts.ready, 5)
  assert.equal(focus.counts.waiting, 1)
  const pure = salesFocus({ ...cockpit, replies: [], due: [deal('today', today)], upcoming: [], undated: [], stalled: [] }, today, owner)
  assert.equal(pure.action, 'prepare_followup')
  assert.equal(pure.dueOn, today)
  const sample = salesFocus({ ...cockpit, replies: [], due: [deal('overdue', '2026-12-12')], upcoming: [], undated: [], stalled: [] }, today, owner)
  assert.equal(sample.action, 'prepare_followup')
  assert.equal(sample.dueOn, '2026-12-12')
  assert.equal(sample.counts.waiting, 0)
})

test('unscheduled and stalled work gets distinct actions, and the date is never invented', () => {
  const unscheduled = salesFocus({ ...cockpit, replies: [], due: [], upcoming: [], stalled: [], undated: [deal('undated')] }, today, owner)
  assert.equal(unscheduled.action, 'schedule_followup')
  assert.equal(unscheduled.reason, 'unscheduled')
  const stalled = salesFocus({ ...cockpit, replies: [], due: [], upcoming: [], undated: [], stalled: [deal('stalled', undefined, { updateDate: '2026-11-20' })] }, today, owner)
  assert.equal(stalled.action, 'prepare_followup')
  assert.equal(stalled.dueOn, undefined)
  assert.equal(stalled.reason, 'stalled')
  const waiting = salesFocus({ ...cockpit, replies: [], due: [], stalled: [], undated: [] }, today, owner, { role: 'editor' })
  assert.equal(waiting.mode, 'later')
  assert.equal(waiting.item, undefined)
  assert.equal(waiting.counts.waiting, 1)
  assert.equal(waiting.counts.ready, 0)
})

test('focus keeps ownership boundaries and prefers nothing over another teammate’s task', () => {
  const other = deal('other', today, { ownerId: 'member-2' })
  const foreign = { ...cockpit, replies: [], due: [other], stalled: [], undated: [], priority: [other], upcoming: [other] }
  assert.equal(salesFocus(foreign, today, owner, { role: 'editor' }).item, undefined)
  assert.equal(salesFocus(foreign, today, owner, { role: 'owner' }).item.dealId, 'deal-other')
  assert.equal(salesFocus(foreign, today, owner, { role: 'owner' }).counts.waiting, 1)
  const any = focusableSalesItems(cockpit, today, owner, { role: 'owner' })
  assert.equal(any.some(item => item.key === deal('future', '2026-12-22').key), false)
  assert.equal(focusableSalesItems(cockpit, today, owner, { role: 'editor' }).length, 5)
  assert.equal(focusableSalesItems(cockpit, today, 'member-2', { role: 'editor' }).some(item => item.kind === 'followup'), false)
  assert.equal(salesFocus({ ...cockpit, due: [], replies: [], undated: [], stalled: [], priority: [], upcoming: [] }, today, owner).mode, 'clear')
  const due = cockpit.replies.concat(cockpit.due)
  const brief = buildDailyBrief({ ...cockpit, replies: [], due, undated: [], stalled: [] }, today)
  assert.equal(brief.entries[0].item.key, 'reply:thread-1')
})

test('a manual queue selection stays put while unrelated lists or other profiles change', () => {
  const choice = { role: 'owner', selected: 'deal:overdue' }
  const first = salesFocus(cockpit, today, owner, choice)
  assert.equal(first.item.dealId, 'deal-overdue')
  assert.equal(salesFocus({ ...cockpit, replies: [reply, { ...reply, key: 'reply:new', threadId: 'qa-new' }] }, today, owner, choice).item.dealId, 'deal-overdue')
  assert.equal(salesFocus(cockpit, today, owner, { role: 'editor', selected: 'deal:overdue' }).item.dealId, 'deal-overdue')
  const gone = salesFocus(cockpit, today, owner, { role: 'owner', selected: 'deal:deleted' })
  assert.equal(gone.item.key, 'reply:thread-1')
  assert.equal(gone.mode, 'act')
  assert.equal(salesFocus(cockpit, today, owner, { role: 'editor', selected: 'reply:thread-1' }).action, 'review_reply')
  assert.equal(PILOT_ROSTER.length, 5, 'No QA participant enters the human roster')
})
