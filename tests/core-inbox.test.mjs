import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)}})

const {newRoom}=await import('../features/live/conversation/guided/session.ts')
const {confirmReply,eligibleOutreach}=await import('../features/live/conversation/guided/inbox.ts')
const {buildCockpit}=await import('../features/live/conversation/guided/followup.ts')
const {confirmBuyerEmail,dismissMailboxItem,importMailbox,pendingMailbox}=await import('../features/live/conversation/guided/inbox.ts')
const brand={id:'golden',name:'Golden Resources',product:'Thai rice',market:'UK',tone:''}
const buyer={id:'B01',name:'Longdan',eligibility:'accepted',version:3}
const base={...newRoom(brand),manual:[buyer]}
const items=[
  {threadId:'thread-1',sender:'Buyer@Example.com',senderName:'Buyer',subject:'Samples',receivedAt:'2026-12-14T03:00:00Z'},
  {threadId:'thread-2',sender:'other@example.com',senderName:'Other',subject:'Price list',receivedAt:'2026-12-14T04:00:00Z'},
]

test('inbox import deduplicates threads and matches only confirmed exact email',()=>{
  let room=confirmBuyerEmail(base,buyer,'buyer@example.com',new Date('2026-12-14T05:00:00Z'))
  room=importMailbox(room,items)
  assert.equal(room.mailboxItems.length,2)
  assert.equal(room.mailboxItems.find(x=>x.threadId==='thread-1').buyerId,'B01')
  assert.equal(room.mailboxItems.find(x=>x.threadId==='thread-2').buyerId,undefined)
  room=importMailbox(room,items)
  assert.equal(room.mailboxItems.length,2)
  assert.equal(pendingMailbox(room).length,2)
})

test('confirming an unmatched sender updates existing review items',()=>{
  let room=importMailbox(base,items)
  room=confirmBuyerEmail(room,buyer,'other@example.com')
  assert.equal(room.buyerContacts[0].buyerVersion,3)
  assert.equal(room.mailboxItems.find(x=>x.threadId==='thread-2').buyerId,'B01')
  assert.equal(room.mailboxItems.find(x=>x.threadId==='thread-1').buyerId,undefined)
  assert.throws(()=>confirmBuyerEmail(room,{...buyer,eligibility:'pending'},'x@example.com'))
  assert.throws(()=>confirmBuyerEmail(room,buyer,'not-an-email'))
  assert.throws(()=>confirmBuyerEmail(room,{...buyer,id:'B02'},'other@example.com'))
})

test('changing a buyer address clears the old sender assignment',()=>{
  let room=confirmBuyerEmail(base,buyer,'buyer@example.com')
  room=importMailbox(room,items)
  assert.equal(room.mailboxItems.find(x=>x.threadId==='thread-1').buyerId,'B01')
  room=confirmBuyerEmail(room,buyer,'new@example.com')
  assert.equal(room.mailboxItems.find(x=>x.threadId==='thread-1').buyerId,undefined)
  assert.equal(room.buyerContacts[0].email,'new@example.com')
})

test('dismissed messages stay hidden while new threads remain available',()=>{
  let room=importMailbox(base,items)
  room=dismissMailboxItem(room,'thread-1')
  assert.equal(pendingMailbox(room).length,1)
  assert.equal(room.mailboxItems.length,2)
  assert.equal(room.mailboxItems.find(x=>x.threadId==='thread-1').state,'dismissed')
})

test('a new message in a dismissed thread reopens only the newest review',()=>{
  const previous={...items[0],messageId:'email-1'}
  const newer={...previous,messageId:'email-2',receivedAt:'2026-12-15T03:00:00Z'}
  let room=importMailbox(base,[previous])
  room=dismissMailboxItem(room,'thread-1')
  room=importMailbox(room,[previous,newer,newer])
  assert.deepEqual(pendingMailbox(room).map(item=>item.messageId),['email-2'])
  assert.equal(room.mailboxItems.length,2)
  assert.equal(room.mailboxItems[1].state,'dismissed')
})

test('a reviewed reply only updates the selected earlier email once and leaves the cadence intact',()=>{
  const deal={id:'small',name:'Small packs',buyerId:buyer.id,buyerVersion:3,brandId:brand.id,
    events:[{kind:'update',id:'current',stage:'quotation',date:'2026-12-10',gaps:['volume'],note:'Volumes'}]}
  const attempt={id:'sent',dealId:deal.id,eventId:'current',date:'2026-12-13T03:00:00Z',status:'done',
    channel:'email',result:'no_response',dueDate:'2026-12-13'}
  const followups=[attempt,{id:'next',dealId:deal.id,eventId:'current',status:'open',date:attempt.date,dueDate:'2026-12-17'}]
  const source=confirmBuyerEmail({...base,opportunities:[deal,{...deal,id:'rice'}],followups},buyer,items[0].sender)
  const room=importMailbox(source,[{...items[0],messageId:'abc'}])
  const item=room.mailboxItems[0]
  assert.equal(buildCockpit(room,[buyer],room.threads,'2026-12-14','en').counts.responses,0)
  assert.deepEqual(eligibleOutreach(room,buyer,item).map(choice=>choice.deal.id),['small'])
  for(const patch of [{channel:'call'},{date:'2026-12-15T03:00:00Z'},{result:'won'},{eventId:'old'}]){
    assert.deepEqual(eligibleOutreach({...room,followups:[{...attempt,...patch}]},buyer,item),[])
  }
  assert.throws(()=>confirmReply(room,buyer,item.id,'rice','sent'))
  const logged=confirmReply(room,buyer,item.id,'small','sent')
  const queue=buildCockpit(logged,[buyer],logged.threads,'2026-12-14','en')
  assert.equal(queue.counts.responses,1)
  assert.equal(queue.counts.replyRate,100)
  assert.equal(queue.upcoming[0].dueDate,'2026-12-17')
  assert.equal(queue.upcoming[0].lastOutcome,'replied')
  assert.equal(logged.followups,room.followups)
  assert.equal(logged.opportunities,room.opportunities)
  assert.equal(pendingMailbox(logged).length,0)
  assert.throws(()=>confirmReply(logged,buyer,item.id,'small','sent'))
})
