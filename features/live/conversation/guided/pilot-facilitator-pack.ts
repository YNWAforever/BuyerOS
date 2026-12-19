import { canonicalJson, sanitizeImportedRecords, slotKitChecksum, type ImportedSlotRecord } from './pilot-slot-kit'
import { evaluatePilotCohort, redactPilotFinding, redactPilotScorecard, sanitizeScorecards, type ParticipantScorecard } from './pilot-cohort'
import { sanitizeFindings, type PilotFinding } from './pilot-findings'
import { canRecordDecision, REDACTED_TEXT, redactDecisionRecord, sanitizeDecisionRecord, type PilotDecisionRecord } from './pilot-decision'
import { mergePilotExports, sanitizePilotExports, type PilotExportMarkers } from './pilot-run-of-show'
import { isHumanEvidence, type SessionSummary } from './pilot-session'

export const FACILITATOR_PACK_FORMAT = 'studio-pilot-facilitator-pack-v1'
export const FACILITATOR_PACK_VERSION = 1

const SAFE_ID = /^[a-zA-Z0-9_.:-]{1,120}$/
const TOP_LEVEL_KEYS = new Set([
  'format', 'version', 'generatedAt', 'mode', 'providerCalls', 'emailsSent', 'redacted',
  'scorecards', 'importedSlots', 'findings', 'decision', 'viewed', 'exports', 'checksum',
])

export type FacilitatorViewed = Record<string, string>

export type PilotFacilitatorPack = {
  format: typeof FACILITATOR_PACK_FORMAT
  version: typeof FACILITATOR_PACK_VERSION
  generatedAt: string
  mode: 'simulation'
  providerCalls: 0
  emailsSent: 0
  redacted: boolean
  scorecards: ParticipantScorecard[]
  importedSlots: ImportedSlotRecord[]
  findings: PilotFinding[]
  decision: PilotDecisionRecord | null
  viewed: FacilitatorViewed
  exports: PilotExportMarkers
  checksum: string
}

export type FacilitatorReviewState = {
  scorecards: ParticipantScorecard[]
  importedSlots: ImportedSlotRecord[]
  findings: PilotFinding[]
  decision?: PilotDecisionRecord
  viewed: FacilitatorViewed
  exports?: PilotExportMarkers
}

export type FacilitatorPackErrorCode = 'invalid_json' | 'unsupported_format' | 'invalid_fields' | 'checksum_mismatch'

export const FACILITATOR_PACK_ERROR_LABELS: Record<FacilitatorPackErrorCode, { en: string; zh: string }> = {
  invalid_json: {
    en: 'This file is not valid JSON. Export a fresh facilitator pack.',
    zh: '呢個檔案唔係有效 JSON。請重新匯出主持證據包。',
  },
  unsupported_format: {
    en: 'Unsupported facilitator pack format or version.',
    zh: '唔支援呢個主持證據包格式或版本。',
  },
  invalid_fields: {
    en: 'The facilitator pack contains missing or unexpected fields.',
    zh: '主持證據包缺少必要欄位或者包含未預期欄位。',
  },
  checksum_mismatch: {
    en: 'The facilitator pack was modified or corrupted. Nothing was imported.',
    zh: '主持證據包已被修改或者損壞，冇匯入任何資料。',
  },
}

export type FacilitatorPackParse =
  | { ok: true; pack: PilotFacilitatorPack }
  | { ok: false; code: FacilitatorPackErrorCode; message: string }

export type FacilitatorImportConflictCode =
  | 'scorecard_conflict' | 'imported_slot_conflict' | 'finding_conflict' | 'decision_conflict'

export type FacilitatorImportConflict = {
  code: FacilitatorImportConflictCode
  participantId?: string
  findingId?: string
  message: string
  local?: string
  incoming?: string
  changes?: string[]
}

export type FacilitatorMergePreview = {
  newCount: number
  identicalCount: number
  replaceCount: number
  review: FacilitatorImportConflict[]
  conflicts: FacilitatorImportConflict[]
  blocked?: 'evidence' | 'capacity' | 'selection' | 'decision'
  newCodes: { scorecards: string[]; importedSlots: string[]; findings: string[]; decision: boolean; viewed: number; exports: number }
  identicalCodes: { scorecards: string[]; importedSlots: string[]; findings: string[]; decision: boolean }
  replaceCodes: { scorecards: string[]; importedSlots: string[]; findings: string[]; decision: boolean }
  unchanged: boolean
  redacted: boolean
}

