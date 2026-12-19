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
const UPDATED_TEXT='Updated deliverables include a forecasting dashboard and weekly operating review.'
const QUESTION='What deliverables are included in the brief?'
const team='Phase 22B drift team '+randomUUID().slice(0,8)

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

function clone(value){
  return JSON.parse(JSON.stringify(value))
}

function sourceEntry(archive){
  return archive.rooms.find(item=>item.brand.id===SOURCE_BRAND)
    .knowledgeEntries.find(item=>item.id===SOURCE_ID)
}

function targetRoom(archive){
  return archive.rooms.find(item=>item.brand.id===TARGET_BRAND)
}

async function publishSourceUpdate(page,actorId,state){
  let archive=clone(state.archive)
  let source=sourceEntry(archive)
  source.status='in_review'
  source.version+=1
  source.body=UPDATED_TEXT
  delete source.approvedBy
  delete source.approvedAt
  await putWorkspace(page,actorId,state.revision,archive)
  let next=await snapshot(page)
  archive=clone(next.archive)
  source=sourceEntry(archive)
  source.status='approved'
  source.version+=1
  source.body=UPDATED_TEXT
  source.approvedBy=actorId
  source.approvedAt=new Date().toISOString()
  await putWorkspace(page,actorId,next.revision,archive)
  return snapshot(page)
}

