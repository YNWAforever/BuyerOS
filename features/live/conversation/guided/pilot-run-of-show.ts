import { buildSlotKit, slotKitChecksum, slotTaskResultsForSession } from './pilot-slot-kit'
import {
  evaluatePilotCohort, SCORECARD_CRITERIA, sanitizeScorecards, type ParticipantScorecard, type PilotParticipantDef,
} from './pilot-cohort'
import { findingExcludedFromHumanGate, isCriticalFinding, sanitizeFindings, type PilotFinding } from './pilot-findings'
import {
  assessPilotDecision,
  type DecisionBasisChange, type PilotDecisionRecord,
} from './pilot-decision'
import { isHumanEvidence, type PilotSession, type SessionSummary } from './pilot-session'
import type { ImportedSlotRecord } from './pilot-slot-kit'

export const PILOT_EXPORT_KINDS = [
  'slot-kit:P01', 'slot-kit:P02', 'slot-kit:P03', 'slot-kit:P04', 'slot-kit:P05',
  'facilitator-pack', 'evidence-report', 'decision-record', 'pilot-kit', 'scorecard-csv', 'run-sheet',
] as const
export type PilotExportKind = typeof PILOT_EXPORT_KINDS[number]

export type PilotExportFormat = 'json' | 'markdown' | 'csv'
export const PILOT_EXPORT_FORMATS: Record<PilotExportKind, PilotExportFormat> = {
  'slot-kit:P01': 'json', 'slot-kit:P02': 'json', 'slot-kit:P03': 'json', 'slot-kit:P04': 'json', 'slot-kit:P05': 'json',
  'facilitator-pack': 'json', 'evidence-report': 'markdown', 'decision-record': 'markdown',
  'pilot-kit': 'json', 'scorecard-csv': 'csv', 'run-sheet': 'markdown',
}
export type PilotExportMarker = {
  at: string
  checksum: string
  format?: PilotExportFormat
  fingerprint?: string
  redacted?: boolean
}
export type PilotExportMarkers = Partial<Record<PilotExportKind, PilotExportMarker>>

export function pilotExportsStorageKey(scope: string): string {
  return `${scope}:pilot-exports`
}

export function sanitizePilotExports(raw: unknown): PilotExportMarkers {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const markers: PilotExportMarkers = {}
  for (const kind of PILOT_EXPORT_KINDS) {
    const value = (raw as Record<string, unknown>)[kind]
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const item = value as Record<string, unknown>
    if (typeof item.at !== 'string' || typeof item.checksum !== 'string') continue
    const parsed = Date.parse(item.at)
    if (!Number.isFinite(parsed) || !/^[0-9a-f]{16}$/.test(item.checksum)) continue
    markers[kind] = {
      at: new Date(parsed).toISOString(),
      checksum: item.checksum,
      ...(item.format === 'json' || item.format === 'markdown' || item.format === 'csv' ? { format: item.format } : {}),
      ...(typeof item.fingerprint === 'string' && /^[0-9a-f]{16}$/.test(item.fingerprint) ? { fingerprint: item.fingerprint } : {}),
      ...(typeof item.redacted === 'boolean' ? { redacted: item.redacted } : {}),
    }
  }
  return markers
}

export function loadPilotExports(raw: string | null): PilotExportMarkers {
  if (!raw) return {}
  try { return sanitizePilotExports(JSON.parse(raw)) } catch { return {} }
}

export function serializePilotExports(markers: PilotExportMarkers): string {
  return JSON.stringify(sanitizePilotExports(markers))
}

export function mergePilotExports(local: PilotExportMarkers, incoming: PilotExportMarkers): PilotExportMarkers {
  const merged: PilotExportMarkers = { ...sanitizePilotExports(local) }
  const cleanIncoming = sanitizePilotExports(incoming)
  for (const kind of PILOT_EXPORT_KINDS) {
    if (!merged[kind] && cleanIncoming[kind]) merged[kind] = cleanIncoming[kind]
  }
  return merged
}

