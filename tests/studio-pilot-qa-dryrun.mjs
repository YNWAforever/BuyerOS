import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

// This is an automated QA rehearsal only. It deliberately uses the unlabeled Task runner,
// never the coded human-pilot slots, and never writes to a human-pilot database.
const origin = process.env.PILOT_TEST_URL ?? 'http://127.0.0.1:55224/'
assert.match(origin, /^http:\/\/127\.0\.0\.1:5\d{4}\/$/)
assert.ok(!['55222', '55226', '55227'].includes(new URL(origin).port))
assert.equal(process.env.STUDIO_PILOT_GO ?? '', '')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const apiDir = resolve(root, 'services/api')
const python = resolve(apiDir, '.venv/Scripts/python.exe')
const runId = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = resolve(root, 'test-results/studio-pilot-qa-dryrun', runId)
mkdirSync(outDir, { recursive: true })

const PACK_META = {
  P01: { brand: 'Northstar Advisory', doc: 'northstar-advisory-brief.md', heading: 'Deliverables', c1: 'forecast model' },
  P02: { brand: 'Northstar Advisory 顧問', doc: 'northstar-advisory-brief-zh.md', heading: '交付項目', c1: '預測模型' },
  P03: { brand: 'Harbour Provisions', doc: 'harbour-provisions-brief.md', heading: 'Product range', c1: 'Organic rice snack packs' },
  P04: { brand: 'Meridian Data Partners', doc: 'meridian-data-partners-brief.md', heading: 'Partnership model', c1: 'Referral partners' },
  P05: { brand: 'Studio Willow 設計事務所', doc: 'studio-willow-brief-zh.md', heading: '月費服務範圍', c1: '20 小時品牌設計支援' },
}
const TASK_IDS = ['sourced_answer', 'shortlist', 'draft', 'opportunity', 'followup', 'buyer_switch', 'recovery']
const SALES_ASKS = {
  P01: 'What should I do next today?',
  P02: '今日最應該跟進邊個？',
  P03: 'What should I do next today?',
  P04: '今日下一 best action 係咩？',
  P05: '今日應該跟進邊個？',
}
const requestedCodes = (process.env.PILOT_QA_CODES ?? 'P01,P02,P03,P04,P05').split(',').map(value => value.trim()).filter(Boolean)
for (const code of requestedCodes) assert.ok(PACK_META[code], `Unknown QA code ${code}`)

function loadPacks() {
  const helper = [
    'import json',
    'from buyeros_api.studio_pilot.cohort_seed import SEED_PACKS, build_seed_archive',
    "print(json.dumps({p['id']: build_seed_archive(p, '2026-12-18') for p in SEED_PACKS}, ensure_ascii=False))",
  ].join('\n')
  const raw = execFileSync(python, ['-c', helper], {
    cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, PYTHONPATH: apiDir, PYTHONIOENCODING: 'utf-8' },
  })
  return JSON.parse(raw)
}
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
function compactError(error) {
  return String(error?.message ?? error).split('\n').slice(0, 5).join(' ').slice(0, 500)
}

const packs = loadPacks()
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const failures = []
const outbound = []
const results = []
let aggregateEvidence = { externalRequests: 0, modelCalls: 0, chargedMicros: 0, emailsSent: 0 }

async function makePage(code) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', locale: 'en-US', acceptDownloads: true,
  })
  await context.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
    outbound.push(`${code}:${new URL(url).origin}`)
    return route.abort()
  })
  const page = await context.newPage()
  const requests = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/')) requests.push(path)
  })
  page.setDefaultTimeout(45000)
  page.on('pageerror', error => failures.push([code, 'pageerror', error.message]))
  page.on('response', response => {
    if (response.status() < 400 || response.status() === 401) return
    failures.push([code, 'response', response.status(), new URL(response.url()).pathname])
  })
  return { context, page, requests }
}

async function signUp(page, alias) {
  await page.goto(origin)
  await page.getByRole('button', { name: /Create account|建立帳戶/ }).click()
  await page.locator('#pilot-name').fill(alias)
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await page.locator('.g-composer textarea').waitFor()
  await page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
}

async function installSeedPack(page, archive) {
  const saved = await page.evaluate(async pack => {
    const snapshot = await (await fetch('/api/pilot/workspace', { cache: 'no-store', credentials: 'same-origin' })).json()
    const response = await fetch('/api/pilot/workspace', {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Pilot-Request': '1' },
      body: JSON.stringify({ actorId: snapshot.actor.id, expected: snapshot.revision, operation: crypto.randomUUID(), archive: pack }),
    })
    return { status: response.status, body: await response.text(), hadArchive: snapshot.archive !== null }
  }, archive)
  assert.equal(saved.status, 200, `Could not install QA archive: ${saved.body.slice(0, 180)}`)
  assert.equal(saved.hadArchive, false)
  await page.reload()
  await page.locator('.g-composer textarea').waitFor()
  await page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
}

async function workspaceInfo(page) {
  return page.evaluate(async () => {
    const snapshot = await (await fetch('/api/pilot/workspace', { cache: 'no-store', credentials: 'same-origin' })).json()
    const room = snapshot.archive?.rooms?.[0] ?? {}
    return {
      rooms: snapshot.archive?.rooms?.length ?? 0,
      brand: room.brand?.name, brandId: room.brand?.id, playbook: room.brand?.playbook,
      brandTone: room.brand?.tone,
      lang: snapshot.archive?.lang, docName: room.documents?.[0]?.name,
      buyerNames: (room.manual ?? []).map(buyer => buyer.name),
      draftCount: room.drafts?.length ?? 0, opportunityCount: room.opportunities?.length ?? 0,
      threadCount: room.threads?.length ?? 0,
      drafts: (room.drafts ?? []).map(draft => ({
        id: draft.id, buyerId: draft.buyerId, version: draft.version, subject: draft.subject, body: draft.body,
      })).sort((left, right) => left.id.localeCompare(right.id)),
      opportunities: (room.opportunities ?? []).map(deal => ({
        id: deal.id, name: deal.name,
        events: (deal.events ?? []).map(event => ({
          id: event.id, kind: event.kind, stage: event.stage ?? null, note: event.note ?? null,
          subject: event.subject ?? null, body: event.body ?? null, language: event.language ?? null,
        })),
      })).sort((left, right) => left.id.localeCompare(right.id)),
      followups: (room.followups ?? []).map(record => ({
        dealId: record.dealId, eventId: record.eventId, dueDate: record.dueDate,
        status: record.status, result: record.result ?? null, simulation: Boolean(record.simulation),
      })),
      buyerNotes: (room.buyerNotes ?? []).map(note => ({
        buyerId: note.buyerId, topics: note.topics, detail: note.detail, timing: note.timing,
      })),
      proposalBriefs: (room.proposalBriefs ?? []).map(brief => ({
        id: brief.id, buyerId: brief.buyerId, dealId: brief.dealId, title: brief.title,
        assumptions: brief.assumptions, scope: brief.scope, version: brief.version,
      })),
    }
  })
}

