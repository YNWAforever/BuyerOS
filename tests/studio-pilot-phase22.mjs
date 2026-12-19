import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({headless:true,channel:'msedge'})
const failures=[]
const outbound=[]
const headers={'X-Pilot-Request':'1',Origin:origin.slice(0,-1)}
const SOURCE_BRAND='brand-2201-0001'
const TARGET_BRAND='brand-2201-0002'
const SOURCE_ID='knowledge-northstar-deliverables'
const SOURCE_TEXT='Deliverables include a forecast model and weekly operating cadence.'
const QUESTION='What deliverables are included in the brief?'
const team='Phase 22 reuse team '+randomUUID().slice(0,8)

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

async function closePanel(page){
  const panel=page.locator('.g-inline-work')
  if(await panel.count()){
    await page.locator('.g-inline-work > header').getByRole('button',{name:'Close',exact:true}).click()
    await panel.waitFor({state:'detached'})
  }
}

async function openSources(page){
  await page.locator('.g-composer').getByRole('button',{name:/Sources|資料來源/}).click()
  const panel=page.locator('.g-inline-work[data-work="sources"]')
  await panel.waitFor()
  return panel
}

async function openReuse(page){
  const panel=await openSources(page)
  await panel.locator('[data-knowledge-reuse-entry] button').click()
  const reuse=page.locator('.g-inline-work[data-work="knowledgeReuse"]')
  await reuse.locator('[data-knowledge-reuse]').waitFor()
  return reuse
}

function room(brand,knowledgeEntries=[]){
  return {
    brand,enabled:true,memories:[],threads:[],drafts:[],saved:[],manual:[],documents:[],
    opportunities:[],knowledgeEntries,
  }
}

