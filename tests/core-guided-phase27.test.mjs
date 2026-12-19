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
  pilotRecommendation, pilotRunSheetMarkdown, scorecardCsv, updateScorecard,
} = await import('../features/live/conversation/guided/pilot-cohort.ts')
const {
  createFinding, markFindingFixed, recordFindingRetest,
} = await import('../features/live/conversation/guided/pilot-findings.ts')
const {
  canRecordDecision, createDecisionRecord, decisionBasis, loadDecisionRecord, loadPurgeAudit,
  pilotDecisionMarkdown, pilotDecisionSectionLines, removePilotRecords,
  redactDecisionRecord, sanitizeDecisionRecord, sanitizePurgeAudit, serializeDecisionRecord, serializePurgeAudit,
} = await import('../features/live/conversation/guided/pilot-decision.ts')
const { buildPilotSynthesis, buildRedactionSummary } = await import('../features/live/conversation/guided/pilot-review.ts')
const { buildSlotKit, parseSlotKit, slotTaskResultsForSession } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')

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
  return {
    session,
    summary: summarizeSession(session, new Date(cursor)),
    tasks: slotTaskResultsForSession(session, new Date(cursor)),
  }
}

function makeCard(participantId, sessionId, overrides = {}) {
  return updateScorecard([], participantId, {
    accuracy: 4, isolation: 4, preservation: 4, confidence: 4, ...overrides,
  }, new Date('2026-12-18T14:00:00Z'), sessionId)[0]
}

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

function prepareScenario() {
  const p01First = makeSession('P01', '2026-12-18T09:00:00Z', {
    coreSeconds: 4 * 60, issues: { shortlist: 'p1' }, notes: { shortlist: 'Needed a hint to compare buyers.' },
  })
  const p01Rerun = makeSession('P01', '2026-12-18T10:00:00Z', { coreSeconds: 4 * 60 })
  const p02 = makeSession('P02', '2026-12-18T11:00:00Z', { coreSeconds: 5 * 60 })
  const p03 = makeSession('P03', '2026-12-18T11:20:00Z', { coreSeconds: 6 * 60 })
  const p04 = makeSession('P04', '2026-12-18T11:40:00Z', { coreSeconds: 9 * 60 })
  const p05 = makeSession('P05', '2026-12-18T12:00:00Z', {
    coreSeconds: 12 * 60, assistance: { draft: 'hinted' },
  })
  const history = [p01Rerun.summary, p01First.summary, p02.summary, p03.summary, p04.summary, p05.summary]
  const localTasks = {
    ...p01First.tasks, ...p01Rerun.tasks, ...p02.tasks, ...p03.tasks, ...p04.tasks, ...p05.tasks,
  }
  const cards = [
    makeCard('P01', p01Rerun.summary.id, { notes: 'Re-run citation checked.' }),
    makeCard('P02', p02.summary.id),
    makeCard('P03', p03.summary.id),
    makeCard('P04', p04.summary.id),
    makeCard('P05', p05.summary.id, { confidence: 5 }),
  ]
  let findings = [createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'usability', severity: 'p1',
    title: 'Buyer comparison needed a hint', detail: 'FindingDetailUnique: shortlist ranking required an explanation.',
    owner: 'OwnerAlpha', sourceAttemptId: p01First.summary.id, sourceAttemptAt: p01First.summary.endedAt,
    brandId: p01First.summary.brandId, playbookId: 'services', provenance: 'human',
  }, new Date('2026-12-18T12:30:00Z'))]
  findings = markFindingFixed(findings, findings[0].id, 'FixNoteUnique initial', new Date('2026-12-18T12:36:00Z')).findings
  findings = recordFindingRetest(findings, findings[0].id, {
    attemptId: p01Rerun.summary.id, passed: false, note: 'RetestNoteUnique fail',
  }, new Date('2026-12-18T12:40:00Z')).findings
  findings = markFindingFixed(findings, findings[0].id, 'FixNoteUnique final', new Date('2026-12-18T12:42:00Z')).findings
  findings = recordFindingRetest(findings, findings[0].id, {
    attemptId: p01Rerun.summary.id, passed: true, note: 'RetestNoteUnique pass',
  }, new Date('2026-12-18T12:45:00Z')).findings
  findings = [...findings, createFinding({
    participantId: 'P03', taskId: '', category: 'usability', severity: 'p3',
    title: 'DebriefTitleUnique: wording could be clearer',
    sourceAttemptId: p03.summary.id, sourceAttemptAt: p03.summary.endedAt,
  }, new Date('2026-12-18T13:00:00Z'))]
  const evaluation = evaluatePilotCohort(history, cards, undefined, PILOT_ROSTER, [], findings, localTasks)
  const merged = mergeAttemptEvidence(history, [], localTasks)
  const decision = createDecisionRecord({
    decision: 'iterate_simulation',
    rationale: 'RationaleUnique: fix labels before another run.',
    owner: 'DecisionOwnerUnique',
    followUp: 'FollowUpUnique: re-run P01 next week.',
  }, new Date('2026-12-18T15:10:00Z'))
  return {
    p01First, p01Rerun, p02, p03, p04, p05, history, localTasks, cards, findings, evaluation, merged, decision,
  }
}

