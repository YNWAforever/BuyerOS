import { assessPilotDecision, loadDecisionRecord, pilotDecisionStorageKey, type DecisionBasisChange } from './pilot-decision'
import { evaluatePilotCohort, loadScorecards, mergeAttemptEvidence, pilotScorecardsStorageKey, type MergedAttempt, type PilotCohortEvaluation } from './pilot-cohort'
import { findingExcludedFromHumanGate, loadFindings, pilotFindingsStorageKey, type PilotFinding } from './pilot-findings'
import { loadImportedSlots, pilotImportedSlotsStorageKey, slotTaskResultsForSession } from './pilot-slot-kit'
import {
  isHumanEvidence, loadSession, loadSessionHistory, sessionHistoryStorageKey, sessionStorageKey, sessionTaskTitle,
  type PilotSession,
} from './pilot-session'

export const PILOT_STATUS_EVENT = 'buyeros-pilot-status'
export const PILOT_REVIEW_EVENT = 'buyeros-pilot-review'
export const PILOT_FINDING_EVENT = 'buyeros-pilot-finding'

export type PilotThreadCue = {
  kind: 'active' | 'parked' | 'decision' | 'outcome'
  participantId?: string
  provenance: 'human' | 'qa_dry_run' | 'legacy_unverified'
  brandId?: string
  playbookId?: string
  task?: string
  matches: boolean
  threadId?: string
  changes: DecisionBasisChange[]
  impact: PilotGateImpact
}

export type PilotGateImpact = {
  excludedQa: number
  excludedLegacy: number
  nonBlockingFindings: number
  openGates: string[]
  brands: { participantId: string; brandId: string; playbookId: string }[]
  hostingBlockers: ('missing-brand' | 'active-session' | 'human-p0-p1')[]
  humanCritical: { findingId: string; participantId: string; brandId?: string; severity: 'p0' | 'p1'; gate: 'safety' }[]
  reviewOnly: { findingId: string; participantId: string; severity: 'p2' | 'p3' }[]
  missingBrandCodes: string[]
  outcomes: PilotFindingOutcome[]
}

export type PilotFindingOutcome = {
  findingId: string
  participantId: string
  brandId?: string
  severity: PilotFinding['severity']
  provenance?: PilotFinding['provenance']
  kind: 'viewed' | 'failed' | 'passed' | 'open' | 'excluded'
  attemptId?: string
  at?: string
}

type ReadableStorage = { getItem(key: string): string | null }

export function notifyPilotStatus() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PILOT_STATUS_EVENT))
}

export function requestPilotReview() {
  if (typeof window === 'undefined') return
  window.sessionStorage.setItem('buyeros-pilot-review', 'review')
  window.dispatchEvent(new Event(PILOT_REVIEW_EVENT))
}

export function consumePilotReviewRequest(): boolean {
  if (typeof window === 'undefined') return false
  const key = 'buyeros-pilot-review'
  const requested = window.sessionStorage.getItem(key) === 'review'
  if (requested) window.sessionStorage.removeItem(key)
  return requested
}

export function requestPilotFinding(findingId: string) {
  if (typeof window === 'undefined') return
  window.sessionStorage.setItem('buyeros-pilot-finding', findingId)
  window.dispatchEvent(new Event(PILOT_FINDING_EVENT))
}

export function consumePilotFindingRequest(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const key = 'buyeros-pilot-finding'
  const findingId = window.sessionStorage.getItem(key) ?? undefined
  if (findingId) window.sessionStorage.removeItem(key)
  return findingId && /^[a-zA-Z0-9_.:-]{1,120}$/.test(findingId) ? findingId : undefined
}

const VIEWED_ID = /^[a-zA-Z0-9_.:-]{1,120}$/

export function pilotViewedStorageKey(scope: string): string {
  return `${scope}:pilot-viewed`
}