let owner
try{
  owner=await register('owner')
  await post(owner.page,'workspaces',{name:team})
  const current=await snapshot(owner.page)
  const actorId=current.actor.id
  const now=new Date().toISOString()
  const northstar={
    id:SOURCE_BRAND,name:'Northstar Advisory',project:'Singapore · Advisory',market:'Singapore',
    product:'Sales operations advisory',positioning:'Sales operations advisory for B2B revenue teams',
    criteria:'B2B sales and revenue leaders',tone:'Direct and practical',exclusions:'',
    playbook:'services',signature:'Northstar Advisory Team',defaultLanguage:'en',
    bannedPhrases:'guarantee',approvedClaims:'',approvalPolicy:'author_allowed',
    requireSecondApproval:false,aiModel:'mimo-v2.6-flash',aiBudgetUsd:0,
  }
  const target={
    id:TARGET_BRAND,name:'Harbour Advisory',project:'Singapore · Advisory',market:'Singapore',
    product:'Revenue operations advisory',positioning:'Revenue operations advisory for B2B revenue teams',
    criteria:'B2B sales and revenue leaders',tone:'Direct and practical',exclusions:'',
    playbook:'services',signature:'Harbour Advisory Team',defaultLanguage:'en',
    bannedPhrases:'',approvedClaims:'',approvalPolicy:'author_allowed',
    requireSecondApproval:false,aiModel:'mimo-v2.6-flash',aiBudgetUsd:0,
  }
  const sourceKnowledge={
    id:SOURCE_ID,role:'offer',title:'Northstar deliverables',body:SOURCE_TEXT,
    owner:'Northstar Advisory Team',sensitive:false,status:'approved',version:1,
    authorId:actorId,approvedBy:actorId,approvedAt:now,reviewBy:'2099-01-01',
  }
  const seeded=await owner.page.request.put(origin+'api/pilot/workspace',{headers,data:{
    actorId,expected:current.revision,operation:randomUUID(),archive:{
      version:1,current:TARGET_BRAND,lang:'en',
      rooms:[room(northstar,[sourceKnowledge]),room(target)],
    },
  }})
  assert.ok(seeded.ok(),await seeded.text())

  await owner.page.reload()
  await owner.page.locator('.g-brand b').filter({hasText:'Harbour Advisory'}).waitFor()
  await owner.page.locator('.g-composer textarea').waitFor()
  if((await owner.page.locator('.g-lang').innerText()).trim()==='EN'){
    await change(owner.page,()=>owner.page.locator('.g-lang').click())
    await owner.page.waitForFunction(()=>document.querySelector('.g-lang')?.textContent?.trim()==='中')
  }

  await sendMessage(owner.page,QUESTION)
  await owner.page.waitForFunction(()=>new URL(location.href).searchParams.has('c'))
  const threadId=new URL(owner.page.url()).searchParams.get('c')
  assert.ok(threadId)
  const threadUrl=owner.page.url()
  assert.equal(await owner.page.locator('.g-answer [data-evidence-answer]').count(),0)

  let reuse=await openReuse(owner.page)
  const candidate=reuse.locator(`[data-reuse-candidate][data-source-brand="${SOURCE_BRAND}"][data-knowledge-id="${SOURCE_ID}"]`)
  await candidate.waitFor()
  assert.match(await candidate.innerText(),/Northstar Advisory/)
  await candidate.locator('[data-reuse-preview]').click()
  const compare=candidate.locator('[data-version-compare]')
  await compare.waitFor()
  assert.match(await compare.innerText(),/Northstar deliverables · v1/)
  assert.match(await compare.innerText(),/Source approved version/)
  assert.equal(await candidate.locator('[data-source-version-mismatch]').count(),0)

  await change(owner.page,()=>candidate.locator('[data-promote-knowledge]').click())
  const promoted=reuse.locator('[data-promoted-knowledge][data-status="draft"]').first()
  await promoted.waitFor()
  const promotedId=await promoted.getAttribute('data-promoted-knowledge')
  assert.ok(promotedId)
  assert.match(await reuse.locator('[data-reuse-message]').innerText(),/Imported draft created/)
  assert.match(await promoted.innerText(),/Northstar Advisory → Harbour Advisory/)

  const afterPromote=await snapshot(owner.page)
  const promotedRecord=afterPromote.archive.rooms.find(item=>item.brand.id===TARGET_BRAND)
    .knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(promotedRecord.status,'draft')
  assert.equal(promotedRecord.owner,undefined)
  assert.equal(promotedRecord.sourceBrandId,SOURCE_BRAND)
  assert.equal(promotedRecord.sourceBrandName,'Northstar Advisory')
  assert.equal(promotedRecord.sourceKnowledgeId,SOURCE_ID)
  assert.equal(promotedRecord.sourceKnowledgeVersion,1)

  await closePanel(owner.page)
  await sendMessage(owner.page,QUESTION)
  assert.equal(await owner.page.locator('.g-answer [data-evidence-answer]').count(),0)
  assert.equal(await owner.page.locator('.g-thread').getByText(/Approved answer · Northstar deliverables/).count(),0)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)

  reuse=await openReuse(owner.page)
  const draftCard=reuse.locator(`[data-promoted-knowledge="${promotedId}"]`)
  await draftCard.locator('[data-open-review-inbox]').click()
  const inbox=owner.page.locator('.g-inline-work[data-work="knowledgeReviews"] [data-knowledge-review-inbox]')
  await inbox.waitFor()
  const reviewRow=inbox.locator('.kri-item[data-review-kind="knowledge"]')
    .filter({hasText:'Northstar deliverables'})
    .filter({has:owner.page.locator('[data-review-source]')})
  await reviewRow.waitFor()
  assert.match(await reviewRow.locator('[data-review-source]').innerText(),/Northstar Advisory/)
  assert.match(await reviewRow.locator('[data-review-source]').innerText(),/Harbour Advisory/)
  await change(owner.page,()=>reviewRow.getByRole('button',{name:'Approve',exact:true}).click())
  const afterApprove=await snapshot(owner.page)
  const approvedRecord=afterApprove.archive.rooms.find(item=>item.brand.id===TARGET_BRAND)
    .knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(approvedRecord.status,'approved')
  assert.equal(approvedRecord.version,2)
  assert.equal(approvedRecord.sourceBrandName,'Northstar Advisory')
  assert.equal(approvedRecord.sourceKnowledgeId,SOURCE_ID)
  assert.equal(approvedRecord.sourceKnowledgeVersion,1)
  await closePanel(owner.page)

  await sendMessage(owner.page,QUESTION)
  const evidenceAnswer=owner.page.locator('.g-answer [data-evidence-answer]')
  await evidenceAnswer.waitFor()
  const answerText=await evidenceAnswer.innerText()
  assert.match(answerText,/forecast model/i)
  assert.match(answerText,/weekly operating cadence/i)
  assert.doesNotMatch(answerText,/golden resources|thai rice|packaging/i)
  const citationButton=evidenceAnswer.locator('button.g-tag').filter({hasText:/Northstar deliverables/})
  assert.equal(await citationButton.count(),1)
  assert.match(await citationButton.innerText(),/approved/i)
  assert.doesNotMatch(await citationButton.innerText(),/Northstar deliverables · Northstar deliverables/)
  const afterAnswer=await snapshot(owner.page)
  const targetAfterAnswer=afterAnswer.archive.rooms.find(item=>item.brand.id===TARGET_BRAND)
  const citedThread=targetAfterAnswer.threads.find(item=>item.id===threadId)
  const citedAnswer=citedThread.plan.assistant.document
  assert.equal(citedAnswer.supported,true)
  assert.equal(citedAnswer.citations[0].docId,'knowledge:'+promotedId)
  assert.equal(citedAnswer.citations[0].excerpt,SOURCE_TEXT)
  assert.doesNotMatch(JSON.stringify(citedAnswer),/golden resources|thai rice|packaging/i)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)

  reuse=await openReuse(owner.page)
  const managed=reuse.locator(`[data-promoted-knowledge="${promotedId}"]`)
  await managed.locator('[data-reuse-preview]').click()
  const impact=managed.locator('[data-knowledge-impact]')
  await impact.waitFor()
  assert.match(await impact.locator('[data-impact-threads] b').innerText(),/^1$/)
  assert.match(await impact.locator('[data-impact-certs] b').innerText(),/^0$/)
  assert.match((await impact.locator('[data-impact-stale] b').innerText()).replace(/\s+/g,' '),/^1 \/ 0$/)
  assert.match(await impact.locator('[data-impact-list]').innerText(),/What deliverables are included in the brief\?/)
  await owner.page.screenshot({path:'test-results/phase22-knowledge-impact.png'})
  assert.equal(await impact.locator('[data-legacy-certificates]').count(),0)
  assert.equal(await managed.locator('[data-retire-successor] option').count(),1)

  await managed.locator('[data-retire-controls] input[type="checkbox"]').check()
  await change(owner.page,()=>managed.locator('[data-retire-button]').click())
  assert.match(await managed.locator('.kr-status').innerText(),/Retired/)
  assert.match(await reuse.locator('[data-reuse-message]').innerText(),/retired/i)

  const afterRetire=await snapshot(owner.page)
  const retiredRecord=afterRetire.archive.rooms.find(item=>item.brand.id===TARGET_BRAND)
    .knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(retiredRecord.status,'expired')
  assert.equal(retiredRecord.version,3)
  assert.equal(retiredRecord.sourceKnowledgeId,SOURCE_ID)
  assert.equal(retiredRecord.sourceKnowledgeVersion,1)
  assert.ok(retiredRecord.retiredAt)
  assert.ok(retiredRecord.approvedAt)

  await closePanel(owner.page)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)
  await owner.page.reload()
  await owner.page.locator('.g-composer textarea').waitFor()
  await owner.page.locator('.g-thread').waitFor()
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)
  assert.match(await owner.page.locator('.g-answer').innerText(),/brand answer changed or was retired/i)
  assert.equal(await owner.page.getByRole('button',{name:'Review other buyers',exact:true}).count(),0)
  const historicalCitation=owner.page.locator('.g-thread button.g-link').filter({hasText:/Northstar deliverables/})
  await historicalCitation.first().waitFor()
  const historicalCount=await historicalCitation.count()
  assert.ok(historicalCount>=1)
  await historicalCitation.first().click()
  const passage=owner.page.locator('.g-inline-work[data-work="passage"]')
  await passage.waitFor()
  assert.match(await passage.locator('[data-citation-status="retired"]').innerText(),/retired/i)
  assert.match(await passage.locator('blockquote').innerText(),/forecast model and weekly operating cadence/)
  assert.match(await passage.locator('h3').innerText(),/Northstar deliverables/)
  assert.match(await passage.innerText(),/historical excerpt is from a retired answer/i)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)
  await owner.page.screenshot({path:'test-results/phase22-retired-citation.png'})
  await closePanel(owner.page)

  await sendMessage(owner.page,QUESTION)
  assert.equal(await owner.page.locator('.g-answer [data-evidence-answer]').count(),0)
  const final=await snapshot(owner.page)
  const finalTarget=final.archive.rooms.find(item=>item.brand.id===TARGET_BRAND)
  const finalThread=finalTarget.threads.find(item=>item.id===threadId)
  const finalAnswer=finalThread.plan?.assistant?.document
  assert.equal(finalAnswer?.citations?.some(citation=>citation.docId==='knowledge:'+promotedId)??false,false)
  assert.equal(finalThread.log.some(line=>line.citations?.some(citation=>citation.docId==='knowledge:'+promotedId)),true)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)
  assert.equal(threadUrl,owner.page.url())

  assert.deepEqual(failures,[])
  assert.deepEqual(outbound,[])
  console.log('Phase 22A cross-brand knowledge reuse passed in Edge with one chat thread, zero external requests, and no Golden/rice/packaging leakage.')
}catch(error){
  console.error(failures,outbound)
  await owner?.page.screenshot({path:'test-results/phase22-diagnostic.png'}).catch(()=>{})
  throw error
}finally{
  await browser.close()
}
