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
const {briefContext,buildLocalBuyerBriefTurn,currentBuyerBrief,parseBuyerBriefAsk,readBuyerBrief,resolveBuyerBrief}=
  await import(folder+'buyer-brief.ts')
const {newRoom,start,record}=await import(folder+'session.ts')
const {historyFor}=await import(folder+'history.ts')
const {parseSalesAsk}=await import(folder+'sales-recommendation.ts')
const {markReplyLoopDecision,buildReplyMemoryProposals}=await import(folder+'reply-action.ts')
const {cadenceState}=await import(folder+'followup.ts')

const today='2026-12-19'
const buyer={id:'long',name:'Longdan',version:3,eligibility:'accepted'}
const other={id:'hoo',name:'Hoo Hing',version:2,eligibility:'accepted'}
const buyers=[buyer,other,{...buyer,id:'third',name:'海港食品 / Harbour Foods'}]
const brand={id:'brand-qa',name:'QA',playbook:'wholesale',product:'Test',market:'UK'}
const base=()=>({...newRoom(brand),manual:buyers})
const update={kind:'update',id:'event-one',stage:'discovery',date:'2026-12-15T05:00:00Z',
  gaps:['timing','decision'],timing:'',action:'Review',note:'Do not publish this private note'}
const deal={id:'pack',brandId:brand.id,buyerId:buyer.id,buyerVersion:buyer.version,name:'Retail pilot',ownerId:'qa',events:[update]}
const draft={kind:'draft',id:'draft',date:'2026-12-18T05:10:00Z',subject:'Pilot options',body:'PRIVATE BODY'}
const note={brandId:brand.id,buyerId:buyer.id,buyerVersion:buyer.version,topics:['small'],detail:'Smaller formats',timing:'January',date:'2026-12-17'}
const followup={id:'follow',dealId:deal.id,eventId:update.id,date:'2026-12-16T05:00:00Z',status:'open',dueDate:today}
const ask=(text,room=base(),extra={})=>resolveBuyerBrief({text,room,buyers,lang:'en',today,...extra})
const status=(room,extra)=>ask('Where are we with Longdan?',room,extra)
const review=(reply={},extra={})=>({...start(base()),stage:'report',activeId:buyer.id,plan:{buyerId:buyer.id,id:'review',
  assistant:{buyerId:buyer.id,versions:{long:3},steps:[],reply:{sourceId:'source',signals:['pricing','sizes'],sizes:['10 kg','2 kg'],
    evidence:{pricing:'PRIVATE QUOTE'},...reply},...extra}}})

test('Phase 51A identifies direct English, Cantonese and mixed buyer briefs',()=>{
  for(const text of ['Where are we with Longdan?', 'What’s Longdan’s current status?', 'Update me on Longdan',
    'Longdan 而家點？','Longdan 跟到邊度？','What do we remember about Longdan?','Show latest draft for Longdan',
    'Longdan 有咩商機？','What is the status of Longdan?']){
    assert.equal(ask(text)?.buyer?.id,buyer.id,text)
  }
  assert.equal(ask('海港食品目前最新進展？')?.buyer.id,'third')
  assert.equal(ask('海港食品最新進展？')?.buyer.id,'third')
  assert.equal(ask('Brief me on Harbour Foods')?.buyer.id,'third')
  assert.equal(ask('What did Longdan say last time?').mode,'history')
  assert.equal(ask('上次同 Longdan 傾過啲咩？').mode,'history')
  assert.equal(ask('What is still missing for Longdan?').mode,'missing')
})

test('Phase 51A defers actions, sources, compound requests and existing sales advice',()=>{
  for(const text of ['Draft an email to Longdan about their status','Longdan replied: What is the status?',
    'Can you write a status update for Longdan?', 'Show opportunities for Longdan','What should I do next for Longdan?',
    'What is the status in the document for Longdan?', 'What did the file say about Longdan?',
    'Longdan 而家點？幫我寫封回覆','Longdan 而家點，安排下星期跟進','Where are we with Longdan and draft a reply',
    'Longdan status and schedule a meeting','What should I do next today?', '進度摘要','Why?']){
    assert.equal(ask(text),undefined,text)
  }
  assert.equal(parseSalesAsk('What should I do next for Longdan?',buyers).intent,'buyer_next')
  assert.equal(parseSalesAsk('What is the status in the document for Longdan?',buyers),undefined)
  assert.equal(parseSalesAsk('Longdan replied: What is the status?',buyers),undefined)
  assert.equal(parseSalesAsk('Longdan status and schedule a call',buyers),undefined)
  for(const text of ['Who replied?', 'Which buyers replied?', '邊個覆咗我？']){
    assert.equal(ask(text),undefined)
    assert.equal(parseSalesAsk(text,buyers).intent,'replies')
  }
})

