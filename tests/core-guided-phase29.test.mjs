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
  admitHumanSlot, createSession, finishSession, humanAttestation, isHumanEvidence, loadSession, locateBoundThread, observeSession, slotBinding,
  recordTaskResult, sanitizeSessionSummary, selectTask, summarizeSession, updateTaskDraft,
} = await import('../features/live/conversation/guided/pilot-session.ts')
const { evaluatePilotCohort, pilotEvidenceReportMarkdown, updateScorecard } = await import('../features/live/conversation/guided/pilot-cohort.ts')
const { createFinding, markFindingFixed, recordFindingRetest } = await import('../features/live/conversation/guided/pilot-findings.ts')
const { canRecordDecision, decisionBasis, formatDecisionBasisChange, retestDecisionChanges } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { decisionBasisChanges } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { createDecisionRecord, serializeDecisionRecord, pilotDecisionStorageKey } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { serializeFindings, pilotFindingsStorageKey } = await import('../features/live/conversation/guided/pilot-findings.ts')
const { explainPilotOutcomes, pilotViewedStorageKey, readPilotThreadCue } = await import('../features/live/conversation/guided/pilot-thread-cue.ts')
const { explainPilotGates } = await import('../features/live/conversation/guided/pilot-thread-cue.ts')
const { serializeSession, serializeSessionHistory, sessionHistoryStorageKey, sessionStorageKey } = await import('../features/live/conversation/guided/pilot-session.ts')
const { buildSlotKit, importSlotKit } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')

function coded(provenance, participantId = 'P01') {
  const start = new Date('2026-12-18T09:00:00Z')
  let session = createSession('P01 slot', start, participantId, provenance === 'human'
    ? { provenance: 'human', attestation: humanAttestation(participantId, start), threadId: 'thread-a', brandId: 'brand-2601-0001' }
    : { provenance, threadId: 'thread-a', brandId: 'brand-a' })
  session = selectTask(session, 'sourced_answer', start)
  session = recordTaskResult(session, 'sourced_answer', { assistance: 'unaided', issue: 'p1', note: 'raw note' }, start)
  session = finishSession(session, start)
  return { session, summary: summarizeSession(session, start) }
}

test('QA and legacy coded sessions never enter human gates', () => {
  const human = coded('human')
  const qa = coded('qa_dry_run')
  const legacy = sanitizeSessionSummary({ ...qa.summary, id: 'legacy-1', provenance: undefined, attestation: undefined })
  assert.equal(isHumanEvidence(human.summary), true)
  assert.equal(qa.summary.provenance, 'qa_dry_run')
  assert.equal(legacy.provenance, 'legacy_unverified')
  const cohort = evaluatePilotCohort([human.summary, qa.summary, legacy], [])
  assert.equal(cohort.run, 1)
  assert.equal(cohort.qaAttempts, 1)
  assert.equal(cohort.legacyAttempts, 1)
  assert.equal(cohort.criticalIssues, 1)
  const qaOnly = evaluatePilotCohort([qa.summary], [])
  assert.equal(qaOnly.run, 0)
  assert.equal(qaOnly.criticalIssues, 0)
  assert.equal(qaOnly.status, 'empty')
})

test('QA kits cannot be imported as human evidence and drafts survive reload', () => {
  const qa = coded('qa_dry_run')
  const kit = buildSlotKit('P01', { history: [qa.summary], scorecards: [], session: qa.session })
  const imported = importSlotKit([], kit, { history: [], scorecards: [] })
  assert.equal(imported.outcome, 'conflict')
  assert.equal(imported.code, 'not_human_evidence')
  const start = new Date('2026-12-18T10:00:00Z')
  let active = selectTask(createSession('QA', start, undefined, { provenance: 'qa_dry_run', threadId: 'same-thread' }), 'draft', start)
  active = updateTaskDraft(active, 'draft', { note: 'kept exactly  ', issue: 'p2' })
  const restored = loadSession(JSON.stringify(active), start)
  assert.equal(restored.threadId, 'same-thread')
  assert.equal(restored.tasks.find(task => task.id === 'draft').note, 'kept exactly')
  assert.equal(restored.tasks.find(task => task.id === 'draft').issue, 'p2')
})

