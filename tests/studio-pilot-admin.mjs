import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({
  headless:true,executablePath:'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
})
const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
const page=await context.newPage()
const alias='qa-'+randomUUID().slice(0,12)
const team='Studio QA '+randomUUID().slice(0,8)
const passphrase=randomUUID()
const replacement=randomUUID()
const errors=[]
page.setDefaultTimeout(15000)
page.on('pageerror',error=>errors.push(error.name))
page.on('response',response=>{
  if(response.status()>=400&&!(response.status()===401&&response.url()===origin+'api/pilot/workspace')){
    errors.push([new URL(response.url()).pathname,response.status()])
  }
})
await context.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort())
const panel=page.locator('.g-inline-work[data-work="team"]')
const admin=panel.locator('.bos-admin')
async function openTeam(){
  await page.locator('.g-workspace').click()
  await panel.waitFor()
}
async function credentials(secret){
  await page.locator('#pilot-name').fill(alias)
  await page.locator('#pilot-passphrase').fill(secret)
  await page.locator('form .pilot-primary').click()
}

try{
  const response=await page.goto(origin)
  assert.equal(response.headers()['x-buyeros-pilot'],'3')
  await page.getByRole('button',{name:/Create account|建立帳戶/}).click()
  await credentials(passphrase)
  await openTeam()
  await panel.locator('summary').filter({hasText:/Account recovery|帳戶復原/}).click()
  await panel.locator('input[name="passphrase"]').fill(passphrase)
  await panel.getByRole('button',{name:/Generate recovery code|產生復原碼/}).click()
  const recovery=await panel.locator('details input[readonly]').inputValue()
  assert.ok(recovery.length>=32)
  await panel.getByLabel(/New workspace name|新工作區名稱/).fill(team)
  await panel.getByRole('button',{name:/Create workspace|建立工作區/}).click()
  await page.locator('.g-workspace').filter({hasText:team}).waitFor()
  await openTeam()
  await panel.getByLabel(/Invite account|受邀帳戶/).fill('qa-admin-invite@example.test')
  await panel.getByRole('button',{name:/Create invite code|建立邀請碼/}).click()
  await panel.getByText('qa-admin-invite@example.test',{exact:true}).waitFor()
  await panel.getByText(/Captured locally|本機擷取/).first().waitFor()
  await panel.getByRole('button',{name:/Revoke invite|撤銷邀請/}).click()
  await panel.getByText(/Revoked|已撤銷/).first().waitFor()
  const auditAction=panel.getByLabel(/Action type|動作類型/)
  await auditAction.selectOption('invitation')
  await auditAction.locator('xpath=ancestor::form').getByRole('button',{name:/Filter|篩選/}).click()
  const auditSection=auditAction.locator('xpath=ancestor::section[1]')
  await auditSection.getByText('invitation.created',{exact:false}).first().waitFor()
  const filteredAudit=await auditSection.innerText()
  assert.match(filteredAudit,/invitation\.created/)
  assert.match(filteredAudit,/invitation\.revoked/)
  assert.ok(!filteredAudit.includes('workspace.created'))
  const devices=panel.locator('details').filter({hasText:/Active devices|登入裝置/}).last()
  await devices.locator('summary').click()
  await devices.getByText(/This device|此裝置/).first().waitFor()
  await devices.getByText(/Currently in use|目前使用中/).waitFor()
  await admin.locator('[data-state="ok"]').filter({hasText:/Healthy|正常/}).waitFor()
  assert.match(await admin.innerText(),/1 \/ 5/)
  assert.match(await admin.innerText(),/\$0\.00/)
  const status=await (await page.request.get(origin+'api/pilot/admin')).json()
  assert.equal(status.paidFallback,false)
  assert.equal(status.monthlyAiBudgetUsd,0)
  assert.equal(status.workerHealthy,true)
  await page.screenshot({path:'test-results/phase9a-owner.png',fullPage:true})
  const download=page.waitForEvent('download')
  await admin.getByRole('button',{name:/Export JSON|匯出 JSON/}).click()
  const file=await download
  const stream=await file.createReadStream()
  const bytes=[]
  for await(const chunk of stream)bytes.push(chunk)
  const data=JSON.parse(Buffer.concat(bytes).toString())
  assert.equal(data.workspaceId,status.workspaceId)
  assert.equal(data.name,team)
  assert.ok(!JSON.stringify(data).includes(recovery))
  page.once('dialog',dialog=>dialog.accept())
  await admin.getByRole('button',{name:/Clear expired records|清理過期紀錄/}).click()
  await admin.getByText(/Records cleared|已清除紀錄/).waitFor()
  await page.setViewportSize({width:390,height:844})
  await admin.scrollIntoViewIfNeeded()
  assert.ok(await admin.evaluate(element=>element.scrollWidth<=element.clientWidth+1))
  await page.screenshot({path:'test-results/phase9a-mobile.png'})
  await admin.locator('button.bos-admin-danger').first().click()
  const dialog=page.getByRole('dialog')
  const confirm=dialog.locator('button[type="submit"]')
  await dialog.locator('input').fill(team+'x')
  assert.ok(await confirm.isDisabled())
  await dialog.locator('input').fill(team)
  const deleted=page.waitForResponse(result=>result.url().endsWith('/admin/delete'))
  await confirm.click()
  assert.ok((await deleted).ok())
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({width:1440,height:1000})
  await page.locator('.g-workspace').filter({hasNotText:team}).waitFor()
  assert.equal((await (await page.request.get(origin+'api/pilot/workspace')).json()).workspaceId,null)
  await page.getByRole('button',{name:/Sign out|登出/}).first().click()
  await page.getByRole('button',{name:/Use a recovery code|使用復原碼/}).click()
  await page.locator('#pilot-code').fill(recovery)
  await credentials(replacement)
  await page.getByText(/Passphrase reset|已重設/).waitFor()
  await credentials(replacement)
  await page.locator('.g-composer textarea').waitFor()
  assert.deepEqual(errors,[])
  console.log('admin_browser_ok',JSON.stringify({teamId:status.workspaceId,seats:status.seats,
    healthy:status.workerHealthy,paidFallback:status.paidFallback,exported:true,retention:true,
    confirmedDeletion:true,personalAccountKept:true,recovery:true,inviteStatus:true,inviteRevoked:true,
    auditFilters:true,sessions:true,mobile:true}))
}finally{
  await context.close()
  await browser.close()
}
