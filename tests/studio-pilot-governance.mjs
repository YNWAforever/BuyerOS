import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({headless:true,executablePath:'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'})
const errors=[]
const team='Review QA '+randomUUID().slice(0,8)
const headers={'X-Pilot-Request':'1',Origin:origin.slice(0,-1)}
const reviewPanel='.g-inline-work[data-work="collaboration"]'

async function register(){
  const context=await browser.newContext({viewport:{width:1440,height:1050},acceptDownloads:true})
  await context.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort())
  const page=await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror',error=>errors.push(error.message))
  page.on('response',response=>{
    if(response.status()>=400&&response.status()!==401)errors.push([new URL(response.url()).pathname,response.status()])
  })
  const name='qa-'+randomUUID().slice(0,12)
  const response=await page.goto(origin)
  assert.equal(response.headers()['x-buyeros-pilot'],'3')
  await page.getByRole('button',{name:/Create account|建立帳戶/}).click()
  await page.locator('#pilot-name').fill(name)
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await page.locator('.g-composer textarea').waitFor()
  return {page,name}
}
async function post(page,path,data){
  const response=await page.request.post(origin+'api/pilot/'+path,{headers,data})
  assert.ok(response.ok(),path+' '+response.status())
  return response.json()
}
async function change(page,action){
  const saved=page.waitForResponse(response=>response.url().endsWith('/workspace')&&response.request().method()==='PUT')
  await action()
  assert.ok((await saved).ok())
  await page.locator('[data-sync="saved"]').waitFor({state:'attached'})
}
async function openReview(page,url){
  await page.goto(url)
  await page.reload()
  await page.getByRole('button',{name:/Open review|開啟審閱/}).click()
  const panel=page.locator(reviewPanel)
  await panel.locator('.bos-approval-note').waitFor()
  assert.equal(page.url(),url)
  return panel
}
async function approve(page,panel){
  await panel.locator('select').nth(1).selectOption('approved')
  const saved=page.waitForResponse(response=>response.url().endsWith('/collaboration')&&response.request().method()==='PATCH')
  await panel.getByRole('button',{name:/Save review|儲存審閱設定/}).click()
  const response=await saved
  assert.ok(response.ok())
  return response.json()
}
async function download(page,button){
  const queued=page.waitForEvent('download')
  await button.click()
  return JSON.parse(await readFile(await (await queued).path(),'utf8'))
}
function canonical(value){
  if(Array.isArray(value))return value.map(canonical)
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]))
  return value
}

