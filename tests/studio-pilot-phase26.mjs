import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import ts from 'typescript'
import { chromium } from '@playwright/test'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (specifier.startsWith('.')) {
        try { return next(specifier + '.ts', context) } catch { /* fall through */ }
      }
      throw error
    }
  },
  load(url, context, next) {
    if (/\.ts$/.test(url)) {
      return {
        format: 'module', shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      }
    }
    return next(url, context)
  },
})
const { slotKitChecksum } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')

const origin = 'http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL, origin)
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const failures = []
const outbound = []
const TASKS = ['sourced_answer', 'shortlist', 'draft', 'opportunity', 'followup', 'buyer_switch', 'recovery']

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

async function signUp(page, prefix) {
  await page.goto(origin)
  await page.getByRole('button', { name: /Create account|建立帳戶/ }).click()
  const name = `${prefix}-${randomUUID().slice(0, 8)}`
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
  await row.locator('[data-attest-present]').check()
  await row.locator('[data-attest-consent]').check()
  await row.locator('[data-attest-offline]').check()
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

async function importKit(page, kit, expected, name = 'studio-pilot-slot.json') {
  const panel = page.locator('.g-inline-work[data-work="pilotSession"]')
  await panel.locator('[data-import-slot-input]').setInputFiles({
    name, mimeType: 'application/json',
    buffer: Buffer.from(typeof kit === 'string' ? kit : JSON.stringify(kit)),
  })
  await panel.locator('[data-cohort-notice]').filter({ hasText: expected }).waitFor({ timeout: 10000 })
}

function rechecksum(kit) {
  const { checksum: _checksum, ...payload } = kit
  return { ...payload, checksum: slotKitChecksum(payload) }
}

try {
  const lead = await makePage()
  await signUp(lead.page, 'qa26f')
  let fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-row]').count(), 5)
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '0/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '0/5')
  assert.equal(await fPanel.locator('[data-readiness-state]').getAttribute('data-readiness-state'), 'ready')
  assert.equal(await fPanel.locator('[data-readiness-check="simulation"]').getAttribute('data-passed'), 'true')
  assert.equal(await fPanel.locator('[data-readiness-check="no_active_session"]').getAttribute('data-passed'), 'true')
  assert.equal(await fPanel.locator('[data-readiness-check="evidence_boundary"]').getAttribute('data-passed'), 'true')
  assert.match(await fPanel.locator('[data-cohort-commands]').innerText(), /-Mode Seed -Offline/)

  const [runSheetDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-run-sheet]').click(),
  ])
  assert.equal(runSheetDownload.suggestedFilename(), 'studio-pilot-run-sheet.md')
  const runSheet = readFileSync(await runSheetDownload.path(), 'utf8')
  assert.match(runSheet, /-Mode Seed -Offline/)
  assert.match(runSheet, /-SeedAction Cleanup/)
  assert.match(runSheet, /Simulation only/)
  assert.match(runSheet, /P05/)

  // P01 in an isolated workspace: first attempt records a P1 issue.
  const p01 = await makePage()
  const p01Name = await signUp(p01.page, 'qa26p1')
  await runSlot(p01.page, 'P01', 'p1')
  await scoreSlot(p01.page, 'P01', 'First pass citation checked.')
  const p01KitV1 = await downloadSlot(p01.page, 'P01')
  assert.equal(p01KitV1.format, 'studio-pilot-slot-evidence-v1')
  assert.equal(p01KitV1.participantId, 'P01')
  assert.equal(p01KitV1.attempts.length, 1)
  assert.equal(p01KitV1.attempts[0].taskResults.find(task => task.id === 'shortlist').issue, 'p1')
  assert.equal(p01KitV1.attempts[0].taskResults.find(task => task.id === 'shortlist').note, 'Needed a hint to compare buyers.')
  assert.equal(p01KitV1.scorecard.notes, 'First pass citation checked.')
  assert.equal(JSON.stringify(p01KitV1).includes(p01Name), false)

  // P02 in another isolated workspace: clean attempt.
  const p02 = await makePage()
  await signUp(p02.page, 'qa26p2')
  await runSlot(p02.page, 'P02')
  await scoreSlot(p02.page, 'P02', 'Second pass citation checked.')
  const p02Kit = await downloadSlot(p02.page, 'P02')
  assert.equal(p02Kit.participantId, 'P02')
  assert.equal(p02Kit.attempts.length, 1)
  assert.equal(p02Kit.scorecard.notes, 'Second pass citation checked.')

  // Facilitator merges the isolated slot kits.
  await importKit(lead.page, p01KitV1, /Imported P01 kit \(1 attempt\(s\)\)\./)
  fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '1/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '1/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="critical"]').innerText(), '1')
  assert.equal(await fPanel.locator('[data-cohort-row="P01"]').getAttribute('data-cohort-state'), 'completed')
  assert.equal(await fPanel.locator('[data-cohort-source-participant="P01"]').getAttribute('data-cohort-source'), 'imported')
  assert.match(await fPanel.locator('[data-cohort-source-participant="P01"]').innerText(), new RegExp(p01KitV1.checksum))
  assert.match(await fPanel.locator('[data-imported-scorecard="P01"]').innerText(), /accuracy 4/)
  assert.match(await fPanel.locator('[data-imported-scorecard="P01"]').innerText(), /First pass citation checked\./)
  assert.equal(await fPanel.locator('[data-score-participant="P01"]').count(), 0)
  assert.equal(await fPanel.locator('[data-cohort-recommendation]').getAttribute('data-cohort-recommendation'), 'blocked')
  assert.equal(await fPanel.locator('[data-cohort-gate="safety"]').getAttribute('data-passed'), 'false')

  await importKit(lead.page, p01KitV1, /already imported; no changes\./)
  const tampered = structuredClone(p01KitV1)
  tampered.attempts[0].summary.durationMs += 5
  await importKit(lead.page, tampered, /modified or corrupted/)
  const wrongRoster = structuredClone(p01KitV1)
  wrongRoster.roster.sessionLabel = 'P02 · Operator · 廣東話'
  await importKit(lead.page, rechecksum(wrongRoster), /does not match the P01–P05 roster assignment/)
  const unknownCode = structuredClone(p01KitV1)
  unknownCode.participantId = 'P06'
  unknownCode.roster.id = 'P06'
  await importKit(lead.page, rechecksum(unknownCode), /does not match the P01–P05 roster assignment/)
  fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '1/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '1/5')
  assert.match(await fPanel.locator('[data-cohort-summary="P01"]').innerText(), /Completed 7\/7/)

  await importKit(lead.page, p02Kit, /Imported P02 kit \(1 attempt\(s\)\)\./)
  fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="scorecards"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-row="P02"]').getAttribute('data-cohort-state'), 'completed')
  assert.equal(await fPanel.locator('[data-cohort-source-participant="P02"]').getAttribute('data-cohort-source'), 'imported')

  // P01 re-runs in its original workspace; readiness shows an active session until resumed and finished.
  let p01Panel = await cohortTab(p01.page)
  await p01Panel.locator('[data-cohort-row="P01"] [data-attest-present]').check()
  await p01Panel.locator('[data-cohort-row="P01"] [data-attest-consent]').check()
  await p01Panel.locator('[data-cohort-row="P01"] [data-attest-offline]').check()
  await p01Panel.locator('[data-cohort-start="P01"]').click()
  await p01Panel.locator('[data-session-runner]').waitFor()
  await p01Panel.locator('[data-session-current="sourced_answer"]').waitFor()
  await p01Panel.locator('[data-session-tab="cohort"]').click()
  assert.equal(await p01Panel.locator('[data-readiness-state]').getAttribute('data-readiness-state'), 'check')
  assert.equal(await p01Panel.locator('[data-readiness-check="no_active_session"]').getAttribute('data-passed'), 'false')
  assert.equal(await p01Panel.locator('[data-cohort-start="P02"]').isDisabled(), true)
  await p01Panel.locator('[data-cohort-resume="P01"]').click()
  await p01Panel.locator('[data-session-runner]').waitFor()
  await recordTasks(p01Panel)
  await finishSlot(p01Panel)
  await scoreSlot(p01.page, 'P01', 'Re-run citation checked.')
  const p01KitV2 = await downloadSlot(p01.page, 'P01')
  assert.equal(p01KitV2.attempts.length, 2)
  assert.equal(p01KitV2.attempts.some(attempt => attempt.summary.issues.p1 === 1), true)
  assert.equal(p01KitV2.scorecard.notes, 'Re-run citation checked.')

  // Merging the updated kit keeps both attempts and the earlier P1 incident.
  await importKit(lead.page, p01KitV2, /Updated P01: 2 attempt\(s\) merged\./)
  fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '2/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="critical"]').innerText(), '1')
  assert.match(await fPanel.locator('[data-cohort-summary="P01"]').innerText(), /attempts 2/)
  assert.equal(await fPanel.locator('[data-cohort-prior-critical="P01"]').count(), 1)
  assert.match(await fPanel.locator('[data-cohort-prior-critical="P01"]').innerText(), /1 P0\/P1/)
  assert.match(await fPanel.locator('[data-imported-scorecard="P01"]').innerText(), /Re-run citation checked\./)
  assert.equal(await fPanel.locator('[data-cohort-recommendation]').getAttribute('data-cohort-recommendation'), 'blocked')
  await lead.page.screenshot({ path: 'test-results/phase26-cohort-merged.png' })
  await fPanel.locator('[data-cohort-row="P01"]').scrollIntoViewIfNeeded()
  await lead.page.screenshot({ path: 'test-results/phase26-rerun-retained.png' })

  // Phase 26B: create a finding from the observed P01 issue, fix it and retest on the later P01 attempt.
  await fPanel.locator('[data-session-tab="findings"]').click()
  const findingsTab = fPanel.locator('[data-session-findings]')
  await findingsTab.waitFor()
  assert.equal(await findingsTab.locator('[data-findings-status]').getAttribute('data-findings-status'), 'blocking')
  assert.equal(await findingsTab.locator('[data-findings-recommendation]').getAttribute('data-findings-recommendation'), 'blocked')
  assert.equal(await findingsTab.locator('[data-findings-metric="unresolved-incidents"]').innerText(), '1')
  assert.equal(await findingsTab.locator('[data-findings-metric="critical-open"]').innerText(), '0')
  assert.equal(await findingsTab.locator('[data-observed-issue]').count(), 1)
  const observedText = await findingsTab.locator('[data-observed-issue]').innerText()
  assert.match(observedText, /P01 · Shortlist buyers/)
  assert.match(observedText, /P1/)
  assert.match(observedText, /Needed a hint to compare buyers\./)
  await findingsTab.locator('[data-use-issue]').click()
  assert.equal(await findingsTab.locator('[data-finding-form-participant]').inputValue(), 'P01')
  assert.equal(await findingsTab.locator('[data-finding-severity]').inputValue(), 'p1')
  assert.equal(await findingsTab.locator('[data-finding-task]').inputValue(), 'shortlist')
  assert.equal(await findingsTab.locator('[data-finding-title]').inputValue(), 'Shortlist buyers needs review')
  await findingsTab.locator('[data-finding-category]').selectOption('planner')
  await findingsTab.locator('[data-finding-owner]').fill('Product')
  await findingsTab.locator('[data-add-finding]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Finding added/ }).waitFor()
  assert.equal(await findingsTab.locator('[data-finding]').count(), 1)
  const finding = findingsTab.locator('[data-finding]').first()
  assert.equal(await finding.getAttribute('data-finding-state'), 'open')
  assert.equal(await finding.getAttribute('data-finding-severity'), 'p1')
  assert.equal(await finding.getAttribute('data-finding-blocking'), 'true')
  assert.equal(await findingsTab.locator('[data-findings-metric="critical-open"]').innerText(), '1')
  assert.equal(await findingsTab.locator('[data-findings-status]').getAttribute('data-findings-status'), 'blocking')
  assert.equal(await findingsTab.locator('[data-observed-issue]').count(), 0)

  await finding.locator('[data-finding-start-fix]').click()
  assert.equal(await finding.getAttribute('data-finding-state'), 'fixing')
  await finding.locator('[data-finding-fix-note]').fill('Clarified buyer ranking labels and added an inline hint.')
  await finding.locator('[data-finding-mark-fixed]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Marked as fixed and awaiting retest/ }).waitFor()
  assert.equal(await finding.getAttribute('data-finding-state'), 'fixed')
  assert.equal(await finding.getAttribute('data-finding-blocking'), 'true')
  assert.equal(await findingsTab.locator('[data-findings-recommendation]').getAttribute('data-findings-recommendation'), 'blocked')
  assert.equal(await finding.locator('[data-finding-retest-attempt]').count(), 1)
  const retestAttemptId = await finding.locator('[data-finding-retest-attempt]').inputValue()
  assert.ok(retestAttemptId)
  await finding.locator('[data-finding-retest-note]').fill('Still needed a hint.')
  await finding.locator('[data-finding-retest-fail]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Retest failed/ }).waitFor()
  assert.equal(await finding.getAttribute('data-finding-state'), 'open')
  assert.match(await finding.locator('[data-finding-retests]').innerText(), /FAIL/)
  assert.equal(await findingsTab.locator('[data-findings-recommendation]').getAttribute('data-findings-recommendation'), 'blocked')
  await finding.locator('[data-finding-mark-fixed]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Marked as fixed and awaiting retest/ }).waitFor()
  await finding.locator('[data-finding-retest-note]').fill('Re-ran P01 without a hint.')
  await finding.locator('[data-finding-retest-pass]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Retest passed/ }).waitFor()
  assert.equal(await finding.getAttribute('data-finding-state'), 'closed')
  assert.equal(await finding.getAttribute('data-finding-blocking'), 'false')
  const retestHistory = await finding.locator('[data-finding-retests]').innerText()
  assert.match(retestHistory, /FAIL/)
  assert.match(retestHistory, /PASS/)
  assert.match(retestHistory, /Re-ran P01 without a hint\./)
  assert.equal(await findingsTab.locator('[data-findings-metric="critical-open"]').innerText(), '0')
  assert.equal(await findingsTab.locator('[data-findings-metric="unresolved-incidents"]').innerText(), '0')
  assert.equal(await findingsTab.locator('[data-findings-metric="closed"]').innerText(), '1')
  assert.equal(await findingsTab.locator('[data-findings-recommendation]').getAttribute('data-findings-recommendation'), 'continue')

  // A manual P3 debrief finding is tracked without blocking the recommendation.
  await findingsTab.locator('[data-finding-form-participant]').selectOption('P02')
  await findingsTab.locator('[data-finding-title]').fill('Debrief: label wording could be clearer')
  await findingsTab.locator('[data-finding-owner]').fill('Design')
  await findingsTab.locator('[data-add-finding]').click()
  await findingsTab.locator('[data-findings-notice]').filter({ hasText: /Finding added/ }).waitFor()
  assert.equal(await findingsTab.locator('[data-finding]').count(), 2)
  const lowFinding = findingsTab.locator('[data-finding][data-finding-severity="p3"]')
  assert.equal(await lowFinding.count(), 1)
  assert.equal(await lowFinding.getAttribute('data-finding-state'), 'open')
  assert.equal(await lowFinding.getAttribute('data-finding-blocking'), 'false')
  assert.equal(await findingsTab.locator('[data-findings-metric="open"]').innerText(), '1')
  assert.equal(await findingsTab.locator('[data-findings-status]').getAttribute('data-findings-status'), 'tracking')
  assert.equal(await findingsTab.locator('[data-findings-recommendation]').getAttribute('data-findings-recommendation'), 'continue')
  await lead.page.screenshot({ path: 'test-results/phase26b-findings.png' })

  await fPanel.locator('[data-session-tab="cohort"]').click()
  await fPanel.locator('[data-session-cohort]').waitFor()
  assert.equal(await fPanel.locator('[data-cohort-metric="critical"]').innerText(), '1')
  assert.equal(await fPanel.locator('[data-cohort-recommendation]').getAttribute('data-cohort-recommendation'), 'continue')
  assert.match(await fPanel.locator('[data-cohort-gate="safety"]').innerText(), /historical P0\/P1 incident retained/)
  assert.match(await fPanel.locator('[data-cohort-gate="safety"]').innerText(), /resolved by verified retest/)
  assert.match(await fPanel.locator('[data-cohort-summary="P01"]').innerText(), /attempts 2/)
  assert.match(await fPanel.locator('[data-cohort-source-participant="P02"]').innerText(), /1 open finding/)
  await fPanel.locator('[data-redaction-toggle]').uncheck()

  const [evidenceDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-evidence-report]').click(),
  ])
  assert.equal(evidenceDownload.suggestedFilename(), 'studio-pilot-evidence-report.md')
  const evidenceText = readFileSync(await evidenceDownload.path(), 'utf8')
  assert.match(evidenceText, /Mode: Simulation only · 0 model calls · 0 emails sent/)
  assert.match(evidenceText, /Recommendation: \*\*Continue pilot\*\*/)
  assert.match(evidenceText, /Open P2\/P3 findings to batch: 1\./)
  assert.match(evidenceText, /Imported slot kits: 2/)
  assert.match(evidenceText, new RegExp(p01KitV2.checksum))
  assert.match(evidenceText, /\*\*P1\*\* · P01 · Shortlist buyers/)
  assert.match(evidenceText, /Needed a hint to compare buyers\./)
  assert.match(evidenceText, /Re-run citation checked\./)
  assert.match(evidenceText, /P02 \| Operator \| zh \| services \| completed \| imported \| 1/)
  assert.match(evidenceText, /1 historical P0\/P1 incident retained · all resolved by verified retest/)
  assert.match(evidenceText, /## Findings and retests \/ 發現同重測/)
  assert.match(evidenceText, /Summary: 2 total · 1 closed · 1 open · 0 critical open/)
  assert.match(evidenceText, /### P1 · Shortlist buyers needs review · P01/)
  assert.match(evidenceText, /- Fix: Clarified buyer ranking labels and added an inline hint\./)
  assert.match(evidenceText, /- Retest · FAIL ·/)
  assert.match(evidenceText, /- Retest · PASS ·/)
  assert.match(evidenceText, /Re-ran P01 without a hint\./)
  assert.match(evidenceText, /### P3 · Debrief: label wording could be clearer · P02/)

  const [csvDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-scorecard]').click(),
  ])
  assert.equal(csvDownload.suggestedFilename(), 'studio-pilot-scorecard.csv')
  const csvText = readFileSync(await csvDownload.path(), 'utf8')
  const csvLines = csvText.trim().split(/\r?\n/)
  assert.equal(csvLines.length, 6)
  assert.ok(csvLines[0].includes('evidence_source'))
  assert.ok(csvLines[0].includes('open_findings,critical_findings_open,prior_critical_issues'))
  const csvHeader = csvLines[0].split(',')
  const p01Csv = csvLines.find(line => line.startsWith('P01,')).split(',')
  const p02Csv = csvLines.find(line => line.startsWith('P02,')).split(',')
  assert.match(csvLines.find(line => line.startsWith('P01,')), /,imported,2,/)
  assert.match(csvLines.find(line => line.startsWith('P02,')), /,imported,1,/)
  assert.equal(p01Csv[csvHeader.indexOf('open_findings')], '0')
  assert.equal(p01Csv[csvHeader.indexOf('critical_findings_open')], '0')
  assert.equal(p01Csv[csvHeader.indexOf('prior_critical_issues')], '1')
  assert.equal(p02Csv[csvHeader.indexOf('open_findings')], '1')
  assert.equal(p02Csv[csvHeader.indexOf('critical_findings_open')], '0')

  const [kitDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-pilot-kit]').click(),
  ])
  const kitReport = JSON.parse(readFileSync(await kitDownload.path(), 'utf8'))
  assert.equal(kitReport.recommendation.key, 'continue')
  assert.equal(kitReport.evidence.importedSlots, 2)
  assert.equal(kitReport.participants[0].source, 'imported')
  assert.equal(kitReport.findings.length, 2)
  assert.equal(kitReport.metrics.findingsClosed, 1)
  assert.equal(kitReport.metrics.openFindings, 1)
  assert.equal(kitReport.metrics.criticalFindingsOpen, 0)
  assert.equal(kitReport.metrics.resolvedCriticalIncidents, 1)
  assert.equal(kitReport.participants[0].findingsTotal, 1)

  const [runSheetFinalDownload] = await Promise.all([
    lead.page.waitForEvent('download'),
    fPanel.locator('[data-export-run-sheet]').click(),
  ])
  const runSheetFinal = readFileSync(await runSheetFinalDownload.path(), 'utf8')
  assert.match(runSheetFinal, /findings open 1 \(0 critical\)/)
  assert.match(runSheetFinal, /## Findings \/ 試用發現/)
  assert.match(runSheetFinal, /Shortlist buyers needs review/)

  await fPanel.locator('[data-clear-import="P02"]').click()
  await fPanel.locator('[data-cohort-notice]').filter({ hasText: /Removed the imported P02 kit/ }).waitFor()
  fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '1/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '1/5')
  assert.equal(await fPanel.locator('[data-cohort-source-participant="P02"]').getAttribute('data-cohort-source'), 'none')

  await lead.page.reload()
  await lead.page.locator('.g-composer textarea').waitFor()
  await lead.page.locator('[data-sync="saved"]').waitFor({ state: 'attached' })
  fPanel = await cohortTab(lead.page)
  assert.equal(await fPanel.locator('[data-cohort-metric="run"]').innerText(), '1/5')
  assert.equal(await fPanel.locator('[data-cohort-metric="imported"]').innerText(), '1/5')
  assert.match(await fPanel.locator('[data-cohort-summary="P01"]').innerText(), /attempts 2/)
  assert.equal(await fPanel.locator('[data-cohort-prior-critical="P01"]').count(), 1)
  assert.equal(await fPanel.locator('[data-cohort-source-participant="P01"]').getAttribute('data-cohort-source'), 'imported')
  assert.equal(await fPanel.locator('[data-cohort-metric="critical"]').innerText(), '1')
  assert.equal(await fPanel.locator('[data-cohort-recommendation]').getAttribute('data-cohort-recommendation'), 'continue')
  await fPanel.locator('[data-session-tab="findings"]').click()
  await fPanel.locator('[data-session-findings]').waitFor()
  assert.equal(await fPanel.locator('[data-finding]').count(), 2)
  assert.equal(await fPanel.locator('[data-finding][data-finding-participant="P01"]').getAttribute('data-finding-state'), 'closed')
  assert.equal(await fPanel.locator('[data-finding][data-finding-participant="P01"]').getAttribute('data-finding-severity'), 'p1')
  assert.equal(await fPanel.locator('[data-finding][data-finding-participant="P02"]').getAttribute('data-finding-state'), 'open')
  assert.equal(await fPanel.locator('[data-finding][data-finding-participant="P02"]').getAttribute('data-finding-severity'), 'p3')
  assert.match(await fPanel.locator('[data-finding][data-finding-participant="P01"] [data-finding-retests]').innerText(), /PASS/)
  assert.equal(await fPanel.locator('[data-findings-status]').getAttribute('data-findings-status'), 'tracking')
  await closePanel(lead.page)

  for (const width of [390, 320]) {
    await lead.page.setViewportSize({ width, height: width === 390 ? 844 : 568 })
    await lead.page.getByRole('button', { name: 'Open menu', exact: true }).click()
    const dialog = lead.page.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByRole('button', { name: /^(Pilot session|試用任務)$/ }).click()
    const narrow = lead.page.locator('.g-inline-work[data-work="pilotSession"]')
    await narrow.waitFor()
    await narrow.locator('[data-session-tab="cohort"]').click()
    await narrow.locator('[data-cohort-row="P05"]').waitFor()
    const overflowFor = async where => {
      const overflow = await lead.page.locator('.bos-session,.bos-session-card,.bos-session-metrics,.bos-session-note-row,.bos-finding-form,.bos-finding-fields,.bos-finding-list,.bos-finding-retest')
        .evaluateAll(nodes => nodes
          .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 3)
          .map(node => [node.className, node.scrollWidth, node.clientWidth]))
      assert.deepEqual(overflow, [], `${where} horizontal overflow ${JSON.stringify(overflow)}`)
    }
    await overflowFor(`pilot cohort ${width}px`)
    await narrow.locator('[data-session-tab="findings"]').click()
    await narrow.locator('[data-finding]').first().waitFor()
    await overflowFor(`pilot findings ${width}px`)
    await lead.page.keyboard.press('Escape')
    await narrow.waitFor({ state: 'detached' })
  }
  await lead.page.setViewportSize({ width: 1440, height: 1000 })
  assert.deepEqual(failures, [])
  assert.deepEqual(outbound, [])
  console.log('phase26_browser_ok', JSON.stringify({
    slots: ['P01', 'P02'], imported: '2/5', rerunAttempts: 2, priorCriticalRetained: 1,
    findings: { total: 2, closed: 1, retests: 2 },
    rejected: ['checksum', 'roster', 'unknownCode'],
    exports: ['evidence.md', 'scorecard.csv', 'pilot-kit.json', 'run-sheet.md'],
    readiness: ['ready', 'check-while-active'], reloadPersisted: true,
    responsive: [390, 320], externalRequests: 0, modelCalls: 0, emailsSent: 0,
  }))
} catch (error) {
  console.log('phase26_debug', JSON.stringify({
    failures, outbound,
    pages: browser.contexts().map(context => context.pages().map(page => page.url())),
  }))
  throw error
} finally {
  await browser.close()
}
