import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})
const {start,newRoom}=await import('../features/live/conversation/guided/session.ts')
const {resolvePilot,continueSource,protectedDraft,chatDefaults}=await import('../features/live/conversation/guided/pilot-flow.ts')
const data=JSON.parse(readFileSync(new URL('../features/studio-preview/records.json',import.meta.url),'utf8'))
const brand={id:'golden',name:'Golden Resources',market:'UK',product:'Thai rice',tone:''}
const projects=[{...data,brand,source:{...data.source,version:1},buyers:data.buyers.map((b,i)=>({...b,eligibility:i===2?'pending':'accepted',version:1}))}]
const room=newRoom(brand)
const base=start(room)
const plan=(brief,actions)=>({id:'p',brief,decision:actions[0],steps:actions.map(action=>({id:action,action,requires:[],status:'ready',skill:'review-buyers'}))})
test('compound request asks for file only once and retains email after a correction',()=>{
  const prompt='幫我用 TC-01 睇吓英國邊類買家啱，揀三間，再寫封英文開發信。'
  const t=resolvePilot(base,room,projects,'zh',prompt,plan({...base.brief,email:true},['document','compare','draft']),true)
  assert.equal(t.source,false)
  assert.equal(t.awaitingSource,true)
  const confirmed=continueSource({...t,source:true},room,projects)
  assert.equal(confirmed.stage,'choose')
  assert.equal(confirmed.citationVersion,1)
  const next=resolvePilot(confirmed,room,projects,'zh','今次改睇餐飲供應商，揀兩間就得。',plan({...confirmed.brief,channel:'f',count:2},['compare','draft']),true)
  assert.deepEqual(next.selected,['B07','B17'])
  assert.equal(next.brief.email,true)
  assert.equal(next.source,true)
})
test('an ineligible or viewer attempt cannot create a working draft or erase a previous manual edit',()=>{
  const [a,,blocked]=projects[0].buyers
  const first=protectedDraft(base,room,a,true,'intro')
  first.working.body='Preserve this'
  const denied=protectedDraft(first,room,blocked,true,'intro')
  assert.equal(denied.blockedBy,'eligibility')
  assert.equal(denied.working.body,'Preserve this')
  assert.equal(protectedDraft(base,room,a,false,'intro').working,undefined)
  const follow=protectedDraft(first,room,a,true,'followup')
  assert.equal(follow.working.kind,'followup')
  assert.equal(protectedDraft(follow,room,a,true,'intro').working.body,'Preserve this')
})
test('personal defaults are subordinate to brand scope, and skipped while paused',()=>{
  const personal=[{scope:'workspace',text:'Use Chinese'},{scope:'workspace',text:'Keep emails short'}]
  const branded={...room,memories:[{scope:'brand',text:'Use English'}]}
  assert.equal(chatDefaults(room,personal).brief.language,'zh')
  assert.equal(chatDefaults(branded,personal).brief.language,'en')
  assert.equal(chatDefaults(branded,personal).brief.concise,true)
  assert.equal(chatDefaults({...room,enabled:false},personal).brief.concise,false)
})
test('reducing count retains reviewed order, without silently reordering changed buyer picks',()=>{
  const t={...base,stage:'shortlist',selected:['B10','B02','B01'],brief:{...base.brief,channel:'w'}}
  const next=resolvePilot(t,room,projects,'en','Make it 2 buyers',plan({...t.brief,count:2},['compare']),true)
  assert.deepEqual(next.selected,['B10','B02'])
})
test('an unapproved price in a brief cannot become verified via an automatic patch',async()=>{
  const {newDraft,reviewDraft,verifiedTemplate}=await import('../features/live/conversation/guided/draft-model.ts')
  const buyer=projects[0].buyers[0]
  const draft=newDraft(brand,buyer,base.brief)
  assert.equal(verifiedTemplate(draft,buyer,brand),true)
  const price=reviewDraft(draft,buyer,brand,{...base.brief,product:'Thai rice at £10 per bag'}).proposed
  assert.equal(verifiedTemplate(price,buyer,brand),false)
  assert.equal(verifiedTemplate({...draft,body:'Guaranteed £10!'},buyer,brand),false)
})
test('only a server supplied version floor is needed when earlier text is inaccessible',async()=>{
  const {saveDraft}=await import('../features/live/conversation/guided/session.ts')
  const d=protectedDraft(base,room,projects[0].buyers[0],true,'intro')
  const r=saveDraft({...room,versionFloor:{B01:5}},d.working,d.id)
  assert.equal(r.drafts[0].version,6)
})
