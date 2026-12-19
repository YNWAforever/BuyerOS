import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const origin = process.env.PILOT_TEST_URL ?? 'http://127.0.0.1:55224/'
assert.match(origin, /^http:\/\/127\.0\.0\.1:5\d{4}\/$/)
assert.ok(!['55222', '55226', '55227'].includes(new URL(origin).port))
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const failures = []
const outbound = []
const TASKS = ['sourced_answer', 'shortlist', 'draft', 'opportunity', 'followup', 'buyer_switch', 'recovery']
const SENSITIVE = [
  'Needed a hint to compare buyers.',
  'Re-run citation checked.',
  'Second pass citation checked.',
  'Buyer comparison needed a hint',
  'Clarified buyer ranking labels and added an inline hint.',
  'Re-ran P01 without a hint.',
  'Debrief: label wording could be clearer',
  'OwnerP1Unique',
  'OwnerP3Unique',
  'RationaleUniqueText',
  'PilotOwnerUnique',
  'FollowUpUniqueText',
]

async function makePage() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', locale: 'en-US',
  })
  await context.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
    outbound.push(new URL(url).origin)
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('pageerror', error => failures.push(['pageerror', error.message]))
  page.on('response', response => {
    if (response.status() < 400 || response.status() === 401) return
    failures.push(['response', response.status(), new URL(response.url()).pathname])
  })
  return { context, page }
}

async function signUp(page, prefix, assignedCode) {
  await page.goto(origin)
  await page.getByRole('button', { name: /Create account|建立帳戶/ }).click()
  const name = `${prefix}-${randomUUID().slice(0, 8)}${assignedCode ? `-${assignedCode.toLowerCase()}` : ''}`
  await page.locator('#pilot-name').fill(name)
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await page.locator('.g-composer textarea').waitFor()
  return name
}

async function pilotPanel(page) {
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  if (await panel.count()) return panel
  await page.locator('.g-rail').getByRole('button', { name: /^(Pilot session|試用任務)$/ }).click()
  await panel.waitFor()
  return panel
}

async function cohortTab(page) {
  const panel = await pilotPanel(page)
  await panel.locator('[data-session-tab="cohort"]').click()
  await panel.locator('[data-session-cohort]').waitFor()
  return panel
}

async function closePanel(page) {
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  if (await panel.count()) {
    await panel.getByRole('button', { name: /^(Close|關閉)$/ }).click()
    await panel.waitFor({ state: 'detached' })
  }
}

async function recordTasks(panel, issue = 'none') {
  for (const [index, taskId] of TASKS.entries()) {
    await panel.locator(`[data-session-current="${taskId}"]`).waitFor()
    if (issue !== 'none' && taskId === 'shortlist') {
      await panel.getByLabel('Issue severity').selectOption(issue)
      await panel.getByLabel('Observer note').fill('Needed a hint to compare buyers.')
    }
    await panel.locator('[data-record-assistance="unaided"]').click()
    if (index < TASKS.length - 1) await panel.locator(`[data-session-current="${TASKS[index + 1]}"]`).waitFor()
  }
}

async function finishSlot(panel) {
  await panel.locator('[data-finish-session]').click()
  await panel.locator('[data-confirm-finish]').click()
  await panel.locator('[data-session-cohort]').waitFor()
}

async function runSlot(page, code, issue = 'none') {
  await openAssignedPlaybook(page, code)
  const panel = await cohortTab(page)
  const row = panel.locator(`[data-cohort-row="${code}"]`)
  assert.equal(await panel.locator(`[data-run-code="${code}"]`).getAttribute('data-run-blocker'), 'attestation')
  assert.match(await panel.locator(`[data-run-code="${code}"] [data-run-blocker-reason]`).innerText(), /presence.*consent.*offline/)
  await row.locator('[data-attest-present]').check()
  await row.locator('[data-attest-consent]').check()
  await row.locator('[data-attest-offline]').check()
  assert.equal(await panel.locator(`[data-run-code="${code}"]`).getAttribute('data-run-blocker'), 'none')
  await panel.locator(`[data-cohort-start="${code}"]`).click()
  await panel.locator('[data-session-runner]').waitFor()
  await recordTasks(panel, issue)
  await finishSlot(panel)
  return panel
}

const ASSIGNED_PLAYBOOK = { P01: 'services', P02: 'services', P03: 'wholesale', P04: 'partnership', P05: 'agency' }

async function openAssignedPlaybook(page, code) {
  const playbook = ASSIGNED_PLAYBOOK[code]
  await page.locator('.g-rail').getByRole('button', { name: /^My brand/ }).click()
  const settings = page.locator('.g-inline-work')
  const select = settings.getByLabel('Follow-up playbook')
  if (await select.inputValue() !== playbook) {
    await select.selectOption(playbook)
    const saved = page.waitForResponse(response => response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
    await settings.getByRole('button', { name: 'Save profile' }).click()
    assert.ok((await saved).ok())
    await settings.waitFor({ state: 'detached' })
    return
  }
  await settings.getByRole('button', { name: /^(Close|關閉)$/ }).click()
  await settings.waitFor({ state: 'detached' })
}

async function scoreSlot(page, code, note) {
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  for (const criterion of ['accuracy', 'isolation', 'preservation', 'confidence']) {
    await panel.locator(`[data-score-participant="${code}"][data-score-criterion="${criterion}"]`).selectOption('4')
  }
  await panel.locator(`[data-score-note="${code}"]`).fill(note)
}

async function downloadSlot(page, code) {
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  await panel.locator('[data-redaction-toggle]').uncheck()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.locator(`[data-export-slot="${code}"]`).click(),
  ])
  assert.equal(download.suggestedFilename(), `studio-pilot-slot-${code}.json`)
  return JSON.parse(readFileSync(await download.path(), 'utf8'))
}

async function importKit(page, kit, expected) {
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  await panel.locator('[data-import-slot-input]').setInputFiles({
    name: 'studio-pilot-slot.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(kit)),
  })
  await panel.locator('[data-cohort-notice]').filter({ hasText: expected }).waitFor({ timeout: 10000 })
}

async function downloadPack(page) {
  const panel = await pilotPanel(page)
  await panel.locator('[data-redaction-toggle]').check()
  await panel.locator('[data-session-tab="review"]').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'), panel.locator('[data-export-facilitator-pack]').click(),
  ])
  return readFileSync(await download.path())
}