export type FacilitatorImportResult = {
  outcome: 'imported' | 'unchanged' | 'conflict'
  code?: FacilitatorImportConflictCode
  participantId?: string
  findingId?: string
  conflicts?: FacilitatorImportConflict[]
  message: string
  state: FacilitatorReviewState
}

export type FacilitatorImportAudit = {
  at: string
  outcome: 'imported' | 'unchanged' | 'conflict'
  newCount: number
  identicalCount: number
  conflicts: FacilitatorImportConflict[]
  replaced?: string[]
}

type MergeOptions = {
  allowPartial?: boolean
  useIncoming?: readonly string[]
  history?: SessionSummary[]
}

function fail(code: FacilitatorPackErrorCode): FacilitatorPackParse {
  return { ok: false, code, message: FACILITATOR_PACK_ERROR_LABELS[code].en }
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 40) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

export function sanitizeFacilitatorViewed(raw: unknown): FacilitatorViewed {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const viewed: FacilitatorViewed = {}
  for (const [id, value] of Object.entries(raw).slice(0, 50)) {
    if (!SAFE_ID.test(id)) continue
    const at = isoDate(value)
    if (at) viewed[id] = at
  }
  return viewed
}

function redactImportedRecord(record: ImportedSlotRecord): ImportedSlotRecord {
  return {
    ...record,
    scorecard: record.scorecard ? redactPilotScorecard(record.scorecard) : null,
    attempts: record.attempts.map(attempt => ({
      ...attempt,
      ...(attempt.taskResults
        ? { taskResults: attempt.taskResults.map(task => task.note !== undefined ? { ...task, note: REDACTED_TEXT } : task) }
        : {}),
    })),
  }
}

export function buildFacilitatorPack(
  state: FacilitatorReviewState,
  now = new Date(),
  options: { redactNotes?: boolean } = {},
): PilotFacilitatorPack {
  const redact = Boolean(options.redactNotes)
  const scorecards = sanitizeScorecards(state.scorecards)
  const importedSlots = sanitizeImportedRecords(state.importedSlots)
  const findings = sanitizeFindings(state.findings)
  const decision = state.decision ? sanitizeDecisionRecord(state.decision) ?? null : null
  const viewed = sanitizeFacilitatorViewed(state.viewed)
  const payload: Omit<PilotFacilitatorPack, 'checksum'> = {
    format: FACILITATOR_PACK_FORMAT,
    version: FACILITATOR_PACK_VERSION,
    generatedAt: now.toISOString(),
    mode: 'simulation' as const,
    providerCalls: 0 as const,
    emailsSent: 0 as const,
    redacted: redact,
    scorecards: redact ? scorecards.map(redactPilotScorecard) : scorecards,
    importedSlots: redact ? importedSlots.map(redactImportedRecord) : importedSlots,
    findings: redact ? findings.map(redactPilotFinding) : findings,
    decision: decision ? (redact ? redactDecisionRecord(decision) : decision) : null,
    viewed,
    exports: sanitizePilotExports(state.exports),
  }
  return { ...payload, checksum: slotKitChecksum(payload) }
}

function strictScorecards(raw: unknown): ParticipantScorecard[] | undefined {
  if (!Array.isArray(raw) || raw.length > 50) return undefined
  const clean = sanitizeScorecards(raw)
  if (clean.length !== raw.length) return undefined
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
    const participantId = (item as Record<string, unknown>).participantId
    const match = clean.find(card => card.participantId === participantId)
    if (!match || canonicalJson(match) !== canonicalJson(item)) return undefined
  }
  return clean
}

function strictImportedSlots(raw: unknown): ImportedSlotRecord[] | undefined {
  if (!Array.isArray(raw) || raw.length > 5) return undefined
  const clean = sanitizeImportedRecords(raw)
  if (clean.length !== raw.length) return undefined
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
    const participantId = (item as Record<string, unknown>).participantId
    const match = clean.find(record => record.participantId === participantId)
    if (!match || canonicalJson(match) !== canonicalJson(item)) return undefined
  }
  return clean
}

