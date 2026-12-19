import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin='http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL,origin)
const browser=await chromium.launch({headless:true,channel:'msedge'})
const failures=[]
const outbound=[]
const headers={'X-Pilot-Request':'1',Origin:origin.slice(0,-1)}
const BRAND='brand-2302-0001'
const team='Phase 23B learning team '+randomUUID().slice(0,8)
const BUYERS=[
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
]
const RAW_QUESTIONS=[
  'Do you provide warehouse support?',
  'Can you provide on-site training?',
  '交付包括啲咩？',
  '服務包括啲咩？',
  'We are interested in your advisory support',
]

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

async function setLanguage(page,desired){
  const label=(await page.locator('.g-lang').innerText()).trim()
  const isEnglish=label==='中'
  if((desired==='en')!==isEnglish)await change(page,()=>page.locator('.g-lang').click())
  await page.waitForFunction(want=>{
    const current=document.querySelector('.g-lang')?.textContent?.trim()
    return want==='en'?current==='中':current==='EN'
  },desired)
}

function buyer(id,name){
  return {
    id,name,channel:'w',region:{en:'Singapore',zh:'新加坡'},
    signal:{en:'Buyer is reviewing forecast support.',zh:'買家正研究預測支援。'},
    question:{en:'Who handles sales operations?',zh:'邊位負責銷售營運？'},
    date:'2026-12-16',eligibility:'accepted',version:1,
  }
}

function knowledge(id,role,title,body){
  return {
    id,role,language:'en',title,body,sensitive:false,status:'approved',version:1,
    authorId:'qa',approvedBy:'qa',approvedAt:'2026-12-16T00:00:00.000Z',reviewBy:'2099-01-01',
  }
}

function seedRoom(){
  const brand={
    id:BRAND,name:'Harbour Advisory',project:'Singapore · Advisory',market:'Singapore',
    product:'Revenue operations advisory',positioning:'Revenue operations advisory for B2B revenue teams',
    criteria:'B2B sales and revenue leaders',tone:'Direct and practical',exclusions:'',
    playbook:'services',signature:'Harbour Advisory Team',defaultLanguage:'en',
    bannedPhrases:'',approvedClaims:'',approvalPolicy:'author_allowed',requireSecondApproval:false,
    aiModel:'mimo-v2.6-flash',aiBudgetUsd:0,
  }
  return {
    brand,enabled:true,memories:[],threads:[],manual:BUYERS.map((id,index)=>buyer(id,
      ['Contoso Retail','Longdan'][index])),drafts:[],saved:[],documents:[],
    knowledgeEntries:[
      knowledge('k-offer','offer','Forecast offer','Forecast model and cadence.'),
      knowledge('k-proof','proof','Proof answer','Case study and references.'),
    ],
    opportunities:[{
      id:'deal-stage',buyerId:BUYERS[0],brandId:BRAND,buyerVersion:1,name:'Discovery opportunity',
      events:[{
        id:'event-stage',date:'2026-12-16T00:00:00.000Z',kind:'update',stage:'discovery',
        note:'Qualified opportunity.',requirements:'Review forecast cadence.',questions:'',
        action:'Follow up next week.',timing:'',gaps:['scope'],topics:['scope'],
      }],
    }],
    followups:[1,2,3].map(index=>({
      id:'f-stage-'+index,dealId:'deal-stage',eventId:'event-stage',dueDate:'2026-12-17',
      status:'done',result:'sent',channel:'email',touch:index,date:'2026-12-17T00:00:00.000Z',
    })),
    buyerNotes:[],
  }
}

