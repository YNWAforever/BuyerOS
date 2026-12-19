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
  evaluatePilotCohort, evaluatePilotReadiness, evidenceSourceOf, mergeAttemptEvidence, PILOT_ROSTER,
  pilotEvidenceReportMarkdown, pilotKitReport, pilotRecommendation, pilotRunSheetMarkdown, scorecardCsv, updateScorecard,
} = await import('../features/live/conversation/guided/pilot-cohort.ts')
const {
  buildSlotKit, canonicalJson, importSlotKit, loadImportedSlots, parseSlotKit, removeImportedSlot,
  serializeImportedSlots, slotKitChecksum, slotKitFilename, slotTaskResultsForSession, SLOT_KIT_FORMAT,
} = await import('../features/live/conversation/guided/pilot-slot-kit.ts')

function makeSession(participantId, startIso, taskSeconds = {}, options = {}) {
  const participant = PILOT_ROSTER.find(item => item.id === participantId)
  const start = new Date(startIso)
  let session = createSession(participant.sessionLabel, start, participantId, {
    provenance: 'human', attestation: humanAttestation(participantId, start), brandId: ({P01:'brand-2601-0001',P02:'brand-2601-0002',P03:'brand-2601-0003',P04:'brand-2601-0004',P05:'brand-2601-0005'})[participantId],
  })
  let cursor = start.getTime()
  for (const taskId of SESSION_TASK_IDS) {
    session = selectTask(session, taskId, new Date(cursor))
    cursor += (taskSeconds[taskId] ?? 30) * 1000
    session = recordTaskResult(session, taskId, {
      assistance: options.assistance?.[taskId] ?? 'unaided',
      issue: options.issues?.[taskId] ?? 'none',
      note: options.notes?.[taskId],
    }, new Date(cursor), { autoAdvance: false })
  }
  session = finishSession(session, new Date(cursor))
  return { session, summary: summarizeSession(session, new Date(cursor)) }
}

function makeScorecard(participantId, sessionId, overrides = {}, now = new Date('2026-12-18T12:00:00Z')) {
  return updateScorecard([], participantId, {
    accuracy: 4, isolation: 4, preservation: 4, confidence: 4, ...overrides,
  }, now, sessionId)
}

function rechecksum(kit) {
  const { checksum: _checksum, ...payload } = kit
  return { ...payload, checksum: slotKitChecksum(payload) }
}

