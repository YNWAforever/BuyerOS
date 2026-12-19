import { pilotScorecardsStorageKey } from './pilot-cohort'
import { pilotDecisionStorageKey } from './pilot-decision'
import {
  importFacilitatorPack, normalizedReview, pilotPackImportStorageKey, previewFacilitatorPack,
  serializeFacilitatorImportAudit, type FacilitatorImportAudit, type FacilitatorReviewState,
  type PilotFacilitatorPack,
} from './pilot-facilitator-pack'
import { pilotFindingsStorageKey } from './pilot-findings'
import { pilotExportsStorageKey } from './pilot-run-of-show'
import { loadSession, loadSessionHistory, sessionHistoryStorageKey, sessionStorageKey, summarizeSession } from './pilot-session'
import { canonicalJson, pilotImportedSlotsStorageKey, slotKitChecksum } from './pilot-slot-kit'
import { pilotViewedStorageKey } from './pilot-thread-cue'

type Review = ReturnType<typeof normalizedReview>
type ReviewStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type Write = [key: string, value: string | null]
type Failure = { ok: false; reason: 'storage' | 'incomplete' | 'changed' | 'invalid' }
type Saved = { ok: true; state: FacilitatorReviewState }
type RecoveryRecord = {
  scope: string
  at: string
  checksum: string
} & (
  | { kind: 'snapshot'; before: Review; after: string }
  | { kind: 'restored'; restoredAt: string; snapshotChecksum: string }
)

export function pilotPackRecoveryStorageKey(scope: string) {
  return `${scope}:pilot-pack-recovery`
}

function reviewKeys(scope: string): Record<keyof Review, string> {
  return {
    scorecards: pilotScorecardsStorageKey(scope),
    importedSlots: pilotImportedSlotsStorageKey(scope),
    findings: pilotFindingsStorageKey(scope),
    decision: pilotDecisionStorageKey(scope),
    viewed: pilotViewedStorageKey(scope),
    exports: pilotExportsStorageKey(scope),
  }
}

function reviewState({ decision, ...review }: Review): FacilitatorReviewState {
  return { ...review, ...(decision ? { decision } : {}) }
}

function readReview(storage: ReviewStorage, scope: string) {
  const keys = reviewKeys(scope)
  const raw = Object.fromEntries(Object.entries(keys).map(([name, key]) => {
    const value = storage.getItem(key)
    return [name, value === null ? (name === 'decision' ? null : name === 'exports' || name === 'viewed' ? {} : []) : JSON.parse(value)]
  })) as Review
  const clean = normalizedReview(reviewState(raw))
  if (canonicalJson(clean) !== canonicalJson(raw)) throw new Error('Invalid local review records')
  return raw
}

function reviewHistory(storage: ReviewStorage, scope: string) {
  const history = loadSessionHistory(storage.getItem(sessionHistoryStorageKey(scope)))
  const session = loadSession(storage.getItem(sessionStorageKey(scope)))
  if (session && !session.endedAt) history.push(summarizeSession(session, new Date(session.startedAt)))
  return history
}

function reviewWrites(scope: string, before: Review, after: Review): Write[] {
  const keys = reviewKeys(scope)
  const writes: Write[] = []
  for (const name of Object.keys(keys) as (keyof Review)[]) {
    if (canonicalJson(before[name]) === canonicalJson(after[name])) continue
    const value = after[name]
    writes.push([keys[name], value && Object.keys(value).length ? JSON.stringify(value) : null])
  }
  return writes
}

function saveBatch(storage: ReviewStorage, writes: Write[]): Failure | undefined {
  const rollback: Write[] = []
  function put(key: string, value: string | null) {
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
    if (storage.getItem(key) !== value) throw new Error('Review storage verification failed')
  }
  try {
    for (const [key, value] of writes) {
      const prior = storage.getItem(key)
      if (prior === value) continue
      rollback.push([key, prior])
      put(key, value)
    }
  } catch {
    let complete = true
    for (const [key, prior] of rollback.reverse()) {
      try {
        if (storage.getItem(key) !== prior) put(key, prior)
      } catch { complete = false }
    }
    return { ok: false, reason: complete ? 'storage' : 'incomplete' }
  }
}

function isTimestamp(value: string) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}

export function loadPackRecovery(raw: string | null, scope: string): RecoveryRecord | undefined {
  if (!raw) return undefined
  try {
    const record = JSON.parse(raw) as RecoveryRecord
    if (record.scope !== slotKitChecksum({ scope }) || !isTimestamp(record.at)
      || slotKitChecksum(record) !== record.checksum) return undefined
    const keys = ['kind', 'at', 'scope', 'checksum']
    if (record.kind === 'snapshot') {
      keys.push('before', 'after')
      if (!/^[0-9a-f]{16}$/.test(record.after)
        || canonicalJson(normalizedReview(reviewState(record.before))) !== canonicalJson(record.before)) return undefined
    } else if (record.kind === 'restored') {
      keys.push('restoredAt', 'snapshotChecksum')
      if (!isTimestamp(record.restoredAt) || !/^[0-9a-f]{16}$/.test(record.snapshotChecksum)) return undefined
    } else return undefined
    return Object.keys(record).every(key => keys.includes(key)) ? record : undefined
  } catch { return undefined }
}

