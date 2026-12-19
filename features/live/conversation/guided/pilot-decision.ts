import type { PilotCohortEvaluation, PilotGateKey, ScorecardCriterion } from './pilot-cohort'

export const PILOT_DECISIONS = ['proceed_hosted', 'iterate_simulation', 'narrow_scope', 'stop'] as const
export type PilotDecision = typeof PILOT_DECISIONS[number]

export const REDACTED_TEXT = '[redacted]'

export const PILOT_DECISION_LABELS: Record<PilotDecision, {
  zh: string
  en: string
  detailZh: string
  detailEn: string
}> = {
  proceed_hosted: {
    zh: '進入 hosted 試用',
    en: 'Proceed to hosted pilot',
    detailZh: '五人模擬試用門檻已達成，下一步安排 hosted 環境同 staging 準備。',
    detailEn: 'Proceed to a hosted pilot once staging (9F) and approvals are ready.',
  },
  iterate_simulation: {
    zh: '先修正再重測',
    en: 'Fix findings and re-run',
    detailZh: '保留模擬模式，先處理 P0/P1 同主要阻礙，再重跑受影響代號。',
    detailEn: 'Fix urgent issues in simulation and repeat the affected sessions.',
  },
  narrow_scope: {
    zh: '收窄試用範圍',
    en: 'Narrow the pilot scope',
    detailZh: '先聚焦最有用嘅一個品牌類型或工作流程，驗證後再擴展。',
    detailEn: 'Focus on one brand type or workflow first, then expand after validation.',
  },
  stop: {
    zh: '暫停試用',
    en: 'Pause or stop the pilot',
    detailZh: '未達到可信門檻，先停止擴展並檢視是否值得繼續。',
    detailEn: 'Pause expansion and review whether to continue.',
  },
}

export type PilotDecisionRecord = {
  decision: PilotDecision
  rationale?: string
  owner?: string
  followUp?: string
  decidedAt: string
  updatedAt: string
  basis?: DecisionBasis
}

const gateKeys: PilotGateKey[] = ['run', 'unaided', 'time', 'safety', 'ratings']
const criteria: ScorecardCriterion[] = ['accuracy', 'isolation', 'preservation', 'confidence']
type RatingRow = { participantId: string } & Partial<Record<ScorecardCriterion, number>>

type DecisionBasis = {
  recorded: number
  scorecards: number
  openFindings: number
  passed: PilotGateKey[]
  lastEvidenceAt?: string
  brands?: { participantId: string; brandId: string; playbookId: string }[]
  qaAttempts?: number
  legacyAttempts?: number
  ratings?: RatingRow[]
  criticalOpen?: number
  unresolved?: number
}

export function decisionBasis(cohort: PilotCohortEvaluation, findingUpdates: string[]): DecisionBasis {
  const dates = [...findingUpdates, ...cohort.rows.flatMap(row => [
    row.summary?.endedAt, row.scorecard?.updatedAt, row.imported?.importedAt,
  ])].flatMap(value => isoDate(value) ?? []).sort()
  const brands = cohort.rows.flatMap(row => {
    const brandId = row.summary?.brandId
    if (!brandId) return []
    return [{
      participantId: row.participant.id,
      brandId,
      playbookId: row.summary?.attestation?.playbookId ?? row.participant.playbook,
    }]
  })
  const ratings = cohort.rows.flatMap(row => {
    if (!row.summary?.endedAt || !row.scorecard) return []
    const rating: RatingRow = { participantId: row.participant.id }
    for (const key of criteria) {
      if (row.scorecard[key] !== undefined) rating[key] = row.scorecard[key]
    }
    return [rating]
  })
  return {
    recorded: cohort.run, scorecards: cohort.scorecardsComplete, openFindings: cohort.openFindings,
    passed: cohort.gates.filter(gate => gate.passed).map(gate => gate.key),
    ...(dates.length ? { lastEvidenceAt: dates.at(-1) } : {}),
    ...(brands.length ? { brands } : {}),
    qaAttempts: cohort.qaAttempts,
    legacyAttempts: cohort.legacyAttempts,
    ratings, criticalOpen: cohort.criticalFindingsOpen, unresolved: cohort.unresolvedCriticalIncidents,
  }
}

