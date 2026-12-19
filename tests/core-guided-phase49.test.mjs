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

const folder = '../features/live/conversation/guided/'
const {
  LOCAL_SALES_DECISION, LOCAL_SALES_PLAN_ID, adviceTitle, buildLocalSalesTurn, isLocalSalesPlan, parseSalesAsk,
  resolveSalesAdvice, salesAdviceSummary,
} = await import(folder + 'sales-recommendation.ts')
const { start } = await import(folder + 'session.ts')
const { updateSteps } = await import(folder + 'pilot-flow.ts')

const today = '2026-12-18'
const buyer = (id, name, extra = {}) => ({
  id, name, channel: 'w', region: { en: 'UK', zh: '英國' }, signal: { en: 'QA signal', zh: 'QA 訊號' },
  question: { en: 'QA question', zh: 'QA 問題' }, date: '2026-09-18', eligibility: 'accepted', version: 1, ...extra,
})
const buyers = [
  buyer('b-longdan', 'Longdan'),
  buyer('b-hoo', 'Hoo Hing'),
  buyer('b-harbour', 'Harbour Foods'),
  buyer('b-future', 'Future Foods'),
  buyer('b-undated', 'Undated Foods'),
  buyer('b-pending', 'Pending Foods', { eligibility: 'pending' }),
  buyer('b-clear', 'Clear Foods'),
]
const deal = (id, person, dueDate, updateDate, extra = {}) => ({
  key: `deal:${id}`, kind: 'followup', buyerId: person.id, buyerName: person.name, dealId: `deal-${id}`,
  dealName: `QA opportunity ${id}`, eventId: `event-${id}`, stage: 'evaluation', dueDate, updateDate,
  action: `Clarify the next step for ${id}`, evidence: 'QA evidence only', lastOutcome: 'no_response',
  lastChannel: 'email', ownerId: 'member-1', ...extra,
})
const reply = {
  key: 'reply:thread-1', kind: 'reply', buyerId: 'b-longdan', buyerName: 'Longdan', threadId: 'thread-1',
  action: 'Review the sender and reply signals', evidence: 'Buyer asked to stop contact',
}
const byId = id => buyers.find(item => item.id === id)
const raw = {
  replies: [reply],
  due: [deal('overdue', byId('b-hoo'), '2026-12-12', '2026-12-18'), deal('today', byId('b-hoo'), today, today)],
  upcoming: [deal('future', byId('b-future'), '2026-12-22', '2026-12-18')],
  undated: [deal('undated', byId('b-undated'), undefined, '2026-12-17')],
  stalled: [deal('stalled', byId('b-harbour'), undefined, '2026-11-20', { ownerId: 'member-2' })],
  priority: [],
  counts: { active: 5, due: 2, upcoming: 1, stalled: 1, replies: 1, completedWeek: 0, attempts: 0, responses: 0, replyRate: 0, samples: 0, quotes: 0, won: 0, lost: 0 },
}
const advise = (text, options = {}) => resolveSalesAdvice({ text, buyers, cockpit: raw, today, ...options })

test('local entry recognises concise English, Traditional Chinese and mixed sales questions', () => {
  for (const text of [
    'What should I do next today?', 'What’s next?', 'Where should we focus now?', 'What needs my attention?',
    'Who should I follow up with today?', '今日最應該跟進邊個？', '而家應該做啲咩？', '有咩要跟進？',
    '今日下一 best action 係咩？',
  ]) assert.equal(parseSalesAsk(text, buyers)?.intent, 'next_action', text)
  for (const text of ['Who needs a reply?', 'Any buyer replies waiting?', 'Show replies to review', '邊個買家要回覆？', '有冇買家覆咗未處理？']) {
    assert.equal(parseSalesAsk(text, buyers)?.intent, 'replies', text)
  }
  for (const text of ['Which follow-ups are overdue?', 'Any past due follow-ups?', '邊啲跟進逾期？', '有咩逾期咗？']) {
    assert.equal(parseSalesAsk(text, buyers)?.intent, 'overdue', text)
  }
  for (const text of ['What is due today?', 'Which follow-ups are due today?', '今日有咩到期？', '今日要跟進乜？']) {
    assert.equal(parseSalesAsk(text, buyers)?.intent, 'due', text)
  }
  for (const text of ['Which buyers have gone quiet?', 'Show stalled opportunities', '邊個買家靜咗好耐？', '有咩停滯商機？']) {
    assert.equal(parseSalesAsk(text, buyers)?.intent, 'quiet', text)
  }
  for (const text of ['Which opportunities need a date?', 'Any follow-ups without a date?', '邊個未有跟進日期？', '邊啲未安排跟進？']) {
    assert.equal(parseSalesAsk(text, buyers)?.intent, 'unscheduled', text)
  }
})

