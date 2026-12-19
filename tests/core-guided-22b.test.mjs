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

const {knowledgeReuseDrift, rankKnowledgeSuccessors} =
  await import('../features/live/conversation/guided/knowledge-reuse-model.ts')
const {buildKnowledgeReviewQueue} =
  await import('../features/live/conversation/guided/knowledge-review.ts')
const {preserveKnowledgeProvenance} =
  await import('../features/live/conversation/guided/knowledge.ts')

const northstar = {
  id: 'brand-2201-0001', name: 'Northstar Advisory', project: 'Singapore · Advisory',
  market: 'Singapore', product: 'Sales operations advisory', positioning: 'Practical',
  criteria: 'Revenue leaders', tone: 'Direct', exclusions: '', playbook: 'services',
  signature: 'Northstar Advisory Team', defaultLanguage: 'en', bannedPhrases: '',
  approvedClaims: '', approvalPolicy: 'author_allowed', requireSecondApproval: false,
}
const harbour = {
  ...northstar, id: 'brand-2201-0002', name: 'Harbour Advisory',
  product: 'Revenue operations advisory', signature: 'Harbour Advisory Team',
}
const source = {
  id: 'knowledge-northstar-deliverables', role: 'offer', title: 'Northstar deliverables',
  body: 'Updated deliverables include a forecasting dashboard and weekly operating review.',
  sensitive: false, status: 'approved', version: 3, authorId: 'actor-source',
  approvedBy: 'actor-source', approvedAt: '2026-12-17T00:00:00.000Z', reviewBy: '2099-01-01',
}
const origin = {
  sourceBrandId: 'brand-2201-0001', sourceBrandName: 'Northstar Advisory',
  sourceKnowledgeId: source.id, sourceKnowledgeVersion: 1,
  importedAt: '2026-12-16T00:00:00.000Z', targetVersion: 2,
  approvedBy: 'actor-target', approvedAt: '2026-12-16T01:00:00.000Z',
  replacedAt: '2026-12-17T00:00:00.000Z',
}
const target = {
  id: 'knowledge-target-deliverables', role: 'offer', title: 'Northstar deliverables',
  body: 'Deliverables include a forecast model and weekly operating cadence.', sensitive: false,
  status: 'approved', version: 3, authorId: 'actor-target', approvedBy: 'actor-target',
  approvedAt: '2026-12-16T01:00:00.000Z', reviewBy: '2099-01-01',
  sourceBrandId: 'brand-2201-0001', sourceBrandName: 'Northstar Advisory',
  sourceKnowledgeId: source.id, sourceKnowledgeVersion: 1,
  importedAt: '2026-12-16T00:00:00.000Z', sourceHistory: [origin],
}

function room(brand, knowledgeEntries = []) {
  return {
    brand, enabled: true, memories: [], threads: [], manual: [], drafts: [], saved: [],
    documents: [], opportunities: [], knowledgeEntries, reviewDecisions: [],
  }
}

test('22B drift reflects source updates, pending revisions, retirement and current copies', () => {
  const updated = knowledgeReuseDrift(target, source, '2026-12-17')
  assert.deepEqual(updated, {code: 'source_updated', sourceVersion: 3, copyVersion: 1, updateAvailable: true})
  assert.equal(knowledgeReuseDrift({...target, status: 'draft'}, source, '2026-12-17')?.updateAvailable, false)
  const pending = knowledgeReuseDrift(target, {...source, status: 'in_review', version: 4}, '2026-12-17')
  assert.equal(pending?.code, 'source_pending')
  const retired = knowledgeReuseDrift(target,
    {...source, status: 'expired', version: 4, retiredAt: '2026-12-17T02:00:00.000Z'}, '2026-12-17')
  assert.equal(retired?.code, 'source_retired')
  assert.equal(retired?.updateAvailable, false)
  assert.equal(knowledgeReuseDrift({...target, sourceKnowledgeVersion: 3}, source, '2026-12-17'), undefined)
})

