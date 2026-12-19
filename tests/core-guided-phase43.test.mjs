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
const { createFinding, markFindingFixed, recordFindingRetest } = await import('../features/live/conversation/guided/pilot-findings.ts')
const { createDecisionRecord } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { buildSlotKit } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')
const {
  evaluateRunOfShow, exportFingerprint, loadPilotExports, mergePilotExports, pilotExportsStorageKey, sanitizePilotExports, serializePilotExports,
} = await import('../features/live/conversation/guided/pilot-run-of-show.ts')
const { PILOT_ROSTER, updateScorecard } = await import('../features/live/conversation/guided/pilot-cohort.ts')

function humanAttempt(id, stamp, brandId = 'brand-a', issue = 'none') {
  const start = new Date(stamp)
  const admitted = admitHumanSlot('P01', {
    brandId, playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
  })
  let session = createSession(PILOT_ROSTER[0].sessionLabel, start, 'P01', {
    provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId,
  })
  session = { ...session, id }
  session = selectTask(session, 'sourced_answer', start)
  session = recordTaskResult(session, 'sourced_answer', { assistance: 'unaided', issue }, start)
  session = finishSession(session, start)
  return { session, summary: summarizeSession(session, start) }
}

function fullCard(participantId, sessionId, brandId = 'brand-a') {
  return updateScorecard([], participantId, { accuracy: 4, isolation: 4, preservation: 4, confidence: 4 },
    new Date('2026-12-18T10:15:00Z'), sessionId, brandId)[0]
}

function importedRecord(participantId, card) {
  return {
    participantId,
    importedAt: '2026-12-18T10:20:00.000Z',
    generatedAt: '2026-12-18T10:18:00.000Z',
    checksum: 'aaaaaaaaaaaaaaaa',
    checksums: ['aaaaaaaaaaaaaaaa'],
    attempts: [],
    scorecard: card,
  }
}

test('per-code run-of-show names the next incomplete step from real state', () => {
  const empty = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [], scorecards: [], importedSlots: [], findings: [], exports: {},
  })
  assert.equal(empty.codes.find(row => row.participantId === 'P01').stage, 'not-started')
  assert.equal(empty.codes.find(row => row.participantId === 'P01').nextStep, 'start')

  const attempt = humanAttempt('attempt-p01', '2026-12-18T09:00:00Z')
  const active = { ...attempt.session, endedAt: undefined, tasks: attempt.session.tasks.map(task => ({ ...task, status: task.status === 'done' ? 'done' : 'pending' })) }
  const activeReport = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [], scorecards: [], importedSlots: [], findings: [], activeSession: active, exports: {},
  })
  assert.equal(activeReport.codes.find(row => row.participantId === 'P01').stage, 'active')
  assert.equal(activeReport.codes.find(row => row.participantId === 'P01').nextStep, 'finish')

  const finished = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [], importedSlots: [], findings: [], exports: {},
  })
  assert.equal(finished.codes.find(row => row.participantId === 'P01').stage, 'finished')
  assert.equal(finished.codes.find(row => row.participantId === 'P01').nextStep, 'score')

  const partialCard = updateScorecard([], 'P01', { accuracy: 4, isolation: 4 }, new Date('2026-12-18T10:00:00Z'), attempt.session.id, 'brand-a')[0]
  const partial = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [partialCard], importedSlots: [], findings: [], exports: {},
  })
  assert.equal(partial.codes.find(row => row.participantId === 'P01').stage, 'finished')
  assert.equal(partial.codes.find(row => row.participantId === 'P01').nextStep, 'score')

  const card = fullCard('P01', attempt.session.id)
  const scored = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [], exports: {},
  })
  assert.equal(scored.codes.find(row => row.participantId === 'P01').stage, 'scored')
  assert.equal(scored.codes.find(row => row.participantId === 'P01').nextStep, 'export')

  const staleMarker = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [],
    exports: { 'slot-kit:P01': { at: '2026-12-18T08:00:00.000Z', checksum: 'aaaaaaaaaaaaaaaa' } },
  })
  assert.equal(staleMarker.codes.find(row => row.participantId === 'P01').nextStep, 'export')
  assert.equal(staleMarker.codes.find(row => row.participantId === 'P01').exportMarker, 'stale')

  const exportedAt = new Date('2026-12-18T10:30:00Z')
  const kit = buildSlotKit('P01', { history: [attempt.summary], scorecards: [card] }, exportedAt)
  const slotFingerprint = exportFingerprint('slot-kit:P01', {
    history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [],
  })
  const exported = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [card], importedSlots: [], findings: [],
    exports: { 'slot-kit:P01': { at: exportedAt.toISOString(), checksum: kit.checksum, format: 'json', fingerprint: slotFingerprint } },
  })
  assert.equal(exported.codes.find(row => row.participantId === 'P01').stage, 'exported')
  assert.equal(exported.codes.find(row => row.participantId === 'P01').nextStep, 'done')
  assert.equal(exported.codes.find(row => row.participantId === 'P01').exportMarker, 'valid')

  const imported = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [], scorecards: [], importedSlots: [importedRecord('P01', card)], findings: [], exports: {},
  })
  assert.equal(imported.codes.find(row => row.participantId === 'P01').stage, 'imported')
  assert.equal(imported.codes.find(row => row.participantId === 'P01').nextStep, 'done')
})

