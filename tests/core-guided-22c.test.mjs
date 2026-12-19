import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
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

const {buildKnowledgeReviewQueue} =
  await import('../features/live/conversation/guided/knowledge-review.ts')
const {knowledgeLanguageLabel} =
  await import('../features/live/conversation/guided/knowledge.ts')

const brand = {
  id: 'brand-2201-0002', name: 'Harbour Advisory', project: 'Singapore · Advisory',
  market: 'Singapore', product: 'Revenue operations advisory', positioning: 'Practical',
  criteria: 'Revenue leaders', tone: 'Direct', exclusions: '', playbook: 'services',
  signature: 'Harbour Advisory Team', defaultLanguage: 'en', bannedPhrases: '',
  approvedClaims: '', approvalPolicy: 'author_allowed', requireSecondApproval: false,
}
const core = {
  role: 'offer', sensitive: false, authorId: 'actor', reviewBy: '2099-01-01',
}
const en = {
  ...core, id: 'knowledge-en', language: 'en', variantGroupId: 'knowledge-group-1',
  variantGroupVersion: 2, title: 'Harbour deliverables', body: 'English updated answer.',
  status: 'approved', version: 3, approvedBy: 'actor', approvedAt: '2026-12-18T00:00:00.000Z',
}
const zh = {
  ...core, id: 'knowledge-zh', language: 'zh', variantGroupId: 'knowledge-group-1',
  variantGroupVersion: 1, title: 'Harbour 交付內容', body: '中文舊答案。',
  status: 'approved', version: 2, approvedBy: 'actor', approvedAt: '2026-12-17T00:00:00.000Z',
}

function room(entries) {
  return {
    brand, enabled: true, memories: [], threads: [], manual: [], drafts: [], saved: [],
    documents: [], opportunities: [], knowledgeEntries: entries, reviewDecisions: [],
  }
}

test('22C linked variant changes open a review item without changing the other language', () => {
  const queue = buildKnowledgeReviewQueue(room([en, zh]), brand)
  const variant = queue.items.find(item => item.reasonCode === 'variant_updated')
  assert.ok(variant)
  assert.equal(variant.targetId, zh.id)
  assert.equal(variant.knowledgeId, zh.id)
  assert.equal(variant.variantVersion, 2)
  assert.equal(variant.importedVersion, 1)
  assert.equal(variant.variantSiblingLanguage, 'en')
  assert.equal(variant.variantSiblingId, en.id)
  assert.equal(zh.body, '中文舊答案。')

  const resolvedRoom = {
    ...room([en, zh]),
    reviewDecisions: [{
      id: 'review-keep-zh', itemKey: variant.key, kind: 'knowledge', action: 'resolved',
      targetId: zh.id, targetVersion: zh.version,
      date: '2026-12-18T01:00:00.000Z', actorId: 'actor',
      reason: 'Keep independent language variant',
    }],
  }
  const resolved = buildKnowledgeReviewQueue(resolvedRoom, brand)
  assert.equal(resolved.items.find(item => item.key === variant.key)?.status, 'resolved')
  assert.equal(resolved.counts.open, 0)
})

test('22C aligned variants do not open a review item and language labels are explicit', () => {
  const aligned = {...zh, variantGroupVersion: 2, version: 3,
    body: '中文更新答案。', approvedAt: '2026-12-18T00:00:00.000Z'}
  const queue = buildKnowledgeReviewQueue(room([en, aligned]), brand)
  assert.equal(queue.items.some(item => item.reasonCode === 'variant_updated'), false)
  assert.equal(knowledgeLanguageLabel('zh', 'en'), '繁體中文')
  assert.equal(knowledgeLanguageLabel('en', 'zh'), '英文')
  assert.equal(knowledgeLanguageLabel(undefined, 'en'), 'Unspecified language')
})