export type DecisionBasisChange = {
  participantId?: string
  kind: 'brand' | 'playbook' | 'qa' | 'unverified' | 'findings' | 'scorecards' | 'added' | 'removed' | 'retest'
    | 'gate' | 'rating' | 'sessions' | 'critical' | 'unresolved' | 'baseline'
  gate?: PilotGateKey
  criterion?: ScorecardCriterion
  from?: string
  to?: string
  findingId?: string
  brandId?: string
  attemptId?: string
  passed?: boolean
}

export function decisionBasisChanges(saved: DecisionBasis | undefined, current: DecisionBasis): DecisionBasisChange[] {
  if (!saved) return []
  const changes: DecisionBasisChange[] = []
  for (const gate of gateKeys) {
    const from = saved.passed.includes(gate)
    const to = current.passed.includes(gate)
    if (from !== to) changes.push({ kind: 'gate', gate, from: from ? 'pass' : 'fail', to: to ? 'pass' : 'fail' })
  }
  if (saved.ratings && current.ratings) {
    const codes = new Set([...saved.ratings, ...current.ratings].map(row => row.participantId))
    for (const participantId of codes) {
      const prior = saved.ratings.find(row => row.participantId === participantId)
      const next = current.ratings.find(row => row.participantId === participantId)
      for (const criterion of criteria) {
        const from = prior?.[criterion]
        const to = next?.[criterion]
        if (from !== to) changes.push({ kind: 'rating', participantId, criterion, from: from?.toString(), to: to?.toString() })
      }
    }
  } else if (!saved.ratings && current.ratings?.length) {
    changes.push({ kind: 'baseline' })
  }
  if (saved.recorded !== current.recorded) changes.push({ kind: 'sessions', from: String(saved.recorded), to: String(current.recorded) })
  if (saved.criticalOpen !== undefined && saved.criticalOpen !== current.criticalOpen) {
    changes.push({ kind: 'critical', from: String(saved.criticalOpen), to: String(current.criticalOpen) })
  }
  if (saved.unresolved !== undefined && saved.unresolved !== current.unresolved) {
    changes.push({ kind: 'unresolved', from: String(saved.unresolved), to: String(current.unresolved) })
  }
  const previous = new Map((saved.brands ?? []).map(item => [item.participantId, item]))
  const next = new Map((current.brands ?? []).map(item => [item.participantId, item]))
  for (const [participantId, item] of next) {
    const prior = previous.get(participantId)
    if (!prior) changes.push({ participantId, kind: 'added', to: `${item.brandId} (${item.playbookId})` })
    else {
      if (prior.brandId !== item.brandId) changes.push({ participantId, kind: 'brand', from: prior.brandId, to: item.brandId })
      if (prior.playbookId !== item.playbookId) changes.push({ participantId, kind: 'playbook', from: prior.playbookId, to: item.playbookId })
    }
  }
  for (const [participantId, item] of previous) {
    if (!next.has(participantId)) changes.push({ participantId, kind: 'removed', from: `${item.brandId} (${item.playbookId})` })
  }
  if ((saved.qaAttempts ?? 0) !== (current.qaAttempts ?? 0)) {
    changes.push({ kind: 'qa', from: String(saved.qaAttempts ?? 0), to: String(current.qaAttempts ?? 0) })
  }
  if ((saved.legacyAttempts ?? 0) !== (current.legacyAttempts ?? 0)) {
    changes.push({ kind: 'unverified', from: String(saved.legacyAttempts ?? 0), to: String(current.legacyAttempts ?? 0) })
  }
  if (saved.openFindings !== current.openFindings) {
    changes.push({ kind: 'findings', from: String(saved.openFindings), to: String(current.openFindings) })
  }
  if (saved.scorecards !== current.scorecards) {
    changes.push({ kind: 'scorecards', from: String(saved.scorecards), to: String(current.scorecards) })
  }
  return changes
}

