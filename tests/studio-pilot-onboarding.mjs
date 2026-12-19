import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({
  headless:true,executablePath:'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
})
const context=await browser.newContext({viewport:{width:1440,height:1000}})
const page=await context.newPage()
const errors=[]
page.setDefaultTimeout(20000)
page.on('pageerror',error=>errors.push(error.name))
page.on('response',response=>{
  if(response.status()>=400&&!(response.status()===401&&response.url()===origin+'api/pilot/workspace')){
    errors.push([new URL(response.url()).pathname,response.status()])
  }
})
await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort())
const forbidden=['Golden Resources','Thai rice','泰國香米','Longdan','Hoo Hing','TC-01']
function assertClean(text,where){
  for(const word of forbidden)assert.ok(!text.includes(word),`${where} leaked ${word}`)
}
try{
  await page.goto(origin)
  await page.locator('#pilot-name').waitFor()
  await page.getByRole('button',{name:/Create account|建立帳戶/}).click()
  await page.locator('#pilot-name').fill('qa-'+randomUUID().slice(0,12))
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await page.locator('.g-composer textarea').waitFor()
  if((await page.locator('.g-lang').innerText()).trim()==='EN')await page.locator('.g-lang').click()
  await page.locator('.bos-onboard-card').waitFor()
  assertClean(await page.locator('body').innerText(),'new clean workspace')
  assert.equal(await page.locator('.g-landscape').count(),0)

  await page.locator('[data-onboarding-cta="profile"]').click()
  let panel=page.locator('.g-inline-work[data-work="onboarding"]')
  await panel.waitFor()
  await panel.getByLabel('Paste brand brief').fill([
    'Brand name: Northstar Advisory',
    'Products: Forecast model and operating cadence',
    'Markets: United Kingdom',
    'Positioning: Advisory for growing B2B teams',
    'Buyer criteria: COO and finance leaders in mid-market B2B teams',
    'Tone: Clear and practical',
    'Approved claims: Weekly operating cadence',
    'Glossary: Operating cadence = 營運節奏',
  ].join('\n'))
  assert.equal(await panel.getByLabel('Brand name').inputValue(),'My brand')
  await panel.getByRole('button',{name:'Review suggestions'}).click()
  await panel.locator('[data-brief-suggestions]').waitFor()
  assert.equal(await panel.getByLabel('Brand name').inputValue(),'My brand')
  await panel.locator('[data-profile-suggestion="name"]').getByRole('button',{name:'Accept',exact:true}).click()
  assert.equal(await panel.getByLabel('Brand name').inputValue(),'Northstar Advisory')
  await panel.locator('[data-profile-suggestion="glossary"]').getByRole('button',{name:'Skip',exact:true}).click()
  await panel.getByRole('button',{name:'Accept all'}).click()
  assert.equal(await panel.getByLabel('Brand name').inputValue(),'Northstar Advisory')
  assert.equal(await panel.getByLabel('Products or services').inputValue(),'Forecast model and operating cadence')
  assert.equal(await panel.getByLabel('Glossary').inputValue(),'')
  await panel.getByLabel('Follow-up playbook').selectOption('partnership')
  await panel.getByLabel('Default email language').selectOption('en')
  const savedProfile=page.waitForResponse(response=>response.url().endsWith('/api/pilot/workspace')&&response.request().method()==='PUT')
  await panel.getByRole('button',{name:'Confirm brand profile'}).click()
  assert.ok((await savedProfile).ok())
  await panel.locator('[data-step="profile"][data-done="true"]').waitFor()

  await panel.locator('input[type="file"]').setInputFiles({
    name:'northstar-brief.md',mimeType:'text/markdown',
    buffer:Buffer.from('# Deliverables\n\nDeliverables include a forecast model and weekly operating cadence.\n'),
  })
  await panel.getByText('northstar-brief.md',{exact:true}).waitFor()
  await panel.locator('[data-step="document"][data-done="true"]').waitFor()
  await panel.getByRole('button',{name:'Ask from my first file'}).click()
  await panel.waitFor({state:'detached'})
  const composer=page.locator('.g-composer textarea')
  assert.match(await composer.inputValue(),/northstar-brief\.md/)
  await composer.fill('What deliverables are included in the brief?')
  await composer.press('Enter')
  const answer=page.locator('.g-answer')
  await answer.getByRole('button',{name:/northstar-brief\.md.*Deliverables.*c1/}).waitFor()
  const answerText=await answer.innerText()
  assert.match(answerText,/forecast model and weekly operating cadence/)
  assertClean(answerText,'clean brand document answer')
  assert.ok(new URL(page.url()).searchParams.get('c'))

  await page.locator('.g-composer .g-tool').first().click()
  panel=page.locator('.g-inline-work[data-work="sources"]')
  await panel.waitFor()
  await panel.getByText(/Knowledge coverage|知識覆蓋/).waitFor()
  const roleSaved=page.waitForResponse(response=>{
    if(!response.url().endsWith('/api/pilot/workspace')||response.request().method()!=='PUT')return false
    const body=response.request().postDataJSON()
    return body?.archive?.rooms?.[0]?.documents?.[0]?.role==='offer'
  })
  await panel.getByLabel(/Document knowledge role|文件知識角色/).selectOption('offer')
  assert.ok((await roleSaved).ok())
  await panel.getByRole('button',{name:/^(Done|完成)$/}).click()
  await panel.waitFor({state:'detached'})
  const savedWorkspace=await (await page.request.get(origin+'api/pilot/workspace')).json()
  assert.equal(savedWorkspace.archive.rooms[0].documents[0].role,'offer')
  const brandId=savedWorkspace.archive.current
  const knowledge=await (await page.request.get(origin+'api/pilot/insights/'+encodeURIComponent(brandId))).json()
  assert.equal(knowledge.documents.roles.offer,1)
  assert.ok(knowledge.documents.recommendedRoles.includes('template'))

  await page.getByRole('button',{name:/Brand setup|品牌起步/}).click()
  panel=page.locator('.g-inline-work[data-work="onboarding"]')
  await panel.waitFor()
  assert.equal(await panel.getByLabel('Follow-up playbook').inputValue(),'partnership')
  await panel.locator('[data-step="source"][data-done="true"]').waitFor()
  await panel.getByLabel('Sample reply subject').waitFor()
  assert.match(await panel.getByLabel('Sample reply subject').inputValue(),/Forecast model and operating cadence/)
  assert.match(await panel.getByLabel('Sample reply body').inputValue(),/Northstar Advisory/)
  await panel.getByLabel('Sample reply subject').fill('Northstar Advisory · Forecast model and weekly operating cadence')
  await panel.getByLabel('Sample reply body').fill(
    (await panel.getByLabel('Sample reply body').inputValue())+'\n\nWe will confirm next steps after the discovery call.',
  )
  const savedSample=page.waitForResponse(response=>response.url().endsWith('/api/pilot/workspace')&&response.request().method()==='PUT')
  await panel.getByRole('button',{name:'Confirm and save sample reply'}).click()
  assert.ok((await savedSample).ok())
  await page.locator('.bo-gdraft').waitFor()
  assertClean(await page.locator('body').innerText(),'saved sample reply')

  let activation=await (await page.request.get(origin+'api/pilot/onboarding')).json()
  for(let attempt=0;attempt<25&&!activation.events.sample_reply_confirmed;attempt++){
    await page.waitForTimeout(150)
    activation=await (await page.request.get(origin+'api/pilot/onboarding')).json()
  }
  for(const event of ['signup','brand_confirmed','document_added','document_selected','first_sourced_answer','sample_reply_confirmed']){
    assert.ok(event in activation.events,event)
  }
  assert.ok(activation.firstValueAt&&activation.secondsToFirstValue!==null)
  await page.screenshot({path:'test-results/phase10a-saved-draft.png',fullPage:true})

  await page.getByRole('button',{name:/Brand setup|品牌起步/}).click()
  panel=page.locator('.g-inline-work[data-work="onboarding"]')
  await panel.waitFor()
  const demoLoaded=page.waitForResponse(response=>response.url().endsWith('/api/pilot/demo')&&response.request().method()==='GET')
  await panel.getByRole('button',{name:'Explore demo sandbox'}).click()
  assert.ok((await demoLoaded).ok())
  await page.locator('.bos-demo-banner').waitFor()
  await page.locator('.g-brand').filter({hasText:'Golden Resources'}).waitFor()
  assert.match(await page.locator('.bos-demo-banner').innerText(),/Demo sandbox|示範沙盒/)
  await page.screenshot({path:'test-results/phase10a-demo.png',fullPage:true})
  await page.locator('.bos-demo-banner').getByRole('button',{name:/Back to my brand|返回我嘅品牌/}).click()
  await page.locator('.g-brand').filter({hasText:'Northstar Advisory'}).waitFor()
  await page.locator('.bos-demo-banner').waitFor({state:'detached'})
  assertClean(await page.locator('body').innerText(),'returned clean workspace')
  await page.screenshot({path:'test-results/phase10a-owner.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('onboarding_browser_ok',JSON.stringify({clean:true,demoIsolated:true,profile:'Northstar Advisory',
    cited:true,sampleReply:true,activationEvents:Object.keys(activation.events).length,externalNetwork:false}))
}catch(error){
  console.log('onboarding_debug',errors,await page.locator('body').innerText().catch(()=>''))
  throw error
}finally{
  await context.close()
  await browser.close()
}
