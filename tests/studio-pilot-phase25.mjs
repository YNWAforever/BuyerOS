import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from '@playwright/test'

const origin = 'http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL, origin)
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const failures = []
const outbound = []
let allowPrivacyBlock = false
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', locale: 'en-US',
})
const page = await context.newPage()
page.setDefaultTimeout(30000)
page.on('pageerror', error => failures.push(['pageerror', error.message]))
page.on('response', response => {
  if (response.status() < 400 || response.status() === 401) return
  const path = new URL(response.url()).pathname
  if (allowPrivacyBlock && path === '/api/pilot/plan' && response.status() === 503) return
  failures.push(['response', response.status(), path])
})
await context.route('**/*', route => {
  const url = route.request().url()
  if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
  outbound.push(new URL(url).origin)
  return route.abort()
})

const composer = page.locator('.g-composer textarea')
async function saved() {
  await page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
}
async function submitComposer() {
  const cleared = page.waitForFunction(() => {
    const el = document.querySelector('.g-composer textarea')
    return !!el && !document.querySelector('.g-planning') && el.value === ''
  }, undefined, { timeout: 20000 })
  await composer.press('Enter')
  await cleared
  await page.locator('.g-answer').waitFor({ state: 'visible' })
}
async function send(value) {
  await composer.fill(value)
  await submitComposer()
}
async function openPilot() {
  const button = page.locator('.g-rail').getByRole('button', { name: /^(Pilot overview|試用總覽)$/ })
  await button.click()
  const panel = page.locator('.g-inline-work[data-work="pilot"]')
  await panel.waitFor()
  return panel
}
async function closePanel() {
  const panel = page.locator('.g-inline-work')
  if (await panel.count()) {
    await panel.getByRole('button', { name: 'Close', exact: true }).click()
    await panel.waitFor({ state: 'detached' })
  }
}
async function archiveRoom() {
  const response = await page.request.get(origin + 'api/pilot/workspace')
  assert.ok(response.ok(), await response.text())
  const body = await response.json()
  return body.archive.rooms.find(room => room.brand.id === body.archive.current)
}
async function fitsPilot(where) {
  const overflow = await page.locator(
    'body,.g-studio,.g-main,.g-scroll,.g-inline-work,.g-pane,.bos-pilot-dashboard,.bos-pilot-panel,.bos-pilot-feedback-form,.bos-change,.bos-pilot-path',
  ).evaluateAll(nodes => nodes
    .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 3)
    .map(node => [node.className, node.scrollWidth, node.clientWidth]))
  const outside = overflow.length ? await page.evaluate(() => Array.from(document.querySelectorAll('body *'))
    .filter(node => node.getBoundingClientRect().right > innerWidth + 3)
    .slice(0, 12).map(node => [node.tagName, node.getAttribute('class'), Math.round(node.getBoundingClientRect().right)])) : []
  assert.deepEqual(overflow, [], `${where}: horizontal overflow ${JSON.stringify(outside)}`)
}