export type RetestChangeSource = {
  id: string
  participantId: string
  brandId?: string
  updatedAt?: string
  provenance?: 'human' | 'qa_dry_run' | 'legacy_unverified'
  retests: { attemptId: string; at: string; passed: boolean }[]
}

export function retestDecisionChanges(decision: PilotDecisionRecord | undefined, findings: RetestChangeSource[]): DecisionBasisChange[] {
  if (!decision) return []
  const decidedAt = Date.parse(decision.updatedAt)
  if (!Number.isFinite(decidedAt)) return []
  const changes: DecisionBasisChange[] = []
  for (const finding of findings) {
    if (finding.provenance === 'qa_dry_run' || finding.provenance === 'legacy_unverified') continue
    const latest = finding.retests[finding.retests.length - 1]
    if (!latest || !latest.passed || !(Date.parse(latest.at) > decidedAt)) continue
    changes.push({
      participantId: finding.participantId,
      kind: 'retest',
      from: 'open',
      to: 'closed',
      findingId: finding.id,
      ...(finding.brandId ? { brandId: finding.brandId } : {}),
      attemptId: latest.attemptId,
      passed: true,
    })
  }
  return changes
}

export function assessPilotDecision(
  decision: PilotDecisionRecord | undefined, cohort: PilotCohortEvaluation, findings: RetestChangeSource[],
) {
  const eligible = findings.filter(item => item.provenance !== 'qa_dry_run' && item.provenance !== 'legacy_unverified')
  const basis = decisionBasis(cohort, eligible.flatMap(item => item.updatedAt ?? []))
  const differences = decisionBasisChanges(decision?.basis, basis)
  if (decision && !decision.basis && (cohort.run || cohort.openFindings)) differences.push({ kind: 'baseline' })
  const improvements = differences.filter(change => change.kind === 'rating' && change.from !== undefined
    && change.to !== undefined && Number(change.to) > Number(change.from))
  const changes = differences.filter(change => change.kind !== 'qa' && change.kind !== 'unverified' && !improvements.includes(change))
  changes.push(...retestDecisionChanges(decision, eligible))
  const status = !decision ? 'missing' : changes.length ? 'review' : 'current'
  return { basis, changes, improvements, status } as const
}

export type PilotDecisionAssessment = ReturnType<typeof assessPilotDecision>

export function decisionReviewLines(assessment: PilotDecisionAssessment) {
  return [
    assessment.status === 'review' ? '- **Review required / 需要覆核**' : '- **Decision current / 決定仍然有效**',
    ...assessment.changes.map(change => `- ${formatDecisionBasisChange(change, false)} / ${formatDecisionBasisChange(change, true)}`),
  ]
}

export function ratingLabel(criterion: ScorecardCriterion, zh: boolean) {
  return zh ? { accuracy: '準確度', isolation: '品牌隔離', preservation: '保留原稿', confidence: '信心' }[criterion]
    : { accuracy: 'Accuracy', isolation: 'Isolation', preservation: 'Preservation', confidence: 'Confidence' }[criterion]
}

