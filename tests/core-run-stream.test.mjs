import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './ts-loader.mjs';

const {SessionScope}=await loadModule('services/live/session.ts');
const {subscribeRun}=await loadModule('services/live/runs.ts');
const {LiveError}=await loadModule('services/live/client.ts');
const event=sequence=>({workspace_id:'ws',run_id:'run',sequence,type:'node.committed',message:'買家'});
const context=request=>{
  const session=new SessionScope({mode:'live',actor:'actor',workspace:'ws',project:'project'});
  session.setToken('memory-token');
  return {session,client:{request},apiBaseUrl:'https://api.example.test',workspaceId:'ws',projectId:'project'};
};
const frame=(item,newline='\n')=>`id: ${item.sequence}${newline}data: ${JSON.stringify(item)}${newline}${newline}`;
const response=chunks=>new Response(new ReadableStream({start(controller){
  for(const chunk of chunks)controller.enqueue(chunk);
  controller.close();
}}),{headers:{'content-type':'text/event-stream'}});
const bytes=text=>new TextEncoder().encode(text);
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function subscribe(t,ctx,onEvent,afterSequence=0,retryMs){
  const stop=subscribeRun({runId:'run',afterSequence,ctx,onEvent,retryMs});
  t.after(stop);
  return stop;
}

test('run progress parses CRLF frames when every network chunk ends between CR and LF',async t=>{
  const seen=[];
  const ctx=context(async()=>{assert.fail('valid stream must not poll');});
  const chunks=frame(event(1),'\r\n').split(/(?<=\r)/).map(bytes);
  t.mock.method(globalThis,'fetch',async()=>response(chunks));
  subscribe(t,ctx,update=>seen.push(update));
  await settle();
  assert.deepEqual(seen.filter(update=>update.kind==='event').map(update=>update.event),[event(1)]);
});

test('run progress preserves UTF-8 across byte-sized chunks and ignores other scopes and replayed events',async t=>{
  const seen=[];
  const text=frame({...event(1),workspace_id:'foreign'})+frame({...event(1),run_id:'foreign'})+
    frame(event(1))+frame(event(1))+frame(event(2));
  t.mock.method(globalThis,'fetch',async()=>response([...bytes(text)].map(value=>Uint8Array.of(value))));
  subscribe(t,context(async()=>assert.fail('unexpected snapshot')),update=>seen.push(update));
  await settle();
  assert.deepEqual(seen.filter(update=>update.kind==='event').map(update=>update.event),[event(1),event(2)]);
});

test('a sequence gap reloads the committed snapshot before accepting the next event',async t=>{
  const requests=[],seen=[];
  const snapshot={id:'run',workspace_id:'ws',project_id:'project',last_event_sequence:4};
  const ctx=context(async request=>{requests.push(request);return snapshot;});
  t.mock.method(globalThis,'fetch',async()=>response([bytes(frame(event(2))+frame(event(4))+frame(event(5)))]));
  subscribe(t,ctx,update=>seen.push(update),1);
  await settle();
  assert.deepEqual(seen.filter(update=>['event','snapshot'].includes(update.kind)),[
    {kind:'event',event:event(2)},{kind:'snapshot',run:snapshot},{kind:'event',event:event(5)},
  ]);
  assert.equal(requests.length,1);
  assert.equal(requests[0].path,'/v1/workspaces/ws/runs/run');
});

