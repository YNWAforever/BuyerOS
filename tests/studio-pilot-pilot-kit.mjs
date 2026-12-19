import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({headless:true,executablePath:'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'})
const errors=[]
const team='Knowledge Pilot '+randomUUID().slice(0,6)
const headers={'X-Pilot-Request':'1',Origin:origin.slice(0,-1)}

async function register(){
  const context=await browser.newContext({viewport:{width:1440,height:1050}})
  await context.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort())
  const page=await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror',error=>errors.push(error.message))
  page.on('response',response=>{
    if(response.status()>=400&&response.status()!==401)errors.push([new URL(response.url()).pathname,response.status()])
  })
  const name='qa-'+randomUUID().slice(0,12)
  await page.goto(origin)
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
async function change(page,action){
  const saved=page.waitForResponse(response=>response.url().endsWith('/workspace')&&response.request().method()==='PUT')
  await action()
  assert.ok((await saved).ok())
  await page.locator('[data-sync="saved"]').waitFor({state:'attached'})
}
async function openSources(page){
  await page.locator('.g-composer .g-tool').first().click()
  const panel=page.locator('.g-inline-work[data-work="sources"]')
  await panel.waitFor()
  await panel.locator('.bos-knowledge-library').waitFor()
  return panel.locator('.bos-knowledge-library')
}
async function download(page,button){
  const queued=page.waitForEvent('download')
  await button.click()
  return JSON.parse(await readFile(await (await queued).path(),'utf8'))
}

try{
  const owner=await register()
  const reviewer=await register()
  await post(owner.page,'workspaces',{name:team})
  const {token}=await post(owner.page,'workspaces/invitations',{alias:reviewer.name,role:'editor'})
  await post(reviewer.page,'workspaces/invitations/accept',{token})
  await owner.page.reload()
  await owner.page.locator('.g-workspace').filter({hasText:team}).waitFor()
  await owner.page.locator('.g-project').click()
  await owner.page.locator('.bos-review-policy input').first().check()
  await change(owner.page,()=>owner.page.locator('.bos-pref-profile button[type=submit]').click())

  let library=await openSources(owner.page)
  await library.getByRole('button',{name:/Add knowledge answer|新增知識答案/}).click()
  const form=library.locator('.bos-knowledge-form')
  await form.locator('select').first().selectOption('objection')
  await form.getByLabel(/Title|標題/).fill('Pricing concern')
  await form.getByLabel(/Answer body|答案內容/).fill('Offer a scoped discovery call before discussing fees.')
  await form.getByLabel(/Owner|負責人/).fill('QA Owner')
  await form.getByLabel(/Next review date|下次覆核日期/).fill('2026-12-31')
  await form.getByLabel(/Sensitive claim|敏感聲明/).check()
  const createdSaved=owner.page.waitForResponse(response=>response.url().endsWith('/workspace')&&response.request().method()==='PUT')
  await form.getByRole('button',{name:/Submit for review|提交審閱/}).click()
  assert.ok((await createdSaved).ok())
  await owner.page.locator('[data-sync="saved"]').waitFor({state:'attached'})
  const created=library.locator('li').filter({hasText:'Pricing concern'})
  await created.waitFor()
  assert.match(await created.innerText(),/In review|待審閱/)
  assert.equal(await created.getByRole('button',{name:/^(Approve|批准)$/}).isDisabled(),true)
  assert.match(await created.innerText(),/different teammate|另一位同事/)

  await reviewer.page.reload()
  await reviewer.page.locator('.g-composer textarea').waitFor()
  await reviewer.page.locator('.g-workspace').filter({hasText:team}).waitFor()
  library=await openSources(reviewer.page)
  const pending=library.locator('li').filter({hasText:'Pricing concern'})
  if(await pending.count()===0)throw new Error('Reviewer library missing entry: '+await library.innerText())
  await pending.waitFor()
  const approved=reviewer.page.waitForResponse(response=>response.url().endsWith('/workspace')&&response.request().method()==='PUT')
  await pending.getByRole('button',{name:/^(Approve|批准)$/}).click()
  assert.ok((await approved).ok())
  await library.locator('li').filter({hasText:'Pricing concern'}).getByText(/Approved|已批准/).first().waitFor()

  await owner.page.reload()
  await owner.page.locator('.g-composer textarea').waitFor()
  library=await openSources(owner.page)
  await library.locator('li').filter({hasText:'Pricing concern'}).getByText(/Approved|已批准/).first().waitFor()
  assert.match(await library.innerText(),/Offer a scoped discovery call before discussing fees/)

  await owner.page.locator('.g-workspace').click()
  let workspace=owner.page.locator('.g-inline-work[data-work="team"]')
  const ownerFeedback=workspace.locator('section').filter({hasText:/Pilot feedback|試用意見/}).first()
  await ownerFeedback.waitFor()
  await ownerFeedback.getByLabel(/Feedback task|意見任務/).selectOption('knowledge')
  await ownerFeedback.getByLabel(/Confidence|信心程度/).selectOption('5')
  await ownerFeedback.getByLabel(/Friction or suggestion|困難或建議/).fill('Second approver rule was clear.')
  await ownerFeedback.getByRole('button',{name:/Save pilot feedback|儲存試用意見/}).click()
  await ownerFeedback.getByText(/Pilot feedback saved|已儲存試用意見/).waitFor()

  await reviewer.page.locator('.g-workspace').click()
  workspace=reviewer.page.locator('.g-inline-work[data-work="team"]')
  const reviewerFeedback=workspace.locator('section').filter({hasText:/Pilot feedback|試用意見/}).first()
  await reviewerFeedback.getByLabel(/Feedback task|意見任務/).selectOption('knowledge')
  await reviewerFeedback.getByLabel(/Confidence|信心程度/).selectOption('4')
  await reviewerFeedback.getByLabel(/Friction or suggestion|困難或建議/).fill('Approval step was easy to find.')
  await reviewerFeedback.getByRole('button',{name:/Save pilot feedback|儲存試用意見/}).click()
  await reviewerFeedback.getByText(/Pilot feedback saved|已儲存試用意見/).waitFor()

  await owner.page.reload()
  await owner.page.locator('.g-workspace').click()
  workspace=owner.page.locator('.g-inline-work[data-work="team"]')
  const summary=workspace.locator('details').filter({hasText:/Team feedback summary|團隊意見摘要/}).first()
  await summary.locator('summary').click()
  assert.match(await summary.innerText(),/2 responses|2 個回應/)
  assert.match(await summary.innerText(),/4\.5\/5/)
  assert.match(await summary.innerText(),/Second approver rule was clear/)
  const exported=await download(owner.page,summary.getByRole('button',{name:/Export feedback JSON|匯出意見 JSON/}))
  assert.equal(exported.format,'studio-pilot-feedback-v1')
  assert.equal(exported.tasks[0].responses,2)
  assert.equal(exported.comments.length,2)
  await owner.page.screenshot({path:'test-results/phase13c-pilot-feedback.png'})
  assert.deepEqual(errors,[])
  console.log('pilot_kit_browser_ok',JSON.stringify({secondApprover:true,knowledgeApproved:true,feedbackOwnerSummary:true,
    feedbackResponses:2,averageConfidence:4.5,externalNetwork:false}))
}finally{
  await browser.close()
}