test('read-only entry does not hijack draft, send, schedule or unrelated buyer memory asks', () => {
  for (const text of [
    'Prepare a follow-up for Longdan', 'Can you draft an email for Hoo Hing?', 'What should I schedule?',
    'Should we send a proposal to Longdan?', '幫我準備 Longdan 跟進', '幫我寫封跟進信畀 Hoo Hing',
    'Longdan 開發信', 'What did Longdan ask for last time?', 'Compare Longdan and Hoo Hing. Who should we approach first?',
    'Show opportunities for Longdan', '上次同 Longdan 傾過啲咩？', '', '   ',
    'What should I do next to draft a proposal for Longdan?', 'What should I do next to shortlist UK buyers?',
    'What should I do next? Longdan asked for a discount', 'Longdan 下一步係咩？幫我寫封英文信',
    '今日最應該跟進邊個？順便幫我擬封報價電郵',
  ]) assert.equal(parseSalesAsk(text, buyers), undefined, text)
})

test('buyer names prefer the longest alias and unclear names ask rather than guessing', () => {
  const longNames = [buyer('one', 'Longdan'), buyer('two', 'Longdan Foods')]
  assert.deepEqual(parseSalesAsk('What should I do next for Longdan Foods?', longNames),
    { intent: 'buyer_next', buyerIds: ['two'] })
  assert.deepEqual(parseSalesAsk('Longdan Foods 下一步係咩？', longNames),
    { intent: 'buyer_next', buyerIds: ['two'] })
  const two = parseSalesAsk('What should I do next for Longdan and Hoo Hing?', buyers)
  assert.equal(two.intent, 'buyer_next')
  assert.deepEqual(new Set(two.buyerIds), new Set(['b-longdan', 'b-hoo']))
  assert.deepEqual(parseSalesAsk('What should I do next for Nonexistent Buyer?', buyers),
    { intent: 'buyer_next', query: 'Nonexistent Buyer' })
  assert.deepEqual(parseSalesAsk('Acme 嘅下一步係咩？', buyers), { intent: 'buyer_next', query: 'Acme' })
  assert.match(advise('What should I do next for Nonexistent Buyer?').query, /Nonexistent Buyer/)
  assert.equal(advise('What should I do next for Nonexistent Buyer?').reason, 'unknown_buyer')
  const ambiguous = advise('What should I do next for Longdan and Hoo Hing?')
  assert.equal(ambiguous.kind, 'clarify')
  assert.equal(ambiguous.reason, 'ambiguous_buyer')
  assert.deepEqual(ambiguous.names, ['Longdan', 'Hoo Hing'])
})

test('next action ranks at most three owned items with grounded reasons and no invented dates', () => {
  const before = JSON.stringify({ raw, buyers })
  const result = advise('What should I do next today?', { actorId: 'member-1' })
  assert.equal(result.kind, 'items')
  assert.equal(result.intent, 'next_action')
  assert.equal(result.mode, 'act')
  assert.equal(result.total, 5)
  assert.equal(result.waiting, 1)
  assert.deepEqual(result.items.map(item => item.key), ['reply:thread-1', 'deal:overdue', 'deal:today'])
  assert.deepEqual(result.items.map(item => item.action), ['review_reply', 'prepare_followup', 'prepare_followup'])
  assert.deepEqual(result.items.map(item => item.reason), ['reply', 'overdue', 'today'])
  assert.equal(result.items[0].hint, 'Buyer asked to stop contact')
  assert.equal(result.items[1].days, 6)
  assert.equal(result.items[1].hint, 'Clarify the next step for overdue')
  assert.equal(result.items[2].hint, 'Clarify the next step for today')
  assert.equal(result.items.some(item => item.key.includes('undated')), false)
  const english = salesAdviceSummary(result, 'en')
  const chinese = salesAdviceSummary(result, 'zh')
  assert.match(english, /Local sales ranking · No model call/)
  assert.match(english, /Longdan — Buyer reply needs review; Suggested next move: Review reply/)
  assert.match(english, /Overdue by 6 days.*Prepare follow-up/)
  assert.match(english, /2 more not shown\./)
  assert.match(chinese, /本機銷售排序 · 未呼叫模型/)
  assert.match(chinese, /Hoo Hing · QA opportunity overdue — 已逾期 6 日.*準備跟進/)
  assert.equal(JSON.stringify({ raw, buyers }), before, 'Advice must not mutate its inputs')
})

