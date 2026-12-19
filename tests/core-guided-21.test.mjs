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
  reviewerWorkload, ruleTuningSuggestions,
} = await import('../features/live/conversation/guided/action-inbox-model.ts')

const review = { assignedActorId:'owner', approvalPending:true }
const entries = [
  { id:'review:1', kind:'review', status:'active', review },
  { id:'review:2', kind:'review', status:'active', review:{ assignedActorId:null } },
  { id:'review:closed', kind:'review', status:'closed', review:{ assignedActorId:'owner', approvalPending:true } },
  { id:'knowledge:1', kind:'knowledge', status:'active', knowledge:{ assignedActorId:'owner' } },
  { id:'followup:1', kind:'followup', status:'active', task:{ ownerId:'owner' } },
  { id:'reply:1', kind:'reply', status:'active', task:{} },
]

test('21B reviewer workload isolates active assigned work and second-signature bottlenecks', () => {
  const rows = reviewerWorkload(entries)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].ownerId, 'owner')
  assert.deepEqual(rows[0], {
    ownerId:'owner', reviews:1, knowledge:1, followups:1, replies:0, total:3, secondSignature:1,
  })
  assert.equal(rows[1].ownerId, null)
  assert.deepEqual(rows[1], {
    ownerId:null, reviews:1, knowledge:0, followups:0, replies:1, total:2, secondSignature:0,
  })
})

test('21B rule tuning turns repeated issues and rule friction into owner-only suggestions', () => {
  const base = {
    key:'k', itemKey:'k', kind:'suggestion', reasonCode:'banned_phrase', title:'T', subtitle:'',
    preview:'', status:'open', assignedActorId:null, history:[],
    term:'guarantee',
  }
  const knowledge = {
    items: [
      base,
      { ...base, key:'k2', itemKey:'k2', term:'guarantee' },
      { ...base, key:'k3', itemKey:'k3', reasonCode:'unapproved_claim', term:'certified' },
      { ...base, key:'k4', itemKey:'k4', kind:'document', reasonCode:'source_updated', term:undefined },
      { ...base, key:'k5', itemKey:'k5', kind:'document', reasonCode:'stale_document', term:undefined },
      { ...base, key:'closed', itemKey:'closed', status:'resolved' },
    ],
    history: [],
    counts: { open:5, assigned:0, resolved:1, rejected:0, total:6 },
  }
  const rules = [
    { code:'banned_phrase', acknowledgements:2, invalidations:1 },
    { code:'numeric_conflict', acknowledgements:0, invalidations:0 },
  ]
  const suggestions = ruleTuningSuggestions(rules, knowledge)
  const claims = suggestions.find(item => item.kind === 'claims')
  assert.equal(claims.count, 3)
  assert.deepEqual(claims.terms, ['guarantee', 'certified'])
  assert.equal(claims.target, 'profile')
  assert.equal(claims.suggestionOnly, true)
  const sources = suggestions.find(item => item.kind === 'sources')
  assert.equal(sources.count, 2)
  assert.equal(sources.target, 'sources')
  const rulesSuggestion = suggestions.find(item => item.kind === 'rules')
  assert.equal(rulesSuggestion.count, 3)
  assert.deepEqual(rulesSuggestion.terms, ['banned_phrase'])
  assert.equal(rulesSuggestion.suggestionOnly, true)
  assert.deepEqual(ruleTuningSuggestions([], { items: [], history: [], counts: {} }), [])
})
