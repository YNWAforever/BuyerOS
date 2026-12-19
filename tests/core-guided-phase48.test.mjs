import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('.') && !/\.[a-z]+$/.test(name)) return next(`${name}.ts`, context)
    return next(name, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context)
    return {
      format: 'module', shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    }
  },
})

const folder = '../features/live/conversation/guided/'
const sessions = await import(folder + 'pilot-session.ts')
const cohort = await import(folder + 'pilot-cohort.ts')
const decisions = await import(folder + 'pilot-decision.ts')
const { evaluateRunOfShow, exportFingerprint } = await import(folder + 'pilot-run-of-show.ts')
const { readPilotThreadCue } = await import(folder + 'pilot-thread-cue.ts')
const { createFinding } = await import(folder + 'pilot-findings.ts')
const { buildFacilitatorPack, parseFacilitatorPack } = await import(folder + 'pilot-facilitator-pack.ts')
const { preparePackReview, choosePackRecord, commitPackReview, restorePackReview } = await import(folder + 'pilot-pack-storage.ts')
const { previewPackImpact, stalePilotExports } = await import(folder + 'pilot-merge-impact.ts')
const start = new Date('2026-12-18T10:00:00Z')
const stamp = new Date(+start + 600000)

function simulatedAttempt(person) {
  const brandId = `qa-only-${person.id}`
  const admission = sessions.admitHumanSlot(person.id, {
    brandId, playbookId: person.playbook, offline: true, present: true, consent: true,
  }, undefined, start)
  let record = sessions.createSession(person.sessionLabel, start, person.id, {
    provenance: 'human', brandId, attestation: admission.attestation,
  })
  for (const [index, task] of sessions.SESSION_TASK_IDS.entries()) {
    record = sessions.selectTask(record, task, new Date(+start + index * 15000))
    record = sessions.recordTaskResult(record, task, { assistance: 'unaided', issue: 'none' }, new Date(+start + (index + 1) * 15000))
  }
  return sessions.summarizeSession(sessions.finishSession(record, new Date(+start + 120000)))
}

function fixture() {
  const history = cohort.PILOT_ROSTER.map(simulatedAttempt)
  const scorecards = history.map(item => ({
    participantId: item.participantId, sessionId: item.id, brandId: item.brandId,
    accuracy: 4, isolation: 4, preservation: 4, confidence: 4, updatedAt: stamp.toISOString(),
  }))
  const initial = cohort.evaluatePilotCohort(history, scorecards)
  const decision = decisions.createDecisionRecord({
    decision: 'iterate_simulation', rationale: 'private QA rationale', basis: decisions.decisionBasis(initial, []),
  }, stamp)
  const state = { history, scorecards, decision, importedSlots: [], findings: [], viewed: {}, exports: {} }
  const data = new Map([
    ['qa:pilot-session-history', sessions.serializeSessionHistory(history)],
    ['qa:pilot-scorecards', cohort.serializeScorecards(scorecards)],
    ['qa:pilot-decision', decisions.serializeDecisionRecord(decision)],
    ['drafts', 'untouched drafts'], ['opportunities', 'untouched opportunities'],
  ])
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  }
  return { state, storage }
}

function handoff(state) {
  return evaluateRunOfShow({ roster: cohort.PILOT_ROSTER, ...state }).handoff.find(item => item.key === 'decision')
}