export function exportChecksum(value: unknown): string {
  return slotKitChecksum(typeof value === 'string' ? { content: value } : value)
}

export type ExportFingerprintContext = {
  history: SessionSummary[]
  scorecards: ParticipantScorecard[]
  importedSlots: ImportedSlotRecord[]
  findings: PilotFinding[]
  decision?: PilotDecisionRecord
  mode?: string
  activeSession?: PilotSession
}

function slotFingerprint(participantId: string, context: ExportFingerprintContext): string {
  const order = (items: SessionSummary[]) => [...items].sort((left, right) => left.id.localeCompare(right.id))
  const localHistory = context.history.filter(summary => summary.participantId === participantId)
  const cards = sanitizeScorecards(context.scorecards).filter(card => card.participantId === participantId)
  if (localHistory.length > 0) return exportChecksum({ participantId, history: order(localHistory), scorecards: cards })
  const record = context.importedSlots.find(item => item.participantId === participantId)
  if (record) {
    const scorecard = cards.find(card => card.sessionId && (record.scorecard?.sessionId
      ? card.sessionId === record.scorecard.sessionId : record.attempts.some(attempt => attempt.summary.id === card.sessionId))) ?? record.scorecard
    return exportChecksum({
      participantId,
      history: order(record.attempts.map(attempt => attempt.summary)),
      scorecards: scorecard ? [scorecard] : [],
    })
  }
  return exportChecksum({ participantId, history: [], scorecards: cards })
}

export function exportFingerprint(kind: PilotExportKind, context: ExportFingerprintContext): string {
  if (kind.startsWith('slot-kit:')) return slotFingerprint(kind.slice('slot-kit:'.length), context)
  const cards = sanitizeScorecards(context.scorecards)
  const findings = sanitizeFindings(context.findings)
  const decision = context.decision ?? null
  if (kind === 'decision-record') {
    const evaluation = evaluatePilotCohort(context.history, cards, context.activeSession, undefined,
      context.importedSlots, findings, context.activeSession ? slotTaskResultsForSession(context.activeSession) : {})
    const { changes } = assessPilotDecision(context.decision, evaluation, findings)
    return exportChecksum({ decision, ...(changes.length ? { changes } : {}) })
  }
  if (kind === 'facilitator-pack') {
    return exportChecksum({ scorecards: cards, importedSlots: context.importedSlots, findings, decision })
  }
  if (kind === 'evidence-report' || kind === 'pilot-kit') {
    return exportChecksum({ history: context.history, scorecards: cards, importedSlots: context.importedSlots, findings, decision })
  }
  if (kind === 'scorecard-csv') {
    return exportChecksum({ history: context.history, scorecards: cards, importedSlots: context.importedSlots, findings })
  }
  if (kind === 'run-sheet') {
    return exportChecksum({
      history: context.history, scorecards: cards, importedSlots: context.importedSlots,
      findings, decision, mode: context.mode ?? '',
    })
  }
  return exportChecksum({ kind })
}

export function isExportMarkerFresh(
  kind: PilotExportKind,
  marker: PilotExportMarker,
  context: ExportFingerprintContext,
): boolean {
  if (marker.format !== PILOT_EXPORT_FORMATS[kind]) return false
  if (!marker.fingerprint) return false
  return marker.fingerprint === exportFingerprint(kind, context)
}

export type PilotCodeStage = 'not-started' | 'active' | 'finished' | 'scored' | 'exported' | 'imported'
export type PilotCodeNextStep = 'start' | 'finish' | 'score' | 'export' | 'done'

export type RunOfShowCodeRow = {
  participantId: string
  stage: PilotCodeStage
  nextStep: PilotCodeNextStep
  exportMarker?: 'valid' | 'stale'
}

export type HandoffCheckKey = 'imported-kits' | 'scorecards' | 'findings' | 'decision' | 'facilitator-pack' | 'evidence-report'