function strictFindings(raw: unknown): PilotFinding[] | undefined {
  if (!Array.isArray(raw) || raw.length > 200) return undefined
  const clean = sanitizeFindings(raw)
  if (clean.length !== raw.length) return undefined
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
    const id = (item as Record<string, unknown>).id
    const match = clean.find(finding => finding.id === id)
    if (!match || canonicalJson(match) !== canonicalJson(item)) return undefined
  }
  return clean
}

export function parseFacilitatorPack(raw: unknown): FacilitatorPackParse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('invalid_fields')
  const input = raw as Record<string, unknown>
  if (input.format !== FACILITATOR_PACK_FORMAT) return fail('unsupported_format')
  if (Object.keys(input).some(key => !TOP_LEVEL_KEYS.has(key))) return fail('invalid_fields')
  if (input.version !== FACILITATOR_PACK_VERSION) return fail('unsupported_format')
  if (input.mode !== 'simulation' || input.providerCalls !== 0 || input.emailsSent !== 0) return fail('invalid_fields')
  if (typeof input.redacted !== 'boolean') return fail('invalid_fields')
  const generatedAt = isoDate(input.generatedAt)
  if (!generatedAt) return fail('invalid_fields')
  if (typeof input.checksum !== 'string' || !/^[0-9a-f]{16}$/.test(input.checksum)) return fail('invalid_fields')
  const { checksum, ...payload } = input
  if (slotKitChecksum(payload) !== checksum) return fail('checksum_mismatch')
  const scorecards = strictScorecards(input.scorecards)
  if (!scorecards) return fail('invalid_fields')
  const importedSlots = strictImportedSlots(input.importedSlots)
  if (!importedSlots) return fail('invalid_fields')
  const findings = strictFindings(input.findings)
  if (!findings) return fail('invalid_fields')
  let decision: PilotDecisionRecord | null = null
  if (input.decision !== null) {
    const cleanDecision = sanitizeDecisionRecord(input.decision)
    if (!cleanDecision || canonicalJson(cleanDecision) !== canonicalJson(input.decision)) return fail('invalid_fields')
    decision = cleanDecision
  }
  const rawViewed = input.viewed
  if (!rawViewed || typeof rawViewed !== 'object' || Array.isArray(rawViewed)) return fail('invalid_fields')
  if (Object.keys(rawViewed as Record<string, unknown>).length > 50) return fail('invalid_fields')
  const viewed = sanitizeFacilitatorViewed(rawViewed)
  if (canonicalJson(viewed) !== canonicalJson(rawViewed)) return fail('invalid_fields')
  let exports: PilotExportMarkers = {}
  if (input.exports !== undefined) {
    if (!input.exports || typeof input.exports !== 'object' || Array.isArray(input.exports)) return fail('invalid_fields')
    exports = sanitizePilotExports(input.exports)
    if (canonicalJson(exports) !== canonicalJson(input.exports)) return fail('invalid_fields')
  }
  return {
    ok: true,
    pack: {
      format: FACILITATOR_PACK_FORMAT,
      version: FACILITATOR_PACK_VERSION,
      generatedAt,
      mode: 'simulation',
      providerCalls: 0,
      emailsSent: 0,
      redacted: input.redacted,
      scorecards,
      importedSlots,
      findings,
      decision,
      viewed,
      exports,
      checksum,
    },
  }
}

export function normalizedReview(state: FacilitatorReviewState) {
  return {
    scorecards: sanitizeScorecards(state.scorecards),
    importedSlots: sanitizeImportedRecords(state.importedSlots),
    findings: sanitizeFindings(state.findings),
    decision: state.decision ? sanitizeDecisionRecord(state.decision) ?? null : null,
    viewed: sanitizeFacilitatorViewed(state.viewed),
    exports: sanitizePilotExports(state.exports),
  }
}

export function facilitatorPackChecksum(pack: Omit<PilotFacilitatorPack, 'checksum'> | PilotFacilitatorPack): string {
  return slotKitChecksum(pack)
}