async function attestThread(page,actorId,archive,revision,{id,text,lang}){
  const target=archive.rooms.find(room=>room.brand.id===BRAND)
  const threadBrief={product:'Revenue operations advisory',market:'Singapore',count:1,email:false,
    language:lang,revision:1,concise:false}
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

function roomOf(snap){
  return snap.archive.rooms.find(room=>room.brand.id===BRAND)
}

let owner
try{
  owner=await register('owner')
  await post(owner.page,'workspaces',{name:team})
  const current=await snapshot(owner.page)
  const actorId=current.actor.id
  let archive={version:1,current:BRAND,lang:'en',rooms:[seedRoom()]}
  await putWorkspace(owner.page,actorId,current.revision,archive)
  const loaded=await snapshot(owner.page)
  archive=JSON.parse(JSON.stringify(loaded.archive))
  let state={revision:loaded.revision}
  for(const item of [
    {id:'t-u1',text:'Do you provide warehouse support?',lang:'en'},
    {id:'t-u2',text:'Can you provide on-site training?',lang:'en'},
    {id:'t-zh1',text:'交付包括啲咩？',lang:'zh'},
    {id:'t-zh2',text:'服務包括啲咩？',lang:'zh'},
    {id:'t-r1',text:'Buyer reply from Contoso Retail:\nWe are interested in your advisory support. We need a proposal and the scope is still being confirmed.',lang:'en'},
    {id:'t-r2',text:'Buyer reply from Contoso Retail:\nWe are interested in your advisory support. We need a proposal and the scope is still being confirmed.',lang:'en'},
  ]){
    const result=await attestThread(owner.page,actorId,archive,state.revision,item)
    state={revision:result.revision}
    if(item.id==='t-u1')assert.equal(result.plan.assistant.document?.supported,false)
    if(item.id==='t-zh1')assert.equal(result.plan.assistant.blockedBy,'language')
    if(item.id==='t-r1'){
      assert.ok(result.plan.assistant.reply?.signals.includes('interest'))
      assert.ok(result.plan.assistant.reply?.signals.includes('proposal'))
    }
  }

  const insightResponse=await owner.page.request.get(origin+'api/pilot/insights/'+BRAND)
  assert.ok(insightResponse.ok(),await insightResponse.text())
  const insightJson=await insightResponse.json()
  assert.equal(insightJson.learningProposals?.length,5)
  const serialized=JSON.stringify(insightJson)
  for(const raw of RAW_QUESTIONS){
    assert.ok(!serialized.includes(raw),`raw text leaked in insights: ${raw}`)
  }
  assert.ok(!serialized.includes('PRIVATE'))

  await owner.page.reload()
  await owner.page.locator('.g-brand b').filter({hasText:'Harbour Advisory'}).waitFor()
  await owner.page.locator('.g-composer textarea').waitFor()
  await setLanguage(owner.page,'en')

  await owner.page.locator('.g-rail').getByRole('button',{name:/Brand health/}).click()
  const insight=owner.page.locator('.g-inline-work[data-work="insights"]')
  const proposalSection=insight.locator('[data-learning-proposals]')
  await proposalSection.waitFor()
  assert.equal(await proposalSection.getAttribute('data-learning-proposals'),'5')
  const proposalsText=await proposalSection.innerText()
  assert.match(proposalsText,/Add General knowledge/)
  assert.match(proposalsText,/Add 繁體中文 Services and deliverables answer/)
  assert.match(proposalsText,/Cover proposal in approved answers/)
  assert.match(proposalsText,/Scope and deliverables question · Discovery/)
  for(const raw of RAW_QUESTIONS)assert.ok(!proposalsText.includes(raw),`raw text in insights UI: ${raw}`)
  await proposalSection.getByRole('button',{name:'Review in inbox',exact:true}).click()

  const inbox=owner.page.locator('.g-inline-work[data-work="knowledgeReviews"] [data-knowledge-review-inbox]')
  await inbox.waitFor()
  await owner.page.waitForFunction(()=>document.querySelectorAll('.g-inline-work[data-work="knowledgeReviews"] .kri-item[data-learning-proposal]').length===5)
  const learningText=(await inbox.locator('.kri-item[data-learning-proposal]').allInnerTexts()).join('\n')
  for(const raw of RAW_QUESTIONS)assert.ok(!learningText.includes(raw),`raw text in learning rows: ${raw}`)
  assert.ok(!learningText.includes('PRIVATE'))
  assert.match(learningText,/1 opportunity · 3 outreach attempts at Discovery had no response/)
  await inbox.screenshot({path:'test-results/phase23b-learning-inbox.png'})

  // Missing answer: owner writes the draft; it stays in_review until explicit approval.
  let row=inbox.locator('[data-learning-proposal][data-learning-source="unsupported_answer"][data-learning-role="general"]')
  await row.waitFor()
  assert.match(await row.innerText(),/Add General knowledge/)
  await row.locator('[data-prepare-learning]').click()
  let form=row.locator('form.kri-edit')
  await form.waitFor()
  assert.equal(await form.locator('select').isDisabled(),true)
  await form.locator('input').first().fill('Warehouse and training support')
  await form.locator('textarea').fill('Our team can arrange warehouse support and on-site training.')
  await change(owner.page,()=>form.getByRole('button',{name:'Create review draft',exact:true}).click())
  let snap=await snapshot(owner.page)
  let roomSnap=roomOf(snap)
  let draft=roomSnap.knowledgeEntries.find(entry=>entry.title==='Warehouse and training support')
  assert.ok(draft)
  assert.equal(draft.status,'in_review')
  assert.equal(draft.approvedBy,undefined)
  let decision=roomSnap.reviewDecisions.find(item=>item.kind==='learning'&&item.targetId===draft.id)
  assert.ok(decision)
  assert.equal(decision.action,'resolved')
  assert.equal(decision.learningEvidence.source,'unsupported_answer')
  let pending=inbox.locator('.kri-item[data-review-kind="knowledge"]').filter({hasText:'Warehouse and training support'})
  await pending.waitFor()
  await change(owner.page,()=>pending.getByRole('button',{name:'Approve',exact:true}).click())
  snap=await snapshot(owner.page)
  draft=roomOf(snap).knowledgeEntries.find(entry=>entry.title==='Warehouse and training support')
  assert.equal(draft.status,'approved')

  // Missing language: prepare an unpublished linked variant; source is untouched, then approve separately.
  row=inbox.locator('[data-learning-proposal][data-learning-source="language_unavailable"][data-learning-role="offer"][data-learning-language="zh"]')
  await row.waitFor()
  await change(owner.page,()=>row.locator('[data-prepare-learning]').click())
  snap=await snapshot(owner.page)
  roomSnap=roomOf(snap)
  let source=roomSnap.knowledgeEntries.find(entry=>entry.id==='k-offer')
  let variant=roomSnap.knowledgeEntries.find(entry=>entry.language==='zh'&&entry.role==='offer')
  assert.ok(variant)
  assert.equal(variant.status,'in_review')
  assert.equal(variant.title,source.title)
  assert.equal(variant.body,source.body)
  assert.equal(variant.approvedBy,undefined)
  assert.equal(source.status,'approved')
  assert.equal(source.version,1)
  assert.ok(source.variantGroupId)
  assert.equal(variant.variantGroupId,source.variantGroupId)
  pending=inbox.locator('.kri-item[data-review-kind="knowledge"]').filter({hasText:'Forecast offer'})
    .filter({has:owner.page.locator('[data-review-next="in_review"]')})
  await pending.waitFor()
  await change(owner.page,()=>pending.getByRole('button',{name:'Approve',exact:true}).click())
  snap=await snapshot(owner.page)
  roomSnap=roomOf(snap)
  source=roomSnap.knowledgeEntries.find(entry=>entry.id==='k-offer')
  variant=roomSnap.knowledgeEntries.find(entry=>entry.language==='zh'&&entry.role==='offer')
  assert.equal(variant.status,'approved')
  assert.equal(source.status,'approved')
  assert.equal(source.version,1)
  assert.ok(source.variantGroupId)
  assert.equal(variant.variantGroupId,source.variantGroupId)

  // Buyer reply signal: reject one proposal with a reason, then draft the other.
  row=inbox.locator('[data-learning-proposal][data-learning-source="buyer_reply_signal"][data-learning-role="profile"]')
  await row.waitFor()
  const rejectedKey=await row.getAttribute('data-review-key')
  assert.match(await row.innerText(),/Cover interest in approved answers/)
  await row.locator('.kri-reason input').fill('Need a customer proof point first')
  await change(owner.page,()=>row.getByRole('button',{name:'Reject',exact:true}).click())
  snap=await snapshot(owner.page)
  roomSnap=roomOf(snap)
  const rejected=roomSnap.reviewDecisions.find(item=>item.itemKey===rejectedKey&&item.kind==='learning'&&item.action==='rejected')
  assert.ok(rejected)
  assert.match(rejected.reason,/Need a customer proof point first/)

  row=inbox.locator('[data-learning-proposal][data-learning-source="buyer_reply_signal"][data-learning-role="template"]')
  await row.waitFor()
  await row.locator('[data-prepare-learning]').click()
  form=row.locator('form.kri-edit')
  await form.waitFor()
  await form.locator('input').first().fill('Proposal guidance')
  await form.locator('textarea').fill('Share the first-phase scope and arrange a short working session.')
  await change(owner.page,()=>form.getByRole('button',{name:'Create review draft',exact:true}).click())
  snap=await snapshot(owner.page)
  roomSnap=roomOf(snap)
  const guidance=roomSnap.knowledgeEntries.find(entry=>entry.title==='Proposal guidance')
  assert.ok(guidance)
  assert.equal(guidance.status,'in_review')
  assert.equal(guidance.approvedBy,undefined)

  // Outcome stage: prepare an unpublished Playbook proposal changing only the qualification question.
  row=inbox.locator('[data-learning-proposal][data-learning-source="outcome_stage"]')
  await row.waitFor()
  assert.match(await row.innerText(),/Scope and deliverables question · Discovery/)
  await change(owner.page,()=>row.locator('[data-prepare-learning]').click())
  snap=await snapshot(owner.page)
  roomSnap=roomOf(snap)
  assert.ok(roomSnap.playbookProposal)
  assert.equal(roomSnap.brand.playbookConfig,undefined)
  assert.ok(!roomSnap.playbookHistory||roomSnap.playbookHistory.length===0)
  const proposed=roomSnap.playbookProposal
  assert.match(proposed.config.gapQuestions.scope.en,
    /Scope and deliverables: what specific evidence or confirmation is needed before moving this opportunity forward\?/)
  assert.match(proposed.config.gapQuestions.scope.zh,/範圍及交付：推進呢個商機之前/)
  const stageDecision=roomSnap.reviewDecisions.find(item=>item.kind==='learning'&&
    item.targetId===proposed.id&&item.action==='resolved')
  assert.ok(stageDecision)
  assert.equal(stageDecision.learningEvidence.source,'outcome_stage')
  assert.equal(stageDecision.learningEvidence.gap,'scope')
  const revisionBanner=owner.page.locator('[data-pending-playbook-revision]')
  await revisionBanner.waitFor()
  assert.match(await revisionBanner.innerText(),/Playbook revision ready for review/)
  await owner.page.screenshot({path:'test-results/phase23b-playbook-proposal.png'})

  // Playbook reload: the inbox CTA opens the pending proposal for owner review,
  // reload discards local edits, and approval publishes the reviewed draft.
  const expectedProposalQuestion='Scope and deliverables: what specific evidence or confirmation is needed before moving this opportunity forward?'
  await revisionBanner.getByRole('button',{name:'Review revision',exact:true}).click()
  const profile=owner.page.locator('.g-inline-work[data-work="profile"]')
  const studio=profile.locator('.bos-playbook')
  await studio.waitFor()
  const pendingProposal=studio.locator('.bos-playbook-proposal')
  await pendingProposal.waitFor()
  assert.match(await pendingProposal.innerText(),/Pending proposal · v1/)
  const scopeInput=studio.getByLabel('Question English Scope and deliverables',{exact:true})
  const scopeDetails=studio.locator('details:has(input[aria-label="Question English Scope and deliverables"])').first()
  await scopeDetails.locator('summary').click()
  await scopeInput.waitFor()
  assert.equal(await scopeInput.inputValue(),expectedProposalQuestion)
  assert.match(await studio.locator('.bos-playbook-turns').innerText(),
    /what specific evidence or confirmation is needed before moving this opportunity forward\?/)
  const reviewedQuestion='Scope and deliverables: what proof points should we confirm before the next discovery call?'
  await scopeInput.fill(reviewedQuestion)
  assert.equal(await scopeInput.inputValue(),reviewedQuestion)
  await studio.locator('[data-reload-proposal]').click()
  await owner.page.waitForFunction(expected=>{
    const input=document.querySelector('.g-inline-work[data-work="profile"] .bos-playbook input[aria-label="Question English Scope and deliverables"]')
    return input?.value===expected
  },expectedProposalQuestion)
  assert.match(await studio.locator('.bos-playbook-notice').filter({hasText:'Pending proposal reloaded'}).innerText(),
    /Pending proposal reloaded into the editor/)
  if(!(await scopeDetails.evaluate(element=>element.open)))await scopeDetails.locator('summary').click()
  await scopeInput.fill(reviewedQuestion)
  await scopeDetails.scrollIntoViewIfNeeded()
  await owner.page.screenshot({path:'test-results/phase23b-playbook-reload.png'})
  await change(owner.page,()=>pendingProposal.getByRole('button',{name:'Approve proposal',exact:true}).click())
  snap=await snapshot(owner.page)
  roomSnap=roomOf(snap)
  assert.equal(roomSnap.playbookProposal,undefined)
  const published=roomSnap.brand.playbookConfig
  assert.ok(published)
  assert.equal(published.version,1)
  assert.equal(published.gapQuestions.scope.en,reviewedQuestion)
  assert.equal(roomSnap.playbookHistory.length,1)
  assert.equal(roomSnap.playbookHistory[0].version,1)
  assert.equal(roomSnap.playbookHistory[0].gapQuestions.scope.en,reviewedQuestion)

  assert.deepEqual(failures,[])
  assert.deepEqual(outbound,[])
  console.log('Phase 23B learning proposals created review drafts, a linked language variant and an unpublished Playbook revision that reloaded into Playbook Studio and published the owner-reviewed draft with zero external requests and no model calls.')
}catch(error){
  console.error(failures,outbound)
  await owner?.page.screenshot({path:'test-results/phase23b-diagnostic.png'}).catch(()=>{})
  throw error
}finally{
  await browser.close()
}
