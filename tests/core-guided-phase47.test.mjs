import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context)
    return next(specifier, context)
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

const {
  buildFacilitatorPack, facilitatorConflictKey, importFacilitatorPack, loadFacilitatorImportAudit,
  pilotPackImportStorageKey, previewFacilitatorPack,
} = await import('../features/live/conversation/guided/pilot-facilitator-pack.ts')
const {
  choosePackRecord, commitPackReview, loadPackRecovery, pilotPackRecoveryStorageKey,
  preparePackReview, restorePackReview,
} = await import('../features/live/conversation/guided/pilot-pack-storage.ts')
const { createDecisionRecord } = await import('../features/live/conversation/guided/pilot-decision.ts')
const { createFinding } = await import('../features/live/conversation/guided/pilot-findings.ts')
const { evaluatePilotCohort, PILOT_ROSTER } = await import('../features/live/conversation/guided/pilot-cohort.ts')
const { buildSlotKit, slotKitChecksum } = await import('../features/live/conversation/guided/pilot-slot-kit.ts')
const { admitHumanSlot, createSession, finishSession, summarizeSession } = await import('../features/live/conversation/guided/pilot-session.ts')
const { exportFingerprint, isExportMarkerFresh } = await import('../features/live/conversation/guided/pilot-run-of-show.ts')

const scope = 'qa:workspace:facilitator'
const recoveryKey = pilotPackRecoveryStorageKey(scope)
const auditKey = pilotPackImportStorageKey(scope)
const now = new Date('2026-12-18T10:40:00.000Z')
const later = new Date('2026-12-18T11:10:00.000Z')
const empty = { scorecards: [], findings: [], importedSlots: [], viewed: {}, exports: {} }

function fixture() {
  const first = { participantId: 'P01', accuracy: 4, sessionId: 'attempt-1', brandId: 'brand-a', notes: 'local only' }
  const second = { participantId: 'P02', accuracy: 3, sessionId: 'attempt-2', brandId: 'brand-b' }
  const finding = createFinding({
    participantId: 'P01', category: 'citation', severity: 'p1', title: 'QA note', provenance: 'qa_dry_run',
  }, now)
  const decision = createDecisionRecord({ decision: 'iterate_simulation', rationale: 'Keep simulation.' }, now)
  const local = { ...empty, scorecards: [first, second], findings: [finding], decision }
  const marker = {
    at: now.toISOString(), checksum: '0123456789abcdef', format: 'json',
    fingerprint: exportFingerprint('facilitator-pack', { ...local, history: [] }),
  }
  local.exports = { 'facilitator-pack': marker }
  const pack = buildFacilitatorPack({
    ...local, scorecards: [{ ...first, accuracy: 5, notes: 'incoming only' }, { ...second, accuracy: 2 }],
    findings: [{ ...finding, severity: 'p2' }], decision: { ...decision, decision: 'stop' },
  }, later)
  const data = new Map([
    [`${scope}:pilot-scorecards`, JSON.stringify(local.scorecards)],
    [`${scope}:pilot-findings`, JSON.stringify(local.findings)],
    [`${scope}:pilot-decision`, JSON.stringify(decision)],
    [`${scope}:pilot-exports`, JSON.stringify(local.exports)],
    [`${scope}:pilot-session`, JSON.stringify({ provenance: 'qa_dry_run', threadId: 'private-thread' })],
    ['another:pilot-scorecards', 'other scope'],
    ['drafts', 'private draft'],
  ])
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  }
  return { local, pack, storage, data, marker }
}

function selected(storage, pack) {
  return choosePackRecord(preparePackReview(storage, scope, pack), 'scorecard_conflict:P01', true)
}

