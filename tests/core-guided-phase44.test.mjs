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

const { admitHumanSlot, createSession, finishSession, recordTaskResult, selectTask, summarizeSession } = await import('../features/live/conversation/guided/pilot-session.ts')
const { createDecisionRecord, decisionBasis } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { createFinding } = await import('../features/live/conversation/guided/pilot-findings.ts')
const { buildSlotKit } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')
const { evaluateRunOfShow, exportFingerprint } = await import('../features/live/conversation/guided/pilot-run-of-show.ts')
const { buildFacilitatorPack, importFacilitatorPack, parseFacilitatorPack } = await import('../features/live/conversation/guided/pilot-facilitator-pack.ts')
const { evaluatePilotCohort, PILOT_ROSTER, updateScorecard } = await import('../features/live/conversation/guided/pilot-cohort.ts')

function makeAttempt() {
  const start = new Date('2026-12-18T09:00:00Z')
  const admitted = admitHumanSlot('P01', {
    brandId: 'brand-a', playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
  })
  let session = selectTask(createSession(PILOT_ROSTER[0].sessionLabel, start, 'P01', {
    provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId: 'brand-a',
  }), 'sourced_answer', start)
  session = recordTaskResult({ ...session, id: 'attempt-p01' }, 'sourced_answer', { assistance: 'unaided', issue: 'none', note: 'observer note' }, start)
  session = finishSession(session, start)
  return { session, summary: summarizeSession(session, start) }
}

function makeCard(notes = 'score note') {
  return updateScorecard([], 'P01', { accuracy: 4, isolation: 4, preservation: 4, confidence: 4, notes },
    new Date('2026-12-18T09:20:00Z'), 'attempt-p01', 'brand-a')[0]
}

test('slot-kit export marker is trusted only when checksum matches the current local or imported kit', () => {
  const attempt = makeAttempt()
  const card = makeCard()
  const exportedAt = new Date('2026-12-18T10:00:00Z')
  const kit = buildSlotKit('P01', { history: [attempt.summary], scorecards: [card], session: attempt.session }, exportedAt)
  const localFingerprint = exportFingerprint('slot-kit:P01', {
    history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [],
  })
  const valid = evaluateRunOfShow({
    roster: PILOT_ROSTER,
    history: [attempt.summary],
    scorecards: [card],
    importedSlots: [],
    findings: [],
    activeSession: attempt.session,
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: kit.checksum, format: 'json', fingerprint: localFingerprint } },
  })
  const validRow = valid.codes.find(row => row.participantId === 'P01')
  assert.equal(validRow.stage, 'exported')
  assert.equal(validRow.exportMarker, 'valid')

  const changedCard = makeCard('changed score note')
  const staleRow = evaluateRunOfShow({
    roster: PILOT_ROSTER,
    history: [attempt.summary],
    scorecards: [changedCard],
    importedSlots: [],
    findings: [],
    activeSession: attempt.session,
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: kit.checksum } },
  }).codes.find(row => row.participantId === 'P01')
  assert.equal(staleRow.stage, 'scored')
  assert.equal(staleRow.nextStep, 'export')
  assert.equal(staleRow.exportMarker, 'stale')

  const importedRecord = {
    participantId: 'P01', importedAt: '2026-12-18T10:05:00.000Z', generatedAt: '2026-12-18T10:01:00.000Z',
    checksum: kit.checksum, checksums: [kit.checksum], attempts: [{ summary: attempt.summary }], scorecard: card,
  }
  const importedFingerprint = exportFingerprint('slot-kit:P01', {
    history: [], scorecards: [], importedSlots: [importedRecord], findings: [],
  })
  const importedValid = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [], scorecards: [], importedSlots: [importedRecord], findings: [],
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: kit.checksum, format: 'json', fingerprint: importedFingerprint } },
  }).codes.find(row => row.participantId === 'P01')
  assert.equal(importedValid.stage, 'imported')
  assert.equal(importedValid.exportMarker, 'valid')
  const importedStale = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [], scorecards: [], importedSlots: [importedRecord], findings: [],
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: 'aaaaaaaaaaaaaaaa', format: 'json', fingerprint: importedFingerprint } },
  }).codes.find(row => row.participantId === 'P01')
  assert.equal(importedStale.exportMarker, 'stale')
  assert.equal(importedStale.stage, 'imported')
  const packed = buildFacilitatorPack({
    scorecards: [card], importedSlots: [importedRecord], findings: [], viewed: {},
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: 'aaaaaaaaaaaaaaaa', format: 'json', fingerprint: importedFingerprint } },
  }, new Date('2026-12-18T10:10:00Z'))
  const parsed = parseFacilitatorPack(JSON.parse(JSON.stringify(packed)))
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    const importedState = importFacilitatorPack({ scorecards: [], importedSlots: [], findings: [], viewed: {} }, parsed.pack)
    const afterImport = evaluateRunOfShow({
      roster: PILOT_ROSTER,
      history: [],
      scorecards: importedState.state.scorecards,
      importedSlots: importedState.state.importedSlots,
      findings: importedState.state.findings,
      exports: importedState.state.exports ?? {},
    }).codes.find(row => row.participantId === 'P01')
    assert.equal(afterImport.exportMarker, 'stale')
    assert.notEqual(afterImport.stage, 'exported')
  }
})

