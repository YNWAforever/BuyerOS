import assert from 'node:assert/strict'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
const issuer='http://127.0.0.1:55225/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({
  headless:true,executablePath:'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
})
const contexts=[await browser.newContext({viewport:{width:1440,height:1000}}),
  await browser.newContext({viewport:{width:1440,height:1000}})]
const pages=[]
for(const context of contexts)pages.push(await context.newPage())
const errors=[]
for(const [index,page] of pages.entries()){
  page.on('pageerror',error=>errors.push(error.name))
  await page.route('**/*',route=>{
    const url=route.request().url()
    return url.startsWith(origin)||url.startsWith(issuer)?route.continue():route.abort()
  })
}
async function hostedSignIn(page,user){
  await page.goto(origin)
  assert.equal(await page.locator('#pilot-name').count(),0)
  await page.getByRole('button',{name:/Continue with\s+QA SSO|繼續使用\s+QA SSO/}).click()
  await page.waitForURL(url=>url.origin===new URL(issuer).origin)
  await page.getByRole('button',{name:new RegExp('Continue as '+user)}).click()
  await page.locator('.g-composer textarea').waitFor()
  await page.locator('.g-workspace').waitFor()
}
async function openTeam(page){
  await page.locator('.g-workspace').click()
  const panel=page.locator('.g-inline-work[data-work="team"]')
  await panel.waitFor()
  return panel
}
try{
  const [owner,colleague]=pages
  await hostedSignIn(owner,'QA Owner')
  const ownerMe=await (await owner.request.get(origin+'api/pilot/workspace')).json()
  assert.equal(ownerMe.actor.name,'qa-owner')
  assert.equal(ownerMe.workspaceName,'Personal workspace')
  let panel=await openTeam(owner)
  await panel.getByLabel(/New workspace name|新工作區名稱/).fill('Hosted QA Team')
  await panel.getByRole('button',{name:/Create workspace|建立工作區/}).click()
  await owner.locator('.g-workspace').filter({hasText:'Hosted QA Team'}).waitFor()
  await owner.waitForLoadState('domcontentloaded')
  panel=await openTeam(owner)
  await panel.getByLabel(/Invite account|受邀帳戶/).fill('qa-colleague@example.test')
  await panel.getByRole('button',{name:/Create invite code|建立邀請碼/}).click()
  await panel.getByText('qa-colleague@example.test',{exact:true}).waitFor()
  await panel.getByText(/Captured locally|本機擷取/).first().waitFor()
  const token=await panel.locator('.g-inform input').inputValue()
  assert.ok(token.length>20)
  await owner.screenshot({path:'test-results/phase9b-hosted-owner.png',fullPage:true})

  await hostedSignIn(colleague,'QA Colleague')
  const colleagueMe=await (await colleague.request.get(origin+'api/pilot/workspace')).json()
  assert.equal(colleagueMe.actor.name,'qa-colleague')
  let memberPanel=await openTeam(colleague)
  await memberPanel.locator('input[maxlength="160"]').fill(token)
  const accepted=colleague.waitForResponse(response=>response.url().endsWith('/workspaces/invitations/accept')&&response.request().method()==='POST')
  const reloaded=colleague.waitForResponse(response=>response.url().endsWith('/api/pilot/workspace')&&response.request().method()==='GET')
  await memberPanel.getByRole('button',{name:/Join workspace|加入工作區/}).click()
  assert.ok((await accepted).ok())
  const joinedState=await (await reloaded).json()
  assert.equal(joinedState.workspaceName,'Hosted QA Team')
  await colleague.locator('.g-composer textarea').waitFor()
  memberPanel=await openTeam(colleague)
  await memberPanel.getByText('Hosted QA Team',{exact:true}).first().waitFor()
  assert.equal((await (await colleague.request.get(origin+'api/pilot/workspace')).json()).workspaceName,'Hosted QA Team')

  await owner.reload()
  await owner.locator('.g-composer textarea').waitFor()
  panel=await openTeam(owner)
  const row=panel.locator('li').filter({hasText:'qa-colleague'}).first()
  await row.getByRole('button',{name:/Disable|停用/}).click()
  await row.getByText(/Inactive|已停用/).waitFor()
  await colleague.reload()
  await colleague.locator('.g-composer textarea').waitFor()
  memberPanel=await openTeam(colleague)
  await memberPanel.getByText('Personal workspace',{exact:true}).first().waitFor()
  const after=await (await colleague.request.get(origin+'api/pilot/workspace')).json()
  assert.equal(after.workspaceId,null)
  await colleague.screenshot({path:'test-results/phase9b-hosted-revoked.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('hosted_browser_ok',JSON.stringify({provider:'QA SSO',owner:'qa-owner',colleague:'qa-colleague',
    invitationCaptured:true,joined:true,disabledAccessRemoved:true,externalNetwork:false}))
}finally{
  for(const context of contexts)await context.close()
  await browser.close()
}