test('ratings 4.0 to 3.8 requires decision review even with identical counts and timestamps', () => {
  const { state, storage } = fixture()
  assert.equal(handoff(state).done, true)
  state.scorecards[0].accuracy = 3
  storage.setItem('qa:pilot-scorecards', cohort.serializeScorecards(state.scorecards))
  const evaluation = cohort.evaluatePilotCohort(state.history, state.scorecards)
  assert.equal(evaluation.averages.accuracy, 3.8)
  assert.equal(decisions.canRecordDecision('proceed_hosted', evaluation), false)
  const item = handoff(state)
  assert.equal(item.done, false)
  assert.equal(item.staleReason, 'decision-outdated')
  const cue = readPilotThreadCue(storage, 'qa', { threadId: 'test', brandId: 'qa-only-P01' })
  assert.deepEqual(cue.changes, item.decisionChanges)
  assert.ok(cue.changes.some(change => change.gate === 'ratings' && change.to === 'fail'))
  assert.ok(cue.changes.some(change => change.participantId === 'P01' && change.criterion === 'accuracy'))
  const review = decisions.assessPilotDecision(state.decision, evaluation, [])
  assert.equal(review.status, 'review')
  const options = { decision: state.decision, redactNotes: true }
  const kit = cohort.pilotKitReport(evaluation, state.history, stamp, [], [], options)
  assert.equal(kit.decisionReview.status, review.status)
  for (const report of [
    cohort.pilotEvidenceReportMarkdown(evaluation, state.history, [], stamp, {}, undefined, [], options),
    cohort.pilotRunSheetMarkdown(evaluation, options),
    decisions.pilotDecisionMarkdown(state.decision, true, review),
  ]) {
    assert.match(report, /Review required/)
    assert.match(report, /Ratings.*Pass → Fail/)
    assert.doesNotMatch(report, /private QA rationale/)
  }
})

test('preview, reviewed merge, storage reload and one-use restore agree on the same evidence', () => {
  const { storage, state } = fixture()
  const formats = { 'facilitator-pack': 'json', 'evidence-report': 'markdown', 'decision-record': 'markdown' }
  for (const [kind, format] of Object.entries(formats)) {
    state.exports[kind] = { at: stamp.toISOString(), checksum: 'abcdef0123456789', format, fingerprint: exportFingerprint(kind, state) }
  }
  storage.setItem('qa:pilot-exports', JSON.stringify(state.exports))
  const pack = buildFacilitatorPack({ ...state, decision: undefined, scorecards: [{ ...state.scorecards[0], accuracy: 3 }] })
  const before = storage.getItem('qa:pilot-decision')
  const parsed = parseFacilitatorPack(JSON.parse(JSON.stringify(buildFacilitatorPack(state))))
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.pack.decision.basis.ratings, state.decision.basis.ratings)
  const pending = preparePackReview(storage, 'qa', pack)
  assert.equal(previewPackImpact(pending), undefined)
  const selected = choosePackRecord(pending, 'scorecard_conflict:P01', true)
  const impact = previewPackImpact(selected)
  assert.equal(impact.decisionBefore, 'current')
  assert.equal(impact.decisionAfter, 'review')
  assert.deepEqual(impact.averages, [{ criterion: 'accuracy', from: 4, to: 3.8 }])
  assert.deepEqual(impact.newlyStale.sort(), Object.keys(formats).sort())
  assert.ok(impact.changes.some(change => change.kind === 'gate' && change.gate === 'ratings' && change.to === 'fail'))
  assert.equal(storage.getItem('qa:pilot-pack-recovery'), null)
  assert.equal(JSON.parse(storage.getItem('qa:pilot-scorecards'))[0].accuracy, 4)
  const result = commitPackReview(storage, 'qa', selected)
  assert.equal(result.ok, true)
  const after = { ...state, ...result.state }
  assert.equal(handoff(after).done, false)
  assert.deepEqual(stalePilotExports(after.exports, after).sort(), impact.newlyStale)
  assert.equal(storage.getItem('qa:pilot-decision'), before)
  assert.equal(readPilotThreadCue(storage, 'qa', { brandId: 'qa', threadId: 'qa' }).kind, 'decision')
  const restored = restorePackReview(storage, 'qa', result.recovery.checksum)
  assert.equal(restored.ok, true)
  assert.equal(handoff({ ...state, ...restored.state }).done, true)
  assert.equal(readPilotThreadCue(storage, 'qa', { brandId: 'qa', threadId: 'qa' }), undefined)
  assert.equal(storage.getItem('qa:pilot-decision'), before)
  assert.equal(storage.getItem('drafts'), 'untouched drafts')
  assert.equal(storage.getItem('opportunities'), 'untouched opportunities')
})

