import { SESSION_TASK_IDS, type SessionTaskId } from './pilot-session'

export const FINDING_SEVERITIES = ['p0', 'p1', 'p2', 'p3'] as const
export const FINDING_CATEGORIES = [
  'planner', 'citation', 'isolation', 'claims', 'draft_preservation', 'translation', 'usability', 'recovery', 'other',
] as const
export const FINDING_STATES = ['open', 'fixing', 'fixed', 'closed'] as const

export type FindingSeverity = typeof FINDING_SEVERITIES[number]
export type FindingCategory = typeof FINDING_CATEGORIES[number]
export type FindingState = typeof FINDING_STATES[number]

export const FINDING_SEVERITY_LABELS: Record<FindingSeverity, { zh: string; en: string }> = {
  p0: { zh: 'P0 嚴重 · 暫停', en: 'P0 critical · stop' },
  p1: { zh: 'P1 高 · 下一位前修正', en: 'P1 high · fix before next' },
  p2: { zh: 'P2 中 · 收集', en: 'P2 medium · batch' },
  p3: { zh: 'P3 低 · 收集', en: 'P3 low · batch' },
}

export const FINDING_CATEGORY_LABELS: Record<FindingCategory, { zh: string; en: string }> = {
  planner: { zh: '規劃器', en: 'Planner' },
  citation: { zh: '引用', en: 'Citation' },
  isolation: { zh: '品牌隔離', en: 'Isolation' },
  claims: { zh: '聲明限制', en: 'Claims' },
  draft_preservation: { zh: '草稿保留', en: 'Draft preservation' },
  translation: { zh: '雙語準確度', en: 'Bilingual accuracy' },
  usability: { zh: '介面清晰度', en: 'Usability & labels' },
  recovery: { zh: '復原同保留', en: 'Recovery & preservation' },
  other: { zh: '其他', en: 'Other' },
}

export const FINDING_STATE_LABELS: Record<FindingState, { zh: string; en: string }> = {
  open: { zh: '待處理', en: 'Open' },
  fixing: { zh: '修正中', en: 'Fix in progress' },
  fixed: { zh: '已修正 · 待重測', en: 'Fixed · awaiting retest' },
  closed: { zh: '重測通過', en: 'Retest passed' },
}

export type PilotRetest = {
  attemptId: string
  at: string
  passed: boolean
  note?: string
}

export type PilotFinding = {
  id: string
  participantId: string
  taskId?: SessionTaskId
  brandId?: string
  playbookId?: string
  provenance?: 'human' | 'qa_dry_run' | 'legacy_unverified'
  category: FindingCategory
  severity: FindingSeverity
  title: string
  detail?: string
  owner?: string
  state: FindingState
  sourceAttemptId?: string
  sourceAttemptAt?: string
  fixNote?: string
  createdAt: string
  updatedAt: string
  fixedAt?: string
  closedAt?: string
  retests: PilotRetest[]
}

export type FindingMutationError =
  | 'not_found' | 'fix_note_required' | 'invalid_state' | 'retest_attempt_required'

export type FindingMutation = {
  findings: PilotFinding[]
  ok: boolean
  error?: FindingMutationError
}

const SAFE_ID = /^[a-zA-Z0-9_.:-]{1,120}$/
const PARTICIPANT_ID = /^P0[1-5]$/
const MAX_FINDINGS = 200
const MAX_RETESTS = 20
const MAX_SESSION_MS = 24 * 60 * 60 * 1000
const PLAYBOOK_IDS = new Set(['wholesale', 'services', 'partnership', 'agency', 'saas'])
const PROVENANCE = new Set(['human', 'qa_dry_run', 'legacy_unverified'])

function optionalId(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_ID.test(value) ? value : undefined
}

