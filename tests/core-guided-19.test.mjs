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

const { buildKnowledgeReviewQueue } = await import('../features/live/conversation/guided/knowledge-review.ts')
const { KnowledgeReviewInbox } = await import('../features/live/conversation/guided/knowledge-review-inbox.tsx')

const brand = {
  id: 'northstar', name: 'Northstar Advisory', project: 'UK', market: 'UK', product: 'Advisory',
  positioning: 'Outcome-led', criteria: 'COOs', tone: 'Direct', exclusions: '',
  approvedClaims: '99% uptime', bannedPhrases: 'guarantee',
}
const room = {
  brand, enabled: true, memories: [], manual: [], drafts: [], saved: [], opportunities: [],
  threads: [
    { id: 't1', title: 'Old brief chat', stage: 'document', log: [
      { by: 'user', text: 'What uptime?', citations: [
        { docId: 'd1', docName: 'brief.md', docVersion: 1, chunkId: 'c1', excerpt: 'Old fact' },
      ] },
    ], plan: { assistant: { document: { citations: [
      { docId: 'd1', docName: 'brief.md', docVersion: 1, chunkId: 'c1', excerpt: 'Old fact' },
    ] }, reply: null } } },
    { id: 't2', title: 'Unanswered chat', stage: 'document', log: [
      { by: 'user', text: 'Can we guarantee faster delivery?' },
    ], plan: { assistant: { document: { supported: false } } } },
  ],
  documents: [
    { id: 'd1', name: 'brief.md', kind: 'file', sourceType: 'md', date: '2026-12-01', version: 2,
      reviewBy: '2026-12-01', owner: 'A', characters: 50,
      chunks: [{ id: 'c1', text: 'We guarantee 95% uptime within 12 hours.' }] },
  ],
  knowledgeEntries: [
    { id: 'k1', role: 'offer', title: 'Pending answer', body: 'Waiting.', sensitive: false,
      status: 'in_review', version: 1, authorId: 'a' },
  ],
  reviewDecisions: [],
}

test('19B review queue combines lifecycle and suggestions with stable keys and decision overlay', () => {
  const before = JSON.stringify(room)
  const initial = buildKnowledgeReviewQueue(room, brand)
  assert.ok(initial.items.length >= 6)
  const kinds = new Set(initial.items.map(item => item.kind))
  assert.ok(kinds.has('document') && kinds.has('knowledge') && kinds.has('source_change'))
  assert.ok(kinds.has('claim_conflict') && kinds.has('numeric_conflict') && kinds.has('suggestion'))
  assert.equal(initial.counts.open, initial.items.length)
  const document = initial.items.find(item => item.kind === 'document')
  assert.match(document.key, /^doc-[0-9a-f]{8}$/)
  assert.equal(JSON.stringify(room), before)

  const assigned = {
    ...room,
    reviewDecisions: [{
      id: 'review-1', itemKey: document.key, kind: 'document', action: 'assigned',
      assignedActorId: 'reviewer-1', reason: 'Assign to ops', date: '2026-12-20T00:00:00Z', actorId: 'owner',
    }],
  }
  const afterAssign = buildKnowledgeReviewQueue(assigned, brand)
  const assignedDocument = afterAssign.items.find(item => item.key === document.key)
  assert.equal(assignedDocument.status, 'assigned')
  assert.equal(assignedDocument.assignedActorId, 'reviewer-1')
  assert.equal(assignedDocument.history.length, 1)
  const unassigned = buildKnowledgeReviewQueue({...room,reviewDecisions:[...assigned.reviewDecisions,{
    id:'unassign',itemKey:document.key,kind:'document',action:'assigned',actorId:'owner',
  }]},brand).items.find(item=>item.key===document.key)
  assert.equal(unassigned.status,'open')
  assert.equal(unassigned.assignedActorId,null)

  const resolved = {
    ...room,
    reviewDecisions: [...assigned.reviewDecisions, {
      id: 'review-2', itemKey: document.key, kind: 'document', action: 'resolved',
      reason: 'Reviewed', date: '2026-12-20T01:00:00Z', actorId: 'reviewer-1',
    }],
  }
  const afterResolve = buildKnowledgeReviewQueue(resolved, brand)
  const resolvedDocument = afterResolve.items.find(item => item.key === document.key)
  assert.equal(resolvedDocument.status, 'resolved')
  assert.equal(resolvedDocument.history.length, 2)
  assert.equal(afterResolve.history.length, 2)
})

