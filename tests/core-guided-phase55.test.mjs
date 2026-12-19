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
const {newRoom,start}=await import(folder+'session.ts')
const buyer={id:'long',name:'Longdan',version:3,eligibility:'accepted'}
const brand={id:'brand-qa',name:'QA Advisory',playbook:'services',product:'Advisory',market:'UK',signature:'QA',
  approvedClaims:'Approved claim: weekly review cadence.',exclusions:'Do not promise delivery dates.'}
const note={brandId:brand.id,buyerId:buyer.id,buyerVersion:3,topics:['scope'],detail:'Priority: weekly review cadence',timing:'January',date:'2026-12-17'}
const update={kind:'update',id:'e1',stage:'discovery',date:'2026-12-18T05:00:00Z',note:'Private seller inference not confirmed',requirements:'Forecast model and weekly operating reviews',questions:'',action:'Confirm first-phase scope and sponsor',timing:'',gaps:['scope','budget'],topics:['scope']}
const deal={id:'d1',brandId:brand.id,buyerId:buyer.id,buyerVersion:3,name:'Diagnostic',events:[update]}
const room={...newRoom(brand),manual:[buyer],buyerNotes:[note],opportunities:[deal]}
const resolve=(text,extra={})=>p.resolveProposalBrief({text,buyers:[buyer],room,lang:'en',actorId:'qa',...extra})

test('Phase 55B builds a grounded proposal brief from confirmed records and approved references',()=>{
  const before=structuredClone(room)
  const result=resolve('Prepare a proposal brief for Longdan')
  assert.equal(result.kind,'brief')
  assert.equal(result.target,'proposal')
  assert.equal(result.dealName,'Diagnostic')
  assert.match(result.draft.scope,/Forecast model and weekly operating reviews/)
  assert.match(result.draft.scope,/Priority: weekly review cadence/)
  assert.match(result.draft.scope,/Preferred timing: January/)
  assert.match(result.draft.openQuestions,/Scope and deliverables/)
  assert.match(result.draft.assumptions,/No price, stock, delivery date/)
  assert.match(result.draft.assumptions,/Do not promise delivery dates/)
  assert.equal(result.draft.approvedReferences,'Approved claim: weekly review cadence.')
  assert.match(result.draft.summary,/only confirmed notes/)
  assert.doesNotMatch(JSON.stringify(result.draft),/Private seller inference|Golden|Thai rice|packaging|\$|guaranteed/i)
  assert.deepEqual(room,before)
})

test('Phase 55B handles Cantonese and never guesses a buyer or opportunity',()=>{
  const zh=resolve('幫我準備 Longdan 提案摘要',{lang:'zh'})
  assert.equal(zh.kind,'brief')
  assert.match(zh.draft.scope,/Forecast model/)
  assert.match(zh.draft.assumptions,/價錢、存貨、交期/)
  assert.equal(resolve('Prepare a proposal brief for Acme').kind,'clarify')
  assert.equal(resolve('Prepare a proposal brief',{context:{buyerId:'long'}}).kind,'brief')
  assert.equal(resolve('Prepare a proposal brief',{context:{buyerId:'long',version:2}}).kind,'clarify')
  const noDeal=resolve('Prepare a proposal brief for Longdan',{room:{...room,opportunities:[]}})
  assert.equal(noDeal.kind,'clarify')
  assert.match(noDeal.text,/No active opportunity/)
})

test('Phase 55B uses a cautious fallback when no requirements are confirmed',()=>{
  const empty={...room,buyerNotes:[],opportunities:[{...deal,events:[{...update,requirements:'',action:''}]}]}
  const result=resolve('Prepare a quote summary for Longdan',{room:empty,target:'quote'})
  assert.equal(result.target,'quote')
  assert.match(result.draft.scope,/No buyer requirements or preferences are confirmed yet/)
  assert.doesNotMatch(JSON.stringify(result),/Forecast model|Price:|guaranteed/i)
})

test('Phase 55B saves versioned records and generates grounded follow-up wording',()=>{
  const result=resolve('Prepare a proposal brief for Longdan')
  const one=p.buildProposalRecord(result.draft,'qa',1,new Date('2026-12-19T00:00:00Z'))
  const two=p.buildProposalRecord({...result.draft,scope:'Edited confirmed scope'},'qa',2,new Date('2026-12-20T00:00:00Z'))
  assert.match(one.id,/^pb-/)
  assert.equal(one.version,1)
  assert.notEqual(one.id,two.id)
  assert.equal(p.nextProposalBriefVersion({...room,proposalBriefs:[one]},buyer.id,deal.id),2)
  const wording=p.proposalFollowUpWording(one,buyer.name,'en','2026-12-24')
  assert.match(wording,/weekly review cadence/)
  assert.match(wording,/Confirm first-phase scope and sponsor/)
  assert.match(wording,/2026-12-24/)
  assert.doesNotMatch(wording,/Private seller inference|guarantee|discount/i)
  const thread=p.buildLocalProposalBriefTurn(start(room),result,'Prepare a proposal brief for Longdan','en')
  assert.equal(p.isLocalProposalBriefPlan(thread.plan),true)
  assert.equal(thread.activeId,buyer.id)
  const changes=p.markProposalBrief(['other'],one.id)
  assert.equal(p.savedProposalBriefId(changes),one.id)
  assert.deepEqual(changes.includes('other'),true)
})
