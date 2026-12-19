import { evaluatePilotCohort, SCORECARD_CRITERIA, type PilotCohortEvaluation } from './pilot-cohort'
import { assessPilotDecision, decisionBasisChanges } from './pilot-decision'
import { importFacilitatorPack, type FacilitatorReviewState } from './pilot-facilitator-pack'
import type { PendingPackReview } from './pilot-pack-storage'
import { isExportMarkerFresh, PILOT_EXPORT_KINDS, type ExportFingerprintContext, type PilotExportMarkers } from './pilot-run-of-show'
import type { PilotSession } from './pilot-session'
import { slotTaskResultsForSession } from './pilot-slot-kit'

export function stalePilotExports(markers: PilotExportMarkers, context: ExportFingerprintContext) {
  return PILOT_EXPORT_KINDS.filter(kind => {
    const marker = markers[kind]
    if (!marker) return false
    if (kind.startsWith('slot-kit:')) {
      const code = kind.slice('slot-kit:'.length)
      const imported = context.importedSlots.find(item => item.participantId === code)
      if (imported && !context.history.some(item => item.participantId === code) && imported.checksum !== marker.checksum) return true
    }
    return !isExportMarkerFresh(kind, marker, context)
  })
}

function changedAverages(before: PilotCohortEvaluation, after: PilotCohortEvaluation) {
  return SCORECARD_CRITERIA.flatMap(({ key }) => {
    const from = before.averages[key]
    const to = after.averages[key]
    return from === to ? [] : [{ criterion: key, from, to }]
  })
}

export function previewPackImpact(pending: PendingPackReview, activeSession?: PilotSession, mode = 'simulation') {
  if (pending.preview.blocked) return undefined
  const result = importFacilitatorPack(pending.local, pending.pack, {
    useIncoming: pending.useIncoming, history: pending.history, allowPartial: true,
  })
  if (result.outcome !== 'imported') return undefined
  const history = pending.history.filter(item => item.endedAt)
  const tasks = activeSession ? slotTaskResultsForSession(activeSession) : {}
  function evaluate(state: FacilitatorReviewState) {
    const cohort = evaluatePilotCohort(history, state.scorecards, activeSession, undefined, state.importedSlots, state.findings, tasks)
    const decision = assessPilotDecision(state.decision, cohort, state.findings)
    const stale = stalePilotExports(state.exports ?? {}, { ...state, history, activeSession, mode })
    return { cohort, decision, stale }
  }
  const before = evaluate(pending.local)
  const after = evaluate(result.state)
  const changes = decisionBasisChanges(before.decision.basis, after.decision.basis)
    .filter(change => change.kind !== 'qa' && change.kind !== 'unverified')
  return {
    changes,
    averages: changedAverages(before.cohort, after.cohort),
    decisionBefore: before.decision.status,
    decisionAfter: after.decision.status,
    newlyStale: after.stale.filter(kind => pending.local.exports?.[kind] && !before.stale.includes(kind)),
  }
}
