import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    try {return next(specifier, context)} catch (error) {
      if (specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
        for (const extension of ['.ts', '.tsx']) {
          try {return next(specifier + extension, context)} catch {}
        }
      }
      throw error
    }
  },
  load(url, context, next) {
    if (url.endsWith('.css')) return {format: 'module', shortCircuit: true, source: ''}
    if (!/\.tsx?$/.test(url)) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
    }).outputText
    return {format: 'module', shortCircuit: true, source}
  },
})

const {buildKnowledgeReviewQueue} = await import('../features/live/conversation/guided/knowledge-review.ts')
const {KnowledgeReviewRow} = await import('../features/live/conversation/guided/knowledge-review-inbox.tsx')

const brand = {
  id: 'brand-2302-0001', name: 'Harbour Advisory', project: 'Singapore · Advisory',
  market: 'Singapore', product: 'Revenue operations advisory', positioning: 'Practical',
  criteria: 'Revenue leaders', tone: 'Direct', exclusions: '', playbook: 'services',
  signature: 'Harbour Advisory Team', defaultLanguage: 'en', bannedPhrases: '',
  approvedClaims: '', approvalPolicy: 'author_allowed', requireSecondApproval: false,
}

function room() {
  return {
    brand, enabled: true, memories: [], threads: [], manual: [], drafts: [], saved: [],
    documents: [], opportunities: [], followups: [], knowledgeEntries: [], reviewDecisions: [],
  }
}

const proposals = [
  {key: 'learning-answer', evidence: {
    source: 'unsupported_answer', topic: 'general', count: 2, base: 'services',
    role: 'general', currentAnswers: 0,
  }},
  {key: 'learning-language', evidence: {
    source: 'language_unavailable', topic: 'offer', count: 2, base: 'services',
    role: 'offer', language: 'zh', currentAnswers: 0, sourceId: 'k-offer', sourceVersion: 1,
  }},
  {key: 'learning-stage', evidence: {
    source: 'outcome_stage', topic: 'discovery', count: 3, opportunities: 1, base: 'services',
    gap: 'scope', responses: 0,
  }},
]

const studio = {
  t: (zh, en) => en, lang: 'en', canWrite: true, isTemp: false, brand, room: room(),
  actorId: 'owner', workspaceRole: 'owner', members: [],
  setPanel() {}, openThread() {}, updateDocumentMetadata() {}, saveKnowledgeEntry() { return true },
  recordKnowledgeReviewDecision() { return true }, prepareLearningProposal() { return true },
}

test('23B queue merges category-only learning proposals and keeps changed evidence independent', () => {
  const base = room()
  const queue = buildKnowledgeReviewQueue(base, brand, [base], proposals)
  assert.deepEqual(queue.items.map(item => item.kind), ['learning', 'learning', 'learning'])
  assert.deepEqual(queue.items.map(item => item.reasonCode).sort(),
    ['learning_knowledge', 'learning_language', 'learning_stage'].sort())
  assert.deepEqual(queue.items.map(item => item.status), ['open', 'open', 'open'])
  assert.equal(queue.counts.open, 3)
  assert.equal(buildKnowledgeReviewQueue(base, brand).items.length, 0, 'existing callers keep default proposals')

  const resolved = {
    ...base,
    reviewDecisions: [
      {id: 'r1', itemKey: 'learning-answer', kind: 'learning', action: 'resolved',
        targetId: 'knowledge-new', targetVersion: 1, date: '2026-12-18T00:00:00Z', actorId: 'owner'},
      {id: 'r2', itemKey: 'learning-language', kind: 'learning', action: 'rejected',
        reason: 'Need more evidence', date: '2026-12-18T00:01:00Z', actorId: 'owner'},
      {id: 'r3', itemKey: 'learning-language', kind: 'learning', action: 'reopened',
        date: '2026-12-18T00:02:00Z', actorId: 'owner'},
    ],
  }
  const next = buildKnowledgeReviewQueue(resolved, brand, [resolved], proposals)
  assert.equal(next.items.find(item => item.key === 'learning-answer').status, 'resolved')
  assert.equal(next.items.find(item => item.key === 'learning-language').status, 'open')
  assert.equal(next.items.find(item => item.key === 'learning-language').history.length, 2)

  const changed = proposals.map(item => item.key === 'learning-answer'
    ? {...item, key: 'learning-answer-changed', evidence: {...item.evidence, count: 3}}
    : item)
  const expired = buildKnowledgeReviewQueue(resolved, brand, [resolved], changed)
  assert.equal(expired.items.find(item => item.key === 'learning-answer-changed').status, 'open')
  const old = expired.items.find(item => item.key === 'learning-answer')
  assert.equal(old?.status, 'resolved')
  assert.equal(old?.reasonCode, 'history')
})

test('23B learning rows show safe evidence, owner actions and localized handoff hints', () => {
  const base = room()
  const queue = buildKnowledgeReviewQueue(base, brand, [base], proposals)
  const answer = queue.items.find(item => item.key === 'learning-answer')
  const language = queue.items.find(item => item.key === 'learning-language')
  const stage = queue.items.find(item => item.key === 'learning-stage')
  const html = renderToStaticMarkup(createElement(KnowledgeReviewRow, {s: studio, item: answer}))
  assert.match(html, /data-learning-proposal="learning-answer"/)
  assert.match(html, /data-learning-source="unsupported_answer"/)
  assert.match(html, /Add General knowledge/)
  assert.match(html, /2 recurring unanswered questions mapped to General/)
  assert.match(html, /Write answer draft/)
  assert.match(html, /data-prepare-learning/)
  assert.doesNotMatch(html, /warehouse support|PRIVATE/)

  const languageHtml = renderToStaticMarkup(createElement(KnowledgeReviewRow, {s: studio, item: language}))
  assert.match(languageHtml, /Add 繁體中文 Services and deliverables answer/)
  assert.match(languageHtml, /Prepare language draft/)
  assert.match(languageHtml, /original answer stays unchanged/)

  const stageHtml = renderToStaticMarkup(createElement(KnowledgeReviewRow, {s: studio, item: stage}))
  assert.match(stageHtml, /Scope and deliverables question · Discovery/)
  assert.match(stageHtml, /Prepare Playbook revision/)
  assert.match(stageHtml, /unpublished Playbook revision/)
  assert.match(stageHtml, /data-learning-stage="discovery"/)
  assert.match(stageHtml, /1 opportunity · 3 outreach attempts at Discovery had no response/)

  const readonly = renderToStaticMarkup(createElement(KnowledgeReviewRow, {
    s: {...studio, canWrite: false},
    item: answer,
  }))
  assert.doesNotMatch(readonly, /data-prepare-learning/)
  assert.match(readonly, /Add General knowledge/)
})