function scorecardSummary(card: ParticipantScorecard): string {
  return `updated ${card.updatedAt ?? '—'} · accuracy ${card.accuracy ?? '—'} · isolation ${card.isolation ?? '—'} · preservation ${card.preservation ?? '—'} · confidence ${card.confidence ?? '—'}`
}

function findingSummary(finding: PilotFinding): string {
  return `state ${finding.state} · retests ${finding.retests.length} · updated ${finding.updatedAt}`
}

function changedFields(local: Record<string, unknown>, incoming: Record<string, unknown>) {
  return [...new Set([...Object.keys(local), ...Object.keys(incoming)])]
    .filter(field => canonicalJson(local[field]) !== canonicalJson(incoming[field]))
}

export function facilitatorConflictKey(conflict: FacilitatorImportConflict) {
  return `${conflict.code}:${conflict.findingId ?? conflict.participantId ?? 'decision'}`
}

type Review = ReturnType<typeof normalizedReview>

function compatibleEvidence(before: Review, after: Review, pack: PilotFacilitatorPack, history: SessionSummary[]) {
  const attempts = new Map(history.map(summary => [summary.id, summary]))
  const incomingIds = new Set(pack.importedSlots.flatMap(slot => slot.attempts.map(item => item.summary.id)))
  const brands = new Map<string, string>()
  const matchesBrand = (code: string, brand?: string) => {
    if (!brand) return true
    if (brands.has(code)) return brands.get(code) === brand
    brands.set(code, brand)
    return true
  }
  for (const summary of history) {
    if (summary.participantId && isHumanEvidence(summary)
      && !matchesBrand(summary.participantId, summary.attestation?.assignedBrandId)) return false
  }
  for (const slot of after.importedSlots) {
    const previous = before.importedSlots.find(item => item.participantId === slot.participantId)
    if (previous?.attempts.some(prior => !slot.attempts.some(attempt =>
      canonicalJson(attempt.summary) === canonicalJson(prior.summary)))) return false
    for (const { summary } of slot.attempts) {
      const existing = attempts.get(summary.id)
      if (!isHumanEvidence(summary) || summary.participantId !== slot.participantId
        || !matchesBrand(slot.participantId, summary.attestation?.assignedBrandId)
        || (existing && canonicalJson(existing) !== canonicalJson(summary))) return false
      attempts.set(summary.id, summary)
    }
  }
  const matchesAttempt = (code: string, id: string, brand?: string) => {
    const attempt = attempts.get(id)
    return attempt?.endedAt && isHumanEvidence(attempt) && attempt.participantId === code
      && (!brand || attempt.attestation?.assignedBrandId === brand)
  }
  for (const card of after.scorecards) {
    const prior = before.scorecards.find(item => item.participantId === card.participantId)
      ?? before.importedSlots.find(slot => slot.participantId === card.participantId)?.scorecard
    if (prior?.brandId && prior.brandId !== card.brandId) return false
    if (prior?.sessionId && prior.sessionId !== card.sessionId && (!card.sessionId
      || !matchesAttempt(card.participantId, card.sessionId, card.brandId))) return false
  }
  for (const card of [...after.scorecards, ...after.importedSlots.flatMap(slot => slot.scorecard ?? [])]) {
    if (!matchesBrand(card.participantId, card.brandId)) return false
    if (card.sessionId && (attempts.has(card.sessionId) || incomingIds.has(card.sessionId))
      && !matchesAttempt(card.participantId, card.sessionId, card.brandId)) return false
  }
  for (const finding of after.findings) {
    const prior = before.findings.find(item => item.id === finding.id)
    if (prior && (prior.participantId !== finding.participantId || prior.provenance !== finding.provenance
      || prior.brandId !== finding.brandId || prior.playbookId !== finding.playbookId
      || prior.sourceAttemptId !== finding.sourceAttemptId)) return false
    if (finding.provenance === 'qa_dry_run' || finding.provenance === 'legacy_unverified') continue
    if (!matchesBrand(finding.participantId, finding.brandId)) return false
    const references = [finding.sourceAttemptId, ...finding.retests.map(retest => retest.attemptId)]
    if (references.some(id => id && (attempts.has(id) || incomingIds.has(id))
      && !matchesAttempt(finding.participantId, id, finding.brandId))) return false
  }
  return true
}

