import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({headless:true,channel:'msedge'})
const failures=[]
const outbound=[]
const headers={'X-Pilot-Request':'1',Origin:origin.slice(0,-1)}
const team='Phase 21 trace team '+randomUUID().slice(0,8)

async function register(label){
  const context=await browser.newContext({viewport:{width:1440,height:1080},serviceWorkers:'block'})
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  const page=await context.newPage()
  page.setDefaultTimeout(24000)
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
  assert.ok(response.ok())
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
async function collabSave(page,panel){
  const [receipt]=await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/collaboration')&&response.request().method()==='PATCH'),
    panel.getByRole('button',{name:/Save review|儲存審閱設定/}).click(),
  ])
  assert.ok(receipt.ok(),await receipt.text())
  return receipt.json()
}
async function openReview(page,url){
  await page.goto(url)
  await page.reload()
  await page.getByRole('button',{name:/Open review|開啟審閱/}).click()
  const panel=page.locator('.g-inline-work[data-work="collaboration"]')
  await panel.locator('.bos-approval-note').waitFor()
  assert.equal(page.url(),url)
  return panel
}
async function approve(page,panel){
  await panel.locator('select').nth(1).selectOption('approved')
  const result=await collabSave(page,panel)
  return result
}
async function closePanel(page){
  const panel=page.locator('.g-inline-work')
  if(await panel.count()){
    await panel.locator('header').first().getByRole('button',{name:'Close',exact:true}).click()
    await panel.waitFor({state:'detached'})
  }
}
async function acceptTeam(owner,reviewer){
  const {token}=await post(owner.page,'workspaces/invitations',{alias:reviewer.name,role:'editor'})
  await post(reviewer.page,'workspaces/invitations/accept',{token})
}
async function openInbox(page){
  await page.locator('.g-rail').getByRole('button',{name:/Action inbox|工作收件匣/}).click()
  const work=page.locator('.g-inline-work[data-work="reviews"]')
  const inbox=work.locator('[data-action-inbox]')
  await inbox.waitFor()
  return {work,inbox}
}