try{
  const owner=await register()
  const first=await register()
  const second=await register()
  const page=owner.page
  await post(page,'workspaces',{name:team})
  for(const reviewer of [first,second]){
    const {token}=await post(page,'workspaces/invitations',{alias:reviewer.name,role:'editor'})
    await post(reviewer.page,'workspaces/invitations/accept',{token})
  }
  await page.reload()
  await page.locator('.g-workspace').filter({hasText:team}).waitFor()
  await page.locator('.g-project').click()
  await page.locator('.bos-review-policy input').first().check()
  await page.locator('.bos-review-policy input').last().check()
  await change(page,()=>page.locator('.bos-pref-profile button[type=submit]').click())
  const composer=page.locator('.g-composer textarea')
  await composer.fill('Draft an English introductory email to Longdan.')
  await composer.press('Enter')
  await page.locator('.bo-gdraft').waitFor()
  await page.locator('[data-sync="saved"]').waitFor({state:'attached'})
  const url=page.url()
  assert.ok(new URL(url).searchParams.get('c'))
  let panel=await openReview(page,url)
  assert.equal(await panel.locator('option[value=approved]:disabled').count(),1,await panel.locator('.bos-approval-note').innerText())
  panel=await openReview(first.page,url)
  const pending=await approve(first.page,panel)
  assert.ok(pending.approvalPending&&!pending.approvalValid)
  await panel.locator('option[value=approved]:disabled').waitFor({state:'attached'})
  panel=await openReview(second.page,url)
  const approved=await approve(second.page,panel)
  assert.ok(approved.approvalValid)
  assert.deepEqual(approved.approvalSignatures.map(item=>item.actorName),[first.name,second.name])
  await first.page.getByRole('button',{name:/Refresh review|重新載入審閱/}).click()
  await first.page.locator('.bos-approval-note[data-approved=true]').waitFor()
  const certificate=await download(second.page,panel.getByRole('button',{name:/Download approval certificate|下載審批紀錄/}))
  assert.equal(certificate.sha256,createHash('sha256').update(JSON.stringify(canonical(certificate.payload))).digest('hex'))
  assert.equal(certificate.payload.subjectHash,approved.subjectHash)
  const current=await (await page.request.get(origin+'api/pilot/workspace')).json()
  const room=current.archive.rooms[0]
  const working=room.threads.find(thread=>thread.id===new URL(url).searchParams.get('c')).working
  room.opportunities=[{id:randomUUID(),buyerId:working.buyerId,brandId:room.brand.id,
    buyerVersion:working.buyerVersion??1,name:'Simulation outreach opportunity',
    events:[{id:randomUUID(),kind:'update',date:new Date().toISOString(),stage:'identified',
      note:'Approved introduction ready for simulation.',requirements:'',questions:'',
      action:'Record the approved introduction in simulation.',timing:'',gaps:['needs'],topics:[]}]}]
  room.buyerContacts=[{buyerId:working.buyerId,buyerVersion:working.buyerVersion??1,email:'buyer@example.test',
    date:'2026-12-15T00:00:00.000Z'}]
  const injected=await page.request.put(origin+'api/pilot/workspace',{headers,data:{
    actorId:current.actor.id,expected:current.revision,operation:randomUUID(),archive:current.archive,
  }})
  assert.ok(injected.ok(),await injected.text())
  panel=await openReview(second.page,url)
  await panel.getByRole('button',{name:/Prepare send package|準備發送包裹/}).click()
  await panel.locator('.bos-sim-badge').waitFor()
  assert.match(await panel.locator('.bos-outreach-sim').innerText(),/Simulation|模擬/)
  assert.match(await panel.locator('.bos-outreach-sim').innerText(),/not sent|未寄出/)
  await panel.getByRole('button',{name:/Run dry-run delivery gateway|執行送達閘道乾跑/}).click()
  await panel.locator('.bos-delivery-dry[data-status=dry_run_accepted]').waitFor()
  assert.match(await panel.locator('.bos-delivery-dry').innerText(),/Dry-run accepted locally|乾跑本地接受/)
  assert.match(await panel.locator('.bos-delivery-dry').innerText(),/nothing sent|未有寄出/)
  const recorded=second.page.waitForResponse(response=>response.url().endsWith('/api/pilot/workspace')&&response.request().method()==='PUT')
  await panel.getByRole('button',{name:/Record as sent in simulation|記錄為已發送（模擬）/}).click()
  assert.ok((await recorded).ok())
  await panel.getByText(/Simulation outreach and a three-day follow-up|已建立模擬外聯紀錄/).waitFor()
  const afterOutreach=await (await page.request.get(origin+'api/pilot/workspace')).json()
  const simulation=afterOutreach.archive.rooms[0].followups.find(record=>record.simulation)
  assert.equal(simulation.result,'sent')
  assert.equal(simulation.approvalDigest,certificate.sha256)
  assert.equal(simulation.draftVersion,working.version)
  assert.equal(afterOutreach.archive.rooms[0].followups.filter(record=>record.status==='open').length,1)
  const phase11=await (await page.request.get(origin+'api/pilot/insights/'+encodeURIComponent(room.brand.id))).json()
  assert.equal(phase11.metrics.simulatedOutreach,1)
  await second.page.screenshot({path:'test-results/phase11a-outreach.png'})
  await page.reload()
  const body=page.locator('.bo-gdraft-fields textarea')
  const initial=await body.inputValue()
  await change(page,()=>body.fill(initial+'\n\nPlease confirm Tuesday.'))
  panel=await openReview(first.page,url)
  await panel.locator('.bos-review-diff ins').first().waitFor()
  assert.match(await panel.locator('.bos-review-diff').last().innerText(),/Please confirm Tuesday/)
  await panel.locator('.bos-review').scrollIntoViewIfNeeded()
  await panel.locator('.bos-review').screenshot({path:'test-results/phase10b-diff.png'})
  assert.equal(await panel.locator('.bos-approval-note').getAttribute('data-approved'),'false')
  await panel.getByLabel(/Attach comment to|留言位置/).selectOption('body')
  await panel.getByLabel(/Original text|原文（/).fill('Tuesday')
  await panel.getByLabel(/Suggested wording|建議字句/).fill('Wednesday')
  await panel.getByRole('textbox',{name:/^Comment$|^留言$/}).fill('Confirm the date with the buyer.')
  await panel.getByRole('button',{name:/Post comment|張貼留言/}).click()
  await panel.locator('.bos-suggestion').first().waitFor()
  await first.page.screenshot({path:'test-results/phase10b-review.png'})
  panel=await openReview(page,url)
  await panel.getByRole('button',{name:/Review suggestion|檢視建議/}).click()
  await panel.getByLabel(/Edit suggestion|修改建議/).fill('Thursday')
  await change(page,()=>panel.getByRole('button',{name:/Apply to draft|套用到草稿/}).click())
  await page.reload()
  assert.equal(await body.inputValue(),initial+'\n\nPlease confirm Thursday.')
  assert.equal(page.url(),url)
  assert.ok(await page.getByRole('button',{name:/^(Copy|複製)$/}).isDisabled())
  await page.locator('.g-workspace').click()
  const workspace=page.locator('.g-inline-work[data-work="team"]')
  const preferences=workspace.locator('.bos-notify')
  await preferences.locator('[data-mode=capture]').waitFor()
  await preferences.locator('.bos-notify-options input').last().uncheck()
  await preferences.locator('.bos-notify-save').click()
  await preferences.locator('.bos-notify-ok').waitFor()
  const prefs=await (await page.request.get(origin+'api/pilot/notifications/preferences')).json()
  assert.equal(prefs.email,false)
  assert.equal(prefs.digest,false)
  await workspace.getByLabel(/Action type|動作類型/).selectOption('thread.approved')
  const audit=await download(page,workspace.getByRole('button',{name:/Export filtered audit|匯出已篩選紀錄/}))
  assert.equal(audit.items.length,1)
  assert.equal(audit.items[0].metadata.sha256,certificate.sha256)
  await page.setViewportSize({width:390,height:844})
  await preferences.scrollIntoViewIfNeeded()
  assert.ok(await preferences.evaluate(element=>element.scrollWidth<=element.clientWidth+1))
  assert.ok(await page.locator('.g-top').evaluate(element=>element.scrollWidth<=element.clientWidth+1))
  await page.screenshot({path:'test-results/phase10b-notifications.png'})
  assert.deepEqual(errors,[])
  console.log('Edge verified three accounts, two signatures, certificate digest, grounded simulation outreach, wording diff, editable suggestion, reload, blocked copy, saved notification settings and filtered audit in the same chat.')
}finally{
  await browser.close()
}