async function verifyReviewedMerge(page, scope, first, second) {
  const panel = await pilotPanel(page)
  const thread = page.url()
  const review = async () => {
    await page.reload()
    await page.locator('.g-composer textarea').waitFor()
    await pilotPanel(page)
    await panel.locator('[data-session-tab="review"]').click()
    await panel.locator('[data-session-review]').waitFor()
    assert.equal(page.url(), thread)
  }
  const preview = panel.locator('[data-pack-preview]')
  const upload = async buffer => {
    await panel.locator('[data-import-facilitator-pack-input]').setInputFiles({
      name: 'qa-review.json', mimeType: 'application/json', buffer,
    })
    await preview.waitFor()
  }
  const confirm = async () => {
    await preview.locator('[data-confirm-pack-import]').click()
    await panel.locator('[data-pack-notice="ok"]').filter({ hasText: /Imported facilitator pack/ }).waitFor()
    await preview.waitFor({ state: 'detached' })
  }
  const readState = () => page.evaluate(scope => {
    const keys = ['scorecards', 'imported-slots', 'findings', 'decision', 'session', 'viewed', 'exports', 'session-history']
    return Object.fromEntries(keys.map(key => [key, JSON.parse(localStorage.getItem(`${scope}:pilot-${key}`))]))
  }, scope)
  for (const participant of [first, second]) {
    await upload(await downloadPack(participant))
    assert.equal(await preview.getAttribute('data-pack-preview-conflicts'), '0')
    await confirm()
  }
  const firstPanel = await cohortTab(first)
  await firstPanel.locator('[data-score-participant="P01"][data-score-criterion="accuracy"]').selectOption('5')
  const incoming = await downloadPack(first)
  const [evidence] = await Promise.all([
    page.waitForEvent('download'), panel.locator('[data-export-facilitator-pack]').click(),
  ])
  assert.equal(evidence.suggestedFilename(), 'studio-pilot-facilitator-pack.json')
  const before = await readState()
  assert.equal(before.session.provenance, 'qa_dry_run')
  assert.ok(before.session.current && !before.session.endedAt)
  assert.equal(before.scorecards.length, 2)
  assert.deepEqual(before.scorecards.map(card => card.accuracy), [4, 4])
  assert.equal(before.findings.length, 5)
  assert.equal(before.decision.decision, 'iterate_simulation')
  await upload(incoming)
  const item = preview.locator('[data-pack-conflict="scorecard_conflict"][data-conflict-participant="P01"]')
  assert.equal(await item.getByRole('radio', { name: /Keep local/ }).isChecked(), true)
  assert.equal(await preview.getAttribute('data-pack-preview-replace'), '0')
  await item.getByRole('radio', { name: /Use incoming/ }).check()
  assert.equal(await preview.getAttribute('data-pack-preview-replace'), '1')
  assert.equal(await preview.getAttribute('data-pack-preview-conflicts'), '0')
  assert.match(await item.innerText(), /accuracy 4.*accuracy 5/s)
  assert.deepEqual(await readState(), before)
  await preview.screenshot({ path: 'test-results/phase47-qa-merge.png' })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    assert.equal(await preview.evaluate(node => node.scrollWidth <= node.clientWidth + 2), true)
    assert.equal(await item.getByRole('radio', { name: /Use incoming/ }).isChecked(), true)
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await item.getByRole('radio', { name: /Keep local/ }).check()
  assert.equal(await preview.getAttribute('data-pack-preview-conflicts'), '1')
  await preview.locator('[data-cancel-pack-import]').click()
  assert.deepEqual(await readState(), before)
  await upload(incoming)
  assert.equal(await item.getByRole('radio', { name: /Keep local/ }).isChecked(), true)
  await item.getByRole('radio', { name: /Use incoming/ }).check()
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.endsWith(':pilot-pack-import')) {
        Storage.prototype.setItem = original
        throw new Error('QA simulated browser storage failure')
      }
      return original.call(this, key, value)
    }
  })
  await preview.locator('[data-confirm-pack-import]').click()
  await panel.locator('[data-pack-notice="error"]').filter({ hasText: /storage/ }).waitFor()
  assert.deepEqual(await readState(), before)
  await confirm()
  const after = await readState()
  assert.deepEqual(after, { ...before, scorecards: JSON.parse(incoming).scorecards.concat(before.scorecards[1]) })
  assert.equal(after.scorecards[0].accuracy, 5)
  assert.equal(await panel.locator('[data-handoff-item="facilitator-pack"]').getAttribute('data-handoff-stale'), 'yes')
  assert.equal(page.url(), thread)
  await review()
  assert.match(await panel.locator('[data-pack-replaced]').innerText(), /scorecard · P01/)
  assert.deepEqual(await readState(), after)
  await panel.locator('[data-session-tab="cohort"]').click()
  assert.match(await panel.locator('[data-imported-scorecard="P01"]').innerText(), /accuracy 5/)
  assert.match(await panel.locator('[data-imported-scorecard="P02"]').innerText(), /accuracy 4/)
  await panel.locator('[data-session-tab="review"]').click()
  await panel.locator('[data-restore-pack]').click()
  await panel.locator('[data-cancel-pack-restore]').click()
  assert.deepEqual(await readState(), after)
  await panel.locator('[data-restore-pack]').click()
  await panel.locator('[data-confirm-pack-restore]').click()
  await panel.locator('[data-pack-restore-audit]').waitFor()
  assert.equal(await panel.locator('[data-restore-pack]').count(), 0)
  assert.deepEqual(await readState(), before)
  assert.equal(await panel.locator('[data-handoff-item="facilitator-pack"]').getAttribute('data-handoff-done'), 'yes')
  await review()
  await panel.locator('[data-pack-restore-audit]').waitFor()
  assert.equal(await panel.locator('[data-restore-pack]').count(), 0)
  assert.deepEqual(await readState(), before)
  await panel.locator('[data-facilitator-pack]').screenshot({ path: 'test-results/phase47-qa-restored.png' })
  await panel.locator('[data-session-tab="cohort"]').click()
  assert.match(await panel.locator('[data-imported-scorecard="P01"]').innerText(), /accuracy 4/)
  console.log('phase47_browser_ok', JSON.stringify({
    evidence: 'isolated QA fixtures only', humanParticipants: 0, sameChat: true, rollback: true,
    p01: [4, 5, 4], p02: 4, findingsPreserved: 5, decisionPreserved: true, activeQaSessionPreserved: true,
    reloads: 2, oneTimeRestore: true, responsive: [390, 320],
  }))
}

async function verifyDecisionImpact() {
  const lead = await makePage()
  const page = lead.page
  await signUp(page, 'qa48review')
  const panel = await cohortTab(page)
  const thread = page.url()
  let incoming
  for (const code of ['P01', 'P02', 'P03', 'P04', 'P05']) {
    const sample = await makePage()
    await signUp(sample.page, 'qa48sample')
    const slot = await runSlot(sample.page, code)
    await scoreSlot(sample.page, code, '')
    await importKit(page, await downloadSlot(sample.page, code), new RegExp(`Imported ${code}`))
    if (code === 'P01') {
      await slot.locator('[data-score-participant="P01"][data-score-criterion="accuracy"]').selectOption('3')
      incoming = await downloadPack(sample.page)
    }
    await sample.context.close()
  }
  const review = async () => {
    await panel.locator('[data-session-tab="review"]').click()
    await panel.locator('[data-session-review]').waitFor()
  }
  const decision = panel.locator('[data-handoff-item="decision"]')
  const ratings = panel.locator('[data-review-gate="ratings"]')
  const download = async selector => {
    const [file] = await Promise.all([page.waitForEvent('download'), panel.locator(selector).click()])
    return readFileSync(await file.path(), 'utf8')
  }
  const chooseScore = async () => {
    await panel.locator('[data-import-facilitator-pack-input]').setInputFiles({
      name: 'qa-only-rating.json', mimeType: 'application/json', buffer: incoming,
    })
    const row = panel.locator('[data-pack-conflict="scorecard_conflict"][data-conflict-participant="P01"]')
    await row.waitFor()
    assert.equal(await row.getByRole('radio', { name: /Keep local/ }).isChecked(), true)
    await row.getByRole('radio', { name: /Use incoming/ }).check()
  }
  const apply = async () => {
    await panel.locator('[data-confirm-pack-import]').click()
    await panel.locator('[data-decision-outdated]').waitFor()
    assert.equal(await ratings.getAttribute('data-passed'), 'false')
    assert.equal(await decision.getAttribute('data-handoff-done'), 'no')
    assert.match(await decision.innerText(), /Ratings · Pass → Fail/)
    assert.equal(page.url(), thread)
  }
  await review()
  assert.equal(await ratings.getAttribute('data-passed'), 'true')
  await panel.locator('[data-decision-select]').selectOption('iterate_simulation')
  await panel.locator('[data-decision-rationale]').fill('QA fixture for the ratings regression')
  await panel.locator('[data-save-decision]').click()
  await panel.locator('[data-decision-saved]').waitFor()
  await panel.locator('[data-session-tab="cohort"]').click()
  await download('[data-export-evidence-report]')
  await review()
  await download('[data-export-facilitator-pack]')
  const originalDecision = () => page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find(key => key.endsWith(':pilot-decision'))))
  const original = await originalDecision()
  assert.ok(original)
  await chooseScore()
  const impact = panel.locator('[data-pack-impact]')
  assert.equal(await impact.getAttribute('data-impact-decision'), 'review')
  assert.match(await impact.innerText(), /P01 Accuracy 4 → 3/)
  assert.match(await impact.innerText(), /4\.0 → 3\.8/)
  assert.match(await impact.innerText(), /Ratings · Pass → Fail/)
  assert.equal(await impact.locator('[data-impact-exports]').getAttribute('data-impact-exports'), '2')
  assert.equal(await decision.getAttribute('data-handoff-done'), 'yes')
  assert.equal(await ratings.getAttribute('data-passed'), 'true')
  assert.equal(await originalDecision(), original)
  await panel.locator('[data-pack-preview]').screenshot({ path: 'test-results/phase48-qa-preview.png' })
  await apply()
  assert.equal(await originalDecision(), original)
  await page.reload()
  await page.locator('.g-composer textarea').waitFor()
  const cue = page.locator('[data-pilot-cue="decision"]')
  await cue.waitFor()
  assert.match(await cue.innerText(), /Ratings · Pass → Fail/)
  await cue.locator('[data-pilot-cue-review]').click()
  await panel.locator('[data-session-review][data-decision-status="review"]').waitFor()
  assert.equal(await decision.getAttribute('data-handoff-done'), 'no')
  await panel.locator('[data-review-next]').screenshot({ path: 'test-results/phase48-qa-recovery.png' })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const overflow = await panel.locator('[data-review-next], [data-handoff-checklist], [data-session-review]')
      .evaluateAll(nodes => nodes.some(node => node.scrollWidth > node.clientWidth + 3))
    assert.equal(overflow, false, `review overflow at ${width}px`)
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await panel.locator('[data-review-rating="P01-accuracy"]').click()
  await panel.locator('[data-cohort-row="P01"]:focus').waitFor()
  assert.match(await panel.locator('[data-imported-scorecard="P01"]').innerText(), /accuracy 3/)
  await review()
  await panel.locator('[data-review-undo]').click()
  await panel.locator('[data-confirm-pack-restore]').click()
  await panel.locator('[data-pack-restore-audit]').waitFor()
  assert.equal(await decision.getAttribute('data-handoff-done'), 'yes')
  assert.equal(await ratings.getAttribute('data-passed'), 'true')
  assert.equal(await originalDecision(), original)
  assert.equal(await panel.locator('[data-review-next]').count(), 0)
  await chooseScore()
  await apply()
  await panel.locator('[data-review-export="evidence-report"]').click()
  const report = await download('[data-export-evidence-report]')
  assert.match(report, /Review required/)
  assert.match(report, /Ratings · Pass → Fail/)
  assert.doesNotMatch(report, /QA fixture for the ratings regression/)
  await review()
  assert.equal(await panel.locator('[data-review-export="evidence-report"]').count(), 0)
  assert.equal(await panel.locator('[data-review-undo]').count(), 0)
  await panel.locator('[data-review-reconfirm]').click()
  await panel.locator('[data-decision-select]:focus').waitFor()
  assert.deepEqual(await panel.locator('[data-decision-select] option[value="proceed_hosted"]').evaluate(option => ({
    disabled: option.disabled, blocked: option.matches(':disabled'), selected: option.selected,
  })), { disabled: true, blocked: true, selected: false })
  await panel.locator('[data-save-decision]').click()
  await panel.locator('[data-session-review][data-decision-status="current"]').waitFor()
  assert.equal(await ratings.getAttribute('data-passed'), 'false')
  assert.equal(await decision.getAttribute('data-handoff-done'), 'yes')
  assert.equal(page.url(), thread)
  await lead.context.close()
  console.log('phase48_browser_ok', JSON.stringify({
    evidence: 'isolated QA fixtures only', humanParticipants: 0, accuracy: [4, 3.8, 4], sameChat: true,
    preview: true, staleFiles: 2, reload: true, undo: true, exportedWarning: true, reconfirmed: true,
  }))
}