let owner
try{
  owner=await register('owner')
  const first=await register('reviewer-one')
  const second=await register('reviewer-two')
  await post(owner.page,'workspaces',{name:team})
  await acceptTeam(owner,first)
  await acceptTeam(owner,second)
  await owner.page.reload()
  await owner.page.locator('.g-workspace').filter({hasText:team}).waitFor()
  if((await owner.page.locator('.g-lang').innerText()).trim()==='EN'){
    await change(owner.page,()=>owner.page.locator('.g-lang').click())
    await owner.page.waitForFunction(()=>document.querySelector('.g-lang')?.textContent?.trim()==='中')
  }
  await owner.page.locator('.g-project').click()
  const profile=owner.page.locator('.bos-pref-profile')
  await profile.getByLabel(/Approved claims/).fill('99% uptime')
  await profile.getByLabel(/Banned phrases/).fill('guarantee')
  await owner.page.locator('.bos-review-policy input').first().check()
  await owner.page.locator('.bos-review-policy input').last().check()
  await change(owner.page,()=>profile.locator('button[type=submit]').click())

  const composer=owner.page.locator('.g-composer textarea')
  await composer.fill('Draft an English introductory email to Longdan.')
  await composer.press('Enter')
  const body=owner.page.locator('.bo-gdraft-fields textarea')
  await body.waitFor()
  await saved(owner.page)
  const url=owner.page.url()
  const threadId=new URL(url).searchParams.get('c')
  assert.ok(threadId)
  const initial=await body.inputValue()
  await change(owner.page,()=>body.fill(initial+'\n\nWe guarantee 95% uptime.'))

  let panel=await openReview(owner.page,url)
  await panel.locator('[data-claim-ack] input:not([type="checkbox"])').fill('Reviewed sample wording.')
  await panel.locator('[data-claim-ack] input[type="checkbox"]').check()
  await panel.getByRole('button',{name:'Acknowledge issues',exact:true}).click()
  await panel.locator('[data-owner-override]').waitFor()
  await panel.locator('select').nth(1).selectOption('in_review')
  await collabSave(owner.page,panel)

  let panelFirst=await openReview(first.page,url)
  const pending=await approve(first.page,panelFirst)
  assert.ok(pending.approvalPending&&!pending.approvalValid)
  await panelFirst.locator('.bos-approval-note[data-next-action="awaiting_second_signature"]').waitFor()
  const inboxFirst=await openInbox(first.page)
  await inboxFirst.inbox.locator('[data-second-signature-pending="1"]').waitFor()
  assert.match(await inboxFirst.inbox.locator('[data-reviewer-workload]').innerText(),/awaiting second signature/)
  await inboxFirst.inbox.locator('[data-action-kind="review"]').first().waitFor()
  await closePanel(first.page)

  let panelSecond=await openReview(second.page,url)
  const approved=await approve(second.page,panelSecond)
  assert.equal(approved.approvalValid,true)
  assert.deepEqual(approved.approvalSignatures.map(item=>item.actorName),[first.name,second.name])
  const digest=approved.certificate.sha256
  await panelSecond.locator('.bos-approval-note[data-approved=true]').waitFor()
  await owner.page.reload()
  await owner.page.locator('.bo-gdraft').waitFor()
  await owner.page.waitForFunction(()=>{
    const button=[...document.querySelectorAll('.bo-gdraft button')]
      .find(node=>/^(Copy|複製)$/.test(node.textContent.trim()))
    return button&&!button.disabled
  })
  await owner.page.locator('.bo-gdraft').getByRole('button',{name:/^(Copy|複製)$/}).click()
  await owner.page.locator('.bo-gdraft').getByText(/Subject and message copied|已複製主旨同內文/).waitFor()
  assert.match(await owner.page.evaluate(()=>navigator.clipboard.readText()),/We guarantee 95% uptime/)

  const beforeOutreach=await snapshot(owner.page)
  const room=beforeOutreach.archive.rooms.find(item=>item.brand.id===beforeOutreach.archive.current)
  const working=room.threads.find(item=>item.id===threadId).working
  const dealId=randomUUID(),eventId=randomUUID()
  const now=new Date().toISOString()
  room.opportunities=[...(room.opportunities??[]),{
    id:dealId,buyerId:working.buyerId,brandId:room.brand.id,buyerVersion:working.buyerVersion??1,
    name:'Trace opportunity',events:[{id:eventId,kind:'update',date:now,stage:'identified',
      note:'Approved introduction ready for simulated outreach.',requirements:'',questions:'',
      action:'Record simulated outreach.',timing:'',gaps:['needs'],topics:[]}],
  }]
  room.buyerContacts=[...(room.buyerContacts??[]).filter(contact=>contact.buyerId!==working.buyerId),
    {buyerId:working.buyerId,buyerVersion:working.buyerVersion??1,
      email:'trace.buyer@example.test',date:now}]
  const injected=await owner.page.request.put(origin+'api/pilot/workspace',{headers,data:{
    actorId:beforeOutreach.actor.id,expected:beforeOutreach.revision,operation:randomUUID(),archive:beforeOutreach.archive,
  }})
  assert.ok(injected.ok(),await injected.text())

  panel=await openReview(owner.page,url)
  await panel.getByRole('button',{name:/Prepare send package|準備發送包裹/}).click()
  await panel.locator('.bos-sim-badge').waitFor()
  await change(owner.page,()=>panel.getByRole('button',{name:/Record as sent in simulation|記錄為已發送（模擬）/}).click())
  await panel.getByText(/Simulation outreach and a three-day follow-up|已建立模擬外聯紀錄/).waitFor()
  let traceBox=panel.locator('[data-approval-trace][data-trace-scope="thread"]')
  await traceBox.locator('[data-trace-trigger]').click()
  await traceBox.locator('[data-trace-approval]').waitFor()
  assert.equal(await traceBox.locator('[data-trace-approval]').getAttribute('data-trace-digest'),digest)
  const traceText=await traceBox.innerText()
  assert.match(traceText,new RegExp('Reviewed sample wording'))
  assert.match(traceText,new RegExp(first.name))
  assert.match(traceText,new RegExp(second.name))
  assert.match(traceText,/Banned phrase|禁用字眼/)
  assert.match(await traceBox.locator('[data-trace-summary="simulatedOutreach"]').innerText(),/1/)
  assert.equal(await traceBox.locator('[data-trace-event="approval"]').count(),1)
  assert.equal(await traceBox.locator('[data-trace-event="simulated_outreach"]').count(),1)
  await owner.page.screenshot({path:'test-results/phase21-approval-trace.png'})

  const afterOutreach=await snapshot(owner.page)
  const roomAfter=afterOutreach.archive.rooms.find(item=>item.brand.id===afterOutreach.archive.current)
  const simulation=roomAfter.followups.find(record=>record.simulation&&record.approvalDigest===digest)
  assert.ok(simulation)
  const deal=roomAfter.opportunities.find(item=>item.id===dealId)
  const outcomeEventId=randomUUID()
  const outcomeTime=new Date(Date.now()+1500).toISOString()
  deal.events.push({id:outcomeEventId,kind:'update',date:outcomeTime,stage:'sample',
    note:'Sample requested after simulated outreach.',requirements:'',questions:'',
    action:'Follow up on sample feedback.',timing:'',gaps:['needs'],topics:['samples']})
  roomAfter.followups.push({id:randomUUID(),dealId,eventId,status:'done',result:'sample_requested',
    channel:'email',replyToOutreachId:simulation.id,outcomeReason:'timing',stage:'sample',
    dueDate:simulation.dueDate,date:new Date(Date.now()+2500).toISOString()})
  roomAfter.buyerNotes=[...(roomAfter.buyerNotes??[]).filter(note=>note.buyerId!==working.buyerId),{
    brandId:roomAfter.brand.id,buyerId:working.buyerId,buyerVersion:working.buyerVersion??1,
    topics:['samples'],detail:'Sample feedback review.',action:'Follow up',timing:'',
    date:new Date(Date.now()+86400000).toISOString().slice(0,10),done:true}]
  const seeded=await owner.page.request.put(origin+'api/pilot/workspace',{headers,data:{
    actorId:afterOutreach.actor.id,expected:afterOutreach.revision,operation:randomUUID(),archive:afterOutreach.archive,
  }})
  assert.ok(seeded.ok(),await seeded.text())
  panel=await openReview(owner.page,url)
  traceBox=panel.locator('[data-approval-trace][data-trace-scope="thread"]')
  await traceBox.locator('[data-trace-trigger]').click()
  await traceBox.locator('[data-trace-approval]').waitFor()
  await traceBox.locator('[data-trace-event="outcome"]').waitFor()
  await traceBox.locator('[data-trace-event="meeting"]').waitFor()
  await traceBox.locator('[data-trace-event="opportunity_stage"]').waitFor()
  assert.match(await traceBox.locator('[data-trace-summary="outcomesLogged"]').innerText(),/1/)
  assert.match(await traceBox.locator('[data-trace-summary="meetingsCaptured"]').innerText(),/1/)
  assert.match(await traceBox.locator('.bos-trace-deals').innerText(),/Trace opportunity/)
  assert.equal(await traceBox.locator('[data-trace-event="simulated_outreach"]').count(),1)
  await closePanel(owner.page)

  const inbox=await openInbox(owner.page)
  await inbox.inbox.locator('.ai-filters [role="group"] button').filter({hasText:'Closed'}).click()
  const closedReview=inbox.inbox.locator(`[data-action-kind="review"][data-thread-id="${threadId}"]`)
  await closedReview.waitFor()
  await closedReview.locator('[data-trace-trigger]').click()
  await closedReview.locator('[data-trace-approval]').waitFor()
  assert.equal(await closedReview.locator('[data-trace-approval]').getAttribute('data-trace-digest'),digest)
  await inbox.inbox.locator('[data-rule-tuning]').waitFor()
  await inbox.inbox.locator('[data-tune-rule="banned_phrase"]').waitFor()
  assert.match(await inbox.inbox.locator('[data-rule-tuning]').innerText(),/Suggestions only|只屬建議/)
  const rulesSuggestion=inbox.inbox.locator('[data-tuning-kind="rules"]')
  await rulesSuggestion.waitFor()
  await inbox.inbox.locator('[data-reviewer-workload]').waitFor()
  await owner.page.setViewportSize({width:390,height:844})
  assert.ok(await inbox.inbox.evaluate(node=>node.scrollWidth<=node.clientWidth+2))
  await owner.page.setViewportSize({width:1440,height:1080})
  await closePanel(owner.page)

  await owner.page.locator('.g-new').click()
  const opportunityComposer=owner.page.locator('.g-composer textarea')
  await opportunityComposer.waitFor()
  await opportunityComposer.fill('Show opportunities for Longdan')
  await opportunityComposer.press('Enter')
  await owner.page.locator('.g-planning').waitFor({state:'detached'})
  const card=owner.page.locator('.gd-card')
  await card.waitFor()
  await card.locator('button').filter({hasText:'Trace opportunity'}).click()
  const dealTrace=card.locator('[data-approval-trace][data-trace-scope="opportunity"]')
  await dealTrace.locator('[data-trace-trigger]').click()
  await dealTrace.locator('[data-trace-approval]').waitFor()
  assert.match(await dealTrace.locator('[data-trace-approval]').innerText(),/Trace opportunity|Approved|Reference/)
  assert.ok(await dealTrace.locator('[data-trace-event="simulated_outreach"]').count()>=1)
  assert.ok(await dealTrace.locator('[data-trace-event="outcome"]').count()>=1)
  await owner.page.screenshot({path:'test-results/phase21-opportunity-trace.png'})

  assert.deepEqual(failures,[])
  assert.deepEqual(outbound,[])
  console.log('Approval-to-outcome trace in review, closed action inbox and opportunity card passed with rule tuning and workload signals. Zero external browser requests.')
}catch(error){
  console.error(failures)
  await owner?.page.screenshot({path:'test-results/phase21-diagnostic.png'}).catch(()=>{})
  throw error
}finally{
  await browser.close()
}
