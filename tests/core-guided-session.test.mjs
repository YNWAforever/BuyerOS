import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})
const {newRoom,start,record,revise,scopeKey,saveDraft,remember,projectBuyers,archiveFor,prefill,loadArchive} = await import('../features/live/conversation/guided/session.ts')
const brand={id:'gold',name:'Golden',project:'UK pilot',market:'UK',product:'Thai rice'}
const room=newRoom(brand)
const preference={id:'1',channel:'w',text:'Wholesalers first',date:new Date().toISOString()}
const learned=remember(room,preference)
test('explicit brand memory only affects new work while enabled',()=>{
  assert.equal(start(learned).brief.channel,'w')
  assert.equal(start({...learned,enabled:false}).brief.channel,undefined)
  assert.equal(start(newRoom({...brand,id:'tea'})).brief.channel,undefined)
  assert.equal(start({...learned,memories:[]}).brief.channel,undefined)
  const changed=remember(learned,{...preference,id:'2',channel:'r'})
  assert.equal(changed.memories.length,1)
  assert.equal(start(changed).brief.channel,'r')
})
test('workspace, reviewer and preview are separate storage scopes',()=>{
  assert.notEqual(scopeKey('a','b:c'),scopeKey('a:b','c'))
  assert.notEqual(scopeKey('a','p'),scopeKey('b','p'))
  assert.notEqual(scopeKey('a','p'),scopeKey('a','q'))
  assert.equal(loadArchive('not JSON',[{brand,buyers:[]}]).rooms[0].brand.id,'gold')
})
test('correcting a brief preserves manual work and previous version, invalidates the affected shortlist',()=>{
  const a=start(learned)
  const draft={id:'d',brandId:'gold',buyerId:'B01',subject:'Personal edit',body:'Keep',brief:a.brief}
  const b={...a,selected:['B01'],working:draft}
  const c=revise(b,{channel:'r'})
  assert.deepEqual(c.selected,[])
  assert.equal(c.working.subject,'Personal edit')
  assert.equal(c.previous.at(-1).channel,'w')
  assert.equal(c.brief.revision,2)
  assert.equal(revise(c,{channel:'r'}).brief.revision,2)
  assert.equal(revise(b,{email:true}).selected[0],'B01')
})
test('an empty conversation makes no history, temporary work never mutates the archive',()=>{
  const a=archiveFor([{brand,buyers:[]}])
  const empty=start(room)
  assert.equal(record(room,empty).threads.length,0)
  const t={...empty,title:'Shortlist',log:[{by:'user',text:'Shortlist'}]}
  const r=record(room,t)
  assert.equal(record(r,t).threads.length,1)
  const updated=record(r,{...t,compose:'Try this'})
  assert.equal(updated.threads[0].compose,'Try this')
  assert.equal(record(room,t,true),room)
  assert.equal(a.rooms[0].threads.length,0)
})
test('same buyer in different brands does not inherit drafts or source rows',()=>{
  const b={id:'B01',name:'Buyer'}
  const other=newRoom({...brand,id:'tea'})
  const d={id:'v',brandId:'gold',buyerId:b.id,subject:'A',body:'B',brief:start(room).brief}
  assert.equal(saveDraft(other,d,'t'),other)
  const saved=saveDraft(room,d,'t')
  assert.equal(saved.drafts[0].version,1)
  assert.equal(saveDraft(saved,d,'t').drafts.length,1)
  assert.equal(saveDraft(saved,{...d,body:'Changed'},'t').drafts[0].version,2)
  assert.deepEqual(projectBuyers(other,[{brand,buyers:[b]}]),[])
})
test('prompts do not erase custom edits or repeat the same starter',()=>{
  assert.equal(prefill('custom','example',['example']),'custom\nexample')
  assert.equal(prefill('custom\nexample','example',['example']),'custom\nexample')
  assert.equal(prefill('other','example',['other']),'example')
})
const {handleRequest,chooseChannel,prepareDraft}=await import('../features/live/conversation/guided/route.ts')
const data=JSON.parse(readFileSync(new URL('../features/studio-preview/records.json',import.meta.url),'utf8'))
const projects=[{...data,brand}]
const ask=(t,text,r=room)=>handleRequest(t,r,projects,'en',text)
test('compound request, channel, addressed draft, revised product, return to previous buyer',()=>{
  const t=ask(start(room),'用現有名單揀 3 間值得跟進嘅英國買家，再幫我寫封英文開發信。')
  assert.equal(t.stage,'choose')
  assert.equal(t.brief.email,true)
  const choice=chooseChannel(t,data.buyers,'w')
  assert.deepEqual(choice.selected,['B01','B02','B10'])
  const draft=prepareDraft(choice,room,data.buyers[0])
  const edited={...draft,working:{...draft.working,body:'My manual edit'}}
  const b=prepareDraft(edited,room,data.buyers[1])
  assert.match(b.working.body,/Hoo Hing/)
  const restored=prepareDraft(b,room,data.buyers[0])
  assert.equal(restored.working.body,'My manual edit')
  const changed=ask(restored,'Change the product to loose-leaf tea')
  assert.equal(changed.brief.product,'loose-leaf tea')
  assert.equal(changed.working.body,'My manual edit')
  assert.equal(changed.working.brief.product,'Thai rice')
})
test('ordinary free text can skip the wizard. Unavailable markets, chains or sends do not invent results',()=>{
  for(const [text,stage] of [['Compare Longdan and Hoo Hing','shortlist'],['Which channels are in TC-01?','document'],
    ['Send it now','blocked'],['Find restaurant chains','gap'],['Pick 4 buyers in Singapore','unavailable'],
    ['Draft an email to Longdan','draft'],['Longdan meeting agenda','meeting'],['Longdan thinks it is too expensive','draft']]){
    assert.equal(ask(start(room),text).stage,stage,text)
  }
  const preference=ask(start(room),'以後先睇批發商')
  assert.equal(preference.proposal.channel,'w')
  assert.equal(ask(start(learned),'Shortlist four retailers',learned).brief.channel,'r')
  assert.equal(ask(start(room),'Which channels are in TC-01?').source,true)
})
const {documentAnswer,historyFor}=await import('../features/live/conversation/guided/history.ts')
test('a TC-01 shortlist keeps the file citation when the next turn opens a draft',()=>{
  const selected=data.buyers.slice(0,3).map(row=>row.id)
  const source={...data.source,version:1}
  const document={title:'Sample channels',detail:'Illustrative only.',supported:true}
  const assistant={sourceVersion:1,citations:['document'],document,steps:[
    {action:'document',status:'done'},{action:'compare',status:'done'},{action:'draft',status:'choice'},
  ]}
  const list={...start(room),stage:'shortlist',selected,source:true,citationVersion:1,
    log:[{by:'user',text:'Use TC-01 to shortlist buyers.'}],plan:{assistant}}
  const next=historyFor(list,'en',data.buyers,source)
  assert.deepEqual(next.log.filter(line=>line.citation),[
    {by:'assistant',text:'Sample channels Illustrative only.',citation:true},
  ])
  assert.deepEqual(next.log.filter(line=>line.buyerId).map(row=>row.buyerId),selected)
  assert.equal(list.log.length,1)
  for(const changed of [
    {...list,source:false},
    {...list,citationVersion:2},
    {...list,plan:{assistant:{...assistant,steps:[{action:'draft',status:'done'}]}}},
    {...list,plan:{assistant:{...assistant,document:{...document,supported:false}}}},
  ])assert.equal(historyFor(changed,'en',data.buyers,source).log.some(l=>l.citation),false)
  assert.equal(historyFor(list,'en',data.buyers,{...source,version:3}).log.some(l=>l.citation),false)
})
test('a document answer requires actual supporting words and keeps its citation when the next action is chosen',()=>{
  const t=ask(start(room),'Which channels are in the proposed pilot according to TC-01?')
  assert.match(documentAnswer(data.source,t.log[0].text,'en').title,/wholesale, retail and foodservice/)
  assert.doesNotMatch(documentAnswer({...data.source,excerpt:'Unrelated.'},t.log[0].text,'en').title,/foodservice/)
  const history=historyFor(t,'en',data.buyers,data.source)
  assert.equal(history.log.at(-1).citation,true)
  const followup=ask(history,'What price has been approved?')
  assert.equal(followup.stage,'document')
  assert.match(documentAnswer(data.source,followup.log.at(-1).text,'en').title,/unapproved/)
})
test('saved writing length affects future drafts, and turning off memory restores the standard template',()=>{
  const saved=remember(room,{id:'tone',date:'2026-12-12',text:'Keep emails short'})
  const shorter=ask(start(saved),'Write an email to Longdan',saved)
  const paused={...saved,enabled:false}
  const normal=ask(start(paused),'Write an email to Longdan',paused)
  assert.ok(shorter.working.body.length<normal.working.body.length)
  const revised=ask(normal,'Shorter please',paused)
  assert.equal(revised.stage,'draft')
  assert.equal(revised.brief.concise,true)
  assert.deepEqual(revised.working,normal.working)
  for(const prompt of ['This time use standard length.', '今次用一般篇幅。', '今次改用標準長度。']){
    const once=ask(shorter,prompt,saved)
    assert.equal(once.stage,'draft',prompt)
    assert.equal(once.brief.concise,false,prompt)
    assert.equal(once.proposal,undefined)
    assert.deepEqual(once.working,shorter.working)
    assert.equal(start(saved).brief.concise,true)
  }
})
test('a new unknown addressee must not inherit the previous buyer',()=>{
  const first=ask(start(room),'Write an email to Longdan')
  for(const q of ['Draft an email to North Quay Foods','寫封英文開發信畀另一間公司','Prepare a meeting with New Sample Foods']){
    const later=ask(first,q)
    assert.equal(later.stage,'recipient',q)
    assert.equal(later.activeId,undefined)
  }
  assert.equal(ask(first,'Prepare a meeting').activeId,'B01')
})
test('a profile request for an email goes to recipient selection and an objection follows the company',()=>{
  assert.equal(ask(start(room),'用品牌資料寫一封英文開發信。').stage,'recipient')
  const first=ask(start(room),'Write an email to Longdan')
  const next=ask(first,'上次話太貴，點覆？')
  assert.equal(next.stage,'draft')
  assert.equal(next.objection,true)
  assert.equal(next.activeId,'B01')
})
const {recallDraft,restoreEdit,updateWorkingDraft}=await import('../features/live/conversation/guided/route.ts')
test('translated revisions retain their source immediately and distinguish identical older copies',()=>{
  const t=prepareDraft(start(room),room,data.buyers[0],false,true)
  const en=t.working
  const older={...en,id:'older'}
  const zh={...en,id:'translated',translationOf:en.id,subject:'跟進',body:'採購安排？',brief:{...en.brief,language:'zh'}}
  const back={...en,id:'restored',translationOf:zh.id}
  const first=updateWorkingDraft({...t,pending:{'B01:followup':en,'edit:old':older}},zh)
  assert.equal(Object.values(first.pending).length,2)
  const second=updateWorkingDraft({...first,pending:{...first.pending,'B01:followup':zh}},back)
  const reopened=restoreEdit(room,second,'edit:old')
  assert.deepEqual(reopened.working,older)
  assert.deepEqual(Object.values(reopened.pending).map(d=>d.id).sort(),[en.id,zh.id,back.id].sort())
  assert.deepEqual(Object.values(reopened.pending).find(d=>d.id===en.id),en)
})
test('switching buyers after an accepted revision retains both Hoo Hing drafts and Longdan',()=>{
  const original=ask(start(room),'Write an email to Hoo Hing')
  const first=original.working
  const short={...first,id:crypto.randomUUID(),body:'My shorter Hoo Hing draft',brief:{...first.brief,concise:true}}
  const waiting={...original,stage:'recipient',activeId:undefined,working:short,pending:{B02:first}}
  const longdan=prepareDraft(waiting,room,data.buyers[0])
  assert.equal(longdan.working.buyerId,'B01')
  assert.equal(longdan.id,original.id)
  assert.deepEqual(longdan.pending.B02,short)
  const versions=Object.keys(longdan.pending).filter(k=>k.startsWith('edit:'))
  assert.equal(versions.length,1)
  assert.deepEqual(longdan.pending[versions[0]],first)
  const persisted=JSON.parse(JSON.stringify(longdan))
  const back=prepareDraft(persisted,room,data.buyers[1])
  assert.deepEqual(back.working,persisted.pending.B02)
  assert.deepEqual(back.pending.B01,persisted.working)
  const earlier=restoreEdit(room,back,versions[0])
  assert.deepEqual(earlier.working,persisted.pending[versions[0]])
  assert.deepEqual(earlier.pending.B01,persisted.working)
  assert.ok(Object.values(earlier.pending).some(d=>d.id===short.id&&d.body===short.body))
  assert.deepEqual(prepareDraft(back,room,data.buyers[0]).pending,back.pending)
  assert.deepEqual(waiting.pending,{B02:first})
})
test('an in-place change to the same working copy does not create a stale recovery option',()=>{
  const original=ask(start(room),'Write an email to Hoo Hing')
  const edited={...original.working,body:'My latest edit'}
  const next=prepareDraft({...original,working:edited,pending:{B02:original.working}},room,data.buyers[0])
  assert.deepEqual(next.pending,{B02:edited})
})
test('switching between existing drafts needs no generation, version or transcript change',()=>{
  const startEmail=ask(start(room),'Write an email to Longdan')
  const first=ask(start(room),'Write an email to Hoo Hing').working
  const short={...first,id:crypto.randomUUID(),body:'Short personal text',brief:{...first.brief,concise:true}}
  const initial={...startEmail,compose:'Unsent',pending:{B02:short,'edit:previous':first}}
  const original=restoreEdit(room,initial,'edit:previous')
  assert.deepEqual(original.working,first)
  const key=Object.keys(original.pending).find(k=>k.startsWith('edit:'))
  const revised=restoreEdit(room,original,key)
  assert.deepEqual(revised.working,short)
  assert.equal(revised.brief.concise,true)
  const back=restoreEdit(room,revised,'B01')
  assert.deepEqual(back.working,initial.working)
  assert.equal(back.activeId,initial.activeId)
  assert.equal(back.brief.concise,initial.brief.concise)
  assert.equal(back.id,initial.id)
  assert.equal(back.compose,initial.compose)
  assert.deepEqual(back.log,initial.log)
  assert.deepEqual(back.pending.B02,short)
  assert.deepEqual(Object.values(back.pending).find(d=>d.id===first.id),first)
  assert.equal(Object.keys(back.pending).length,2)
  assert.equal(restoreEdit(room,{...initial,pending:{B01:short}},'B01'),undefined)
  assert.equal(restoreEdit(room,{...initial,pending:{B02:{...short,brandId:'other'}}},'B02'),undefined)
  assert.equal(restoreEdit(room,{...initial,pending:{B01:initial.working}},'B01'),undefined)
})
test('local draft switching keeps an introduction and follow-up for the same buyer distinct',()=>{
  const intro=ask(start(room),'Write an email to Longdan')
  const follow=prepareDraft(intro,room,data.buyers[0],false,true)
  const edited={...follow,working:{...follow.working,body:'Private follow-up'}}
  const reopened=restoreEdit(room,edited,'B01')
  assert.deepEqual(reopened?.working,intro.working)
  const back=restoreEdit(room,reopened,'B01:followup')
  assert.deepEqual(back.working,edited.working)
  assert.equal(back.intention,'followup')
  assert.deepEqual(back.pending.B01,intro.working)
  assert.deepEqual(back.log,intro.log)
  assert.equal(restoreEdit(room,{...back,pending:{'B01:followup':follow.working}},'B01:followup'),undefined)
})
test('recall protects unsaved work for both a different buyer and the same addressee',()=>{
  const a=ask(start(room),'Write an email to Longdan')
  const first=saveDraft(room,a.working,a.id)
  const saved=first.drafts[0]
  const b=prepareDraft({...a,working:saved},first,data.buyers[1])
  const edited={...b,working:{...b.working,body:'Custom Hoo Hing text'}}
  const second=record(first,edited)
  const reopened=recallDraft(second,saved)
  assert.equal(reopened.working.buyerId,'B01')
  assert.equal(prepareDraft(reopened,second,data.buyers[1]).working.body,'Custom Hoo Hing text')
  const modified=record(second,{...reopened,working:{...saved,body:'Unsaved Longdan'}})
  const copy=recallDraft(modified,saved)
  const both=record(modified,copy)
  assert.equal(copy.id,a.id)
  assert.equal(both.threads.length,modified.threads.length)
  const priorKey=Object.keys(copy.pending).find(key=>key.startsWith('edit:'))
  const recovered=restoreEdit(both,copy,priorKey)
  assert.equal(recovered.id,a.id)
  assert.equal(recovered.working.body,'Unsaved Longdan')
  assert.equal(copy.working.body,saved.body)
})
test('reopening the first version restores its intent and keeps the price reply separate',()=>{
  const intro=ask(start(room),'Write an email to Longdan')
  const first=saveDraft(room,intro.working,intro.id)
  const price=ask({...intro,working:first.drafts[0]},'Longdan thinks it is too expensive')
  const second=saveDraft(first,price.working,price.id)
  const saved=record(second,{...price,working:second.drafts[0]})
  const opened=recallDraft(saved,first.drafts[0])
  assert.equal(opened.objection,false)
  const reply=ask(opened,'Longdan thinks it is too expensive')
  assert.equal(reply.working.kind,'objection')
  assert.equal(reply.working.body,price.working.body)
  assert.notEqual(reply.working.body,intro.working.body)
})
test('direct buyer actions honor confirmed language and chat instructions override it',()=>{
  const pref=ask(start(room),'Remember to write emails in Cantonese')
  assert.ok(pref.proposal)
  const confirmed=remember(room,pref.proposal)
  const direct=prepareDraft(start(confirmed),confirmed,data.buyers[0])
  assert.match(direct.working.body,/團隊/)
  assert.equal(ask(start(confirmed),'Draft an English email to Longdan',confirmed).brief.language,'en')
  assert.equal(start({...confirmed,enabled:false}).brief.language,'en')
})