export function findingExcludedFromHumanGate(finding: Pick<PilotFinding, 'provenance'>): boolean {
  return finding.provenance === 'qa_dry_run' || finding.provenance === 'legacy_unverified'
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

function isTaskId(value: unknown): value is SessionTaskId {
  return typeof value === 'string' && (SESSION_TASK_IDS as readonly string[]).includes(value)
}

function isSeverity(value: unknown): value is FindingSeverity {
  return typeof value === 'string' && (FINDING_SEVERITIES as readonly string[]).includes(value)
}

function isCategory(value: unknown): value is FindingCategory {
  return typeof value === 'string' && (FINDING_CATEGORIES as readonly string[]).includes(value)
}

function isState(value: unknown): value is FindingState {
  return typeof value === 'string' && (FINDING_STATES as readonly string[]).includes(value)
}

export function isCriticalFinding(finding: Pick<PilotFinding, 'severity'>): boolean {
  return finding.severity === 'p0' || finding.severity === 'p1'
}

function newFindingId(now: Date): string {
  const suffix = globalThis.crypto?.randomUUID?.()
    ?? `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `finding-${suffix}`
}

function severityRank(severity: FindingSeverity): number {
  return FINDING_SEVERITIES.indexOf(severity)
}

function sortFindings(findings: PilotFinding[]): PilotFinding[] {
  return [...findings].sort((left, right) => {
    const bySeverity = severityRank(left.severity) - severityRank(right.severity)
    if (bySeverity !== 0) return bySeverity
    return Date.parse(right.createdAt) - Date.parse(left.createdAt)
  })
}

export function sanitizeFindings(raw: unknown): PilotFinding[] {
  if (!Array.isArray(raw)) return []
  const byId = new Map<string, PilotFinding>()
  for (const item of raw.slice(0, MAX_FINDINGS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const input = item as Record<string, unknown>
    if (typeof input.id !== 'string' || !SAFE_ID.test(input.id)) continue
    if (typeof input.participantId !== 'string' || !PARTICIPANT_ID.test(input.participantId)) continue
    if (!isCategory(input.category) || !isSeverity(input.severity) || !isState(input.state)) continue
    const title = cleanText(input.title, 120)
    const createdAt = isoDate(input.createdAt)
    if (!title || !createdAt) continue
    const retests: PilotRetest[] = []
    if (Array.isArray(input.retests)) {
      for (const rawRetest of input.retests.slice(0, MAX_RETESTS)) {
        if (!rawRetest || typeof rawRetest !== 'object' || Array.isArray(rawRetest)) continue
        const retest = rawRetest as Record<string, unknown>
        if (typeof retest.attemptId !== 'string' || !SAFE_ID.test(retest.attemptId)) continue
        const at = isoDate(retest.at)
        if (!at || typeof retest.passed !== 'boolean') continue
        const note = cleanText(retest.note, 240)
        retests.push({ attemptId: retest.attemptId, at, passed: retest.passed, ...(note ? { note } : {}) })
      }
    }
    const taskId = isTaskId(input.taskId) ? input.taskId : undefined
    const detail = cleanText(input.detail, 300)
    const owner = cleanText(input.owner, 60)
    const sourceAttemptId = typeof input.sourceAttemptId === 'string' && SAFE_ID.test(input.sourceAttemptId)
      ? input.sourceAttemptId : undefined
    const sourceAttemptAt = isoDate(input.sourceAttemptAt)
    const brandId = optionalId(input.brandId)
    const playbookId = typeof input.playbookId === 'string' && PLAYBOOK_IDS.has(input.playbookId) ? input.playbookId : undefined
    const provenance = typeof input.provenance === 'string' && PROVENANCE.has(input.provenance)
      ? input.provenance as PilotFinding['provenance'] : undefined
    const fixNote = cleanText(input.fixNote, 300)
    const fixedAt = isoDate(input.fixedAt)
    const closedAt = isoDate(input.closedAt)
    const finding: PilotFinding = {
      id: input.id,
      participantId: input.participantId,
      ...(taskId ? { taskId } : {}),
      category: input.category,
      severity: input.severity,
      title,
      ...(detail ? { detail } : {}),
      ...(owner ? { owner } : {}),
      state: input.state,
      ...(sourceAttemptId ? { sourceAttemptId } : {}),
      ...(sourceAttemptAt ? { sourceAttemptAt } : {}),
      ...(brandId ? { brandId } : {}),
      ...(playbookId ? { playbookId } : {}),
      ...(provenance ? { provenance } : {}),
      ...(fixNote ? { fixNote } : {}),
      createdAt,
      updatedAt: isoDate(input.updatedAt) ?? createdAt,
      ...(fixedAt ? { fixedAt } : {}),
      ...(closedAt ? { closedAt } : {}),
      retests,
    }
    byId.set(finding.id, finding)
  }
  return sortFindings([...byId.values()])
}

export function loadFindings(raw: string | null): PilotFinding[] {
  if (!raw) return []
  try { return sanitizeFindings(JSON.parse(raw)) } catch { return [] }
}

export function serializeFindings(findings: PilotFinding[]): string {
  return JSON.stringify(sanitizeFindings(findings))
}

export function pilotFindingsStorageKey(scope: string): string {
  return `${scope}:pilot-findings`
}

export function createFinding(
  input: {
    participantId: string
    taskId?: SessionTaskId | ''
    category: FindingCategory
    severity: FindingSeverity
    title: string
    detail?: string
    owner?: string
    sourceAttemptId?: string
    sourceAttemptAt?: string
    brandId?: string
    playbookId?: string
    provenance?: PilotFinding['provenance']
  },
  now = new Date(),
): PilotFinding | undefined {
  if (!PARTICIPANT_ID.test(input.participantId)) return undefined
  if (!isCategory(input.category) || !isSeverity(input.severity)) return undefined
  const title = cleanText(input.title, 120)
  if (!title) return undefined
  const stamp = now.toISOString()
  const taskId = input.taskId && isTaskId(input.taskId) ? input.taskId : undefined
  const detail = cleanText(input.detail, 300)
  const owner = cleanText(input.owner, 60)
  const sourceAttemptId = input.sourceAttemptId && SAFE_ID.test(input.sourceAttemptId) ? input.sourceAttemptId : undefined
  const sourceAttemptAt = isoDate(input.sourceAttemptAt)
  const brandId = optionalId(input.brandId)
  const playbookId = input.playbookId && PLAYBOOK_IDS.has(input.playbookId) ? input.playbookId : undefined
  const provenance = input.provenance && PROVENANCE.has(input.provenance) ? input.provenance : undefined
  return {
    id: newFindingId(now),
    participantId: input.participantId,
    ...(taskId ? { taskId } : {}),
    category: input.category,
    severity: input.severity,
    title,
    ...(detail ? { detail } : {}),
    ...(owner ? { owner } : {}),
    state: 'open',
    ...(sourceAttemptId ? { sourceAttemptId } : {}),
    ...(sourceAttemptAt ? { sourceAttemptAt } : {}),
    ...(brandId ? { brandId } : {}),
    ...(playbookId ? { playbookId } : {}),
    ...(provenance ? { provenance } : {}),
    createdAt: stamp,
    updatedAt: stamp,
    retests: [],
  }
}

export function updateFinding(
  findings: PilotFinding[],
  id: string,
  patch: Partial<Pick<PilotFinding, 'owner' | 'fixNote' | 'title' | 'detail' | 'category' | 'severity'>>,
  now = new Date(),
): PilotFinding[] {
  const clean = sanitizeFindings(findings)
  return sortFindings(clean.map(finding => {
    if (finding.id !== id) return finding
    const next: PilotFinding = { ...finding, updatedAt: now.toISOString() }
    if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
      const title = cleanText(patch.title, 120)
      if (title) next.title = title
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'category') && patch.category && isCategory(patch.category)) {
      next.category = patch.category
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'severity') && patch.severity && isSeverity(patch.severity)) {
      next.severity = patch.severity
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'owner')) {
      const owner = cleanText(patch.owner, 60)
      if (owner) next.owner = owner
      else delete next.owner
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'fixNote')) {
      const fixNote = cleanText(patch.fixNote, 300)
      if (fixNote) next.fixNote = fixNote
      else delete next.fixNote
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'detail')) {
      const detail = cleanText(patch.detail, 300)
      if (detail) next.detail = detail
      else delete next.detail
    }
    return next
  }))
}

export function startFindingFix(findings: PilotFinding[], id: string, now = new Date()): FindingMutation {
  const clean = sanitizeFindings(findings)
  const target = clean.find(finding => finding.id === id)
  if (!target) return { findings: clean, ok: false, error: 'not_found' }
  if (target.state !== 'open') return { findings: clean, ok: false, error: 'invalid_state' }
  return {
    ok: true,
    findings: updateFinding(clean, id, {}, now).map(finding =>
      finding.id === id ? { ...finding, state: 'fixing' as const } : finding),
  }
}

export function markFindingFixed(
  findings: PilotFinding[],
  id: string,
  fixNote: string | undefined,
  now = new Date(),
): FindingMutation {
  let clean = sanitizeFindings(findings)
  const target = clean.find(finding => finding.id === id)
  if (!target) return { findings: clean, ok: false, error: 'not_found' }
  if (target.state !== 'open' && target.state !== 'fixing') {
    return { findings: clean, ok: false, error: 'invalid_state' }
  }
  if (fixNote !== undefined) clean = updateFinding(clean, id, { fixNote }, now)
  const updated = clean.find(finding => finding.id === id)
  if (!updated?.fixNote) return { findings: clean, ok: false, error: 'fix_note_required' }
  const stamp = now.toISOString()
  return {
    ok: true,
    findings: sortFindings(clean.map(finding => finding.id === id ? {
      ...finding, state: 'fixed' as const, fixedAt: stamp, updatedAt: stamp,
    } : finding)),
  }
}

export function recordFindingRetest(
  findings: PilotFinding[],
  id: string,
  input: { attemptId: string; passed: boolean; note?: string },
  now = new Date(),
): FindingMutation {
  const clean = sanitizeFindings(findings)
  const target = clean.find(finding => finding.id === id)
  if (!target) return { findings: clean, ok: false, error: 'not_found' }
  if (target.state !== 'fixed') return { findings: clean, ok: false, error: 'invalid_state' }
  if (typeof input.attemptId !== 'string' || !SAFE_ID.test(input.attemptId)) {
    return { findings: clean, ok: false, error: 'retest_attempt_required' }
  }
  const stamp = now.toISOString()
  const note = cleanText(input.note, 240)
  const retest: PilotRetest = {
    attemptId: input.attemptId, at: stamp, passed: Boolean(input.passed), ...(note ? { note } : {}),
  }
  return {
    ok: true,
    findings: sortFindings(clean.map(finding => {
      if (finding.id !== id) return finding
      const next: PilotFinding = {
        ...finding,
        state: input.passed ? 'closed' : 'open',
        updatedAt: stamp,
        retests: [...finding.retests, retest].slice(-MAX_RETESTS),
      }
      if (input.passed) next.closedAt = stamp
      else {
        delete next.closedAt
        delete next.fixedAt
      }
      return next
    })),
  }
}

export function reopenFinding(findings: PilotFinding[], id: string, now = new Date()): FindingMutation {
  const clean = sanitizeFindings(findings)
  const target = clean.find(finding => finding.id === id)
  if (!target) return { findings: clean, ok: false, error: 'not_found' }
  if (target.state !== 'closed') return { findings: clean, ok: false, error: 'invalid_state' }
  return {
    ok: true,
    findings: sortFindings(clean.map(finding => {
      if (finding.id !== id) return finding
      const next: PilotFinding = { ...finding, state: 'open', updatedAt: now.toISOString() }
      delete next.closedAt
      delete next.fixedAt
      return next
    })),
  }
}
