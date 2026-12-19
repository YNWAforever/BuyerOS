import test from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './ts-loader.mjs'

const { createSync, pilotRequest } = await loadModule('features/studio-pilot/sync.ts')
const actor={id:'a',name:'Alex',role:'operator'}
const brand={id:'rice',name:'Rice',project:'Pilot',market:'UK',product:'Rice',positioning:'',criteria:'',tone:'',exclusions:''}
const room={brand,enabled:true,memories:[],threads:[],manual:[],drafts:[],saved:[]}
const archive=text=>({version:1,current:brand.id,lang:'en',rooms:[{...room,brand:{...brand,tone:text}}]})
const snapshot={actor,workspace:'test',revision:3,archive:archive('start'),projects:[{brand,buyers:[]}],accessVersion:'v1'}
const request={brandId:'rice',threadId:'t',clientMessageId:'m',text:'Compare',lang:'en',source:false,selected:[],
  brief:{product:'Rice',market:'UK',count:2,email:false,language:'en',revision:1}}
const plan={id:'p',brief:request.brief,steps:[],decision:'compare'}
const response=(data,status=200)=>Response.json(data,{status})
const dropped=()=>{throw new TypeError('Connection lost')}

function setup(t,...replies){
  const events=[], calls=[]
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    calls.push({url,method:init.method,body:init.body&&JSON.parse(init.body),headers:new Headers(init.headers),
      credentials:init.credentials,cache:init.cache,signal:init.signal})
    const reply=replies.shift()
    return typeof reply==='function'?reply():reply
  })
  const sync=createSync(snapshot,event=>events.push(event))
  t.after(sync.close)
  return {sync,calls,events}
}

test('account requests use same-origin cookies, CSRF marker and JSON, and reject details as errors',async t=>{
  const {calls}=setup(t,response({ok:true}),response({detail:'Invalid alias'},400),response({ok:true}))
  const credentials={name:'Alex',passphrase:'x'.repeat(8)}
  await pilotRequest('register',{...credentials,role:'viewer'})
  await assert.rejects(pilotRequest('login',credentials),/Invalid alias/)
  await pilotRequest('logout',{})
  assert.deepEqual(calls.map(c=>[c.url,c.method,c.body]),[
    ['/api/pilot/register','POST',{...credentials,role:'viewer'}],
    ['/api/pilot/login','POST',credentials],['/api/pilot/logout','POST',{}]])
  for(const {headers,credentials} of calls){
    assert.equal(headers.get('X-Pilot-Request'),'1')
    assert.equal(headers.get('content-type'),'application/json')
    assert.equal(credentials,'same-origin')
  }
})

test('debounce coalesces typing, serializes edits during a save and plans against the final revision',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const first=Promise.withResolvers()
  const {sync,calls,events}=setup(t,()=>first.promise,response({revision:5}),response(plan))
  sync.change(archive('one'))
  sync.change(archive('two'))
  assert.equal(calls.length,0)
  t.mock.timers.tick(1000)
  assert.equal(calls.length,1)
  sync.change(archive('three'))
  const result=sync.plan(request)
  assert.equal(calls.length,1)
  first.resolve(response({revision:4}))
  assert.deepEqual(await result,plan)
  assert.deepEqual(calls.map(c=>[c.method,c.url]),[['PUT','/api/pilot/workspace'],['PUT','/api/pilot/workspace'],['POST','/api/pilot/plan']])
  const [a,b,c]=calls.map(c=>c.body)
  assert.equal(a.actorId,'a')
  assert.equal(a.expected,3)
  assert.deepEqual(a.archive,archive('two'))
  assert.match(a.operation,/^[a-f0-9-]{36}$/)
  assert.notEqual(b.operation,a.operation)
  assert.equal(b.expected,4)
  assert.deepEqual(b.archive,archive('three'))
  assert.deepEqual(c,{...request,revision:5,actorId:'a'})
  assert.ok(calls.every(c=>c.headers.get('X-Pilot-Request')==='1'))
  assert.equal(sync.dirty(),false)
  assert.equal(events.at(-1).status,'saved')
  assert.ok(events.every(e=>e.type==='status'))
})

