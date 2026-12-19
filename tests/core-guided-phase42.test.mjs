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
  admitHumanSlot, createSession, finishSession, recordTaskResult, selectTask, summarizeSession,
} = await import('../features/live/conversation/guided/pilot-session.ts')
const { evaluatePilotCohort, PILOT_ROSTER, updateScorecard } = await import('../features/live/conversation/guided/pilot-cohort.ts')
const { createFinding, markFindingFixed, recordFindingRetest } = await import('../features/live/conversation/guided/pilot-findings.ts')
const { createDecisionRecord, decisionBasis, REDACTED_TEXT } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { buildSlotKit, canonicalJson, importSlotKit, slotKitChecksum } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')
const {
  buildFacilitatorPack, FACILITATOR_PACK_FORMAT, FACILITATOR_PACK_VERSION, importFacilitatorPack, parseFacilitatorPack,
} = await import('../features/live/conversation/guided/pilot-facilitator-pack.ts')

function makeAttempt(id, stamp, brandId = 'brand-a', issue = 'p1') {
  const start = new Date(stamp)
  const admitted = admitHumanSlot('P01', {
    brandId, playbookId: 'services', offline: true, present: true, consent: true, threadId: 'thread-a',
  })
  let session = createSession(PILOT_ROSTER[0].sessionLabel, start, 'P01', {
    provenance: 'human', attestation: admitted.attestation, threadId: 'thread-a', brandId,
  })
  session = { ...session, id }
  session = selectTask(session, 'shortlist', start)
  session = recordTaskResult(session, 'shortlist', {
    assistance: 'unaided', issue, note: 'observer secret note',
  }, start)
  session = finishSession(session, start)
  return { session, summary: summarizeSession(session, start) }
}

function makeFixture(now = new Date('2026-12-18T11:00:00Z')) {
  const first = makeAttempt('attempt-first', '2026-12-18T09:00:00Z')
  const passAttempt = makeAttempt('attempt-pass', '2026-12-18T10:00:00Z', 'brand-a', 'none')
  let finding = createFinding({
    participantId: 'P01', taskId: 'shortlist', category: 'usability', severity: 'p1',
    title: 'Human block', detail: 'detail secret', owner: 'OwnerSecret',
    sourceAttemptId: first.summary.id, sourceAttemptAt: first.summary.endedAt,
    brandId: 'brand-a', playbookId: 'services', provenance: 'human',
  }, new Date('2026-12-18T09:30:00Z'))
  finding = markFindingFixed([finding], finding.id, 'fix secret', new Date('2026-12-18T09:40:00Z')).findings[0]
  finding = recordFindingRetest([finding], finding.id, {
    attemptId: passAttempt.summary.id, passed: true, note: 'retest secret',
  }, new Date('2026-12-18T10:10:00Z')).findings[0]
  const qaFinding = createFinding({
    participantId: 'P02', category: 'citation', severity: 'p2', title: 'QA note', provenance: 'qa_dry_run',
  }, new Date('2026-12-18T09:35:00Z'))
  const card = updateScorecard([], 'P01', {
    accuracy: 5, isolation: 4, preservation: 4, confidence: 5, notes: 'score secret note',
  }, new Date('2026-12-18T10:15:00Z'), first.summary.id, 'brand-a')[0]
  const kit = buildSlotKit('P01', { history: [first.summary], scorecards: [], session: first.session }, new Date('2026-12-18T09:10:00Z'))
  const slotImport = importSlotKit([], kit, { history: [], scorecards: [], now: new Date('2026-12-18T09:15:00Z') })
  assert.equal(slotImport.outcome, 'added')
  const importedSlots = slotImport.records
  const evaluation = evaluatePilotCohort([first.summary, passAttempt.summary], [card], undefined, undefined, importedSlots, [finding, qaFinding])
  const basis = decisionBasis(evaluation, [finding.updatedAt])
  const decision = createDecisionRecord({
    decision: 'iterate_simulation', rationale: 'rationale secret', owner: 'DecisionOwner',
    followUp: 'follow secret', basis,
  }, new Date('2026-12-18T10:30:00Z'))
  const state = {
    scorecards: [card],
    importedSlots,
    findings: [finding, qaFinding],
    decision,
    viewed: { [finding.id]: '2026-12-18T10:20:00Z' },
  }
  return { state, pack: buildFacilitatorPack(state, now), finding, qaFinding, card, decision }
}

