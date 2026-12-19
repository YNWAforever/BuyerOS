import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})
const {commitDeal,activeEvents,currentUpdate,opportunityDraft,scopedDeals,strategy,proposeUpdate}=await import('../features/live/conversation/guided/opportunities.ts')
const {newRoom}=await import('../features/live/conversation/guided/session.ts')
const brand={id:'golden',name:'Golden Resources',product:'Thai rice',market:'UK',tone:''}
const buyer={id:'B01',name:'Longdan',eligibility:'accepted',version:1}
const room={...newRoom(brand),buyerNotes:[{buyerId:'B01',buyerVersion:1,brandId:brand.id,topics:['small'],detail:'Internal only'}]}
const first={id:'one',kind:'update',stage:'evaluation',note:'Samples arrived',date:'2026-12-14T00:00:00Z',
  requirements:'Inspect aroma',questions:'Timing?',action:'Follow up',timing:'Friday',topics:['tasting'],gaps:['feedback','volume']}
const one=commitDeal(room,buyer,null,'Jasmine rice',first)
const jasmine=one.opportunities[0]
const two=commitDeal(one,buyer,null,'Retail packs',{...first,id:'two',stage:'quotation',note:'Quote requested',gaps:['format']})
test('a buyer may have independent opportunities but an older or foreign identity cannot open them',()=>{
  assert.equal(scopedDeals(two,buyer).length,2)
  for(const patch of [{id:'B02'},{version:2},{eligibility:'pending'}])assert.deepEqual(scopedDeals(two,{...buyer,...patch}),[])
  assert.deepEqual(scopedDeals({...two,enabled:false},buyer),[])
  assert.deepEqual(scopedDeals({...two,brand:{...brand,id:'harbour'}},buyer),[])
  assert.throws(()=>commitDeal(two,buyer,null,' jasmine   rice ',first))
  assert.throws(()=>commitDeal(two,{...buyer,id:'B02'},jasmine,'Jasmine rice',first))
})
test('edits and undo append events, reject stale edits and preserve other deals',()=>{
  const updated=commitDeal(two,buyer,jasmine,jasmine.name,{...first,id:'three',stage:'negotiation'})
  const deal=updated.opportunities.find(d=>d.id===jasmine.id)
  assert.equal(currentUpdate(deal).stage,'negotiation')
  assert.equal(currentUpdate(jasmine).stage,'evaluation')
  assert.throws(()=>commitDeal(updated,buyer,jasmine,jasmine.name,{...first,id:'stale'}))
  const undone=commitDeal(updated,buyer,deal,deal.name,{kind:'undo',target:'three',id:'four',date:first.date})
  const item=undone.opportunities.find(d=>d.id===jasmine.id)
  assert.equal(currentUpdate(item).stage,'evaluation')
  assert.equal(item.events.length,3)
  assert.equal(activeEvents(item).length,1)
  assert.equal(currentUpdate(undone.opportunities.find(d=>d.id!==item.id)).stage,'quotation')
  assert.deepEqual(undone.buyerNotes,room.buyerNotes)
})
test('stage and reviewed gaps drive strategy and copy, with no unsupported odds or private notes',()=>{
  const s=strategy(first,'en','volume')
  assert.match(s.action,/volume|quantity/i)
  assert.match(s.assessment,/evaluation/i)
  assert.doesNotMatch(s.assessment,/%/)
  assert.equal(strategy(first,'en','terms').priority,'feedback')
  for(const stage of ['won','lost'])assert.equal(strategy({...first,stage},'en').priority,undefined)
  for(const lang of ['en','zh']){
    const copy=opportunityDraft(two,buyer,jasmine,lang)
    assert.match(copy.subject,/Jasmine rice/)
    assert.match(copy.body,/Longdan/)
    assert.match(copy.body,/feedback|試食|意見/)
    assert.doesNotMatch(copy.body,/Internal only|Samples arrived|Inspect aroma|Retail packs|Friday/)
  }
})
test('English opportunity previews localize the two Longdan names without changing their source or drafts',()=>{
  const records={...two,opportunities:two.opportunities.map(d=>({...d,name:d.id===jasmine.id?'泰國香米':'零售細包裝'}))}
  const before=structuredClone(records)
  for(const deal of records.opportunities){
    const rice=deal.id===jasmine.id
    const english=rice?'Thai jasmine rice':'smaller retail packs'
    const preview=opportunityDraft(records,buyer,deal,'en')
    assert.equal(preview.subject,'Following up on '+english)
    assert.ok(preview.body.includes('I’m following up about '+english+'.'))
    assert.doesNotMatch(preview.subject+preview.body,/\p{Script=Han}/u)
    assert.match(preview.body,rice?/feedback on the samples/:/pack sizes/)
    assert.doesNotMatch(preview.body,rice?/retail packs/:/jasmine rice/)
    const zh=opportunityDraft(records,buyer,deal,'zh')
    assert.ok(zh.subject.includes(deal.name)&&zh.body.includes(deal.name))
    assert.deepEqual(opportunityDraft(records,buyer,deal,'en'),preview)
  }
  assert.deepEqual(records,before)
})
test('unknown and mixed names stay out of English copy unless the seller supplies English wording',()=>{
  for(const name of ['自家品牌燕麥','香米 special edition','泰國香米（內部）']){
    const deal={...jasmine,name}
    const r={...room,opportunities:[deal]}
    const copy=opportunityDraft(r,buyer,deal,'en')
    assert.doesNotMatch(copy.subject+copy.body,/\p{Script=Han}|undefined|null/u)
    const local=opportunityDraft(r,buyer,deal,'en',undefined,'Retail range')
    assert.ok(local.body.includes('Retail range')&&local.subject.includes('Retail range'))
    assert.equal(opportunityDraft(r,buyer,deal,'zh',undefined,'Retail range').subject,'跟進'+name)
    assert.equal(deal.name,name)
  }
})
test('a proposal keeps confirmed facts and leaves both outcome and gaps editable',()=>{
  const draft=proposeUpdate('Wants a quote.',{intent:'update',topics:['price'],timing:'next week',stage:'quotation'},'en',first)
  assert.match(draft.requirements,/Inspect aroma/)
  assert.equal(draft.timing,'next week')
  assert.ok(draft.gaps.includes('volume'))
  assert.ok(draft.topics.includes('price'))
  assert.equal(first.stage,'evaluation')
})