test('handoff checklist names missing codes and files, and QA findings do not block triage', () => {
  const empty = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [], scorecards: [], importedSlots: [], findings: [], exports: {},
  })
  const emptyHandoff = Object.fromEntries(empty.handoff.map(item => [item.key, item]))
  assert.equal(emptyHandoff['imported-kits'].done, false)
  assert.deepEqual(emptyHandoff['imported-kits'].missing, ['P01', 'P02', 'P03', 'P04', 'P05'])
  assert.equal(emptyHandoff.scorecards.done, false)
  assert.equal(emptyHandoff.findings.done, true)
  assert.equal(emptyHandoff.decision.done, false)
  assert.deepEqual(emptyHandoff['facilitator-pack'].missing, ['studio-pilot-facilitator-pack.json'])
  assert.deepEqual(emptyHandoff['evidence-report'].missing, ['studio-pilot-evidence-report.md'])

  const attempt = humanAttempt('attempt-p01', '2026-12-18T09:00:00Z', 'brand-a', 'p1')
  const humanFinding = createFinding({
    participantId: 'P01', taskId: 'sourced_answer', category: 'usability', severity: 'p1', title: 'Blocked',
    sourceAttemptId: attempt.summary.id, sourceAttemptAt: attempt.summary.endedAt,
    brandId: 'brand-a', playbookId: 'services', provenance: 'human',
  }, new Date('2026-12-18T09:30:00Z'))
  const qaFinding = createFinding({
    participantId: 'P02', category: 'citation', severity: 'p1', title: 'QA only', provenance: 'qa_dry_run',
  }, new Date('2026-12-18T09:35:00Z'))
  const withHuman = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [], importedSlots: [], findings: [humanFinding, qaFinding], exports: {},
  })
  const humanItem = withHuman.handoff.find(item => item.key === 'findings')
  assert.equal(humanItem.done, false)
  assert.deepEqual(humanItem.missing, ['P01'])
  const fixed = markFindingFixed([humanFinding], humanFinding.id, 'Fixed.', new Date('2026-12-18T10:00:00Z')).findings
  const passed = recordFindingRetest(fixed, humanFinding.id, { attemptId: 'attempt-pass', passed: true }, new Date('2026-12-18T10:05:00Z')).findings
  const withPassed = evaluateRunOfShow({
    roster: PILOT_ROSTER, history: [attempt.summary], scorecards: [], importedSlots: [], findings: [passed[0], qaFinding], exports: {},
  })
  assert.equal(withPassed.handoff.find(item => item.key === 'findings').done, false)
  assert.equal(withPassed.handoff.find(item => item.key === 'findings').missing.includes('P02'), false)

  const completeCards = PILOT_ROSTER.map(participant => fullCard(participant.id, undefined))
  const completeSlots = PILOT_ROSTER.map((participant, index) => importedRecord(participant.id, completeCards[index]))
  const completeDecision = createDecisionRecord({ decision: 'iterate_simulation', rationale: 'Keep simulation.' }, new Date('2026-12-18T10:30:00Z'))
  const completeFingerprintContext = {
    history: [], scorecards: completeCards, importedSlots: completeSlots, findings: [], decision: completeDecision,
  }
  const complete = evaluateRunOfShow({
    roster: PILOT_ROSTER,
    history: [],
    scorecards: completeCards,
    importedSlots: completeSlots,
    findings: [],
    decision: completeDecision,
    exports: {
      'facilitator-pack': {
        at: '2026-12-18T10:40:00.000Z', checksum: 'aaaaaaaaaaaaaaaa', format: 'json',
        fingerprint: exportFingerprint('facilitator-pack', completeFingerprintContext),
      },
      'evidence-report': {
        at: '2026-12-18T10:41:00.000Z', checksum: 'bbbbbbbbbbbbbbbb', format: 'markdown',
        fingerprint: exportFingerprint('evidence-report', completeFingerprintContext),
      },
    },
  })
  assert.equal(complete.handoff.every(item => item.done), true)
})

test('export markers sanitize, persist, and merge conservatively', () => {
  const raw = {
    'slot-kit:P01': { at: '2026-12-18T09:20:00Z', checksum: 'aaaaaaaaaaaaaaaa' },
    'facilitator-pack': { at: '2026-12-18T10:40:00Z', checksum: 'bad' },
    'unknown-kind': { at: '2026-12-18T10:00:00Z', checksum: 'aaaaaaaaaaaaaaaa' },
  }
  const clean = sanitizePilotExports(raw)
  assert.deepEqual(Object.keys(clean), ['slot-kit:P01'])
  assert.equal(clean['slot-kit:P01'].at, '2026-12-18T09:20:00.000Z')
  assert.deepEqual(loadPilotExports(serializePilotExports(clean)), clean)
  assert.equal(pilotExportsStorageKey('scope'), 'scope:pilot-exports')
  const merged = mergePilotExports(clean, {
    'slot-kit:P01': { at: '2026-12-18T10:00:00.000Z', checksum: 'bbbbbbbbbbbbbbbb' },
    'evidence-report': { at: '2026-12-18T10:30:00.000Z', checksum: 'cccccccccccccccc' },
  })
  assert.equal(merged['slot-kit:P01'].checksum, 'aaaaaaaaaaaaaaaa')
  assert.equal(merged['evidence-report'].checksum, 'cccccccccccccccc')
})
