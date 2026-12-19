import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})
const {newRoom,start}=await import('../features/live/conversation/guided/session.ts')
const {applyTurn,openPrepared}=await import('../features/live/conversation/guided/assistant.ts')
const {updateSteps,chatDefaults}=await import('../features/live/conversation/guided/pilot-flow.ts')
const {upsertPreference}=await import('../features/live/conversation/guided/preferences.ts')
const {reviewDraft}=await import('../features/live/conversation/guided/draft-model.ts')
const data=JSON.parse(readFileSync(new URL('../features/studio-preview/records.json',import.meta.url),'utf8'))
const room=newRoom({id:'golden',name:'Golden Resources',market:'UK',product:'Thai rice',tone:''})
const projects=[{...data,brand:room.brand,buyers:data.buyers.map(b=>({...b,eligibility:'accepted',version:1}))}]
const base=start(room)
const brief={...base.brief,language:'en',email:true,channel:'w'}
const order=['B01','B02','B10']
const email={buyerId:'B02',kind:'intro',subject:'Hello Hoo Hing',body:'Hello Hoo Hing team,\n\nA question about Thai rice.'}
const answers={mode:'simulation',view:'draft',order,steps:[],groups:[],buyerId:'B02',emails:[email],questions:['一？','二？','三？'],
  gentle:true,emailState:'ready',meetingLanguage:'zh',versions:{B01:1,B02:1,B10:1},citations:['buyer'],remaining:[],invalidated:[]}
