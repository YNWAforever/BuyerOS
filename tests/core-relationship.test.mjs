import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})
const {newRoom,start}=await import('../features/live/conversation/guided/session.ts')
const {applyTurn}=await import('../features/live/conversation/guided/assistant.ts')
const {findNote,followupCopy,adoptFollowup,actionFor}=await import('../features/live/conversation/guided/relationship.ts')
const brand={id:'golden',name:'Golden Resources',product:'Thai rice',market:'UK',tone:'',packaging:'Private list'}
const buyer={id:'B01',name:'Longdan',version:1,eligibility:'accepted',channel:'w'}
const room=newRoom(brand)
const startChat=start(room)
const brief={...startChat.brief,language:'en',concise:false}
const review={kind:'capture',topics:['small','tasting'],timing:'next week',draft:true,allowMemory:true}
const note={brandId:'golden',buyerId:'B01',buyerVersion:1,detail:'private context',topics:review.topics,action:'call',timing:'next week',done:false,date:'2026-12-14'}
const remembered={...room,buyerNotes:[note]}
test('meeting capture is provisional, keeps the chat ID and does not write memory',()=>{
  const plan={id:'plan',buyerId:buyer.id,brief,steps:[],assistant:{view:'report',review,order:[buyer.id],questions:[],emails:[],steps:[],versions:{B01:1}}}
  const next=applyTurn(startChat,room,[{brand,buyers:[buyer]}],'en','Met Longdan. Tasting next week.',plan,true)
  assert.equal(next.id,startChat.id)
  assert.equal(next.meeting.buyerId,'B01')
  assert.equal(next.meeting.timing,'next week')
  assert.match(next.meeting.detail,/Tasting/)
  assert.equal(findNote(room,buyer),undefined)
  assert.match(actionFor(next.meeting.topics,'en'),/pack/i)
})
test('only confirmed notes for the active brand, buyer and current version are recalled',()=>{
  assert.deepEqual(findNote(remembered,buyer),note)
  for(const change of [{id:'B02'},{version:2},{eligibility:'pending'}])assert.equal(findNote(remembered,{...buyer,...change}),undefined)
  assert.equal(findNote({...remembered,enabled:false},buyer),undefined)
  assert.equal(findNote({...remembered,brand:{...brand,id:'other'}},buyer),undefined)
})
test('reviewed topics shape both languages without leaking private notes, dates or unapproved claims',()=>{
  for(const language of ['en','zh']){
    const draft=followupCopy(brand,buyer,note,{...brief,language})
    assert.match(draft.body,/Longdan/)
    assert.match(draft.body,/pack|包裝/i)
    assert.match(draft.body,/tast|試食/i)
    assert.doesNotMatch(draft.body,/private|next week|下星期|will send|承諾/i)
  }
  const normal=followupCopy(brand,buyer,{...note,topics:['price']},brief)
  const protectedCopy=followupCopy({...brand,needsFirst:true},buyer,{...note,topics:['price']},brief)
  assert.match(normal.body,/pric/i)
  assert.doesNotMatch(protectedCopy.body,/pric/i)
  assert.match(protectedCopy.body,/requirements/i)
})
test('buyer memory separates seller instructions from editable meeting details',async()=>{
  const {captureNote}=await import('../features/live/conversation/guided/relationship.ts')
  const note=captureNote(brand,'B01',1,'Met Longdan. Small packs. Please draft a follow-up email.',review,'en')
  assert.equal(note.detail,'Met Longdan. Small packs.')
  const local=captureNote(brand,'B01',1,'同 Longdan 開完會，想試食兩款米。幫我寫封英文跟進信。',review,'zh')
  assert.equal(local.detail,'同 Longdan 開完會，想試食兩款米。')
})
test('a manual preview never truncates selected buyer priorities',()=>{
  const all={...note,topics:['small','samples','price','distribution']}
  const draft=followupCopy(brand,buyer,all,{...brief,concise:true})
  assert.match(draft.body,/distributor/)
  assert.match(draft.body,/samples/)
  assert.match(draft.body,/pric/)
})
test('switching buyers in the same chat restores the private action without sharing it',()=>{
  const run=(t,id)=>{
    const plan={id:'plan-'+id,buyerId:id,brief,steps:[],assistant:{view:'report',review:{...review,kind:'recall'},order:[id],questions:[],emails:[],steps:[],versions:{[id]:1}}}
    return applyTurn(t,room,[{brand,buyers:[buyer]}],'en','Show buyer notes',plan,true)
  }
  const other=run({...startChat,activeId:'B01',meeting:{...note,action:'My private action'}},'B02')
  assert.equal(other.meeting,undefined)
  const again=run(other,'B01')
  assert.equal(again.meeting?.action,'My private action')
  assert.equal(findNote(room,buyer),undefined)
})
test('accepting an edited follow-up keeps an earlier same-buyer version recoverable',()=>{
  const prior={...startChat,brief,meeting:note,stage:'report',activeId:buyer.id,working:{id:'earlier',kind:'followup',buyerId:buyer.id,body:'Keep me',brandId:brand.id}}
  const result=adoptFollowup(room,prior,buyer,note,{subject:'Samples',body:'My reviewed text'})
  assert.equal(result.id,prior.id)
  assert.equal(result.working.body,'My reviewed text')
  assert.equal(result.working.needsReview,true)
  assert.ok(Object.values(result.pending).some(d=>d.body==='Keep me'))
  assert.equal(adoptFollowup(room,prior,{...buyer,version:2},note,{subject:'x',body:'x'}),undefined)
  assert.equal(adoptFollowup(room,prior,{...buyer,id:'B02'},note,{subject:'x',body:'x'}),undefined)
})
