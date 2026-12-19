import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({headless:true,channel:'msedge'})
const failures=[]
const outbound=[]
const headers={'X-Pilot-Request':'1',Origin:origin.slice(0,-1)}
const BRAND='brand-2301-0001'
const team='Phase 23A effectiveness team '+randomUUID().slice(0,8)
const BUYERS=[
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
]

async function register(label){
  const context=await browser.newContext({viewport:{width:1440,height:1080},serviceWorkers:'block',locale:'en-US'})
  const page=await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('pageerror',error=>failures.push([label,error.message]))
  page.on('response',response=>{
    if(response.status()>=400&&response.status()!==401)failures.push([label,response.status(),new URL(response.url()).pathname])
  })
  await context.route('**/*',route=>{
    const url=route.request().url()
    if(url.startsWith(origin)||url.startsWith('data:'))return route.continue()
    outbound.push([label,new URL(url).origin])
    return route.abort()
  })
  const name='qa-'+randomUUID().slice(0,12)
  const response=await page.goto(origin)
  assert.equal(response.headers()['x-buyeros-pilot'],'3')
  await page.getByRole('button',{name:/Create account|建立帳戶/}).click()
  await page.locator('#pilot-name').fill(name)
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await page.locator('.g-composer textarea').waitFor()
  return {context,page,name}
}

async function post(page,path,data){
  const response=await page.request.post(origin+'api/pilot/'+path,{headers,data})
  assert.ok(response.ok(),path+' '+response.status()+' '+await response.text())
  return response.json()
}

async function snapshot(page){
  const response=await page.request.get(origin+'api/pilot/workspace')
  assert.ok(response.ok(),await response.text())
  return response.json()
}

async function putWorkspace(page,actorId,expected,archive){
  const response=await page.request.put(origin+'api/pilot/workspace',{headers,data:{
    actorId,expected,operation:randomUUID(),archive,
  }})
  assert.ok(response.ok(),await response.text())
  return response.json()
}

async function saved(page){
  await page.locator('[data-sync="saved"]').waitFor({state:'attached'})
}

async function change(page,action){
  const [receipt]=await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/workspace')&&response.request().method()==='PUT'),
    action(),
  ])
  assert.ok(receipt.ok(),await receipt.text())
  await saved(page)
}

function buyer(id,name){
  return {
    id,name,channel:'w',region:{en:'Singapore',zh:'新加坡'},
    signal:{en:'Buyer is reviewing forecast support.',zh:'買家正研究預測支援。'},
    question:{en:'Who handles sales operations?',zh:'邊位負責銷售營運？'},
    date:'2026-12-16',eligibility:'accepted',version:1,
  }
}

function deal(id,buyerId,index,stage='meeting'){
  return {
    id,buyerId,brandId:BRAND,buyerVersion:1,name:'Forecast opportunity '+index,
    events:[{
      id:'event-'+index,date:'2026-12-16T00:00:00.000Z',kind:'update',stage,
      note:'Qualified opportunity.',requirements:'Review forecast cadence.',questions:'',
      action:'Follow up next week.',timing:'',gaps:['needs'],topics:['scope'],
    }],
  }
}

function outcome(id,dealId,eventId,result,index){
  return {
    id,dealId,eventId,dueDate:'2026-12-17',status:'done',result,
    date:'2026-12-18T00:00:00.000Z',channel:'email',touch:1,
  }
}

function reply(id,dealId,eventId,result,replyTo,index){
  return {...outcome(id,dealId,eventId,result,index),replyToOutreachId:replyTo}
}

function simulation(id,dealId,eventId,threadId,digest,index){
  return {
    id,dealId,eventId,dueDate:'2026-12-17',status:'done',result:'sent',
    channel:'email',touch:1,simulation:true,threadId,draftId:'draft-'+threadId,
    draftVersion:0,subject:'Approved draft '+index,body:'Approved draft body '+index,
    approvalDigest:digest,packageDigest:'a'.repeat(64),
    date:'2026-12-17T00:00:00.000Z',
  }
}