test('slot-kit marker validation respects the redaction choice used at export', () => {
  const attempt = makeAttempt()
  const card = makeCard()
  const exportedAt = new Date('2026-12-18T10:00:00Z')
  const redactedKit = buildSlotKit('P01', { history: [attempt.summary], scorecards: [card], session: attempt.session }, exportedAt, { redactNotes: true })
  const redactedFingerprint = exportFingerprint('slot-kit:P01', {
    history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [],
  })
  const row = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [],
    activeSession: attempt.session,
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: redactedKit.checksum, format: 'json', fingerprint: redactedFingerprint, redacted: true } },
  }).codes.find(item => item.participantId === 'P01')
  assert.equal(row.exportMarker, 'valid')
  const wrongMode = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [],
    activeSession: attempt.session,
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: redactedKit.checksum, format: 'json', fingerprint: redactedFingerprint, redacted: false } },
  }).codes.find(item => item.participantId === 'P01')
  assert.equal(wrongMode.exportMarker, 'stale')
})

test('handoff items carry local marker details and name missing codes and files', () => {
  const decision = createDecisionRecord({ decision: 'iterate_simulation', rationale: 'Keep simulation.' }, new Date('2026-12-18T10:30:00Z'))
  const handoffContext = { history: [], scorecards: [], importedSlots: [], findings: [], decision }
  const report = evaluateRunOfShow({
    roster: PILOT_ROSTER,
    history: [],
    scorecards: [],
    importedSlots: [],
    findings: [],
    decision,
    exports: {
      'decision-record': {
        at: '2026-12-18T10:31:00.000Z', checksum: 'aaaaaaaaaaaaaaaa', format: 'markdown',
        fingerprint: exportFingerprint('decision-record', handoffContext),
      },
      'facilitator-pack': {
        at: '2026-12-18T10:32:00.000Z', checksum: 'bbbbbbbbbbbbbbbb', format: 'json',
        fingerprint: exportFingerprint('facilitator-pack', handoffContext),
      },
      'evidence-report': {
        at: '2026-12-18T10:33:00.000Z', checksum: 'cccccccccccccccc', format: 'markdown',
        fingerprint: exportFingerprint('evidence-report', handoffContext),
      },
    },
  })
  const byKey = Object.fromEntries(report.handoff.map(item => [item.key, item]))
  assert.equal(byKey['facilitator-pack'].done, true)
  assert.equal(byKey['facilitator-pack'].marker.checksum, 'bbbbbbbbbbbbbbbb')
  assert.equal(byKey['facilitator-pack'].markerKind, 'facilitator-pack')
  assert.equal(byKey['evidence-report'].marker.at, '2026-12-18T10:33:00.000Z')
  assert.equal(byKey['evidence-report'].markerKind, 'evidence-report')
  assert.equal(byKey.decision.marker.checksum, 'aaaaaaaaaaaaaaaa')
  assert.deepEqual(byKey['imported-kits'].missing, ['P01', 'P02', 'P03', 'P04', 'P05'])
  assert.deepEqual(byKey.scorecards.missing, ['P01', 'P02', 'P03', 'P04', 'P05'])
})

