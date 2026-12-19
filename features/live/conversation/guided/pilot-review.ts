import { SESSION_TASK_IDS, type SessionTaskId } from './pilot-session'
import { SCORECARD_CRITERIA, type MergedAttempt, type PilotCohortEvaluation, type ScorecardCriterion } from './pilot-cohort'
import {
  FINDING_CATEGORIES, isCriticalFinding, sanitizeFindings,
  type FindingCategory, type PilotFinding,
} from './pilot-findings'
import { REDACTED_TEXT, type PilotDecisionRecord } from './pilot-decision'

export type TaskProfileRow = {
  id: SessionTaskId
  observed: number
  unaided: number
  hinted: number
  assisted: number
  notCompleted: number
  medianMs: number
  issues: number
  issueP0: number
  issueP1: number
  issueP2: number
  issueP3: number
}

export type FindingThemeRow = {
  category: FindingCategory
  total: number
  open: number
  closed: number
  criticalOpen: number
  p0: number
  p1: number
  p2: number
  p3: number
}

export type CriterionSummaryRow = {
  key: ScorecardCriterion
  n: number
  average?: number
  min?: number
  max?: number
}

export type PilotSynthesis = {
  attemptsConsidered: number
  attemptsWithTaskDetail: number
  taskProfiles: TaskProfileRow[]
  findingTotal: number
  findingOpen: number
  findingClosed: number
  findingCriticalOpen: number
  findingThemes: FindingThemeRow[]
  criteria: CriterionSummaryRow[]
}

export type RedactionSummary = {
  observerNotes: number
  scorecardNotes: number
  findings: number
  findingTextFields: number
  decisionFields: number
}

function median(values: number[]): number {
  if (!values.length) return 0
  const ordered = [...values].sort((left, right) => left - right)
  const middle = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[middle] : Math.round((ordered[middle - 1] + ordered[middle]) / 2)
}

export function buildPilotSynthesis(
  evaluation: PilotCohortEvaluation,
  attempts: MergedAttempt[],
  findings: PilotFinding[],
): PilotSynthesis {
  const rosterIds = new Set(evaluation.rows.map(row => row.participant.id))
  const latestAttempts = evaluation.rows.flatMap(row => {
    if (!row.summary?.endedAt) return []
    const latest = attempts.find(attempt => attempt.summary.participantId === row.participant.id
      && attempt.summary.id === row.summary?.id)
    return latest ? [latest] : []
  })
  const attemptsWithTaskDetail = latestAttempts.filter(attempt => (attempt.taskResults?.length ?? 0) > 0).length
  const taskProfiles: TaskProfileRow[] = SESSION_TASK_IDS.map(id => {
    const results = latestAttempts.flatMap(attempt => (attempt.taskResults ?? []).filter(task => task.id === id))
    const times = results.map(task => task.elapsedMs).filter(value => Number.isFinite(value) && value >= 0)
    return {
      id,
      observed: results.length,
      unaided: results.filter(task => task.assistance === 'unaided').length,
      hinted: results.filter(task => task.assistance === 'hinted').length,
      assisted: results.filter(task => task.assistance === 'assisted').length,
      notCompleted: results.filter(task => task.assistance === 'not_completed').length,
      medianMs: median(times),
      issues: results.filter(task => task.issue !== 'none').length,
      issueP0: results.filter(task => task.issue === 'p0').length,
      issueP1: results.filter(task => task.issue === 'p1').length,
      issueP2: results.filter(task => task.issue === 'p2').length,
      issueP3: results.filter(task => task.issue === 'p3').length,
    }
  })
  const cleanFindings = sanitizeFindings(findings).filter(finding => rosterIds.has(finding.participantId))
  const findingThemes: FindingThemeRow[] = FINDING_CATEGORIES.flatMap(category => {
    const items = cleanFindings.filter(finding => finding.category === category)
    if (!items.length) return []
    return [{
      category,
      total: items.length,
      open: items.filter(finding => finding.state !== 'closed').length,
      closed: items.filter(finding => finding.state === 'closed').length,
      criticalOpen: items.filter(finding => isCriticalFinding(finding) && finding.state !== 'closed').length,
      p0: items.filter(finding => finding.severity === 'p0').length,
      p1: items.filter(finding => finding.severity === 'p1').length,
      p2: items.filter(finding => finding.severity === 'p2').length,
      p3: items.filter(finding => finding.severity === 'p3').length,
    }]
  }).sort((left, right) =>
    right.total - left.total
    || FINDING_CATEGORIES.indexOf(left.category) - FINDING_CATEGORIES.indexOf(right.category))
  const criteria: CriterionSummaryRow[] = SCORECARD_CRITERIA.map(item => {
    const values = evaluation.rows.flatMap(row => {
      const value = row.summary?.endedAt ? row.scorecard?.[item.key] : undefined
      return typeof value === 'number' ? [value] : []
    })
    if (!values.length) return { key: item.key, n: 0 }
    const total = values.reduce((sum, value) => sum + value, 0)
    return {
      key: item.key,
      n: values.length,
      average: Math.round((total / values.length) * 100) / 100,
      min: Math.min(...values),
      max: Math.max(...values),
    }
  })
  return {
    attemptsConsidered: latestAttempts.length,
    attemptsWithTaskDetail,
    taskProfiles,
    findingTotal: cleanFindings.length,
    findingOpen: cleanFindings.filter(finding => finding.state !== 'closed').length,
    findingClosed: cleanFindings.filter(finding => finding.state === 'closed').length,
    findingCriticalOpen: cleanFindings.filter(finding => isCriticalFinding(finding) && finding.state !== 'closed').length,
    findingThemes,
    criteria,
  }
}

export function buildRedactionSummary(
  evaluation: PilotCohortEvaluation,
  attempts: MergedAttempt[],
  findings: PilotFinding[],
  decision?: PilotDecisionRecord,
): RedactionSummary {
  const rosterIds = new Set(evaluation.rows.map(row => row.participant.id))
  let observerNotes = 0
  for (const attempt of attempts) {
    for (const task of attempt.taskResults ?? []) {
      if (task.note && task.note !== REDACTED_TEXT) observerNotes += 1
    }
  }
  let scorecardNotes = 0
  for (const row of evaluation.rows) {
    if (row.scorecard?.notes && row.scorecard.notes !== REDACTED_TEXT) scorecardNotes += 1
  }
  const cleanFindings = sanitizeFindings(findings).filter(finding => rosterIds.has(finding.participantId))
  let findingTextFields = 0
  for (const finding of cleanFindings) {
    const fields = [finding.title, finding.detail, finding.owner, finding.fixNote, ...finding.retests.map(retest => retest.note)]
    findingTextFields += fields.filter(value => value && value !== REDACTED_TEXT).length
  }
  let decisionFields = 0
  if (decision) {
    if (decision.rationale) decisionFields += 1
    if (decision.owner) decisionFields += 1
    if (decision.followUp) decisionFields += 1
  }
  return { observerNotes, scorecardNotes, findings: cleanFindings.length, findingTextFields, decisionFields }
}
