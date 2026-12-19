import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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
  knowledgeLifecycle, conversationSuggestions, renewalDate,
} = await import('../features/live/conversation/guided/knowledge-lifecycle.ts')
const { KnowledgeLifecyclePanel } = await import('../features/live/conversation/guided/knowledge-lifecycle-panel.tsx')

const brand = {
  id: 'northstar', name: 'Northstar Advisory', project: 'UK', market: 'UK', product: 'Advisory',
  positioning: 'Outcome-led', criteria: 'COOs', tone: 'Direct', exclusions: '',
  approvedClaims: '99% uptime', bannedPhrases: 'guarantee', glossary: '',
}
const room = {
  brand, enabled: true, memories: [], manual: [], drafts: [], saved: [], opportunities: [],
  threads: [
    { id: 't1', title: 'Old brief chat', stage: 'document', log: [
      { by: 'user', text: 'What uptime?', citations: [
        { docId: 'd1', docName: 'brief.md', docVersion: 1, chunkId: 'c1', excerpt: 'Old fact' },
      ] },
    ] },
    { id: 't2', title: 'Removed source chat', stage: 'document', log: [
      { by: 'user', text: 'What changed?', citations: [
        { docId: 'gone', docName: 'gone.md', docVersion: 1, chunkId: 'c1', excerpt: 'Removed fact' },
      ] },
    ] },
  ],
  documents: [
    { id: 'd1', name: 'brief.md', kind: 'file', sourceType: 'md', date: '2026-12-01', version: 2,
      reviewBy: '2026-12-01', owner: 'A', characters: 50,
      chunks: [{ id: 'c1', text: 'We guarantee 95% uptime within 12 hours.' }] },
    { id: 'd2', name: 'current.md', kind: 'file', sourceType: 'md', date: '2026-12-01', version: 1,
      reviewBy: '2026-12-30', characters: 20, chunks: [{ id: 'c1', text: 'Current approved information.' }] },
    { id: 'd3', name: 'noreview.md', kind: 'file', sourceType: 'md', date: '2026-12-01', version: 1,
      characters: 20, chunks: [{ id: 'c1', text: 'No review date.' }] },
  ],
  knowledgeEntries: [
    { id: 'k1', role: 'offer', title: 'Stale answer', body: 'We offer certified delivery.',
      sensitive: false, status: 'approved', version: 1, authorId: 'a', approvedBy: 'b',
      approvedAt: '2026-12-01T00:00:00Z', reviewBy: '2026-12-05' },
    { id: 'k2', role: 'offer', title: 'Due soon answer', body: 'Due soon.', sensitive: false,
      status: 'approved', version: 1, authorId: 'a', approvedBy: 'b',
      approvedAt: '2026-12-01T00:00:00Z', reviewBy: '2026-12-31' },
    { id: 'k3', role: 'offer', title: 'Pending answer', body: 'Waiting.', sensitive: false,
      status: 'in_review', version: 1, authorId: 'a' },
    { id: 'k4', role: 'offer', title: 'Expired answer', body: 'Old.', sensitive: false,
      status: 'expired', version: 1, authorId: 'a' },
    { id: 'k5', role: 'offer', title: 'Missing review', body: 'No date.', sensitive: false,
      status: 'approved', version: 1, authorId: 'a', approvedBy: 'b',
      approvedAt: '2026-12-01T00:00:00Z' },
  ],
}