test('recovery requires a successful undo and preserved work', () => {
  const start = new Date('2026-12-18T11:00:00Z')
  const session = createSession('QA', start)
  const room = {
    brand: { id: 'northstar', name: 'Northstar', playbook: 'services' },
    drafts: [{ buyerId: 'buyer-1' }], opportunities: [], followups: [],
  }
  const blocked = observeSession(session, {
    room, buyers: [], events: [{ id: '1', at: start.toISOString(), name: 'sync.blocked', outcome: 'blocked' }],
  }, start)
  assert.equal(blocked.tasks.find(task => task.id === 'recovery').signalAt, undefined)
  const undone = observeSession(session, {
    room, buyers: [], events: [{ id: '2', at: start.toISOString(), name: 'change.undone', outcome: 'ok' }],
  }, start)
  assert.equal(Boolean(undone.tasks.find(task => task.id === 'recovery').signalAt), true)
})

test('a coded slot cannot start on the wrong playbook and a parked thread stays bound', () => {
  const blocked = admitHumanSlot('P01', {
    brandId: 'local-brand', playbookId: 'wholesale', offline: true, present: true, consent: true, threadId: 'thread-a',
  })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'playbook')
  const admitted = admitHumanSlot('P01', {
    brandId: 'local-brand', playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
  })
  assert.equal(admitted.ok, true)
  const start = new Date('2026-12-18T12:00:00Z')
  const session = createSession('P01', start, 'P01', {
    provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId: 'local-brand',
  })
  assert.equal(session.provenance, 'human')
  assert.equal(session.threadId, 'thread-a')
  const again = admitHumanSlot('P02', {
    brandId: 'local-brand', playbookId: 'services', offline: true, present: true, consent: true,
  }, session)
  assert.equal(again.reason, 'active_session')
  const seeded = admitHumanSlot('P01', {
    brandId: 'local-brand', playbookId: 'services', offline: true, present: true, consent: true,
    workspaceBrandIds: ['brand-2601-0001', 'local-brand'],
  })
  assert.equal(seeded.ok, false)
  assert.equal(seeded.reason, 'brand')
  const secondBrand = admitHumanSlot('P01', {
    brandId: 'other-services', playbookId: 'services', offline: true, present: true, consent: true,
    boundBrandId: 'local-brand',
  })
  assert.equal(secondBrand.reason, 'brand')
  assert.equal(locateBoundThread([
    { brandId: 'local-brand', threadIds: ['thread-a'], freshId: 'fresh-a' },
  ], 'other-brand', 'thread-a'), 'missing')
  assert.equal(locateBoundThread([
    { brandId: 'local-brand', threadIds: ['thread-a'], freshId: 'fresh-a' },
  ], 'local-brand', 'thread-a'), 'thread')
  assert.equal(locateBoundThread([
    { brandId: 'local-brand', threadIds: [], freshId: 'fresh-a' },
  ], 'local-brand', 'fresh-a'), 'fresh')
  assert.equal(admitted.attestation.assignedBrandId, 'local-brand')
})

test('start stays disabled until the open chat matches the bound brand', () => {
  const brands = [
    { id: 'northstar', name: 'Northstar Advisory' },
    { id: 'harbour', name: 'Harbour Foods' },
  ]
  const first = slotBinding('P01', { brandId: 'northstar', playbookId: 'services', workspaceBrands: brands })
  assert.equal(first.matches, true)
  assert.equal(first.boundBrandId, undefined)
  const wrongPlaybook = slotBinding('P01', { brandId: 'northstar', playbookId: 'wholesale', workspaceBrands: brands })
  assert.equal(wrongPlaybook.matches, false)
  assert.equal(wrongPlaybook.reason, 'playbook')
  const bound = slotBinding('P01', {
    brandId: 'harbour', playbookId: 'services', workspaceBrands: brands, boundBrandId: 'northstar',
  })
  assert.equal(bound.matches, false)
  assert.equal(bound.reason, 'brand')
  assert.equal(bound.requiredBrandName, 'Northstar Advisory')
  const seeded = slotBinding('P01', {
    brandId: 'northstar', playbookId: 'services',
    workspaceBrands: [...brands, { id: 'brand-2601-0001', name: 'Seeded P01' }],
  })
  assert.equal(seeded.matches, false)
  assert.equal(seeded.requiredBrandId, 'brand-2601-0001')
})