function planMerge(local: FacilitatorReviewState, pack: PilotFacilitatorPack, options: MergeOptions) {
  const before = normalizedReview(local)
  const review: FacilitatorImportConflict[] = []
  const newCodes: FacilitatorMergePreview['newCodes'] = { scorecards: [], importedSlots: [], findings: [], decision: false, viewed: 0, exports: 0 }
  const identicalCodes: FacilitatorMergePreview['identicalCodes'] = { scorecards: [], importedSlots: [], findings: [], decision: false }
  const replaceCodes: FacilitatorMergePreview['replaceCodes'] = { scorecards: [], importedSlots: [], findings: [], decision: false }
  for (const card of pack.scorecards) {
    const embedded = before.importedSlots.find(slot => slot.participantId === card.participantId)?.scorecard
    const existing = before.scorecards.find(item => item.participantId === card.participantId)
      ?? (embedded && canonicalJson(embedded) !== canonicalJson(card) ? embedded : undefined)
    if (!existing) newCodes.scorecards.push(card.participantId)
    else if (canonicalJson(existing) === canonicalJson(card)) identicalCodes.scorecards.push(card.participantId)
    else review.push({
      code: 'scorecard_conflict', participantId: card.participantId,
      message: `Conflicting scorecard for ${card.participantId}. Local review data was not changed.`,
      local: scorecardSummary(existing), incoming: scorecardSummary(card),
      changes: changedFields(existing, card),
    })
  }
  for (const record of pack.importedSlots) {
    const existing = before.importedSlots.find(item => item.participantId === record.participantId)
    if (!existing) newCodes.importedSlots.push(record.participantId)
    else if (canonicalJson(existing) === canonicalJson(record)) identicalCodes.importedSlots.push(record.participantId)
    else review.push({
      code: 'imported_slot_conflict', participantId: record.participantId,
      message: `Conflicting imported slot for ${record.participantId}. Local review data was not changed.`,
      local: `checksum ${existing.checksum} · imported ${existing.importedAt}`,
      incoming: `checksum ${record.checksum} · imported ${record.importedAt}`,
      changes: changedFields(existing, record),
    })
  }
  for (const finding of pack.findings) {
    const existing = before.findings.find(item => item.id === finding.id)
    if (!existing) newCodes.findings.push(finding.id)
    else if (canonicalJson(existing) === canonicalJson(finding)) identicalCodes.findings.push(finding.id)
    else review.push({
      code: 'finding_conflict', findingId: finding.id, participantId: finding.participantId,
      message: `Conflicting finding ${finding.id} for ${finding.participantId} (including retests). Local review data was not changed.`,
      local: findingSummary(existing), incoming: findingSummary(finding),
      changes: changedFields(existing, finding),
    })
  }
  if (pack.decision) {
    if (!before.decision) newCodes.decision = true
    else if (canonicalJson(before.decision) === canonicalJson(pack.decision)) identicalCodes.decision = true
    else review.push({
      code: 'decision_conflict',
      message: 'Conflicting saved decision record. Local review data was not changed.',
      local: `${before.decision.decision} · updated ${before.decision.updatedAt}`,
      incoming: `${pack.decision.decision} · updated ${pack.decision.updatedAt}`,
      changes: changedFields(before.decision, pack.decision),
    })
  }
  const selected = new Set(options.useIncoming)
  const conflicts = review.filter(item => {
    if (!selected.has(facilitatorConflictKey(item))) return true
    if (item.code === 'scorecard_conflict') replaceCodes.scorecards.push(item.participantId!)
    if (item.code === 'imported_slot_conflict') replaceCodes.importedSlots.push(item.participantId!)
    if (item.code === 'finding_conflict') replaceCodes.findings.push(item.findingId!)
    if (item.code === 'decision_conflict') replaceCodes.decision = true
    return false
  })
  const replaceCount = review.length - conflicts.length
  const mergedViewed: FacilitatorViewed = { ...before.viewed }
  for (const [id, at] of Object.entries(pack.viewed)) {
    if (conflicts.some(item => item.findingId === id)) continue
    if (!mergedViewed[id] || Date.parse(at) > Date.parse(mergedViewed[id])) mergedViewed[id] = at
  }
  newCodes.viewed = Object.keys(mergedViewed).filter(id => mergedViewed[id] !== before.viewed[id]).length
  const mergedExports = mergePilotExports(before.exports, pack.exports)
  newCodes.exports = Object.keys(mergedExports).filter(kind => canonicalJson(mergedExports[kind as keyof PilotExportMarkers]) !== canonicalJson(before.exports[kind as keyof PilotExportMarkers])).length
  const newCount = newCodes.scorecards.length + newCodes.importedSlots.length + newCodes.findings.length
    + (newCodes.decision ? 1 : 0) + newCodes.viewed + newCodes.exports
  const identicalCount = identicalCodes.scorecards.length + identicalCodes.importedSlots.length
    + identicalCodes.findings.length + (identicalCodes.decision ? 1 : 0)
  const merge = <RecordType>(current: RecordType[], incoming: RecordType[], identify: (item: RecordType) => string, replacements: string[]) => {
    const records = new Map(current.map(item => [identify(item), item]))
    for (const item of incoming) {
      const id = identify(item)
      if (!records.has(id) || replacements.includes(id)) records.set(id, item)
    }
    return [...records.values()]
  }
  const after = normalizedReview({
    scorecards: merge(before.scorecards, pack.scorecards.filter(item =>
      newCodes.scorecards.includes(item.participantId) || replaceCodes.scorecards.includes(item.participantId)),
      item => item.participantId, replaceCodes.scorecards),
    importedSlots: merge(before.importedSlots, pack.importedSlots, item => item.participantId, replaceCodes.importedSlots),
    findings: merge(before.findings, pack.findings, item => item.id, replaceCodes.findings),
    decision: (replaceCodes.decision ? pack.decision : before.decision ?? pack.decision) ?? undefined,
    viewed: mergedViewed,
    exports: mergedExports,
  })
  const history = options.history ?? []
  const preview: FacilitatorMergePreview = {
    newCount, identicalCount, replaceCount, review, conflicts, newCodes, identicalCodes, replaceCodes,
    unchanged: newCount === 0 && replaceCount === 0, redacted: pack.redacted,
  }
  if (replaceCount !== selected.size) preview.blocked = 'selection'
  else if (after.findings.length !== before.findings.length + newCodes.findings.length
    || Object.keys(after.viewed).length !== Object.keys(mergedViewed).length) preview.blocked = 'capacity'
  else if (conflicts.some(item => item.code === 'scorecard_conflict'
    && replaceCodes.importedSlots.includes(item.participantId!)
    && !before.scorecards.some(card => card.participantId === item.participantId)
    && canonicalJson(before.importedSlots.find(slot => slot.participantId === item.participantId)?.scorecard)
      !== canonicalJson(after.importedSlots.find(slot => slot.participantId === item.participantId)?.scorecard))) preview.blocked = 'evidence'
  else if (!compatibleEvidence(before, after, pack, history)) preview.blocked = 'evidence'
  else if ((newCodes.decision || replaceCodes.decision) && after.decision?.decision === 'proceed_hosted'
    && !canRecordDecision('proceed_hosted', evaluatePilotCohort(history, after.scorecards, undefined, undefined, after.importedSlots, after.findings),
      { sessionOpen: history.some(item => !item.endedAt) })) preview.blocked = 'decision'
  return { before, after, preview }
}