test('review choices are read-only, default to local and address individual records even for one code', () => {
  const { local, pack, storage, data } = fixture()
  const original = new Map(data)
  const pending = preparePackReview(storage, scope, pack)
  assert.equal(pending.preview.unchanged, true)
  assert.equal(pending.preview.conflicts.length, 4)
  assert.equal(pending.preview.replaceCount, 0)
  assert.equal(importFacilitatorPack(local, pack).outcome, 'conflict')
  assert.equal(importFacilitatorPack(local, pack, { allowPartial: true }).outcome, 'unchanged')
  const changed = selected(storage, pack)
  assert.deepEqual(changed.preview.replaceCodes.scorecards, ['P01'])
  assert.deepEqual(changed.preview.review[0].changes, ['accuracy', 'notes'])
  assert.equal(changed.preview.conflicts.length, 3)
  assert.equal(changed.preview.unchanged, false)
  assert.deepEqual(choosePackRecord(changed, changed.useIncoming[0], false).preview, pending.preview)
  const ids = pending.preview.review.map(facilitatorConflictKey)
  const all = importFacilitatorPack(local, pack, { useIncoming: ids })
  assert.equal(all.outcome, 'imported')
  assert.equal(all.state.decision.decision, 'stop')
  assert.equal(all.state.findings[0].severity, 'p2')
  assert.equal(evaluatePilotCohort([], [], undefined, undefined, [], all.state.findings).criticalFindingsOpen, 0)
  assert.equal(importFacilitatorPack(local, pack, { allowPartial: true, useIncoming: ['scorecard_conflict:P05'] }).outcome, 'conflict')
  assert.deepEqual(data, original)
})

test('replacing one scorecard invalidates the old export, then a single audited restore survives reload', () => {
  const { local, pack, storage, data, marker } = fixture()
  const before = new Map(data)
  const saved = commitPackReview(storage, scope, selected(storage, pack), now)
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.state, { ...local, scorecards: [pack.scorecards[0], local.scorecards[1]] })
  assert.equal(isExportMarkerFresh('facilitator-pack', marker, { ...saved.state, history: [] }), false)
  const audit = loadFacilitatorImportAudit(storage.getItem(auditKey))
  assert.deepEqual(audit.replaced, ['scorecard_conflict:P01'])
  assert.equal(audit.conflicts.length, 3)
  assert.doesNotMatch(storage.getItem(auditKey), /local only|incoming only|QA note/)
  const raw = storage.getItem(recoveryKey)
  assert.doesNotMatch(raw, /private-thread|private draft|other scope|activeSession|pilot-session/)
  const snapshot = loadPackRecovery(raw, scope)
  assert.equal(snapshot.at, now.toISOString())
  assert.equal(snapshot.kind, 'snapshot')
  assert.equal(loadPackRecovery(raw, 'another'), undefined)
  assert.equal(restorePackReview(storage, scope, '0000000000000000').ok, false)
  const restored = restorePackReview(storage, scope, snapshot.checksum, later)
  assert.equal(restored.ok, true)
  assert.deepEqual(restored.state, local)
  for (const [key, value] of before) assert.equal(storage.getItem(key), value)
  const receipt = loadPackRecovery(storage.getItem(recoveryKey), scope)
  assert.equal(receipt.kind, 'restored')
  assert.equal(receipt.restoredAt, later.toISOString())
  assert.equal(receipt.snapshotChecksum, snapshot.checksum)
  assert.equal(receipt.before, undefined)
  assert.equal(restorePackReview(storage, scope, snapshot.checksum).ok, false)
})

test('restore rejects changed state, modified checksums, unsupported fields and a copied snapshot', () => {
  const { data, storage, pack } = fixture()
  const pending = selected(storage, pack)
  const concurrentKey = `${scope}:pilot-viewed`
  const viewed = JSON.stringify({ changed: now.toISOString() })
  data.set(concurrentKey, viewed)
  assert.equal(commitPackReview(storage, scope, pending).reason, 'changed')
  assert.equal(data.has(recoveryKey), false)
  data.delete(concurrentKey)
  const saved = commitPackReview(storage, scope, pending)
  assert.equal(saved.ok, true)
  const snapshot = saved.recovery
  const changed = { ...snapshot, at: later.toISOString() }
  data.set(recoveryKey, JSON.stringify(changed))
  assert.equal(restorePackReview(storage, scope, snapshot.checksum).reason, 'invalid')
  const extra = { ...snapshot, before: { ...snapshot.before, chat: 'forbidden' } }
  assert.equal(loadPackRecovery(JSON.stringify({ ...extra, checksum: slotKitChecksum(extra) }), scope), undefined)
  data.set(recoveryKey, JSON.stringify(snapshot))
  data.set(concurrentKey, viewed)
  assert.equal(restorePackReview(storage, scope, snapshot.checksum).reason, 'changed')
  assert.equal(data.get(concurrentKey), viewed)
  assert.equal(loadPackRecovery(data.get(recoveryKey), scope).kind, 'snapshot')
  assert.equal(JSON.parse(data.get(`${scope}:pilot-scorecards`))[0].accuracy, 5)
})