export function formatDecisionBasisChange(change: DecisionBasisChange, zh: boolean): string {
  if (change.kind === 'gate' && change.gate) {
    const name = zh ? { run: '試用', unaided: '自行完成', time: '時間', safety: '安全', ratings: '評分' }[change.gate]
      : { run: 'Sessions', unaided: 'Unaided', time: 'Time', safety: 'Safety', ratings: 'Ratings' }[change.gate]
    const outcome = (value?: string) => value === 'pass' ? (zh ? '通過' : 'Pass') : (zh ? '未通過' : 'Fail')
    return `${name} · ${outcome(change.from)} → ${outcome(change.to)}`
  }
  if (change.kind === 'rating' && change.criterion) {
    return `${change.participantId} ${ratingLabel(change.criterion, zh)} ${change.from ?? '—'} → ${change.to ?? '—'}`
  }
  if (change.kind === 'baseline') return zh ? '之前嘅決定未有評分明細，請覆核。' : 'The earlier decision has no rating breakdown. Review it against the current scores.'
  if (change.kind === 'retest') {
    return zh
      ? `重測通過：${change.participantId ?? '—'} ${change.brandId ?? '未綁定品牌'} · 發現 ${change.findingId ?? '—'} · 嘗試 ${change.attemptId ?? '—'}`
      : `Retest passed: ${change.participantId ?? '—'} ${change.brandId ?? 'no brand'} · finding ${change.findingId ?? '—'} · attempt ${change.attemptId ?? '—'}`
  }
  return change.participantId
    ? `${change.participantId} ${change.kind} ${change.from ?? '—'} → ${change.to ?? '—'}`
    : `${change.kind} ${change.from ?? '—'} → ${change.to ?? '—'}`
}

function cleanBasis(raw: unknown): DecisionBasis | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const input = raw as Record<string, unknown>
  const { recorded, scorecards, openFindings, passed, lastEvidenceAt } = input as DecisionBasis
  if (![recorded, scorecards, openFindings].every(count => Number.isSafeInteger(count) && count >= 0)
    || recorded > 5 || scorecards > 5 || !Array.isArray(passed)) return undefined
  const brands = input.brands === undefined ? undefined : cleanBrands(input.brands)
  if (input.brands !== undefined && !brands) return undefined
  const bounded = (value: unknown) => value === undefined ? undefined
    : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1000 ? value : null
  const qaAttempts = bounded(input.qaAttempts)
  const legacyAttempts = bounded(input.legacyAttempts)
  const criticalOpen = bounded(input.criticalOpen)
  const unresolved = bounded(input.unresolved)
  if (qaAttempts === null || legacyAttempts === null || criticalOpen === null || unresolved === null) return undefined
  const ratings: RatingRow[] = []
  if (input.ratings !== undefined) {
    if (!Array.isArray(input.ratings) || input.ratings.length > 5) return undefined
    for (const entry of input.ratings) {
      if (!entry || typeof entry.participantId !== 'string' || !/^P0[1-5]$/.test(entry.participantId)
        || ratings.some(row => row.participantId === entry.participantId)) return undefined
      const rating: RatingRow = { participantId: entry.participantId }
      for (const criterion of criteria) {
        const score = entry[criterion]
        if (score === undefined) continue
        if (!Number.isInteger(score) || score < 1 || score > 5) return undefined
        rating[criterion] = score
      }
      ratings.push(rating)
    }
  }
  return {
    recorded, scorecards, openFindings, passed: gateKeys.filter(key => passed.includes(key)),
    ...(isoDate(lastEvidenceAt) ? { lastEvidenceAt: isoDate(lastEvidenceAt) } : {}),
    ...(brands?.length ? { brands } : {}),
    ...(qaAttempts !== undefined ? { qaAttempts } : {}),
    ...(legacyAttempts !== undefined ? { legacyAttempts } : {}),
    ...(input.ratings !== undefined ? { ratings } : {}),
    ...(criticalOpen !== undefined ? { criticalOpen } : {}),
    ...(unresolved !== undefined ? { unresolved } : {}),
  }
}

const DECISION_PLAYBOOKS = new Set(['wholesale', 'services', 'partnership', 'agency', 'saas'])

function cleanBrands(raw: unknown): NonNullable<DecisionBasis['brands']> | undefined {
  if (!Array.isArray(raw)) return undefined
  const brands: NonNullable<DecisionBasis['brands']> = []
  for (const item of raw.slice(0, 5)) {
    if (!item || typeof item !== 'object') return undefined
    const input = item as Record<string, unknown>
    if (typeof input.participantId !== 'string' || !/^P0[1-5]$/.test(input.participantId)) return undefined
    if (typeof input.brandId !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(input.brandId)) return undefined
    if (typeof input.playbookId !== 'string' || !DECISION_PLAYBOOKS.has(input.playbookId)) return undefined
    brands.push({ participantId: input.participantId, brandId: input.brandId, playbookId: input.playbookId })
  }
  return brands
}