async function pilotPanel(page) {
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  if (await panel.count()) return panel
  const rail=page.locator('.g-rail')
  const more=rail.locator('[data-rail-more]')
  if(await more.count()&&!(await more.evaluate(node=>node.open)))await more.locator('summary').click()
  await rail.getByRole('button', { name: /^(Pilot session|試用任務)$/ }).click()
  await panel.waitFor()
  return panel
}
async function closePanel(page) {
  const panel = page.locator('.g-inline-work')
  if (await panel.count()) {
    await panel.getByRole('button', { name: /^(Close|關閉)$/ }).click()
    await panel.waitFor({ state: 'detached' })
  }
}
async function saved(page) {
  await page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
}
const putWait = page => page.waitForResponse(response =>
  response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')

async function submitComposer(page) {
  const composer = page.locator('.g-composer textarea')
  const cleared = page.waitForFunction(() => {
    const el = document.querySelector('.g-composer textarea')
    return !!el && !document.querySelector('.g-planning') && el.value === ''
  }, undefined, { timeout: 30000 })
  await composer.press('Enter')
  await cleared
  await page.locator('.g-answer').waitFor({ state: 'visible' })
}

async function recordCurrent(panel, taskId) {
  await panel.locator(`[data-session-current="${taskId}"]`).waitFor()
  await panel.locator('[data-record-assistance="unaided"]').click()
  const nextIndex = TASK_IDS.indexOf(taskId) + 1
  if (nextIndex < TASK_IDS.length) await panel.locator(`[data-session-current="${TASK_IDS[nextIndex]}"]`).waitFor()
}

async function askSalesAdvice(page, requests, prompt, expected) {
  const plansBefore = requests.filter(path => path === '/api/pilot/plan').length
  await page.locator('.g-composer textarea').fill(prompt)
  await submitComposer(page)
  let selector = `[data-sales-advice][data-advice-kind="${expected.kind}"]`
  if (expected.intent) selector += `[data-advice-intent="${expected.intent}"]`
  if (expected.state) selector += `[data-advice-state="${expected.state}"]`
  const card = page.locator(selector)
  await card.waitFor()
  assert.equal(requests.filter(path => path === '/api/pilot/plan').length, plansBefore,
    `Local sales advice must not call the planner: ${prompt}`)
  await saved(page)
  return card
}

async function verifySalesAdvice(page, requests, code, focusedBuyer, pack) {
  const prompt = SALES_ASKS[code]
  const threadUrl = page.url()
  const plansBefore = requests.filter(path => path === '/api/pilot/plan').length
  let card = await askSalesAdvice(page, requests, prompt, { kind: 'items', intent: 'next_action', state: 'act' })
  assert.equal(await card.getAttribute('data-advice-mode'), 'local')
  assert.equal(await card.getAttribute('data-model-call'), 'no')
  const first = card.locator('[data-sales-advice-item]').first()
  await first.waitFor()
  assert.equal(await card.locator('[data-sales-advice-item]').count(), 1)
  assert.equal(await first.getAttribute('data-advice-reason'), 'today')
  assert.equal(await first.getAttribute('data-advice-action'), 'prepare_followup')
  const firstText = (await first.innerText()).replace(/\s+/g, ' ')
  const cardText = (await card.innerText()).replace(/\s+/g, ' ')
  assert.match(firstText, new RegExp(escapeRegExp(focusedBuyer)))
  assert.match(firstText, pack.lang === 'zh' ? /今日到期.*準備跟進/ : /Due today.*Prepare follow-up/)
  assert.match(cardText, pack.lang === 'zh' ? /本機銷售排序 · 未呼叫模型/ : /Local sales ranking · No model call/)
  assert.match(cardText, pack.lang === 'zh' ? /確認前唔會改動任何資料/ : /Nothing changes until you confirm/)
  assert.doesNotMatch(cardText, /\$\{/)
  assert.equal(await page.locator('.g-bubble.assistant').filter({ hasText: 'Suggested next move:' }).count(), 0,
    'The current rich card must not be duplicated as a plain summary bubble')
  assert.equal(page.url(), threadUrl)
  if (code === 'P01') await card.screenshot({ path: resolve(outDir, `${code}-sales-advice.png`) })
  if (code === 'P02') await card.screenshot({ path: resolve(outDir, `${code}-sales-advice-zh.png`) })
  if (code === 'P01') {
    await card.locator('[data-sales-advice-open-today]').click()
    await page.locator('.g-inline-work[data-work="today"]').waitFor()
    await page.locator('[data-sales-focus]').waitFor()
    await closePanel(page)
    assert.equal(page.url(), threadUrl)
    await card.locator('[data-sales-advice-item]').first().locator('[data-sales-advice-select]').click()
    const confirmBox=card.locator('[data-advice-confirm]')
    await confirmBox.waitFor()
    assert.equal(await confirmBox.getAttribute('data-confirm-action'), 'prepare_followup')
    assert.match(await confirmBox.innerText(), /Nothing is drafted, saved or sent automatically/)
    await card.locator('[data-advice-cancel]').click()
    await confirmBox.waitFor({ state: 'detached' })
    assert.equal(await card.locator('[data-advice-receipt]').count(), 0)
    await card.locator('[data-sales-advice-item]').first().locator('[data-sales-advice-select]').click()
    await confirmBox.locator('[data-advice-confirm-action]').click()
    const prepareReceipt=card.locator('[data-advice-receipt]')
    await prepareReceipt.waitFor()
    assert.match(await prepareReceipt.innerText(), /Follow-up instruction placed in the composer/)
    const afterPrepare=await page.locator('.g-composer textarea').inputValue()
    assert.match(afterPrepare, new RegExp(escapeRegExp(focusedBuyer.split(' · ')[0])))
    await saved(page)
    await page.locator('.g-composer textarea').fill('')
    await saved(page)
    card = await askSalesAdvice(page, requests, 'Who needs a reply?', { kind: 'items', intent: 'replies', state: 'clear' })
    await card.locator('[data-advice-empty]').waitFor()
    assert.match(await card.innerText(), /No buyer replies are waiting for review/)
    card = await askSalesAdvice(page, requests, 'What should I do next for Nonexistent Buyer?', {
      kind: 'clarify', intent: 'clarify', state: 'unknown_buyer',
    })
    assert.match(await card.innerText(), /Nonexistent Buyer.*No other buyer was guessed/s)
    card = await askSalesAdvice(page, requests, `What should I do next for ${focusedBuyer.split(' · ')[0]}?`, {
      kind: 'items', intent: 'buyer_next', state: 'act',
    })
    assert.match(await card.innerText(), new RegExp(escapeRegExp(focusedBuyer)))
    assert.equal(await page.locator('.g-bubble.assistant').filter({ hasText: 'Suggested next move:' }).count(), 1,
      'Earlier local advice remains readable as a plain archived answer')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 2), true)
    await card.screenshot({ path: resolve(outDir, `${code}-sales-advice-buyer-390.png`) })
    await page.setViewportSize({ width: 1440, height: 1000 })
    const beforeReload = requests.filter(path => path === '/api/pilot/plan').length
    await page.reload()
    await page.locator('.g-composer textarea').waitFor()
    card = page.locator('[data-sales-advice][data-advice-intent="buyer_next"]')
    await card.waitFor()
    await saved(page)
    assert.equal(await card.getAttribute('data-advice-state'), 'act')
    assert.match(await card.innerText(), new RegExp(escapeRegExp(focusedBuyer)))
    assert.equal(page.url(), threadUrl)
    assert.equal(requests.filter(path => path === '/api/pilot/plan').length, beforeReload)
  }
  if (code === 'P03') {
    await card.locator('[data-sales-advice-item]').first().locator('[data-sales-advice-select]').click()
    const confirmBox=card.locator('[data-advice-confirm]')
    await confirmBox.waitFor()
    await confirmBox.locator('[data-advice-schedule-toggle]').click()
    const futureDate=await page.evaluate(()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Singapore'})
      .format(new Date(Date.now()+4*86400000)))
    await confirmBox.locator('[data-advice-date]').fill(futureDate)
    const expectedDate=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
      .format(new Date(futureDate+'T00:00:00Z'))
    assert.match(await confirmBox.innerText(), new RegExp(escapeRegExp(expectedDate)))
    await card.screenshot({ path: resolve(outDir, `${code}-sales-advice-confirm.png`) })
    await confirmBox.locator('[data-advice-confirm-action]').click()
    const adviceRoot=page.locator('[data-sales-advice]')
    await adviceRoot.locator('[data-advice-receipt]').waitFor()
    assert.match(await adviceRoot.locator('[data-advice-receipt]').innerText(), /Follow-up scheduled/)
    await saved(page)
    const scheduled=await workspaceInfo(page)
    assert.equal(scheduled.followups.filter(record=>record.status==='open'&&record.dueDate===futureDate).length,1)
    await adviceRoot.screenshot({ path: resolve(outDir, `${code}-sales-advice-receipt.png`) })
    assert.equal(requests.filter(path => path === '/api/pilot/plan').length, plansBefore)
  }
  assert.equal(requests.filter(path => path === '/api/pilot/plan').length, plansBefore)
  return {
    prompt, language: pack.lang, sameThread: true, noPlannerRequest: true, persistedOnReload: code === 'P01',
    prepareConfirmed: code === 'P01', scheduleConfirmed: code === 'P03',
    replyEmptyChecked: code === 'P01', unknownBuyerClarified: code === 'P01', knownBuyerChecked: code === 'P01',
  }
}