export function preparePackReview(storage: ReviewStorage, scope: string, pack: PilotFacilitatorPack) {
  const local = reviewState(readReview(storage, scope))
  const history = reviewHistory(storage, scope)
  const useIncoming: string[] = []
  const preview = previewFacilitatorPack(local, pack, { history })
  return { scope, local, history, pack, fingerprint: slotKitChecksum({ pack }), useIncoming, preview }
}

export type PendingPackReview = ReturnType<typeof preparePackReview>

export function canRestorePack(storage: ReviewStorage | undefined, scope: string, recovery?: RecoveryRecord) {
  if (!storage || recovery?.kind !== 'snapshot') return false
  try {
    const saved = loadPackRecovery(storage.getItem(pilotPackRecoveryStorageKey(scope)), scope)
    return saved?.checksum === recovery.checksum && slotKitChecksum(readReview(storage, scope)) === recovery.after
  } catch { return false }
}

export function choosePackRecord(pending: PendingPackReview, key: string, incoming: boolean): PendingPackReview {
  const selected = new Set(pending.useIncoming)
  if (incoming) selected.add(key)
  else selected.delete(key)
  const useIncoming = [...selected]
  const preview = previewFacilitatorPack(pending.local, pending.pack, { history: pending.history, useIncoming })
  return { ...pending, useIncoming, preview }
}

export function commitPackReview(
  storage: ReviewStorage, scope: string, pending: PendingPackReview, now = new Date(),
): Failure | (Saved & { audit: FacilitatorImportAudit; message: string; recovery?: RecoveryRecord }) {
  try {
    const before = readReview(storage, scope)
    const history = reviewHistory(storage, scope)
    if (pending.fingerprint !== slotKitChecksum({ pack: pending.pack })) return { ok: false, reason: 'invalid' }
    if (scope !== pending.scope || canonicalJson(before) !== canonicalJson(normalizedReview(pending.local))
      || canonicalJson(history) !== canonicalJson(pending.history)) return { ok: false, reason: 'changed' }
    const options = { history, useIncoming: pending.useIncoming, allowPartial: true }
    const local = reviewState(before)
    const preview = previewFacilitatorPack(local, pending.pack, options)
    if (preview.blocked || canonicalJson(preview) !== canonicalJson(pending.preview)) return { ok: false, reason: 'invalid' }
    const result = importFacilitatorPack(local, pending.pack, options)
    if (result.outcome === 'conflict') return { ok: false, reason: 'invalid' }
    const at = now.toISOString()
    const audit: FacilitatorImportAudit = {
      at, outcome: result.outcome, newCount: preview.newCount, identicalCount: preview.identicalCount,
      conflicts: preview.conflicts, replaced: pending.useIncoming,
    }
    const recoveryKey = pilotPackRecoveryStorageKey(scope)
    let recovery = loadPackRecovery(storage.getItem(recoveryKey), scope)
    const writes: Write[] = []
    if (result.outcome === 'imported') {
      const after = normalizedReview(result.state)
      const payload = { kind: 'snapshot' as const, scope: slotKitChecksum({ scope }), at, before, after: slotKitChecksum(after) }
      recovery = { ...payload, checksum: slotKitChecksum(payload) }
      writes.push([recoveryKey, JSON.stringify(recovery)], ...reviewWrites(scope, before, after))
    }
    writes.push([pilotPackImportStorageKey(scope), serializeFacilitatorImportAudit(audit)])
    return saveBatch(storage, writes) ?? { ok: true, state: result.state, audit, message: result.message, recovery }
  } catch { return { ok: false, reason: 'storage' } }
}

export function restorePackReview(
  storage: ReviewStorage, scope: string, expectedChecksum: string, now = new Date(),
): Failure | (Saved & { recovery: RecoveryRecord }) {
  try {
    const key = pilotPackRecoveryStorageKey(scope)
    const snapshot = loadPackRecovery(storage.getItem(key), scope)
    if (snapshot?.kind !== 'snapshot' || snapshot.checksum !== expectedChecksum) return { ok: false, reason: 'invalid' }
    const current = readReview(storage, scope)
    if (slotKitChecksum(current) !== snapshot.after) return { ok: false, reason: 'changed' }
    const receipt = {
      kind: 'restored' as const, at: snapshot.at, scope: snapshot.scope,
      restoredAt: now.toISOString(), snapshotChecksum: snapshot.checksum,
    }
    const recovery = { ...receipt, checksum: slotKitChecksum(receipt) }
    const writes: Write[] = [...reviewWrites(scope, current, snapshot.before), [key, JSON.stringify(recovery)]]
    return saveBatch(storage, writes) ?? { ok: true, state: reviewState(snapshot.before), recovery }
  } catch { return { ok: false, reason: 'storage' } }
}
