import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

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

const {
  createSession, finishSession, humanAttestation, recordTaskResult, selectTask, SESSION_TASK_IDS, summarizeSession,
} = await import('../features/live/conversation/guided/pilot-session.ts')
const {
  evaluatePilotCohort, mergeAttemptEvidence, PILOT_ROSTER, pilotEvidenceReportMarkdown, pilotKitReport,
  pilotRecommendation, pilotRunSheetMarkdown, retestCandidatesForFinding, scorecardCsv, updateScorecard,
} = await import('../features/live/conversation/guided/pilot-cohort.ts')
const {
  createFinding, isCriticalFinding, loadFindings, markFindingFixed, recordFindingRetest, reopenFinding,
  sanitizeFindings, serializeFindings, startFindingFix, updateFinding,
} = await import('../features/live/conversation/guided/pilot-findings.ts')
const { slotTaskResultsForSession } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')

const CORE_TASKS = ['sourced_answer', 'shortlist', 'draft', 'opportunity', 'followup']

function makeSession(participantId, startIso, options = {}) {
  const participant = PILOT_ROSTER.find(item => item.id === participantId)
  const start = new Date(startIso)
  let session = createSession(participant.sessionLabel, start, participantId, {
    provenance: 'human', attestation: humanAttestation(participantId, start), brandId: ({P01:'brand-2601-0001',P02:'brand-2601-0002',P03:'brand-2601-0003',P04:'brand-2601-0004',P05:'brand-2601-0005'})[participantId],
  })
  let cursor = start.getTime()
  const perCore = options.coreSeconds ? Math.floor(options.coreSeconds / CORE_TASKS.length) : 30
  for (const taskId of SESSION_TASK_IDS) {
    session = selectTask(session, taskId, new Date(cursor))
    const seconds = options.taskSeconds?.[taskId] ?? (CORE_TASKS.includes(taskId) ? perCore : 30)
    cursor += seconds * 1000
    session = recordTaskResult(session, taskId, {
      assistance: options.assistance?.[taskId] ?? 'unaided',
      issue: options.issues?.[taskId] ?? 'none',
      note: options.notes?.[taskId],
    }, new Date(cursor), { autoAdvance: false })
  }
  session = finishSession(session, new Date(cursor))
  return { session, summary: summarizeSession(session, new Date(cursor)), tasks: slotTaskResultsForSession(session, new Date(cursor)) }
}

function makeCard(participantId, sessionId, overrides = {}) {
  return updateScorecard([], participantId, {
    accuracy: 4, isolation: 4, preservation: 4, confidence: 4, ...overrides,
  }, new Date('2026-12-18T14:00:00Z'), sessionId)[0]
}

function buildCohort() {
  const p01First = makeSession('P01', '2026-12-18T09:00:00Z', {
    coreSeconds: 4 * 60, issues: { shortlist: 'p1' }, notes: { shortlist: 'Needed a hint to compare buyers.' },
  })
  const p01Rerun = makeSession('P01', '2026-12-18T10:00:00Z', { coreSeconds: 4 * 60 })
  const p02 = makeSession('P02', '2026-12-18T11:00:00Z', { coreSeconds: 5 * 60 })
  const p03 = makeSession('P03', '2026-12-18T11:20:00Z', { coreSeconds: 6 * 60 })
  const p04 = makeSession('P04', '2026-12-18T11:40:00Z', { coreSeconds: 9 * 60 })
  const p05 = makeSession('P05', '2026-12-18T12:00:00Z', { coreSeconds: 12 * 60, assistance: { draft: 'hinted' } })
  const history = [p01Rerun.summary, p01First.summary, p02.summary, p03.summary, p04.summary, p05.summary]
  const localTasks = { ...p01First.tasks, ...p01Rerun.tasks, ...p02.tasks, ...p03.tasks, ...p04.tasks, ...p05.tasks }
  const cards = [
    makeCard('P01', p01Rerun.summary.id), makeCard('P02', p02.summary.id), makeCard('P03', p03.summary.id),
    makeCard('P04', p04.summary.id), makeCard('P05', p05.summary.id, { confidence: 5 }),
  ]
  const baseFinding = createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'usability', severity: 'p1',
    title: 'Buyer comparison needed a hint', detail: 'Shortlist ranking required an explanation.',
    owner: 'Product', sourceAttemptId: p01First.summary.id, sourceAttemptAt: p01First.summary.endedAt,
    brandId: p01First.summary.brandId, playbookId: 'services', provenance: 'human',
  }, new Date('2026-12-18T12:30:00Z'))
  return { p01First, p01Rerun, p02, p03, p04, p05, history, localTasks, cards, baseFinding }
}