export function canRecordDecision(
  decision: PilotDecision,
  cohort: PilotCohortEvaluation,
  options?: { sessionOpen?: boolean },
): boolean {
  const branded = cohort.rows.length === 5 && cohort.rows.every(row => Boolean(row.summary?.brandId))
  return decision !== 'proceed_hosted' || (cohort.status === 'ready' && cohort.completed === cohort.planned
    && cohort.planned === 5 && cohort.gates.every(gate => gate.passed) && !cohort.rows.some(row => row.active)
    && branded && !options?.sessionOpen)
}

export type PilotPurgeCounts = {
  currentSession: boolean
  history: number
  scorecards: number
  imported: number
  findings: number
  decision: boolean
  events: number
  feedback: number
}

export type PilotPurgeAudit = {
  at: string
  removed: PilotPurgeCounts
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return clean ? clean.slice(0, max) : undefined
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 40) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

function isDecision(value: unknown): value is PilotDecision {
  return typeof value === 'string' && (PILOT_DECISIONS as readonly string[]).includes(value)
}

export function sanitizeDecisionRecord(raw: unknown): PilotDecisionRecord | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  if (!isDecision(input.decision)) return undefined
  const updatedAt = isoDate(input.updatedAt)
  if (!updatedAt) return undefined
  const decidedAt = isoDate(input.decidedAt) ?? updatedAt
  const rationale = cleanText(input.rationale, 600)
  const owner = cleanText(input.owner, 60)
  const followUp = cleanText(input.followUp, 600)
  const basis = cleanBasis(input.basis)
  return {
    decision: input.decision,
    ...(rationale ? { rationale } : {}),
    ...(owner ? { owner } : {}),
    ...(followUp ? { followUp } : {}),
    ...(basis ? { basis } : {}),
    decidedAt,
    updatedAt,
  }
}

export function createDecisionRecord(
  input: { decision: PilotDecision; rationale?: string; owner?: string; followUp?: string; basis?: DecisionBasis },
  now = new Date(),
): PilotDecisionRecord | undefined {
  if (!isDecision(input.decision)) return undefined
  const stamp = now.toISOString()
  return sanitizeDecisionRecord({
    decision: input.decision,
    rationale: input.rationale,
    owner: input.owner,
    followUp: input.followUp,
    basis: input.basis,
    decidedAt: stamp,
    updatedAt: stamp,
  })
}

export function loadDecisionRecord(raw: string | null): PilotDecisionRecord | undefined {
  if (!raw) return undefined
  try { return sanitizeDecisionRecord(JSON.parse(raw)) } catch { return undefined }
}

export function serializeDecisionRecord(record: PilotDecisionRecord): string {
  return JSON.stringify(sanitizeDecisionRecord(record) ?? null)
}

export function pilotDecisionStorageKey(scope: string): string {
  return `${scope}:pilot-decision`
}

export function redactDecisionRecord(record: PilotDecisionRecord): PilotDecisionRecord {
  return {
    ...record,
    ...(record.rationale ? { rationale: REDACTED_TEXT } : {}),
    ...(record.owner ? { owner: REDACTED_TEXT } : {}),
    ...(record.followUp ? { followUp: REDACTED_TEXT } : {}),
  }
}

export function pilotDecisionSectionLines(record: PilotDecisionRecord, redactNotes = false, assessment?: PilotDecisionAssessment): string[] {
  const view = redactNotes ? redactDecisionRecord(record) : record
  const label = PILOT_DECISION_LABELS[view.decision]
  const lines = [
    '## Decision record / 決定紀錄',
    '',
    ...(assessment ? decisionReviewLines(assessment) : []),
    `- Decision: **${label.en}** / **${label.zh}**`,
    `- Decided: ${record.decidedAt} · updated ${record.updatedAt}`,
    ...basisLines(record),
  ]
  if (view.owner) lines.push(`- Owner: ${view.owner}`)
  if (view.rationale) lines.push(`- Rationale: ${view.rationale}`)
  if (view.followUp) lines.push(`- Follow-up: ${view.followUp}`)
  return lines
}