test('improvements are informational, a hidden downgrade still needs review, and reconfirmation is explicit', () => {
  const { state } = fixture()
  state.scorecards[0].accuracy = 5
  const improved = cohort.evaluatePilotCohort(state.history, state.scorecards)
  const positive = decisions.assessPilotDecision(state.decision, improved, [])
  assert.equal(improved.averages.accuracy, 4.2)
  assert.equal(positive.status, 'current')
  assert.equal(positive.improvements[0].participantId, 'P01')
  assert.equal(handoff(state).done, true)
  state.scorecards[1].accuracy = 3
  const offset = cohort.evaluatePilotCohort(state.history, state.scorecards)
  assert.equal(offset.averages.accuracy, 4)
  assert.equal(offset.gates.every(gate => gate.passed), true)
  const review = decisions.assessPilotDecision(state.decision, offset, [])
  assert.equal(review.status, 'review')
  assert.deepEqual(review.changes.map(change => change.participantId), ['P02'])
  assert.equal(handoff(state).done, false)
  const saved = decisions.createDecisionRecord({ ...state.decision, basis: review.basis }, new Date(+stamp + 9000))
  assert.equal(handoff({ ...state, decision: saved }).done, true)
  assert.equal(state.decision.basis.ratings[1].accuracy, 4)
})

test('QA and unverified attempts and findings stay outside decision changes, including a QA retest', () => {
  const { state } = fixture()
  const history = [...state.history]
  const findings = []
  for (const provenance of ['qa_dry_run', 'legacy_unverified']) {
    history.push({ ...history[0], id: `qa-${provenance}`, provenance, attestation: undefined })
    const finding = createFinding({ participantId: 'P01', severity: 'p1', category: 'citation', title: 'QA', provenance }, stamp)
    findings.push({ ...finding, retests: [{ attemptId: 'qa', at: new Date(+stamp + 3000).toISOString(), passed: true }] })
  }
  const evaluation = cohort.evaluatePilotCohort(history, state.scorecards, undefined, undefined, [], findings)
  assert.equal(evaluation.qaAttempts, 1)
  assert.equal(evaluation.legacyAttempts, 1)
  assert.equal(decisions.assessPilotDecision(state.decision, evaluation, findings).status, 'current')
  assert.equal(handoff({ ...state, history, findings }).done, true)
  assert.equal(decisions.canRecordDecision('proceed_hosted', cohort.evaluatePilotCohort(history.slice(5), state.scorecards)), false)
  const critical = createFinding({ participantId: 'P01', severity: 'p1', category: 'citation', title: 'QA fixture', provenance: 'human' }, stamp)
  const blocked = handoff({ ...state, history, findings: [...findings, critical] })
  assert.ok(blocked.decisionChanges.some(change => change.gate === 'safety' && change.to === 'fail'))
})

test('older decisions require a review of missing rating detail and saved ratings reject untrusted fields', () => {
  const { state } = fixture()
  const old = structuredClone(state.decision)
  delete old.basis.ratings
  const legacy = decisions.loadDecisionRecord(JSON.stringify(old))
  assert.deepEqual(legacy, old)
  assert.ok(handoff({ ...state, decision: legacy }).decisionChanges.some(change => change.kind === 'baseline'))
  const malformed = structuredClone(state.decision)
  malformed.basis.ratings[0].accuracy = 99
  assert.equal(decisions.sanitizeDecisionRecord(malformed).basis, undefined)
  const pack = buildFacilitatorPack(state, stamp, { redactNotes: true })
  assert.doesNotMatch(JSON.stringify(pack), /private QA rationale/)
  assert.equal(pack.decision.basis.ratings[0].accuracy, 4)
})
