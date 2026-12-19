import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})
const {laneFor,proposeReplyUpdate,saveReplyUpdate,mergePreference,saveReplyDraft}=await import('../features/live/conversation/guided/buyer-reply.ts')
const {newRoom}=await import('../features/live/conversation/guided/session.ts')
const {currentUpdate}=await import('../features/live/conversation/guided/opportunities.ts')
const brand={id:'golden',name:'Golden Resources',product:'Thai rice',market:'UK'}
const buyer={id:'B01',name:'Longdan',version:1,eligibility:'accepted'}
const signals=['positive','oversize','sizes','pricing']
const reply={sourceId:'request',signals,sizes:['2 kg','5 kg'],productId:'rice',packId:'packs',evidence:{}}
function opportunity(id,stage,topics,gaps){
  return {id,name:id,brandId:'golden',buyerId:'B01',buyerVersion:1,events:[{kind:'update',id:'start',date:'2026-12-14',
    note:id+' original',requirements:id+' private',questions:'',action:'Next',timing:'Next week',stage,topics,gaps}]}
}
const rice=opportunity('rice','evaluation',['samples','tasting'],['feedback','approver'])
const packs=opportunity('packs','quotation',['small','price'],['format','volume'])
const room={...newRoom(brand),opportunities:[rice,packs],buyerNotes:[{brandId:'golden',buyerId:'B01',buyerVersion:1,topics:['tasting'],action:'Ask about timing',timing:'Friday',detail:'Prior',done:false}]}
test('the product update retains pricing isolation and the packaging proposal carries sizes',()=>{
  const product=proposeReplyUpdate(rice,'product',reply,signals,'en')
  const packaging=proposeReplyUpdate(packs,'pack',reply,signals,'en')
  assert.match(product.note,/positive/i)
  assert.doesNotMatch(product.note,/2 kg|5 kg|pric/i)
  assert.ok(!product.gaps.includes('feedback'))
  assert.match(packaging.requirements,/2 kg.*5 kg/)
  assert.match(packaging.note,/pric/i)
  assert.doesNotMatch(packaging.note,/positive/i)
  assert.ok(packaging.gaps.includes('volume'))
  assert.ok(!packaging.gaps.includes('format'))
  const before=structuredClone(room)
  const next=saveReplyUpdate(room,buyer,rice,reply.sourceId,product)
  assert.deepEqual(room,before)
  assert.deepEqual(next.opportunities.find(d=>d.id==='packs'),packs)
  assert.equal(currentUpdate(next.opportunities[0]).stage,'evaluation')
  assert.throws(()=>saveReplyUpdate(next,buyer,next.opportunities[0],reply.sourceId,product))
})
test('unchecked facts are omitted and confirmed buyer memory merges without erasing existing work',()=>{
  const selected=['oversize']
  const change=proposeReplyUpdate(packs,'pack',reply,selected,'en')
  assert.doesNotMatch(change.note,/2 kg|5 kg|pric/i)
  const next=mergePreference(room,buyer,'Prefer smaller retail packs')
  assert.deepEqual(next.buyerNotes[0].topics,['tasting','small'])
  assert.equal(next.buyerNotes[0].action,'Ask about timing')
  assert.match(next.buyerNotes[0].detail,/Prior.*Prefer smaller/s)
  assert.deepEqual(room.buyerNotes[0].topics,['tasting'])
  assert.throws(()=>mergePreference({...room,enabled:false},buyer,'No'))
})
test('draft save is isolated and rejects a stale deal reference or a different buyer',()=>{
  const copy={subject:'Pack sizes',body:'What volume would work?'}
  const next=saveReplyDraft(room,buyer,packs,copy,'en')
  assert.equal(next.opportunities[0].events.at(-1).body,copy.body)
  assert.deepEqual(next.opportunities[1],rice)
  assert.throws(()=>saveReplyDraft(next,buyer,packs,copy,'en'))
  assert.throws(()=>saveReplyDraft(room,{...buyer,id:'B02'},packs,copy,'en'))
})
test('a services reply proposes a shorthand engagement update without wholesale lanes',()=>{
  const advisory={...opportunity('advisory','discovery',['scope'],['scope','budget','decision']),
    name:'Advisory diagnostic'}
  const reply={sourceId:'service-reply',signals:['interest','scope','timeline','budget','proposal'],sizes:[],
    evidence:{interest:'We are interested in a four-week diagnostic.',
      scope:'We need the first phase to cover forecasting and weekly operating reviews.',
      timeline:'Could you share the timeline?',budget:'Budget is still being confirmed.',
      proposal:'We need a proposal.'}}
  const playbook={base:'services'}
  assert.equal(laneFor('proposal',playbook),'engagement')
  assert.equal(laneFor('positive',playbook),undefined)
  assert.equal(laneFor('positive'),'product')
  const change=proposeReplyUpdate(advisory,'engagement',reply,reply.signals,'en',playbook)
  assert.equal(change.stage,'proposal')
  assert.match(change.note,/proposal/i)
  assert.match(change.requirements,/forecasting and weekly operating reviews/)
  assert.ok(change.topics.includes('scope')&&change.topics.includes('budget'))
  assert.deepEqual(change.gaps,['scope','budget','decision'])
  const saved=saveReplyUpdate({...room,opportunities:[advisory]},buyer,advisory,reply.sourceId,change)
  assert.equal(currentUpdate(saved.opportunities[0]).stage,'proposal')
  assert.equal(saved.opportunities.length,1)
})