test('22B target review queue opens source drift and resolves an explicit independent-copy acknowledgement', () => {
  const sourceRoom = room(northstar, [source])
  const targetRoom = room(harbour, [target])
  const archive = [sourceRoom, targetRoom]
  const initial = buildKnowledgeReviewQueue(targetRoom, harbour, archive)
  const drift = initial.items.find(item => item.reasonCode === 'reuse_drift_updated')
  assert.ok(drift)
  assert.equal(drift.drift, 'source_updated')
  assert.equal(drift.updateAvailable, true)
  assert.equal(drift.subtitle, 'Northstar Advisory')
  assert.equal(drift.importedVersion, 1)
  assert.equal(drift.sourceVersion, 3)

  const resolvedRoom = {
    ...targetRoom,
    reviewDecisions: [{
      id: 'review-keep-1', itemKey: drift.key, kind: 'knowledge', action: 'resolved',
      targetId: target.id, targetVersion: target.version,
      date: '2026-12-17T01:00:00.000Z', actorId: 'actor-target',
      reason: 'Keep independent brand copy',
    }],
  }
  const resolved = buildKnowledgeReviewQueue(resolvedRoom, harbour, archive)
  assert.equal(resolved.items.find(item => item.key === drift.key)?.status, 'resolved')
  assert.equal(resolved.counts.open, 0)

  const pendingSource = {...source, status: 'in_review', version: 4}
  const pending = buildKnowledgeReviewQueue(targetRoom, harbour,
    [room(northstar, [pendingSource]), targetRoom])
  const pendingItem = pending.items.find(item => item.reasonCode === 'reuse_drift_pending')
  assert.ok(pendingItem)
  assert.equal(pendingItem.updateAvailable, false)
  assert.notEqual(pendingItem.key, drift.key)

  const retired = buildKnowledgeReviewQueue(targetRoom, harbour,
    [room(northstar, [{...source, status: 'expired', version: 4, retiredAt: '2026-12-17T02:00:00.000Z'}]), targetRoom])
  const retiredItem = retired.items.find(item => item.reasonCode === 'reuse_drift_retired')
  assert.ok(retiredItem)
  assert.equal(retiredItem.updateAvailable, false)
  assert.equal(buildKnowledgeReviewQueue(room(harbour, [{...target, status: 'draft'}]), harbour, archive)
    .items.some(item => item.reasonCode.startsWith('reuse_drift_')), false)
})

test('22B successor suggestions rank same-role and overlapping wording without auto-selection', () => {
  const entry = {
    ...target, id: 'knowledge-current', title: 'Harbour deliverables',
    body: 'Deliverables include a forecast model and weekly operating cadence.',
  }
  const strong = {
    ...entry, id: 'knowledge-strong', title: 'Harbour reporting deliverables',
    body: 'Deliverables include a forecast model and weekly operating review.',
  }
  const roleOnly = {
    ...entry, id: 'knowledge-role', title: 'Security information',
    body: 'Security questionnaire and uptime proof.',
  }
  const unrelated = {
    ...entry, id: 'knowledge-unrelated', role: 'objection', title: 'Pricing objection',
    body: 'Budget and price comparison.',
  }
  const ranked = rankKnowledgeSuccessors(entry, [unrelated, roleOnly, strong])
  assert.deepEqual(ranked.map(item => item.entry.id),
    ['knowledge-strong', 'knowledge-role', 'knowledge-unrelated'])
  assert.ok(ranked[0].score > ranked[1].score)
  assert.ok(ranked[0].matched.includes('forecast'))
  assert.ok(ranked[1].roleMatch)
  assert.equal(ranked[2].roleMatch, false)
})

test('22B ordinary edits preserve immutable sourceHistory for later approvals', () => {
  const edited = preserveKnowledgeProvenance(target, {
    ...target, title: 'Harbour tailored deliverables',
    body: 'Harbour tailored wording.', sourceHistory: [],
  })
  assert.deepEqual(edited.sourceHistory, [origin])
  assert.equal(edited.sourceKnowledgeVersion, 1)
  assert.equal(edited.sourceBrandId, 'brand-2201-0001')
})
