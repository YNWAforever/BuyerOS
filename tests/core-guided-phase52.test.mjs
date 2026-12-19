import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(name,context,next){
    return next(name.startsWith('.')&&!/\.[a-z]+$/.test(name)?`${name}.ts`:name,context)
  },
  load(url,context,next){
    if(!url.endsWith('.ts'))return next(url,context)
    return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{
      compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022},
    }).outputText}
  },
})

const folder='../features/live/conversation/guided/'
const {briefContext,buildLocalBuyerBriefTurn,currentBuyerBrief,readBuyerBrief,resolveBuyerBrief}=
  await import(folder+'buyer-brief.ts')
const {newRoom,start,record}=await import(folder+'session.ts')
const {parseSalesAsk}=await import(folder+'sales-recommendation.ts')

const today='2026-12-19'
const buyer={id:'long',name:'Longdan',version:3,eligibility:'accepted'}
const other={id:'hoo',name:'Hoo Hing',version:2,eligibility:'accepted'}
const buyers=[buyer,other]
const brand={id:'brand-qa',name:'QA',playbook:'wholesale',product:'Test',market:'UK'}
const base=()=>({...newRoom(brand),manual:buyers})
const update={kind:'update',id:'event-one',stage:'quotation',date:'2026-12-15T05:00:00Z',
  gaps:['volume','timing'],timing:'',action:'Review',note:'Private note',topics:[]}
const deal={id:'pack',brandId:brand.id,buyerId:buyer.id,buyerVersion:3,name:'Retail pilot',ownerId:'qa',events:[update]}
const note={brandId:brand.id,buyerId:buyer.id,buyerVersion:3,topics:['small'],detail:'Smaller formats',timing:'January',date:'2026-12-17'}
const followup={id:'follow',dealId:deal.id,eventId:update.id,date:'2026-12-16T05:00:00Z',status:'open',dueDate:today}
const room=()=>({...base(),buyerNotes:[note],opportunities:[deal],followups:[followup]})
const ask=(text,state=room(),extra={})=>resolveBuyerBrief({text,room:state,buyers,lang:'en',today,...extra})

test('Phase 52A suggests one question from the recorded gap and leaves sales advice alone',()=>{
  const next=ask('What should I ask Longdan?')
  assert.equal(next.mode,'next')
  assert.equal(next.next.kind,'ask')
  assert.equal(next.next.question,'What order volume are you considering?')
  assert.equal(next.next.dealName,'Retail pilot')
  assert.match(next.next.reason,/today/i)
  assert.equal(parseSalesAsk('What should I do next for Longdan?',buyers).intent,'buyer_next')
  assert.equal(ask('What should I do next for Longdan?'),undefined)
  assert.equal(ask('Longdan 下一步點問？',room(),{lang:'zh'}).next.question,'你哋預計訂購量大概係幾多？')
})

test('Phase 52A does not suggest a buyer question while a reply or stop request is open',()=>{
  const review={...start(base()),stage:'report',activeId:buyer.id,plan:{buyerId:buyer.id,id:'review',assistant:{
    buyerId:buyer.id,versions:{long:3},steps:[],reply:{sourceId:'source',signals:['sizes'],sizes:['2 kg'],evidence:{}},
  }}}
  const waiting=ask('What should I ask Longdan?',{...room(),threads:[review]})
  assert.equal(waiting.momentum.code,'waiting_on_us')
  assert.equal(waiting.next.kind,'review')
  assert.equal(waiting.next.question,undefined)
  const stop={...review,plan:{...review.plan,assistant:{...review.plan.assistant,reply:{...review.plan.assistant.reply,hold:'optout'}}}}
  const blocked=ask('What should I ask Longdan?',{...room(),threads:[stop]})
  assert.equal(blocked.next.kind,'stop')
  assert.equal(blocked.next.question,undefined)
  assert.equal(blocked.prep.questions.length,0)
  assert.match(blocked.prep.goal,/Do not arrange/)
})

test('Phase 52B prepares a call from confirmed records and at most three playbook questions',()=>{
  const prep=ask('Prepare a call with Longdan')
  assert.equal(prep.mode,'prep')
  assert.match(prep.prep.confirmed.join(' '),/Smaller formats/)
  assert.match(prep.prep.confirmed.join(' '),/Retail pilot/)
  assert.ok(prep.prep.questions.length<=3)
  assert.equal(prep.prep.questions[0],'What order volume are you considering?')
  assert.ok(prep.prep.questions.includes('When would be a good time to follow up?'))
  assert.doesNotMatch(JSON.stringify(prep.prep),/Private note|price|stock|guarantee/i)
  const services=ask('通話準備',{...room(),brand:{...brand,playbook:'services'},
    opportunities:[{...deal,events:[{...update,gaps:['scope','approver']}]}]},{lang:'zh',context:{buyerId:buyer.id}})
  assert.equal(services.mode,'prep')
  assert.doesNotMatch(services.prep.questions.join(' '),/包裝|訂購量|樣辦/)
  assert.equal(ask('Prepare a call with Longdan',room(),{context:{buyerId:other.id}}).buyer.id,buyer.id)
})

test('Phase 52 keeps the next step and call prep in the same thread after reload',()=>{
  let thread=start(base())
  let state=room()
  for(const [text,mode] of [['Where are we with Longdan?','status'],['What should I ask?','next'],['Call prep','prep']]){
    const result=ask(text,state,{context:briefContext(thread)})
    assert.equal(result.mode,mode)
    thread=buildLocalBuyerBriefTurn(thread,result,text,'en')
    state=JSON.parse(JSON.stringify(record(state,thread)))
    thread=state.threads[0]
    const restored=readBuyerBrief({room:state,buyers,lang:'en'},currentBuyerBrief(thread))
    assert.equal(restored.buyer.id,buyer.id)
    assert.equal(restored.mode,mode)
  }
  assert.equal(thread.id,state.active)
  const before=structuredClone(state)
  ask('What should I ask Longdan?',state)
  ask('Prepare a call with Longdan',state)
  assert.deepEqual(state,before)
})

test('Phase 52 asks for a buyer instead of guessing',()=>{
  assert.equal(ask('What should I ask Acme?').kind,'clarify')
  assert.equal(ask('Prepare a call with Longdan and Hoo Hing').kind,'clarify')
  assert.equal(ask('What should I ask?').kind,'clarify')
})