test('facilitator pack is versioned, checksummed, excludes chats and preserves provenance and brands', () => {
  const { state, pack, finding, qaFinding, card, decision } = makeFixture()
  assert.equal(pack.format, FACILITATOR_PACK_FORMAT)
  assert.equal(pack.version, FACILITATOR_PACK_VERSION)
  assert.equal(pack.mode, 'simulation')
  assert.equal(pack.providerCalls, 0)
  assert.equal(pack.emailsSent, 0)
  assert.equal(pack.redacted, false)
  assert.match(pack.checksum, /^[0-9a-f]{16}$/)
  const { checksum, ...payload } = pack
  assert.equal(slotKitChecksum(payload), checksum)
  assert.deepEqual(Object.keys(pack).sort(), [
    'checksum', 'decision', 'emailsSent', 'exports', 'findings', 'format', 'generatedAt', 'importedSlots',
    'mode', 'providerCalls', 'redacted', 'scorecards', 'version', 'viewed',
  ])
  const parsed = parseFacilitatorPack(JSON.parse(JSON.stringify(pack)))
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(canonicalJson(parsed.pack), canonicalJson(pack))
    assert.equal(parsed.pack.scorecards[0].brandId, 'brand-a')
    assert.equal(parsed.pack.importedSlots[0].attempts[0].summary.provenance, 'human')
    assert.equal(parsed.pack.importedSlots[0].attempts[0].summary.brandId, 'brand-a')
    assert.equal(parsed.pack.findings.find(item => item.id === finding.id).brandId, 'brand-a')
    assert.equal(parsed.pack.findings.find(item => item.id === finding.id).provenance, 'human')
    assert.equal(parsed.pack.findings.find(item => item.id === qaFinding.id).provenance, 'qa_dry_run')
    assert.equal(parsed.pack.decision.basis.brands[0].brandId, 'brand-a')
    assert.equal(parsed.pack.viewed[finding.id], '2026-12-18T10:20:00.000Z')
  }
  const json = JSON.stringify(pack)
  for (const forbidden of ['chatId', 'draftBody', 'activeSession', 'events', 'feedback']) {
    assert.equal(json.includes(forbidden), false)
  }
  assert.equal(state.decision.rationale, decision.rationale)
  assert.equal(state.scorecards[0].notes, card.notes)

  const redacted = buildFacilitatorPack(state, new Date('2026-12-18T11:00:00Z'), { redactNotes: true })
  assert.equal(redacted.redacted, true)
  assert.equal(redacted.scorecards[0].notes, REDACTED_TEXT)
  const redactedFinding = redacted.findings.find(item => item.id === finding.id)
  assert.equal(redactedFinding.title, REDACTED_TEXT)
  assert.equal(redactedFinding.detail, REDACTED_TEXT)
  assert.equal(redactedFinding.owner, REDACTED_TEXT)
  assert.equal(redactedFinding.fixNote, REDACTED_TEXT)
  assert.equal(redactedFinding.retests[0].note, REDACTED_TEXT)
  assert.equal(redacted.importedSlots[0].attempts[0].taskResults[0].note, REDACTED_TEXT)
  assert.equal(redacted.decision.rationale, REDACTED_TEXT)
  assert.equal(redacted.decision.owner, REDACTED_TEXT)
  assert.equal(redacted.decision.followUp, REDACTED_TEXT)
  assert.equal(JSON.stringify(redacted).includes('secret'), false)
})