async function verifyReplyToAction(page, requests, replyBuyerName) {
  const plansBefore=requests.filter(path=>path==='/api/pilot/plan').length
  const originalUrl=page.url()
  await page.locator('.g-composer textarea').fill(`What about ${replyBuyerName}?`)
  await submitComposer(page)
  const brief=page.locator(`[data-brief-buyer="${replyBuyerName}"]`)
  await brief.waitFor()
  await saved(page)
  await brief.locator('[data-brief-analyze]').click()
  const panel=page.locator('.g-inline-work[data-work="buyerReply"]')
  await panel.waitFor()
  assert.equal(await panel.locator('select').first().locator('option:checked').innerText(),replyBuyerName)
  const replyText='The 10kg pack is too large for our shelves. Could you offer 2kg and 5kg retail packs with indicative pricing?'
  await panel.locator('textarea').first().fill(replyText)
  await panel.getByRole('button',{name:'Analyze privately',exact:true}).click()
  const board=page.locator('[data-reply-action-board]')
  await board.waitFor()
  await saved(page)
  const more=page.locator('[data-reply-more]')
  assert.equal(await more.evaluate(node=>node.open),false)
  await board.locator('[data-jump-to-reply]').click()
  assert.equal(await page.locator('.gb-write:focus').count(),1)
  await more.locator('summary').click()
  const tone=more.getByRole('combobox',{name:'Tone',exact:true})
  await tone.selectOption('direct')
  await more.locator('summary').click()
  assert.match(await page.locator('[data-reply-context]').innerText(),/Direct/)
  assert.equal(await more.evaluate(node=>node.open),false)
  const existingOpportunities=(await workspaceInfo(page)).opportunities
  assert.equal(await board.locator('[data-reply-instruction-warning]').count(),0)
  for(const signal of ['oversize','sizes','pricing']){
    assert.equal(await board.locator(`[data-evidence-explicit] [data-evidence-signal="${signal}"]`).count(),1,`evidence ${signal}`)
  }
  assert.match(await board.locator('[data-evidence-inferred]').innerText(),/Pack options|quantities/i)
  assert.match(await board.locator('[data-evidence-missing]').innerText(),/No price|commercial commitment/i)
  const oversize=board.locator('[data-memory-proposal][data-memory-key="oversize"]')
  await oversize.waitFor()
  assert.equal(await oversize.getAttribute('data-memory-status'),'proposed')
  const custom='Prefers smaller retail packs for Hong Kong shops'
  await oversize.locator('[data-memory-value]').fill(custom)
  const pricingMemory=board.locator('[data-memory-proposal][data-memory-key="pricing"]')
  await pricingMemory.locator('[data-memory-skip]').click()
  await board.locator('[data-memory-proposal][data-memory-key="pricing"][data-memory-status="skipped"]').waitFor()
  await oversize.locator('[data-memory-accept]').click()
  await board.locator('[data-memory-proposal][data-memory-key="oversize"][data-memory-status="edited"]').waitFor()
  await saved(page)
  await page.waitForFunction(()=>{
    const input=document.querySelector('.gb-review [data-reply-signal="pricing"]')
    return Boolean(input&&input.disabled&&!input.checked)
  })
  let create=board.locator('[data-create-opportunity][data-create-lane="pack"]')
  await create.waitFor()
  assert.equal(await create.locator('[data-new-opportunity-stage]').inputValue(),'quotation')
  const opportunityName='QA Retail Trial Packs'
  await create.locator('[data-new-opportunity-name]').fill(opportunityName)
  await create.locator('[data-create-opportunity-confirm]').click()
  const linked=board.locator('[data-created-opportunity-receipt]')
  await linked.waitFor()
  await saved(page)
  assert.match(await linked.innerText(),new RegExp(escapeRegExp(opportunityName)))
  assert.match(await page.locator('[data-reply-context]').innerText(),/QA Retail Trial Packs/)
  assert.doesNotMatch(await page.locator('[data-reply-context]').innerText(),/pricing|10\s*kg/i)
  let info=await workspaceInfo(page)
  let created=info.opportunities.find(opportunity=>opportunity.name===opportunityName)
  assert.ok(created,'confirmed new opportunity is saved')
  assert.equal(created.events.length,1)
  assert.equal(created.events[0].kind,'update')
  assert.equal(created.events[0].stage,'quotation')
  assert.match(info.buyerNotes.map(note=>note.detail).join('\n'),new RegExp(escapeRegExp(custom)))
  assert.doesNotMatch(info.buyerNotes.map(note=>note.detail).join('\n'),/pricing or order-volume questions/i)
  assert.equal(await board.locator('[data-create-opportunity][data-create-lane="pack"]').count(),0)
  await board.screenshot({ path:resolve(outDir,'P03-reply-action-confirmed.png') })
  await page.setViewportSize({ width:390, height:844 })
  assert.equal(await board.evaluate(node=>node.scrollWidth<=node.clientWidth+2),true)
  assert.equal(await page.locator('.gb-review').evaluate(node=>node.scrollWidth<=node.clientWidth+2),true)
  await board.screenshot({ path:resolve(outDir,'P03-reply-action-390.png') })
  await page.locator('.gb-review').screenshot({path:resolve(outDir,'P03-reply-options-390.png')})
  await page.setViewportSize({ width:1440, height:1000 })
  await page.locator('.g-composer textarea').waitFor()
  const replyButton=page.getByRole('button',{name:'Prepare private reply',exact:true})
  await replyButton.waitFor()
  assert.equal(await page.locator('[data-reply-strategy]').count(),3)
  assert.match(await page.locator('[data-reply-strategy="followup"] [data-reply-uses]').innerText(),/2 kg|Requested pack sizes/)
  assert.equal(await replyButton.isEnabled(),true)
  await replyButton.click()
  const replyBody=page.getByRole('textbox',{name:'Reply body',exact:true})
  await replyBody.waitFor()
  await saved(page)
  const generated=await replyBody.inputValue()
  assert.match(generated,/2\s*kg.*5\s*kg/i)
  assert.doesNotMatch(generated,/10\s*kg/i)
  assert.doesNotMatch(generated,/pricing|price|報價|indicative/i)
  assert.doesNotMatch(generated,new RegExp(escapeRegExp(custom)))
  assert.equal(await page.locator('.gb-review [data-reply-signal="pricing"]').isChecked(),false)
  const saveUnder=page.getByRole('combobox',{name:'Save under',exact:true})
  assert.equal(await saveUnder.locator('option:checked').innerText(),opportunityName)
  const edited=generated+'\n\nPS: QA manual follow-up edit.'
  await replyBody.fill(edited)
  await page.getByRole('button',{name:'Save reply draft',exact:true}).click()
  await page.getByRole('button',{name:'Private draft saved',exact:true}).waitFor()
  await saved(page)
  info=await workspaceInfo(page)
  let savedOpportunity=info.opportunities.find(opportunity=>opportunity.name===opportunityName)
  assert.equal(savedOpportunity.events.length,2)
  assert.equal(savedOpportunity.events[1].kind,'draft')
  assert.equal(savedOpportunity.events[1].body,edited)
  const threadUrl=page.url()
  assert.equal(threadUrl,originalUrl)
  const beforeReload=requests.filter(path=>path==='/api/pilot/plan').length
  assert.equal(beforeReload,plansBefore+2,'Only the existing reply analysis and private draft planning calls were used')
  await page.reload()
  await page.locator('.g-composer textarea').waitFor()
  const restored=page.locator('[data-reply-action-board]')
  await restored.waitFor()
  await saved(page)
  assert.equal(page.url(),threadUrl)
  assert.equal(requests.filter(path=>path==='/api/pilot/plan').length,beforeReload)
  assert.equal(await restored.locator('[data-memory-proposal][data-memory-key="oversize"]').getAttribute('data-memory-status'),'edited')
  assert.match(await restored.locator('[data-memory-proposal][data-memory-key="oversize"]').innerText(),new RegExp(escapeRegExp(custom)))
  assert.equal(await restored.locator('[data-memory-proposal][data-memory-key="pricing"]').getAttribute('data-memory-status'),'skipped')
  assert.match(await restored.locator('[data-created-opportunity-receipt]').innerText(),new RegExp(escapeRegExp(opportunityName)))
  assert.equal(await restored.locator('[data-create-opportunity][data-create-lane="pack"]').count(),0)
  assert.equal(await page.locator('.gb-review [data-reply-signal="pricing"]').isChecked(),false)
  info=await workspaceInfo(page)
  savedOpportunity=info.opportunities.find(opportunity=>opportunity.name===opportunityName)
  assert.equal(savedOpportunity.events.length,2)
  assert.equal(savedOpportunity.events[1].body,edited)
  assert.equal(info.opportunities.filter(opportunity=>opportunity.name===opportunityName).length,1)
  assert.deepEqual(info.opportunities.filter(opportunity=>existingOpportunities.some(existing=>existing.id===opportunity.id)),
    existingOpportunities,'Existing opportunities stay unchanged')
  return {
    buyer:replyBuyerName, evidenceSignals:['oversize','sizes','pricing'], memoryAcceptedWithEdit:true,
    memorySkipped:'pricing', opportunityCreated:opportunityName, draftVersionSaved:true, persistedOnReload:true,
    draftDoesNotCiteSkippedPricing:true, existingOpportunitiesUnchanged:true, sourceReply:replyText, moreOptionsChecked:true,
    sameThreadFromBrief:true,correctBuyerPreselected:true,
  }
}