test('scorecards and imported kits stay on the first bound brand', () => {
  function attempt(brandId, stamp) {
    const start = new Date(stamp)
    const admitted = admitHumanSlot('P01', {
      brandId, playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
    })
    const session = finishSession(selectTask(createSession('P01 · Owner / reviewer · EN', start, 'P01', {
      provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId,
    }), 'sourced_answer', start), start)
    return { session, summary: summarizeSession(session, start) }
  }
  const first = attempt('brand-a', '2026-12-18T09:00:00Z')
  const second = attempt('brand-b', '2026-12-18T10:00:00Z')
  const scored = updateScorecard([], 'P01', { accuracy: 4, isolation: 4, preservation: 4, confidence: 4 },
    new Date('2026-12-18T09:30:00Z'), first.summary.id, 'brand-a')
  assert.equal(scored[0].brandId, 'brand-a')
  const rejected = updateScorecard(scored, 'P01', { accuracy: 1 }, new Date('2026-12-18T11:00:00Z'), first.summary.id, 'brand-b')
  assert.equal(rejected[0].accuracy, 4)
  assert.equal(rejected[0].brandId, 'brand-a')
  const report = pilotEvidenceReportMarkdown(evaluatePilotCohort([first.summary], scored), [first.summary])
  assert.match(report, /Bound brand brand-a · playbook services/)
  const firstKit = buildSlotKit('P01', { history: [first.summary], scorecards: scored, session: first.session })
  const secondKit = buildSlotKit('P01', { history: [second.summary], scorecards: [], session: second.session })
  const added = importSlotKit([], firstKit, { history: [], scorecards: [] })
  assert.equal(added.outcome, 'added')
  const conflict = importSlotKit(added.records, secondKit, { history: [], scorecards: [] })
  assert.equal(conflict.outcome, 'conflict')
  assert.equal(conflict.code, 'brand_conflict')
})