test('filtered asks only return matching items, and empty or later states are honest', () => {
  const keys = text => advise(text, { actorId: 'member-1' }).items.map(item => item.key)
  assert.deepEqual(keys('Who needs a reply?'), ['reply:thread-1'])
  assert.deepEqual(keys('Which follow-ups are overdue?'), ['deal:overdue'])
  assert.deepEqual(keys('What is due today?'), ['deal:overdue', 'deal:today'])
  assert.deepEqual(keys('Which opportunities have gone quiet?'), ['deal:stalled'])
  assert.deepEqual(keys('Which opportunities need a date?'), ['deal:undated'])
  const quiet = advise('Who has gone quiet?', { actorId: 'member-1' }).items[0]
  assert.equal(quiet.days, 28)
  assert.equal(quiet.action, 'prepare_followup')
  const undated = advise('Which opportunities need a date?', { actorId: 'member-1' }).items[0]
  assert.equal(undated.action, 'schedule_followup')
  assert.equal(undated.dueDate, undefined)
  const empty = advise('Who needs a reply?', { cockpit: { ...raw, replies: [] }, actorId: 'member-1' })
  assert.equal(empty.items.length, 0)
  assert.equal(empty.mode, 'clear')
  assert.match(salesAdviceSummary(empty, 'en'), /No buyer replies are waiting/)
  const later = advise('What should I do next?', {
    actorId: 'member-1', cockpit: { ...raw, replies: [], due: [], stalled: [], undated: [] },
  })
  assert.equal(later.mode, 'later')
  assert.equal(later.waiting, 1)
  assert.match(salesAdviceSummary(later, 'en'), /Nothing is due now.*1 scheduled follow-up/)
  const clear = advise('What should I do next?', {
    actorId: 'member-1', cockpit: { ...raw, replies: [], due: [], stalled: [], undated: [], upcoming: [] },
  })
  assert.equal(clear.mode, 'clear')
  assert.match(salesAdviceSummary(clear, 'en'), /You’re clear for now/)
})

test('buyer-specific advice is evidence-grounded and handles waiting, inactive or empty buyers', () => {
  const hoo = advise('What should I do next for Hoo Hing?', { actorId: 'member-1' })
  assert.equal(hoo.kind, 'items')
  assert.equal(hoo.intent, 'buyer_next')
  assert.equal(hoo.buyer.name, 'Hoo Hing')
  assert.deepEqual(hoo.items.map(item => item.reason), ['overdue', 'today'])
  assert.ok(hoo.items.every(item => item.buyerId === 'b-hoo'))
  assert.match(adviceTitle(hoo, 'zh'), /^Hoo Hing · 下一步$/)
  const future = advise('Future Foods 下一步係咩？', { actorId: 'member-1' })
  assert.equal(future.mode, 'later')
  assert.deepEqual({ action: future.items[0].action, reason: future.items[0].reason, days: future.items[0].days },
    { action: 'wait', reason: 'future', days: 4 })
  assert.equal(future.items[0].dueDate, '2026-12-22')
  assert.equal(advise('What should I do next for Pending Foods?').reason, 'inactive_buyer')
  assert.equal(advise('What should I do next for Clear Foods?').reason, 'no_active_opportunity')
  const longdan = advise('Longdan 下一步係咩？', { actorId: 'member-1' })
  assert.equal(longdan.items.length, 1)
  assert.equal(longdan.items[0].reason, 'reply')
  assert.equal(longdan.items[0].hint, 'Buyer asked to stop contact')
})