test('slot kits round-trip only coded evidence and reject tampered or mismatched files', () => {
  const now = new Date('2026-12-18T10:00:00Z')
  const p01 = makeSession('P01', '2026-12-18T09:00:00Z', {
    sourced_answer: 30, shortlist: 45, draft: 60, opportunity: 30, followup: 30, buyer_switch: 20, recovery: 20,
  }, { notes: { shortlist: 'Opened buyer evidence.' }, issues: { draft: 'p3' } })
  const p02 = makeSession('P02', '2026-12-18T09:30:00Z')
  const card = makeScorecard('P01', p01.summary.id, { notes: 'Citation matched the brief.' })
  const kit = buildSlotKit('P01', { history: [p01.summary, p02.summary], scorecards: card, session: p01.session }, now)
  assert.ok(kit)
  assert.equal(kit.format, SLOT_KIT_FORMAT)
  assert.equal(kit.mode, 'simulation')
  assert.equal(kit.providerCalls, 0)
  assert.equal(kit.emailsSent, 0)
  assert.equal(kit.participantId, 'P01')
  assert.equal(kit.attempts.length, 1)
  assert.equal(kit.attempts[0].summary.participantId, 'P01')
  assert.equal(kit.attempts[0].taskResults.length, 7)
  assert.equal(kit.attempts[0].taskResults.find(task => task.id === 'draft').issue, 'p3')
  assert.equal(kit.attempts[0].taskResults.find(task => task.id === 'shortlist').note, 'Opened buyer evidence.')
  assert.equal(kit.scorecard.sessionId, p01.summary.id)
  assert.equal(slotKitFilename('P01'), 'studio-pilot-slot-P01.json')
  assert.equal(JSON.stringify(kit).includes('P02'), false)
  assert.equal(JSON.stringify(kit).includes(p02.summary.id), false)
  assert.equal(buildSlotKit('P01', { history: [], scorecards: [], session: undefined }, now), undefined)
  assert.equal(buildSlotKit('P06', { history: [p01.summary], scorecards: [] }, now), undefined)

  const parsed = parseSlotKit(JSON.parse(JSON.stringify(kit)))
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.kit.attempts[0].summary, kit.attempts[0].summary)
  assert.deepEqual(parsed.kit.scorecard, kit.scorecard)
  assert.equal(parsed.kit.checksum, kit.checksum)
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }))

  const tampered = JSON.parse(JSON.stringify(kit))
  tampered.attempts[0].summary.durationMs += 1
  const tamperedResult = parseSlotKit(tampered)
  assert.equal(tamperedResult.ok, false)
  assert.equal(tamperedResult.code, 'checksum_mismatch')

  const wrongRoster = rechecksum({ ...kit, roster: { ...kit.roster, sessionLabel: 'P02 · Operator · 廣東話' } })
  assert.equal(parseSlotKit(wrongRoster).code, 'roster_mismatch')

  const wrongCode = rechecksum({ ...kit, participantId: 'P06', roster: { ...kit.roster, id: 'P06' } })
  assert.equal(parseSlotKit(wrongCode).code, 'roster_mismatch')

  const swappedAttempt = JSON.parse(JSON.stringify(kit))
  swappedAttempt.attempts[0].summary.participantId = 'P02'
  assert.equal(parseSlotKit(rechecksum(swappedAttempt)).code, 'invalid_attempt')

  assert.equal(parseSlotKit(rechecksum({ ...kit, attempts: [] })).code, 'no_attempts')
  assert.equal(parseSlotKit(rechecksum({ ...kit, format: 'other' })).code, 'unsupported_format')
  assert.equal(parseSlotKit(rechecksum({ ...kit, version: 2 })).code, 'unsupported_format')
  assert.equal(parseSlotKit(rechecksum({ ...kit, mode: 'live' })).code, 'invalid_fields')
  assert.equal(parseSlotKit(rechecksum({ ...kit, extra: true })).code, 'invalid_fields')
  assert.equal(parseSlotKit(rechecksum({ ...kit, scorecard: { ...kit.scorecard, accuracy: 9 } })).code, 'invalid_scorecard')
  assert.equal(parseSlotKit(rechecksum({
    ...kit, scorecard: { ...kit.scorecard, sessionId: 'missing-attempt' },
  })).code, 'invalid_scorecard')
  assert.equal(parseSlotKit('not-an-object').code, 'invalid_fields')
})

