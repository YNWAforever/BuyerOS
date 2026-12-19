import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(name,context,next){return next(name.startsWith('.')&&!/\.[a-z]+$/.test(name)?`${name}.ts`:name,context)},
  load(url,context,next){
    if(!url.endsWith('.ts'))return next(url,context)
    return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText}
  },
})
const folder='../features/live/conversation/guided/'
const p=await import(folder+'proposal-brief.ts')
const {groundedProofCheck}=await import(folder+'proof-check.ts')
const {newRoom,start}=await import(folder+'session.ts')
const buyer={id:'long',name:'Longdan',version:3,eligibility:'accepted'}
const brand={id:'brand-qa',name:'QA Advisory',playbook:'services',product:'Advisory',market:'UK',approvedClaims:'ISO 9001 certification verified for advisory work.\nNo unapproved pricing or guarantees.\nWeekly operating cadence.'}
const note={brandId:brand.id,buyerId:buyer.id,buyerVersion:3,topics:['scope'],detail:'Priority: weekly review cadence',timing:'',date:'2026-12-17T00:00:00Z'}
const update={kind:'update',id:'e1',stage:'discovery',date:'2026-12-18T05:00:00Z',note:'Private note',requirements:'Initial diagnostic scope',questions:'',action:'Confirm scope',timing:'',gaps:['scope'],topics:['scope']}
const deal={id:'d1',brandId:brand.id,buyerId:buyer.id,buyerVersion:3,name:'Diagnostic',events:[update]}
const room={...newRoom(brand),manual:[buyer],buyerNotes:[note],opportunities:[deal]}
const draft=p.resolveProposalBrief({text:'Prepare a proposal brief for Longdan',buyers:[buyer],room,lang:'en',actorId:'qa'}).draft
const saved=p.buildProposalRecord({...draft,assumptions:draft.assumptions+'\nQA edited assumption'},'qa',1,new Date('2026-12-19T00:00:00Z'))

test('Phase 56A detects new confirmed records without touching the saved brief',()=>{
  const base={...room,proposalBriefs:[saved]}
  assert.equal(p.proposalChanges(base,buyer,saved,'en').hasChanges,false)
  const newerNote={...note,detail:'Priority: weekly review cadence\nWants weekly reporting updates',date:'2026-12-20T00:00:00Z'}
  const newerUpdate={...update,id:'e2',date:'2026-12-20T01:00:00Z',stage:'proposal',requirements:'Initial diagnostic scope\nImplementation roadmap',action:'Confirm sponsor and start date',gaps:['budget']}
  const changed={...base,buyerNotes:[newerNote],opportunities:[{...deal,events:[update,newerUpdate]}],proposalBriefs:[saved]}
  const change=p.proposalChanges(changed,buyer,saved,'en')
  assert.equal(change.hasChanges,true)
  assert.match(change.items.find(item=>item.kind==='scope').after,/weekly reporting updates/)
  assert.match(change.items.find(item=>item.kind==='scope').after,/Implementation roadmap/)
  assert.match(change.items.find(item=>item.kind==='next').after,/Confirm sponsor/)
  assert.match(change.items.find(item=>item.kind==='summary').after,/Proposal/)
  assert.notEqual(change.proposed.nextStep,saved.nextStep)
  assert.match(change.proposed.assumptions,/QA edited assumption/)
  assert.deepEqual(saved.scope,draft.scope)
})

test('Phase 56B creates a new immutable version and keeps earlier scope intact',()=>{
  const change=p.proposalChanges({...room,proposalBriefs:[saved]},buyer,saved,'en')
  const two=p.buildProposalRecord({...saved,...change.proposed},'qa',p.nextProposalBriefVersion({...room,proposalBriefs:[saved]},buyer.id,deal.id),new Date('2026-12-20T02:00:00Z'))
  assert.notEqual(two.id,saved.id)
  assert.equal(two.version,2)
  assert.equal(saved.version,1)
  assert.notEqual(two.id,saved.id)
})

test('Phase 56C surfaces saved brief follow-ups with date-aware states and opt-out priority',()=>{
  const today='2026-12-21'
  const base={...room,proposalBriefs:[saved]}
  const state=(followups,extra={})=>p.proposalFollowupItems({...base,followups,...extra},[buyer],'en',today,'qa','owner')
  assert.equal(state([])[0].status,'needs_date')
  assert.equal(state([{id:'f',dealId:'d1',eventId:'e1',date:'2026-12-19T00:00:00Z',status:'open',dueDate:'2026-12-25'}])[0].status,'waiting')
  assert.equal(state([{id:'f',dealId:'d1',eventId:'e1',date:'2026-12-19T00:00:00Z',status:'open',dueDate:'2026-12-21'}])[0].status,'due')
  const late=state([{id:'f',dealId:'d1',eventId:'e1',date:'2026-12-15T00:00:00Z',status:'open',dueDate:'2026-12-18'}])[0]
  assert.equal(late.status,'overdue');assert.equal(late.daysLate,3)
  assert.match(late.wording,/Confirm scope/i)
  const stop={id:'t',activeId:buyer.id,plan:{buyerId:buyer.id,assistant:{buyerId:buyer.id,versions:{long:3},reply:{sourceId:'s',signals:[],sizes:[],evidence:{},hold:'optout',unresolved:false,blocked:false}}}}
  assert.equal(state([],{threads:[stop]}).length,0)
  const stale=[saved,{...saved,id:'pb-2',version:2,scope:'Newest scope'}]
  assert.equal(p.proposalFollowupItems({...base,proposalBriefs:stale},[buyer],'en',today,'qa','owner')[0].brief.scope,'Newest scope')
  assert.equal(p.proposalFollowupItems(base,[buyer],'en',today,'someone-else','editor').length,0)
})

test('Phase 56D uses only approved positive sources and asks when proof is unconfirmed',()=>{
  const certified=groundedProofCheck(room,'Could you share your certification and guarantee?','en')
  assert.equal(certified.find(item=>item.topic==='certification').missing,false)
  assert.match(certified.find(item=>item.topic==='certification').sources[0],/ISO 9001/)
  assert.equal(certified.find(item=>item.topic==='guarantee').missing,true)
  assert.doesNotMatch(JSON.stringify(certified),/No unapproved pricing or guarantees/)
  const price=groundedProofCheck(room,'What is your best price and lead time?','en')
  assert.equal(price.every(item=>item.missing),true)
  assert.ok(price.every(item=>item.question.length>10))
  const zh=groundedProofCheck(room,'可以平啲同有現貨嗎？','zh')
  assert.equal(zh.find(item=>item.topic==='price').missing,true)
  assert.match(zh.find(item=>item.topic==='stock').question,/貨品同數量/)
  const approvedKnowledge={...room,knowledgeEntries:[{id:'k1',status:'approved',language:'en',title:'Delivery',body:'Standard delivery is ten working days after written confirmation.',version:1}]}
  assert.equal(groundedProofCheck(approvedKnowledge,'What is the lead time?','en').find(item=>item.topic==='delivery').missing,false)
})