try {
  const startedAt = Date.now()
  await page.goto(origin)
  await page.getByRole('button', { name: /Create account|建立帳戶/ }).click()
  await page.locator('#pilot-name').fill('qa-phase25-' + randomUUID().slice(0, 10))
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await composer.waitFor()
  await page.locator('.bos-onboard-card').waitFor()
  const initialOverview = await openPilot()
  assert.match(await initialOverview.locator('[data-pilot-progress]').innerText(), /0 \/ 7/)
  await closePanel()
  assert.equal(await page.locator('.ga-mode-label[data-mode-label="simulation"]').count(), 1)
  await page.getByRole('button', { name: 'Simulation', exact: true }).click()
  await page.locator('.ga-mode-label[data-mode-label="rules"]').waitFor()
  assert.match(await page.locator('.ga-mode-label[data-mode-label="rules"]').innerText(), /Local rules/)
  await page.getByRole('button', { name: 'Local rules', exact: true }).click()
  await page.locator('.ga-mode-label[data-mode-label="simulation"]').waitFor()
  await fitsPilot('clean home')

  // 1. Brand profile and the first sourced answer.
  await page.locator('[data-onboarding-cta="profile"]').click()
  const onboarding = page.locator('.g-inline-work[data-work="onboarding"]')
  await onboarding.waitFor()
  await onboarding.getByLabel('Paste brand brief').fill([
    'Brand name: Northstar Advisory',
    'Products: Forecast model and operating cadence',
    'Markets: United Kingdom',
    'Positioning: Advisory for B2B revenue teams',
    'Buyer criteria: COOs and finance leaders at growing mid-market companies',
    'Tone: Clear and practical',
    'Approved claims: Weekly operating cadence',
    'Glossary: Operating cadence = 營運節奏',
  ].join('\n'))
  await onboarding.getByRole('button', { name: 'Review suggestions' }).click()
  await onboarding.locator('[data-brief-suggestions]').waitFor()
  await onboarding.getByRole('button', { name: 'Accept all' }).click()
  await onboarding.getByLabel('Follow-up playbook').selectOption('services')
  await onboarding.getByLabel('Default email language').selectOption('en')
  const profileSaved = page.waitForResponse(response =>
    response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await onboarding.getByRole('button', { name: 'Confirm brand profile' }).click()
  assert.ok((await profileSaved).ok())
  await onboarding.locator('[data-step="profile"][data-done="true"]').waitFor()
  await onboarding.locator('input[type="file"]').setInputFiles({
    name: 'northstar-brief.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Deliverables\n\nDeliverables include a forecast model and weekly operating cadence.\n'),
  })
  await onboarding.getByText('northstar-brief.md', { exact: true }).waitFor()
  await onboarding.getByRole('button', { name: 'Ask from my first file' }).click()
  await onboarding.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /northstar-brief\.md/)
  await send('What deliverables are included in the brief?')
  const answer = page.locator('.g-answer')
  await answer.getByRole('button', { name: /northstar-brief\.md.*Deliverables.*c1/ }).waitFor()
  assert.match(await answer.innerText(), /forecast model and weekly operating cadence/)
  assert.ok(new URL(page.url()).searchParams.get('c'), 'the sourced answer stays in its durable chat')
  const journeyUrl = page.url()

  let panel = await openPilot()
  for (const step of ['profile', 'document', 'sourced']) {
    await panel.locator(`[data-pilot-step="${step}"][data-done="true"]`).waitFor()
  }
  assert.equal(await panel.locator('[data-pilot-next-step="shortlist"]').count(), 1)
  await panel.getByRole('button', { name: 'Close', exact: true }).click()

  // 2. Two real buyers, then continue from the guide at each step.
  for (const name of ['Harbour Foods', 'Contoso Retail']) {
    await page.locator('.g-rail').getByRole('button', { name: /^Buyers/ }).click()
    let buyers = page.locator('.g-inline-work[data-work="buyers"]')
    await buyers.waitFor()
    await buyers.getByRole('button', { name: 'Add a buyer', exact: true }).click()
    const add = page.locator('.g-inline-work[data-work="add"]')
    await add.waitFor()
    await add.getByLabel('Company name', { exact: true }).fill(name)
    await add.getByLabel('Market', { exact: true }).fill('United Kingdom')
    await add.getByLabel('Observation (optional)', { exact: true }).fill('Evaluating advisory support.')
    await add.getByRole('button', { name: 'Add to buyers', exact: true }).click()
    buyers = page.locator('.g-inline-work[data-work="buyers"]')
    await buyers.waitFor()
    await buyers.getByText(name, { exact: true }).first().waitFor()
    await saved()
  }
  await closePanel()
  await page.locator('[data-pilot-path]').waitFor()
  assert.equal(await page.locator('[data-pilot-path] [data-pilot-next-step="shortlist"]').count(), 1)
  await page.locator('[data-pilot-path] [data-pilot-next="shortlist"]').click()
  assert.match(await composer.inputValue(),
    /^Compare (?:Contoso Retail and Harbour Foods|Harbour Foods and Contoso Retail), then draft an English introduction/)
  await submitComposer()
  await page.getByRole('button', { name: 'Save shortlist', exact: true }).waitFor()
  const shortlistSaved = page.waitForResponse(response =>
    response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await page.getByRole('button', { name: 'Save shortlist', exact: true }).click()
  assert.ok((await shortlistSaved).ok())
  await saved()
  let summary = page.locator('[data-change-summary]')
  await summary.waitFor()
  assert.match(await summary.innerText(), /Saved 1 shortlist/)
  assert.equal(await summary.locator('[data-undo-change]').count(), 1)
  const shortlistUndone = page.waitForResponse(response =>
    response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await summary.locator('[data-undo-change]').click()
  assert.ok((await shortlistUndone).ok())
  await saved()
  await summary.waitFor({ state: 'detached' })
  assert.equal((await archiveRoom()).saved.length, 0)
  await page.getByRole('button', { name: 'Save shortlist', exact: true }).click()
  await page.getByRole('button', { name: 'Saved', exact: true }).waitFor()
  await saved()
  await summary.waitFor()
  assert.equal((await archiveRoom()).saved.length, 1)

  panel = await openPilot()
  await panel.locator('[data-pilot-step="shortlist"][data-done="true"]').waitFor()
  await panel.locator('[data-pilot-next="draft"]').click()
  await panel.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /^Draft an introduction email to (?:Contoso Retail|Harbour Foods)\.$/)
  await submitComposer()
  await page.getByRole('button', { name: 'Save draft', exact: true }).waitFor()
  assert.match(await page.locator('.g-inline-work[data-work="editor"] textarea').first().inputValue(),
    /Hello (?:Harbour Foods|Contoso Retail) team/)
  const draftSaved = page.waitForResponse(response =>
    response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  assert.ok((await draftSaved).ok())
  await saved()
  await summary.waitFor()
  assert.match(await summary.innerText(), /Saved 1 draft version/)
  assert.doesNotMatch(await summary.innerText(), /Hello Harbour Foods team|northstar-brief/)
  assert.equal(await summary.locator('[data-undo-change]').count(), 0,
    'saved draft versions stay immutable instead of offering a destructive snapshot undo')
  assert.match(await summary.innerText(), /cannot be undone automatically/)
  assert.equal((await archiveRoom()).drafts.length, 1)

  panel = await openPilot()
  await panel.locator('[data-pilot-step="draft"][data-done="true"]').waitFor()
  await panel.locator('[data-pilot-next="opportunity"]').click()
  await panel.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /^New opportunity for (?:Contoso Retail|Harbour Foods): Forecast model/)
  await submitComposer()
  const noteField = page.getByRole('textbox', { name: 'Interaction note', exact: true })
  await noteField.waitFor()
  await noteField.fill('Buyer asked for a four-week forecast diagnostic.')
  const opportunitySaved = page.waitForResponse(response =>
    response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await page.getByRole('button', { name: 'Confirm opportunity', exact: true }).click()
  assert.ok((await opportunitySaved).ok())
  await saved()

  panel = await openPilot()
  await panel.locator('[data-pilot-step="opportunity"][data-done="true"]').waitFor()
  await panel.locator('[data-pilot-next="followup"]').click()
  await panel.waitFor({ state: 'detached' })
  const today = page.locator('.g-inline-work[data-work="today"]')
  await today.waitFor()
  const followupSaved = page.waitForResponse(response =>
    response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await today.locator('button[aria-label^="Confirm date for"]').click()
  assert.ok((await followupSaved).ok())
  await saved()
  assert.ok((await archiveRoom()).followups.length >= 1)

  panel = await openPilot()
  await panel.locator('[data-pilot-complete]').waitFor()
  assert.match(await panel.locator('.bos-pilot-dash-head [data-pilot-progress]').innerText(), /7 \/ 7/)
  assert.equal(page.url(), journeyUrl)
  for (const step of ['profile', 'document', 'sourced', 'shortlist', 'draft', 'opportunity', 'followup']) {
    assert.equal(await panel.locator(`[data-pilot-step="${step}"][data-done="true"]`).count(), 1, step)
  }
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed < 600000, `first-run completion took ${elapsed}ms, above the 10 minute acceptance budget`)

  panel = await openPilot()
  const feedbackChat = new URL(page.url()).searchParams.get('c')
  await panel.getByLabel('Feedback task').selectOption('overall')
  await panel.getByLabel('Confidence').selectOption('5')
  await panel.getByLabel('Friction or suggestion').fill('Guided first run worked in simulation.')
  await panel.getByRole('button', { name: 'Save pilot feedback', exact: true }).click()
  await panel.getByText('Pilot feedback saved. Thank you.', { exact: true }).waitFor()
  await panel.getByText('You have submitted 1 feedback entries', { exact: true }).waitFor()
  assert.equal(await panel.locator('[data-event-name="feedback.submitted"]').count(), 1)
  assert.equal(await page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.endsWith(':pilot-feedback'))
    return key ? JSON.parse(localStorage.getItem(key)).at(-1).threadId : null
  }), feedbackChat)
  await closePanel()

  // 3. A blocked live/privacy turn shows up as a local blocker without exposing text.
  await page.locator('.g-rail').getByRole('button', { name: 'New chat', exact: true }).click()
  await composer.waitFor()
  allowPrivacyBlock = true
  const blockRoute = async route => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 503, json: { detail: 'go_privacy_unavailable' } })
    return route.continue()
  }
  await page.route(origin + 'api/pilot/plan', blockRoute)
  await composer.fill('Draft a follow-up email for Harbour Foods.')
  await composer.press('Enter')
  await page.getByRole('alert').filter({ hasText: /zero data retention/ }).waitFor()
  await page.unroute(origin + 'api/pilot/plan', blockRoute)
  assert.equal(await composer.inputValue(), 'Draft a follow-up email for Harbour Foods.')
  await composer.fill('')
  allowPrivacyBlock = false

  panel = await openPilot()
  const blocker = panel.locator('[data-pilot-blockers] [data-blocker-code="privacy"]')
  await blocker.waitFor()
  assert.match(await blocker.innerText(), /Chat blocked · Zero-retention check/)
  assert.match(await blocker.innerText(), /1 time/)
  assert.ok(await panel.locator('[data-event-name="chat.sent"]').count() >= 1)
  const storedEvents = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.endsWith(':pilot-events'))
    return key ? JSON.parse(localStorage.getItem(key) || '[]') : []
  })
  assert.ok(storedEvents.filter(event => event.name === 'path.step' && event.outcome === 'ok').length >= 7)
  assert.ok(storedEvents.some(event => event.name === 'chat.sent' && event.outcome === 'blocked' && event.code === 'privacy'))

  await panel.getByText('You have submitted 1 feedback entries', { exact: true }).waitFor()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.locator('[data-pilot-activity]').getByRole('button', { name: 'Export JSON', exact: true }).click(),
  ])
  assert.equal(download.suggestedFilename(), 'studio-pilot-local-events.json')
  const stored = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage)
    .filter(([key]) => /:pilot-(events|feedback)$/.test(key))))
  assert.ok(Object.keys(stored).length >= 2, 'local event and feedback logs are stored separately')
  for (const value of Object.values(stored)) {
    assert.doesNotMatch(value, /What deliverables|Draft a follow-up|Harbour Foods|northstar-brief|Buyer asked/)
  }
  await panel.getByRole('button', { name: 'Close', exact: true }).click()

  // 5. Long-session responsiveness and reload persistence.
  const longStarted = performance.now()
  await page.locator('.g-rail').getByRole('button', { name: 'New chat', exact: true }).click()
  for (const text of [
    'Hello', 'Progress', 'Compare buyers', 'Draft a short email', 'What did we discuss?', 'Plan follow-up',
  ]) {
    await send(text)
  }
  const longElapsed = performance.now() - longStarted
  assert.ok(longElapsed < 30000, `six local turns took ${Math.round(longElapsed)}ms`)
  const lastTurn = page.url()
  await saved()
  await page.reload()
  await composer.waitFor()
  await page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
  assert.equal(page.url(), lastTurn)
  await page.getByText('Plan follow-up', { exact: true }).waitFor()
  panel = await openPilot()
  await panel.locator('[data-pilot-complete]').waitFor()
  assert.match(await panel.locator('.bos-pilot-dash-head [data-pilot-progress]').innerText(), /7 \/ 7/)
  await panel.getByText('You have submitted 1 feedback entries', { exact: true }).waitFor()
  assert.ok(await panel.locator('[data-event-name="chat.sent"]').count())
  await panel.getByRole('button', { name: 'Close', exact: true }).click()

  // 6. Narrow / zoom-equivalent and keyboard behavior at 390px and 320px.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 568 })
    await page.getByRole('button', { name: 'Open menu', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByRole('button', { name: 'Pilot overview', exact: true }).click()
    panel = page.locator('.g-inline-work[data-work="pilot"]')
    await panel.waitFor()
    await panel.locator('[data-pilot-complete]').waitFor()
    await fitsPilot(`pilot dashboard at ${width}px`)
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  const overview = page.locator('.g-rail').getByRole('button', { name: 'Pilot overview', exact: true })
  await overview.focus()
  await page.keyboard.press('Enter')
  panel = page.locator('.g-inline-work[data-work="pilot"]')
  await panel.waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })

  // 7. Bilingual dashboard and guidance controls.
  const langSave = page.waitForResponse(response =>
    response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await page.locator('.g-lang').click()
  const languageReceipt = await langSave
  assert.ok(languageReceipt.ok(), `${languageReceipt.status()}: ${await languageReceipt.text()}`)
  await saved()
  panel = await openPilot()
  assert.match(await panel.innerText(), /試用總覽/)
  assert.match(await panel.innerText(), /起步流程/)
  assert.match(await panel.innerText(), /重複阻礙/)
  await fitsPilot('pilot dashboard zh')
  await panel.getByRole('button', { name: '關閉', exact: true }).click()

  assert.deepEqual(failures, [])
  assert.deepEqual(outbound, [])
  console.log('phase25_browser_ok', JSON.stringify({
    firstRunMs: elapsed, longSessionMs: Math.round(longElapsed), steps: 7,
    localEvents: await page.evaluate(() => Object.keys(localStorage).filter(key => key.endsWith(':pilot-events')).length),
    feedback: 1, blockers: 1, externalRequests: 0,
  }))
} catch (error) {
  console.log('phase25_debug', JSON.stringify({
    url: page.url(), panel: await page.locator('.g-inline-work').getAttribute('data-work').catch(() => null),
    body: (await page.locator('body').innerText().catch(() => '')).slice(0, 1400), failures, outbound,
  }))
  throw error
} finally {
  await context.close()
  await browser.close()
}