test('a lost receipt is reconciled even when the database changes object key order',async t=>{
  const sent=archive('working')
  const remote={...snapshot,revision:4,archive:{rooms:sent.rooms,...sent}}
  const {sync,calls,events}=setup(t,dropped,response(remote),response({revision:5}))
  sync.change(sent)
  await assert.rejects(sync.flush())
  assert.equal(events.at(-1).status,'offline')
  assert.equal(sync.dirty(),true)
  sync.change(archive('later'))
  await sync.flush()
  assert.deepEqual(calls.map(c=>c.method),['PUT','GET','PUT'])
  assert.equal(calls[1].cache,'no-store')
  assert.equal(calls[2].body.expected,4)
  assert.deepEqual(calls[2].body.archive,archive('later'))
  assert.equal(sync.dirty(),false)
})

test('review stamps survive a lost receipt and the next save without changing the local draft',async context=>{
  const pending=archive('working')
  pending.rooms[0].reviewDecisions=[{id:'r1',actorId:'a',date:'client'}]
  pending.rooms[0].knowledgeEntries=[{id:'k1',version:1,approvedAt:'client'}]
  const remote=structuredClone(pending)
  remote.rooms[0].reviewDecisions[0].date='server'
  remote.rooms[0].knowledgeEntries[0].approvedAt='server'
  const {sync,calls}=setup(context,dropped,response({...snapshot,revision:4,archive:remote}),
    response({revision:5,reviewStamps:{'rice/decision/r2':'next-server'}}))
  sync.change(pending)
  await assert.rejects(sync.flush())
  const later=structuredClone(pending)
  later.rooms[0].reviewDecisions.push({id:'r2',actorId:'a',date:'client'})
  sync.change(later)
  await sync.flush()
  const submitted=calls[2].body.archive.rooms[0]
  assert.equal(submitted.reviewDecisions[0].date,'server')
  assert.equal(submitted.knowledgeEntries[0].approvedAt,'server')
  assert.equal(sync.stamped(later).rooms[0].reviewDecisions[1].date,'next-server')
  assert.equal(later.rooms[0].reviewDecisions[0].date,'client')
})

test('an uncommitted retry reuses the operation and payload before sending subsequent edits',async t=>{
  const {sync,calls}=setup(t,dropped,response(snapshot),response({revision:4}),response({revision:5}))
  sync.change(archive('one'))
  await assert.rejects(sync.plan(request))
  sync.change(archive('two'))
  await sync.flush()
  assert.deepEqual(calls.map(c=>c.method),['PUT','GET','PUT','PUT'])
  assert.deepEqual(calls[2].body,calls[0].body)
  assert.notEqual(calls[3].body.operation,calls[2].body.operation)
  assert.equal(calls[3].body.expected,4)
})

test('another device edited after an unknown write, keep a private copy without replay',async t=>{
  const remote={...snapshot,revision:5,archive:archive('other device')}
  const {sync,calls,events}=setup(t,dropped,response(remote),response(remote))
  sync.change(archive('one'))
  await assert.rejects(sync.flush())
  sync.change(archive('unsent'))
  await assert.rejects(sync.flush())
  assert.equal(events.at(-1).status,'conflict')
  await assert.rejects(sync.plan(request))
  assert.equal(sync.dirty(),true)
  await sync.reload(true)
  assert.deepEqual(events.at(-1),{type:'replace',snapshot:remote,copy:archive('unsent'),reason:'reload'})
  assert.deepEqual(calls.map(c=>c.method),['PUT','GET','GET'])
  assert.equal(sync.dirty(),false)
})