async function retireSource(page,actorId,state){
  const archive=clone(state.archive)
  const source=sourceEntry(archive)
  const sourceRoom=archive.rooms.find(item=>item.brand.id===SOURCE_BRAND)
  const now=new Date().toISOString()
  source.status='expired'
  source.version+=1
  source.retiredAt=now
  source.retiredBy=actorId
  sourceRoom.reviewDecisions=[...(sourceRoom.reviewDecisions??[]),{
    id:'review-retire-source',itemKey:`retired:${SOURCE_ID}:${source.version-1}`,
    kind:'knowledge',action:'retired',targetId:SOURCE_ID,targetVersion:source.version,
    date:now,actorId,
  }]
  await putWorkspace(page,actorId,state.revision,archive)
  return snapshot(page)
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
  await putWorkspace(owner.page,actorId,current.revision,{
    version:1,current:TARGET_BRAND,lang:'en',
    rooms:[room(northstar,[sourceKnowledge]),room(target)],
  })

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

  let reuse=await openReuse(owner.page)
  const candidate=reuse.locator(`[data-reuse-candidate][data-source-brand="${SOURCE_BRAND}"][data-knowledge-id="${SOURCE_ID}"]`)
  await candidate.waitFor()
  await change(owner.page,()=>candidate.locator('[data-promote-knowledge]').click())
  const promoted=reuse.locator('[data-promoted-knowledge][data-status="draft"]').first()
  await promoted.waitFor()
  const promotedId=await promoted.getAttribute('data-promoted-knowledge')
  assert.ok(promotedId)
  await closePanel(owner.page)

  await sendMessage(owner.page,QUESTION)
  assert.equal(await owner.page.locator('.g-answer [data-evidence-answer]').count(),0)

  reuse=await openReuse(owner.page)
  await reuse.locator(`[data-promoted-knowledge="${promotedId}"] [data-open-review-inbox]`).click()
  let inbox=owner.page.locator('.g-inline-work[data-work="knowledgeReviews"] [data-knowledge-review-inbox]')
  await inbox.waitFor()
  let row=inbox.locator('.kri-item[data-review-kind="knowledge"]')
    .filter({has:owner.page.locator('[data-review-source]')})
    .filter({hasText:'Northstar deliverables'})
  await row.waitFor()
  await change(owner.page,()=>row.getByRole('button',{name:'Approve',exact:true}).click())
  const approved=await snapshot(owner.page)
  const approvedCopy=targetRoom(approved.archive).knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(approvedCopy.status,'approved')
  assert.equal(approvedCopy.version,2)
  assert.equal(approvedCopy.sourceKnowledgeVersion,1)
  await closePanel(owner.page)

  await sendMessage(owner.page,QUESTION)
  const firstEvidence=owner.page.locator('.g-answer [data-evidence-answer]')
  await firstEvidence.waitFor()
  assert.match(await firstEvidence.innerText(),/forecast model/i)
  assert.match(await firstEvidence.innerText(),/weekly operating cadence/i)
  assert.doesNotMatch(await firstEvidence.innerText(),/golden resources|thai rice|packaging/i)
  const editSources=await openSources(owner.page)
  const editEntry=editSources.locator('.bos-knowledge-library li')
    .filter({hasText:'Northstar deliverables'}).first()
  await editEntry.getByRole('button',{name:'Edit',exact:true}).click()
  const editImpact=editSources.locator('[data-edit-impact]')
  await editImpact.waitFor()
  assert.match(await editImpact.innerText(),/1 existing chat citation stays historical/i)
  await editSources.getByRole('button',{name:'Cancel',exact:true}).click()
  await closePanel(owner.page)
  const beforeSourceUpdate=await snapshot(owner.page)
  assert.equal(targetRoom(beforeSourceUpdate.archive).threads.find(item=>item.id===threadId)
    .plan.assistant.document.citations[0].docVersion,2)

  const afterSourceUpdate=await publishSourceUpdate(owner.page,actorId,beforeSourceUpdate)
  assert.equal(sourceEntry(afterSourceUpdate.archive).version,3)
  assert.equal(sourceEntry(afterSourceUpdate.archive).body,UPDATED_TEXT)
  await owner.page.reload()
  await owner.page.locator('.g-composer textarea').waitFor()
  await owner.page.locator('.g-thread').waitFor()
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)

  reuse=await openReuse(owner.page)
  const promotedCard=reuse.locator(`[data-promoted-knowledge="${promotedId}"]`)
  await promotedCard.locator('[data-reuse-drift="source_updated"]').waitFor()
  assert.match(await promotedCard.locator('[data-reuse-drift="source_updated"]').innerText(),/Update available/i)
  assert.equal(await promotedCard.getAttribute('data-update-available'),'true')
  await promotedCard.locator('[data-reuse-preview]').click()
  await promotedCard.locator('[data-compare-drift="source_updated"]').waitFor()
  assert.match(await promotedCard.locator('[data-compare-drift="source_updated"]').innerText(),/Source v3 is newer than target copy v2/i)

  const sourceCard=reuse.locator(`[data-reuse-candidate][data-source-brand="${SOURCE_BRAND}"][data-knowledge-id="${SOURCE_ID}"]`)
  await sourceCard.waitFor()
  assert.equal(await sourceCard.locator('[data-promote-knowledge]').isDisabled(),true)
  assert.match(await sourceCard.locator('[data-older-target-copy]').innerText(),/Target copy is still pinned to v1/i)
  await sourceCard.locator('[data-reuse-preview]').click()
  const downstream=sourceCard.locator('[data-impact-downstream]')
  await downstream.waitFor()
  const summary=await downstream.locator('[data-downstream-summary]').innerText()
  assert.match(summary,/1 citing thread/i)
  assert.match(summary,/0 confirmed certificate/i)
  const downstreamCopy=downstream.locator('[data-downstream-copy][data-drift="source_updated"]')
  await downstreamCopy.waitFor()
  assert.match(await downstreamCopy.innerText(),/Harbour Advisory/)
  assert.match(await downstreamCopy.locator('[data-downstream-threads]').innerText(),/What deliverables are included/)
  await owner.page.screenshot({path:'test-results/phase22b-source-impact.png'})

  await promotedCard.locator('[data-open-review-inbox]').click()
  inbox=owner.page.locator('.g-inline-work[data-work="knowledgeReviews"] [data-knowledge-review-inbox]')
  await inbox.waitFor()
  const updatedRow=inbox.locator('.kri-item[data-reuse-drift="source_updated"]')
  await updatedRow.waitFor()
  assert.match(await updatedRow.innerText(),/Source updated.*Northstar Advisory.*v1.*v3/i)
  await owner.page.screenshot({path:'test-results/phase22b-drift-inbox.png'})
  await change(owner.page,()=>updatedRow.locator('[data-update-from-source]').click())

  const afterUpdate=await snapshot(owner.page)
  const draft=targetRoom(afterUpdate.archive).knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(draft.status,'draft')
  assert.equal(draft.version,3)
  assert.equal(draft.sourceKnowledgeVersion,3)
  assert.equal(draft.body,UPDATED_TEXT)
  assert.equal(draft.sourceHistory.length,1)
  assert.equal(draft.sourceHistory[0].sourceKnowledgeVersion,1)
  assert.equal(draft.sourceHistory[0].targetVersion,2)
  assert.equal(draft.sourceHistory[0].replacedAt,draft.importedAt)
  assert.equal(draft.approvedBy,undefined)

  const draftRow=inbox.locator('.kri-item[data-review-kind="knowledge"]')
    .filter({has:owner.page.locator('[data-review-source]')})
    .filter({hasText:'Northstar deliverables'})
    .first()
  await draftRow.waitFor()
  assert.match(await draftRow.locator('[data-review-source]').innerText(),/Northstar Advisory · v3 → Harbour Advisory v3/)
  await change(owner.page,()=>draftRow.getByRole('button',{name:'Approve',exact:true}).click())
  const afterReapprove=await snapshot(owner.page)
  const reapproved=targetRoom(afterReapprove.archive).knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(reapproved.status,'approved')
  assert.equal(reapproved.version,4)
  assert.equal(reapproved.sourceKnowledgeVersion,3)
  assert.deepEqual(reapproved.sourceHistory,draft.sourceHistory)
  await closePanel(owner.page)

  await sendMessage(owner.page,QUESTION)
  const updatedEvidence=owner.page.locator('.g-answer [data-evidence-answer]')
  await updatedEvidence.waitFor()
  const updatedAnswerText=await updatedEvidence.innerText()
  assert.match(updatedAnswerText,/forecasting dashboard/i)
  assert.match(updatedAnswerText,/weekly operating review/i)
  assert.doesNotMatch(updatedAnswerText,/golden resources|thai rice|packaging/i)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)
  const afterNewAnswer=await snapshot(owner.page)
  const targetThread=targetRoom(afterNewAnswer.archive).threads.find(item=>item.id===threadId)
  assert.equal(targetThread.plan.assistant.document.citations[0].docVersion,4)
  assert.equal(targetThread.plan.assistant.document.citations[0].excerpt,UPDATED_TEXT)
  const loggedOldCitation=targetThread.log
    .flatMap(line=>line.citations??[])
    .find(citation=>citation.docVersion===2&&citation.excerpt===SOURCE_TEXT)
  assert.ok(loggedOldCitation)

  await owner.page.reload()
  await owner.page.locator('.g-composer textarea').waitFor()
  await owner.page.locator('.g-thread').waitFor()
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)
  const historical=owner.page.locator('.g-bubble.assistant button.g-link')
    .filter({hasText:/Northstar deliverables/})
  await historical.first().waitFor()
  await historical.first().click()
  const passage=owner.page.locator('.g-inline-work[data-work="passage"]')
  await passage.waitFor()
  await passage.locator('[data-citation-status="updated"]').waitFor()
  assert.match(await passage.locator('[data-citation-status="updated"]').innerText(),/current source is v4/i)
  assert.match(await passage.locator('blockquote').innerText(),/forecast model and weekly operating cadence/)
  await owner.page.screenshot({path:'test-results/phase22b-historical-citation.png'})
  await closePanel(owner.page)

  const beforeRetire=await snapshot(owner.page)
  const afterRetire=await retireSource(owner.page,actorId,beforeRetire)
  assert.equal(sourceEntry(afterRetire.archive).status,'expired')
  await owner.page.reload()
  await owner.page.locator('.g-composer textarea').waitFor()
  await owner.page.locator('.g-thread').waitFor()
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)

  reuse=await openReuse(owner.page)
  const retiredCard=reuse.locator(`[data-promoted-knowledge="${promotedId}"]`)
  await retiredCard.locator('[data-reuse-drift="source_retired"]').waitFor()
  assert.match(await retiredCard.locator('[data-reuse-drift="source_retired"]').innerText(),/Source retired/i)
  assert.equal(await retiredCard.getAttribute('data-update-available'),'false')
  await owner.page.screenshot({path:'test-results/phase22b-source-retired.png'})
  await retiredCard.locator('[data-open-review-inbox]').click()
  inbox=owner.page.locator('.g-inline-work[data-work="knowledgeReviews"] [data-knowledge-review-inbox]')
  await inbox.waitFor()
  const retiredRow=inbox.locator('.kri-item[data-reuse-drift="source_retired"]')
  await retiredRow.waitFor()
  const retiredKey=await retiredRow.getAttribute('data-review-key')
  assert.ok(retiredKey)
  assert.match(await retiredRow.innerText(),/Source retired.*Northstar Advisory/i)
  assert.equal(await retiredRow.locator('[data-update-from-source]').count(),0)
  await change(owner.page,()=>retiredRow.locator('[data-keep-independent]').click())
  const afterKeep=await snapshot(owner.page)
  const retained=targetRoom(afterKeep.archive).knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(retained.status,'approved')
  assert.equal(retained.version,4)
  assert.equal(retained.sourceHistory.length,1)
  assert.ok(targetRoom(afterKeep.archive).reviewDecisions?.some(decision=>
    decision.itemKey===retiredKey&&decision.action==='resolved'&&decision.targetId===promotedId))
  await closePanel(owner.page)

  await sendMessage(owner.page,QUESTION)
  const finalEvidence=owner.page.locator('.g-answer [data-evidence-answer]')
  await finalEvidence.waitFor()
  assert.match(await finalEvidence.innerText(),/forecasting dashboard/i)
  assert.match(await finalEvidence.innerText(),/weekly operating review/i)
  const final=await snapshot(owner.page)
  const finalTarget=targetRoom(final.archive)
  const finalCopy=finalTarget.knowledgeEntries.find(item=>item.id===promotedId)
  assert.equal(finalCopy.status,'approved')
  assert.equal(finalCopy.version,4)
  assert.equal(finalCopy.sourceKnowledgeVersion,3)
  assert.equal(new URL(owner.page.url()).searchParams.get('c'),threadId)
  assert.equal(threadUrl,owner.page.url())

  assert.deepEqual(failures,[])
  assert.deepEqual(outbound,[])
  console.log('Phase 22B source drift, explicit target update, historical citation and independent-copy retention passed in Edge with one chat thread, zero external requests, and no Golden/rice/packaging leakage.')
}catch(error){
  console.error(failures,outbound)
  await owner?.page.screenshot({path:'test-results/phase22b-diagnostic.png'}).catch(()=>{})
  throw error
}finally{
  await browser.close()
}
