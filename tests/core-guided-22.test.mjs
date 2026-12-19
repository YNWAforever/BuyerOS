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

const { preserveKnowledgeProvenance } = await import('../features/live/conversation/guided/knowledge.ts')
const { buildKnowledgeReviewQueue } = await import('../features/live/conversation/guided/knowledge-review.ts')
const { citationLabel } = await import('../features/live/conversation/guided/history.ts')

const brand = {
  id: 'brand-2201-0002', name: 'Harbour Advisory', project: 'Singapore · Advisory',
  market: 'Singapore', product: 'Revenue operations advisory', positioning: 'Practical',
  criteria: 'Revenue leaders', tone: 'Direct', exclusions: '', playbook: 'services',
  signature: 'Harbour Advisory Team',
}
const source = {
  id: 'knowledge-northstar-deliverables', role: 'offer', title: 'Northstar deliverables',
  body: 'Deliverables include a forecast model and weekly operating cadence.',
  sensitive: false, status: 'draft', version: 1, authorId: 'actor-target',
  reviewBy: '2099-01-01', sourceBrandId: 'brand-2201-0001',
  sourceBrandName: 'Northstar Advisory', sourceKnowledgeId: 'knowledge-northstar-deliverables',
  sourceKnowledgeVersion: 1, importedAt: '2026-12-17T00:00:00.000Z',
}

test('22A editing an imported answer keeps its source provenance immutable', () => {
  const edited = preserveKnowledgeProvenance(source, {
    ...source, title: 'Harbour tailored deliverables',
    body: 'Harbour deliverables include a forecast model and a weekly cadence review.',
    version: 2, status: 'draft', sourceBrandName: 'Tampered source',
  })
  assert.equal(edited.title, 'Harbour tailored deliverables')
  assert.equal(edited.sourceBrandName, 'Northstar Advisory')
  assert.equal(edited.sourceBrandId, 'brand-2201-0001')
  assert.equal(edited.sourceKnowledgeId, 'knowledge-northstar-deliverables')
  assert.equal(edited.sourceKnowledgeVersion, 1)
  assert.equal(edited.importedAt, '2026-12-17T00:00:00.000Z')
  assert.equal(preserveKnowledgeProvenance(undefined, source), source)
})

test('22A imported drafts enter target review and resolve only after target approval', () => {
  const room = {
    brand, enabled: true, memories: [], documents: [], threads: [], manual: [], drafts: [],
    saved: [], opportunities: [], knowledgeEntries: [source], reviewDecisions: [],
  }
  const pending = buildKnowledgeReviewQueue(room, brand)
  const imported = pending.items.find(item => item.reasonCode === 'imported_draft')
  assert.ok(imported)
  assert.equal(imported.kind, 'knowledge')
  assert.equal(imported.knowledgeId, source.id)
  assert.equal(imported.subtitle, 'Northstar Advisory')
  assert.equal(imported.status, 'open')

  const approvedRoom = {
    ...room,
    knowledgeEntries: [{ ...source, status: 'approved', version: 2, approvedBy: 'actor-target' }],
    reviewDecisions: [{
      id: 'review-approve-1', itemKey: imported.key, kind: 'knowledge', action: 'approved',
      targetId: source.id, targetVersion: 2, date: '2026-12-17T01:00:00.000Z', actorId: 'actor-target',
    }],
  }
  const resolved = buildKnowledgeReviewQueue(approvedRoom, brand)
  assert.equal(resolved.items.some(item => item.reasonCode === 'imported_draft'), false)
  const history = resolved.items.find(item => item.key === imported.key)
  assert.ok(history)
  assert.equal(history.status, 'resolved')
  assert.equal(history.history.at(-1).action, 'approved')
})

test('22A approved-answer citations do not repeat the title as both document and heading', () => {
  assert.equal(citationLabel({
    docId: 'knowledge:knowledge-northstar-deliverables',
    docName: 'Approved answer · Northstar deliverables', sourceType: 'md',
    chunkId: 'approved', heading: 'Northstar deliverables', excerpt: source.body,
  }), 'Approved answer · Northstar deliverables · approved')
  assert.equal(citationLabel({
    docId: 'doc-1', docName: 'northstar-advisory.md', sourceType: 'md',
    chunkId: 'c2', heading: 'Deliverables', excerpt: source.body,
  }), 'northstar-advisory.md · Deliverables · c2')
})
