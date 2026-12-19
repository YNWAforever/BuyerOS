import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({headless:true,channel:'msedge'})
const failures=[]
const outbound=[]
const headers={'X-Pilot-Request':'1',Origin:origin.slice(0,-1)}
const TARGET_BRAND='brand-2201-0002'
const EN_ID='knowledge-harbour-en'
const EN_TITLE='Harbour deliverables'
const ZH_TITLE='Harbour 交付內容'
const EN_BODY='Deliverables include a forecast model and weekly operating cadence.'
const ZH_BODY='交付包括預測模型同每週營運節奏。'
const UPDATED_EN='Updated deliverables include a forecasting dashboard and weekly operating review.'
const UPDATED_ZH='更新後交付包括預測儀表板同每週營運檢討。'
const EN_QUESTION='What deliverables are included in the brief?'
const ZH_QUESTION='交付包括啲咩？'
const team='Phase 22C language team '+randomUUID().slice(0,8)

async function register(label){
  const context=await browser.newContext({viewport:{width:1440,height:1080},serviceWorkers:'block',locale:'en-US'})
  const page=await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('pageerror',error=>failures.push([label,error.message]))
  page.on('response',async response=>{
    if(response.status()>=400&&response.status()!==401){
      const body=await response.text().catch(()=>'')
      failures.push([label,response.status(),response.request().method(),
        new URL(response.url()).pathname,body.slice(0,300)])
    }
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

async function sendMessage(page,text){
  const receipt=page.waitForResponse(response=>response.url().endsWith('/workspace')&&response.request().method()==='PUT',{timeout:30000})
  const composer=page.locator('.g-composer textarea')
  await composer.fill(text)
  await composer.press('Enter')
  const response=await receipt
  assert.ok(response.ok(),await response.text())
  await page.locator('.g-planning').waitFor({state:'detached'})
  await saved(page)
}

async function setLanguage(page,desired){
  const label=(await page.locator('.g-lang').innerText()).trim()
  const isEnglish=label==='中'
  if((desired==='en')!==isEnglish)await change(page,()=>page.locator('.g-lang').click())
  await page.waitForFunction(want=>{
    const current=document.querySelector('.g-lang')?.textContent?.trim()
    return want==='en'?current==='中':current==='EN'
  },desired)
}

async function closePanel(page){
  const panel=page.locator('.g-inline-work')
  if(await panel.count()){
    await page.locator('.g-inline-work > header').getByRole('button',{name:/Close|關閉/}).click()
    await panel.waitFor({state:'detached'})
  }
}

async function openSources(page){
  await page.locator('.g-composer').getByRole('button',{name:/Sources|資料來源/}).click()
  const panel=page.locator('.g-inline-work[data-work="sources"]')
  await panel.waitFor()
  return panel
}

function targetRoom(archive){
  return archive.rooms.find(item=>item.brand.id===TARGET_BRAND)
}

function entryById(archive,id){
  return targetRoom(archive).knowledgeEntries.find(item=>item.id===id)
}

let owner
try{
  owner=await register('owner')
  await post(owner.page,'workspaces',{name:team})
  const current=await snapshot(owner.page)
  const actorId=current.actor.id
  const now=new Date().toISOString()
  const brand={
    id:TARGET_BRAND,name:'Harbour Advisory',project:'Singapore · Advisory',market:'Singapore',
    product:'Revenue operations advisory',positioning:'Revenue operations advisory for B2B revenue teams',
    criteria:'B2B sales and revenue leaders',tone:'Direct and practical',exclusions:'',
    playbook:'services',signature:'Harbour Advisory Team',defaultLanguage:'en',
    bannedPhrases:'',approvedClaims:'',approvalPolicy:'author_allowed',
    requireSecondApproval:false,aiModel:'mimo-v2.6-flash',aiBudgetUsd:0,
  }
  const english={
    id:EN_ID,role:'offer',title:EN_TITLE,body:EN_BODY,sensitive:false,status:'approved',version:1,
    authorId:actorId,approvedBy:actorId,approvedAt:now,reviewBy:'2099-01-01',
  }
  await putWorkspace(owner.page,actorId,current.revision,{
    version:1,current:TARGET_BRAND,lang:'en',
    rooms:[{brand,enabled:true,memories:[],threads:[],drafts:[],saved:[],manual:[],documents:[],
      opportunities:[],knowledgeEntries:[english]}],
  })

  await owner.page.reload()
  await owner.page.locator('.g-brand b').filter({hasText:'Harbour Advisory'}).waitFor()
  await owner.page.locator('.g-composer textarea').waitFor()
  await setLanguage(owner.page,'en')

  await sendMessage(owner.page,EN_QUESTION)
  await owner.page.waitForFunction(()=>new URL(location.href).searchParams.has('c'))
  const threadId=new URL(owner.page.url()).searchParams.get('c')
  assert.ok(threadId)
  const firstAnswer=owner.page.locator('.g-answer [data-evidence-answer]')
  await firstAnswer.waitFor()
  assert.match(await firstAnswer.innerText(),/forecast model/i)
  const baseline=await snapshot(owner.page)
  assert.equal(targetRoom(baseline.archive).threads.find(item=>item.id===threadId)
    .plan.assistant.document.citations[0].docVersion,1)

  let sources=await openSources(owner.page)
  let library=sources.locator('.bos-knowledge-library')
  let enItem=library.locator('li[data-status="approved"]').filter({hasText:EN_TITLE}).first()
  await enItem.waitFor()
  await change(owner.page,()=>enItem.locator('[data-add-variant]').click())
  const linked=await snapshot(owner.page)
  const linkedEn=entryById(linked.archive,EN_ID)
  const linkedZh=targetRoom(linked.archive).knowledgeEntries.find(item=>item.language==='zh')
  assert.ok(linkedZh)
  assert.equal(linkedEn.language,'en')
  assert.equal(linkedEn.approvedBy,actorId)
  assert.equal(linkedEn.status,'approved')
  assert.equal(linkedZh.status,'draft')
  assert.equal(linkedZh.language,'zh')
  assert.equal(linkedZh.variantGroupId,linkedEn.variantGroupId)
  assert.equal(linkedZh.variantGroupVersion,1)
  const zhId=linkedZh.id

  let zhItem=library.locator(`li[data-status="draft"][data-language="zh"]`)
  await zhItem.waitFor()
  await zhItem.getByRole('button',{name:'Edit',exact:true}).click()
  let form=library.locator('form.bos-knowledge-form')
  await form.waitFor()
  assert.equal(await form.locator('[data-knowledge-language]').isDisabled(),true)
  await form.getByLabel('Title',{exact:true}).fill(ZH_TITLE)
  await form.locator('textarea').fill(ZH_BODY)
  await change(owner.page,()=>form.getByRole('button',{name:'Submit for review',exact:true}).click())
  const submitted=await snapshot(owner.page)
  assert.equal(entryById(submitted.archive,zhId).status,'in_review')
  assert.equal(entryById(submitted.archive,zhId).variantGroupVersion,1)
  assert.equal(entryById(submitted.archive,EN_ID).variantGroupVersion,1)
  await closePanel(owner.page)

  await setLanguage(owner.page,'zh')
  await sendMessage(owner.page,ZH_QUESTION)
  await owner.page.locator('.g-answer [data-language-missing]').waitFor()
  assert.match(await owner.page.locator('.g-answer').innerText(),/未有已批准答案/)
  assert.equal(await owner.page.locator('.g-answer [data-evidence-answer]').count(),0)
  const blocked=await snapshot(owner.page)
  const blockedThread=targetRoom(blocked.archive).threads.find(item=>item.id===threadId)
  assert.equal(blockedThread.plan.assistant.blockedBy,'language')
  assert.equal(blockedThread.plan.assistant.steps.find(step=>step.action==='document').reason,
    'language_unavailable')
  await setLanguage(owner.page,'en')

  sources=await openSources(owner.page)
  library=sources.locator('.bos-knowledge-library')
  zhItem=library.locator('li[data-status="in_review"][data-language="zh"]')
  await zhItem.waitFor()
  await change(owner.page,()=>zhItem.getByRole('button',{name:'Approve',exact:true}).click())
  const approved=await snapshot(owner.page)
  assert.equal(entryById(approved.archive,zhId).status,'approved')
  assert.equal(entryById(approved.archive,zhId).variantGroupVersion,1)
  await closePanel(owner.page)

  await setLanguage(owner.page,'zh')
  await sendMessage(owner.page,ZH_QUESTION)
  const chineseAnswer=owner.page.locator('.g-answer [data-evidence-answer]')
  await chineseAnswer.waitFor()
  const chineseText=await chineseAnswer.innerText()
  assert.match(chineseText,/交付包括預測模型同每週營運節奏/)
  assert.match(await chineseAnswer.locator('button.g-tag').innerText(),/繁體中文/)
  assert.doesNotMatch(chineseText,/forecast model/i)
  const chineseSaved=await snapshot(owner.page)
  const zhCitation=targetRoom(chineseSaved.archive).threads.find(item=>item.id===threadId)
    .plan.assistant.document.citations[0]
  assert.equal(zhCitation.docId,'knowledge:'+zhId)
  assert.equal(zhCitation.docVersion,3)
  assert.equal(zhCitation.excerpt,ZH_BODY)
  assert.match(zhCitation.docName,/繁體中文/)
  await owner.page.screenshot({path:'test-results/phase22c-zh-answer.png'})

  await setLanguage(owner.page,'en')
  sources=await openSources(owner.page)
  library=sources.locator('.bos-knowledge-library')
  enItem=library.locator('li[data-status="approved"][data-language="en"]').filter({hasText:EN_TITLE}).first()
  await enItem.getByRole('button',{name:'Edit',exact:true}).click()
  form=library.locator('form.bos-knowledge-form')
  await form.waitFor()
  await form.locator('textarea').fill(UPDATED_EN)
  await change(owner.page,()=>form.getByRole('button',{name:'Save draft',exact:true}).click())
  const afterEdit=await snapshot(owner.page)
  const editedEn=entryById(afterEdit.archive,EN_ID)
  const untouchedZh=entryById(afterEdit.archive,zhId)
  assert.equal(editedEn.status,'draft')
  assert.equal(editedEn.variantGroupVersion,2)
  assert.equal(untouchedZh.status,'approved')
  assert.equal(untouchedZh.body,ZH_BODY)
  assert.equal(untouchedZh.variantGroupVersion,1)
  await closePanel(owner.page)

  sources=await openSources(owner.page)
  await sources.locator('[data-knowledge-lifecycle]').getByRole('button',{name:'Review inbox',exact:true}).click()
  const inbox=owner.page.locator('.g-inline-work[data-work="knowledgeReviews"] [data-knowledge-review-inbox]')
  await inbox.waitFor()
  const variantRow=inbox.locator('.kri-item[data-variant-review="true"]')
  await variantRow.waitFor()
  const rowText=await variantRow.innerText()
  assert.match(rowText,/Linked language variant updated/)
  assert.match(rowText,/繁體中文/)
  assert.match(rowText,/v1 → v2/)
  assert.match(rowText,new RegExp(ZH_TITLE))
  await owner.page.screenshot({path:'test-results/phase22c-variant-inbox.png'})
  await variantRow.locator('[data-review-variant]').click()
  const variantForm=variantRow.locator('form.kri-edit')
  await variantForm.waitFor()
  await variantForm.locator('textarea').fill(UPDATED_ZH)
  await change(owner.page,()=>variantForm.getByRole('button',{name:'Save for review',exact:true}).click())
  const pending=inbox.locator('.kri-item[data-review-kind="knowledge"]')
    .filter({hasText:ZH_TITLE}).filter({has:owner.page.locator('[data-review-next="in_review"]')})
  await pending.waitFor()
  await change(owner.page,()=>pending.getByRole('button',{name:'Approve',exact:true}).click())
  const updated=await snapshot(owner.page)
  assert.equal(entryById(updated.archive,zhId).status,'approved')
  assert.equal(entryById(updated.archive,zhId).variantGroupVersion,2)
  assert.equal(entryById(updated.archive,zhId).body,UPDATED_ZH)
  assert.equal(entryById(updated.archive,EN_ID).variantGroupVersion,2)
  await closePanel(owner.page)

  await setLanguage(owner.page,'zh')
  await sendMessage(owner.page,ZH_QUESTION)
  const finalAnswer=owner.page.locator('.g-answer [data-evidence-answer]')
  await finalAnswer.waitFor()
  assert.match(await finalAnswer.innerText(),/更新後交付包括預測儀表板同每週營運檢討/)
  assert.match(await finalAnswer.locator('button.g-tag').innerText(),/繁體中文/)
  const final=await snapshot(owner.page)
  const finalCitation=targetRoom(final.archive).threads.find(item=>item.id===threadId)
    .plan.assistant.document.citations[0]
  assert.equal(finalCitation.docId,'knowledge:'+zhId)
  assert.equal(finalCitation.excerpt,UPDATED_ZH)
  assert.equal(finalCitation.docVersion,5)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)

  assert.deepEqual(failures,[])
  assert.deepEqual(outbound,[])
  console.log('Phase 22C linked bilingual variants, missing-language gating and separate approval passed in Edge with one chat thread, zero external requests and no model calls.')
}catch(error){
  console.error(failures,outbound)
  await owner?.page.screenshot({path:'test-results/phase22c-diagnostic.png'}).catch(()=>{})
  throw error
}finally{
  await browser.close()
}