test('SSE fallback drains paginated events using the committed cursor and bearer headers',async t=>{
  const requests=[],seen=[];
  let phase='fallback',terminalFetches=0,reconnectFetches=0,abortAdds=0,abortRemoves=0,maxAbortListeners=0;
  const ctx=context(async request=>{
    requests.push(request);
    return {items:[event(requests.length)],has_more:requests.length===1};
  });
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(phase==='terminal'){
      terminalFetches+=1;
      return response([bytes(frame({...event(1),type:'run.partial'})+
        frame({...event(2),type:'run.resumed'})+frame({...event(3),type:'run.completed'}))]);
    }
    if(phase==='reconnect'){
      reconnectFetches+=1;
      return response([bytes(frame(event(1)))]);
    }
    assert.equal(init.headers.Authorization,'Bearer memory-token');
    assert.equal(init.headers['Last-Event-ID'],'0');
    assert.doesNotMatch(String(url),/memory-token/);
    return new Response('',{status:503});
  });
  subscribe(t,ctx,update=>seen.push(update));
  await settle();
  assert.deepEqual(requests.map(request=>request.path),[
    '/v1/workspaces/ws/runs/run/events?after_sequence=0&limit=200',
    '/v1/workspaces/ws/runs/run/events?after_sequence=1&limit=200',
  ]);
  assert.ok(requests.every(request=>request.token==='memory-token'));
  assert.deepEqual(seen.filter(update=>update.kind==='event').map(update=>update.event.sequence),[1,2]);
  phase='terminal';
  const terminalSeen=[];
  const terminalCtx=context(async()=>assert.fail('terminal stream must not poll'));
  subscribe(t,terminalCtx,update=>terminalSeen.push(update),0,10);
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(terminalFetches,1);
  assert.deepEqual(terminalSeen.filter(update=>update.kind==='event').map(update=>update.event.sequence),[1,2,3]);
  phase='reconnect';
  const originalAdd=AbortSignal.prototype.addEventListener,originalRemove=AbortSignal.prototype.removeEventListener;
  t.mock.method(AbortSignal.prototype,'addEventListener',function(type,listener,options){
    if(type==='abort'&&typeof listener==='function'&&listener.name==='done'){
      abortAdds+=1;maxAbortListeners=Math.max(maxAbortListeners,abortAdds-abortRemoves);
    }
    return originalAdd.call(this,type,listener,options);
  });
  t.mock.method(AbortSignal.prototype,'removeEventListener',function(type,listener,options){
    if(type==='abort'&&typeof listener==='function'&&listener.name==='done')abortRemoves+=1;
    return originalRemove.call(this,type,listener,options);
  });
  const stopReconnect=subscribe(t,context(async()=>assert.fail('stream retry must not poll')),()=>{},0,10);
  await new Promise(resolve=>setTimeout(resolve,55));
  assert.ok(reconnectFetches>=2);
  assert.ok(abortAdds>=1);
  assert.equal(maxAbortListeners,1);
  stopReconnect();
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(abortRemoves,abortAdds);
});

for(const transport of ['sse','poll'])test(`${transport} 401 reconnects with the renewed token or clears a rejected current session`,async t=>{
  let current,rotate=false;
  const presented=[],recoveredEvent=event(8);
  const make=()=>context(async request=>{
    presented.push([request.token,new URL(request.path,'https://api.example.test').searchParams.get('after_sequence')]);
    if(request.token==='renewed-token')return {items:[recoveredEvent],has_more:false};
    if(rotate)current.session.setToken('renewed-token');
    throw new LiveError('expired','UNAUTHORIZED',401,'fixture',false);
  });
  current=make();
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    if(transport==='poll')return new Response('',{status:503});
    const token=init.headers.Authorization.split(' ')[1];
    presented.push([token,init.headers['Last-Event-ID']]);
    if(token==='renewed-token')return response([bytes(frame(recoveredEvent))]);
    if(rotate)current.session.setToken('renewed-token');
    return new Response('',{status:401});
  });
  const seen=[];
  subscribe(t,current,update=>seen.push(update));
  await settle();
  assert.equal(current.session.token(),undefined);
  assert.equal(current.session.current().actor,'');
  assert.equal(seen.some(update=>update.kind==='event'),false);
  current=make();rotate=true;
  presented.length=0;
  const recovered=[];
  const stop=subscribe(t,current,update=>recovered.push(update),7);
  await settle();await settle();
  stop();
  assert.deepEqual(presented,[['memory-token','7'],['renewed-token','7']]);
  assert.deepEqual(recovered.filter(update=>update.kind==='event').map(update=>update.event),[recoveredEvent]);
  assert.equal(current.session.token(),'renewed-token');
  assert.equal(current.session.current().actor,'actor');
});

test('A-B-A scope changes discard delayed stream data and 401s',async t=>{
  let release,signal;
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    signal=init.signal;
    return new Promise(resolve=>{release=resolve;});
  });
  for(const staleResponse of [response([bytes(frame(event(1)))]),new Response('',{status:401})]){
    const seen=[],ctx=context(async()=>assert.fail('stale stream must not poll'));
    subscribe(t,ctx,update=>seen.push(update));
    await settle();
    ctx.session.next({workspace:'other'});
    ctx.session.next({workspace:'ws'});
    assert.equal(signal.aborted,true);
    release(staleResponse);
    await settle();
    assert.equal(seen.some(update=>update.kind==='event'),false);
    assert.equal(ctx.session.token(),'memory-token');
  }
});

test('unsubscribing discards an already requested polling response',async t=>{
  let release,signal;
  const held=new Promise(resolve=>{release=resolve;});
  const ctx=context(async request=>{signal=request.signal;return held;});
  t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}));
  const seen=[],stop=subscribe(t,ctx,update=>seen.push(update));
  await settle();
  stop();
  assert.equal(signal.aborted,true);
  release({items:[event(1)],has_more:false});
  await settle();
  assert.equal(seen.some(update=>update.kind==='event'),false);
});
