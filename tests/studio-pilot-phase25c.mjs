import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const origin = process.env.PILOT_TEST_URL ?? 'http://127.0.0.1:55224/'
assert.match(origin, /^http:\/\/127\.0\.0\.1:5\d{4}\/$/)
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const failures = []
const outbound = []
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', locale: 'en-US',
})
const page = await context.newPage()
page.setDefaultTimeout(30000)
page.on('pageerror', error => failures.push(['pageerror', error.message]))
page.on('response', response => {
  if (response.status() < 400 || response.status() === 401) return
  failures.push(['response', response.status(), new URL(response.url()).pathname])
})
await context.route('**/*', route => {
  const url = route.request().url()
  if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
  outbound.push(new URL(url).origin)
  return route.abort()
})

const composer = page.locator('.g-composer textarea')
const putWait = () => page.waitForResponse(response =>
  response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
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
async function openSession() {
  await page.locator('.g-rail').getByRole('button', { name: /^(Pilot session|試用任務)$/ }).click()
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  await panel.waitFor()
  return panel
}
async function closePanel() {
  const panel = page.locator('.g-inline-work')
  if (await panel.count()) {
    await panel.getByRole('button', { name: /^(Close|關閉)$/ }).click()
    await panel.waitFor({ state: 'detached' })
  }
}
async function fitsSession(where, wide = false) {
  const selector = wide
    ? '.g-main,.g-scroll,.g-inline-work,.bos-session,.bos-session-card,.bos-session-metrics'
    : '.bos-session,.bos-session-card,.bos-session-metrics,.bos-session-note-row'
  const overflow = await page.locator(selector).evaluateAll(nodes => nodes
    .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 3)
    .map(node => [node.className, node.scrollWidth, node.clientWidth]))
  assert.deepEqual(overflow, [], `${where}: horizontal overflow ${JSON.stringify(overflow)}`)
}