try {
  const lead = await makePage()
  await signUp(lead.page, 'qa27f')
  let fPanel = await cohortTab(lead.page)

  const p01 = await makePage()
  await signUp(p01.page, 'qa27p1')
  await runSlot(p01.page, 'P01', 'p1')
  const p01RunPanel = p01.page.locator('.g-inline-work[data-work="pilotSession"]')
  assert.equal(await p01RunPanel.locator('[data-run-code="P01"]').getAttribute('data-run-stage'), 'finished')
  assert.equal(await p01RunPanel.locator('[data-run-code="P01"]').getAttribute('data-run-next'), 'score')
  await scoreSlot(p01.page, 'P01', 'First pass citation checked.')
  assert.equal(await p01RunPanel.locator('[data-run-code="P01"]').getAttribute('data-run-stage'), 'scored')
  assert.equal(await p01RunPanel.locator('[data-run-code="P01"]').getAttribute('data-run-next'), 'export')
  const p01KitV1 = await downloadSlot(p01.page, 'P01')
  assert.equal(await p01RunPanel.locator('[data-run-code="P01"]').getAttribute('data-run-stage'), 'exported')
  assert.equal(await p01RunPanel.locator('[data-run-code="P01"]').getAttribute('data-run-next'), 'done')
  await p01.page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.endsWith(':pilot-exports'))
    const markers = JSON.parse(localStorage.getItem(key))
    markers['slot-kit:P01'].checksum = '0000000000000000'
    localStorage.setItem(key, JSON.stringify(markers))
  })
  await p01.page.reload()
  await p01.page.locator('.g-composer textarea').waitFor()
  const stalePanel = await cohortTab(p01.page)
  assert.equal(await stalePanel.locator('[data-run-code="P01"]').getAttribute('data-run-stage'), 'scored')
  assert.equal(await stalePanel.locator('[data-run-code="P01"]').getAttribute('data-run-next'), 'export')
  assert.equal(await stalePanel.locator('[data-run-code="P01"]').getAttribute('data-run-export-marker'), 'stale')
  await stalePanel.locator('[data-run-code="P01"] [data-run-marker-stale]').waitFor()
  const firstPanel = await cohortTab(p01.page)
  await firstPanel.locator('[data-redaction-toggle]').check()
  const [safeSlot] = await Promise.all([
    p01.page.waitForEvent('download'),
    firstPanel.locator('[data-export-slot="P01"]').click(),
  ])
  const safeKit = JSON.parse(readFileSync(await safeSlot.path(), 'utf8'))
  assert.equal(safeKit.scorecard.notes, '[redacted]')
  assert.equal(safeKit.attempts[0].taskResults[1].note, '[redacted]')
  assert.notEqual(safeKit.checksum, p01KitV1.checksum)

  const p02 = await makePage()
  await signUp(p02.page, 'qa27p2')
  await runSlot(p02.page, 'P02')
  await scoreSlot(p02.page, 'P02', 'Second pass citation checked.')
  const p02Kit = await downloadSlot(p02.page, 'P02')

  await importKit(lead.page, p01KitV1, /Imported P01 kit \(1 attempt\(s\)\)\./)
  await importKit(lead.page, p02Kit, /Imported P02 kit \(1 attempt\(s\)\)\./)

  let p01Panel = await cohortTab(p01.page)
  await p01Panel.locator('[data-cohort-row="P01"] [data-attest-present]').check()
  await p01Panel.locator('[data-cohort-row="P01"] [data-attest-consent]').check()
  await p01Panel.locator('[data-cohort-row="P01"] [data-attest-offline]').check()
  await p01Panel.locator('[data-cohort-start="P01"]').click()
  await p01Panel.locator('[data-session-runner]').waitFor()
  await recordTasks(p01Panel)
  await finishSlot(p01Panel)
  await scoreSlot(p01.page, 'P01', 'Re-run citation checked.')
  const p01KitV2 = await downloadSlot(p01.page, 'P01')
  assert.equal(p01KitV2.attempts.length, 2)
  await importKit(lead.page, p01KitV2, /Updated P01: 2 attempt\(s\) merged\./)
  fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="critical"]').innerText(), '1')
  assert.equal(await fPanel.locator('[data-cohort-recommendation]').getAttribute('data-cohort-recommendation'), 'blocked')

  await fPanel.locator('[data-session-tab="review"]').click()
  assert.equal(await fPanel.locator('[data-review-gate="safety"]').getAttribute('data-passed'), 'false')
  await fPanel.locator('[data-triage-findings]').click()
  const findingsTab = fPanel.locator('[data-session-findings]')
  await findingsTab.waitFor()
  await findingsTab.locator('[data-observed-issue]').waitFor()
  await findingsTab.locator('[data-use-issue]').click()
  await findingsTab.locator('[data-finding-category]').selectOption('usability')
  await findingsTab.locator('[data-finding-title]').fill('Buyer comparison needed a hint')
  await findingsTab.locator('[data-finding-owner]').fill('OwnerP1Unique')
  await findingsTab.locator('[data-add-finding]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Finding added/ }).waitFor()
  const finding = findingsTab.locator('[data-finding]').first()
  const findingId = await finding.getAttribute('data-finding')
  await finding.locator('[data-finding-start-fix]').click()
  await finding.locator('[data-finding-fix-note]').fill('Clarified buyer ranking labels and added an inline hint.')
  await finding.locator('[data-finding-mark-fixed]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Marked as fixed and awaiting retest/ }).waitFor()
  await finding.locator('[data-finding-retest-note]').fill('Re-ran P01 without a hint.')
  await finding.locator('[data-finding-retest-pass]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Retest passed/ }).waitFor()
  assert.equal(await finding.getAttribute('data-finding-state'), 'closed')
  const passedOutcome = lead.page.locator(`[data-pilot-outcome="passed"][data-outcome-finding="${findingId}"]`)
  await passedOutcome.waitFor({ state: 'attached' })
  assert.match(await passedOutcome.textContent(), /Retest passed, attempt .+ · Safety gate changed\./)
  assert.equal(await lead.page.locator('[data-pilot-cue]').getAttribute('data-outcomes').then(value => value.includes(`${findingId}:passed`)), true)

  await findingsTab.locator('[data-finding-form-participant]').selectOption('P02')
  await findingsTab.locator('[data-finding-title]').fill('Debrief: label wording could be clearer')
  await findingsTab.locator('[data-finding-owner]').fill('OwnerP3Unique')
  await findingsTab.locator('[data-add-finding]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Finding added/ }).waitFor()
  assert.equal(await findingsTab.locator('[data-finding]').count(), 2)
  await fPanel.locator('[data-session-tab="cohort"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  assert.equal(await fPanel.locator('[data-cohort-recommendation]').getAttribute('data-cohort-recommendation'), 'continue')

  await fPanel.locator('[data-session-tab="review"]').click()
  const review = fPanel.locator('[data-session-review]')
  await review.waitFor()
  assert.equal(await review.locator('[data-review-recommendation]').getAttribute('data-review-recommendation'), 'continue')
  assert.equal(await review.locator('[data-review-metric="run"]').innerText(), '2/5')
  assert.equal(await review.locator('[data-review-metric="historical-critical"]').innerText(), '1')
  assert.equal(await review.locator('[data-review-metric="unresolved-critical"]').innerText(), '0')
  assert.equal(await review.locator('[data-review-metric="open-findings"]').innerText(), '1')
  assert.equal(await review.locator('[data-review-gate]').count(), 5)
  assert.equal(await review.locator('[data-decision-select] option[value="proceed_hosted"]').evaluate(option => option.disabled), true)
  assert.equal(await review.locator('[data-redaction-toggle-review]').isChecked(), true)
  await review.locator('[data-review-gates]').screenshot({ path: 'test-results/phase27-gates.png' })
  await review.locator('[data-redaction-toggle-review]').uncheck()
  assert.match(await review.locator('[data-task-coverage]').innerText(), /Task detail coverage: 2\/2 latest finished attempts/)
  assert.match(await review.locator('[data-task-coverage]').innerText(), /Small sample/)
  assert.equal(await review.locator('[data-review-task]').count(), 7)
  assert.equal(await review.locator('[data-review-task="sourced_answer"]').getAttribute('data-observed'), '2')
  assert.match(await review.locator('[data-review-task="sourced_answer"]').innerText(), /Unaided 2/)
  assert.match(await review.locator('[data-finding-themes-summary]').innerText(), /2 finding\(s\) · open 1 · closed 1 · critical open 0/)
  assert.equal(await review.locator('[data-review-theme]').count(), 1)
  assert.match(await review.locator('[data-review-theme="usability"]').innerText(), /Total 2/)
  assert.match(await review.locator('[data-review-theme="usability"]').innerText(), /P1 1 \/ P2 0 \/ P3 1/)
  assert.equal(await review.locator('[data-review-criterion="accuracy"]').getAttribute('data-n'), '2')
  assert.match(await review.locator('[data-review-criterion="accuracy"]').innerText(), /4\.00/)
  assert.match(await review.locator('[data-review-criterion="accuracy"]').innerText(), /n 2 · 4–4/)

  await review.locator('[data-decision-select]').selectOption('iterate_simulation')
  await review.locator('[data-decision-owner]').fill('PilotOwnerUnique')
  await review.locator('[data-decision-rationale]').fill('RationaleUniqueText: fix the label wording before another run.')
  await review.locator('[data-decision-followup]').fill('FollowUpUniqueText: re-run P01 next week.')
  await lead.page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.endsWith(':pilot-decision')) {
        Storage.prototype.setItem = original
        throw new Error('Simulated storage failure')
      }
      return original.call(this, key, value)
    }
  })
  await review.locator('[data-save-decision]').click()
  await review.locator('[data-review-notice="error"]').filter({ hasText: /Could not save/ }).waitFor()
  assert.equal(await review.locator('[data-decision-saved]').count(), 0)
  await review.locator('[data-save-decision]').click()
  await review.locator('[data-review-notice]').filter({ hasText: /Decision record saved/ }).waitFor()
  const savedDecision = await review.locator('[data-decision-saved]').innerText()
  assert.match(savedDecision, /Fix findings and re-run/)
  assert.match(savedDecision, /PilotOwnerUnique/)
  const [decisionDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    review.locator('[data-export-decision]').click(),
  ])
  assert.equal(decisionDownload.suggestedFilename(), 'studio-pilot-decision-record.md')
  const fullDecisionMd = readFileSync(await decisionDownload.path(), 'utf8')
  assert.match(fullDecisionMd, /Fix findings and re-run/)
  assert.match(fullDecisionMd, /RationaleUniqueText: fix the label wording before another run\./)
  assert.match(fullDecisionMd, /PilotOwnerUnique/)
  assert.match(fullDecisionMd, /FollowUpUniqueText: re-run P01 next week\./)
  await lead.page.screenshot({ path: 'test-results/phase27-review.png' })

  const redactionSummaryText = await review.locator('[data-redaction-summary]').innerText()
  assert.match(redactionSummaryText, /observer notes 1/)
  assert.match(redactionSummaryText, /scorecard notes 2/)
  assert.match(redactionSummaryText, /findings 2 \(7 text fields\)/)
  assert.match(redactionSummaryText, /decision fields 3/)
  assert.match(redactionSummaryText, /status OFF/)
  const retentionText = await review.locator('[data-local-retention]').innerText()
  assert.match(retentionText, /current session none/)
  assert.match(retentionText, /imported kits 2/)
  assert.match(retentionText, /findings 2/)
  assert.match(retentionText, /decision yes/)

  await review.locator('[data-redaction-preview-button]').click()
  const preview = review.locator('[data-redaction-preview-content]')
  await preview.waitFor()
  const previewText = await preview.innerText()
  assert.match(previewText, /\[redacted\]/)
  assert.match(previewText, /## Decision record \/ 決定紀錄/)
  assert.match(previewText, /### P1 · \[redacted\] · P01/)
  assert.match(previewText, /- Fix: \[redacted\]/)
  for (const text of SENSITIVE) {
    assert.equal(previewText.includes(text), false, `redacted preview must not include ${text}`)
  }

  await review.locator('[data-redaction-toggle-review]').check()
  assert.match(await review.locator('[data-redaction-summary]').innerText(), /status ON/)
  await fPanel.locator('[data-session-tab="cohort"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  assert.equal(await fPanel.locator('[data-redaction-toggle]').isChecked(), true)

  const [evidenceDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-evidence-report]').click(),
  ])
  assert.equal(evidenceDownload.suggestedFilename(), 'studio-pilot-evidence-report.md')
  const redactedEvidence = readFileSync(await evidenceDownload.path(), 'utf8')
  assert.match(redactedEvidence, /Recommendation: \*\*Continue pilot\*\*/)
  assert.match(redactedEvidence, /1 historical P0\/P1 incident retained · all resolved by verified retest/)
  assert.match(redactedEvidence, /Summary: 2 total · 1 closed · 1 open · 0 critical open/)
  assert.match(redactedEvidence, /### P1 · \[redacted\] · P01/)
  assert.match(redactedEvidence, /- Decision: \*\*Fix findings and re-run\*\* \/ \*\*先修正再重測\*\*/)
  assert.match(redactedEvidence, /\[redacted\]/)
  for (const text of SENSITIVE) {
    assert.equal(redactedEvidence.includes(text), false, `redacted evidence report must not include ${text}`)
  }

  const [csvDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-scorecard]').click(),
  ])
  assert.equal(csvDownload.suggestedFilename(), 'studio-pilot-scorecard.csv')
  const csvLines = readFileSync(await csvDownload.path(), 'utf8').trim().split(/\r?\n/)
  assert.equal(csvLines.length, 6)
  const csvHeader = csvLines[0].split(',')
  const notesIndex = csvHeader.indexOf('notes')
  const p01Csv = csvLines.find(line => line.startsWith('P01,')).split(',')
  const p02Csv = csvLines.find(line => line.startsWith('P02,')).split(',')
  assert.equal(csvHeader.indexOf('open_findings') + 1, csvHeader.indexOf('critical_findings_open'))
  assert.equal(p01Csv[notesIndex], '[redacted]')
  assert.equal(p02Csv[notesIndex], '[redacted]')
  assert.equal(p01Csv[csvHeader.indexOf('prior_critical_issues')], '1')
  assert.equal(p02Csv[csvHeader.indexOf('open_findings')], '1')
  assert.equal(csvLines.join('\n').includes('Re-run citation checked.'), false)
  assert.equal(csvLines.join('\n').includes('Second pass citation checked.'), false)

  const [kitDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-pilot-kit]').click(),
  ])
  const kitReport = JSON.parse(readFileSync(await kitDownload.path(), 'utf8'))
  const kitJson = JSON.stringify(kitReport)
  assert.equal(kitReport.findings.length, 2)
  assert.equal(kitReport.findings.every(item => item.title === '[redacted]'), true)
  assert.equal(kitReport.decision.decision, 'iterate_simulation')
  assert.equal(kitReport.decision.rationale, '[redacted]')
  assert.equal(kitReport.metrics.findingsClosed, 1)
  assert.equal(kitReport.metrics.resolvedCriticalIncidents, 1)
  assert.equal(kitReport.participants[0].scorecard.notes, '[redacted]')
  assert.equal(kitReport.participants[0].scorecard.accuracy, 4)
  for (const text of SENSITIVE) {
    assert.equal(kitJson.includes(text), false, `redacted kit must not include ${text}`)
  }

  const [runSheetDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-run-sheet]').click(),
  ])
  const redactedRunSheet = readFileSync(await runSheetDownload.path(), 'utf8')
  assert.match(redactedRunSheet, /- Decision: \*\*Fix findings and re-run\*\* \/ \*\*先修正再重測\*\*/)
  assert.match(redactedRunSheet, /## Findings \/ 試用發現/)
  assert.match(redactedRunSheet, /\[redacted\]/)
  for (const text of SENSITIVE) {
    assert.equal(redactedRunSheet.includes(text), false, `redacted run sheet must not include ${text}`)
  }

  await fPanel.locator('[data-session-tab="review"]').click()
  await fPanel.locator('[data-session-review]').waitFor()
  const [redactedDecisionDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-decision]').click(),
  ])
  const redactedDecisionMd = readFileSync(await redactedDecisionDownload.path(), 'utf8')
  assert.match(redactedDecisionMd, /\[redacted\]/)
  assert.match(redactedDecisionMd, /Fix findings and re-run/)
  for (const text of ['RationaleUniqueText', 'PilotOwnerUnique', 'FollowUpUniqueText']) {
    assert.equal(redactedDecisionMd.includes(text), false, `redacted decision record must not include ${text}`)
  }

  await lead.page.reload()
  await lead.page.locator('.g-composer textarea').waitFor()
  fPanel = await pilotPanel(lead.page)
  await fPanel.locator('[data-session-tab="review"]').click()
  await fPanel.locator('[data-decision-saved]').waitFor()
  assert.equal(await fPanel.locator('[data-decision-select]').inputValue(), 'iterate_simulation')
  assert.equal(await fPanel.locator('[data-decision-owner]').inputValue(), 'PilotOwnerUnique')
  assert.equal(await fPanel.locator('[data-decision-outdated]').count(), 0)
  assert.equal(await fPanel.locator('[data-redaction-toggle-review]').isChecked(), true)
  await fPanel.locator('[data-session-tab="findings"]').click()
  await fPanel.locator('[data-finding-title]').fill('Cue finding after the decision')
  await fPanel.locator('[data-add-finding]').click()
  await fPanel.locator('[data-findings-notice]').filter({ hasText: /Finding added/ }).waitFor()
  await closePanel(lead.page)
  const decisionCue = lead.page.locator('[data-pilot-cue="decision"]')
  await decisionCue.waitFor()
  assert.match(await decisionCue.innerText(), /findings/)
  assert.equal(await decisionCue.getAttribute('data-human-critical'), '0')
  assert.doesNotMatch(await decisionCue.getAttribute('data-hosting-blockers'), /human-p0-p1/)
  assert.match(await decisionCue.innerText(), /Hosting unavailable: missing-brand/)
  assert.doesNotMatch(await decisionCue.innerText(), /P3 hosting blocker/)
  await decisionCue.locator('[data-pilot-cue-missing]').click()
  await lead.page.locator('.g-notice, [role="status"]').filter({ hasText: /No new session was started/ }).waitFor()
  const panelAgain = await pilotPanel(lead.page)
  await panelAgain.locator('[data-session-tab="findings"]').click()
  await panelAgain.locator('[data-finding-form] [data-finding-severity]').selectOption('p1')
  await panelAgain.locator('[data-finding-title]').fill('Human gate cue')
  await panelAgain.locator('[data-add-finding]').click()
  await panelAgain.locator('[data-findings-notice]').filter({ hasText: /Finding added/ }).waitFor()
  const humanFindingId = await panelAgain.locator('[data-finding]', { hasText: 'Human gate cue' }).getAttribute('data-finding')
  await closePanel(lead.page)
  const humanCue = lead.page.locator(`[data-pilot-cue-finding="${humanFindingId}"][data-pilot-cue-effect="human-gate"]`)
  await humanCue.waitFor()
  await lead.page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.endsWith(':pilot-findings'))
    const findings = JSON.parse(localStorage.getItem(key))
    findings.push({
      id: 'finding-qa-cue', participantId: 'P01', category: 'usability', severity: 'p1',
      title: 'QA excluded cue', provenance: 'qa_dry_run', state: 'open',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), retests: [],
    })
    localStorage.setItem(key, JSON.stringify(findings))
    window.dispatchEvent(new Event('buyeros-pilot-status'))
  })
  assert.equal(await lead.page.locator('[data-pilot-cue-finding="finding-qa-cue"]').count(), 0)
  const reviewOnly = lead.page.locator('[data-pilot-cue-effect="review-only"]')
  assert.match(await reviewOnly.first().innerText(), /not a hosting blocker/)
  await humanCue.click()
  const opened = lead.page.locator(`[data-finding="${humanFindingId}"]`)
  await opened.waitFor()
  assert.equal(await opened.getAttribute('data-finding-selected'), 'yes')
  assert.equal(await opened.getAttribute('data-finding-state'), 'open')
  await opened.locator('[data-finding-viewed]').waitFor()
  assert.match(await opened.locator('[data-finding-viewed]').innerText(), /gate still open/)
  const boundBrandId = await lead.page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.endsWith(':pilot-findings'))
    return JSON.parse(localStorage.getItem(key)).find(item => item.title === 'Human gate cue')?.brandId
  })
  if (!boundBrandId) throw new Error('The human finding has no bound brand.')
  await closePanel(lead.page)
  await lead.page.locator('.g-brand').click()
  const switcher = lead.page.locator('.g-inline-work[data-work="brands"]')
  await switcher.getByRole('button', { name: 'Create a brand', exact: true }).click()
  const profile = lead.page.locator('.g-inline-work[data-work="profile"]')
  await profile.locator('form').getByRole('button', { name: 'New brand', exact: true }).click()
  await profile.getByLabel('Brand name').fill('Retest Wrong Brand')
  await profile.getByLabel('Follow-up playbook').selectOption('services')
  const created = lead.page.waitForResponse(response => response.url().endsWith('/api/pilot/workspace') && response.request().method() === 'PUT')
  await profile.getByRole('button', { name: 'Create brand', exact: true }).click()
  assert.ok((await created).ok())
  await closePanel(lead.page)
  await lead.page.evaluate(({ findingId, brandId }) => {
    const key = Object.keys(localStorage).find(item => item.endsWith(':pilot-findings'))
    const findings = JSON.parse(localStorage.getItem(key))
    const finding = findings.find(item => item.id === findingId)
    finding.brandId = brandId
    finding.state = 'fixed'
    finding.fixNote = 'Prepared for the wrong brand.'
    localStorage.setItem(key, JSON.stringify(findings))
    window.dispatchEvent(new Event('buyeros-pilot-status'))
  }, { findingId: humanFindingId, brandId: boundBrandId })
  await lead.page.reload()
  await lead.page.locator('.g-composer textarea').waitFor()
  const lockedPanel = await pilotPanel(lead.page)
  await lockedPanel.locator('[data-session-tab="findings"]').click()
  const locked = lockedPanel.locator(`[data-finding="${humanFindingId}"]`)
  await locked.locator('[data-finding-retest-locked]').waitFor()
  assert.equal(await locked.locator('[data-finding-retest-pass]').count(), 0)
  await decisionCue.locator('[data-pilot-cue-review]').click()
  await lead.page.locator('[data-session-review]').waitFor()
  await lead.page.locator('[data-saved-decision-brands]').waitFor()
  const handoff = lead.page.locator('[data-handoff-checklist]')
  assert.equal(await handoff.locator('[data-handoff-item="imported-kits"]').getAttribute('data-handoff-done'), 'no')
  assert.match(await handoff.locator('[data-handoff-item="imported-kits"]').innerText(), /2\/5/)
  const staleEvidence = handoff.locator('[data-handoff-item="evidence-report"]')
  assert.equal(await staleEvidence.getAttribute('data-handoff-done'), 'no')
  assert.equal(await staleEvidence.getAttribute('data-handoff-stale'), 'yes')
  assert.equal(await staleEvidence.locator('[data-handoff-marker]').getAttribute('data-handoff-marker'), 'yes')
  assert.match(await staleEvidence.locator('[data-handoff-stale-reason]').innerText(), /Stale: evidence changed/)
  const staleDecision = handoff.locator('[data-handoff-item="decision"]')
  assert.equal(await staleDecision.getAttribute('data-handoff-done'), 'no')
  assert.equal(await staleDecision.getAttribute('data-handoff-stale'), 'yes')
  assert.match(await staleDecision.locator('[data-handoff-stale-reason]').innerText(), /Decision out of date.*findings/)
  assert.match(await staleDecision.locator('[data-handoff-action="decision"]').innerText(), /Review decision/)
  await lead.page.locator(`[data-review-critical="${humanFindingId}"]`).click()
  await lead.page.locator(`[data-finding="${humanFindingId}"][data-finding-selected="yes"]`).waitFor()
  await lead.page.locator('[data-session-tab="review"]').click()
  assert.equal(await handoff.locator('[data-handoff-item="facilitator-pack"]').getAttribute('data-handoff-done'), 'no')
  assert.match(await handoff.locator('[data-handoff-item="facilitator-pack"]').innerText(), /studio-pilot-facilitator-pack\.json/)
  await fPanel.locator('[data-session-tab="cohort"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  const [freshEvidence] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-evidence-report]').click(),
  ])
  assert.equal(freshEvidence.suggestedFilename(), 'studio-pilot-evidence-report.md')
  await fPanel.locator('[data-session-tab="review"]').click()
  await fPanel.locator('[data-session-review]').waitFor()
  assert.equal(await handoff.locator('[data-handoff-item="evidence-report"]').getAttribute('data-handoff-done'), 'yes')
  assert.equal(await handoff.locator('[data-handoff-item="evidence-report"]').getAttribute('data-handoff-stale'), 'no')
  const [packDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    lead.page.locator('[data-export-facilitator-pack]').click(),
  ])
  assert.equal(packDownload.suggestedFilename(), 'studio-pilot-facilitator-pack.json')
  const exportedPack = JSON.parse(readFileSync(await packDownload.path(), 'utf8'))
  assert.equal(exportedPack.format, 'studio-pilot-facilitator-pack-v1')
  assert.equal(exportedPack.providerCalls, 0)
  assert.equal(exportedPack.emailsSent, 0)
  assert.equal(exportedPack.redacted, true)
  assert.equal(exportedPack.decision.decision, 'iterate_simulation')
  assert.equal(Object.keys(exportedPack).includes('chat'), false)
  assert.equal(exportedPack.exports['evidence-report'].format, 'markdown')
  assert.equal(typeof exportedPack.exports['evidence-report'].fingerprint, 'string')
  assert.equal(await handoff.locator('[data-handoff-item="facilitator-pack"]').getAttribute('data-handoff-done'), 'yes')
  const scopeInfo = await lead.page.evaluate(() => {
    const importedKey = Object.keys(localStorage).find(key => /:pilot-imported-slots$/.test(key)) ?? ''
    const scope = importedKey.replace(/:pilot-imported-slots$/, '')
    localStorage.setItem('unrelated-keep', 'keep-me')
    localStorage.setItem('buyeros:studio-review:1:other:other:pilot-imported-slots', 'other-evidence')
    return { scope }
  })
  assert.ok(scopeInfo.scope)
  const beforePurge = await lead.page.evaluate(scope => Object.keys(localStorage)
    .filter(key => key.startsWith(scope + ':pilot-')).sort(), scopeInfo.scope)
  assert.ok(beforePurge.some(key => key.endsWith(':pilot-findings')))
  assert.ok(beforePurge.some(key => key.endsWith(':pilot-decision')))
  assert.ok(beforePurge.some(key => key.endsWith(':pilot-imported-slots')))
  assert.ok(beforePurge.some(key => key.endsWith(':pilot-exports')))

  await lead.page.evaluate(() => {
    const original = Storage.prototype.removeItem
    Storage.prototype.removeItem = function (key) {
      if (key.endsWith(':pilot-imported-slots')) {
        Storage.prototype.removeItem = original
        throw new Error('Simulated storage failure')
      }
      return original.call(this, key)
    }
  })
  await fPanel.locator('[data-purge-local]').click()
  await fPanel.locator('[data-confirm-purge]').click()
  await fPanel.locator('[data-review-notice="error"]').filter({ hasText: /Cleanup incomplete/ }).waitFor()
  assert.equal(await fPanel.locator('[data-purge-audit]').count(), 0)
  assert.equal(await fPanel.locator('[data-review-metric="run"]').innerText(), '2/5')

  await fPanel.locator('[data-purge-local]').click()
  await fPanel.locator('[data-purge-confirm-box]').waitFor()
  assert.match(await fPanel.locator('[data-local-retention]').innerText(), /imported kits 2/)
  await fPanel.locator('[data-confirm-purge]').click()
  await fPanel.locator('[data-purge-audit]').waitFor()
  assert.match(await fPanel.locator('[data-review-notice]').innerText(), /Cleared local pilot data/)
  const afterPurge = await lead.page.evaluate(scope => ({
    scopeKeys: Object.keys(localStorage).filter(key => key.startsWith(scope + ':pilot-')).sort(),
    unrelated: localStorage.getItem('unrelated-keep'),
  }), scopeInfo.scope)
  assert.deepEqual(afterPurge.scopeKeys, [scopeInfo.scope + ':pilot-purge-audit'])
  assert.equal(afterPurge.unrelated, 'keep-me')
  assert.equal(await fPanel.locator('[data-review-metric="run"]').innerText(), '0/5')
  const afterPurgeRetention = await fPanel.locator('[data-local-retention]').innerText()
  assert.match(afterPurgeRetention, /current session none/)
  assert.match(afterPurgeRetention, /imported kits 0/)
  assert.match(afterPurgeRetention, /findings 0/)
  assert.match(afterPurgeRetention, /decision no/)
  assert.equal(await fPanel.locator('[data-decision-saved]').count(), 0)
  assert.equal(await fPanel.locator('[data-decision-select]').inputValue(), '')
  assert.equal(await fPanel.locator('[data-redaction-preview-content]').count(), 0)
  const auditText = await fPanel.locator('[data-purge-audit]').innerText()
  assert.match(auditText, /imported kits 2/)
  assert.match(auditText, /findings 5/)
  assert.match(auditText, /decision yes/)
  await lead.page.screenshot({ path: 'test-results/phase27-purged.png' })

  await fPanel.locator('[data-session-tab="cohort"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '0/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '0/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="critical"]').innerText(), '0')
  await fPanel.locator('[data-session-tab="findings"]').click()
  await fPanel.locator('[data-session-findings]').waitFor()
  assert.equal(await fPanel.locator('[data-finding]').count(), 0)
  assert.equal(await fPanel.locator('[data-observed-issue]').count(), 0)

  await lead.page.reload()
  await lead.page.locator('.g-composer textarea').waitFor()
  await lead.page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
  fPanel = await pilotPanel(lead.page)
  await fPanel.locator('[data-session-tab="cohort"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '0/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '0/5')
  await fPanel.locator('[data-session-tab="review"]').click()
  const reviewAfterReload = fPanel.locator('[data-session-review]')
  await reviewAfterReload.waitFor()
  assert.equal(await reviewAfterReload.locator('[data-review-metric="run"]').innerText(), '0/5')
  assert.equal(await reviewAfterReload.locator('[data-decision-select]').inputValue(), '')
  assert.match(await reviewAfterReload.locator('[data-purge-audit]').innerText(), /imported kits 2/)
  const afterReload = await lead.page.evaluate(scope => ({
    scopeKeys: Object.keys(localStorage).filter(key => key.startsWith(scope + ':pilot-')).sort(),
    other: localStorage.getItem('buyeros:studio-review:1:other:other:pilot-imported-slots'),
    events: JSON.parse(localStorage.getItem(scope + ':pilot-events') ?? '[]').map(event => event.name),
    unrelated: localStorage.getItem('unrelated-keep'),
  }), scopeInfo.scope)
  assert.deepEqual(afterReload.scopeKeys.filter(key => !key.endsWith(':pilot-events')), [scopeInfo.scope + ':pilot-purge-audit'])
  assert.ok(afterReload.events.every(name => name === 'session.opened' || name === 'path.step'))
  assert.equal(afterReload.other, 'other-evidence')
  assert.equal(afterReload.unrelated, 'keep-me')
  await fPanel.locator('[data-session-tab="runner"]').click()
  await fPanel.getByLabel('Session label').fill('PrivateDryRunLabel')
  await fPanel.locator('[data-start-session]').click()
  await fPanel.locator('[data-session-current="sourced_answer"]').waitFor()
  await lead.page.evaluate(scope => localStorage.setItem(scope + ':pilot-feedback', JSON.stringify([{
    task: 'overall', confidence: 4, threadId: 'secret-thread-27', stage: 'draft', friction: 'Private feedback',
    createdAt: new Date().toISOString(),
  }])), scopeInfo.scope)
  await fPanel.locator('[data-session-tab="report"]').click()
  for (const format of ['json', 'md']) {
    const [file] = await Promise.all([lead.page.waitForEvent('download'), fPanel.locator(`[data-export-session-${format}]`).click()])
    const content = readFileSync(await file.path(), 'utf8')
    assert.doesNotMatch(content, /PrivateDryRunLabel|secret-thread-27|Private feedback|threadId/)
    assert.match(content, /\[redacted\]/)
    if (format === 'json') assert.equal(JSON.parse(content).feedback[0].friction, '[redacted]')
  }
  await fPanel.locator('[data-session-tab="cohort"]').click()
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '0/5')
  await fPanel.locator('[data-session-tab="review"]').click()
  await fPanel.locator('[data-session-review]').waitFor()
  const tamperedPack = { ...exportedPack, findings: [] }
  await fPanel.locator('[data-import-facilitator-pack-input]').setInputFiles({
    name: 'tampered-pack.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(tamperedPack)),
  })
  await fPanel.locator('[data-pack-notice="error"]').filter({ hasText: /modified or corrupted/ }).waitFor()
  assert.equal(await fPanel.locator('[data-review-metric="run"]').innerText(), '0/5')
  await fPanel.locator('[data-import-facilitator-pack-input]').setInputFiles({
    name: 'studio-pilot-facilitator-pack.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exportedPack)),
  })
  const packPreview = fPanel.locator('[data-pack-preview]')
  await packPreview.waitFor()
  assert.equal(await packPreview.getAttribute('data-pack-preview-conflicts'), '0')
  assert.ok(Number(await packPreview.getAttribute('data-pack-preview-new')) > 0)
  assert.equal(await packPreview.getAttribute('data-pack-preview-redacted'), 'yes')
  assert.equal(await fPanel.locator('[data-review-metric="run"]').innerText(), '0/5')
  await fPanel.locator('[data-cancel-pack-import]').click()
  assert.equal(await fPanel.locator('[data-pack-preview]').count(), 0)
  assert.equal(await fPanel.locator('[data-review-metric="run"]').innerText(), '0/5')
  await fPanel.locator('[data-import-facilitator-pack-input]').setInputFiles({
    name: 'studio-pilot-facilitator-pack.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exportedPack)),
  })
  await fPanel.locator('[data-pack-preview]').waitFor()
  await fPanel.locator('[data-confirm-pack-import]').click()
  await fPanel.locator('[data-pack-notice="ok"]').filter({ hasText: /Imported facilitator pack/ }).waitFor()
  assert.equal(await fPanel.locator('[data-review-metric="run"]').innerText(), '2/5')
  await fPanel.locator('[data-decision-saved]').waitFor()
  assert.match(await fPanel.locator('[data-decision-saved]').innerText(), /Fix findings and re-run/)
  await fPanel.locator('[data-decision-outdated]').waitFor()
  assert.match(await fPanel.locator('[data-decision-outdated]').innerText(), /Evidence has changed/)
  const restoredHandoff = fPanel.locator('[data-handoff-checklist]')
  assert.equal(await restoredHandoff.locator('[data-handoff-item="imported-kits"]').getAttribute('data-handoff-done'), 'no')
  assert.match(await restoredHandoff.locator('[data-handoff-item="imported-kits"]').innerText(), /2\/5/)
  assert.equal(await restoredHandoff.locator('[data-handoff-item="scorecards"]').getAttribute('data-handoff-done'), 'no')
  assert.match(await restoredHandoff.locator('[data-handoff-item="scorecards"]').innerText(), /2\/5/)
  assert.equal(await restoredHandoff.locator('[data-handoff-item="findings"]').getAttribute('data-handoff-done'), 'no')
  assert.match(await restoredHandoff.locator('[data-handoff-item="findings"]').innerText(), /P01/)
  assert.equal(await restoredHandoff.locator('[data-handoff-item="decision"]').getAttribute('data-handoff-done'), 'no')
  assert.equal(await restoredHandoff.locator('[data-handoff-item="decision"]').getAttribute('data-handoff-stale'), 'yes')
  assert.match(await restoredHandoff.locator('[data-handoff-item="decision"]').innerText(), /Decision out of date/)
  assert.equal(await restoredHandoff.locator('[data-handoff-item="evidence-report"]').getAttribute('data-handoff-done'), 'no')
  assert.equal(await restoredHandoff.locator('[data-handoff-item="evidence-report"]').getAttribute('data-handoff-stale'), 'yes')
  assert.match(await restoredHandoff.locator('[data-handoff-item="evidence-report"] [data-handoff-stale-reason]').innerText(), /Stale: evidence changed/)
  await restoredHandoff.locator('[data-handoff-action="evidence-report"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  const [restoredEvidence] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-evidence-report]').click(),
  ])
  assert.equal(restoredEvidence.suggestedFilename(), 'studio-pilot-evidence-report.md')
  await fPanel.locator('[data-session-tab="review"]').click()
  await fPanel.locator('[data-session-review]').waitFor()
  assert.equal(await restoredHandoff.locator('[data-handoff-item="evidence-report"]').getAttribute('data-handoff-done'), 'yes')
  assert.equal(await restoredHandoff.locator('[data-handoff-item="evidence-report"]').getAttribute('data-handoff-stale'), 'no')
  assert.equal(await restoredHandoff.locator('[data-handoff-item="facilitator-pack"]').getAttribute('data-handoff-done'), 'no')
  const [repacked] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-facilitator-pack]').click(),
  ])
  assert.equal(repacked.suggestedFilename(), 'studio-pilot-facilitator-pack.json')
  assert.equal(await restoredHandoff.locator('[data-handoff-item="facilitator-pack"]').getAttribute('data-handoff-done'), 'yes')
  await fPanel.locator('[data-session-tab="findings"]').click()
  const localFixNote = fPanel.locator(`[data-finding-fix-note="${humanFindingId}"]`)
  await localFixNote.waitFor()
  await localFixNote.fill('Local conflicting note')
  await fPanel.locator('[data-session-tab="review"]').click()
  await fPanel.locator('[data-session-review]').waitFor()
  await fPanel.locator('[data-import-facilitator-pack-input]').setInputFiles({
    name: 'studio-pilot-facilitator-pack.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exportedPack)),
  })
  const conflictPreview = fPanel.locator('[data-pack-preview]')
  await conflictPreview.waitFor()
  assert.equal(await conflictPreview.getAttribute('data-pack-preview-conflicts'), '1')
  const conflictItem = conflictPreview.locator('[data-pack-conflict="finding_conflict"]')
  await conflictItem.waitFor()
  assert.equal(await conflictItem.getAttribute('data-conflict-finding'), humanFindingId)
  assert.equal(await conflictItem.getAttribute('data-conflict-participant'), 'P01')
  assert.match(await conflictItem.innerText(), /state fixed/)
  await fPanel.locator('[data-confirm-pack-import]').click()
  await fPanel.locator('[data-pack-notice="ok"]').filter({ hasText: /kept local/ }).waitFor()
  const packAudit = fPanel.locator('[data-pack-audit]')
  await packAudit.waitFor()
  const skippedConflict = packAudit.locator('[data-pack-skipped-conflict="finding_conflict"]')
  await skippedConflict.waitFor()
  assert.equal(await skippedConflict.getAttribute('data-conflict-finding'), humanFindingId)
  assert.equal(await skippedConflict.getAttribute('data-conflict-participant'), 'P01')
  await fPanel.locator('[data-session-tab="findings"]').click()
  await fPanel.locator(`[data-finding-fix-note="${humanFindingId}"]`).waitFor()
  assert.equal(await fPanel.locator(`[data-finding-fix-note="${humanFindingId}"]`).inputValue(), 'Local conflicting note')
  await fPanel.locator('[data-session-tab="review"]').click()
  await lead.page.reload()
  await lead.page.locator('.g-composer textarea').waitFor()
  fPanel = await pilotPanel(lead.page)
  await fPanel.locator('[data-session-tab="review"]').click()
  await fPanel.locator('[data-session-review]').waitFor()
  await fPanel.locator('[data-pack-audit] [data-pack-skipped-conflict="finding_conflict"]').waitFor()
  assert.equal(await fPanel.locator('[data-pack-audit] [data-pack-skipped-conflict="finding_conflict"]').getAttribute('data-conflict-finding'), humanFindingId)
  await fPanel.locator('[data-session-tab="cohort"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="scorecards"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-run-code="P01"]').getAttribute('data-run-stage'), 'imported')
  assert.equal(await fPanel.locator('[data-run-code="P03"]').getAttribute('data-run-stage'), 'not-started')
  assert.equal(await fPanel.locator('[data-run-code="P03"]').getAttribute('data-run-next'), 'start')
  await fPanel.locator('[data-session-tab="review"]').click()
  await verifyReviewedMerge(lead.page, scopeInfo.scope, p01.page, p02.page)
  await closePanel(lead.page)

  for (const width of [390, 320]) {
    await lead.page.setViewportSize({ width, height: width === 390 ? 844 : 568 })
    await lead.page.getByRole('button', { name: 'Open menu', exact: true }).click()
    const dialog = lead.page.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByRole('button', { name: /^(Pilot session|試用任務)$/ }).click()
    const narrow = lead.page.locator('.g-inline-work[data-work="pilotSession"]')
    await narrow.waitFor()
    await narrow.locator('[data-session-tab="review"]').click()
    await narrow.locator('[data-session-review]').waitFor()
    const overflow = await lead.page.locator('.bos-session,.bos-session-card,.bos-session-metrics,.bos-review-list,.bos-review-criteria,.bos-decision-form,.bos-redaction-preview,.bos-session-confirm')
      .evaluateAll(nodes => nodes
        .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 3)
        .map(node => [node.className, node.scrollWidth, node.clientWidth]))
    assert.deepEqual(overflow, [], `pilot review ${width}px horizontal overflow ${JSON.stringify(overflow)}`)
    await lead.page.keyboard.press('Escape')
    await narrow.waitFor({ state: 'detached' })
  }
  await lead.page.setViewportSize({ width: 1440, height: 1000 })
  const cleanup = await pilotPanel(lead.page)
  await cleanup.locator('[data-session-tab="review"]').click()
  await cleanup.locator('[data-pack-restore-audit]').waitFor()
  await cleanup.locator('[data-purge-local]').click()
  await cleanup.locator('[data-confirm-purge]').click()
  await cleanup.locator('[data-review-notice="ok"]').filter({ hasText: /Cleared local pilot data/ }).waitFor()
  const cleaned = await lead.page.evaluate(scope => ({
    receipt: localStorage.getItem(`${scope}:pilot-pack-recovery`),
    audit: localStorage.getItem(`${scope}:pilot-pack-import`),
    unrelated: localStorage.getItem('unrelated-keep'),
    other: localStorage.getItem('buyeros:studio-review:1:other:other:pilot-imported-slots'),
  }), scopeInfo.scope)
  assert.deepEqual(cleaned, { receipt: null, audit: null, unrelated: 'keep-me', other: 'other-evidence' })
  await verifyDecisionImpact()
  for (const code of ['P01', 'P02', 'P03', 'P04', 'P05', 'LEAD']) {
    const handoff = await makePage()
    await signUp(handoff.page, 'pilot', code)
    const panel = await pilotPanel(handoff.page)
    await panel.locator('[data-session-cohort]').waitFor()
    assert.equal(await panel.locator('[data-cohort-metric="run"]').innerText(), '0/5')
    assert.equal(await panel.locator('[data-cohort-start]').count(), code === 'LEAD' ? 0 : 1)
    if (code !== 'LEAD') {
      assert.equal(await panel.locator('[data-participant-present]').isChecked(), false)
      assert.equal(await panel.locator(`[data-cohort-start="${code}"]`).isDisabled(), true)
      assert.equal(await handoff.page.evaluate(() => Object.keys(localStorage).some(key => key.endsWith(':pilot-session'))), false)
      if (code === 'P01') await panel.locator('[data-pilot-handoff]').screenshot({ path: 'test-results/phase27-handoff.png' })
    }
    await handoff.context.close()
  }
  assert.deepEqual(failures, [])
  assert.deepEqual(outbound, [])
  console.log('phase27_browser_ok', JSON.stringify({
    evidence: 'isolated QA fixtures only', packRecoveryPurged: true,
    decision: 'iterate_simulation', synthesis: { sessions: '2/5', taskDetail: '2/2', themes: 1, criteria: 4 },
    redaction: { preview: true, exports: ['evidence.md', 'scorecard.csv', 'pilot-kit.json', 'run-sheet.md', 'decision.md'] },
    purge: { scopeKeysRemaining: ['pilot-purge-audit'], unrelatedKept: true },
    reloadPersisted: true, responsive: [390, 320], participantScreens: 5, humanSessionsStarted: 0,
    externalRequests: 0, modelCalls: 0, emailsSent: 0,
  }))
} catch (error) {
  console.log('phase27_debug', JSON.stringify({
    failures, outbound,
    pages: browser.contexts().map(context => context.pages().map(page => page.url())),
  }))
  throw error
} finally {
  await browser.close()
}