test('importing kits merges coded slots, dedupes, resolves conflicts and keeps re-run incidents', () => {
  const t0 = new Date('2026-12-18T10:00:00Z')
  const p01First = makeSession('P01', '2026-12-18T09:00:00Z', {}, {
    issues: { shortlist: 'p1' }, notes: { shortlist: 'Needed help comparing buyers.' },
  })
  const p01FirstCards = makeScorecard('P01', p01First.summary.id)
  const p01Kit = buildSlotKit('P01', { history: [p01First.summary], scorecards: p01FirstCards, session: p01First.session }, t0)
  const p02 = makeSession('P02', '2026-12-18T09:10:00Z')
  const p02Kit = buildSlotKit('P02', {
    history: [p02.summary], scorecards: makeScorecard('P02', p02.summary.id), session: p02.session,
  }, t0)
  assert.ok(p01Kit && p02Kit)

  const first = importSlotKit([], p01Kit, { history: [], scorecards: [], now: t0 })
  assert.equal(first.outcome, 'added')
  assert.equal(first.records.length, 1)
  const duplicate = importSlotKit(first.records, p01Kit, { history: [], scorecards: [], now: t0 })
  assert.equal(duplicate.outcome, 'unchanged')
  assert.equal(duplicate.records.length, 1)
  const second = importSlotKit(first.records, p02Kit, { history: [], scorecards: [], now: t0 })
  assert.equal(second.outcome, 'added')
  assert.deepEqual(second.records.map(record => record.participantId), ['P01', 'P02'])

  const merged = evaluatePilotCohort([], [], undefined, PILOT_ROSTER, second.records)
  assert.equal(merged.run, 2)
  assert.equal(merged.importedSlots, 2)
  assert.equal(merged.criticalIssues, 1)
  assert.equal(merged.status, 'blocked')
  assert.equal(merged.rows[0].attempts, 1)
  assert.equal(merged.rows[0].localAttempts, 0)
  assert.equal(merged.rows[0].importedAttempts, 1)
  assert.equal(merged.rows[0].imported.checksum, p01Kit.checksum)
  assert.equal(evidenceSourceOf(merged.rows[0]), 'imported')
  assert.equal(evidenceSourceOf(merged.rows[2]), 'none')
  assert.equal(pilotRecommendation(merged).key, 'blocked')

  // Same-workspace re-run export includes both attempts and keeps the earlier P1 incident.
  const p01Rerun = makeSession('P01', '2026-12-18T11:00:00Z')
  const p01RerunCards = makeScorecard('P01', p01Rerun.summary.id, {}, new Date('2026-12-18T12:00:00Z'))
  const rerunKit = buildSlotKit('P01', {
    history: [p01Rerun.summary, p01First.summary], scorecards: p01RerunCards, session: p01Rerun.session,
  }, new Date('2026-12-18T12:05:00Z'))
  assert.equal(rerunKit.attempts.length, 2)
  const updated = importSlotKit(second.records, rerunKit, { history: [], scorecards: [], now: new Date('2026-12-18T12:06:00Z') })
  assert.equal(updated.outcome, 'updated')
  assert.equal(updated.attempts, 2)
  const afterRerun = evaluatePilotCohort([], [], undefined, PILOT_ROSTER, updated.records)
  assert.equal(afterRerun.rows[0].attempts, 2)
  assert.equal(afterRerun.criticalIssues, 1)
  assert.equal(afterRerun.priorCriticalIssues, 1)
  assert.equal(afterRerun.status, 'blocked')
  assert.equal(afterRerun.rows[0].summary.id, p01Rerun.summary.id)
  assert.equal(afterRerun.rows[0].scorecard.sessionId, p01Rerun.summary.id)

  // Importing a clean kit that only contains the newer attempt still must not drop the imported P1 attempt.
  const cleanOnlyKit = buildSlotKit('P01', {
    history: [p01Rerun.summary], scorecards: p01RerunCards, session: p01Rerun.session,
  }, new Date('2026-12-18T12:10:00Z'))
  const unioned = importSlotKit(updated.records, cleanOnlyKit, { history: [], scorecards: [], now: new Date('2026-12-18T12:11:00Z') })
  assert.equal(unioned.outcome, 'updated')
  assert.equal(unioned.records[0].attempts.length, 2)
  const unionedEval = evaluatePilotCohort([], [], undefined, PILOT_ROSTER, unioned.records)
  assert.equal(unionedEval.criticalIssues, 1)
  assert.equal(unionedEval.status, 'blocked')
  assert.equal(unionedEval.rows[0].priorCriticalIssues, 1)

  // A newer export that omits the scorecard keeps the existing rating for the latest attempt.
  const unscoredKit = buildSlotKit('P01', {
    history: [p01Rerun.summary, p01First.summary], scorecards: [], session: p01Rerun.session,
  }, new Date('2026-12-18T12:12:00Z'))
  assert.equal(unscoredKit.scorecard, null)
  const unscored = importSlotKit(updated.records, unscoredKit, { history: [], scorecards: [], now: new Date('2026-12-18T12:13:00Z') })
  assert.equal(unscored.outcome, 'updated')
  assert.equal(unscored.records[0].scorecard.sessionId, p01Rerun.summary.id)
  assert.equal(unscored.records[0].scorecard.accuracy, 4)
  const unscoredEval = evaluatePilotCohort([], [], undefined, PILOT_ROSTER, unscored.records)
  assert.equal(unscoredEval.scorecardsComplete, 2)
  assert.equal(unscoredEval.rows[0].scorecard.accuracy, 4)

  // A newer export with a corrected scorecard replaces the imported scorecard for the latest attempt.
  const correctedCardKit = buildSlotKit('P01', {
    history: [p01Rerun.summary, p01First.summary],
    scorecards: makeScorecard('P01', p01Rerun.summary.id, { accuracy: 5, notes: 'Updated after review' }),
    session: p01Rerun.session,
  }, new Date('2026-12-18T12:20:00Z'))
  const corrected = importSlotKit(updated.records, correctedCardKit, { history: [], scorecards: [], now: new Date('2026-12-18T12:21:00Z') })
  assert.equal(corrected.outcome, 'updated')
  assert.equal(corrected.records[0].scorecard.accuracy, 5)
  assert.equal(corrected.records[0].scorecard.notes, 'Updated after review')
  assert.equal(corrected.records[0].attempts.length, 2)
  const correctedEval = evaluatePilotCohort([], [], undefined, PILOT_ROSTER, corrected.records)
  assert.equal(correctedEval.rows[0].scorecard.accuracy, 5)
  // An older export arriving later must not overwrite a newer scorecard.
  const olderCardKit = buildSlotKit('P01', {
    history: [p01Rerun.summary, p01First.summary],
    scorecards: makeScorecard('P01', p01Rerun.summary.id, { accuracy: 1, notes: 'Older rating' }),
    session: p01Rerun.session,
  }, new Date('2026-12-18T12:07:00Z'))
  const keptNewer = importSlotKit(corrected.records, olderCardKit, { history: [], scorecards: [], now: new Date('2026-12-18T12:24:00Z') })
  assert.equal(keptNewer.outcome, 'updated')
  assert.equal(keptNewer.records[0].scorecard.accuracy, 5)
  assert.equal(keptNewer.records[0].attempts.length, 2)

  // Local identical attempt dedupes; conflicting local data or local scorecard is rejected.
  const localSame = importSlotKit([], p01Kit, { history: [p01First.summary], scorecards: p01FirstCards, now: t0 })
  assert.equal(localSame.outcome, 'added')
  const deduped = evaluatePilotCohort([p01First.summary], p01FirstCards, undefined, PILOT_ROSTER, localSame.records)
  assert.equal(deduped.rows[0].attempts, 1)
  assert.equal(deduped.rows[0].localAttempts, 1)
  assert.equal(deduped.rows[0].importedAttempts, 1)
  assert.equal(evidenceSourceOf(deduped.rows[0]), 'mixed')
  const localConflict = importSlotKit([], p01Kit, {
    history: [{ ...p01First.summary, durationMs: p01First.summary.durationMs + 1000 }], scorecards: [], now: t0,
  })
  assert.equal(localConflict.outcome, 'conflict')
  assert.equal(localConflict.code, 'local_conflict')
  const localCardConflict = importSlotKit([], p01Kit, {
    history: [p01First.summary],
    scorecards: makeScorecard('P01', p01First.summary.id, { accuracy: 1 }), now: t0,
  })
  assert.equal(localCardConflict.outcome, 'conflict')
  assert.equal(localCardConflict.code, 'scorecard_conflict')

  // Storage sanitizes, round-trips and removes only the requested slot.
  const serialized = serializeImportedSlots(updated.records)
  const reloaded = loadImportedSlots(serialized)
  assert.deepEqual(reloaded.map(record => record.participantId), ['P01', 'P02'])
  assert.deepEqual(reloaded[0].attempts.map(attempt => attempt.summary.id), updated.records[0].attempts.map(attempt => attempt.summary.id))
  assert.equal(loadImportedSlots('not-json').length, 0)
  assert.deepEqual(removeImportedSlot(reloaded, 'P01').map(record => record.participantId), ['P02'])

  const evidence = mergeAttemptEvidence([], reloaded)
  assert.equal(evidence.length, 3)
  assert.equal(evidence.every(attempt => attempt.sources.imported), true)
  const localTasks = slotTaskResultsForSession(p01Rerun.session)
  assert.equal(localTasks[p01Rerun.summary.id].length, 7)
})