export function markPilotFindingViewed(scope: string, findingId: string) {
  if (typeof window === 'undefined' || !VIEWED_ID.test(findingId)) return
  const key = pilotViewedStorageKey(scope)
  const current: Record<string, string> = {}
  try {
    const raw = window.localStorage.getItem(key)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [id, value] of Object.entries(parsed).slice(0, 50)) {
          if (VIEWED_ID.test(id) && typeof value === 'string' && Number.isFinite(Date.parse(value))) {
            current[id] = new Date(Date.parse(value)).toISOString()
          }
        }
      }
    }
  } catch { /* start a fresh viewed map */ }
  current[findingId] = new Date().toISOString()
  const entries = Object.entries(current).slice(-50)
  window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)))
  window.dispatchEvent(new Event(PILOT_STATUS_EVENT))
}

export function loadPilotViewed(scope: string, storage: ReadableStorage): Record<string, string> {
  try {
    const raw = storage.getItem(pilotViewedStorageKey(scope))
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const viewed: Record<string, string> = {}
    for (const [id, value] of Object.entries(parsed).slice(0, 50)) {
      if (!VIEWED_ID.test(id) || typeof value !== 'string' || !Number.isFinite(Date.parse(value))) continue
      viewed[id] = new Date(Date.parse(value)).toISOString()
    }
    return viewed
  } catch { return {} }
}

function retestPassedGate(finding: PilotFinding, retest: { attemptId: string; passed: boolean }, attempts: MergedAttempt[]): boolean {
  if (!retest.passed || !finding.sourceAttemptId || !finding.brandId || finding.provenance !== 'human') return false
  if (finding.severity !== 'p0' && finding.severity !== 'p1') return false
  const humanAttempts = attempts.filter(attempt => isHumanEvidence(attempt.summary))
  const source = humanAttempts.find(attempt => attempt.summary.id === finding.sourceAttemptId)
  if (!source || source.summary.brandId !== finding.brandId) return false
  const attempt = humanAttempts.find(item => item.summary.id === retest.attemptId)
  if (!attempt) return false
  if (attempt.summary.participantId !== finding.participantId || attempt.summary.brandId !== finding.brandId) return false
  const baseline = Date.parse(finding.sourceAttemptAt ?? source.summary.endedAt ?? source.summary.startedAt)
  const at = Date.parse(attempt.summary.endedAt ?? attempt.summary.startedAt)
  return Number.isFinite(baseline) && Number.isFinite(at) && at > baseline
}

export function explainPilotOutcomes(
  findings: PilotFinding[],
  viewed: Record<string, string> = {},
  attempts: MergedAttempt[] = [],
): PilotFindingOutcome[] {
  const outcomes: PilotFindingOutcome[] = []
  for (const finding of findings) {
    const base = {
      findingId: finding.id,
      participantId: finding.participantId,
      ...(finding.brandId ? { brandId: finding.brandId } : {}),
      severity: finding.severity,
      ...(finding.provenance ? { provenance: finding.provenance } : {}),
    }
    const latest = finding.retests[finding.retests.length - 1]
    const excluded = findingExcludedFromHumanGate(finding) || (finding.severity !== 'p0' && finding.severity !== 'p1')
    if (excluded) {
      if (latest || viewed[finding.id]) {
        outcomes.push({
          ...base,
          kind: 'excluded',
          ...(latest ? { attemptId: latest.attemptId, at: latest.at } : {}),
        })
      }
      continue
    }
    if (latest) {
      const qualified = retestPassedGate(finding, latest, attempts)
      outcomes.push({
        ...base,
        kind: !latest.passed ? 'failed' : qualified ? 'passed' : 'open',
        attemptId: latest.attemptId,
        at: latest.at,
      })
    } else if (viewed[finding.id] && finding.state !== 'closed') {
      outcomes.push({ ...base, kind: 'viewed', at: viewed[finding.id] })
    }
  }
  return outcomes.slice(0, 8)
}