function brief(language='en'){
  return {product:'Revenue operations advisory',market:'Singapore',count:1,email:false,
    language,revision:1,concise:false}
}

function assistant(overrides){
  return {
    mode:'rules',view:'blocked',order:[],buyerId:null,steps:[],groups:[],emailState:'none',
    emailBuyerId:null,questions:[],emails:[],meetingLanguage:'en',gentle:false,
    rememberShort:false,batch:false,resume:false,citations:[],versions:{},
    remaining:[],invalidated:[],...overrides,
  }
}

function plan(id,assistantValue){
  return {id,brief:brief(),steps:[],decision:assistantValue.view,assistant:assistantValue}
}

const KNOWLEDGE={
  'k-cited':{title:'Forecast offer',body:'Forecast model and cadence.'},
  'k-sample':{title:'Sample answer',body:'One sample answer.'},
}

function workingDraft(threadId,buyerId,index){
  return {
    kind:'intro',id:'draft-'+threadId,buyerId,brandId:BRAND,
    subject:'Forecast follow-up '+index,body:'Approved draft body '+index,
    version:0,brief:brief(),date:'2026-12-16',brandName:'Harbour Advisory',
    buyerVersion:1,needsReview:false,
  }
}

function thread(id,title,options={}){
  const value={
    id,title,compose:'',
    log:[{by:'user',text:options.question||'What is included?'}],
    stage:options.stage||'report',brief:brief(),previous:[],selected:[],source:false,sourceIds:[],
  }
  if(options.entryId){
    const entry=KNOWLEDGE[options.entryId]
    value.log.push({
      by:'assistant',text:entry.body,
      citations:[{
        docId:'knowledge:'+options.entryId,docName:'Approved answer · '+entry.title,sourceType:'md',
        docVersion:1,chunkId:'approved',heading:entry.title,excerpt:entry.body,
      }],
    })
  }
  if(options.working){
    value.stage='draft'
    value.activeId=options.working.buyerId
    value.working=options.working
  }
  if(options.lastDealEvent)value.lastDealEvent=options.lastDealEvent
  if(options.meeting)value.meeting=options.meeting
  if(options.plan)value.plan=options.plan
  return value
}

function seedRoom(actorId){
  const now='2026-12-16T00:00:00.000Z'
  const brand={
    id:BRAND,name:'Harbour Advisory',project:'Singapore · Advisory',market:'Singapore',
    product:'Revenue operations advisory',positioning:'Revenue operations advisory for B2B revenue teams',
    criteria:'B2B sales and revenue leaders',tone:'Direct and practical',exclusions:'',
    playbook:'services',signature:'Harbour Advisory Team',defaultLanguage:'en',
    bannedPhrases:'',approvedClaims:'',approvalPolicy:'author_allowed',
    requireSecondApproval:false,aiModel:'mimo-v2.6-flash',aiBudgetUsd:0,
  }
  const knowledgeEntries=[
    {id:'k-cited',role:'offer',language:'en',title:'Forecast offer',body:'Forecast model and cadence.',
      sensitive:false,status:'approved',version:1,authorId:actorId,approvedBy:actorId,
      approvedAt:now,reviewBy:'2099-01-01'},
    {id:'k-unused',role:'proof',language:'en',title:'Unused proof',body:'Case study and references.',
      sensitive:false,status:'approved',version:1,authorId:actorId,approvedBy:actorId,
      approvedAt:now,reviewBy:'2099-01-01'},
    {id:'k-sample',role:'general',language:'en',title:'Sample answer',body:'One sample answer.',
      sensitive:false,status:'approved',version:1,authorId:actorId,approvedBy:actorId,
      approvedAt:now,reviewBy:'2099-01-01'},
  ]
  const manual=BUYERS.map((id,index)=>buyer(id,
    ['Contoso Retail','Longdan','Harbour Foods','Northwind'][index]))
  const opportunities=[
    deal('deal-1',BUYERS[0],1,'won'),deal('deal-2',BUYERS[1],2),
    deal('deal-3',BUYERS[2],3),deal('deal-4',BUYERS[3],4),
  ]
  const meeting={
    brandId:BRAND,buyerId:BUYERS[0],buyerVersion:1,topics:['scope'],
    detail:'PRIVATE MEETING NOTE',action:'Share notes',timing:'',
    date:'2026-12-18',done:true,
  }
  const threads=[
    thread('t1','Forecast answer one',{entryId:'k-cited',lastDealEvent:'event-1',meeting,
      working:workingDraft('t1',BUYERS[0],1)}),
    thread('t2','Forecast answer two',{entryId:'k-cited',lastDealEvent:'event-2',
      working:workingDraft('t2',BUYERS[1],2)}),
    thread('t3','Forecast answer three',{entryId:'k-cited',lastDealEvent:'event-3',
      working:workingDraft('t3',BUYERS[2],3)}),
    thread('t-sample','One sample question',{entryId:'k-sample',lastDealEvent:'event-4',
      working:workingDraft('t-sample',BUYERS[3],4)}),
  ]
  return {
    brand,enabled:true,memories:[],threads,manual,drafts:[],saved:[],documents:[],
    opportunities,followups:[],knowledgeEntries,buyerNotes:[meeting],
  }
}