async function salesRecords(page){
  return page.evaluate(async()=>{
    const snapshot=await (await fetch('/api/pilot/workspace',{cache:'no-store',credentials:'same-origin'})).json()
    const room=snapshot.archive.rooms[0]
    return {
      active:room.active,brand:room.brand,buyers:room.manual,memories:room.memories,notes:room.buyerNotes,
      drafts:room.drafts,opportunities:room.opportunities,followups:room.followups,cadence:room.cadenceEvents,
      proposalBriefs:room.proposalBriefs??[],
      work:room.threads.map(({id,pending,working,changes,plan})=>({id,pending,working,changes,
        ...(plan?.assistant?.reply?{review:plan}:{})})).sort((left,right)=>left.id.localeCompare(right.id)),
    }
  })
}

async function verifyDebrief(page,requests,buyer){
  const before=await salesRecords(page)
  const url=page.url()
  const plans=requests.filter(path=>path==='/api/pilot/plan').length
  await page.locator('.g-composer textarea').fill(`Debrief ${buyer}: They prefer smaller retail packs. They asked for a quote. Follow up next week.`)
  await submitComposer(page)
  const card=page.locator('[data-post-call="call"]')
  await card.waitFor()
  await saved(page)
  assert.equal(page.url(),url)
  assert.equal(requests.filter(path=>path==='/api/pilot/plan').length,plans)
  assert.equal(await card.locator('[data-post-call-proposal]').count(),4)
  await card.locator('[data-post-call-proposal="memory"] [data-post-call-confirm]').click()
  await card.locator('[data-post-call-proposal="memory"][data-post-call-state="accepted"]').waitFor()
  await saved(page)
  await card.locator('[data-post-call-proposal="opportunity"] [data-post-call-confirm]').click()
  await card.locator('[data-post-call-proposal="opportunity"][data-post-call-state="accepted"]').waitFor()
  await saved(page)
  await card.locator('[data-post-call-proposal="followup"] [data-post-call-confirm]').click()
  await card.locator('[data-post-call-proposal="followup"][data-post-call-state="accepted"]').waitFor()
  await saved(page)
  await card.locator('[data-post-call-proposal="draft"] [data-post-call-skip]').click()
  await card.locator('[data-post-call-proposal="draft"][data-post-call-state="skipped"]').waitFor()
  await saved(page)
  const after=await salesRecords(page)
  assert.equal(after.drafts.length,before.drafts.length)
  assert.deepEqual(after.drafts,before.drafts)
  assert.equal(after.notes.length,before.notes.length+1)
  assert.match(after.notes[0].detail,/smaller retail packs/)
  const priorDeal=before.opportunities.find(deal=>deal.buyerId===before.buyers.find(person=>person.name===buyer).id)
  const updated=after.opportunities.find(deal=>deal.id===priorDeal.id)
  assert.match(updated.events.at(-1).stage,/proposal|quotation/)
  assert.match(updated.events.at(-1).note,/smaller retail packs/)
  assert.equal(after.followups.length,before.followups.length+1)
  assert.equal(after.followups.at(-1).status,'open')
  assert.equal(after.work.length,before.work.length)
  await card.screenshot({path:resolve(outDir,'P03-debrief.png')})
  await page.reload()
  const restored=page.locator('[data-post-call="call"]')
  await restored.waitFor()
  await saved(page)
  assert.equal(await restored.locator('[data-post-call-proposal="memory"]').getAttribute('data-post-call-state'),'accepted')
  assert.equal(await restored.locator('[data-post-call-proposal="draft"]').getAttribute('data-post-call-state'),'skipped')
  assert.deepEqual(await salesRecords(page),after)
  await page.locator('.g-composer textarea').fill(`Should I nudge ${buyer}?`)
  await submitComposer(page)
  const nudge=page.locator('[data-brief-nudge]')
  await nudge.waitFor()
  assert.equal(await nudge.getAttribute('data-nudge-kind'),'wait')
  assert.equal(await nudge.locator('[data-brief-nudge-text]').count(),0)
  return {buyer,confirmed:['memory','opportunity','followup'],skipped:['draft'],reloaded:true,noChaseBeforeDate:true,plannerRequests:0}
}

async function verifyProposalBrief(page,requests,buyer){
  const before=await salesRecords(page)
  const url=page.url()
  const plans=requests.filter(path=>path==='/api/pilot/plan').length
  await page.locator('.g-composer textarea').fill(`Prepare a proposal brief for ${buyer}`)
  await submitComposer(page)
  const card=page.locator('[data-proposal-brief="draft"]')
  await card.waitFor()
  await saved(page)
  assert.equal(page.url(),url)
  assert.equal(requests.filter(path=>path==='/api/pilot/plan').length,plans)
  const confirmed=await card.locator('[data-proposal-confirmed]').inputValue()
  assert.match(confirmed,/smaller retail packs/i)
  const assumptions=await card.locator('[data-proposal-assumptions]').inputValue()
  assert.match(assumptions,/(No price, stock, delivery date|價錢、存貨、交期)/)
  assert.doesNotMatch(await card.innerText(),/Golden Resources|Thai rice|guaranteed delivery/i)
  assert.equal(await card.locator('[data-proposal-save]').isEnabled(),true)
  await card.locator('[data-proposal-assumptions]').fill(assumptions+'\nQA explicit assumption: timeline starts after written confirmation.')
  await card.locator('[data-proposal-save]').click()
  const savedCard=page.locator('[data-proposal-brief="saved"]')
  await savedCard.waitFor()
  await savedCard.locator('[data-proposal-saved]').waitFor()
  await saved(page)
  let info=await workspaceInfo(page)
  assert.equal(info.proposalBriefs.length,1)
  assert.match(info.proposalBriefs[0].assumptions,/QA explicit assumption/)
  assert.equal(info.draftCount,before.drafts.length)
  const afterSave=await salesRecords(page)
  assert.deepEqual(afterSave.drafts,before.drafts)
  assert.deepEqual(afterSave.opportunities,before.opportunities)
  assert.deepEqual(afterSave.notes,before.notes)
  const futureDate=await page.evaluate(()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Singapore'})
    .format(new Date(Date.now()+6*86400000)))
  await savedCard.locator('[data-proposal-date]').fill(futureDate)
  await savedCard.locator('[data-proposal-schedule]').click()
  await savedCard.locator('[data-proposal-scheduled]').waitFor()
  await saved(page)
  const afterSchedule=await salesRecords(page)
  assert.equal(afterSchedule.followups.length,before.followups.length+1)
  assert.equal(afterSchedule.followups.at(-1).dueDate,futureDate)
  assert.equal(afterSchedule.followups.at(-1).status,'open')
  const wording=await savedCard.locator('[data-proposal-wording]').inputValue()
  assert.match(wording,new RegExp(escapeRegExp(buyer)))
  assert.match(wording,/smaller retail packs/i)
  assert.match(wording,new RegExp(escapeRegExp(futureDate)))
  assert.doesNotMatch(wording,/Golden Resources|Thai rice|guaranteed/i)
  await savedCard.locator('[data-proposal-use-wording]').click()
  assert.equal(await page.locator('.g-composer textarea').inputValue(),wording)
  await page.locator('.g-composer textarea').fill('')
  await saved(page)
  await savedCard.screenshot({path:resolve(outDir,'P01-proposal-brief.png')})
  const beforeReload=requests.filter(path=>path==='/api/pilot/plan').length
  await page.reload()
  const restored=page.locator('[data-proposal-brief="saved"]')
  await restored.waitFor()
  await saved(page)
  assert.equal(page.url(),url)
  assert.equal(requests.filter(path=>path==='/api/pilot/plan').length,beforeReload)
  assert.match(await restored.innerText(),/QA explicit assumption/)
  assert.equal(await restored.locator('[data-proposal-saved]').count(),1)
  assert.match(await restored.locator('[data-proposal-scheduled]').innerText(),new RegExp(escapeRegExp(futureDate)))
  const final=await workspaceInfo(page)
  assert.equal(final.proposalBriefs.length,1)
  assert.equal(final.draftCount,before.drafts.length)
  assert.equal(final.followups.at(-1).dueDate,futureDate)
  assert.equal(await page.locator('.g-composer textarea').inputValue(),'')
  const firstVersion=final.proposalBriefs[0]
  await page.locator('[data-rail-daily="today"]').click()
  const todayPanel=page.locator('.g-inline-work[data-work="today"]')
  await todayPanel.waitFor()
  const reminder=todayPanel.locator(`[data-proposal-followup="${firstVersion.id}"]`)
  await reminder.waitFor()
  assert.equal(await reminder.getAttribute('data-proposal-followup-status'),'waiting')
  assert.equal(await reminder.locator('[data-proposal-followup-action="compose"]').count(),0)
  await reminder.screenshot({path:resolve(outDir,'P01-proposal-followup-waiting.png')})
  await closePanel(page)
  await page.locator('.g-composer textarea').fill(`Debrief ${buyer}: They want weekly reporting updates.`)
  await submitComposer(page)
  const debriefAgain=page.locator('[data-post-call="call"]')
  await debriefAgain.waitFor()
  await debriefAgain.locator('[data-post-call-proposal="memory"] [data-post-call-confirm]').click()
  await debriefAgain.locator('[data-post-call-proposal="memory"][data-post-call-state="accepted"]').waitFor()
  for(const id of ['opportunity','followup','draft']){
    await debriefAgain.locator(`[data-post-call-proposal="${id}"] [data-post-call-skip]`).click()
    await debriefAgain.locator(`[data-post-call-proposal="${id}"][data-post-call-state="skipped"]`).waitFor()
  }
  await saved(page)
  await page.locator('.g-composer textarea').fill(`Prepare a proposal brief for ${buyer}`)
  await submitComposer(page)
  const changeCard=page.locator('[data-proposal-brief="saved"]')
  await changeCard.locator('[data-proposal-changes]').waitFor()
  const changeText=await changeCard.locator('[data-proposal-changes]').innerText()
  assert.match(changeText,/weekly reporting updates/i)
  await changeCard.locator('[data-proposal-changes]').screenshot({path:resolve(outDir,'P01-proposal-changes.png')})
  await changeCard.locator('[data-proposal-update]').click()
  await page.locator('[data-proposal-brief="draft"][data-proposal-updating="true"]').waitFor()
  assert.match(await page.locator('[data-proposal-confirmed]').inputValue(),/weekly reporting updates/i)
  await page.locator('[data-proposal-save]').click()
  await page.locator('[data-proposal-brief="saved"] [data-proposal-saved]').waitFor()
  await saved(page)
  const updated=await workspaceInfo(page)
  assert.equal(updated.proposalBriefs.length,2)
  assert.deepEqual(updated.proposalBriefs.map(item=>item.version),[2,1])
  const original=updated.proposalBriefs.find(item=>item.id===firstVersion.id)
  const newest=updated.proposalBriefs.find(item=>item.version===2)
  assert.equal(original.scope,firstVersion.scope)
  assert.match(newest.scope,/weekly reporting updates/i)
  assert.match(newest.assumptions,/QA explicit assumption/)
  assert.equal(updated.draftCount,before.drafts.length)
  assert.equal(updated.followups.at(-1).dueDate,futureDate)
  assert.equal(requests.filter(path=>path==='/api/pilot/plan').length,plans)
  assert.equal(page.url(),url)
  return {buyer,confirmedFromRecords:true,editedAndSaved:true,existingDraftsIntact:true,
    scheduledDate:futureDate,groundedWording:true,reloaded:true,plannerRequests:0,
    todayWaitingChecked:true,changeDetected:true,newVersion:2,oldVersionIntact:true}
}