test('a finding from another brand or QA cannot close a human incident', () => {
  function attempt(brandId, stamp, issue = 'none') {
    const start = new Date(stamp)
    const admitted = admitHumanSlot('P01', {
      brandId, playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
    })
    let session = createSession('P01 · Owner / reviewer · EN', start, 'P01', {
      provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId,
    })
    session = recordTaskResult(selectTask(session, 'shortlist', start), 'shortlist', { assistance: 'unaided', issue }, start)
    session = finishSession(session, start)
    return { session, summary: summarizeSession(session, start) }
  }
  const first = attempt('brand-a', '2026-12-18T09:00:00Z', 'p1')
  const other = attempt('brand-b', '2026-12-18T10:00:00Z')
  const same = attempt('brand-a', '2026-12-18T11:00:00Z')
  const finding = createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'usability', severity: 'p1', title: 'Needs review',
    sourceAttemptId: first.summary.id, sourceAttemptAt: first.summary.endedAt,
    brandId: 'brand-a', playbookId: 'services', provenance: 'human',
  }, new Date('2026-12-18T09:30:00Z'))
  const fixed = markFindingFixed([finding], finding.id, 'Clarified the label.', new Date('2026-12-18T10:30:00Z')).findings
  const wrong = recordFindingRetest(fixed, finding.id, { attemptId: other.summary.id, passed: true }, new Date('2026-12-18T10:40:00Z')).findings
  const wrongEval = evaluatePilotCohort([first.summary, other.summary, same.summary], [], undefined, undefined, [], wrong)
  assert.equal(wrongEval.unresolvedCriticalIncidents, 1)
  const closed = recordFindingRetest(fixed, finding.id, { attemptId: same.summary.id, passed: true }, new Date('2026-12-18T11:30:00Z')).findings
  const closedEval = evaluatePilotCohort([first.summary, same.summary], [], undefined, undefined, [], closed)
  assert.equal(closedEval.unresolvedCriticalIncidents, 0)
  const qaFinding = createFinding({
    participantId: 'P01', category: 'usability', severity: 'p1', title: 'QA only', provenance: 'qa_dry_run',
  })
  const qaEval = evaluatePilotCohort([first.summary], [], undefined, undefined, [], [qaFinding])
  assert.equal(qaEval.criticalFindingsOpen, 0)
  const basis = decisionBasis(closedEval, [])
  assert.equal(basis.brands[0].brandId, 'brand-a')
  assert.equal(canRecordDecision('proceed_hosted', closedEval), false)
  const unmarked = createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'usability', severity: 'p1', title: 'No brand',
    sourceAttemptId: first.summary.id, sourceAttemptAt: first.summary.endedAt, provenance: 'human',
  })
  const fixedUnmarked = markFindingFixed([unmarked], unmarked.id, 'Noted.', new Date('2026-12-18T11:40:00Z')).findings
  const closedUnmarked = recordFindingRetest(fixedUnmarked, unmarked.id, { attemptId: same.summary.id, passed: true }, new Date('2026-12-18T11:45:00Z')).findings
  const unmarkedEval = evaluatePilotCohort([first.summary, same.summary], [], undefined, undefined, [], closedUnmarked)
  assert.equal(unmarkedEval.unresolvedCriticalIncidents, 1)
  const changed = decisionBasisChanges(basis, { ...basis, brands: [{ participantId: 'P01', brandId: 'brand-b', playbookId: 'wholesale' }], qaAttempts: 1 })
  assert.equal(changed.some(change => change.kind === 'brand' && change.to === 'brand-b'), true)
  assert.equal(changed.some(change => change.kind === 'playbook' && change.to === 'wholesale'), true)
  assert.equal(changed.some(change => change.kind === 'qa'), true)
  const storage = new Map()
  const open = selectTask(createSession('P01 · Owner / reviewer · EN', new Date('2026-12-18T12:10:00Z'), 'P01', {
    provenance: 'human', attestation: admitHumanSlot('P01', {
      brandId: 'brand-a', playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-live',
    }).attestation, threadId: 'thread-live', brandId: 'brand-a',
  }), 'draft', new Date('2026-12-18T12:10:00Z'))
  storage.set(sessionStorageKey('scope'), serializeSession(open))
  const parked = readPilotThreadCue({ getItem: key => storage.get(key) ?? null }, 'scope', { brandId: 'brand-b', threadId: 'other' })
  assert.equal(parked.kind, 'parked')
  assert.equal(parked.matches, false)
  const active = readPilotThreadCue({ getItem: key => storage.get(key) ?? null }, 'scope', { brandId: 'brand-a', threadId: 'thread-live' })
  assert.equal(active.kind, 'active')
  const saved = createDecisionRecord({ decision: 'iterate_simulation', rationale: 'Keep simulation.', basis }, new Date('2026-12-18T12:00:00Z'))
  storage.set(pilotDecisionStorageKey('scope'), serializeDecisionRecord(saved))
  storage.set(pilotFindingsStorageKey('scope'), serializeFindings([finding]))
  const refreshed = readPilotThreadCue({ getItem: key => storage.get(key) ?? null }, 'scope', { brandId: 'brand-a', threadId: 'thread-live' })
  assert.equal(refreshed.changes.some(change => change.kind === 'findings'), true)
  assert.equal(refreshed.changes.some(change => change.kind === 'qa'), false)
})

test('gate impact names a human P1, excludes QA, and does not treat P3 as a hosting blocker', () => {
  const start = new Date('2026-12-18T09:00:00Z')
  const admitted = admitHumanSlot('P01', {
    brandId: 'brand-a', playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
  })
  const session = finishSession(recordTaskResult(selectTask(createSession('P01 · Owner / reviewer · EN', start, 'P01', {
    provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId: 'brand-a',
  }), 'shortlist', start), 'shortlist', { assistance: 'unaided', issue: 'p1' }, start), start)
  const summary = summarizeSession(session, start)
  const human = createFinding({
    participantId: 'P01', severity: 'p1', category: 'usability', title: 'Human block',
    brandId: 'brand-a', provenance: 'human', sourceAttemptId: summary.id,
  })
  const qa = createFinding({ participantId: 'P01', severity: 'p1', category: 'usability', title: 'QA only', provenance: 'qa_dry_run' })
  const minor = createFinding({ participantId: 'P01', severity: 'p3', category: 'usability', title: 'Minor', brandId: 'brand-a', provenance: 'human' })
  const impact = explainPilotGates(evaluatePilotCohort([summary], [], undefined, undefined, [], [human, qa, minor]), [human, qa, minor])
  assert.equal(impact.humanCritical[0].findingId, human.id)
  assert.equal(impact.humanCritical[0].participantId, 'P01')
  assert.equal(impact.humanCritical[0].brandId, 'brand-a')
  assert.equal(impact.humanCritical[0].severity, 'p1')
  assert.equal(impact.humanCritical[0].gate, 'safety')
  assert.equal(impact.reviewOnly.some(item => item.findingId === minor.id && item.severity === 'p3'), true)
  assert.equal(impact.humanCritical.some(item => item.findingId === qa.id), false)
  assert.equal(impact.reviewOnly.some(item => item.findingId === qa.id), false)
  assert.equal(impact.excludedQa, 1)
  assert.equal(impact.hostingBlockers.includes('human-p0-p1'), true)
  const clean = finishSession(recordTaskResult(selectTask(createSession('P01 · Owner / reviewer · EN', start, 'P01', {
    provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId: 'brand-a',
  }), 'shortlist', start), 'shortlist', { assistance: 'unaided', issue: 'none' }, start), start)
  const p3Only = explainPilotGates(evaluatePilotCohort([summarizeSession(clean, start)], [], undefined, undefined, [], [minor]), [minor])
  assert.equal(p3Only.humanCritical.length, 0)
  assert.equal(p3Only.hostingBlockers.includes('human-p0-p1'), false)
  assert.equal(p3Only.nonBlockingFindings, 1)
})

