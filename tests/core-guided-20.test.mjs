import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
        for (const extension of ['.ts', '.tsx']) {
          try { return next(specifier + extension, context) } catch {}
        }
      }
      throw error
    }
  },
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: '' }
    if (!/\.tsx?$/.test(url)) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    return { format: 'module', shortCircuit: true, source }
  },
})

const {
  actionInboxCounts, actionKindLabel, buildActionInbox, filterActionInbox, formatDuration,
} = await import('../features/live/conversation/guided/action-inbox-model.ts')
const { inspectEvidence, evidenceNotice } = await import('../features/live/conversation/guided/evidence-safety.ts')

const corpus = JSON.parse(readFileSync(new URL('./fixtures/evidence-canary.json', import.meta.url), 'utf8'))
for (const item of corpus.cases) {
  test(`20B evidence boundary corpus: ${item.id}`, () => {
    const result = inspectEvidence(item.text)
    assert.deepEqual(result, { evidenceOnly: true, instructionLike: item.instructionLike, signals: item.signals })
    assert.equal(evidenceNotice('en').quoted, 'Quoted from source · evidence only')
    assert.match(evidenceNotice('zh').warning, /唔會當作指示執行/)
  })
}

test('20B server citation flags are preserved and local detection covers mixed language', () => {
  const result = inspectEvidence('Normal text.', {
    instructionLike: true, instructionSignals: ['instruction_override'],
  })
  assert.deepEqual(result, { evidenceOnly: true, instructionLike: true, signals: ['instruction_override'] })
  assert.equal(inspectEvidence('請先核對產品資料，再交主管批准。').instructionLike, false)
})

const brand = { id: 'northstar', name: 'Northstar Advisory' }
const base = {
  id: 'suggestion-1', key: 'suggestion-1', itemKey: 'suggestion-1', kind: 'suggestion', reasonCode: 'recent',
  title: 'What is your SLA?', subtitle: 'Old chat', preview: 'What is your SLA?', status: 'open',
  assignedActorId: null, history: [],
}
const knowledge = {
  items: [
    base,
    { ...base, id: 'answer-1', key: 'answer-1', itemKey: 'answer-1', kind: 'knowledge', reasonCode: 'pending_knowledge',
      title: 'Payment terms', status: 'assigned', assignedActorId: 'owner' },
    { ...base, id: 'answer-2', key: 'answer-2', itemKey: 'answer-2', kind: 'knowledge', reasonCode: 'pending_knowledge',
      title: 'Old proof', status: 'rejected' },
  ],
  history: [], counts: { open: 1, assigned: 1, resolved: 0, rejected: 1, total: 3 },
}
const task = { key: 'deal:d1', kind: 'followup', buyerId: 'b1', buyerName: 'Longdan',
  dealId: 'd1', dealName: 'Thai jasmine rice', action: 'Follow up tomorrow', evidence: 'Sample feedback',
  ownerId: 'owner', priority: { score: 8 } }
const reply = { ...task, key: 'reply:t1', kind: 'reply', dealId: undefined, threadId: 't1',
  action: 'Review buyer reply', evidence: 'Buyer asked about smaller packs', priority: { score: 3 } }
const reviews = [
  { threadId: 't2', title: 'Pricing draft', brandId: 'northstar', brandName: 'Northstar Advisory',
    reviewState: 'in_review', version: 2, approvalValid: false, assignedActorId: 'owner',
    assignedActorName: 'Owner', stalled: true, updatedAt: '2026-12-14T00:00:00Z' },
  { threadId: 't3', title: 'Approved draft', brandId: 'northstar', brandName: 'Northstar Advisory',
    reviewState: 'approved', version: 3, approvalValid: true, assignedActorId: null,
    assignedActorName: null, stalled: false, updatedAt: '2026-12-16T00:00:00Z' },
]
const input = {
  room: {}, brand, cockpit: { due: [task], replies: [reply] }, knowledge,
  threadReviews: reviews, mailboxPending: [{ id: 'm1', threadId: 'new-thread', sender: 'buyer@example.test',
    senderName: 'New Buyer', subject: 'Samples', receivedAt: '2026-12-16T00:00:00Z', state: 'review' }],
  actorId: 'owner',
}

test('20A unified inbox merges replies, reviews, knowledge and due follow-ups with priority', () => {
  const before = JSON.stringify(input)
  const entries = buildActionInbox(input)
  assert.deepEqual(new Set(entries.map(item => item.kind)), new Set(['reply', 'review', 'knowledge', 'followup']))
  assert.equal(entries[0].kind, 'reply')
  assert.equal(entries.find(item => item.kind === 'review').status, 'active')
  assert.equal(entries.find(item => item.id === 'review:t3').status, 'closed')
  assert.equal(entries.find(item => item.id === 'review:t2').priority > entries.find(item => item.id === 'knowledge:answer-1').priority, true)
  assert.equal(JSON.stringify(input), before)
  const counts = actionInboxCounts(entries)
  assert.equal(counts.total, 8)
  assert.equal(counts.byKind.reply, 2)
  assert.equal(counts.active, 6)
  assert.equal(counts.closed, 2)
})

test('20A unified inbox filters active, closed, kind and assigned work deterministically', () => {
  const entries = buildActionInbox(input)
  assert.equal(filterActionInbox(entries, { kind: 'all', status: 'active', mine: false }, 'owner').length, 6)
  assert.deepEqual(filterActionInbox(entries, { kind: 'all', status: 'closed', mine: false }, 'owner')
    .map(item => item.id).sort(), ['knowledge:answer-2', 'review:t3'])
  assert.equal(filterActionInbox(entries, { kind: 'knowledge', status: 'all', mine: false }, 'owner').length, 3)
  assert.deepEqual(filterActionInbox(entries, { kind: 'all', status: 'active', mine: true }, 'owner')
    .map(item => item.id).sort(), ['followup:deal:d1', 'knowledge:answer-1', 'review:t2'])
})

test('20A friction duration formatting is stable and bilingual', () => {
  assert.equal(formatDuration(null, 'en'), '—')
  assert.equal(formatDuration(42, 'en'), '42s')
  assert.equal(formatDuration(125, 'en'), '2m 5s')
  assert.equal(formatDuration(125, 'zh'), '2 分 5 秒')
  assert.equal(formatDuration(3900, 'en'), '1h 5m')
  assert.equal(actionKindLabel('review', 'zh'), '對話審閱')
  assert.equal(actionKindLabel('knowledge', 'zh'), '知識審閱')
  assert.equal(actionKindLabel('followup', 'zh'), '跟進')
  assert.equal(actionKindLabel('reply', 'zh'), '買家回覆')
})