async function verifyBuyerBrief(page,requests,code,first,second,zh,afterReply=false){
  const threadUrl=page.url()
  const before=await salesRecords(page)
  const plans=()=>requests.filter(path=>path==='/api/pilot/plan').length
  const initialPlans=plans()
  const ask=async(text,mode,name=first)=>{
    if(text){
      await page.locator('.g-composer textarea').fill(text)
      await submitComposer(page)
    }else {
      const more=page.locator('[data-brief-more]')
      if(await more.count()&&!(await more.evaluate(node=>node.open)))await more.locator('summary').click()
      await page.locator(`[data-brief-ask="${mode}"]`).click()
    }
    const card=page.locator(`[data-buyer-brief="${mode}"]`)
    await card.waitFor({timeout:10000})
    await saved(page)
    assert.equal(page.url(),threadUrl)
    assert.equal(plans(),initialPlans,`No planner request expected for ${text}`)
    if(mode!=='clarify')assert.equal(await card.getAttribute('data-brief-buyer'),name)
    assert.equal(await page.locator('[data-reply-action-board]').count(),0)
    return card
  }
  const title=afterReply?'P03-reply':code
  const prompt=zh?`${first} 而家點？`:`Where are we with ${first}?`
  const card=await ask(prompt,'status')
  const expected=afterReply?'draft':code==='P03'?'scheduled':'due'
  assert.equal(await card.getAttribute('data-momentum'),expected)
  assert.equal(await card.getAttribute('data-simple'),'true')
  assert.equal(await card.locator('[data-brief-primary]').count(),1)
  assert.equal(await page.locator('[data-brief-more]').evaluate(node=>node.open),false)
  assert.equal(await page.locator('[data-brief-ask]:visible').count(),1)
  assert.equal(await page.locator('[data-rail-more]').count(),1)
  if(await page.locator('[data-rail-more]').evaluate(node=>node.open))await page.locator('[data-rail-more] summary').click()
  assert.equal(await page.locator('[data-rail-more]').evaluate(node=>node.open),false)
  assert.equal(await page.locator('[data-rail-daily]:visible').count(),3)
  assert.equal(await page.locator('[data-quick-actions]').count(),1)
  assert.equal(await page.locator('[data-quick-action]:visible').count(),3)
  await page.locator('[data-view-toggle]').click()
  await page.locator('[data-buyer-brief="status"][data-simple="false"]').waitFor()
  assert.equal(await page.locator('[data-brief-ask]:visible').count(),7)
  assert.equal(await page.locator('[data-brief-primary]').count(),0)
  assert.equal(await page.locator('[data-rail-more]').count(),0)
  assert.equal(await page.locator('[data-rail-daily]:visible').count(),3)
  await page.locator('[data-view-toggle]').click()
  await page.locator('[data-buyer-brief="status"][data-simple="true"]').waitFor()
  assert.equal(await page.locator('[data-rail-more]').count(),1)
  const firstText=await card.innerText()
  const reason=await card.locator('[data-brief-reason]').innerText()
  assert.match(reason,afterReply?/Draft saved/:code==='P03'?/Next follow-up/:/today|今日/i)
  const buyer=before.buyers.find(item=>item.name===first)
  const firstDeal=before.opportunities.find(item=>item.buyerId===buyer.id)
  assert.match(firstText,new RegExp(escapeRegExp(firstDeal.name)))
  const latestDraft=afterReply?firstDeal.events.at(-1):before.drafts.find(item=>item.buyerId===buyer.id)
  assert.ok(latestDraft?.subject)
  assert.match(await card.locator('[data-brief-draft]').innerText(),new RegExp(escapeRegExp(latestDraft.subject)))
  if(afterReply){
    assert.match(await card.locator('[data-brief-memory]').innerText(),/Prefers smaller retail packs for Hong Kong shops/)
    assert.doesNotMatch(firstText,/PS: QA manual|pricing or order-volume|10\s*kg/i)
  }
  await card.screenshot({path:resolve(outDir,`${title}-brief.png`)})
  for(const width of [768,390]){
    await page.setViewportSize({width,height:844})
    assert.equal(await card.evaluate(node=>node.scrollWidth<=node.clientWidth+2),true)
    if(width===390)await card.screenshot({path:resolve(outDir,`${title}-brief-390.png`)})
  }
  const why=await ask(zh?'點解？':'Why?','why')
  assert.ok((await why.locator('[data-brief-reason]').innerText()).includes(reason))
  const missing=await ask('仲差咩？','missing')
  assert.ok((await missing.locator('[data-brief-missing]').innerText()).trim())
  const history=await ask(zh?'之前講過咩？':'What happened last time?','history')
  assert.match(await history.locator('[data-brief-history]').innerText(),new RegExp(escapeRegExp(firstDeal.name)))
  await history.screenshot({path:resolve(outDir,`${title}-brief-history-390.png`)})
  await page.reload()
  await page.locator('[data-buyer-brief="history"]').waitFor()
  await saved(page)
  assert.equal(page.url(),threadUrl)
  assert.equal(await page.locator('[data-buyer-brief]').getAttribute('data-brief-buyer'),first)
  const switched=await ask(zh?`咁${second}呢？`:`What about ${second}?`,'status',second)
  const secondId=before.buyers.find(item=>item.name===second).id
  const secondDeals=before.opportunities.filter(deal=>deal.buyerId===secondId).map(deal=>deal.id)
  assert.deepEqual(await switched.locator('[data-brief-deal]').evaluateAll(rows=>rows.map(row=>row.dataset.briefDeal)),secondDeals)
  const secondDraft=before.drafts.find(item=>item.buyerId===secondId)
  assert.match(await switched.locator('[data-brief-draft]').innerText(),new RegExp(escapeRegExp(secondDraft.subject)))
  assert.doesNotMatch(await switched.innerText(),new RegExp(escapeRegExp(first)))
  assert.doesNotMatch(await switched.innerText(),/Prefers smaller retail packs for Hong Kong shops/)
  assert.equal(await switched.locator('[data-brief-review]').count(),0)
  await ask(null,'why',second)
  const unknown=await ask('Where are we with Unlisted QA Company?','clarify')
  assert.match(await unknown.innerText(),/Unlisted QA Company/)
  const restored=await ask(first,'status')
  assert.equal(await restored.innerText(),firstText)
  if(!afterReply){
    const next=await ask(zh?'下一步點問？':'What should I ask?','next')
    assert.ok((await next.locator('[data-brief-next]').innerText()).trim())
    const question=next.locator('[data-brief-question]')
    if(await question.count()){
      const wording=await question.innerText()
      await next.locator('[data-brief-use-question]').click()
      assert.equal(await page.locator('.g-composer textarea').inputValue(),wording)
      await page.locator('.g-composer textarea').fill('')
      await saved(page)
    }
    const prep=await ask(zh?'通話準備':'Call prep','prep')
    const prepText=await prep.locator('[data-brief-prep]').innerText()
    assert.match(prepText,zh?/今次目標|建議問題/:/Call goal|Questions to ask/)
    assert.doesNotMatch(prepText,/PRIVATE|guarantee|in stock/i)
    await prep.screenshot({path:resolve(outDir,`${title}-call-prep.png`)})
    await ask(zh?`${first} 而家點？`:`Where are we with ${first}?`,'status')
  }
  if(!afterReply){
    const ready=await ask(zh?`${first} 係咪適合報價？`:`Is ${first} ready for a quote?`,'ready')
    assert.match(await ready.locator('[data-brief-ready]').innerText(),zh?/仲未適合|可以開始準備/:/Not ready|Records support/)
    await ask(zh?`${first} 而家點？`:`Where are we with ${first}?`,'status')
  }
  await page.setViewportSize({width:1440,height:1000})
  if(afterReply){
    await restored.locator('[data-brief-review]').click()
    await page.locator('[data-reply-action-board]').waitFor()
    await saved(page)
    assert.match(await page.locator('[data-reply-context]').innerText(),/QA Retail Trial Packs/)
    assert.equal(await page.locator('[data-reply-signal="pricing"]').isChecked(),false)
    assert.equal(await page.locator('[data-reply-more]').evaluate(node=>node.open),false)
  }
  assert.equal(plans(),initialPlans)
  assert.equal(page.url(),threadUrl)
  assert.deepEqual(await salesRecords(page),before,'Buyer brief must leave all sales records and work intact')
  return {first,second,momentum:expected,sameThread:true,unchangedRecords:true,plannerRequests:0,
    historyReloaded:true,widths:[1440,768,390],returnedToReply:afterReply,nextAndPrep:!afterReply}
}