test('owner, editor and viewer scopes are kept distinct', () => {
  const ownEditor = advise('What should I do next?', { actorId: 'member-1', role: 'editor' })
  assert.equal(ownEditor.items.some(item => item.key === 'deal:stalled'), false)
  assert.equal(ownEditor.total, 4)
  const otherEditor = advise('What should I do next?', { actorId: 'member-2', role: 'editor' })
  assert.deepEqual(otherEditor.items.map(item => item.key), ['reply:thread-1', 'deal:stalled'])
  assert.equal(otherEditor.waiting, 0)
  const owner = advise('What should I do next?', { actorId: 'member-1', role: 'owner' })
  assert.equal(owner.total, 5)
  assert.equal(owner.items.some(item => item.buyerId === 'b-harbour'), false, 'top three are still the highest-ranked items')
  assert.equal(advise('What should I do next for Harbour Foods?', { actorId: 'member-1', role: 'editor' }).reason, 'not_assigned')
  assert.equal(advise('What should I do next for Harbour Foods?', { actorId: 'member-1', role: 'owner' }).items[0].buyerId, 'b-harbour')
  const viewer = advise('What should I do next?', { actorId: 'member-1', role: 'viewer' })
  assert.equal(viewer.kind, 'clarify')
  assert.equal(viewer.reason, 'viewer')
  assert.equal(advise('Who needs a reply?', { role: 'viewer' }).reason, 'viewer')
})

test('a local sales turn stays in the same thread, preserves work and uses a valid local plan shape', () => {
  const room = {
    brand: {
      id: 'brand-a', name: 'QA brand', project: 'QA project', product: 'QA product', market: 'UK',
      positioning: '', criteria: '', tone: '', exclusions: '', defaultLanguage: 'en',
    },
    enabled: true, memories: [], threads: [], manual: [], drafts: [], saved: [], opportunities: [],
  }
  const base = {
    ...start(room), log: [{ by: 'user', text: 'Earlier QA question' }, { by: 'assistant', text: 'Earlier QA answer' }],
    stage: 'draft', title: 'Earlier QA question', working: { id: 'draft-1', subject: 'QA subject' },
    pending: { 'draft-1': { id: 'pending-1' } }, selected: ['b-hoo'], source: true,
  }
  const result = advise('What should I do next today?', { actorId: 'member-1' })
  const turn = buildLocalSalesTurn(base, result, 'What should I do next today?', 'en')
  assert.equal(turn.id, base.id)
  assert.equal(turn.stage, 'report')
  assert.equal(turn.plan.id, LOCAL_SALES_PLAN_ID)
  assert.equal(turn.plan.decision, LOCAL_SALES_DECISION)
  assert.deepEqual(turn.plan.steps, [])
  assert.equal(turn.plan.assistant, undefined)
  assert.equal(isLocalSalesPlan(turn.plan), true)
  assert.equal(updateSteps(turn), turn)
  assert.equal(turn.log.length, 4)
  assert.deepEqual(turn.log.slice(-2).map(line => line.by), ['user', 'assistant'])
  assert.equal(turn.log.at(-2).text, 'What should I do next today?')
  assert.match(turn.log.at(-1).text, /Longdan — Buyer reply needs review/)
  assert.equal(turn.working.id, 'draft-1')
  assert.equal(turn.pending['draft-1'].id, 'pending-1')
  assert.deepEqual(turn.selected, ['b-hoo'])
  assert.equal(turn.source, true)
  assert.equal(turn.brief, base.brief)
  assert.equal(turn.compose, '')
  assert.equal(isLocalSalesPlan(undefined), false)
  assert.equal(isLocalSalesPlan({ ...turn.plan, id: 'provider-plan' }), false)
  assert.equal(isLocalSalesPlan({ ...turn.plan, assistant: {} }), false)
})

test('clarifications and short answers are readable and never present as a completed action', () => {
  const unknown = advise('What should I do next for Acme Buyer?')
  const text = salesAdviceSummary(unknown, 'en')
  assert.match(text, /Buyer not found.*Acme Buyer.*No other buyer was guessed/)
  assert.equal(adviceTitle(unknown, 'en'), 'Buyer not found')
  assert.match(salesAdviceSummary(unknown, 'zh'), /搵唔到呢間買家.*Acme Buyer/)
  const viewer = advise('What should I do next?', { role: 'viewer' })
  assert.equal(viewer.reason, 'viewer')
  assert.match(salesAdviceSummary(viewer, 'zh'), /只讀檢視/)
})