test('evidence reports, scorecard CSV and pilot kit expose provenance and recommendations', () => {
  const now = new Date('2026-12-18T13:00:00Z')
  const empty = evaluatePilotCohort([], [], undefined, PILOT_ROSTER, [])
  assert.equal(empty.importedSlots, 0)
  assert.equal(pilotRecommendation(empty).key, 'not_started')
  const emptyCsv = scorecardCsv(empty)
  const emptyLines = emptyCsv.trim().split('\r\n')
  assert.equal(emptyLines.length, 6)
  assert.ok(emptyLines[0].includes('status,evidence_source,attempts'))
  assert.ok(emptyLines[1].includes(',not_started,none,0,'))

  const p01 = makeSession('P01', '2026-12-18T09:00:00Z', {}, {
    issues: { shortlist: 'p1' }, notes: { shortlist: 'Needed help comparing buyers.' },
  })
  const p01Kit = buildSlotKit('P01', {
    history: [p01.summary], scorecards: makeScorecard('P01', p01.summary.id, { notes: 'Buyer ranking needed a hint.' }),
    session: p01.session,
  }, now)
  const added = importSlotKit([], p01Kit, { history: [], scorecards: [], now })
  const cohort = evaluatePilotCohort([], [], undefined, PILOT_ROSTER, added.records)
  assert.equal(pilotRecommendation(cohort).key, 'blocked')
  assert.equal(pilotRecommendation(evaluatePilotCohort([], [], undefined, PILOT_ROSTER, [])).key, 'not_started')
  const clean = makeSession('P01', '2026-12-18T14:00:00Z')
  const cleanEval = evaluatePilotCohort([clean.summary], [], undefined, PILOT_ROSTER, [])
  assert.equal(pilotRecommendation(cleanEval).key, 'continue')
  assert.equal(pilotRecommendation({ ...cleanEval, gates: cleanEval.gates.map(gate => ({ ...gate, passed: true })) }).key, 'ready')

  const report = pilotEvidenceReportMarkdown(cohort, [], added.records, now)
  assert.match(report, /# BuyerOS — Five-person pilot evidence report/)
  assert.match(report, /Mode: Simulation only · 0 model calls · 0 emails sent/)
  assert.match(report, /Recommendation: \*\*Pause and fix P0\/P1\*\*/)
  assert.match(report, /Imported slot kits: 1/)
  assert.match(report, new RegExp(p01Kit.checksum))
  assert.match(report, /Needed help comparing buyers\./)
  assert.match(report, /\*\*P1\*\* · P01 · Shortlist buyers/)
  assert.match(report, /Buyer ranking needed a hint\./)
  assert.match(report, /not cryptographic signatures/)
  assert.match(report, /Unlabeled dry runs are excluded/)
  assert.match(report, /P01 \| Owner \/ reviewer \| en \| services \| completed \| imported \| 1/)

  const kitReport = pilotKitReport(cohort, [], now, added.records)
  assert.equal(kitReport.recommendation.key, 'blocked')
  assert.equal(kitReport.evidence.importedSlots, 1)
  assert.equal(kitReport.participants[0].source, 'imported')
  assert.equal(kitReport.participants[0].imported.checksum, p01Kit.checksum)
  assert.equal(kitReport.evidence.imported[0].checksum, p01Kit.checksum)

  const readiness = evaluatePilotReadiness(cohort, { mode: 'simulation', importedCount: 1 })
  assert.equal(readiness.ready, true)
  assert.equal(readiness.checks.every(check => check.ok), true)
  const live = evaluatePilotReadiness(cohort, { mode: 'live' })
  assert.equal(live.ready, false)
  assert.equal(live.checks.find(check => check.key === 'simulation').ok, false)
  const active = evaluatePilotReadiness(cohort, {
    mode: 'simulation',
    activeSession: { id: 'active', label: 'P01', participantId: 'P01', startedAt: now.toISOString(), tasks: [] },
  })
  assert.equal(active.ready, false)
  assert.equal(active.checks.find(check => check.key === 'no_active_session').ok, false)

  const sheet = pilotRunSheetMarkdown(cohort, { mode: 'simulation', now })
  assert.match(sheet, /# BuyerOS — Five-person pilot run sheet/)
  assert.match(sheet, /-Mode Seed -Offline/)
  assert.match(sheet, /-SeedAction Cleanup/)
  assert.match(sheet, /Simulation only/)
  assert.match(sheet, /P05/)
  assert.match(sheet, /Imported slot kits/)
  assert.match(sheet, /P01 \| Finished \| imported \| 1/)
  assert.doesNotMatch(sheet, /providerCalls":\s*[1-9]/)
})