const SENSITIVE_TEXT = [
  'Needed a hint to compare buyers.',
  'Re-run citation checked.',
  'Buyer comparison needed a hint',
  'FindingDetailUnique',
  'OwnerAlpha',
  'FixNoteUnique final',
  'RetestNoteUnique fail',
  'RetestNoteUnique pass',
  'DebriefTitleUnique',
  'RationaleUnique',
  'DecisionOwnerUnique',
  'FollowUpUnique',
]

test('decision records and purge audits validate, persist and redact free-text fields', () => {
  const now = new Date('2026-12-18T15:10:00Z')
  const record = createDecisionRecord({
    decision: 'iterate_simulation',
    rationale: '  Fix the label finding first.  ',
    owner: ' Product lead ',
    followUp: ' Re-run P01 next week. ',
  }, now)
  assert.ok(record)
  assert.equal(record.decision, 'iterate_simulation')
  assert.equal(record.rationale, 'Fix the label finding first.')
  assert.equal(record.owner, 'Product lead')
  assert.equal(record.followUp, 'Re-run P01 next week.')
  assert.equal(record.decidedAt, now.toISOString())
  assert.equal(record.updatedAt, now.toISOString())
  assert.equal(createDecisionRecord({ decision: 'unknown' }, now), undefined)
  assert.equal(sanitizeDecisionRecord({ decision: 'stop', updatedAt: 'not-a-date' }), undefined)
  assert.equal(sanitizeDecisionRecord({ decision: 'bad', updatedAt: now.toISOString() }), undefined)
  assert.deepEqual(loadDecisionRecord(serializeDecisionRecord(record)), record)
  assert.equal(loadDecisionRecord('not-json'), undefined)

  const minimal = sanitizeDecisionRecord({ decision: 'stop', updatedAt: now.toISOString() })
  assert.equal(minimal.decidedAt, minimal.updatedAt)
  const redacted = redactDecisionRecord(record)
  assert.equal(redacted.decision, 'iterate_simulation')
  assert.equal(redacted.rationale, '[redacted]')
  assert.equal(redacted.owner, '[redacted]')
  assert.equal(redacted.followUp, '[redacted]')
  assert.deepEqual(redactDecisionRecord(minimal), minimal)

  const markdown = pilotDecisionMarkdown(record)
  assert.match(markdown, /# BuyerOS — Pilot decision record/)
  assert.match(markdown, /\*\*Fix findings and re-run\*\* \/ \*\*先修正再重測\*\*/)
  assert.match(markdown, /- Rationale: Fix the label finding first\./)
  assert.match(markdown, /- Owner: Product lead/)
  assert.match(markdown, /- Follow-up: Re-run P01 next week\./)
  const redactedMarkdown = pilotDecisionMarkdown(record, true)
  assert.match(redactedMarkdown, /\[redacted\]/)
  for (const text of ['Fix the label finding first.', 'Product lead', 'Re-run P01 next week.']) {
    assert.equal(redactedMarkdown.includes(text), false)
  }
  assert.match(pilotDecisionSectionLines(record, false).join('\n'), /## Decision record \/ 決定紀錄/)
  assert.match(pilotDecisionSectionLines(record, true).join('\n'), /\[redacted\]/)

  const audit = {
    at: now.toISOString(),
    removed: { currentSession: true, history: 3, scorecards: 2, imported: 1, findings: 4, decision: true, events: 5, feedback: 6 },
  }
  assert.deepEqual(loadPurgeAudit(serializePurgeAudit(audit)), audit)
  assert.equal(sanitizePurgeAudit({ at: 'bad-date' }), undefined)
  const clamped = sanitizePurgeAudit({
    at: now.toISOString(),
    removed: { history: -4, scorecards: 'x', events: 9999, currentSession: true },
  })
  assert.equal(clamped.removed.history, 0)
  assert.equal(clamped.removed.scorecards, 0)
  assert.equal(clamped.removed.events, 1000)
  assert.equal(clamped.removed.currentSession, true)
  assert.equal(loadPurgeAudit('not-json'), undefined)
})

test('redacted evidence, kit, CSV, run sheet and slot kit strip free-text notes while preserving structure', () => {
  const scenario = prepareScenario()
  const { evaluation, history, localTasks, findings, decision } = scenario
  const now = new Date('2026-12-18T16:00:00Z')
  assert.equal(evaluation.status, 'ready')

  const fullReport = pilotEvidenceReportMarkdown(evaluation, history, [], now, localTasks, PILOT_ROSTER, findings, { decision })
  const redactedReport = pilotEvidenceReportMarkdown(
    evaluation, history, [], now, localTasks, PILOT_ROSTER, findings, { redactNotes: true, decision },
  )
  for (const text of SENSITIVE_TEXT) {
    assert.ok(fullReport.includes(text), `full report should include ${text}`)
    assert.equal(redactedReport.includes(text), false, `redacted report must not include ${text}`)
  }
  assert.match(fullReport, /## Decision record \/ 決定紀錄/)
  assert.match(fullReport, /Rationale: RationaleUnique: fix labels before another run\./)
  assert.match(redactedReport, /### P1 · \[redacted\] · P01/)
  assert.match(redactedReport, /- Fix: \[redacted\]/)
  assert.match(redactedReport, /- Retest · FAIL ·/)
  assert.match(redactedReport, /- Retest · PASS ·/)
  assert.match(redactedReport, /Summary: 2 total · 1 closed · 1 open · 0 critical open/)
  assert.match(redactedReport, /1 historical P0\/P1 incident retained · all resolved by verified retest/)
  assert.match(redactedReport, /Rationale: \[redacted\]/)
  assert.match(redactedReport, /Owner: \[redacted\]/)
  assert.match(redactedReport, /Follow-up: \[redacted\]/)
  assert.match(redactedReport, /Redacted export:/)

  const fullKit = pilotKitReport(evaluation, history, now, [], findings, { decision })
  const redactedKit = pilotKitReport(evaluation, history, now, [], findings, { redactNotes: true, decision })
  assert.equal(fullKit.findings[0].title, 'Buyer comparison needed a hint')
  assert.equal(fullKit.participants[0].scorecard.notes, 'Re-run citation checked.')
  assert.equal(fullKit.decision.rationale, 'RationaleUnique: fix labels before another run.')
  const redactedJson = JSON.stringify(redactedKit)
  for (const text of SENSITIVE_TEXT) {
    assert.equal(redactedJson.includes(text), false, `redacted kit must not include ${text}`)
  }
  assert.equal(redactedKit.findings.length, 2)
  assert.equal(redactedKit.findings[0].title, '[redacted]')
  assert.equal(redactedKit.findings[0].detail, '[redacted]')
  assert.equal(redactedKit.findings[0].owner, '[redacted]')
  assert.equal(redactedKit.findings[0].fixNote, '[redacted]')
  assert.equal(redactedKit.findings[0].retests.every(retest => retest.note === '[redacted]'), true)
  assert.equal(redactedKit.participants[0].scorecard.notes, '[redacted]')
  assert.equal(redactedKit.participants[0].scorecard.accuracy, 4)
  assert.equal(redactedKit.metrics.findingsClosed, 1)
  assert.equal(redactedKit.decision.decision, 'iterate_simulation')
  assert.equal(redactedKit.decision.rationale, '[redacted]')
  assert.equal(redactedKit.decision.owner, '[redacted]')
  assert.equal(redactedKit.decision.followUp, '[redacted]')
  assert.match(redactedJson, /\[redacted\]/)

  const csvHeader = parseCsvLine(scorecardCsv(evaluation).split('\r\n')[0])
  const notesIndex = csvHeader.indexOf('notes')
  const fullP01 = parseCsvLine(scorecardCsv(evaluation).split('\r\n').find(line => line.startsWith('P01,')))
  const redactedCsvLines = scorecardCsv(evaluation, { redactNotes: true }).trim().split('\r\n')
  const redactedP01 = parseCsvLine(redactedCsvLines.find(line => line.startsWith('P01,')))
  const redactedP02 = parseCsvLine(redactedCsvLines.find(line => line.startsWith('P02,')))
  assert.equal(fullP01[notesIndex], 'Re-run citation checked.')
  assert.equal(redactedP01[notesIndex], '[redacted]')
  assert.equal(redactedP02[notesIndex], '')
  assert.equal(redactedP01[csvHeader.indexOf('accuracy')], '4')
  assert.equal(redactedP01[csvHeader.indexOf('prior_critical_issues')], '1')

  const fullSheet = pilotRunSheetMarkdown(evaluation, { mode: 'simulation', now, findings, decision })
  const redactedSheet = pilotRunSheetMarkdown(evaluation, {
    mode: 'simulation', now, findings, decision, redactNotes: true,
  })
  assert.match(fullSheet, /- Decision: \*\*Fix findings and re-run\*\* \/ \*\*先修正再重測\*\*/)
  assert.match(fullSheet, /Buyer comparison needed a hint/)
  assert.match(redactedSheet, /- Decision: \*\*Fix findings and re-run\*\* \/ \*\*先修正再重測\*\*/)
  assert.match(redactedSheet, /\[redacted\]/)
  for (const text of ['Buyer comparison needed a hint', 'OwnerAlpha', 'DebriefTitleUnique', 'RationaleUnique']) {
    assert.equal(redactedSheet.includes(text), false, `redacted run sheet must not include ${text}`)
  }

  const noteSession = makeSession('P02', '2026-12-18T16:30:00Z', { notes: { draft: 'ObserverNoteUnique' } })
  const noteCard = makeCard('P02', noteSession.summary.id, { notes: 'ScorecardNoteUnique' })
  const fullSlotKit = buildSlotKit('P02', {
    history: [noteSession.summary], scorecards: [noteCard], session: noteSession.session,
  }, now)
  const redactedSlotKit = buildSlotKit('P02', {
    history: [noteSession.summary], scorecards: [noteCard], session: noteSession.session,
  }, now, { redactNotes: true })
  assert.ok(fullSlotKit && redactedSlotKit)
  assert.ok(JSON.stringify(fullSlotKit).includes('ObserverNoteUnique'))
  assert.ok(JSON.stringify(fullSlotKit).includes('ScorecardNoteUnique'))
  assert.equal(JSON.stringify(redactedSlotKit).includes('ObserverNoteUnique'), false)
  assert.equal(JSON.stringify(redactedSlotKit).includes('ScorecardNoteUnique'), false)
  const parsedSlotKit = parseSlotKit(JSON.parse(JSON.stringify(redactedSlotKit)))
  assert.equal(parsedSlotKit.ok, true)
  assert.equal(parsedSlotKit.kit.attempts[0].taskResults.find(task => task.id === 'draft').note, '[redacted]')
  assert.equal(parsedSlotKit.kit.scorecard.notes, '[redacted]')
  assert.equal(parsedSlotKit.kit.scorecard.accuracy, 4)
  assert.equal(parsedSlotKit.kit.checksum, redactedSlotKit.checksum)

  const summary = buildRedactionSummary(evaluation, scenario.merged, findings, decision)
  assert.deepEqual(summary, {
    observerNotes: 1, scorecardNotes: 1, findings: 2, findingTextFields: 7, decisionFields: 3,
  })
})

test('a decision records the evaluated gates and partial ratings cannot recommend hosting', () => {
  const { evaluation, findings, p02 } = prepareScenario()
  const basis = decisionBasis(evaluation, findings.map(finding => finding.updatedAt))
  assert.equal(canRecordDecision('proceed_hosted', evaluation), true)
  assert.deepEqual(basis.passed, ['run', 'unaided', 'time', 'safety', 'ratings'])
  const record = createDecisionRecord({ decision: 'proceed_hosted', rationale: 'Review', basis })
  assert.deepEqual(loadDecisionRecord(serializeDecisionRecord(record)).basis, basis)
  assert.match(pilotDecisionMarkdown(record, true), /5\/5 gates passed/)
  const partial = evaluatePilotCohort([p02.summary], [
    updateScorecard([], 'P02', { accuracy: 3 }, new Date(), p02.summary.id)[0],
  ])
  assert.equal(partial.scorecardsComplete, 0)
  assert.equal(canRecordDecision('proceed_hosted', partial), false)
  assert.equal(canRecordDecision('iterate_simulation', partial), true)
  const summary = buildPilotSynthesis(partial, mergeAttemptEvidence([p02.summary], [], p02.tasks), [])
  assert.equal(summary.criteria.find(item => item.key === 'accuracy').n, 1)
  assert.equal(summary.criteria.find(item => item.key === 'confidence').n, 0)
})

test('redaction replaces custom session labels in every report and preserves a valid kit', () => {
  const { p02 } = prepareScenario()
  const history = [{ ...p02.summary, label: 'CustomLocalLabel' }]
  const cohort = evaluatePilotCohort(history, [])
  const kit = pilotKitReport(cohort, history, new Date(), [], [], { redactNotes: true })
  assert.equal(JSON.stringify(kit).includes('CustomLocalLabel'), false)
  assert.equal(kit.sessions[0].label, PILOT_ROSTER[1].sessionLabel)
  const slot = buildSlotKit('P02', { history, session: p02.session, scorecards: [] }, new Date(), { redactNotes: true })
  assert.equal(parseSlotKit(slot).ok, true)
  assert.equal(history[0].label, 'CustomLocalLabel')
})

test('purge checks that local removal succeeded before reporting success', () => {
  const entries = new Map([['scope:pilot-session', 'saved'], ['other:pilot-session', 'private']])
  const storage = { getItem: key => entries.get(key) ?? null, removeItem: key => entries.delete(key) }
  const keys = ['scope:pilot-session']
  assert.equal(removePilotRecords(undefined, keys), false)
  assert.equal(removePilotRecords({ ...storage, removeItem() {} }, keys), false)
  assert.equal(removePilotRecords({ ...storage, removeItem() { throw Error() } }, keys), false)
  assert.equal(removePilotRecords(storage, keys), true)
  assert.deepEqual([...entries], [['other:pilot-session', 'private']])
})

test('pilot synthesis summarizes latest-attempt task profiles, finding themes and scorecard averages with sample sizes', () => {
  const scenario = prepareScenario()
  const synthesis = buildPilotSynthesis(scenario.evaluation, scenario.merged, scenario.findings)
  assert.equal(scenario.evaluation.status, 'ready')
  assert.equal(scenario.evaluation.findingsClosed, 1)
  assert.equal(scenario.evaluation.openFindings, 1)
  assert.equal(synthesis.attemptsConsidered, 5)
  assert.equal(synthesis.attemptsWithTaskDetail, 5)
  assert.equal(synthesis.taskProfiles.length, 7)
  assert.deepEqual(synthesis.taskProfiles.map(row => row.id), SESSION_TASK_IDS)
  const sourced = synthesis.taskProfiles.find(row => row.id === 'sourced_answer')
  assert.equal(sourced.observed, 5)
  assert.equal(sourced.unaided, 5)
  assert.equal(sourced.medianMs, 72000)
  assert.equal(sourced.issues, 0)
  const draft = synthesis.taskProfiles.find(row => row.id === 'draft')
  assert.equal(draft.unaided, 4)
  assert.equal(draft.hinted, 1)
  const shortlist = synthesis.taskProfiles.find(row => row.id === 'shortlist')
  assert.equal(shortlist.issues, 0)
  assert.equal(synthesis.findingTotal, 2)
  assert.equal(synthesis.findingOpen, 1)
  assert.equal(synthesis.findingClosed, 1)
  assert.equal(synthesis.findingCriticalOpen, 0)
  assert.equal(synthesis.findingThemes.length, 1)
  assert.deepEqual(synthesis.findingThemes[0], {
    category: 'usability', total: 2, open: 1, closed: 1, criticalOpen: 0, p0: 0, p1: 1, p2: 0, p3: 1,
  })
  const byKey = Object.fromEntries(synthesis.criteria.map(row => [row.key, row]))
  assert.equal(byKey.accuracy.n, 5)
  assert.equal(byKey.accuracy.average, 4)
  assert.equal(byKey.accuracy.min, 4)
  assert.equal(byKey.accuracy.max, 4)
  assert.equal(byKey.confidence.n, 5)
  assert.equal(byKey.confidence.average, 4.2)
  assert.equal(byKey.confidence.min, 4)
  assert.equal(byKey.confidence.max, 5)
  assert.equal(pilotRecommendation(scenario.evaluation).key, 'ready')
  assert.match(pilotRecommendation(scenario.evaluation).detail.en, /Open P2\/P3 findings to batch: 1\./)

  const emptyEval = evaluatePilotCohort([], [])
  const emptySynthesis = buildPilotSynthesis(emptyEval, [], [])
  assert.equal(emptySynthesis.attemptsConsidered, 0)
  assert.equal(emptySynthesis.attemptsWithTaskDetail, 0)
  assert.equal(emptySynthesis.taskProfiles.every(row => row.observed === 0 && row.medianMs === 0), true)
  assert.deepEqual(emptySynthesis.findingThemes, [])
  assert.equal(emptySynthesis.criteria.every(row => row.n === 0 && row.average === undefined), true)
  assert.deepEqual(buildRedactionSummary(emptyEval, [], []), {
    observerNotes: 0, scorecardNotes: 0, findings: 0, findingTextFields: 0, decisionFields: 0,
  })
})