async function attestThread(page,actorId,archive,revision,{id,text,lang}){
  const target=archive.rooms.find(room=>room.brand.id===BRAND)
  const threadBrief=brief(lang)
  const fresh={
    id,title:'Evidence '+id,compose:'',log:[],stage:'home',brief:threadBrief,
    previous:[],selected:[],source:false,sourceIds:[],
  }
  target.fresh=fresh
  const first=await putWorkspace(page,actorId,revision,archive)
  const planned=await page.request.post(origin+'api/pilot/plan',{headers,data:{
    actorId,brandId:BRAND,threadId:id,clientMessageId:randomUUID(),revision:first.revision,
    text,lang,brief:threadBrief,source:false,selected:[],activeId:null,mode:'simulation',
  }})
  assert.ok(planned.ok(),await planned.text())
  const plan=await planned.json()
  delete target.fresh
  target.threads.push({
    ...fresh,
    log:[{by:'user',text}],
    stage:plan.assistant?.view||'document',
    brief:plan.brief||threadBrief,
    plan,
    selected:plan.assistant?.order||[],
    ...(plan.buyerId?{activeId:plan.buyerId}:{}),
    ...(plan.assistant?.blockedBy?{blockedBy:plan.assistant.blockedBy}:{}),
  })
  const second=await putWorkspace(page,actorId,first.revision,archive)
  return {plan,revision:second.revision}
}