function closeP01(fixture, findings, now = new Date('2026-12-18T12:45:00Z')) {
  let next = findings
  const fix = markFindingFixed(next, fixture.baseFinding.id, 'Clarified buyer ranking labels and added an inline hint.', now)
  assert.equal(fix.ok, true)
  next = fix.findings
  const retest = recordFindingRetest(next, fixture.baseFinding.id, {
    attemptId: fixture.p01Rerun.summary.id, passed: true, note: 'Re-ran P01 without a hint.',
  }, now)
  assert.equal(retest.ok, true)
  return retest.findings
}

test('finding state machine validates input, persists safely and tracks retests', () => {
  const t0 = new Date('2026-12-18T09:10:00Z')
  const t1 = new Date('2026-12-18T09:20:00Z')
  const t2 = new Date('2026-12-18T09:30:00Z')
  const t3 = new Date('2026-12-18T09:40:00Z')
  const t4 = new Date('2026-12-18T09:50:00Z')
  const created = createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'usability', severity: 'p1',
    title: '  Buyer comparison needed a hint  ', detail: 'Observed hesitation.', owner: 'Product',
    sourceAttemptId: 'attempt-1', sourceAttemptAt: t0.toISOString(),
  }, t0)
  assert.ok(created)
  assert.equal(created.state, 'open')
  assert.equal(created.title, 'Buyer comparison needed a hint')
  assert.equal(created.retests.length, 0)
  assert.equal(created.createdAt, t0.toISOString())
  assert.equal(isCriticalFinding(created), true)
  assert.equal(isCriticalFinding({ severity: 'p2' }), false)
  assert.equal(createFinding({ participantId: 'P06', category: 'usability', severity: 'p2', title: 'x' }), undefined)
  assert.equal(createFinding({ participantId: 'P01', category: 'usability', severity: 'p2', title: '   ' }), undefined)
  assert.equal(createFinding({ participantId: 'P01', category: 'bad', severity: 'p2', title: 'x' }), undefined)

  const badCases = sanitizeFindings([
    { ...created, id: 'bad-participant', participantId: 'P06' },
    { ...created, id: 'bad-severity', severity: 'p9' },
    { ...created, id: 'bad-state', state: 'done' },
    { ...created, id: 'bad-retests', retests: [{ attemptId: 'bad id', at: 'not-date', passed: true }] },
  ])
  assert.deepEqual(badCases.map(item => item.id), ['bad-retests'])
  assert.equal(badCases[0].retests.length, 0)

  const withControl = sanitizeFindings([{
    ...created, id: 'control', title: 'A\u0000B', retests: [{ attemptId: 'attempt-2', at: t2.toISOString(), passed: true, note: 'ok' }],
  }])
  assert.equal(withControl[0].title, 'AB')
  assert.equal(withControl[0].retests.length, 1)

  const long = sanitizeFindings([{ ...created, id: 'long', title: 'x'.repeat(500), participantId: 'P01', severity: 'p2' }])
  assert.equal(long[0].title.length, 120)
  assert.deepEqual(loadFindings('not-json'), [])

  const sorted = sanitizeFindings([
    { ...created, id: 'p3-old', severity: 'p3', createdAt: '2026-12-18T08:00:00Z' },
    { ...created, id: 'p1', severity: 'p1', createdAt: '2026-12-18T08:00:00Z' },
    { ...created, id: 'p3-new', severity: 'p3', createdAt: '2026-12-18T09:00:00Z' },
    { ...created, id: 'p0', severity: 'p0', createdAt: '2026-12-18T07:00:00Z' },
  ])
  assert.deepEqual(sorted.map(item => item.id), ['p0', 'p1', 'p3-new', 'p3-old'])

  let findings = [created]
  const emptyFix = markFindingFixed(findings, created.id, '', t1)
  assert.equal(emptyFix.ok, false)
  assert.equal(emptyFix.error, 'fix_note_required')
  const started = startFindingFix(findings, created.id, t1)
  assert.equal(started.ok, true)
  findings = started.findings
  assert.equal(findings[0].state, 'fixing')
  assert.equal(startFindingFix(findings, created.id, t1).error, 'invalid_state')
  findings = updateFinding(findings, created.id, { owner: 'Design', fixNote: 'Clarified labels.' }, t1)
  assert.equal(findings[0].owner, 'Design')
  assert.equal(findings[0].fixNote, 'Clarified labels.')
  const fixed = markFindingFixed(findings, created.id, undefined, t1)
  assert.equal(fixed.ok, true)
  findings = fixed.findings
  assert.equal(findings[0].state, 'fixed')
  assert.equal(findings[0].fixedAt, t1.toISOString())
  assert.equal(recordFindingRetest(findings, created.id, { attemptId: '', passed: true }, t2).error, 'retest_attempt_required')

  const failedRetest = recordFindingRetest(findings, created.id, { attemptId: 'attempt-2', passed: false, note: 'Still needed a hint.' }, t2)
  assert.equal(failedRetest.ok, true)
  findings = failedRetest.findings
  assert.equal(findings[0].state, 'open')
  assert.equal(findings[0].closedAt, undefined)
  assert.equal(findings[0].fixedAt, undefined)
  assert.equal(findings[0].retests.length, 1)
  assert.equal(findings[0].retests[0].passed, false)
  findings = markFindingFixed(findings, created.id, 'Updated helper copy.', t2).findings
  assert.equal(findings[0].state, 'fixed')
  assert.equal(findings[0].fixNote, 'Updated helper copy.')
  const passedRetest = recordFindingRetest(findings, created.id, { attemptId: 'attempt-3', passed: true, note: 'Clean rerun.' }, t3)
  assert.equal(passedRetest.ok, true)
  findings = passedRetest.findings
  assert.equal(findings[0].state, 'closed')
  assert.equal(findings[0].closedAt, t3.toISOString())
  assert.deepEqual(findings[0].retests.map(item => [item.attemptId, item.passed]), [['attempt-2', false], ['attempt-3', true]])
  assert.equal(recordFindingRetest(findings, created.id, { attemptId: 'attempt-4', passed: true }, t3).error, 'invalid_state')
  const reopened = reopenFinding(findings, created.id, t4)
  assert.equal(reopened.ok, true)
  findings = reopened.findings
  assert.equal(findings[0].state, 'open')
  assert.equal(findings[0].closedAt, undefined)
  assert.equal(findings[0].retests.length, 2)
  assert.equal(reopenFinding(findings, created.id, t4).error, 'invalid_state')
  assert.equal(startFindingFix(findings, 'missing', t4).error, 'not_found')
  const loaded = loadFindings(serializeFindings(findings))
  assert.equal(loaded[0].state, 'open')
  assert.equal(loaded[0].owner, 'Design')
  assert.equal(loaded[0].fixNote, 'Updated helper copy.')
  assert.deepEqual(loaded[0].retests, findings[0].retests)
})