test('19B replacement evidence, renewed deadlines and new conflicts get independent reviews',()=>{
  const initial=buildKnowledgeReviewQueue(room,brand)
  const copy=structuredClone(room)
  copy.reviewDecisions=initial.items.map((item,index)=>({
    id:`decision-${index}`,kind:item.kind,itemKey:item.key,action:'resolved',actorId:'owner',
  }))
  copy.documents[0].version++
  copy.documents[0].reviewBy='2026-11-01'
  const revised=buildKnowledgeReviewQueue(copy,brand)
  for(const kind of ['document','claim_conflict','source_change','numeric_conflict']){
    assert.ok(revised.items.some(item=>item.kind===kind&&item.status==='open'),kind)
  }
  const next=structuredClone(room)
  next.documents[0].chunks[0].text='Certified review. Certified delivery. 百分之百準時。'
  const findings=buildKnowledgeReviewQueue(next,{...brand,approvedClaims:'Certified review.'})
  assert.deepEqual(findings.items.filter(item=>item.kind==='claim_conflict').map(item=>item.term).sort(),
    ['Certified','百分之百'].sort())
})

test('19B closed history survives renewal, rejection and approval, without reopening a newer version',()=>{
  const initial=buildKnowledgeReviewQueue(room,brand)
  const copy=structuredClone(room)
  const document=initial.items.find(item=>item.kind==='document')
  const answer=initial.items.find(item=>item.kind==='knowledge')
  copy.documents[0].reviewBy='2099-12-12'
  Object.assign(copy.knowledgeEntries[0],{status:'draft',version:2})
  copy.reviewDecisions=[
    {id:'renew',itemKey:document.key,kind:'document',targetId:'d1',action:'renewed'},
    {id:'reject',itemKey:answer.key,kind:'knowledge',targetId:'k1',targetVersion:2,action:'rejected'},
  ]
  const closed=buildKnowledgeReviewQueue(copy,brand)
  assert.equal(closed.items.find(item=>item.key===document.key).status,'resolved')
  assert.ok(closed.items.find(item=>item.key===answer.key).canReopen)
  Object.assign(copy.knowledgeEntries[0],{status:'approved',version:4})
  copy.reviewDecisions.push({id:'approve',itemKey:'later-answer',kind:'knowledge',targetId:'k1',targetVersion:4,action:'approved'})
  const newer=buildKnowledgeReviewQueue(copy,brand)
  assert.equal(newer.items.find(item=>item.key===answer.key).canReopen,false)
  assert.equal(newer.items.find(item=>item.key==='later-answer').status,'resolved')
  const other=buildKnowledgeReviewQueue({...room,brand:{...brand,id:'other'}},brand)
  assert.equal(other.history.length,0)
})

test('19B review inbox renders assignment, resolution and preview controls and becomes read-only for viewers', () => {
  const studio = {
    t: (zh, en) => en, lang: 'en', canWrite: true, isTemp: false, room, brand,
    actorId: 'owner', members: [{ actorId: 'reviewer-1', name: 'Reviewer One', active: true, role: 'editor', version: 1 }],
    setPanel() {}, openThread() {}, updateDocumentMetadata() {}, saveKnowledgeEntry() {}, recordKnowledgeReviewDecision() { return true },
  }
  const html = renderToStaticMarkup(createElement(KnowledgeReviewInbox, { s: studio }))
  assert.match(html, /data-knowledge-review-inbox/)
  assert.match(html, /Knowledge review inbox/)
  assert.match(html, /Renew 90 days/)
  assert.match(html, /Preview &amp; history/)
  assert.match(html, /Resolve/)
  assert.match(html, /Reject/)
  assert.match(html, /Approve/)
  assert.match(html, /Recent review decisions|Knowledge review inbox/)
  const readonly = renderToStaticMarkup(createElement(KnowledgeReviewInbox, { s: { ...studio, canWrite: false } }))
  assert.match(readonly, /data-knowledge-review-inbox/)
  assert.doesNotMatch(readonly, /Renew 90 days/)
  assert.doesNotMatch(readonly, /Create review suggestion/)
})