let owner
try{
  owner=await register('owner')
  await post(owner.page,'workspaces',{name:team})
  const current=await snapshot(owner.page)
  const actorId=current.actor.id
  let archive={version:1,current:BRAND,lang:'en',rooms:[seedRoom(actorId)]}
  await putWorkspace(owner.page,actorId,current.revision,archive)
  const loaded=await snapshot(owner.page)
  archive=JSON.parse(JSON.stringify(loaded.archive))
  let state={revision:loaded.revision}
  const digests={}
  for(const [threadId,entryId] of [
    ['t1','k-cited'],['t2','k-cited'],['t3','k-cited'],['t-sample','k-sample'],
  ]){
    const reviewResponse=await owner.page.request.get(origin+'api/pilot/threads/'+threadId+'/collaboration')
    assert.ok(reviewResponse.ok(),await reviewResponse.text())
    const review=await reviewResponse.json()
    assert.equal(review.reviewable,true,JSON.stringify(review))
    assert.equal(review.subjectKind,'draft')
    const approvedResponse=await owner.page.request.patch(
      origin+'api/pilot/threads/'+threadId+'/collaboration',{
        headers,data:{subjectHash:review.subjectHash,assignedActorId:null,
          reviewState:'approved',version:review.version},
      })
    assert.ok(approvedResponse.ok(),await approvedResponse.text())
    const approved=await approvedResponse.json()
    assert.equal(approved.approvalValid,true,JSON.stringify(approved))
    assert.equal(approved.certificate.payload.knowledgeSources[0].id,'knowledge:'+entryId)
    digests[threadId]=approved.certificate.sha256
  }
  const beforeFollowups=await snapshot(owner.page)
  archive=JSON.parse(JSON.stringify(beforeFollowups.archive))
  archive.rooms.find(room=>room.brand.id===BRAND).followups=[
    simulation('f1','deal-1','event-1','t1',digests.t1,1),
    reply('r1','deal-1','event-1','won','f1',1),
    simulation('f2','deal-2','event-2','t2',digests.t2,2),
    reply('r2','deal-2','event-2','sample_requested','f2',2),
    simulation('f3','deal-3','event-3','t3',digests.t3,3),
    reply('r3','deal-3','event-3','replied','f3',3),
    simulation('f4','deal-4','event-4','t-sample',digests['t-sample'],4),
    reply('r4','deal-4','event-4','replied','f4',4),
    simulation('f-rogue','deal-4','event-4','t3','e'.repeat(64),5),
  ]
  await putWorkspace(owner.page,actorId,beforeFollowups.revision,archive)
  const afterFollowups=await snapshot(owner.page)
  archive=JSON.parse(JSON.stringify(afterFollowups.archive))
  state={revision:afterFollowups.revision}
  for(const item of [
    {id:'t4',text:'Do you provide warehouse support?',lang:'en'},
    {id:'t5',text:'Can you provide on-site training?',lang:'en'},
    {id:'t6',text:'交付包括啲咩？',lang:'zh'},
    {id:'t7',text:'Buyer reply from Contoso Retail:\nWe are interested in your advisory support. We need a proposal and the scope is still being confirmed.',lang:'en'},
    {id:'t8',text:'Buyer reply from Contoso Retail:\nWe are interested in your advisory support. We need a proposal and the scope is still being confirmed.',lang:'en'},
  ]){
    const result=await attestThread(owner.page,actorId,archive,state.revision,item)
    state={revision:result.revision}
    if(item.id==='t4')assert.equal(result.plan.assistant.document?.supported,false)
    if(item.id==='t6')assert.equal(result.plan.assistant.blockedBy,'language')
    if(item.id==='t7'){
      assert.ok(result.plan.assistant.reply?.signals.includes('interest'))
      assert.ok(result.plan.assistant.reply?.signals.includes('proposal'))
    }
  }
  await owner.page.reload()
  await owner.page.locator('.g-brand b').filter({hasText:'Harbour Advisory'}).waitFor()
  await owner.page.locator('.g-composer textarea').waitFor()
  if((await owner.page.locator('.g-lang').innerText()).trim()==='EN'){
    await change(owner.page,()=>owner.page.locator('.g-lang').click())
    await owner.page.waitForFunction(()=>document.querySelector('.g-lang')?.textContent?.trim()==='中')
  }

  await owner.page.locator('.g-rail').getByRole('button',{name:/Brand health/}).click()
  const insight=owner.page.locator('.g-inline-work[data-work="insights"]')
  const effect=insight.locator('[data-knowledge-effectiveness]')
  await effect.waitFor()
  const summary=await effect.locator('[data-ke-summary]').innerText()
  assert.match(summary,/Active answers\s*3/)
  assert.match(summary,/Cited answers\s*2/)
  assert.match(summary,/Unused answers\s*1/)
  assert.match(summary,/Knowledge citations\s*4/)
  assert.match(summary,/Outcome-eligible answers\s*1/)
  assert.match(summary,/Certified answers\s*2/)
  assert.match(summary,/Approval-linked outreach\s*4/)
  assert.equal(await effect.getAttribute('data-evidence-basis'),'approval_certificates')
  assert.match(await effect.locator('[data-ke-disclaimer]').innerText(),
    /Citation counts are usage only.*immutable approval certificate/)

  const cited=effect.locator('[data-ke-answer="k-cited"]')
  await cited.waitFor()
  assert.equal(await cited.getAttribute('data-outcome-eligible'),'true')
  assert.match(await cited.innerText(),/Forecast offer/)
  assert.match(await cited.innerText(),/3 threads/)
  assert.match(await cited.innerText(),/3 approval certs/)
  assert.match(await cited.innerText(),/3 linked opportunities/)
  assert.match(await cited.innerText(),/3 approval-bound outreach/)
  assert.match(await cited.innerText(),/3 responses/)
  assert.match(await cited.innerText(),/1 won/)
  assert.match(await cited.innerText(),/1 meetings/)
  const sample=effect.locator('[data-ke-answer="k-sample"]')
  assert.equal(await sample.getAttribute('data-outcome-eligible'),'false')
  assert.match(await sample.innerText(),/1 approval certs/)
  assert.match(await sample.innerText(),/Outcome association hidden until 3 approval-linked opportunities and 3 approval-bound outreach/)
  assert.match(await sample.innerText(),/currently 1 \/ 1; 1 approval certs/)
  assert.match(await effect.locator('[data-ke-unused]').innerText(),/Unused proof/)

  const unsupported=effect.locator('[data-unanswered-category][data-role="general"][data-eligible="true"]')
  await unsupported.waitFor()
  assert.match(await unsupported.innerText(),/General/)
  assert.match(await unsupported.innerText(),/2 time/)
  const language=effect.locator('[data-unanswered-category][data-kind="language_unavailable"]')
  await language.waitFor()
  assert.match(await language.innerText(),/Services and deliverables/)
  assert.match(await language.innerText(),/繁體中文/)
  assert.match(await language.innerText(),/1 time/)
  assert.doesNotMatch(await effect.locator('[data-ke-unsupported]').innerText(),
    /warehouse support|on-site training|交付包括/)

  const proposalGap=effect.locator('[data-reply-gap="proposal"][data-eligible="true"]')
  await proposalGap.waitFor()
  assert.match(await proposalGap.innerText(),/proposal · 2 reply signal/)
  assert.match(await proposalGap.innerText(),/Proposal or email guidance/)
  const interestGap=effect.locator('[data-reply-gap="interest"][data-eligible="true"]')
  await interestGap.waitFor()
  assert.match(await interestGap.innerText(),/interest · 2 reply signal/)
  assert.equal(await effect.locator('[data-reply-gap="scope"]').count(),0)
  assert.match(await effect.locator('[data-ke-gaps]').innerText(),/proposal/)
  const text=await insight.innerText()
  assert.doesNotMatch(text,/PRIVATE BUYER REPLY TEXT|PRIVATE MEETING NOTE|PRIVATE DRAFT|We need a proposal|Contoso Retail|warehouse support|on-site training|交付包括/)
  await effect.screenshot({path:'test-results/phase23a-knowledge-effectiveness.png'})

  assert.deepEqual(failures,[])
  assert.deepEqual(outbound,[])
  console.log('Phase 23A knowledge effectiveness rendered usage, approval-bound sample-gated outcomes, category-only unanswered topics and buyer-reply gaps in simulation with zero external requests.')
}catch(error){
  console.error(failures,outbound)
  await owner?.page.screenshot({path:'test-results/phase23a-diagnostic.png'}).catch(()=>{})
  throw error
}finally{
  await browser.close()
}