export type HandoffCheckItem = {
  key: HandoffCheckKey
  done: boolean
  missing: string[]
  count?: number
  total?: number
  marker?: PilotExportMarker
  markerKind?: PilotExportKind
  stale?: boolean
  staleReason?: 'evidence-changed' | 'decision-outdated'
  decisionChanges?: DecisionBasisChange[]
}

export type RunOfShowReport = {
  codes: RunOfShowCodeRow[]
  handoff: HandoffCheckItem[]
}

function isCompleteCard(card: ParticipantScorecard | undefined): boolean {
  return Boolean(card && SCORECARD_CRITERIA.every(item => typeof card[item.key] === 'number'))
}

export function evaluateRunOfShow(input: {
  roster: PilotParticipantDef[]
  history: SessionSummary[]
  scorecards: ParticipantScorecard[]
  importedSlots: ImportedSlotRecord[]
  findings: PilotFinding[]
  decision?: PilotDecisionRecord
  activeSession?: PilotSession
  exports: PilotExportMarkers
  mode?: string
}): RunOfShowReport {
  const cards = sanitizeScorecards(input.scorecards)
  const cleanFindings = sanitizeFindings(input.findings)
  const markers = sanitizePilotExports(input.exports)
  const cohort = evaluatePilotCohort(
    input.history, cards, input.activeSession, input.roster, input.importedSlots, cleanFindings,
    input.activeSession ? slotTaskResultsForSession(input.activeSession) : {},
  )
  const fingerprintContext: ExportFingerprintContext = {
    history: input.history,
    scorecards: cards,
    importedSlots: input.importedSlots,
    findings: cleanFindings,
    ...(input.decision ? { decision: input.decision } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    activeSession: input.activeSession,
  }
  const importedByCode = new Map(input.importedSlots.map(record => [record.participantId, record]))
  const importedCodes = new Set(importedByCode.keys())
  const codes: RunOfShowCodeRow[] = input.roster.map(participant => {
    const participantId = participant.id
    const marker = markers[`slot-kit:${participantId}` as PilotExportKind]
    const active = Boolean(input.activeSession && !input.activeSession.endedAt && input.activeSession.participantId === participantId)
    if (active) return { participantId, stage: 'active', nextStep: 'finish' }
    const row = cohort.rows.find(item => item.participant.id === participantId)
    const localSummary = input.history
      .filter(summary => summary.participantId === participantId && isHumanEvidence(summary) && summary.endedAt)
      .sort((left, right) => Date.parse(right.endedAt ?? '') - Date.parse(left.endedAt ?? ''))[0]
    const localAttempts = Math.max(row?.localAttempts ?? 0, localSummary ? 1 : 0)
    if (localAttempts > 0) {
      const scored = isCompleteCard(row?.scorecard)
      let validMarker = false
      if (marker) {
        try {
          const rebuilt = buildSlotKit(participantId, {
            history: input.history,
            scorecards: cards,
            ...(input.activeSession ? { session: input.activeSession } : {}),
          }, new Date(marker.at), { redactNotes: marker.redacted ?? false })
          validMarker = Boolean(
            rebuilt && rebuilt.checksum === marker.checksum
            && isExportMarkerFresh(`slot-kit:${participantId}` as PilotExportKind, marker, fingerprintContext),
          )
        } catch { validMarker = false }
      }
      const exported = Boolean(marker && validMarker && (!localSummary?.endedAt || Date.parse(marker.at) >= Date.parse(localSummary.endedAt)))
      const stage: PilotCodeStage = !scored ? 'finished' : !exported ? 'scored' : 'exported'
      const nextStep: PilotCodeNextStep = !scored ? 'score' : !exported ? 'export' : 'done'
      return { participantId, stage, nextStep, ...(marker ? { exportMarker: validMarker ? 'valid' : 'stale' } : {}) }
    }
    if (importedCodes.has(participantId) || (row?.importedAttempts ?? 0) > 0) {
      const record = importedByCode.get(participantId)
      const markerStatus = marker
        ? (record && record.checksum === marker.checksum
          && isExportMarkerFresh(`slot-kit:${participantId}` as PilotExportKind, marker, fingerprintContext)
          ? 'valid' : 'stale')
        : undefined
      return { participantId, stage: 'imported', nextStep: 'done', ...(markerStatus ? { exportMarker: markerStatus } : {}) }
    }
    return { participantId, stage: 'not-started', nextStep: 'start', ...(marker ? { exportMarker: 'stale' } : {}) }
  })
  const importedMissing = input.roster.filter(item => !importedCodes.has(item.id)).map(item => item.id)
  const scorecardMissing = cohort.rows.filter(row => !isCompleteCard(row.scorecard)).map(row => row.participant.id)
  const criticalOpen = cleanFindings.filter(finding =>
    !findingExcludedFromHumanGate(finding) && isCriticalFinding(finding) && finding.state !== 'closed')
  const findingMissing = [...new Set(criticalOpen.map(finding => finding.participantId))]
  if (findingMissing.length === 0 && cohort.unresolvedCriticalIncidents > 0) {
    findingMissing.push(...cohort.rows
      .filter(row => row.summary && (row.summary.issues.p0 > 0 || row.summary.issues.p1 > 0))
      .map(row => row.participant.id))
  }
  const assessment = assessPilotDecision(input.decision, cohort, cleanFindings)
  const decisionChanges = assessment.changes
  const decisionOutdated = assessment.status === 'review'
  const decisionMarker = markers['decision-record']
  const decisionMarkerFresh = decisionMarker ? isExportMarkerFresh('decision-record', decisionMarker, fingerprintContext) : true
  const decisionDone = Boolean(input.decision) && !decisionOutdated && decisionMarkerFresh
  const decisionStaleReason = !decisionDone && input.decision ? (decisionOutdated ? 'decision-outdated' : 'evidence-changed') : undefined
  const packMarker = markers['facilitator-pack']
  const packFresh = Boolean(packMarker && isExportMarkerFresh('facilitator-pack', packMarker, fingerprintContext))
  const reportMarker = markers['evidence-report']
  const reportFresh = Boolean(reportMarker && isExportMarkerFresh('evidence-report', reportMarker, fingerprintContext))
  const handoff: HandoffCheckItem[] = [
    { key: 'imported-kits', done: importedMissing.length === 0 && input.roster.length > 0, missing: importedMissing, count: input.roster.length - importedMissing.length, total: input.roster.length },
    { key: 'scorecards', done: scorecardMissing.length === 0 && input.roster.length > 0, missing: scorecardMissing, count: input.roster.length - scorecardMissing.length, total: input.roster.length },
    { key: 'findings', done: criticalOpen.length === 0 && cohort.unresolvedCriticalIncidents === 0, missing: findingMissing },
    {
      key: 'decision',
      done: decisionDone,
      missing: decisionDone ? [] : ['decision'],
      ...(decisionMarker ? { marker: decisionMarker, markerKind: 'decision-record' as const } : {}),
      ...(decisionStaleReason ? {
        stale: true,
        staleReason: decisionStaleReason as 'evidence-changed' | 'decision-outdated',
        ...(decisionChanges.length ? { decisionChanges } : {}),
      } : {}),
    },
    {
      key: 'facilitator-pack',
      done: packFresh,
      missing: packFresh ? [] : ['studio-pilot-facilitator-pack.json'],
      ...(packMarker ? {
        marker: packMarker,
        markerKind: 'facilitator-pack' as const,
        ...(!packFresh ? { stale: true, staleReason: 'evidence-changed' as const } : {}),
      } : {}),
    },
    {
      key: 'evidence-report',
      done: reportFresh,
      missing: reportFresh ? [] : ['studio-pilot-evidence-report.md'],
      ...(reportMarker ? {
        marker: reportMarker,
        markerKind: 'evidence-report' as const,
        ...(!reportFresh ? { stale: true, staleReason: 'evidence-changed' as const } : {}),
      } : {}),
    },
  ]
  return { codes, handoff }
}