test('18C lifecycle reports review deadlines, source changes, claim conflicts and numeric conflicts', () => {
  const before = JSON.stringify(room)
  const lifecycle = knowledgeLifecycle(room, brand, '2026-12-20')
  assert.equal(JSON.stringify(room), before)
  assert.equal(renewalDate('2026-12-20', 90), '2027-03-20')
  assert.deepEqual(lifecycle.staleDocuments.map(item => item.id), ['d1'])
  assert.deepEqual(lifecycle.dueSoonDocuments.map(item => item.id), ['d2'])
  assert.deepEqual(lifecycle.missingReviewDocuments.map(item => item.id), ['d3'])
  assert.deepEqual(lifecycle.staleKnowledge.map(item => item.id), ['k1'])
  assert.deepEqual(lifecycle.dueSoonKnowledge.map(item => item.id), ['k2'])
  assert.deepEqual(lifecycle.pendingKnowledgeReview.map(item => item.id), ['k3'])
  assert.deepEqual(lifecycle.expiredKnowledge.map(item => item.id), ['k4'])
  assert.deepEqual(lifecycle.missingReviewKnowledge.map(item => item.id), ['k5'])
  assert.deepEqual(lifecycle.sourceChanges.map(item => [item.threadId, item.state]),
    [['t1', 'updated'], ['t2', 'removed']])
  const kinds = lifecycle.claimConflicts.map(item => [item.kind, item.term.toLowerCase()])
  assert.ok(kinds.some(([kind, term]) => kind === 'banned_phrase' && term === 'guarantee'))
  assert.ok(kinds.some(([kind, term]) => kind === 'unapproved_claim' && term === 'certified'))
  const numeric = lifecycle.numericConflicts[0]
  assert.equal(numeric.unit, '%')
  assert.deepEqual(numeric.values, ['95', '99'])
  assert.ok(numeric.sharedTerm.includes('uptime'))
  assert.ok(lifecycle.counts.totalAlerts >= 10)
})

test('18C conversation suggestions prioritise unsupported/conflicting chats and never become approved', () => {
  const suggestionsRoom = {
    ...room,
    threads: [
      { id: 't-unsupported', title: 'Pricing', stage: 'document',
        log: [{ by: 'user', text: 'What is the pricing for the advisory?' }],
        plan: { assistant: { document: { supported: false } } } },
      { id: 't-conflict', title: 'Uptime', stage: 'document',
        log: [{ by: 'user', text: 'What is the certified uptime?' }],
        plan: { assistant: { document: { supported: true, conflict: true } } } },
      { id: 't-reply', title: 'Reply', stage: 'report',
        log: [{ by: 'user', text: 'Buyer asked about case studies.' }],
        plan: { assistant: { reply: { hold: 'conflict' } } } },
      { id: 't-recent', title: 'Recent', stage: 'home',
        log: [{ by: 'user', text: 'What are the delivery hours?' }] },
    ],
  }
  const suggestions = conversationSuggestions(suggestionsRoom)
  assert.equal(suggestions[0].threadId, 't-unsupported')
  assert.equal(suggestions[0].reason, 'unsupported')
  assert.equal(suggestions[0].role, 'objection')
  assert.ok(suggestions.some(item => item.threadId === 't-conflict' && item.reason === 'conflict'))
  assert.ok(suggestions.some(item => item.threadId === 't-reply' && item.reason === 'reply'))
  assert.ok(suggestions.some(item => item.threadId === 't-recent' && item.reason === 'recent'))
  assert.equal(new Set(suggestions.map(item => item.threadId)).size, suggestions.length)
})

test('18C lifecycle panel renders alerts, source links and review-only suggestion controls', () => {
  let suggested = false
  const studio = {
    t: (zh, en) => en, lang: 'en', canWrite: true, isTemp: false, room, brand,
    setPanel() {}, openThread() {}, updateDocumentMetadata() {}, saveKnowledgeEntry() {},
  }
  const html = renderToStaticMarkup(createElement(KnowledgeLifecyclePanel, {
    s: studio, onSuggest: () => { suggested = true },
  }))
  assert.equal(suggested, false)
  assert.match(html, /data-knowledge-lifecycle/)
  assert.match(html, /Review overdue/)
  assert.match(html, /Review due within 14 days/)
  assert.match(html, /Sources changed after chat citations/)
  assert.match(html, /Claim guardrails/)
  assert.match(html, /guarantee/)
  assert.match(html, /Numeric conflicts/)
  assert.match(html, /Create review suggestion/)
  assert.match(html, /Suggestions are created as In review only/)
  const readonly = renderToStaticMarkup(createElement(KnowledgeLifecyclePanel, {
    s: { ...studio, canWrite: false }, onSuggest() {},
  }))
  assert.doesNotMatch(readonly, /Renew 90 days/)
  assert.doesNotMatch(readonly, /Create review suggestion/)
})