test('a 409 never retries automatically, even on focus, and explicit reload discards the copy',async t=>{
  const remote={...snapshot,revision:4,archive:archive('elsewhere')}
  const {sync,calls,events}=setup(t,response({detail:'Stale'},409),response(remote),response(remote))
  sync.change(archive('unsent'))
  await assert.rejects(sync.flush(),/Stale/)
  await sync.check()
  assert.equal(events.at(-1).status,'conflict')
  await assert.rejects(sync.flush())
  await sync.reload(false)
  assert.equal(events.at(-1).snapshot.revision,4)
  assert.equal(events.at(-1).copy,undefined)
  assert.deepEqual(calls.map(c=>c.method),['PUT','GET','GET'])
})

test('a definitively rejected save can be corrected without resending the invalid content',async t=>{
  const {sync,calls}=setup(t,response({detail:'invalid_archive'},422),response(snapshot),response({revision:4}))
  sync.change(archive('invalid'))
  await assert.rejects(sync.flush(),/invalid_archive/)
  sync.change(archive('repaired'))
  await sync.flush()
  assert.deepEqual(calls[2].body.archive,archive('repaired'))
  assert.notEqual(calls[0].body.operation,calls[2].body.operation)
})

test('a slow focus check cannot roll back a newer confirmed save',async t=>{
  const delayed=Promise.withResolvers()
  const {sync,events}=setup(t,()=>delayed.promise,response({revision:4}))
  const checking=sync.check()
  sync.change(archive('recent'))
  await sync.flush()
  delayed.resolve(response(snapshot))
  await checking
  assert.equal(events.at(-1).status,'saved')
  assert.equal(sync.dirty(),false)
})

test('a planning response cannot overwrite typing that arrived while the request was in flight',async t=>{
  const pending=Promise.withResolvers(),sent=Promise.withResolvers()
  const {sync}=setup(t,()=>{sent.resolve();return pending.promise})
  const result=sync.plan(request)
  await sent.promise
  sync.change(archive('new instruction'))
  pending.resolve(response(plan))
  await assert.rejects(result,/changed/)
  assert.equal(sync.dirty(),true)
})

test('session checks ignore unchanged snapshots and replace clean remote work',async t=>{
  const remote={...snapshot,revision:4}
  const {sync,events}=setup(t,response(snapshot),response(remote))
  await sync.check()
  assert.equal(events.length,0)
  await sync.check()
  assert.equal(events.at(-1).snapshot.revision,4)
  assert.equal(events.at(-1).reason,'remote')
})

for(const change of [{actor:{...actor,role:'viewer'}},{accessVersion:'v2'}]){
  test('permission changes purge unsent work before loading permitted records '+Object.keys(change)[0],async t=>{
    const next={...snapshot,...change}
    const {sync,events,calls}=setup(t,response(next))
    sync.change(archive('restricted'))
    await sync.check()
    assert.deepEqual(events.at(-1),{type:'replace',snapshot:next,reason:'access'})
    assert.equal(sync.dirty(),false)
    await assert.rejects(sync.plan(request))
    assert.equal(calls.length,1)
  })
}

for(const [name,reply] of [['expired',response({detail:'Expired'},401)],['revoked',response({detail:'Revoked'},403)],
  ['changed actor',response({...snapshot,actor:{...actor,id:'b'}})],['changed workspace',response({...snapshot,workspace:'other'})]]){
  test(name+' clears the session without adopting another account or replaying work',async t=>{
    const {sync,events,calls}=setup(t,reply)
    sync.change(archive('private'))
    await sync.check()
    assert.equal(events.at(-1).type,'end')
    assert.equal(sync.dirty(),false)
    await assert.rejects(sync.flush())
    assert.equal(calls.length,1)
  })
}

test('sign-out cancels in-flight writes, drops queued changes and ignores delayed receipts',async t=>{
  const pending=Promise.withResolvers()
  const {sync,calls,events}=setup(t,()=>pending.promise)
  sync.change(archive('one'))
  const saving=sync.flush()
  sync.change(archive('two'))
  sync.close()
  assert.equal(calls[0].signal.aborted,true)
  pending.resolve(response({revision:4}))
  await assert.rejects(saving)
  assert.equal(sync.dirty(),false)
  assert.equal(calls.length,1)
  assert.ok(!events.some(e=>e.status==='saved'))
})