test('Phase 51A unknown, ambiguous and stale references never inherit an earlier buyer',()=>{
  const context={buyerId:buyer.id,brief:'status',version:buyer.version}
  for(const text of ['Where are we with Acme?','Acme 而家點？','What about Acme?','What’s missing for Acme?',
    'Where are we with Acme and Longdan?','Longdan 同 Hoo Hing 而家點？','What did Acme say?']){
    assert.equal(ask(text,base(),{context})?.kind,'clarify',text)
  }
  assert.equal(ask('點解？',base(),{context:{...context,version:2}}).kind,'clarify')
  assert.equal(ask('咁 Hoo Hing 呢？',base(),{context}).buyer.id,other.id)
  assert.equal(ask('Hoo Hing',base(),{context:{brief:'missing'}}).mode,'missing')
  assert.equal(parseBuyerBriefAsk('What about Hoo Hing?',buyers),undefined)
  for(const patch of [{sample:true},{version:0},{eligibility:'pending'},{unclassified:true},{eligibility:'stale'},
    {id:'00000000-0000-4000-8000-0000000000a1'}]){
    assert.equal(status(base(),{buyers:[{...buyer,...patch}]}).kind,'clarify')
  }
  assert.equal(status({...base(),enabled:false}),undefined)
  assert.equal(status(base(),{temporary:true}),undefined)
  assert.equal(status(base(),{scope:{role:'viewer'}}),undefined)
})

test('Phase 51A keeps saved details versioned, read only and scoped to the buyer and brand',()=>{
  const workspace={...draft,subject:'Workspace draft',brandId:brand.id,buyerId:buyer.id,buyerVersion:3,needsReview:true,date:'2026-12-14'}
  const room={...base(),buyerNotes:[{...note,buyerVersion:2,detail:'OLD'},note],
    drafts:[workspace,...[{buyerId:'hoo'},{brandId:'else'},{buyerVersion:2}].map(extra=>({
      ...workspace,...extra,subject:'EXCLUDED',date:'2026-12-19'}))],
    opportunities:[{...deal,events:[update,draft]},...[{brandId:'else'},{buyerId:'hoo'},{buyerVersion:2}].map(extra=>({
      ...deal,...extra,name:'EXCLUDED'}))]}
  const original=structuredClone(room)
  const result=status(room)
  assert.equal(result.latestDraft.subject,draft.subject)
  assert.equal(result.memory.detail,note.detail)
  assert.equal(result.deals.length,1)
  assert.match(JSON.stringify(result.history),/Workspace draft/)
  assert.equal(status({...room,opportunities:[]}).latestDraft.subject,'Workspace draft')
  assert.doesNotMatch(JSON.stringify(result),/EXCLUDED|OLD|PRIVATE BODY|Do not publish/)
  assert.deepEqual(room,original)
  assert.equal(status(room,{scope:{role:'editor',actorId:'qa'}}).deals.length,1)
  const hidden=status(room,{scope:{role:'editor',actorId:'someone-else'}})
  assert.equal(hidden.deals.length,0)
  assert.doesNotMatch(JSON.stringify(hidden),/Retail pilot|Pilot options/)
  const next=ask('Hoo Hing 跟成點？',room)
  assert.equal(next.memory,undefined)
  assert.equal(next.latestDraft,undefined)
})

test('Phase 51A brief transcript retains the thread and reply receipt through reload and switching',()=>{
  let thread={...review(),working:{...draft,buyerId:buyer.id},pending:{a:draft},changes:['existing']}
  const initial=structuredClone(thread)
  let room={...base(),buyerNotes:[note],opportunities:[deal],threads:[thread]}
  const scope={room,buyers,lang:'zh',today}
  for(const [text,mode,id] of [['Longdan 而家點？','status','long'],['點解？','why','long'],['仲差咩？','missing','long'],
    ['之前講過咩？','history','long'],['What about Hoo Hing?','status','hoo'],['Why?','why','hoo'],['Longdan 最新進展？','status','long']]){
    const result=ask(text,room,{context:briefContext(thread),lang:'zh'})
    assert.equal(result.mode,mode)
    const previous=historyFor(thread,'zh',buyers)
    thread=buildLocalBuyerBriefTurn(previous,result,text,'zh')
    room=JSON.parse(JSON.stringify(record(room,thread)))
    thread=room.threads[0]
    const line=currentBuyerBrief(thread)
    const restored=readBuyerBrief({...scope,room},line)
    assert.equal(restored.buyer.id,id)
    assert.equal(thread.activeId,id)
    assert.equal(thread.id,initial.id)
    assert.equal(thread.log.length,previous.log.length+2)
    assert.equal(historyFor(thread,'zh',buyers),thread)
    assert.deepEqual(thread.plan,initial.plan)
    assert.deepEqual(thread.pending,initial.pending)
    assert.deepEqual(thread.working,initial.working)
    assert.deepEqual(thread.changes,initial.changes)
    assert.doesNotMatch(line.text,/PRIVATE|Smaller formats/)
  }
  assert.equal(readBuyerBrief({...scope,buyers:[{...buyer,version:4}]},currentBuyerBrief(thread)).kind,'clarify')
  assert.equal(readBuyerBrief({...scope,room:{...room,enabled:false}},currentBuyerBrief(thread)),undefined)
})