export function previewFacilitatorPack(local: FacilitatorReviewState, pack: PilotFacilitatorPack, options: MergeOptions = {}): FacilitatorMergePreview {
  return planMerge(local, pack, options).preview
}

export function importFacilitatorPack(
  local: FacilitatorReviewState,
  pack: PilotFacilitatorPack,
  options: MergeOptions = {},
): FacilitatorImportResult {
  const { before, after, preview } = planMerge(local, pack, options)
  const stateOf = (): FacilitatorReviewState => ({
    scorecards: before.scorecards,
    importedSlots: before.importedSlots,
    findings: before.findings,
    ...(before.decision ? { decision: before.decision } : {}),
    viewed: before.viewed,
    exports: before.exports,
  })
  if (preview.conflicts.length > 0 && !options.allowPartial) {
    const first = preview.conflicts[0]
    return {
      outcome: 'conflict', code: first.code,
      ...(first.participantId ? { participantId: first.participantId } : {}),
      ...(first.findingId ? { findingId: first.findingId } : {}),
      conflicts: preview.conflicts,
      message: first.message,
      state: stateOf(),
    }
  }
  if (preview.blocked) {
    return { outcome: 'conflict', conflicts: preview.conflicts, state: stateOf(),
      message: 'The selected records cannot be merged safely. Local review data is unchanged.' }
  }
  const { scorecards, importedSlots, findings, decision, viewed, exports } = after
  const conflicts = preview.conflicts
  if (canonicalJson(before) === canonicalJson(after)) {
    return {
      outcome: 'unchanged',
      ...(conflicts.length ? { conflicts } : {}),
      message: conflicts.length
        ? `Facilitator pack already matches local records; ${conflicts.length} conflict(s) kept local.`
        : 'Facilitator pack already matches local review data.',
      state: stateOf(),
    }
  }
  return {
    outcome: 'imported',
    ...(conflicts.length ? { conflicts } : {}),
    message: preview.replaceCount
      ? `Imported facilitator pack. Added ${preview.newCount}, replaced ${preview.replaceCount}, kept local ${conflicts.length}.`
      : conflicts.length
      ? `Imported facilitator pack: ${preview.newCount} safe addition(s); ${conflicts.length} conflict(s) kept local.`
      : `Imported facilitator pack: ${scorecards.length} scorecard(s), ${importedSlots.length} imported kit(s), ${findings.length} finding(s).`,
    state: {
      scorecards,
      importedSlots,
      findings,
      ...(decision ? { decision } : {}),
      viewed,
      exports,
    },
  }
}