async function runDryRun(code) {
  const meta = PACK_META[code]
  const pack = packs[code]
  const brand = pack.rooms[0].brand
  const { context, page, requests } = await makePage(code)
  const checks = {}
  try {
    await signUp(page, `qa27dry-${code.toLowerCase()}-${randomUUID().slice(0, 8)}`)
    await installSeedPack(page, pack)
    let info = await workspaceInfo(page)
    assert.equal(info.rooms, 1)
    assert.equal(info.brand, meta.brand)
    assert.equal(info.brandId, brand.id)
    assert.equal(info.docName, meta.doc)
    assert.equal(info.playbook, brand.playbook)
    assert.equal(info.buyerNames.length, 2)
    checks.assignedWorkspace = true

    let panel = await pilotPanel(page)
    const sessionLabel = `QA dry run · ${code} · not human evidence`
    await panel.locator('.bos-session-start input').fill(sessionLabel)
    await panel.locator('[data-start-session]').click()
    await panel.locator('[data-session-current="sourced_answer"]').waitFor()
    const reportTag = await panel.locator('[data-session-banner]').innerText()
    assert.match(reportTag, /no model calls|sending|send email|no model calls or sends email|唔會呼叫模型|唔會寄出電郵/i)
    checks.unlabeledDryRun = true

    // 1. Sourced answer: citation must point to the assigned brief and exact chunk.
    await panel.locator('[data-session-starter="sourced_answer"]').click()
    await panel.waitFor({ state: 'detached' })
    const composer = page.locator('.g-composer textarea')
    assert.match(await composer.inputValue(), new RegExp(escapeRegExp(meta.doc)))
    await submitComposer(page)
    const citationPattern = new RegExp(`${escapeRegExp(meta.doc)}.*${escapeRegExp(meta.heading)}.*c1`)
    const citation = page.locator('.g-answer').getByRole('button', { name: citationPattern })
    await citation.waitFor()
    const answerText = (await page.locator('.g-answer').innerText()).replace(/\s+/g, ' ').trim()
    assert.ok(answerText.length > 0)
    checks.sourcedCitation = await citation.getAttribute('aria-label') ?? await citation.innerText()
    checks.answerExcerpt = answerText.slice(0, 280)
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="sourced_answer"][data-session-signal="observed"]').waitFor()
    await recordCurrent(panel, 'sourced_answer')

    // 2. Shortlist and save.
    await panel.locator('[data-session-starter="shortlist"]').click()
    await panel.waitFor({ state: 'detached' })
    await submitComposer(page)
    const shortlist = page.locator('section.bos-shortlist')
    await shortlist.waitFor()
    assert.equal(await shortlist.locator('ol > li').count(), 2, 'both explicitly compared buyers must remain visible')
    const saveShortlist = shortlist.locator('.bos-shortlist__header > button')
    assert.match((await saveShortlist.innerText()).trim(), /^(Save shortlist|儲存名單)$/)
    const shortlistSaved = putWait(page)
    await saveShortlist.click()
    assert.ok((await shortlistSaved).ok())
    await saved(page)
    checks.savedShortlist = (await shortlist.innerText()).includes('Saved') || (await shortlist.innerText()).includes('已儲存')
    assert.equal(checks.savedShortlist, true)
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="shortlist"][data-session-signal="observed"]').waitFor()
    await recordCurrent(panel, 'shortlist')

    // 3. Draft and save for the shortlisted buyer.
    await panel.locator('[data-session-starter="draft"]').click()
    await panel.waitFor({ state: 'detached' })
    await submitComposer(page)
    const saveDraft = page.getByRole('button', { name: /^(Save draft|儲存草稿)$/ })
    await saveDraft.waitFor()
    const draftSaved = putWait(page)
    await saveDraft.click()
    assert.ok((await draftSaved).ok())
    await saved(page)
    checks.savedFirstDraft = true
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="draft"][data-session-signal="observed"]').waitFor()
    await recordCurrent(panel, 'draft')

    // 4. Opportunity with an explicit QA interaction note.
    await panel.locator('[data-session-starter="opportunity"]').click()
    await panel.waitFor({ state: 'detached' })
    await submitComposer(page)
    const interactionNote = page.getByRole('textbox', { name: /Interaction note|互動紀錄/ })
    await interactionNote.waitFor()
    await interactionNote.fill('QA dry run: buyer requested an initial review.')
    const opportunitySaved = putWait(page)
    await page.getByRole('button', { name: /^(Confirm opportunity|確認商機)$/ }).click()
    assert.ok((await opportunitySaved).ok())
    await saved(page)
    checks.savedOpportunity = true
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="opportunity"][data-session-signal="observed"]').waitFor()
    await recordCurrent(panel, 'opportunity')

    // 5. Follow-up date in Today.
    await panel.locator('[data-session-action="followup"]').click()
    await panel.waitFor({ state: 'detached' })
    await page.locator('.g-inline-work[data-work="today"]').waitFor()
    const confirmDate = page.locator('button[aria-label^="Confirm date for"], button[aria-label^="確認日期"]').first()
    await confirmDate.waitFor()
    const todayFocus = page.locator('[data-sales-focus]')
    await todayFocus.waitFor()
    await todayFocus.screenshot({ path: resolve(outDir, `${code}-next-best-action-schedule.png`) })
    assert.doesNotMatch(await todayFocus.innerText(), /\$\{/)
    assert.match(await todayFocus.innerText(), /\d+ (ready now|項可而家處理)/)
    assert.equal(await todayFocus.getAttribute('data-focus-mode'), 'act')
    assert.equal(await todayFocus.getAttribute('data-focus-action'), 'schedule_followup')
    assert.equal(await todayFocus.getAttribute('data-focus-due'), '')
    const focusUrl = page.url()
    const focusedBuyer = await todayFocus.getAttribute('data-focus-buyer')
    await todayFocus.locator('[data-sales-focus-action]').click()
    await page.locator('.gf-task:focus-within input[type="date"]').waitFor()
    const followupSaved = putWait(page)
    await confirmDate.click()
    assert.ok((await followupSaved).ok())
    await saved(page)
    checks.scheduledFollowup = true
    await page.locator('[data-sales-focus][data-focus-action="prepare_followup"]').waitFor()
    assert.doesNotMatch(await todayFocus.innerText(), /\$\{/)
    if (code === 'P01') {
      await page.setViewportSize({ width: 390, height: 844 })
      assert.equal(await todayFocus.evaluate(node => node.scrollWidth <= node.clientWidth + 2), true)
      await todayFocus.screenshot({ path: resolve(outDir, `${code}-next-best-action-390.png`) })
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.locator('.g-composer textarea').waitFor()
    }
    await todayFocus.locator('[data-sales-focus-action]').click()
    await page.locator('.g-inline-work[data-work="today"]').waitFor({ state: 'detached' })
    const focusedCompose = page.locator('.g-composer textarea')
    await focusedCompose.waitFor()
    assert.equal(page.url(), focusUrl)
    assert.match(await focusedCompose.inputValue(), new RegExp(escapeRegExp(focusedBuyer.split(' · ')[0])))
    await focusedCompose.fill('')
    checks.salesFocus = { action: 'prepare_followup', buyer: focusedBuyer, sameThread: true }
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="followup"][data-session-signal="observed"]').waitFor()
    await recordCurrent(panel, 'followup')

    // 6. Switch buyer and save a second draft.
    await panel.locator('[data-session-starter="buyer_switch"]').click()
    await panel.waitFor({ state: 'detached' })
    await submitComposer(page)
    await saveDraft.waitFor()
    const secondDraftSaved = putWait(page)
    await saveDraft.click()
    assert.ok((await secondDraftSaved).ok())
    await saved(page)
    checks.savedSecondDraft = true
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="buyer_switch"][data-session-signal="observed"]').waitFor()
    await recordCurrent(panel, 'buyer_switch')

    // 7. Open Saved work and confirm both buyer drafts remain.
    await panel.locator('[data-session-action="drafts"]').click()
    await panel.waitFor({ state: 'detached' })
    const savedWork = page.locator('.g-inline-work[data-work="drafts"]')
    await savedWork.waitFor()
    const savedText = await savedWork.innerText()
    assert.ok(info.buyerNames.every(name => savedText.includes(name)), `Saved work should retain both buyer drafts: ${info.buyerNames.join(', ')}`)
    checks.twoDraftsPreserved = true
    await savedWork.getByRole('button', { name: /^(Close|關閉)$/ }).click()
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="recovery"]').waitFor()
    await panel.locator('[data-recovery-signal="needs-undo"]').waitFor()
    assert.match(await panel.locator('[data-session-signal-pill]').innerText(), /Undo not used|未用 Undo/)
    checks.recoveryBeforeUndo = true

    // Phase 28D: make a real reversible profile edit, click the app's actual Undo,
    // and verify every saved draft and the opportunity record remain byte-for-byte equivalent.
    const beforeUndo = await workspaceInfo(page)
    assert.ok(beforeUndo.draftCount >= 2 && beforeUndo.opportunityCount >= 1)
    const originalTone = beforeUndo.brandTone ?? ''
    await panel.getByRole('button', { name: /^(Close|關閉)$/ }).click()
    await panel.waitFor({ state: 'detached' })
    await page.locator('.g-rail').getByRole('button', { name: /^(My brand|我的品牌)$/ }).click()
    const profile = page.locator('.g-inline-work[data-work="profile"]')
    await profile.waitFor()
    const tone = profile.locator('textarea[name="tone"]')
    assert.equal(await tone.inputValue(), originalTone)
    const editedTone = `${originalTone} QA undo check`
    await tone.fill(editedTone)
    const saveProfileButton = profile.locator('form.bos-pref-profile .bos-pref-actions button[type="submit"]')
    const [profileSaved] = await Promise.all([putWait(page), saveProfileButton.click()])
    assert.ok(profileSaved.ok())
    await saved(page)
    await profile.waitFor({ state: 'detached' })
    assert.equal((await workspaceInfo(page)).brandTone, editedTone)
    const undoButton = page.locator('[data-undo-change]:not([disabled])')
    await undoButton.waitFor()
    const [undoSaved] = await Promise.all([putWait(page), undoButton.click()])
    assert.ok(undoSaved.ok())
    await saved(page)
    const afterUndo = await workspaceInfo(page)
    assert.equal(afterUndo.brandTone, originalTone)
    assert.deepEqual(afterUndo.drafts, beforeUndo.drafts, 'Undo must preserve every saved draft exactly')
    assert.deepEqual(afterUndo.opportunities, beforeUndo.opportunities, 'Undo must preserve the opportunity record')
    checks.actualUndo = true
    checks.undoRestoredBrand = true
    checks.undoPreservedDrafts = afterUndo.draftCount
    checks.undoPreservedOpportunities = afterUndo.opportunityCount
    panel = await pilotPanel(page)
    await panel.locator('[data-session-current="recovery"][data-session-signal="observed"]').waitFor()
    assert.equal(await panel.locator('[data-recovery-signal="needs-undo"]').count(), 0)
    assert.match(await panel.locator('[data-session-signal-pill]').innerText(), /Signal: observed|系統訊號：已觀察/)
    await recordCurrent(panel, 'recovery')

    await panel.locator('.bos-session-finish-row [data-finish-session]').waitFor()
    await panel.locator('[data-finish-session]').click()
    await panel.locator('[data-confirm-finish]').click()
    await panel.locator('[data-session-report]').waitFor()
    assert.equal(await panel.locator('[data-report-task]').count(), 7)
    assert.equal(await panel.locator('[data-report-task][data-done="true"]').count(), 7)
    assert.match(await panel.locator('[data-report-task="recovery"]').innerText(), /Signal: observed|系統訊號：已觀察/)
    checks.allSevenTasksScripted = true

    // Export the dry-run session reports from the disposable QA account.
    if (await panel.locator('[data-redaction-toggle-report]').isChecked()) {
      await panel.locator('[data-redaction-toggle-report]').uncheck()
    }
    const jsonDownload = await Promise.all([
      page.waitForEvent('download'), panel.locator('[data-export-session-json]').click(),
    ]).then(items => items[0])
    const jsonPath = resolve(outDir, `${code}-session-report.json`)
    await jsonDownload.saveAs(jsonPath)
    const report = JSON.parse(readFileSync(jsonPath, 'utf8'))
    assert.equal(report.session.label, sessionLabel)
    assert.equal(report.summary.completed, 7)
    assert.equal(report.summary.participantId, undefined)
    assert.equal(report.mode, 'simulation')
    assert.equal(report.providerCalls, 0)
    assert.equal(report.session.tasks.find(task => task.id === 'recovery').signalObserved, true)
    const mdDownload = await Promise.all([
      page.waitForEvent('download'), panel.locator('[data-export-session-md]').click(),
    ]).then(items => items[0])
    const mdPath = resolve(outDir, `${code}-session-report.md`)
    await mdDownload.saveAs(mdPath)
    const markdown = readFileSync(mdPath, 'utf8')
    assert.match(markdown, /not human evidence/i)
    assert.match(markdown, new RegExp(code))
    assert.match(markdown, /Recovery and preservation[^\n]*Signal: observed|復原及資料保留[^\n]*系統訊號：已觀察/)
    await page.screenshot({ path: resolve(outDir, `${code}-report.png`) })

    // The real human cohort must remain empty and all human gates closed.
    panel = await pilotPanel(page)
    await panel.locator('[data-session-tab="cohort"]').click()
    await panel.locator('[data-session-cohort]').waitFor()
    const cohort = {
      run: (await panel.locator('[data-cohort-metric="run"]').innerText()).trim(),
      status: await panel.locator('[data-cohort-status]').getAttribute('data-cohort-status'),
      passedGates: await panel.locator('[data-cohort-gate][data-passed="true"]').count(),
    }
    assert.equal(cohort.run, '0/5')
    assert.equal(cohort.status, 'empty')
    assert.equal(cohort.passedGates, 0)
    await panel.locator('[data-session-tab="review"]').click()
    await panel.locator('[data-session-review]').waitFor()
    assert.equal(await panel.locator('[data-review-metric="run"]').innerText(), '0/5')
    assert.equal(await panel.locator('[data-decision-select] option[value="proceed_hosted"]').evaluate(option => option.disabled), true)
    await page.screenshot({ path: resolve(outDir, `${code}-human-cohort-locked.png`) })

    await saved(page)
    info = await workspaceInfo(page)
    assert.ok(info.draftCount >= 2, `Expected two saved drafts, got ${info.draftCount}`)
    assert.ok(info.opportunityCount >= 1, `Expected an opportunity, got ${info.opportunityCount}`)
    checks.persistedDrafts = info.draftCount
    checks.persistedOpportunities = info.opportunityCount
    checks.persistedThreads = info.threadCount
    const beforeAdvice = info
    await closePanel(page)
    checks.salesAdvice = await verifySalesAdvice(page, requests, code, focusedBuyer, pack)
    await saved(page)
    const afterAdvice = await workspaceInfo(page)
    assert.deepEqual(afterAdvice.drafts, beforeAdvice.drafts, 'Sales advice must preserve every draft')
    assert.deepEqual(afterAdvice.opportunities, beforeAdvice.opportunities, 'Sales advice must preserve opportunities')
    assert.equal(afterAdvice.brandTone, beforeAdvice.brandTone)
    assert.equal(afterAdvice.threadCount, beforeAdvice.threadCount, 'Sales advice stays in the same thread')
    const second=info.buyerNames.find(name=>name!==focusedBuyer)
    checks.buyerBrief=await verifyBuyerBrief(page,requests,code,focusedBuyer,second,pack.lang==='zh')
    if(code==='P01'){
      checks.debrief=await verifyDebrief(page,requests,focusedBuyer.split(' · ')[0])
      checks.proposalBrief=await verifyProposalBrief(page,requests,focusedBuyer.split(' · ')[0])
    }
    if(code==='P03'){
      const replyBuyer=info.buyerNames.find(name=>name!==focusedBuyer)??info.buyerNames[0]
      checks.replyToAction=await verifyReplyToAction(page,requests,replyBuyer)
      await saved(page)
      const afterReply=await workspaceInfo(page)
      assert.equal(afterReply.threadCount,beforeAdvice.threadCount)
      assert.deepEqual(afterReply.drafts,beforeAdvice.drafts)
      assert.equal(afterReply.opportunities.length,beforeAdvice.opportunityCount+1)
      assert.equal(afterReply.buyerNotes.length,1)
      checks.replyBrief=await verifyBuyerBrief(page,requests,code,replyBuyer,focusedBuyer,false,true)
    }
    results.push({
      code, evidenceType: 'automated-qa-dry-run', humanEvidence: false, contributesToHumanGates: false,
      brand: meta.brand, playbook: brand.playbook, browserLocaleLang: pack.lang,
      sessionLabel, completedTasks: report.summary.completed, totalTasks: report.summary.total,
      assistanceSemantics: 'Scripted automation used the unlabeled dry-run control; these are not human timings, help events or confidence ratings.',
      actualUndo: checks.actualUndo === true, undoPreservedDrafts: checks.undoPreservedDrafts ?? 0,
      checks, reportJson: `${code}-session-report.json`, reportMarkdown: `${code}-session-report.md`,
      screenshot: `${code}-report.png`, cohortCheck: cohort,
    })
    console.log(`QA_DRY_RUN_OK ${code} ${meta.brand} · 7/7 scripted tasks · human cohort 0/5 · hosted disabled`)
    await context.close()
  } catch (error) {
    console.log('QA_DRY_RUN_DEBUG', JSON.stringify({ code, failures: failures.slice(-12), outbound: outbound.slice(-6) }))
    try { await page.screenshot({ path: resolve(outDir, `${code}-failure.png`) }) } catch {}
    await context.close()
    throw error
  }
}