function basisLines(record: PilotDecisionRecord): string[] {
  const basis = record.basis
  if (!basis) return []
  const open = gateKeys.filter(key => !basis.passed.includes(key))
  return [
    `- At decision time, ${basis.recorded}/5 sessions were recorded, with ${basis.scorecards}/5 complete scorecards and ${basis.openFindings} open findings.`,
    `- ${basis.passed.length}/5 gates passed. Open gates: ${open.join(', ') || 'none'}.`,
    ...(basis.brands?.length
      ? [`- Bound brands: ${basis.brands.map(item => `${item.participantId} ${item.brandId} (${item.playbookId})`).join('; ')}.`] : []),
    ...(basis.qaAttempts !== undefined
      ? [`- QA dry runs excluded: ${basis.qaAttempts}. Unverified records excluded: ${basis.legacyAttempts ?? 0}.`] : []),
    '- Advisory only. A hosted rehearsal requires a separate staging check and approvals.',
  ]
}

export function pilotDecisionMarkdown(record: PilotDecisionRecord, redactNotes = false, assessment?: PilotDecisionAssessment): string {
  const view = redactNotes ? redactDecisionRecord(record) : record
  const label = PILOT_DECISION_LABELS[view.decision]
  const lines = [
    '# BuyerOS — Pilot decision record / 試用決定紀錄',
    '',
    ...(assessment ? decisionReviewLines(assessment) : []),
    `- Decision: **${label.en}** / **${label.zh}**`,
    `- Meaning: ${label.detailEn} / ${label.detailZh}`,
    `- Decided: ${record.decidedAt} · updated ${record.updatedAt}`,
    ...basisLines(record),
  ]
  if (view.owner) lines.push(`- Owner: ${view.owner}`)
  if (view.rationale) lines.push(`- Rationale: ${view.rationale}`)
  if (view.followUp) lines.push(`- Follow-up: ${view.followUp}`)
  lines.push(
    '',
    '- Local simulation decision record. It does not by itself approve provider calls, spending, real sending or production changes.',
  )
  return `${lines.join('\n')}\n`
}

export function sanitizePurgeAudit(raw: unknown): PilotPurgeAudit | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  const at = isoDate(input.at)
  if (!at) return undefined
  const removedRaw = input.removed && typeof input.removed === 'object' && !Array.isArray(input.removed)
    ? input.removed as Record<string, unknown> : {}
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1000, Math.max(0, Math.round(value))) : 0
  return {
    at,
    removed: {
      currentSession: removedRaw.currentSession === true,
      history: count(removedRaw.history),
      scorecards: count(removedRaw.scorecards),
      imported: count(removedRaw.imported),
      findings: count(removedRaw.findings),
      decision: removedRaw.decision === true,
      events: count(removedRaw.events),
      feedback: count(removedRaw.feedback),
    },
  }
}

export function loadPurgeAudit(raw: string | null): PilotPurgeAudit | undefined {
  if (!raw) return undefined
  try { return sanitizePurgeAudit(JSON.parse(raw)) } catch { return undefined }
}

export function serializePurgeAudit(audit: PilotPurgeAudit): string {
  return JSON.stringify(sanitizePurgeAudit(audit) ?? null)
}

export function pilotPurgeAuditStorageKey(scope: string): string {
  return `${scope}:pilot-purge-audit`
}

export function removePilotRecords(storage: Pick<Storage, 'getItem' | 'removeItem'> | undefined, keys: string[]): boolean {
  if (!storage) return false
  try {
    for (const key of keys) {
      storage.removeItem(key)
      if (storage.getItem(key) !== null) return false
    }
    return true
  } catch {
    return false
  }
}
