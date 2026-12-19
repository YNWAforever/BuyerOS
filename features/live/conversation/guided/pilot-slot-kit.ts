import {
  ASSISTANCE_LEVELS, ISSUE_LEVELS, SESSION_TASK_IDS, isHumanEvidence, sanitizeSessionSummary, summarizeSession, taskElapsed,
  type PilotSession, type SessionAssistance, type SessionIssue, type SessionSummary, type SessionTaskId,
} from './pilot-session'
import {
  PILOT_ROSTER, sanitizeScorecards,
  type ParticipantScorecard, type PilotParticipantDef, type SlotAttempt, type SlotTaskResult,
} from './pilot-cohort'
import { REDACTED_TEXT } from './pilot-decision'

export const SLOT_KIT_FORMAT = 'studio-pilot-slot-evidence-v1'
export const SLOT_KIT_VERSION = 1
export const SLOT_KIT_MAX_ATTEMPTS = 20

const MAX_SESSION_MS = 24 * 60 * 60 * 1000
const TOP_LEVEL_KEYS = new Set([
  'format', 'version', 'generatedAt', 'mode', 'providerCalls', 'emailsSent',
  'participantId', 'roster', 'attempts', 'scorecard', 'checksum',
])
const ATTEMPT_KEYS = new Set(['summary', 'taskResults'])
const TASK_RESULT_KEYS = new Set(['id', 'status', 'assistance', 'issue', 'elapsedMs', 'note', 'signalObserved'])
const SCORECARD_KEYS = new Set([
  'participantId', 'sessionId', 'brandId', 'accuracy', 'isolation', 'preservation', 'confidence', 'notes', 'updatedAt',
])

export type PilotSlotKit = {
  format: typeof SLOT_KIT_FORMAT
  version: typeof SLOT_KIT_VERSION
  generatedAt: string
  mode: 'simulation'
  providerCalls: 0
  emailsSent: 0
  participantId: string
  roster: PilotParticipantDef
  attempts: SlotAttempt[]
  scorecard: ParticipantScorecard | null
  checksum: string
}

export type ImportedSlotRecord = {
  participantId: string
  importedAt: string
  generatedAt: string
  checksum: string
  checksums: string[]
  attempts: SlotAttempt[]
  scorecard: ParticipantScorecard | null
}

export type SlotKitErrorCode =
  | 'invalid_json' | 'unsupported_format' | 'invalid_fields' | 'roster_mismatch'
  | 'checksum_mismatch' | 'no_attempts' | 'invalid_attempt' | 'invalid_scorecard'

export const SLOT_KIT_ERROR_LABELS: Record<SlotKitErrorCode, { en: string; zh: string }> = {
  invalid_json: {
    en: 'This file is not valid JSON. Export a fresh slot kit from Pilot cohort.',
    zh: '呢個檔案唔係有效 JSON。請由「五人試用」重新匯出試用套件。',
  },
  unsupported_format: {
    en: 'Unsupported slot kit format or version.',
    zh: '唔支援呢個試用套件格式或版本。',
  },
  invalid_fields: {
    en: 'The slot kit contains missing or unexpected fields.',
    zh: '試用套件缺少必要欄位或者包含未預期欄位。',
  },
  roster_mismatch: {
    en: 'This kit does not match the P01–P05 roster assignment.',
    zh: '呢份套件同 P01–P05 名單分配唔相符。',
  },
  checksum_mismatch: {
    en: 'The kit was modified or corrupted. Export a fresh slot kit from the participant workspace.',
    zh: '套件已被修改或者損壞。請由參加者工作區重新匯出。',
  },
  no_attempts: {
    en: 'The slot kit has no finished attempts. Finish and export the P0x slot first.',
    zh: '套件未包含已完結嘗試。請先完結並匯出 P0x 試用。',
  },
  invalid_attempt: {
    en: 'An attempt in this kit is invalid or duplicated.',
    zh: '套件入面有無效或者重複嘅嘗試紀錄。',
  },
  invalid_scorecard: {
    en: 'The scorecard in this kit is invalid or not tied to an included attempt.',
    zh: '套件入面嘅評分卡無效，或者唔對應套件入面嘅嘗試。',
  },
}