test('handoff freshness marks changed evidence and an outdated decision stale until refreshed', () => {
  const attempt = makeAttempt()
  const card = makeCard()
  const emptyFindings = []
  const decision = createDecisionRecord({
    decision: 'iterate_simulation',
    rationale: 'Keep simulation.',
    basis: decisionBasis(evaluatePilotCohort([attempt.summary], [card]), []),
  }, new Date('2026-12-18T10:00:00Z'))
  const context = {
    history: [attempt.summary],
    scorecards: [card],
    importedSlots: [],
    findings: emptyFindings,
    decision,
  }
  const exports = {
    'decision-record': {
      at: '2026-12-18T10:01:00.000Z', checksum: 'aaaaaaaaaaaaaaaa', format: 'markdown',
      fingerprint: exportFingerprint('decision-record', context),
    },
    'facilitator-pack': {
      at: '2026-12-18T10:02:00.000Z', checksum: 'bbbbbbbbbbbbbbbb', format: 'json',
      fingerprint: exportFingerprint('facilitator-pack', context),
    },
    'evidence-report': {
      at: '2026-12-18T10:03:00.000Z', checksum: 'cccccccccccccccc', format: 'markdown',
      fingerprint: exportFingerprint('evidence-report', context),
    },
  }
  const initial = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [],
    findings: emptyFindings, decision, exports,
  })
  assert.equal(initial.handoff.find(item => item.key === 'evidence-report').done, true)
  assert.equal(initial.handoff.find(item => item.key === 'facilitator-pack').done, true)
  assert.equal(initial.handoff.find(item => item.key === 'decision').done, true)

  const finding = createFinding({
    participantId: 'P01', taskId: 'sourced_answer', category: 'usability', severity: 'p1', title: 'New evidence',
    sourceAttemptId: attempt.summary.id, sourceAttemptAt: attempt.summary.endedAt,
    brandId: 'brand-a', playbookId: 'services', provenance: 'human',
  }, new Date('2026-12-18T10:10:00Z'))
  const changed = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [],
    findings: [finding], decision, exports,
  })
  const changedReport = changed.handoff.find(item => item.key === 'evidence-report')
  assert.equal(changedReport.done, false)
  assert.equal(changedReport.stale, true)
  assert.equal(changedReport.staleReason, 'evidence-changed')
  assert.equal(changedReport.marker.checksum, 'cccccccccccccccc')
  const changedPack = changed.handoff.find(item => item.key === 'facilitator-pack')
  assert.equal(changedPack.done, false)
  assert.equal(changedPack.stale, true)
  const changedDecision = changed.handoff.find(item => item.key === 'decision')
  assert.equal(changedDecision.done, false)
  assert.equal(changedDecision.stale, true)
  assert.equal(changedDecision.staleReason, 'decision-outdated')
  assert.equal(changedDecision.decisionChanges.some(change => change.kind === 'findings'), true)

  const freshDecision = createDecisionRecord({
    decision: 'iterate_simulation',
    rationale: 'Keep simulation.',
    basis: decisionBasis(evaluatePilotCohort([attempt.summary], [card], undefined, undefined, [], [finding]), [finding.updatedAt]),
  }, new Date('2026-12-18T10:20:00Z'))
  const refreshedContext = { ...context, findings: [finding], decision: freshDecision }
  const refreshedExports = {
    ...exports,
    'evidence-report': {
      ...exports['evidence-report'],
      fingerprint: exportFingerprint('evidence-report', refreshedContext),
    },
    'facilitator-pack': {
      ...exports['facilitator-pack'],
      fingerprint: exportFingerprint('facilitator-pack', refreshedContext),
    },
    'decision-record': {
      ...exports['decision-record'],
      at: '2026-12-18T10:21:00.000Z',
      fingerprint: exportFingerprint('decision-record', refreshedContext),
    },
  }
  const refreshed = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [],
    findings: [finding], decision: freshDecision, exports: refreshedExports,
  })
  assert.equal(refreshed.handoff.find(item => item.key === 'evidence-report').done, true)
  assert.equal(refreshed.handoff.find(item => item.key === 'facilitator-pack').done, true)
  assert.equal(refreshed.handoff.find(item => item.key === 'decision').done, true)
})