test('failed import and failed restore both roll back all writes, including the restore point', () => {
  const { data, storage, pack } = fixture()
  const pending = selected(storage, pack)
  const failWrite = target => ({
    ...storage, setItem(key, value) {
      if (key === target) throw new Error('Quota')
      storage.setItem(key, value)
    },
  })
  for (const target of [recoveryKey, `${scope}:pilot-scorecards`, auditKey]) {
    const original = new Map(data)
    assert.equal(commitPackReview(failWrite(target), scope, pending).reason, 'storage')
    assert.deepEqual(data, original)
  }
  const saved = commitPackReview(storage, scope, pending)
  const original = new Map(data)
  assert.equal(restorePackReview(failWrite(recoveryKey), scope, saved.recovery.checksum).reason, 'storage')
  assert.deepEqual(data, original)
  assert.equal(restorePackReview(storage, scope, saved.recovery.checksum).ok, true)
})

test('an unchanged import keeps the prior restore point and restore removes only additions', () => {
  const { storage, data, pack } = fixture()
  data.delete(`${scope}:pilot-decision`)
  const added = commitPackReview(storage, scope, preparePackReview(storage, scope, pack))
  assert.equal(added.audit.newCount, 1)
  const unchanged = commitPackReview(storage, scope, preparePackReview(storage, scope, pack))
  assert.equal(unchanged.audit.outcome, 'unchanged')
  assert.equal(unchanged.recovery.checksum, added.recovery.checksum)
  assert.equal(restorePackReview(storage, scope, added.recovery.checksum).ok, true)
  assert.equal(storage.getItem(`${scope}:pilot-decision`), null)
})

function slotFixture() {
  const admission = admitHumanSlot('P01', {
    brandId: 'brand-a', playbookId: 'services', offline: true, present: true, consent: true, threadId: 'qa-only',
  }, undefined, now)
  const session = finishSession({ ...createSession(PILOT_ROSTER[0].sessionLabel, now, 'P01', {
    provenance: 'human', attestation: admission.attestation, brandId: 'brand-a',
  }), id: 'attempt-1' }, now)
  const kit = buildSlotKit('P01', { history: [summarizeSession(session, now)], scorecards: [], session }, now)
  return {
    participantId: kit.participantId, importedAt: now.toISOString(), generatedAt: kit.generatedAt,
    checksum: kit.checksum, checksums: [kit.checksum], attempts: kit.attempts, scorecard: null,
  }
}

test('replacement cannot reassign a brand, change QA provenance or mix unverified attempts into a human kit', () => {
  const { local } = fixture()
  const slot = slotFixture()
  const prior = { ...local, importedSlots: [slot] }
  const current = slot.attempts[0].summary
  for (const summary of [
    { ...current, provenance: 'qa_dry_run', attestation: undefined },
    { ...current, provenance: 'legacy_unverified', attestation: undefined },
    { ...current, brandId: 'brand-b', attestation: { ...current.attestation, assignedBrandId: 'brand-b' } },
  ]) {
    const pack = buildFacilitatorPack({ ...empty, importedSlots: [{ ...slot, attempts: [{ summary }] }] })
    assert.equal(importFacilitatorPack(empty, pack, { allowPartial: true }).outcome, summary.brandId === 'brand-b' ? 'imported' : 'conflict')
    assert.equal(previewFacilitatorPack(prior, pack, { useIncoming: ['imported_slot_conflict:P01'] }).blocked, 'evidence')
  }
  const revised = buildFacilitatorPack({ ...empty, importedSlots: [{ ...slot, importedAt: later.toISOString() }] })
  assert.equal(importFacilitatorPack(prior, revised, { useIncoming: ['imported_slot_conflict:P01'] }).state.importedSlots[0].importedAt, later.toISOString())
  const changed = buildFacilitatorPack({
    ...empty, scorecards: [{ ...local.scorecards[0], brandId: 'another' }],
    findings: [{ ...local.findings[0], provenance: 'human' }],
  })
  for (const conflict of previewFacilitatorPack(prior, changed).conflicts) {
    const result = importFacilitatorPack(prior, changed, { allowPartial: true, useIncoming: [facilitatorConflictKey(conflict)] })
    assert.equal(result.outcome, 'conflict')
    assert.deepEqual(result.state, prior)
  }
})