export type SlotKitParse =
  | { ok: true; kit: PilotSlotKit }
  | { ok: false; code: SlotKitErrorCode; message: string }

export type SlotKitImportCode = 'local_conflict' | 'scorecard_conflict' | 'not_human_evidence' | 'brand_conflict'

export type SlotKitImportResult = {
  records: ImportedSlotRecord[]
  outcome: 'added' | 'updated' | 'unchanged' | 'conflict'
  code?: SlotKitImportCode
  participantId: string
  attempts: number
  message: string
}

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  const kind = typeof value
  if (kind === 'string') return JSON.stringify(value)
  if (kind === 'number') return Number.isFinite(value as number) ? JSON.stringify(value) : 'null'
  if (kind === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item === undefined ? null : item)).join(',')}]`
  }
  if (kind === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).filter(key => record[key] !== undefined).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return 'null'
}

function fnv1a32(text: string, seed: number): string {
  let hash = seed >>> 0
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function slotKitChecksum(payload: unknown): string {
  let clean = payload
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const { checksum: _checksum, ...rest } = payload as Record<string, unknown>
    clean = rest
  }
  const canonical = canonicalJson(clean)
  return `${fnv1a32(canonical, 0x811c9dc5)}${fnv1a32(canonical, 0x9e3779b9)}`
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 40) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

function isIso(value: unknown): value is string {
  return isoDate(value) !== undefined
}

function cleanNote(value: string): string | undefined {
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 240)
  return clean || undefined
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function summaryTimestamp(summary: SessionSummary): string {
  return summary.endedAt ?? summary.startedAt
}

function sessionTaskResults(session: PilotSession, now: Date): SlotTaskResult[] {
  return session.tasks.flatMap(task => {
    if (task.status !== 'done') return []
    const assistance = task.assistance && ASSISTANCE_LEVELS.includes(task.assistance)
      ? task.assistance : 'not_completed'
    const issue = task.issue && ISSUE_LEVELS.includes(task.issue) ? task.issue : 'none'
    const note = task.note ? cleanNote(task.note) : undefined
    return [{
      id: task.id,
      status: 'done' as const,
      assistance,
      issue,
      elapsedMs: Math.min(MAX_SESSION_MS, Math.max(0, Math.round(taskElapsed(task, now)))),
      ...(note ? { note } : {}),
      signalObserved: Boolean(task.signalAt),
    }]
  })
}

export function slotTaskResultsForSession(session: PilotSession, now = new Date()): Record<string, SlotTaskResult[]> {
  if (!session.endedAt) return {}
  const results = sessionTaskResults(session, now)
  return results.length ? { [session.id]: results } : {}
}

export function buildSlotKit(
  participantId: string,
  context: { history: SessionSummary[]; scorecards: ParticipantScorecard[]; session?: PilotSession },
  now = new Date(),
  options: { redactNotes?: boolean } = {},
): PilotSlotKit | undefined {
  const participant = PILOT_ROSTER.find(item => item.id === participantId)
  if (!participant) return undefined
  const redact = Boolean(options.redactNotes)
  const attemptsById = new Map<string, SessionSummary>()
  for (const summary of context.history) {
    if (summary.participantId !== participantId || !summary.endedAt) continue
    const clean = sanitizeSessionSummary(JSON.parse(JSON.stringify(summary)))
    if (clean) attemptsById.set(clean.id, clean)
  }
  const session = context.session
  if (session?.endedAt && session.participantId === participantId && !attemptsById.has(session.id)) {
    const clean = sanitizeSessionSummary(JSON.parse(JSON.stringify(summarizeSession(session, now))))
    if (clean) attemptsById.set(clean.id, clean)
  }
  if (!attemptsById.size) return undefined
  const sorted = [...attemptsById.values()].sort((left, right) =>
    Date.parse(summaryTimestamp(right)) - Date.parse(summaryTimestamp(left)))
  const attempts: SlotAttempt[] = sorted.map(summary => {
    const rawResults = session && session.id === summary.id ? sessionTaskResults(session, now) : undefined
    const taskResults = rawResults && redact
      ? rawResults.map(task => task.note !== undefined ? { ...task, note: REDACTED_TEXT } : task)
      : rawResults
    return { summary: redact ? { ...summary, label: participant.sessionLabel } : summary, ...(taskResults?.length ? { taskResults } : {}) }
  })
  const attemptIds = new Set(attempts.map(attempt => attempt.summary.id))
  const baseCard = sanitizeScorecards(context.scorecards).find(item => item.participantId === participantId
    && (!item.sessionId || attemptIds.has(item.sessionId)))
  const card = baseCard && redact
    ? (baseCard.notes !== undefined ? { ...baseCard, notes: REDACTED_TEXT } : baseCard)
    : baseCard
  const payload: Omit<PilotSlotKit, 'checksum'> = {
    format: SLOT_KIT_FORMAT,
    version: SLOT_KIT_VERSION,
    generatedAt: now.toISOString(),
    mode: 'simulation',
    providerCalls: 0,
    emailsSent: 0,
    participantId,
    roster: cloneValue(participant),
    attempts,
    scorecard: card ?? null,
  }
  return { ...payload, checksum: slotKitChecksum(payload) }
}

function fail(code: SlotKitErrorCode): SlotKitParse {
  return { ok: false, code, message: SLOT_KIT_ERROR_LABELS[code].en }
}

function validateAttempt(
  raw: unknown,
  participant: PilotParticipantDef,
  seen: Set<string>,
): { ok: true; attempt: SlotAttempt } | { ok: false } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false }
  const input = raw as Record<string, unknown>
  if (Object.keys(input).some(key => !ATTEMPT_KEYS.has(key))) return { ok: false }
  if (!input.summary || typeof input.summary !== 'object' || Array.isArray(input.summary)) return { ok: false }
  const clean = sanitizeSessionSummary(JSON.parse(JSON.stringify(input.summary)))
  if (!clean || canonicalJson(clean) !== canonicalJson(input.summary)) return { ok: false }
  if (clean.participantId !== participant.id || !clean.endedAt) return { ok: false }
  if (clean.label !== participant.sessionLabel) return { ok: false }
  if (Date.parse(clean.endedAt) < Date.parse(clean.startedAt)) return { ok: false }
  if (clean.total !== SESSION_TASK_IDS.length) return { ok: false }
  if (seen.has(clean.id)) return { ok: false }
  seen.add(clean.id)
  let taskResults: SlotTaskResult[] | undefined
  if (input.taskResults !== undefined) {
    if (!Array.isArray(input.taskResults) || input.taskResults.length > SESSION_TASK_IDS.length) return { ok: false }
    taskResults = []
    const tasksSeen = new Set<string>()
    for (const rawTask of input.taskResults) {
      if (!rawTask || typeof rawTask !== 'object' || Array.isArray(rawTask)) return { ok: false }
      const task = rawTask as Record<string, unknown>
      if (Object.keys(task).some(key => !TASK_RESULT_KEYS.has(key))) return { ok: false }
      if (typeof task.id !== 'string' || !(SESSION_TASK_IDS as readonly string[]).includes(task.id)) return { ok: false }
      if (tasksSeen.has(task.id)) return { ok: false }
      tasksSeen.add(task.id)
      if (task.status !== 'done') return { ok: false }
      if (typeof task.assistance !== 'string' || !(ASSISTANCE_LEVELS as readonly string[]).includes(task.assistance)) return { ok: false }
      if (typeof task.issue !== 'string' || !(ISSUE_LEVELS as readonly string[]).includes(task.issue)) return { ok: false }
      if (typeof task.elapsedMs !== 'number' || !Number.isFinite(task.elapsedMs) || !Number.isInteger(task.elapsedMs)
        || task.elapsedMs < 0 || task.elapsedMs > MAX_SESSION_MS) return { ok: false }
      if (typeof task.signalObserved !== 'boolean') return { ok: false }
      let note: string | undefined
      if (task.note !== undefined) {
        if (typeof task.note !== 'string' || task.note.length > 240) return { ok: false }
        const cleaned = cleanNote(task.note)
        if (!cleaned || cleaned !== task.note) return { ok: false }
        note = cleaned
      }
      taskResults.push({
        id: task.id as SessionTaskId,
        status: 'done',
        assistance: task.assistance as SessionAssistance,
        issue: task.issue as SessionIssue,
        elapsedMs: task.elapsedMs,
        ...(note ? { note } : {}),
        signalObserved: task.signalObserved,
      })
    }
  }
  return { ok: true, attempt: { summary: clean, ...(taskResults?.length ? { taskResults } : {}) } }
}

function validateScorecard(
  raw: unknown,
  participantId: string,
  attemptIds: Set<string>,
): { ok: true; card: ParticipantScorecard | null } | { ok: false } {
  if (raw === null) return { ok: true, card: null }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false }
  const input = raw as Record<string, unknown>
  if (Object.keys(input).some(key => !SCORECARD_KEYS.has(key))) return { ok: false }
  const sanitized = sanitizeScorecards([input])
  if (sanitized.length !== 1) return { ok: false }
  const card = sanitized[0]
  if (canonicalJson(card) !== canonicalJson(input)) return { ok: false }
  if (card.participantId !== participantId) return { ok: false }
  if (card.sessionId && !attemptIds.has(card.sessionId)) return { ok: false }
  return { ok: true, card }
}

export function parseSlotKit(raw: unknown, roster: PilotParticipantDef[] = PILOT_ROSTER): SlotKitParse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('invalid_fields')
  const input = raw as Record<string, unknown>
  if (input.format !== SLOT_KIT_FORMAT) return fail('unsupported_format')
  if (Object.keys(input).some(key => !TOP_LEVEL_KEYS.has(key))) return fail('invalid_fields')
  if (input.version !== SLOT_KIT_VERSION) return fail('unsupported_format')
  if (input.mode !== 'simulation' || input.providerCalls !== 0 || input.emailsSent !== 0) return fail('invalid_fields')
  if (typeof input.checksum !== 'string' || !/^[0-9a-f]{16}$/.test(input.checksum)) return fail('invalid_fields')
  const { checksum, ...payload } = input
  if (slotKitChecksum(payload) !== checksum) return fail('checksum_mismatch')
  const participant = typeof input.participantId === 'string'
    ? roster.find(item => item.id === input.participantId) : undefined
  if (!participant) return fail('roster_mismatch')
  if (canonicalJson(input.roster) !== canonicalJson(participant)) return fail('roster_mismatch')
  if (!isIso(input.generatedAt)) return fail('invalid_fields')
  if (!Array.isArray(input.attempts)) return fail('invalid_attempt')
  if (input.attempts.length < 1 || input.attempts.length > SLOT_KIT_MAX_ATTEMPTS) return fail('no_attempts')
  const seen = new Set<string>()
  const attempts: SlotAttempt[] = []
  for (const rawAttempt of input.attempts) {
    const checked = validateAttempt(rawAttempt, participant, seen)
    if (!checked.ok) return fail('invalid_attempt')
    attempts.push(checked.attempt)
  }
  const attemptIds = new Set(attempts.map(attempt => attempt.summary.id))
  const scorecard = validateScorecard(input.scorecard, participant.id, attemptIds)
  if (!scorecard.ok) return fail('invalid_scorecard')
  return {
    ok: true,
    kit: {
      format: SLOT_KIT_FORMAT,
      version: SLOT_KIT_VERSION,
      generatedAt: input.generatedAt,
      mode: 'simulation',
      providerCalls: 0,
      emailsSent: 0,
      participantId: participant.id,
      roster: cloneValue(participant),
      attempts,
      scorecard: scorecard.card,
      checksum,
    },
  }
}

function toImportedRecord(kit: PilotSlotKit, importedAt: Date): ImportedSlotRecord {
  return {
    participantId: kit.participantId,
    importedAt: importedAt.toISOString(),
    generatedAt: kit.generatedAt,
    checksum: kit.checksum,
    checksums: [kit.checksum],
    attempts: cloneValue(kit.attempts),
    scorecard: kit.scorecard ? cloneValue(kit.scorecard) : null,
  }
}

export function sanitizeImportedRecords(raw: unknown): ImportedSlotRecord[] {
  if (!Array.isArray(raw)) return []
  const valid: ImportedSlotRecord[] = []
  const seenCodes = new Set<string>()
  for (const item of raw.slice(0, 10)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const input = item as Record<string, unknown>
    if (typeof input.participantId !== 'string' || seenCodes.has(input.participantId)) continue
    const participant = PILOT_ROSTER.find(entry => entry.id === input.participantId)
    if (!participant) continue
    if (!isIso(input.importedAt) || !isIso(input.generatedAt)) continue
    if (typeof input.checksum !== 'string' || !/^[0-9a-f]{16}$/.test(input.checksum)) continue
    const checksums = Array.isArray(input.checksums)
      ? [...new Set(input.checksums
          .filter((value): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value))
          .slice(0, 20))]
      : [input.checksum]
    if (!Array.isArray(input.attempts) || input.attempts.length < 1 || input.attempts.length > SLOT_KIT_MAX_ATTEMPTS) continue
    const seenAttempts = new Set<string>()
    const attempts: SlotAttempt[] = []
    let attemptsValid = true
    for (const rawAttempt of input.attempts) {
      const checked = validateAttempt(rawAttempt, participant, seenAttempts)
      if (!checked.ok) { attemptsValid = false; break }
      attempts.push(checked.attempt)
    }
    if (!attemptsValid) continue
    const card = validateScorecard(input.scorecard, participant.id, new Set(attempts.map(attempt => attempt.summary.id)))
    if (!card.ok) continue
    seenCodes.add(participant.id)
    valid.push({
      participantId: participant.id,
      importedAt: input.importedAt,
      generatedAt: input.generatedAt,
      checksum: input.checksum,
      checksums: checksums.length ? checksums : [input.checksum],
      attempts,
      scorecard: card.card,
    })
  }
  return PILOT_ROSTER.flatMap(participant => valid.find(record => record.participantId === participant.id) ?? [])
}

export function loadImportedSlots(raw: string | null): ImportedSlotRecord[] {
  if (!raw) return []
  try { return sanitizeImportedRecords(JSON.parse(raw)) } catch { return [] }
}

export function serializeImportedSlots(records: ImportedSlotRecord[]): string {
  return JSON.stringify(sanitizeImportedRecords(records))
}

export function pilotImportedSlotsStorageKey(scope: string): string {
  return `${scope}:pilot-imported-slots`
}

export function slotKitFilename(participantId: string): string {
  return `studio-pilot-slot-${participantId}.json`
}

export function importSlotKit(
  records: ImportedSlotRecord[],
  kit: PilotSlotKit,
  context: { history: SessionSummary[]; scorecards: ParticipantScorecard[]; now?: Date },
): SlotKitImportResult {
  const cleanRecords = sanitizeImportedRecords(records)
  const now = context.now ?? new Date()
  const existing = cleanRecords.find(record => record.participantId === kit.participantId)
  if (kit.attempts.some(attempt => !isHumanEvidence(attempt.summary))) {
    return {
      records: cleanRecords, outcome: 'conflict', code: 'not_human_evidence', participantId: kit.participantId,
      attempts: 0,
      message: `${kit.participantId} is not attested human evidence. QA dry runs and unverified records stay out of the human cohort.`,
    }
  }
  const attemptBrand = (summary: SessionSummary) => summary.brandId ?? summary.attestation?.assignedBrandId
  const brands = new Set([...(existing?.attempts ?? []), ...kit.attempts]
    .map(attempt => attemptBrand(attempt.summary)).filter((id): id is string => Boolean(id)))
  if (brands.size > 1) {
    return {
      records: cleanRecords, outcome: 'conflict', code: 'brand_conflict', participantId: kit.participantId,
      attempts: existing?.attempts.length ?? 0,
      message: `${kit.participantId} includes a different bound brand. Later attempts must stay on the first attested brand.`,
    }
  }
  if (existing && existing.checksum === kit.checksum) {
    return {
      records: cleanRecords, outcome: 'unchanged', participantId: kit.participantId,
      attempts: existing.attempts.length, message: `${kit.participantId} kit is already imported; no changes.`,
    }
  }
  const localById = new Map<string, SessionSummary>()
  for (const summary of context.history) {
    if (!summary?.id) continue
    const clean = sanitizeSessionSummary(JSON.parse(JSON.stringify(summary)))
    if (clean) localById.set(clean.id, clean)
  }
  for (const attempt of kit.attempts) {
    const local = localById.get(attempt.summary.id)
    if (local && canonicalJson(local) !== canonicalJson(attempt.summary)) {
      return {
        records: cleanRecords, outcome: 'conflict', code: 'local_conflict', participantId: kit.participantId,
        attempts: existing?.attempts.length ?? 0,
        message: `Attempt ${attempt.summary.id} for ${kit.participantId} conflicts with a local session in this workspace.`,
      }
    }
  }
  if (kit.scorecard?.sessionId) {
    const localCard = sanitizeScorecards(context.scorecards).find(card =>
      card.participantId === kit.participantId && card.sessionId === kit.scorecard?.sessionId)
    if (localCard && canonicalJson(localCard) !== canonicalJson(kit.scorecard)) {
      return {
        records: cleanRecords, outcome: 'conflict', code: 'scorecard_conflict', participantId: kit.participantId,
        attempts: existing?.attempts.length ?? 0,
        message: `${kit.participantId} already has a different local scorecard for the same attempt. Clear the local scorecard or import into a fresh facilitator workspace.`,
      }
    }
  }
  const incoming = toImportedRecord(kit, now)
  if (!existing) {
    return {
      records: sanitizeImportedRecords([...cleanRecords, incoming]),
      outcome: 'added', participantId: kit.participantId, attempts: incoming.attempts.length,
      message: `Imported ${kit.participantId} · ${incoming.attempts.length} attempt(s).`,
    }
  }
  const mergedAttempts = new Map<string, SlotAttempt>()
  for (const attempt of [...existing.attempts, ...incoming.attempts]) {
    const prior = mergedAttempts.get(attempt.summary.id)
    if (prior) {
      if (canonicalJson(prior.summary) !== canonicalJson(attempt.summary)) {
        return {
          records: cleanRecords, outcome: 'conflict', code: 'local_conflict', participantId: kit.participantId,
          attempts: existing.attempts.length,
          message: `Attempt ${attempt.summary.id} for ${kit.participantId} conflicts with the previously imported kit.`,
        }
      }
      if (!prior.taskResults?.length && attempt.taskResults?.length) mergedAttempts.set(attempt.summary.id, attempt)
      continue
    }
    mergedAttempts.set(attempt.summary.id, attempt)
  }
  const attempts = [...mergedAttempts.values()].sort((left, right) =>
    Date.parse(summaryTimestamp(right.summary)) - Date.parse(summaryTimestamp(left.summary)))
  const latestId = attempts[0]?.summary.id
  const incomingCard = incoming.scorecard && (!incoming.scorecard.sessionId || incoming.scorecard.sessionId === latestId)
    ? incoming.scorecard : undefined
  const existingCard = existing.scorecard && (!existing.scorecard.sessionId || existing.scorecard.sessionId === latestId)
    ? existing.scorecard : undefined
  const incomingIsNewer = Date.parse(kit.generatedAt) >= Date.parse(existing.generatedAt)
  const scorecard = incomingIsNewer ? (incomingCard ?? existingCard ?? null) : (existingCard ?? incomingCard ?? null)
  const record: ImportedSlotRecord = {
    participantId: kit.participantId,
    importedAt: now.toISOString(),
    generatedAt: incomingIsNewer ? kit.generatedAt : existing.generatedAt,
    checksum: kit.checksum,
    checksums: [...new Set([...existing.checksums, ...incoming.checksums])],
    attempts,
    scorecard,
  }
  return {
    records: sanitizeImportedRecords([...cleanRecords.filter(item => item.participantId !== kit.participantId), record]),
    outcome: 'updated', participantId: kit.participantId, attempts: attempts.length,
    message: `Updated ${kit.participantId} · ${attempts.length} attempt(s) merged.`,
  }
}

export function removeImportedSlot(records: ImportedSlotRecord[], participantId: string): ImportedSlotRecord[] {
  return sanitizeImportedRecords(records).filter(record => record.participantId !== participantId)
}