const plan={id:'first',brief,buyerId:'B02',decision:'draft',steps:[{id:'draft',status:'choice',action:'draft',requires:[]}],assistant:answers}
const run=(thread,text,request=plan)=>applyTurn(thread,room,projects,'zh',text,request,true)
test('multiple deliverables stay in one thread and the browser never upgrades the server status',()=>{
  const t=run(base,'第二間先。順便準備三條問題。')
  assert.equal(t.id,base.id)
  assert.equal(t.working.body,email.body)
  assert.equal(t.working.needsReview,true)
  assert.equal(t.working.buyerId,'B02')
  assert.equal(t.plan.assistant.questions.length,3)
  assert.equal(updateSteps(t).plan.steps[0].status,'choice')
})
test('a scoped pause keeps private working text and proposes only the confirmed meaning',()=>{
  const t=run(base,'第二間先')
  const edited={...t,working:{...t.working,body:'Manual edit'}}
  const paused=run(edited,'今次唔使寫信住。會議問題改做英文，以後每次開發信都短啲。',{...plan,
    assistant:{...answers,view:'meeting',emails:[],questions:['A?','B?','C?'],meetingLanguage:'en',emailState:'paused',rememberShort:true}})
  assert.equal(paused.working.body,'Manual edit')
  assert.equal(paused.stage,'meeting')
  assert.equal(paused.id,t.id)
  assert.match(paused.proposal.text,/短/)
  assert.doesNotMatch(paused.proposal.text,/英文/)
  assert.equal(room.memories.length,0)
  const restart={...plan,assistant:{...answers,emails:[],resume:true}}
  for(const command of [{kind:'resume'},undefined]){
    const resumed=applyTurn(paused,room,projects,'zh','繼續封信',restart,true,command)
    assert.equal(resumed.stage,'draft')
    assert.equal(resumed.working.body,'Manual edit')
    assert.deepEqual(resumed.proposal,paused.proposal)
    assert.equal(room.memories.length,0)
    assert.equal(applyTurn({...paused,proposal:undefined},room,projects,'zh','繼續封信',restart,true,command).proposal,undefined)
    assert.equal(applyTurn(paused,{...room,enabled:false},projects,'zh','繼續封信',restart,true,command).proposal,undefined)
  }
  // Use a neutral brand tone so an implicit "brief" cannot mask a missing preference.
  const confirmed={...room,memories:upsertPreference(room.memories,paused.proposal)}
  assert.equal(confirmed.memories[0].scope,'brand')
  assert.equal(chatDefaults(room).brief.concise,false)
  assert.equal(chatDefaults(confirmed).brief.concise,true)
  assert.equal(chatDefaults({...confirmed,enabled:false}).brief.concise,false)
  assert.equal(chatDefaults(confirmed,[{scope:'workspace',text:'Use Chinese'}]).brief.language,'zh')
})
test('a pending email never replaces manual edits when another prepared output is opened',()=>{
  const t=run(base,'Hi')
  t.working.body='My private edit'
  const previous=openPrepared(t,room,projects,{...email,buyerId:'B01',body:'Hello Longdan team,'},true)
  const restored=openPrepared(previous,room,projects,email,true)
  assert.equal(restored.working.body,'My private edit')
  assert.equal(restored.activeId,'B02')
  assert.equal(openPrepared(t,room,projects,email,false).blockedBy,'access')
})
test('a proposed edit replaces exact original lines while preserving manual additions',()=>{
  const t=run(base,'second')
  const original={...t.working,body:t.working.body+'\nMy own ending'}
  const patch=reviewDraft(original,projects[0].buyers[1],room.brand,{...brief,product:'loose-leaf tea'})
  assert.match(patch.proposed.body,/loose-leaf tea/)
  assert.match(patch.proposed.body,/My own ending/)
  assert.equal(patch.unresolved,false)
})
test('length changes preserve a generated signature and manual additions with and without a new suggestion',()=>{
  const buyer=projects[0].buyers[1]
  const short={subject:email.subject,body:email.body+'\n\nBest regards,\nGolden Resources'}
  const standard={...short,body:short.body.replace('Best regards,','May I share an overview?\n\nBest regards,')}
  const draft={...run(base,'second').working,...short,generated:short,brief:{...brief,concise:true}}
  const manual='\n\nPersonal postscript.'
  const edited={...draft,body:draft.body+manual}
  const next={...brief,concise:false}
  const local=reviewDraft(edited,buyer,room.brand,next)
  assert.ok(local.proposed.body.endsWith('\n\nBest regards,\nGolden Resources'+manual))
  assert.equal(local.proposed.body.split('\n\n').length,5)
  const expanded=reviewDraft(edited,buyer,room.brand,next,standard)
  assert.equal(expanded.proposed.body,standard.body+manual)
  const restored=reviewDraft(expanded.proposed,buyer,room.brand,draft.brief,short)
  assert.equal(restored.proposed.body,short.body+manual)
  assert.equal(edited.body,short.body+manual)
})
test('a verified translation patches the approved working lines and preserves subsequent manual edits',()=>{
  const buyer=projects[0].buyers[1]
  const reviewed={...run(base,'second').working,kind:'followup',body:'Hello Hoo Hing team,\n\nReviewed wording?\n\nBest regards,\nGolden Resources'}
  const target={subject:'跟進採購',body:'Hoo Hing 團隊，你哋好！\n\n點樣採購？\n\n唔該晒！\nGolden Resources'}
  const edited={...reviewed,body:reviewed.body+'\n\nPS: My note'}
  const result=reviewDraft(edited,buyer,room.brand,{...brief,language:'zh'},target,reviewed)
  assert.equal(result.proposed.body,target.body+'\n\nPS: My note')
  assert.equal(result.proposed.translationOf,reviewed.id)
  assert.equal(result.proposed.subject,target.subject)
  assert.equal(edited.body,reviewed.body+'\n\nPS: My note')
  const other=reviewDraft(edited,buyer,room.brand,{...brief,language:'zh'},target,{...reviewed,buyerId:'B01'})
  assert.match(other.proposed.body,/Reviewed wording/)
  assert.equal(other.proposed.translationOf,undefined)
})
test('follow-up translation requires a preview covering the handwritten paragraph',()=>{
  const buyer=projects[0].buyers[1]
  const baseDraft=run(base,'second').working
  const original={subject:'A question',body:'Hello Hoo Hing team,\n\nA question?\n\nBest regards,\nGolden Resources'}
  const draft={...baseDraft,...original,kind:'followup',generated:original,
    body:original.body.replace('Best regards,','A personal line.\n\nBest regards,')}
  const target={subject:'問題',body:'Hoo Hing 團隊，你哋好！\n\n問題？\n\n唔該晒！\nGolden Resources'}
  const next={...brief,language:'zh'}
  const partial=reviewDraft(draft,buyer,room.brand,next,target)
  assert.equal(partial.untranslated,true)
  assert.equal(partial.unresolved,true)
  const complete={...target,body:target.body.replace('唔該晒！','我加嘅一句。\n\n唔該晒！')}
  const accepted=reviewDraft(draft,buyer,room.brand,next,complete,draft)
  assert.equal(accepted.unresolved,false)
  assert.equal(accepted.proposed.body,complete.body)
  assert.ok(accepted.changes.some(x=>x.before==='A personal line.'&&x.after==='我加嘅一句。'))
})
test('only the active follow-up can request a fresh translation of a linked edit',async()=>{
  const {editedFollowup}=await import('../features/live/conversation/guided/draft-model.ts')
  const generated={subject:'泰國米試食安排同樣辦',body:'原稿'}
  const draft={...generated,kind:'followup',version:0,generated,translationOf:'older',
    translationBase:{...generated,subject:'泰國米試食安排'}}
  assert.equal(editedFollowup(draft),true)
  assert.equal(editedFollowup({...draft,version:1}),false)
  assert.equal(editedFollowup({...draft,threadId:'saved'}),false)
  assert.equal(editedFollowup({...draft,translationBase:generated}),false)
  assert.equal(editedFollowup({...draft,translationOf:undefined}),false)
})
test('a tone suggestion changes the generated line only after review, preserving manual sentences',async()=>{
  const {reviewDraft}=await import('../features/live/conversation/guided/draft-model.ts')
  const t=run(base,'second')
  const edited={...t.working,body:t.working.body+'\n\nPlease ask for me.'}
  const proposed={subject:'A quick question',body:'Hello Hoo Hing team,\n\nMay I ask who reviews suppliers?'}
  const review=reviewDraft(edited,projects[0].buyers[1],room.brand,brief,proposed)
  assert.equal(review.proposed.body,proposed.body+'\n\nPlease ask for me.')
  assert.equal(review.proposed.subject,proposed.subject)
  assert.equal(edited.body,email.body+'\n\nPlease ask for me.')
})
