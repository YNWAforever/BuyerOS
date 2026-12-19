import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})

const {commitDeal}=await import('../features/live/conversation/guided/opportunities.ts')
const {newRoom}=await import('../features/live/conversation/guided/session.ts')
const {scheduleFollowup,completeFollowup,snoozeFollowup,logOutreach,buildCockpit}=await import('../features/live/conversation/guided/followup.ts')

const brand={id:'golden',name:'Golden Resources',product:'Thai rice',market:'UK',tone:''}
const buyer={id:'B01',name:'Longdan',eligibility:'accepted',version:1}
const update={id:'one',kind:'update',stage:'evaluation',note:'Samples received',date:'2026-12-01T00:00:00Z',
  requirements:'',questions:'',action:'Ask for tasting feedback',timing:'',topics:['samples'],gaps:['feedback']}
const base=commitDeal(newRoom(brand),buyer,null,'Jasmine rice',update)
const deal=base.opportunities[0]
const now=new Date('2026-12-14T03:00:00Z')

test('scheduled items separate due, upcoming and completed without changing the opportunity',()=>{
  const before=structuredClone(base)
  const due=scheduleFollowup(base,deal,deal.events.at(-1).id,'2026-12-14',now)
  const next=commitDeal(due,buyer,null,'Retail packs',{...update,id:'two',stage:'quotation'})
  const second=next.opportunities.find(d=>d.name==='Retail packs')
  const both=scheduleFollowup(next,second,second.events.at(-1).id,'2026-12-16',now)
  let queue=buildCockpit(both,[buyer],[],'2026-12-14','en')
  assert.deepEqual(queue.due.map(x=>x.dealName),['Jasmine rice'])
  assert.deepEqual(queue.upcoming.map(x=>x.dealName),['Retail packs'])
  assert.equal(queue.counts.due,1)
  assert.equal(queue.counts.upcoming,1)
  queue=buildCockpit(completeFollowup(both,deal,now),[buyer],[],'2026-12-14','en')
  assert.deepEqual(queue.due,[])
  assert.equal(queue.counts.completedWeek,1)
  assert.deepEqual(base,before)
})

test('a new update does not inherit the previous event schedule',()=>{
  const scheduled=scheduleFollowup(base,deal,'one','2026-12-14',now)
  const changed=commitDeal(scheduled,buyer,deal,deal.name,{...update,id:'two',note:'Tasting moved'})
  const newer=changed.opportunities.find(d=>d.id===deal.id)
  const queue=buildCockpit(changed,[buyer],[],'2026-12-14','en')
  assert.deepEqual(queue.due,[])
  assert.equal(queue.undated.length,1)
  assert.equal(queue.undated[0].eventId,'two')
  assert.equal(queue.undated[0].dealId,newer.id)
})

test('snooze and complete append immutable decisions',()=>{
  const first=scheduleFollowup(base,deal,'one','2026-12-14',now)
  const snoozed=snoozeFollowup(first,deal,2,now)
  assert.equal(snoozed.followups.length,2)
  assert.equal(snoozed.followups[1].dueDate,'2026-12-16')
  const done=completeFollowup(snoozed,deal,new Date('2026-12-15T03:00:00Z'))
  assert.deepEqual(done.followups.slice(0,2),snoozed.followups)
  assert.equal(done.followups[2].status,'done')
  assert.deepEqual(buildCockpit(done,[buyer],[],'2026-12-15','en').upcoming,[])
})

test('quiet opportunities become stalled after fourteen days',()=>{
  const queue=buildCockpit(base,[buyer],[],'2026-12-15','en')
  assert.deepEqual(queue.undated,[])
  assert.equal(queue.stalled.length,1)
  assert.equal(queue.stalled[0].dealName,'Jasmine rice')
})

test('blocked replies are placed in due work and foreign buyers stay hidden',()=>{
  const thread={id:'thread',title:'Longdan reply',stage:'report',log:[],brief:{},previous:[],selected:[],source:false,
    plan:{id:'plan',brief:{},steps:[],decision:'report',buyerId:'B01',assistant:{reply:{blocked:true,unresolved:false,signals:[],sizes:[],evidence:{}},order:['B01'],buyerId:'B01',versions:{B01:1}}}}
  const queue=buildCockpit(base,[buyer],[thread],'2026-12-14','en')
  assert.equal(queue.replies.length,1)
  assert.equal(queue.replies[0].threadId,'thread')
  assert.equal(queue.counts.due,1)
  assert.deepEqual(buildCockpit(base,[{...buyer,version:2}],[thread],'2026-12-14','en').replies,[])
})

test('invalid dates and stale records are rejected before persistence',()=>{
  assert.throws(()=>scheduleFollowup(base,deal,'one','2026-02-31',now))
  assert.throws(()=>scheduleFollowup(base,deal,'missing','2026-12-15',now))
})

test('logging outreach records the outcome and schedules the next working day',()=>{
  const logged=logOutreach(base,deal,{channel:'email',result:'no_response',nextWorkingDays:3,
    now:new Date('2026-12-14T03:00:00Z')})
  assert.equal(logged.followups.length,2)
  assert.deepEqual(logged.followups.map(item=>item.status),['done','open'])
  assert.equal(logged.followups[0].result,'no_response')
  assert.equal(logged.followups[0].channel,'email')
  assert.equal(logged.followups[1].dueDate,'2026-12-17')
  const queue=buildCockpit(logged,[buyer],[],'2026-12-14','en')
  assert.equal(queue.counts.attempts,1)
  assert.equal(queue.counts.responses,0)
  assert.equal(queue.counts.replyRate,0)
  assert.equal(queue.upcoming[0].lastOutcome,'no_response')
})

test('responses and won outcomes feed conversion signals without creating more work',()=>{
  const replied=logOutreach(base,deal,{channel:'whatsapp',result:'replied',nextWorkingDays:2,
    now:new Date('2026-12-14T03:00:00Z')})
  let queue=buildCockpit(replied,[buyer],[],'2026-12-14','en')
  assert.equal(queue.counts.attempts,1)
  assert.equal(queue.counts.responses,1)
  assert.equal(queue.counts.replyRate,100)
  const completed=completeFollowup(replied,deal,new Date('2026-12-17T03:00:00Z'))
  queue=buildCockpit(completed,[buyer],[],'2026-12-17','en')
  assert.equal(queue.counts.attempts,1)
  assert.equal(queue.counts.responses,1)
  assert.equal(queue.counts.replyRate,100)
  const won=logOutreach(base,deal,{channel:'email',result:'won',nextWorkingDays:3,
    now:new Date('2026-12-14T03:00:00Z')})
  queue=buildCockpit(won,[buyer],[],'2026-12-14','en')
  assert.equal(won.followups.length,1)
  assert.equal(queue.counts.won,1)
  assert.equal(queue.counts.active,0)
  assert.deepEqual(queue.upcoming,[])
})