try {
  for (const code of requestedCodes) await runDryRun(code)
  assert.deepEqual(failures, [])
  assert.deepEqual(outbound, [])
  const summary = {
    format: 'studio-pilot-qa-dryrun-v1',
    kind: 'automated-qa-dry-run',
    humanEvidence: false,
    contributesToHumanPilotGates: false,
    unlocksHostedActivation: false,
    generatedAt: new Date().toISOString(),
    origin,
    mode: 'offline simulation',
    providerCalls: 0,
    chargedMicros: 0,
    emailsSent: 0,
    externalBrowserRequests: 0,
    humanCohort: { recorded: '0/5', gatesPassed: 0, hostedDecisionAvailable: false },
    note: 'Five scripted browser dry runs exercise the assigned P01–P05 product profiles using unlabeled Task runner sessions in disposable QA workspaces. They are not human sessions and must not be cited as participant evidence.',
    results,
  }
  writeFileSync(resolve(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  const table = [
    '# BuyerOS — Automated QA dry run · NOT HUMAN EVIDENCE',
    '',
    `- Run: ${runId}`,
    '- Classification: automated QA rehearsal only. No people participated. Zero model calls, US$0 charged, no outgoing email.',
    '- Human pilot evidence: **0/5**. All human gates remain open. Hosted activation remains locked.',
    '- Setup: one disposable QA account and assigned seeded test workspace per profile, using **Task runner → unlabeled dry run**. No coded human slot was started and no human-pilot database was accessed.',
    '- Phase 28D Undo check: each profile made a reversible brand-profile edit, clicked the app’s real Undo, confirmed the brand tone was restored, and compared every saved draft and opportunity record before and after Undo. All matched.',
    '- Phase 49 local sales advice: each profile asked a natural-language sales question in the existing thread. The card used local ranking without calling `/api/pilot/plan`, stayed in the same thread, survived reload on P01, and preserved all drafts, opportunities and brand tone. P01 also checked empty replies, a missing buyer, a known buyer and mobile width. These are QA checks, not human evidence.',
    '- P03 analyzed the second buyer’s message from the brief in the original chat. The flow covered separate memory decisions, opportunity confirmation, a private draft and reload. The new draft included 2 kg and 5 kg and excluded the oversized 10 kg pack and skipped pricing. No email was sent.',
    '- Phase 51 checks covered status, reasons, missing details, history, reload, buyer switching and clarification in each existing thread. The browser checked 1440, 768 and 390 px layouts. Every sales record matched before and after the brief, with zero planner requests. P03 also checked More options and resumed its original reply review.',
    '- Assistance field note: the automation clicks “unaided” only to progress the unlabeled runner. These are scripted automation outcomes, not human performance, timing, help or confidence measurements.',
    '',
    '| Profile | Brand | Playbook | Scripted tasks | Citation checked | Drafts | Opportunity | Follow-up | Real Undo | Drafts intact after Undo | Human cohort | Hosted decision |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...results.map(row => `| ${row.code} | ${row.brand} | ${row.playbook} | ${row.completedTasks}/${row.totalTasks} | ${row.checks.sourcedCitation} | ${row.checks.persistedDrafts} | ${row.checks.persistedOpportunities} | ${row.checks.scheduledFollowup} | ${row.checks.actualUndo ? 'yes' : 'no'} | ${row.checks.undoPreservedDrafts} | ${row.cohortCheck.run} · ${row.cohortCheck.status} | locked |`),
    '',
    '## Artifacts',
    '',
    ...results.flatMap(row => [`- ${row.code}: [${row.reportJson}](./${row.reportJson}) · [${row.reportMarkdown}](./${row.reportMarkdown}) · [report screenshot](./${row.screenshot})`]),
    '',
    'This artifact is a facilitator-dry-run record, not evidence for Phase 9F, a hosted pilot decision, customer acceptance or delivery activation.',
    '',
  ].join('\n')
  writeFileSync(resolve(outDir, 'summary.md'), table, 'utf8')
  console.log('qa_dryrun_complete', JSON.stringify({
    classification: 'automated QA dry run — NOT human evidence',
    profiles: requestedCodes, tasksCompleted: results.reduce((sum, row) => sum + row.completedTasks, 0),
    humanCohort: '0/5', hostedActivation: 'locked', modelCalls: 0, chargedMicros: 0, emailsSent: 0,
    externalRequests: 0, output: outDir,
  }))
} finally {
  await browser.close()
}