test('viewing, a failed retest, and a passed same-brand retest show distinct outcomes', () => {
  function attempt(id, iso, brandId = 'brand-a', issue = 'none') {
    const start = new Date(iso)
    const admitted = admitHumanSlot('P01', {
      brandId, playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
    })
    let session = selectTask(createSession('P01 · Owner / reviewer · EN', start, 'P01', {
      provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId,
    }), 'shortlist', start)
    session = recordTaskResult({ ...session, id }, 'shortlist', { assistance: 'unaided', issue }, start)
    session = finishSession(session, start)
    return { session, summary: summarizeSession(session, start) }
  }
  const first = attempt('attempt-first', '2026-12-18T09:00:00Z', 'brand-a', 'p1')
  const failedAttempt = attempt('attempt-fail', '2026-12-18T10:00:00Z')
  const passedAttempt = attempt('attempt-pass', '2026-12-18T10:30:00Z')
  let findings = [createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'usability', severity: 'p1', title: 'Human block',
    sourceAttemptId: first.summary.id, sourceAttemptAt: first.summary.endedAt,
    brandId: 'brand-a', playbookId: 'services', provenance: 'human',
  }, new Date('2026-12-18T09:30:00Z'))]
  const findingId = findings[0].id
  const viewed = { [findingId]: '2026-12-18T09:35:00Z' }
  const attempts = [
    { summary: first.summary, sources: { local: true, imported: false } },
    { summary: failedAttempt.summary, sources: { local: true, imported: false } },
    { summary: passedAttempt.summary, sources: { local: true, imported: false } },
  ]
  const viewedOutcome = explainPilotOutcomes(findings, viewed, attempts)
  assert.equal(viewedOutcome.find(item => item.findingId === findingId).kind, 'viewed')
  assert.equal(viewedOutcome.find(item => item.findingId === findingId).brandId, 'brand-a')
  findings = markFindingFixed(findings, findingId, 'First fix.', new Date('2026-12-18T09:50:00Z')).findings
  findings = recordFindingRetest(findings, findingId, {
    attemptId: failedAttempt.summary.id, passed: false, note: 'Still broken.',
  }, new Date('2026-12-18T10:05:00Z')).findings
  const failedOutcome = explainPilotOutcomes(findings, viewed, attempts)
  assert.equal(failedOutcome.find(item => item.findingId === findingId).kind, 'failed')
  assert.equal(failedOutcome.find(item => item.findingId === findingId).attemptId, failedAttempt.summary.id)
  findings = markFindingFixed(findings, findingId, 'Second fix.', new Date('2026-12-18T10:20:00Z')).findings
  findings = recordFindingRetest(findings, findingId, {
    attemptId: passedAttempt.summary.id, passed: true, note: 'Fixed.',
  }, new Date('2026-12-18T10:35:00Z')).findings
  const passedOutcome = explainPilotOutcomes(findings, viewed, attempts)
  assert.equal(passedOutcome.find(item => item.findingId === findingId).kind, 'passed')
  assert.equal(passedOutcome.find(item => item.findingId === findingId).brandId, 'brand-a')
  assert.equal(passedOutcome.find(item => item.findingId === findingId).attemptId, passedAttempt.summary.id)
  assert.equal(passedOutcome.find(item => item.findingId === findingId).severity, 'p1')

  const qaFinding = createFinding({
    participantId: 'P01', category: 'usability', severity: 'p1', title: 'QA only', provenance: 'qa_dry_run',
  }, new Date('2026-12-18T09:10:00Z'))
  let qaFindings = markFindingFixed([qaFinding], qaFinding.id, 'QA fix.', new Date('2026-12-18T09:20:00Z')).findings
  qaFindings = recordFindingRetest(qaFindings, qaFinding.id, {
    attemptId: passedAttempt.summary.id, passed: true, note: 'QA pass.',
  }, new Date('2026-12-18T10:36:00Z')).findings
  const qaOutcome = explainPilotOutcomes(qaFindings, {}, attempts).find(item => item.findingId === qaFinding.id)
  assert.equal(qaOutcome.kind, 'excluded')
  assert.equal(explainPilotOutcomes(qaFindings, {}, attempts).some(item => item.findingId === qaFinding.id && item.kind === 'passed'), false)
  assert.equal(retestDecisionChanges(
    createDecisionRecord({ decision: 'iterate_simulation', rationale: 'Keep simulation.' }, new Date('2026-12-18T09:45:00Z')),
    qaFindings,
  ).some(change => change.findingId === qaFinding.id), false)

  const p3 = createFinding({
    participantId: 'P01', category: 'usability', severity: 'p3', title: 'Minor', brandId: 'brand-a', provenance: 'human',
  }, new Date('2026-12-18T09:12:00Z'))
  let p3Findings = markFindingFixed([p3], p3.id, 'Minor fix.', new Date('2026-12-18T09:22:00Z')).findings
  p3Findings = recordFindingRetest(p3Findings, p3.id, {
    attemptId: passedAttempt.summary.id, passed: true, note: 'Minor pass.',
  }, new Date('2026-12-18T10:37:00Z')).findings
  const p3Outcome = explainPilotOutcomes(p3Findings, {}, attempts).find(item => item.findingId === p3.id)
  assert.equal(p3Outcome.kind, 'excluded')

  const decision = createDecisionRecord({ decision: 'iterate_simulation', rationale: 'Keep simulation.' }, new Date('2026-12-18T10:00:00Z'))
  const retestChanges = retestDecisionChanges(decision, findings)
  const retestChange = retestChanges.find(change => change.findingId === findingId)
  assert.equal(retestChange.kind, 'retest')
  assert.equal(retestChange.participantId, 'P01')
  assert.equal(retestChange.brandId, 'brand-a')
  assert.equal(retestChange.attemptId, passedAttempt.summary.id)
  assert.equal(retestChange.passed, true)
  assert.match(formatDecisionBasisChange(retestChange, false), /Retest passed: P01 brand-a · finding .* · attempt attempt-pass/)

  const storage = new Map()
  const active = selectTask(createSession('QA', new Date('2026-12-18T12:00:00Z'), undefined, {
    provenance: 'qa_dry_run', threadId: 'thread-live', brandId: 'brand-a',
  }), 'draft', new Date('2026-12-18T12:00:00Z'))
  storage.set(sessionStorageKey('scope'), serializeSession(active))
  storage.set(sessionHistoryStorageKey('scope'), serializeSessionHistory([first.summary, failedAttempt.summary, passedAttempt.summary]))
  storage.set(pilotFindingsStorageKey('scope'), serializeFindings(findings))
  storage.set(pilotViewedStorageKey('scope'), JSON.stringify(viewed))
  storage.set(pilotDecisionStorageKey('scope'), serializeDecisionRecord(decision))
  const cue = readPilotThreadCue({ getItem: key => storage.get(key) ?? null }, 'scope', { brandId: 'brand-a', threadId: 'thread-live' })
  assert.equal(cue.impact.outcomes.find(item => item.findingId === findingId).kind, 'passed')
  assert.equal(cue.changes.some(change => change.kind === 'retest' && change.findingId === findingId && change.attemptId === passedAttempt.summary.id), true)
})