test('retest candidates require a later finished attempt for the same participant code', () => {
  const base = new Date('2026-12-18T09:00:00Z')
  const at = (minutes, seconds = 0) => new Date(base.getTime() + minutes * 60000 + seconds * 1000).toISOString()
  const attempt = (participantId, id, minutes) => {
    const participant = PILOT_ROSTER.find(item => item.id === participantId)
    return {
      summary: {
        id, label: participant.sessionLabel, participantId, startedAt: at(minutes), endedAt: at(minutes, 60),
        durationMs: 60000, total: 7, recorded: 7, completed: 7, unaided: 7, hinted: 0, assisted: 0, notCompleted: 0,
        medianTaskMs: 10000, signalsObserved: 0, issues: { p0: 0, p1: 0, p2: 0, p3: 0 },
        coreTotal: 5, coreRecorded: 5, coreCompleted: 5, coreUnaided: 5, coreElapsedMs: 40000,
        provenance: 'human', brandId: 'brand-a', attestation: { participantPresent: true, consentRecorded: true, playbookId: 'services', offline: true, attestedAt: at(minutes) },
      },
      sources: { local: true, imported: false },
    }
  }
  const attempts = [
    attempt('P01', 'a4', 180),
    attempt('P02', 'p02-attempt', 120),
    attempt('P01', 'a2', 60),
    attempt('P01', 'a1', 0),
  ]
  const linked = createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'citation', severity: 'p1', title: 'Linked finding',
    sourceAttemptId: 'a1', sourceAttemptAt: at(0, 60),
  }, new Date(at(90)))
  const candidates = retestCandidatesForFinding(linked, attempts)
  assert.deepEqual(candidates.map(item => item.summary.id), ['a4', 'a2'])
  assert.equal(candidates.some(item => item.summary.participantId !== 'P01'), false)
  assert.equal(candidates.some(item => item.summary.id === 'a1'), false)

  const manualEarly = createFinding({
    participantId: 'P01', taskId: '', category: 'usability', severity: 'p2', title: 'Manual early',
  }, new Date(at(100)))
  assert.deepEqual(retestCandidatesForFinding(manualEarly, attempts).map(item => item.summary.id), ['a4'])
  const manualLate = createFinding({
    participantId: 'P01', taskId: '', category: 'usability', severity: 'p2', title: 'Manual late',
  }, new Date(at(200)))
  assert.deepEqual(retestCandidatesForFinding(manualLate, attempts), [])
  const noSource = createFinding({
    participantId: 'P02', taskId: '', category: 'usability', severity: 'p2', title: 'P02 manual',
  }, new Date(at(30)))
  assert.deepEqual(retestCandidatesForFinding(noSource, attempts).map(item => item.summary.id), ['p02-attempt'])
})