export function explainPilotGates(
  evaluation: PilotCohortEvaluation,
  findings: PilotFinding[],
  viewed: Record<string, string> = {},
  attempts: MergedAttempt[] = [],
): PilotGateImpact {
  const visible = findings.filter(finding => finding.state !== 'closed' && !findingExcludedFromHumanGate(finding))
  const humanCritical = visible.flatMap(finding => {
    if (findingExcludedFromHumanGate(finding) || finding.state === 'closed') return []
    if (finding.severity !== 'p0' && finding.severity !== 'p1') return []
    return [{
      findingId: finding.id,
      participantId: finding.participantId,
      ...(finding.brandId ? { brandId: finding.brandId } : {}),
      severity: finding.severity,
      gate: 'safety' as const,
    }]
  })
  const reviewOnly = visible.flatMap(finding => {
    if (finding.severity === 'p0' || finding.severity === 'p1') return []
    return [{ findingId: finding.id, participantId: finding.participantId, severity: finding.severity }]
  })
  const brands = evaluation.rows.flatMap(row => {
    const brandId = row.summary?.brandId
    if (!brandId) return []
    return [{
      participantId: row.participant.id,
      brandId,
      playbookId: row.summary?.attestation?.playbookId ?? row.participant.playbook,
    }]
  })
  const hostingBlockers: PilotGateImpact['hostingBlockers'] = []
  if (evaluation.rows.some(row => !row.summary?.brandId)) hostingBlockers.push('missing-brand')
  if (evaluation.rows.some(row => row.active)) hostingBlockers.push('active-session')
  if (evaluation.unresolvedCriticalIncidents > 0 || humanCritical.length > 0) hostingBlockers.push('human-p0-p1')
  return {
    humanCritical,
    excludedQa: findings.filter(finding => finding.provenance === 'qa_dry_run').length,
    excludedLegacy: findings.filter(finding => finding.provenance === 'legacy_unverified').length,
    nonBlockingFindings: reviewOnly.length,
    openGates: evaluation.gates.filter(gate => !gate.passed).map(gate => gate.key),
    brands,
    hostingBlockers,
    reviewOnly,
    missingBrandCodes: evaluation.rows.filter(row => !row.summary?.brandId).map(row => row.participant.id),
    outcomes: explainPilotOutcomes(findings, viewed, attempts),
  }
}

function currentImpact(scope: string, storage: ReadableStorage, session: PilotSession | undefined, viewed: Record<string, string>) {
  const history = loadSessionHistory(storage.getItem(sessionHistoryStorageKey(scope)))
  const findings = loadFindings(storage.getItem(pilotFindingsStorageKey(scope)))
  const imported = loadImportedSlots(storage.getItem(pilotImportedSlotsStorageKey(scope)))
  const decision = loadDecisionRecord(storage.getItem(pilotDecisionStorageKey(scope)))
  const localTasks = session ? slotTaskResultsForSession(session) : {}
  const evaluation = evaluatePilotCohort(
    history,
    loadScorecards(storage.getItem(pilotScorecardsStorageKey(scope))),
    session,
    undefined,
    imported,
    findings,
    localTasks,
  )
  return {
    changes: assessPilotDecision(decision, evaluation, findings).changes,
    impact: explainPilotGates(evaluation, findings, viewed, mergeAttemptEvidence(history, imported, localTasks)),
  }
}

export function readPilotThreadCue(
  storage: ReadableStorage | undefined,
  scope: string,
  context: { brandId: string; threadId: string; lang?: 'en' | 'zh' },
): PilotThreadCue | undefined {
  if (!storage) return undefined
  const session = loadSession(storage.getItem(sessionStorageKey(scope)))
  const viewed = loadPilotViewed(scope, storage)
  const { changes, impact } = currentImpact(scope, storage, session, viewed)
  if (session && !session.endedAt) {
    const matches = session.brandId === context.brandId && (!session.threadId || session.threadId === context.threadId)
    const task = session.current ? sessionTaskTitle(session.current, context.lang ?? 'en') : undefined
    return {
      kind: matches ? 'active' : 'parked',
      participantId: session.participantId,
      provenance: session.provenance,
      brandId: session.brandId,
      playbookId: session.attestation?.playbookId,
      task,
      matches,
      threadId: session.threadId,
      changes,
      impact,
    }
  }
  if (!changes.length && impact.humanCritical.length === 0 && impact.outcomes.length === 0) return undefined
  return { kind: changes.length > 0 ? 'decision' : 'outcome', provenance: 'human', matches: true, changes, impact }
}