export function pilotPackImportStorageKey(scope: string): string {
  return `${scope}:pilot-pack-import`
}

function sanitizeConflicts(raw: unknown): FacilitatorImportConflict[] {
  if (!Array.isArray(raw)) return []
  const allowed = new Set<FacilitatorImportConflictCode>(['scorecard_conflict', 'imported_slot_conflict', 'finding_conflict', 'decision_conflict'])
  return raw.slice(0, 211).flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const input = item as Record<string, unknown>
    if (typeof input.code !== 'string' || !allowed.has(input.code as FacilitatorImportConflictCode)) return []
    if (typeof input.message !== 'string') return []
    return [{
      code: input.code as FacilitatorImportConflictCode,
      ...(typeof input.participantId === 'string' ? { participantId: input.participantId } : {}),
      ...(typeof input.findingId === 'string' ? { findingId: input.findingId } : {}),
      message: input.message.slice(0, 240),
      ...(typeof input.local === 'string' ? { local: input.local.slice(0, 240) } : {}),
      ...(typeof input.incoming === 'string' ? { incoming: input.incoming.slice(0, 240) } : {}),
    }]
  })
}

export function sanitizeFacilitatorImportAudit(raw: unknown): FacilitatorImportAudit | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  const at = isoDate(input.at)
  if (!at) return undefined
  if (input.outcome !== 'imported' && input.outcome !== 'unchanged' && input.outcome !== 'conflict') return undefined
  const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1000 ? value : 0
  return {
    at,
    outcome: input.outcome,
    newCount: count(input.newCount),
    identicalCount: count(input.identicalCount),
    conflicts: sanitizeConflicts(input.conflicts),
    ...(Array.isArray(input.replaced) ? { replaced: input.replaced.slice(0, 211).filter((id): id is string =>
      typeof id === 'string' && (/^(?:(?:scorecard|imported_slot)_conflict:P0[1-5]|decision_conflict:decision)$/.test(id)
        || (id.startsWith('finding_conflict:') && SAFE_ID.test(id.slice('finding_conflict:'.length))))) } : {}),
  }
}

export function loadFacilitatorImportAudit(raw: string | null): FacilitatorImportAudit | undefined {
  if (!raw) return undefined
  try { return sanitizeFacilitatorImportAudit(JSON.parse(raw)) } catch { return undefined }
}

export function serializeFacilitatorImportAudit(audit: FacilitatorImportAudit): string {
  return JSON.stringify(sanitizeFacilitatorImportAudit(audit) ?? null)
}