test('P0/P1 findings block gates and recommendations until a later retest closes them, preserving original incidents', () => {
  const fixture = buildCohort()
  const evaluate = findings => evaluatePilotCohort(
    fixture.history, fixture.cards, undefined, PILOT_ROSTER, [], findings, fixture.localTasks,
  )
  const withoutFinding = evaluate([])
  assert.equal(withoutFinding.criticalIssues, 1)
  assert.equal(withoutFinding.unresolvedCriticalIncidents, 1)
  assert.equal(withoutFinding.criticalFindingsOpen, 0)
  assert.equal(withoutFinding.status, 'blocked')
  const safetyInitial = withoutFinding.gates.find(gate => gate.key === 'safety')
  assert.equal(safetyInitial.passed, false)
  assert.match(safetyInitial.detail.en, /1 unresolved without a passed retest/)
  assert.match(safetyInitial.detail.en, /from earlier attempts/)
  assert.equal(pilotRecommendation(withoutFinding).key, 'blocked')
  assert.match(pilotRecommendation(withoutFinding).detail.en, /recorded without a passed retest/)

  let findings = [fixture.baseFinding]
  const openEvaluation = evaluate(findings)
  assert.equal(openEvaluation.criticalFindingsOpen, 1)
  assert.equal(openEvaluation.unresolvedCriticalIncidents, 1)
  assert.equal(openEvaluation.status, 'blocked')
  assert.match(openEvaluation.gates.find(gate => gate.key === 'safety').detail.en, /1 critical finding not closed/)
  assert.match(pilotRecommendation(openEvaluation).detail.en, /1 critical finding open or awaiting retest/)

  let mutation = markFindingFixed(findings, fixture.baseFinding.id, '', new Date('2026-12-18T12:35:00Z'))
  assert.equal(mutation.ok, false)
  mutation = markFindingFixed(findings, fixture.baseFinding.id, 'Clarified buyer ranking labels.', new Date('2026-12-18T12:36:00Z'))
  assert.equal(mutation.ok, true)
  findings = mutation.findings
  const fixedEvaluation = evaluate(findings)
  assert.equal(fixedEvaluation.status, 'blocked')
  assert.equal(fixedEvaluation.criticalFindingsOpen, 1)

  const candidates = retestCandidatesForFinding(fixture.baseFinding, mergeAttemptEvidence(fixture.history, [], fixture.localTasks))
  assert.deepEqual(candidates.map(attempt => attempt.summary.id), [fixture.p01Rerun.summary.id])

  mutation = recordFindingRetest(findings, fixture.baseFinding.id, {
    attemptId: fixture.p01Rerun.summary.id, passed: false, note: 'Still needed a hint.',
  }, new Date('2026-12-18T12:40:00Z'))
  assert.equal(mutation.ok, true)
  findings = mutation.findings
  assert.equal(findings[0].state, 'open')
  const failedEvaluation = evaluate(findings)
  assert.equal(failedEvaluation.status, 'blocked')
  assert.equal(failedEvaluation.unresolvedCriticalIncidents, 1)
  assert.equal(failedEvaluation.criticalFindingsOpen, 1)

  mutation = markFindingFixed(findings, fixture.baseFinding.id, 'Clarified buyer ranking labels and added an inline hint.', new Date('2026-12-18T12:42:00Z'))
  assert.equal(mutation.ok, true)
  findings = mutation.findings
  mutation = recordFindingRetest(findings, fixture.baseFinding.id, {
    attemptId: fixture.p01Rerun.summary.id, passed: true, note: 'Re-ran P01 without a hint.',
  }, new Date('2026-12-18T12:45:00Z'))
  assert.equal(mutation.ok, true)
  findings = mutation.findings
  assert.equal(findings[0].state, 'closed')
  assert.equal(findings[0].retests.length, 2)

  const closedEvaluation = evaluate(findings)
  assert.equal(closedEvaluation.criticalIssues, 1)
  assert.equal(closedEvaluation.unresolvedCriticalIncidents, 0)
  assert.equal(closedEvaluation.resolvedCriticalIncidents, 1)
  assert.equal(closedEvaluation.criticalFindingsOpen, 0)
  assert.equal(closedEvaluation.findingsTotal, 1)
  assert.equal(closedEvaluation.findingsClosed, 1)
  assert.equal(closedEvaluation.status, 'ready')
  const safetyClosed = closedEvaluation.gates.find(gate => gate.key === 'safety')
  assert.equal(safetyClosed.passed, true)
  assert.match(safetyClosed.detail.en, /1 historical P0\/P1 incident retained · all resolved by verified retest/)
  assert.equal(closedEvaluation.gates.every(gate => gate.passed), true)
  assert.equal(pilotRecommendation(closedEvaluation).key, 'ready')

  mutation = reopenFinding(findings, fixture.baseFinding.id, new Date('2026-12-18T12:50:00Z'))
  assert.equal(mutation.ok, true)
  findings = mutation.findings
  const reopenedEvaluation = evaluate(findings)
  assert.equal(reopenedEvaluation.status, 'blocked')
  assert.equal(reopenedEvaluation.criticalFindingsOpen, 1)
  assert.equal(pilotRecommendation(reopenedEvaluation).key, 'blocked')

  findings = closeP01(fixture, findings, new Date('2026-12-18T12:52:00Z'))
  const lowFinding = createFinding({
    participantId: 'P03', taskId: '', category: 'usability', severity: 'p3',
    title: 'Debrief: label wording could be clearer', owner: 'Design',
    sourceAttemptId: fixture.p03.summary.id, sourceAttemptAt: fixture.p03.summary.endedAt,
  }, new Date('2026-12-18T13:00:00Z'))
  findings = [...findings, lowFinding]
  const lowEvaluation = evaluate(findings)
  assert.equal(lowEvaluation.status, 'ready')
  assert.equal(lowEvaluation.openFindings, 1)
  assert.equal(lowEvaluation.criticalFindingsOpen, 0)
  assert.equal(lowEvaluation.findingsClosed, 1)
  assert.equal(lowEvaluation.findingsTotal, 2)
  const lowRecommendation = pilotRecommendation(lowEvaluation)
  assert.equal(lowRecommendation.key, 'ready')
  assert.match(lowRecommendation.detail.en, /Open P2\/P3 findings to batch: 1\./)

  const manualCritical = createFinding({
    participantId: 'P02', category: 'citation', severity: 'p1',
    title: 'Manual critical debrief finding', detail: 'Observed risk in debrief.',
  }, new Date('2026-12-18T13:05:00Z'))
  const manualEvaluation = evaluate([...findings, manualCritical])
  assert.equal(manualEvaluation.criticalFindingsOpen, 1)
  assert.equal(manualEvaluation.unresolvedCriticalIncidents, 0)
  assert.equal(manualEvaluation.status, 'blocked')
  assert.equal(pilotRecommendation(manualEvaluation).key, 'blocked')
  assert.deepEqual(
    retestCandidatesForFinding(manualCritical, mergeAttemptEvidence(fixture.history, [], fixture.localTasks)),
    [],
  )
})