test('facilitator pack rejects tampering and merges without partial overwrite', () => {
  const { pack, state, finding, card } = makeFixture()
  const empty = { scorecards: [], importedSlots: [], findings: [], viewed: {} }
  const imported = importFacilitatorPack(empty, pack)
  assert.equal(imported.outcome, 'imported')
  assert.equal(imported.state.scorecards[0].brandId, 'brand-a')
  assert.equal(imported.state.findings.length, 2)
  assert.equal(imported.state.decision.decision, 'iterate_simulation')
  assert.equal(imported.state.importedSlots[0].attempts[0].taskResults[0].note, 'observer secret note')
  const unchanged = importFacilitatorPack(imported.state, pack)
  assert.equal(unchanged.outcome, 'unchanged')

  const tampered = parseFacilitatorPack({ ...pack, findings: [] })
  assert.equal(tampered.ok, false)
  assert.equal(tampered.code, 'checksum_mismatch')
  const extra = parseFacilitatorPack({ ...pack, chat: ['private'] })
  assert.equal(extra.ok, false)
  assert.equal(extra.code, 'invalid_fields')
  const unsupported = parseFacilitatorPack({ ...pack, format: 'studio-pilot-facilitator-pack-v2' })
  assert.equal(unsupported.ok, false)
  assert.equal(unsupported.code, 'unsupported_format')

  const localCard = { ...state.scorecards[0], accuracy: 1 }
  const cardConflict = importFacilitatorPack({ ...empty, scorecards: [localCard] }, pack)
  assert.equal(cardConflict.outcome, 'conflict')
  assert.equal(cardConflict.code, 'scorecard_conflict')
  assert.equal(cardConflict.participantId, 'P01')
  assert.equal(cardConflict.state.scorecards[0].accuracy, 1)
  assert.equal(cardConflict.state.findings.length, 0)

  const localSlot = state.importedSlots.map((record, index) => index === 0
    ? { ...record, checksum: '0000000000000000', checksums: ['0000000000000000'] }
    : record)
  const slotConflict = importFacilitatorPack({ ...empty, importedSlots: localSlot }, pack)
  assert.equal(slotConflict.outcome, 'conflict')
  assert.equal(slotConflict.code, 'imported_slot_conflict')
  assert.equal(slotConflict.state.importedSlots[0].checksum, '0000000000000000')

  const localFinding = { ...finding, title: 'Local title' }
  const findingConflict = importFacilitatorPack({ ...empty, findings: [localFinding] }, pack)
  assert.equal(findingConflict.outcome, 'conflict')
  assert.equal(findingConflict.code, 'finding_conflict')
  assert.equal(findingConflict.findingId, finding.id)
  assert.equal(findingConflict.state.findings[0].title, 'Local title')
  assert.equal(findingConflict.state.findings[0].retests[0].passed, true)

  const localDecision = { ...state.decision, rationale: 'Local rationale' }
  const decisionConflict = importFacilitatorPack({ ...empty, decision: localDecision }, pack)
  assert.equal(decisionConflict.outcome, 'conflict')
  assert.equal(decisionConflict.code, 'decision_conflict')
  assert.equal(decisionConflict.state.decision.rationale, 'Local rationale')
  assert.equal(card.accuracy, 5)
})

test('facilitator pack merges viewed markers by newest timestamp without changing the decision', () => {
  const { state, pack, finding } = makeFixture()
  const local = {
    ...state,
    viewed: {
      [finding.id]: '2026-12-18T10:00:00Z',
      'finding-local-only': '2026-12-18T09:00:00Z',
    },
  }
  const packed = buildFacilitatorPack({
    ...state,
    viewed: {
      [finding.id]: '2026-12-18T10:25:00Z',
      'finding-pack-only': '2026-12-18T10:22:00Z',
    },
  }, new Date('2026-12-18T11:00:00Z'))
  const result = importFacilitatorPack(local, packed)
  assert.equal(result.outcome, 'imported')
  assert.equal(result.state.viewed[finding.id], '2026-12-18T10:25:00.000Z')
  assert.equal(result.state.viewed['finding-local-only'], '2026-12-18T09:00:00.000Z')
  assert.equal(result.state.viewed['finding-pack-only'], '2026-12-18T10:22:00.000Z')
  assert.equal(canonicalJson(result.state.decision), canonicalJson(state.decision))
  assert.equal(canonicalJson(pack.decision), canonicalJson(pack.decision))
})

test('facilitator pack merges export markers conservatively without overwriting the local marker', () => {
  const { state, finding } = makeFixture()
  const local = {
    ...state,
    exports: {
      'slot-kit:P01': { at: '2026-12-18T09:20:00.000Z', checksum: 'aaaaaaaaaaaaaaaa' },
      'evidence-report': { at: '2026-12-18T10:40:00.000Z', checksum: 'bbbbbbbbbbbbbbbb' },
    },
  }
  const packed = buildFacilitatorPack({
    ...state,
    exports: {
      'slot-kit:P01': { at: '2026-12-18T09:30:00.000Z', checksum: 'cccccccccccccccc' },
      'run-sheet': { at: '2026-12-18T10:45:00.000Z', checksum: 'dddddddddddddddd' },
    },
  }, new Date('2026-12-18T11:00:00Z'))
  const result = importFacilitatorPack(local, packed)
  assert.equal(result.outcome, 'imported')
  assert.equal(result.state.exports['slot-kit:P01'].checksum, 'aaaaaaaaaaaaaaaa')
  assert.equal(result.state.exports['evidence-report'].checksum, 'bbbbbbbbbbbbbbbb')
  assert.equal(result.state.exports['run-sheet'].checksum, 'dddddddddddddddd')
  assert.equal(result.state.findings.some(item => item.id === finding.id), true)
})
