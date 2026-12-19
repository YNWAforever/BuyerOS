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

const { defaultGapsFor, gapsFor, questionFor, stagesFor, strategy, opportunityDraft } =
  await import('../features/live/conversation/guided/opportunities.ts')
const { knowledgeCoverage, recommendedKnowledgeRoles } = await import('../features/live/conversation/guided/knowledge.ts')
const { brandPlaybook } = await import('../features/live/conversation/guided/model.ts')

const state = {
  stage: 'discovery',
  note: 'The buyer wants a joint go-to-market pilot for finance teams.',
  requirements: 'Two markets',
  questions: '',
  action: '',
  timing: 'Q1',
  gaps: ['scope', 'approver'],
  topics: ['scope', 'outcome'],
}

test('wholesale, services and partnership packs use distinct stages and gaps', () => {
  assert.ok(stagesFor('wholesale').includes('evaluation'))
  assert.equal(stagesFor('services').includes('evaluation'), false)
  assert.deepEqual(stagesFor('partnership'), [
    'identified', 'contacted', 'discovery', 'evaluation', 'proposal', 'negotiation', 'won', 'lost',
  ])
  assert.deepEqual(defaultGapsFor('wholesale', 'evaluation'), ['feedback', 'volume', 'approver'])
  assert.deepEqual(defaultGapsFor('services', 'evaluation'), ['scope', 'decision', 'timing'])
  assert.deepEqual(defaultGapsFor('partnership', 'evaluation'), ['scope', 'decision', 'timing'])
  assert.equal(gapsFor('services').includes('format'), false)
  assert.equal(gapsFor('partnership').includes('format'), false)
})

test('pack-specific wording avoids pack-size and sample questions for advisory work', () => {
  assert.match(strategy(state, 'en', 'scope', 'services').action, /first-phase outcomes/)
  assert.match(strategy(state, 'en', 'scope', 'partnership').action, /pilot segment/)
  assert.match(questionFor('services', 'scope').en, /out of scope/)
  assert.match(questionFor('partnership', 'scope').zh, /聯合活動/)
  assert.match(questionFor('wholesale', 'format').en, /pack sizes/)
  assert.doesNotMatch(questionFor('services', 'scope').en, /pack size|sample/i)
})

test('opportunity drafts use the selected pack and ignore legacy playbook values safely', () => {
  assert.equal(brandPlaybook({ id: 'legacy', name: 'Old brand', project: '', market: '', product: '', positioning: '', criteria: '', tone: '', exclusions: '' }), 'wholesale')
  const brand = {
    id: 'northstar', name: 'Northstar Advisory', project: 'UK', market: 'UK', product: 'Advisory',
    positioning: '', criteria: '', tone: '', exclusions: '', playbook: 'partnership',
  }
  const buyer = { id: 'B1', name: 'Northbank', channel: 'w', region: { en: 'UK', zh: '英國' }, signal: { en: '', zh: '' }, question: { en: '', zh: '' }, date: '2026-12-15', eligibility: 'accepted', version: 1, unclassified: false }
  const deal = {
    id: 'D1', buyerId: 'B1', buyerVersion: 1, brandId: 'northstar', name: 'Joint advisory pilot',
    events: [{ ...state, id: 'E1', date: '2026-12-15', kind: 'update' }],
  }
  const room = { brand, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [], opportunities: [deal] }
  const draft = opportunityDraft(room, buyer, deal, 'en')
  assert.match(draft.body, /customer segment and joint activities/)
  assert.doesNotMatch(draft.body, /pack size|sample/i)
})

test('knowledge coverage recommends roles per pack and counts unassigned documents as general', () => {
  assert.deepEqual(recommendedKnowledgeRoles('wholesale'), ['profile', 'offer', 'proof', 'objection'])
  assert.ok(recommendedKnowledgeRoles('partnership').includes('template'))
  const coverage = knowledgeCoverage([
    { id: 'a', name: 'brief.md', kind: 'file', sourceType: 'md', date: '2026-12-15', version: 1, characters: 10, chunks: [], role: 'offer' },
    { id: 'b', name: 'notes.md', kind: 'file', sourceType: 'md', date: '2026-12-15', version: 1, characters: 10, chunks: [] },
  ], 'services')
  assert.equal(coverage.roles.offer, 1)
  assert.equal(coverage.roles.general, 1)
  assert.deepEqual(coverage.missing, ['profile', 'proof', 'objection', 'template'])
})