test('Phase 51B ranks dated actions, separates quiet and recently drafted deals, and honours undo',()=>{
  const assess=(events,followups=[])=>status({...base(),opportunities:[{...deal,events}],followups}).momentum
  const quiet={...update,date:'2026-12-05'}
  assert.equal(assess([quiet]).code,'stalled')
  assert.equal(assess([quiet,draft]).code,'draft')
  assert.equal(assess([quiet,draft,{kind:'undo',target:draft.id}]).code,'stalled')
  assert.equal(assess([update]).code,'discovery')
  assert.equal(assess([update],[followup]).code,'due')
  assert.equal(assess([update],[{...followup,dueDate:'2026-12-20'}]).code,'scheduled')
  assert.equal(assess([update],[{...followup,eventId:'old'}]).code,'discovery')
  assert.equal(assess([update],[followup,{...followup,status:'done'}]).code,'discovery')
  assert.equal(assess([{...update,stage:'lost'}]).code,'no_opportunity')
  assert.equal(assess([update],[{...followup,status:'done',result:'won'}]).code,'no_opportunity')
  const room={...base(),opportunities:[deal,{...deal,id:'other',name:'Second deal'}],
    followups:[followup,{...followup,dealId:'other',dueDate:'2026-12-16'}]}
  const result=status(room)
  assert.equal(result.momentum.code,'overdue')
  assert.equal(result.momentum.dealId,'other')
  assert.match(result.momentum.reason,/Second deal.*3 days/)
  assert.equal(result.deals[0].momentum.code,'due')
  assert.doesNotMatch(JSON.stringify(result),/%|probability/i)
})

test('Phase 51B differentiates simulated outreach, recorded outcomes and linked incoming replies',()=>{
  const sent={...followup,status:'done',result:'sent',simulation:true}
  const room={...base(),opportunities:[deal],followups:[sent,{...followup,id:'next',dueDate:'2026-12-23'}]}
  const simulated=status(room)
  assert.equal(simulated.momentum.code,'waiting_on_buyer')
  assert.match(simulated.momentum.reason,/Simulated outreach, no email sent/)
  assert.equal(status({...room,mailboxItems:[{state:'recorded',outreachId:sent.id,receivedAt:'2026-12-18'}]}).momentum.code,'waiting_on_us')
  assert.match(status({...room,followups:[{...sent,simulation:false,result:'no_response'}]}).momentum.reason,/Logged outcome.*No response/)
  const earlier={...sent,eventId:'superseded'}
  assert.equal(status({...room,followups:[earlier]}).momentum.code,'discovery')
})

test('Phase 51B stop requests override other records but cannot transfer to a different buyer',()=>{
  const stop=review({hold:'optout'})
  const room={...base(),opportunities:[deal],followups:[followup],threads:[review(),stop]}
  assert.equal(status(room).momentum.code,'opted_out')
  const switched=buildLocalBuyerBriefTurn(stop,ask('Hoo Hing 而家點？',room),'Hoo Hing 而家點？','zh')
  const after={...room,threads:[switched]}
  assert.equal(cadenceState(after,deal,today).reason,'optout')
  assert.equal(status(after).momentum.code,'opted_out')
  assert.equal(ask('Hoo Hing 而家點？',after).momentum.code,'no_opportunity')
  for(const stale of [review({hold:'optout'},{versions:{long:2}}),review({hold:'optout',unresolved:true}),
    review({hold:'optout'},{buyerId:other.id}),review({approval:{outbound:true}})]){
    assert.equal(status({...room,threads:[stale]}).momentum.code,'due')
  }
})

test('Phase 51B skips declined signals and never treats inference, quotes or pack sizes as confirmed memory',()=>{
  const thread=review()
  const room={...base(),threads:[thread]}
  const pending=buildReplyMemoryProposals(room,buyer,thread.plan.assistant.reply,'en')
  thread.changes=markReplyLoopDecision([],pending.find(item=>item.signal==='pricing').id,'skipped')
  const result=status(room)
  assert.equal(result.momentum.code,'waiting_on_us')
  assert.equal(result.memory,undefined)
  assert.doesNotMatch(JSON.stringify(result),/pricing|10 kg|PRIVATE QUOTE/i)
  for(const playbook of ['services','partnership','agency','saas']){
    const missing=ask('What is missing for Longdan?',{...base(),brand:{...brand,playbook}})
    assert.doesNotMatch(JSON.stringify(missing),/packs?|stock|rice|sample|quantity|Golden/i)
  }
})