test('a conflicting standalone card cannot silently override an imported kit rating', () => {
  const slot = slotFixture()
  const card = { participantId: 'P01', brandId: 'brand-a', sessionId: 'attempt-1', accuracy: 4 }
  const local = { ...empty, importedSlots: [{ ...slot, scorecard: card }] }
  const revised = { ...card, accuracy: 5 }
  const pack = buildFacilitatorPack({ ...empty, scorecards: [revised] })
  const preview = previewFacilitatorPack(local, pack)
  assert.equal(preview.conflicts[0].code, 'scorecard_conflict')
  assert.equal(preview.newCount, 0)
  assert.deepEqual(importFacilitatorPack(local, pack, { allowPartial: true }).state, local)
  const useIncoming = ['scorecard_conflict:P01']
  const change = importFacilitatorPack(local, pack, { useIncoming })
  assert.equal(change.outcome, 'imported')
  assert.equal(change.state.scorecards[0].accuracy, 5)
  assert.deepEqual(change.state.importedSlots, local.importedSlots)
  const fingerprint = exportFingerprint('slot-kit:P01', { ...local, history: [] })
  assert.notEqual(exportFingerprint('slot-kit:P01', { ...change.state, history: [] }), fingerprint)
  const both = buildFacilitatorPack({ ...empty, scorecards: [revised], importedSlots: [{ ...slot, scorecard: revised }] })
  const onlySlot = previewFacilitatorPack(local, both, { useIncoming: ['imported_slot_conflict:P01'] })
  assert.equal(onlySlot.blocked, 'evidence')
  assert.equal(importFacilitatorPack(local, both, { useIncoming: [...useIncoming, 'imported_slot_conflict:P01'] }).outcome, 'imported')
})

test('a selected record requires its linked kit and cannot be bound to a QA attempt', () => {
  const { local } = fixture()
  const slot = slotFixture()
  const next = { summary: { ...slot.attempts[0].summary, id: 'other-attempt' } }
  const both = buildFacilitatorPack({
    ...empty, importedSlots: [{ ...slot, attempts: [...slot.attempts, next] }],
    scorecards: [{ ...local.scorecards[0], sessionId: next.summary.id }],
  })
  const prior = { ...local, importedSlots: [slot] }
  const useIncoming = ['scorecard_conflict:P01']
  assert.equal(previewFacilitatorPack(prior, both, { useIncoming }).blocked, 'evidence')
  useIncoming.push('imported_slot_conflict:P01')
  assert.equal(importFacilitatorPack(prior, both, { useIncoming }).outcome, 'imported')
  const history = [{ ...next.summary, provenance: 'qa_dry_run', attestation: undefined }]
  assert.equal(previewFacilitatorPack(prior, both, { history, useIncoming }).blocked, 'evidence')
  const decision = createDecisionRecord({ decision: 'proceed_hosted', rationale: 'QA cannot qualify' }, now)
  assert.equal(previewFacilitatorPack(local, buildFacilitatorPack({ ...empty, decision }),
    { history, useIncoming: ['decision_conflict:decision'] }).blocked, 'decision')
})

test('the merge fails closed on overflow, previously unreviewed input or an incomplete rollback', () => {
  const { storage, pack, local } = fixture()
  const full = { ...local, findings: Array.from({ length: 200 }, (_, index) => ({ ...local.findings[0], id: `row-${index}` })) }
  assert.equal(previewFacilitatorPack(full, pack).blocked, 'capacity')
  const staged = selected(storage, pack)
  staged.pack.scorecards[0].notes = 'changed after preview'
  assert.equal(commitPackReview(storage, scope, staged).reason, 'invalid')
  assert.equal(storage.getItem(recoveryKey), null)
  const failing = {
    ...storage,
    setItem(key, value) {
      if (key === auditKey) throw new Error('Audit write blocked')
      storage.setItem(key, value)
    },
    removeItem() { throw new Error('Rollback blocked') },
  }
  const fresh = buildFacilitatorPack({ ...empty, scorecards: [{ ...local.scorecards[0], accuracy: 5 }] })
  assert.equal(commitPackReview(failing, scope, selected(storage, fresh)).reason, 'incomplete')
})
