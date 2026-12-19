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
const { PILOT_ROSTER, updateScorecard } = await import('../features/live/conversation/guided/pilot-cohort.ts')
const { createFinding } = await import('../features/live/conversation/guided/pilot-findings.ts')
const { createDecisionRecord } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { buildSlotKit, importSlotKit } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')
const {
  buildFacilitatorPack, importFacilitatorPack, loadFacilitatorImportAudit, pilotPackImportStorageKey,
  previewFacilitatorPack, sanitizeFacilitatorImportAudit, serializeFacilitatorImportAudit,
} = await import('../features/live/conversation/guided/pilot-facilitator-pack.ts')

function fixture() {
  const start = new Date('2026-12-18T09:00:00Z')
  const admitted = admitHumanSlot('P01', {
    brandId: 'brand-a', playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
  })
  let session = selectTask(createSession(PILOT_ROSTER[0].sessionLabel, start, 'P01', {
    provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId: 'brand-a',
  }), 'sourced_answer', start)
  session = recordTaskResult({ ...session, id: 'attempt-p01' }, 'sourced_answer', { assistance: 'unaided', issue: 'none' }, start)
  session = finishSession(session, start)
  const summary = summarizeSession(session, start)
  const card = updateScorecard([], 'P01', {
    accuracy: 4, isolation: 4, preservation: 4, confidence: 4, notes: 'incoming note',
  }, new Date('2026-12-18T10:00:00Z'), 'attempt-p01', 'brand-a')[0]
  const kit = buildSlotKit('P01', { history: [summary], scorecards: [card], session }, new Date('2026-12-18T10:10:00Z'))
  const slotImport = importSlotKit([], kit, { history: [], scorecards: [], now: new Date('2026-12-18T10:11:00Z') })
  const finding = createFinding({
    participantId: 'P01', taskId: 'sourced_answer', category: 'usability', severity: 'p2', title: 'Pack finding',
    brandId: 'brand-a', provenance: 'human',
  }, new Date('2026-12-18T10:15:00Z'))
  const decision = createDecisionRecord({ decision: 'iterate_simulation', rationale: 'Keep simulation.' }, new Date('2026-12-18T10:20:00Z'))
  const state = {
    scorecards: [card],
    importedSlots: slotImport.records,
    findings: [finding],
    decision,
    viewed: { [finding.id]: '2026-12-18T10:25:00.000Z' },
    exports: {},
  }
  return {
    state, card, finding, decision,
    pack: buildFacilitatorPack(state, new Date('2026-12-18T10:30:00Z')),
  }
}

test('preview reports new, identical, and conflicting records without changing local data', () => {
  const { state, pack, card } = fixture()
  const localCard = { ...card, notes: 'local note', updatedAt: '2026-12-18T10:40:00.000Z' }
  const local = {
    scorecards: [localCard],
    importedSlots: state.importedSlots,
    findings: [],
    viewed: {},
    exports: {},
  }
  const preview = previewFacilitatorPack(local, pack)
  assert.equal(preview.conflicts.length, 1)
  assert.equal(preview.conflicts[0].code, 'scorecard_conflict')
  assert.equal(preview.conflicts[0].participantId, 'P01')
  assert.match(preview.conflicts[0].local, /updated 2026-12-18T10:40:00\.000Z · accuracy 4/)
  assert.match(preview.conflicts[0].incoming, /updated 2026-12-18T10:00:00\.000Z · accuracy 4/)
  assert.equal(preview.identicalCount, 1)
  assert.equal(preview.newCount, 3)
  assert.equal(preview.unchanged, false)
  assert.equal(preview.redacted, false)

  const strict = importFacilitatorPack(local, pack)
  assert.equal(strict.outcome, 'conflict')
  assert.equal(strict.code, 'scorecard_conflict')
  assert.equal(strict.state.scorecards[0].notes, 'local note')
  assert.equal(strict.state.findings.length, 0)
  assert.equal(strict.conflicts.length, 1)
})

test('safe partial import keeps conflicting local records and imports only new or identical ones', () => {
  const { state, pack, card, finding, decision } = fixture()
  const localCard = { ...card, notes: 'local note', updatedAt: '2026-12-18T10:40:00.000Z' }
  const local = {
    scorecards: [localCard],
    importedSlots: state.importedSlots,
    findings: [],
    viewed: {},
    exports: {},
  }
  const result = importFacilitatorPack(local, pack, { allowPartial: true })
  assert.equal(result.outcome, 'imported')
  assert.equal(result.conflicts.length, 1)
  assert.equal(result.conflicts[0].code, 'scorecard_conflict')
  assert.equal(result.state.scorecards[0].notes, 'local note')
  assert.equal(result.state.importedSlots.length, 1)
  assert.equal(result.state.findings.some(item => item.id === finding.id), true)
  assert.equal(result.state.decision.decision, decision.decision)
  assert.equal(result.state.viewed[finding.id], '2026-12-18T10:25:00.000Z')
  assert.match(result.message, /Imported facilitator pack: 3 safe addition\(s\); 1 conflict\(s\) kept local/)

  const sameOnly = importFacilitatorPack({ ...local, findings: state.findings, decision: state.decision, viewed: state.viewed }, pack, { allowPartial: true })
  assert.equal(sameOnly.outcome, 'unchanged')
  assert.equal(sameOnly.conflicts.length, 1)
  assert.equal(sameOnly.state.scorecards[0].notes, 'local note')
  assert.match(sameOnly.message, /already matches local records; 1 conflict\(s\) kept local/)
})

test('pack import audit persists skipped conflicts and rejects malformed audit data', () => {
  const audit = {
    at: '2026-12-18T11:00:00.000Z',
    outcome: 'imported',
    newCount: 2,
    identicalCount: 3,
    conflicts: [{
      code: 'finding_conflict', participantId: 'P01', findingId: 'finding-1',
      message: 'Conflicting finding finding-1 for P01.',
      local: 'state fixed · retests 0 · updated 2026-12-18T10:40:00.000Z',
      incoming: 'state fixed · retests 0 · updated 2026-12-18T10:00:00.000Z',
    }],
  }
  assert.equal(pilotPackImportStorageKey('scope'), 'scope:pilot-pack-import')
  const serialized = serializeFacilitatorImportAudit(audit)
  assert.deepEqual(loadFacilitatorImportAudit(serialized), audit)
  assert.equal(sanitizeFacilitatorImportAudit({ at: 'not-a-date' }), undefined)
  const cleaned = sanitizeFacilitatorImportAudit({
    at: audit.at, outcome: audit.outcome, newCount: 2, identicalCount: 3,
    conflicts: [{ code: 'bad', message: 'ignored' }, audit.conflicts[0]],
  })
  assert.equal(cleaned.conflicts.length, 1)
  assert.equal(cleaned.conflicts[0].code, 'finding_conflict')
})