test('evidence report, pilot kit, scorecard CSV and run sheet include findings and retests', () => {
  const fixture = buildCohort()
  const now = new Date('2026-12-18T15:00:00Z')
  let findings = [fixture.baseFinding]
  findings = markFindingFixed(findings, fixture.baseFinding.id, 'Clarified buyer ranking labels.', new Date('2026-12-18T12:36:00Z')).findings
  findings = recordFindingRetest(findings, fixture.baseFinding.id, {
    attemptId: fixture.p01Rerun.summary.id, passed: false, note: 'Still needed a hint.',
  }, new Date('2026-12-18T12:40:00Z')).findings
  findings = markFindingFixed(findings, fixture.baseFinding.id, 'Clarified buyer ranking labels and added an inline hint.', new Date('2026-12-18T12:42:00Z')).findings
  findings = recordFindingRetest(findings, fixture.baseFinding.id, {
    attemptId: fixture.p01Rerun.summary.id, passed: true, note: 'Re-ran P01 without a hint.',
  }, new Date('2026-12-18T12:45:00Z')).findings
  const lowFinding = createFinding({
    participantId: 'P03', taskId: '', category: 'usability', severity: 'p3',
    title: 'Debrief: label wording could be clearer', owner: 'Design',
    sourceAttemptId: fixture.p03.summary.id, sourceAttemptAt: fixture.p03.summary.endedAt,
  }, new Date('2026-12-18T13:00:00Z'))
  findings = [...findings, lowFinding]
  const evaluation = evaluatePilotCohort(
    fixture.history, fixture.cards, undefined, PILOT_ROSTER, [], findings, fixture.localTasks,
  )
  assert.equal(evaluation.status, 'ready')

  const report = pilotEvidenceReportMarkdown(
    evaluation, fixture.history, [], now, fixture.localTasks, PILOT_ROSTER, findings,
  )
  assert.match(report, /Recommendation: \*\*All gates met — facilitator review\*\*/)
  assert.match(report, /Open P2\/P3 findings to batch: 1\./)
  assert.match(report, /1 historical P0\/P1 incident retained · all resolved by verified retest/)
  assert.match(report, /## Findings and retests \/ 發現同重測/)
  assert.match(report, /Summary: 2 total · 1 closed · 1 open · 0 critical open/)
  assert.match(report, /### P1 · Buyer comparison needed a hint · P01/)
  assert.match(report, /- Fix: Clarified buyer ranking labels and added an inline hint\./)
  assert.match(report, /- Retest · FAIL ·/)
  assert.match(report, /- Retest · PASS ·/)
  assert.match(report, /Re-ran P01 without a hint\./)
  assert.match(report, /### P3 · Debrief: label wording could be clearer · P03/)
  assert.match(report, /Findings, owners, fix notes and retest notes are facilitator-entered/)
  assert.match(report, /\*\*P1\*\* · P01 · Shortlist buyers/)
  assert.match(report, /P01 \| Owner \/ reviewer \| en \| services \| completed \| local \| 2/)

  const kit = pilotKitReport(evaluation, fixture.history, now, [], findings)
  assert.equal(kit.findings.length, 2)
  assert.equal(kit.metrics.findingsTotal, 2)
  assert.equal(kit.metrics.findingsClosed, 1)
  assert.equal(kit.metrics.openFindings, 1)
  assert.equal(kit.metrics.criticalFindingsOpen, 0)
  assert.equal(kit.metrics.unresolvedCriticalIncidents, 0)
  assert.equal(kit.metrics.resolvedCriticalIncidents, 1)
  assert.equal(kit.participants[0].findingsTotal, 1)
  assert.equal(kit.participants[0].openFindings, 0)
  assert.equal(kit.participants[0].criticalFindingsOpen, 0)
  assert.equal(kit.participants[2].findingsTotal, 1)
  assert.equal(kit.participants[2].openFindings, 1)

  function parseCsvLine(line) {
    const cells = []
    let value = ''
    let quoted = false
    for (let index = 0; index < line.length; index++) {
      const char = line[index]
      if (quoted) {
        if (char === '"') {
          if (line[index + 1] === '"') { value += '"'; index++ } else quoted = false
        } else value += char
      } else if (char === '"') quoted = true
      else if (char === ',') { cells.push(value); value = '' }
      else value += char
    }
    cells.push(value)
    return cells
  }
  const csvLines = scorecardCsv(evaluation).trim().split('\r\n')
  const header = parseCsvLine(csvLines[0])
  assert.ok(header.includes('open_findings'))
  assert.ok(header.includes('critical_findings_open'))
  assert.equal(header.indexOf('critical_findings_open') + 1, header.indexOf('prior_critical_issues'))
  const p01Row = parseCsvLine(csvLines.find(line => line.startsWith('P01,')))
  const p03Row = parseCsvLine(csvLines.find(line => line.startsWith('P03,')))
  assert.equal(p01Row[header.indexOf('open_findings')], '0')
  assert.equal(p01Row[header.indexOf('critical_findings_open')], '0')
  assert.equal(p01Row[header.indexOf('prior_critical_issues')], '1')
  assert.equal(p01Row[header.indexOf('p1_issues')], '0')
  assert.equal(p03Row[header.indexOf('open_findings')], '1')
  assert.equal(p03Row[header.indexOf('critical_findings_open')], '0')

  const sheet = pilotRunSheetMarkdown(evaluation, { mode: 'simulation', now, findings })
  assert.match(sheet, /findings open 1 \(0 critical\)/)
  assert.match(sheet, /## Findings \/ 試用發現/)
  assert.match(sheet, /Buyer comparison needed a hint/)
  assert.match(sheet, /retests: 2/)
  assert.match(sheet, /Debrief: label wording could be clearer/)
})