try {
  await page.goto(origin)
  await page.getByRole('button', { name: /Create account|建立帳戶/ }).click()
  await page.locator('#pilot-name').fill('qa-phase25c-' + randomUUID().slice(0, 10))
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await composer.waitFor()

  // Prepare the test brand, one fictional document and two buyers, then run the session tasks through the runner.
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
  ].join('\n'))
  await onboarding.getByRole('button', { name: 'Review suggestions' }).click()
  await onboarding.locator('[data-brief-suggestions]').waitFor()
  await onboarding.getByRole('button', { name: 'Accept all' }).click()
  await onboarding.getByLabel('Follow-up playbook').selectOption('services')
  await onboarding.getByLabel('Default email language').selectOption('en')
  const profileSaved = putWait()
  await onboarding.getByRole('button', { name: 'Confirm brand profile' }).click()
  assert.ok((await profileSaved).ok())
  await onboarding.locator('[data-step="profile"][data-done="true"]').waitFor()
  await onboarding.locator('input[type="file"]').setInputFiles({
    name: 'northstar-brief.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Deliverables\n\nDeliverables include a forecast model and weekly operating cadence.\n'),
  })
  await onboarding.getByText('northstar-brief.md', { exact: true }).waitFor()
  await closePanel()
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
    const buyerSaved = putWait()
    await add.getByRole('button', { name: 'Add to buyers', exact: true }).click()
    assert.ok((await buyerSaved).ok())
    buyers = page.locator('.g-inline-work[data-work="buyers"]')
    await buyers.waitFor()
    await buyers.getByText(name, { exact: true }).first().waitFor()
    await saved()
  }
  await closePanel()

  // Open the in-chat session workspace from Pilot overview.
  await page.locator('.g-rail').getByRole('button', { name: /^(Pilot overview|試用總覽)$/ }).click()
  const overview = page.locator('.g-inline-work[data-work="pilot"]')
  await overview.waitFor()
  await overview.locator('[data-open-session]').click()
  let panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  await panel.waitFor()
  assert.match(await panel.locator('[data-session-banner]').innerText(), /no model calls or sends email/i)
  for (const tab of ['runner', 'report', 'benchmark']) {
    assert.equal(await panel.locator(`[data-session-tab="${tab}"]`).count(), 1)
  }
  await panel.locator('[data-start-session]').click()
  await panel.locator('[data-session-current="sourced_answer"]').waitFor()
  assert.match(await panel.locator('[data-session-task-timer]').innerText(), /Task 0:/)
  await fitsSession('session runner 1440', true)
  await page.screenshot({ path: 'test-results/phase25c-runner.png' })

  // 1. Sourced answer.
  await panel.locator('[data-session-starter="sourced_answer"]').click()
  await panel.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /northstar-brief\.md/)
  await submitComposer()
  await page.locator('.g-answer').getByRole('button', { name: /northstar-brief\.md.*Deliverables.*c1/ }).waitFor()
  panel = await openSession()
  await panel.locator('[data-session-current="sourced_answer"][data-session-signal="observed"]').waitFor()
  await panel.locator('[data-record-assistance="unaided"]').click()
  await panel.locator('[data-session-current="shortlist"]').waitFor()

  // 2. Shortlist.
  await panel.locator('[data-session-starter="shortlist"]').click()
  await panel.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /^Compare (?:Contoso Retail and Harbour Foods|Harbour Foods and Contoso Retail)/)
  await submitComposer()
  await page.getByRole('button', { name: 'Save shortlist', exact: true }).waitFor()
  const shortlistSaved = putWait()
  await page.getByRole('button', { name: 'Save shortlist', exact: true }).click()
  assert.ok((await shortlistSaved).ok())
  await saved()
  panel = await openSession()
  await panel.locator('[data-session-current="shortlist"][data-session-signal="observed"]').waitFor()
  await panel.locator('[data-record-assistance="unaided"]').click()
  await panel.locator('[data-session-current="draft"]').waitFor()

  // 3. Draft.
  await panel.locator('[data-session-starter="draft"]').click()
  await panel.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /^Draft an introduction email to (?:Harbour Foods|Contoso Retail)\.$/)
  await submitComposer()
  await page.getByRole('button', { name: 'Save draft', exact: true }).waitFor()
  const draftSaved = putWait()
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  assert.ok((await draftSaved).ok())
  await saved()
  panel = await openSession()
  await panel.locator('[data-session-current="draft"][data-session-signal="observed"]').waitFor()
  await panel.locator('[data-record-assistance="unaided"]').click()
  await panel.locator('[data-session-current="opportunity"]').waitFor()

  // 4. Opportunity, with an observer note and low-severity issue recorded.
  await panel.locator('[data-session-starter="opportunity"]').click()
  await panel.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /^New opportunity for (?:Harbour Foods|Contoso Retail): Forecast model/)
  await submitComposer()
  const noteField = page.getByRole('textbox', { name: 'Interaction note', exact: true })
  await noteField.waitFor()
  await noteField.fill('Buyer asked for a four-week forecast diagnostic.')
  const opportunitySaved = putWait()
  await page.getByRole('button', { name: 'Confirm opportunity', exact: true }).click()
  assert.ok((await opportunitySaved).ok())
  await saved()
  panel = await openSession()
  await panel.locator('[data-session-current="opportunity"][data-session-signal="observed"]').waitFor()
  await panel.getByLabel('Issue severity').selectOption('p3')
  await panel.getByLabel('Observer note').fill('Smoke test note')
  await panel.locator('[data-record-assistance="unaided"]').click()
  await panel.locator('[data-session-current="followup"]').waitFor()

  // 5. Follow-up schedule in Today.
  await panel.locator('[data-session-action="followup"]').click()
  await panel.waitFor({ state: 'detached' })
  const today = page.locator('.g-inline-work[data-work="today"]')
  await today.waitFor()
  const followupSaved = putWait()
  await today.locator('button[aria-label^="Confirm date for"]').click()
  assert.ok((await followupSaved).ok())
  await saved()
  panel = await openSession()
  await panel.locator('[data-session-current="followup"][data-session-signal="observed"]').waitFor()
  await panel.locator('[data-record-assistance="unaided"]').click()
  await panel.locator('[data-session-current="buyer_switch"]').waitFor()

  // 6. Buyer switch draft.
  await panel.locator('[data-session-starter="buyer_switch"]').click()
  await panel.waitFor({ state: 'detached' })
  assert.match(await composer.inputValue(), /^Draft an introduction email to (?:Harbour Foods|Contoso Retail)\.$/)
  await submitComposer()
  await page.getByRole('button', { name: 'Save draft', exact: true }).waitFor()
  panel = await openSession()
  await panel.locator('[data-session-current="buyer_switch"][data-session-signal="observed"]').waitFor()
  await panel.locator('[data-record-assistance="unaided"]').click()
  await panel.locator('[data-session-current="recovery"]').waitFor()

  // 7. Recovery: open saved work, confirm prior records remain, then record manual completion.
  await panel.locator('[data-session-action="drafts"]').click()
  await panel.waitFor({ state: 'detached' })
  const savedWork = page.locator('.g-inline-work[data-work="drafts"]')
  await savedWork.waitFor()
  assert.match(await savedWork.innerText(), /Harbour Foods|Contoso Retail/)
  await savedWork.getByRole('button', { name: 'Close', exact: true }).click()
  panel = await openSession()
  await panel.locator('[data-session-current="recovery"]').waitFor()
  await panel.locator('[data-record-assistance="unaided"]').click()
  await panel.locator('.bos-session-finish-row [data-finish-session]').waitFor()
  await panel.locator('[data-finish-session]').click()
  await panel.locator('[data-confirm-finish]').click()
  await panel.locator('[data-session-report]').waitFor()
  assert.equal(await panel.locator('[data-session-tab="report"]').getAttribute('aria-selected'), 'true')

  // Session report.
  const summaryText = await panel.locator('[data-session-summary]').innerText()
  assert.match(summaryText, /7\/7/)
  assert.match(summaryText, /Unaided\s*7/)
  assert.equal(await panel.locator('[data-report-task]').count(), 7)
  assert.equal(await panel.locator('[data-report-task][data-done="true"]').count(), 7)
  assert.match(await panel.locator('[data-report-task="opportunity"]').innerText(), /Smoke test note/)
  assert.match(await panel.locator('[data-report-task="opportunity"]').innerText(), /P3 low/)
  assert.match(await panel.locator('[data-session-history]').innerText(), /Facilitator dry run/)
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    panel.locator('[data-export-session-json]').click(),
  ])
  assert.equal(jsonDownload.suggestedFilename(), 'studio-pilot-session-report.json')
  const [mdDownload] = await Promise.all([
    page.waitForEvent('download'),
    panel.locator('[data-export-session-md]').click(),
  ])
  assert.equal(mdDownload.suggestedFilename(), 'studio-pilot-session-report.md')
  await fitsSession('session report 1440', true)
  await page.screenshot({ path: 'test-results/phase25c-report.png' })

  // Accuracy benchmark.
  await panel.locator('[data-session-tab="benchmark"]').click()
  const benchmarkPanel = panel.locator('[data-session-benchmark]')
  await benchmarkPanel.waitFor()
  assert.match(await benchmarkPanel.innerText(), /24 fixed cases/)
  assert.match(await benchmarkPanel.innerText(), /0 model calls/)
  await benchmarkPanel.locator('[data-run-benchmark]').click()
  const result = benchmarkPanel.locator('[data-benchmark-result]')
  await result.waitFor()
  assert.equal(await result.getAttribute('data-passed'), '24')
  assert.equal(await result.getAttribute('data-total'), '24')
  assert.equal(await result.getAttribute('data-percent'), '100')
  assert.equal(await result.locator('[data-benchmark-case]').count(), 24)
  assert.equal(await result.locator('[data-benchmark-case][data-passed="true"]').count(), 24)
  assert.equal(await result.locator('[data-benchmark-category]').count(), 6)
  assert.match(await result.innerText(), /Baseline passed/)
  await page.screenshot({ path: 'test-results/phase25c-benchmark.png' })
  const [benchmarkDownload] = await Promise.all([
    page.waitForEvent('download'),
    benchmarkPanel.locator('[data-export-benchmark]').click(),
  ])
  assert.equal(benchmarkDownload.suggestedFilename(), 'studio-pilot-benchmark.json')
  await fitsSession('benchmark 1440', true)

  // Pilot cohort: the unlabeled dry run is excluded from the five-person roster.
  await panel.locator('[data-session-tab="cohort"]').click()
  const cohort = panel.locator('[data-session-cohort]')
  await cohort.waitFor()
  assert.equal(await cohort.locator('[data-cohort-row]').count(), 5)
  assert.deepEqual(await cohort.locator('[data-cohort-row]').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-cohort-row'))), ['P01', 'P02', 'P03', 'P04', 'P05'])
  assert.equal(await cohort.locator('[data-cohort-metric="run"]').innerText(), '0/5')
  assert.equal(await cohort.locator('[data-cohort-metric="critical"]').innerText(), '0')
  assert.equal(await cohort.locator('[data-cohort-metric="scorecards"]').innerText(), '0/5')
  assert.equal(await cohort.locator('[data-cohort-status]').getAttribute('data-cohort-status'), 'empty')
  assert.equal(await cohort.locator('[data-cohort-gate]').count(), 5)
  assert.equal(await cohort.locator('[data-cohort-gate][data-passed="false"]').count(), 5)
  assert.equal(await cohort.locator('[data-cohort-row="P01"]').getAttribute('data-cohort-state'), 'not_started')
  assert.equal(await cohort.locator('[data-cohort-scorecard]').count(), 0)
  assert.match(await cohort.locator('[data-cohort-roster]').innerText(), /No finished session to score yet/)
  await fitsSession('pilot cohort 1440', true)
  await page.screenshot({ path: 'test-results/phase25c-cohort.png' })

  const [scriptDownload] = await Promise.all([
    page.waitForEvent('download'),
    cohort.locator('[data-export-task-script]').click(),
  ])
  assert.equal(scriptDownload.suggestedFilename(), 'studio-pilot-task-script.md')
  const scriptText = readFileSync(await scriptDownload.path(), 'utf8')
  assert.match(scriptText, /codes P01–P05/)
  assert.match(scriptText, /= 45 min/)
  assert.match(scriptText, /Prompt EN:/)
  const [scorecardDownload] = await Promise.all([
    page.waitForEvent('download'),
    cohort.locator('[data-export-scorecard]').click(),
  ])
  assert.equal(scorecardDownload.suggestedFilename(), 'studio-pilot-scorecard.csv')
  const scorecardText = readFileSync(await scorecardDownload.path(), 'utf8')
  assert.equal(scorecardText.trim().split(/\r?\n/).length, 6)
  assert.match(scorecardText, /^participant,/)
  assert.match(scorecardText, /P05,Reviewer/)
  const [kitDownload] = await Promise.all([
    page.waitForEvent('download'),
    cohort.locator('[data-export-pilot-kit]').click(),
  ])
  assert.equal(kitDownload.suggestedFilename(), 'studio-pilot-kit.json')
  const kit = JSON.parse(readFileSync(await kitDownload.path(), 'utf8'))
  assert.equal(kit.mode, 'simulation')
  assert.equal(kit.providerCalls, 0)
  assert.equal(kit.script.sessionMinutes, 45)

  // Start the P01 slot from the cohort; other slots stay locked while it is active.
  const p01Row = cohort.locator('[data-cohort-row="P01"]')
  await p01Row.locator('[data-attest-present]').check()
  await p01Row.locator('[data-attest-consent]').check()
  await p01Row.locator('[data-attest-offline]').check()
  await cohort.locator('[data-cohort-start="P01"]').click()
  await panel.locator('[data-session-runner]').waitFor()
  await panel.locator('[data-session-current="sourced_answer"]').waitFor()
  assert.equal(await panel.locator('[data-session-tab="runner"]').getAttribute('aria-selected'), 'true')
  assert.match(await panel.locator('[data-session-participant="P01"]').innerText(), /P01/)
  await panel.locator('[data-session-tab="cohort"]').click()
  await cohort.locator('[data-cohort-active]').waitFor()
  assert.match(await cohort.locator('[data-cohort-active]').innerText(), /P01 is active/)
  assert.equal(await cohort.locator('[data-cohort-start="P02"]').isDisabled(), true)
  assert.equal(await cohort.locator('[data-cohort-start="P05"]').isDisabled(), true)
  assert.equal(await cohort.locator('[data-cohort-row="P01"]').getAttribute('data-cohort-state'), 'in_progress')
  assert.equal(await cohort.locator('[data-cohort-scorecard="P01"]').count(), 0)
  await cohort.locator('[data-cohort-resume="P01"]').click()
  await panel.locator('[data-session-runner]').waitFor()
  await page.screenshot({ path: 'test-results/phase25c-cohort-p01.png' })
  await closePanel()
  const activeCue = page.locator('[data-pilot-cue="active"]')
  await activeCue.waitFor()
  assert.match(await activeCue.innerText(), /P01/)
  await page.locator('.g-brand').click()
  const switcher = page.locator('.g-inline-work[data-work="brands"]')
  await switcher.getByRole('button', { name: 'Create a brand', exact: true }).click()
  const profile = page.locator('.g-inline-work[data-work="profile"]')
  await profile.locator('form').getByRole('button', { name: 'New brand', exact: true }).click()
  await profile.getByLabel('Brand name').fill('Cue Alternate')
  await profile.getByLabel('Follow-up playbook').selectOption('services')
  const cueBrand = putWait()
  await profile.getByRole('button', { name: 'Create brand', exact: true }).click()
  assert.ok((await cueBrand).ok())
  await closePanel()
  const parkedCue = page.locator('[data-pilot-cue="parked"]')
  await parkedCue.waitFor()
  assert.match(await parkedCue.innerText(), /does not match/)
  await parkedCue.locator('[data-pilot-cue-return]').click()
  await page.locator('[data-pilot-cue="active"]').waitFor()
  assert.match(await page.locator('[data-pilot-cue="active"]').innerText(), /P01/)
  panel = await openSession()

  // Record all seven tasks through the runner; automatic signals were covered by the dry run above.
  const cohortTasks = ['sourced_answer', 'shortlist', 'draft', 'opportunity', 'followup', 'buyer_switch', 'recovery']
  for (const [index, taskId] of cohortTasks.entries()) {
    await panel.locator(`[data-session-current="${taskId}"]`).waitFor()
    await panel.locator('[data-record-assistance="unaided"]').click()
    if (index < cohortTasks.length - 1) await panel.locator(`[data-session-current="${cohortTasks[index + 1]}"]`).waitFor()
  }
  await panel.locator('[data-finish-session]').click()
  await panel.locator('[data-confirm-finish]').click()
  await panel.locator('[data-session-cohort]').waitFor()
  await cohort.locator('[data-cohort-row="P01"][data-cohort-state="completed"]').waitFor()
  assert.equal(await cohort.locator('[data-cohort-metric="run"]').innerText(), '1/5')
  assert.match(await cohort.locator('[data-cohort-summary="P01"]').innerText(), /7\/7/)
  assert.match(await cohort.locator('[data-cohort-summary="P01"]').innerText(), /core path 5\/5/)
  assert.equal(await cohort.locator('[data-cohort-gate="run"]').getAttribute('data-passed'), 'false')
  assert.equal(await cohort.locator('[data-cohort-gate="safety"]').getAttribute('data-passed'), 'false')
  assert.equal(await cohort.locator('[data-cohort-status]').getAttribute('data-cohort-status'), 'in_progress')
  assert.equal(await cohort.locator('[data-cohort-scorecard="P01"]').count(), 1)
  assert.equal(await cohort.locator('[data-cohort-scorecard="P02"]').count(), 0)

  // Score only the finished P01 session.
  for (const criterion of ['accuracy', 'isolation', 'preservation', 'confidence']) {
    await cohort.locator(`[data-score-participant="P01"][data-score-criterion="${criterion}"]`).selectOption('4')
  }
  await cohort.locator('[data-score-note="P01"]').fill('Citation checked; no hint needed.')
  assert.equal(await cohort.locator('[data-cohort-metric="scorecards"]').innerText(), '1/5')
  assert.equal(await cohort.locator('[data-cohort-gate="ratings"]').getAttribute('data-passed'), 'false')
  assert.equal(await cohort.locator('[data-cohort-start="P02"]').isDisabled(), true)
  await cohort.locator('[data-cohort-row="P02"] [data-attest-present]').check()
  await cohort.locator('[data-cohort-row="P02"] [data-attest-consent]').check()
  await cohort.locator('[data-cohort-row="P02"] [data-attest-offline]').check()
  assert.equal(await cohort.locator('[data-cohort-start="P02"]').isDisabled(), false)
  await fitsSession('pilot cohort scored 1440', true)
  await page.screenshot({ path: 'test-results/phase25c-cohort-scored.png' })
  const boundBrand = (await cohort.locator('[data-score-brand="P01"]').innerText()).match(/brand-[0-9-]+/)?.[0]
  assert.ok(boundBrand, 'the scorecard names the bound brand')
  assert.equal(await cohort.locator('[data-slot-binding="P01"]').getAttribute('data-slot-match'), 'yes')

  await closePanel()
  await page.locator('.g-brand').click()
  const brandSwitcher = page.locator('.g-inline-work[data-work="brands"]')
  await brandSwitcher.getByRole('button', { name: 'Create a brand', exact: true }).click()
  const alternateProfile = page.locator('.g-inline-work[data-work="profile"]')
  await alternateProfile.locator('form').getByRole('button', { name: 'New brand', exact: true }).click()
  await alternateProfile.getByLabel('Brand name').fill('Harbour Alternate')
  await alternateProfile.getByLabel('Follow-up playbook').selectOption('services')
  const created = putWait()
  await alternateProfile.getByRole('button', { name: 'Create brand', exact: true }).click()
  assert.ok((await created).ok())
  await closePanel()
  panel = await openSession()
  await panel.locator('[data-session-tab="cohort"]').click()
  const otherBrand = panel.locator('[data-session-cohort]')
  await otherBrand.waitFor()
  assert.equal(await otherBrand.locator('[data-cohort-scorecard="P01"]').count(), 0)
  assert.equal(await otherBrand.locator('[data-slot-binding="P01"]').getAttribute('data-slot-match'), 'no')
  assert.equal(await otherBrand.locator('[data-cohort-start="P01"]').isDisabled(), true)
  await closePanel()
  await page.locator('.g-brand').click()
  await page.locator(`[data-brand-id="${boundBrand}"] .bs-brand-main`).click()
  await closePanel()
  panel = await openSession()
  await panel.locator('[data-session-tab="cohort"]').click()
  const returned = panel.locator('[data-session-cohort]')
  await returned.locator('[data-score-brand="P01"]').waitFor()
  assert.match(await returned.locator('[data-score-brand="P01"]').innerText(), new RegExp(boundBrand))

  const stored = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage)
    .filter(([key]) => /:pilot-(session|session-history|scorecards|benchmark)$/.test(key))))
  assert.ok(Object.keys(stored).length >= 3, 'session, history and scorecards are stored locally')
  assert.ok(Object.keys(stored).some(key => key.endsWith(':pilot-scorecards')))
  for (const value of Object.values(stored)) {
    assert.doesNotMatch(value, /northstar-brief|Forecast model|Harbour Foods|Contoso Retail|Buyer asked|What does/)
  }
  await closePanel()

  // Reload persistence and narrow layouts.
  await page.reload()
  await composer.waitFor()
  await page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
  panel = await openSession()
  await panel.locator('[data-session-tab="report"]').click()
  await panel.locator('[data-session-summary]').waitFor()
  assert.match(await panel.locator('[data-session-history]').innerText(), /Facilitator dry run/)
  await panel.locator('[data-session-tab="cohort"]').click()
  await panel.locator('[data-session-cohort]').waitFor()
  assert.equal(await panel.locator('[data-cohort-metric="run"]').innerText(), '1/5')
  assert.equal(await panel.locator('[data-cohort-row="P01"]').getAttribute('data-cohort-state'), 'completed')
  assert.equal(await panel.locator('[data-run-code="P01"]').getAttribute('data-run-stage'), 'scored')
  assert.equal(await panel.locator('[data-run-code="P01"]').getAttribute('data-run-next'), 'export')
  assert.equal(await panel.locator('[data-score-participant="P01"][data-score-criterion="accuracy"]').inputValue(), '4')
  assert.equal(await panel.locator('[data-score-participant="P01"][data-score-criterion="confidence"]').inputValue(), '4')
  assert.equal(await panel.locator('[data-score-note="P01"]').inputValue(), 'Citation checked; no hint needed.')
  assert.equal(await panel.locator('[data-cohort-gate="ratings"]').getAttribute('data-passed'), 'false')
  await closePanel()
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 568 })
    await page.getByRole('button', { name: 'Open menu', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByRole('button', { name: /^(Pilot session|試用任務)$/ }).click()
    panel = page.locator('.g-inline-work[data-work="pilotSession"]')
    await panel.waitFor()
    await panel.locator('[data-session-tab="report"]').click()
    await panel.locator('[data-session-summary]').waitFor()
    await fitsSession(`session report ${width}px`, false)
    await panel.locator('[data-session-tab="cohort"]').click()
    await panel.locator('[data-cohort-row="P05"]').waitFor()
    await fitsSession(`pilot cohort ${width}px`, false)
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  assert.deepEqual(failures, [])
  assert.deepEqual(outbound, [])
  console.log('phase25c_browser_ok', JSON.stringify({
    tasks: 7, completed: 7, unaided: 7, benchmark: '24/24', modelCalls: 0, emailsSent: 0,
    reportExports: ['json', 'markdown'], reloadPersisted: true, responsive: [390, 320], externalRequests: 0,
    cohort: { roster: 5, recorded: '1/5', scored: '1/5', exports: ['task-script.md', 'scorecard.csv', 'pilot-kit.json'] },
  }))
} catch (error) {
  console.log('phase25c_debug', JSON.stringify({
    url: page.url(), panel: await page.locator('.g-inline-work').getAttribute('data-work').catch(() => null),
    body: (await page.locator('body').innerText().catch(() => '')).slice(0, 1500), failures, outbound,
  }))
  throw error
} finally {
  await context.close()
  await browser.close()
}
