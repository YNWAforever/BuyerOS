'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, AlertTriangle, ArrowRight, BarChart3, Check, ClipboardList, Download, Play, ShieldCheck, Square, Timer, Upload, Users } from 'lucide-react'
import type { Studio } from './use-studio'
import { brandPlaybook } from './model'
import { consumePilotFindingRequest, consumePilotReviewRequest, loadPilotViewed, notifyPilotStatus, PILOT_FINDING_EVENT, PILOT_REVIEW_EVENT, pilotViewedStorageKey } from './pilot-thread-cue'
import {
  buildFacilitatorPack, FACILITATOR_PACK_ERROR_LABELS, facilitatorConflictKey, loadFacilitatorImportAudit,
  parseFacilitatorPack, pilotPackImportStorageKey, type FacilitatorImportAudit, type FacilitatorReviewState,
} from './pilot-facilitator-pack'
import {
  canRestorePack, choosePackRecord, commitPackReview, loadPackRecovery, pilotPackRecoveryStorageKey,
  preparePackReview, restorePackReview, type PendingPackReview,
} from './pilot-pack-storage'
import { previewPackImpact, stalePilotExports } from './pilot-merge-impact'
import {
  evaluateRunOfShow, exportChecksum, exportFingerprint, isExportMarkerFresh, loadPilotExports, PILOT_EXPORT_FORMATS,
  pilotExportsStorageKey, sanitizePilotExports, serializePilotExports, type HandoffCheckItem, type HandoffCheckKey,
  type PilotCodeNextStep, type PilotCodeStage, type PilotExportKind, type PilotExportMarker, type PilotExportMarkers,
} from './pilot-run-of-show'
import { firstDocumentQuestion } from './onboarding'
import { downloadJson } from '../../../studio-pilot/admin'
import {
  loadLocalFeedback, localFeedbackStorageKey, pilotEventsStorageKey, readStorage, summarizeBlockers, writeStorage,
  type BlockerSummary, type LocalPilotFeedback, type PilotEvent, type PilotEventCode,
} from './pilot-events'
import {
  BENCHMARK_CASE_COUNT, BENCHMARK_CATEGORIES, runPilotBenchmark, type PilotBenchmarkReport,
} from './pilot-benchmark'
import {
  admitHumanSlot, appendSessionHistory, createSession, finishSession, isHumanEvidence, loadSession, loadSessionHistory, observeSession, rosterAssignment, slotBinding,
  recordTaskResult, selectTask, serializeSession, serializeSessionHistory, sessionHistoryStorageKey,
  sessionStorageKey, sessionTaskPrompt, sessionTaskTitle, summarizeSession, taskElapsed, updateTaskDraft,
  ASSISTANCE_LEVELS, CORE_PATH_TASK_IDS, ISSUE_LEVELS, SESSION_TASK_DEFINITIONS, SESSION_TASK_IDS,
  type PilotSession, type SessionAssistance, type SessionIssue, type SessionSummary, type SessionTask,
  type SessionTaskId,
} from './pilot-session'
import {
  cohortRowStatus, evaluatePilotCohort, evaluatePilotReadiness, evidenceSourceOf, loadScorecards,
  mergeAttemptEvidence, pilotEvidenceReportMarkdown, pilotKitReport, pilotRecommendation, pilotRunSheetMarkdown,
  pilotScorecardsStorageKey, retestCandidatesForFinding,
  safeSessionLabel, scorecardCsv, serializeScorecards, taskScriptMarkdown, updateScorecard,
  PILOT_ROSTER, PILOT_SESSION_MINUTES, PILOT_TIMED_SECTIONS, SCORECARD_CRITERIA, SCORING_RUBRIC,
  type ParticipantScorecard, type PilotCohortRow, type PilotCohortRowState, type PilotParticipantDef,
  type ScorecardCriterion,
} from './pilot-cohort'
import {
  buildSlotKit, canonicalJson, importSlotKit, loadImportedSlots, parseSlotKit, pilotImportedSlotsStorageKey,
  removeImportedSlot, serializeImportedSlots, slotKitFilename, slotTaskResultsForSession,
  SLOT_KIT_ERROR_LABELS, type ImportedSlotRecord,
} from './pilot-slot-kit'
import {
  createFinding, isCriticalFinding, loadFindings, markFindingFixed, pilotFindingsStorageKey,
  recordFindingRetest, reopenFinding, sanitizeFindings, serializeFindings, startFindingFix, updateFinding,
  findingExcludedFromHumanGate, FINDING_CATEGORIES, FINDING_CATEGORY_LABELS, FINDING_SEVERITIES, FINDING_SEVERITY_LABELS, FINDING_STATE_LABELS,
  type FindingCategory, type FindingSeverity, type PilotFinding,
} from './pilot-findings'
import {
  PILOT_DECISIONS, PILOT_DECISION_LABELS, REDACTED_TEXT, assessPilotDecision, canRecordDecision, createDecisionRecord, formatDecisionBasisChange, ratingLabel,
  loadDecisionRecord, loadPurgeAudit, removePilotRecords,
  pilotDecisionMarkdown, pilotDecisionStorageKey, pilotPurgeAuditStorageKey, serializeDecisionRecord, serializePurgeAudit,
  type PilotDecision, type PilotDecisionRecord, type PilotPurgeAudit,
} from './pilot-decision'
import { buildPilotSynthesis, buildRedactionSummary } from './pilot-review'
import './pilot-session.css'

const assistanceLabels: Record<SessionAssistance, { zh: string; en: string }> = {
  unaided: { zh: '自行完成', en: 'Unaided' },
  hinted: { zh: '提示後完成', en: 'Hinted' },
  assisted: { zh: '協助完成', en: 'Assisted' },
  not_completed: { zh: '未能完成', en: 'Not completed' },
}

const issueLabels: Record<SessionIssue, { zh: string; en: string }> = {
  none: { zh: '冇問題', en: 'No issue' },
  p0: { zh: 'P0 嚴重', en: 'P0 critical' },
  p1: { zh: 'P1 高', en: 'P1 high' },
  p2: { zh: 'P2 中', en: 'P2 medium' },
  p3: { zh: 'P3 低', en: 'P3 low' },
}

const rowStateLabels: Record<PilotCohortRowState, { zh: string; en: string }> = {
  not_started: { zh: '未開始', en: 'Not started' },
  in_progress: { zh: '進行中', en: 'In progress' },
  partial: { zh: '已完結 · 未齊任務', en: 'Finished · partial' },
  completed: { zh: '已完結', en: 'Finished' },
}

type ObservedFindingIssue = {
  key: string
  participantId: string
  attemptId: string
  attemptAt: string
  taskId: SessionTaskId
  issue: FindingSeverity
  note?: string
}

type FindingDraft = {
  participantId: string
  taskId: SessionTaskId | ''
  category: FindingCategory
  severity: FindingSeverity
  title: string
  detail: string
  owner: string
  sourceAttemptId: string
}

function blankFindingDraft(): FindingDraft {
  return {
    participantId: 'P01', taskId: '', category: 'usability', severity: 'p3',
    title: '', detail: '', owner: '', sourceAttemptId: '',
  }
}

const categoryLabels: Record<string, { zh: string; en: string }> = {
  planner: { zh: '規劃器', en: 'Planner' },
  citation: { zh: '引用', en: 'Citation' },
  isolation: { zh: '品牌隔離', en: 'Isolation' },
  claims: { zh: '聲明限制', en: 'Claims' },
  draft_preservation: { zh: '草稿保留', en: 'Draft preservation' },
  translation: { zh: '雙語準確度', en: 'Bilingual accuracy' },
}

function formatMs(value: number) {
  const total = Math.max(0, Math.round(value / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes ? `${minutes}:${String(seconds).padStart(2, '0')}` : `0:${String(seconds).padStart(2, '0')}`
}

function formatDate(value: string | undefined, zh: boolean) {
  if (!value) return '—'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  return new Intl.DateTimeFormat(zh ? 'zh-HK' : 'en-GB',
    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(parsed)
}

function signalLabel(task: { id: string; signalAt?: string }, zh: boolean) {
  if (task.signalAt) return zh ? '系統訊號：已觀察' : 'Signal: observed'
  if (task.id === 'recovery') return zh ? '系統訊號：未觀察 · 未用 Undo' : 'Signal: not observed · Undo not used'
  return zh ? '系統訊號：未觀察' : 'Signal: not yet observed'
}

function downloadText(filename: string, content: string, mime = 'text/markdown') {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function blockerLabel(blocker: BlockerSummary, zh: boolean) {
  const code: Record<PilotEventCode, { zh: string; en: string }> = {
    privacy: { zh: '零資料保留檢查', en: 'Zero-retention check' },
    sync: { zh: '同步或確認失敗', en: 'Sync or verification failed' },
    timeout: { zh: '等候逾時', en: 'Timed out' },
    document_failed: { zh: '文件讀取失敗', en: 'Document could not be read' },
    storage: { zh: '瀏覽器儲存不可用', en: 'Browser storage unavailable' },
    conflict: { zh: '另一部裝置已修改', en: 'Changed on another device' },
    invalid: { zh: '無效輸入', en: 'Invalid input' },
    unknown: { zh: '其他阻礙', en: 'Other blocker' },
  }
  const label = zh ? code[blocker.code].zh : code[blocker.code].en
  if (blocker.name === 'chat.sent') return zh ? `對話被攔截 · ${label}` : `Chat blocked · ${label}`
  if (blocker.name === 'document.failed') return zh ? `文件受阻 · ${label}` : `Document blocked · ${label}`
  if (blocker.name === 'sync.blocked') return zh ? `同步受阻 · ${label}` : `Sync blocked · ${label}`
  if (blocker.name === 'storage.failed') return zh ? '本機儲存受阻' : 'Local storage blocked'
  return zh ? `流程受阻 · ${label}` : `Blocked step · ${label}`
}

function sessionReport(session: PilotSession, summary: SessionSummary, blockers: BlockerSummary[],
  feedback: LocalPilotFeedback[], zh: boolean, redact = false) {
  return {
    format: 'studio-pilot-session-report-v1',
    exportedAt: new Date().toISOString(),
    mode: 'simulation',
    providerCalls: 0,
    session: {
      id: session.id, label: redact ? safeSessionLabel(session) : session.label, startedAt: session.startedAt,
      endedAt: session.endedAt ?? null, current: session.current ?? null,
      tasks: session.tasks.map(task => ({
        id: task.id, title: sessionTaskTitle(task.id, zh ? 'zh' : 'en'), status: task.status,
        assistance: task.assistance ?? null, elapsedMs: taskElapsed(task), issue: task.issue ?? 'none',
        note: task.note ? (redact ? REDACTED_TEXT : task.note) : '', signalObserved: Boolean(task.signalAt), signalAt: task.signalAt ?? null,
      })),
    },
    summary: redact ? { ...summary, label: safeSessionLabel(summary) } : summary,
    blockers: blockers.map(item => ({ name: item.name, code: item.code, count: item.count, lastAt: item.lastAt })),
    feedback: feedback.map(item => ({
      task: item.task, confidence: item.confidence, friction: item.friction ? (redact ? REDACTED_TEXT : item.friction) : null,
      createdAt: item.createdAt, ...(!redact ? { threadId: item.threadId ?? null } : {}), stage: item.stage ?? null,
    })),
  }
}

function reportMarkdown(session: PilotSession, summary: SessionSummary, blockers: BlockerSummary[],
  feedback: LocalPilotFeedback[], zh: boolean, redact = false) {
  const label = redact ? safeSessionLabel(session) : session.label
  const tasks = session.tasks.map(task => {
    const note = (redact && task.note ? REDACTED_TEXT : (task.note ?? '')).replace(/\|/g, '/').replace(/\n/g, ' ')
    return `| ${sessionTaskTitle(task.id, zh ? 'zh' : 'en')} | ${task.status} | ${task.assistance
      ? (zh ? assistanceLabels[task.assistance].zh : assistanceLabels[task.assistance].en) : '—'} | ${formatMs(taskElapsed(task))} | ${
      signalLabel(task, zh)} | ${task.issue ?? 'none'} | ${note || '—'} |`
  })
  const lines = zh ? [
    '# BuyerOS 引導試用報告',
    '',
    `- 標籤：${label}`,
    `- 證據：${summary.provenance === 'human' ? '已確認真人試用' : summary.provenance === 'qa_dry_run' ? 'QA dry run, not human evidence' : 'legacy unverified, not human evidence'}`,
    `- 模式：模擬任務工具（0 個模型呼叫、0 封寄出電郵）`,
    `- 開始：${session.startedAt}`,
    `- 完結：${session.endedAt ?? '未完結'}`,
    `- 總時長：${formatMs(summary.durationMs)}`,
    `- 完成：${summary.completed}/${summary.total} · 自行 ${summary.unaided} · 提示 ${summary.hinted} · 協助 ${summary.assisted} · 未能完成 ${summary.notCompleted}`,
    `- 任務中位時間：${formatMs(summary.medianTaskMs)}`,
    `- 系統訊號：${summary.signalsObserved}/${summary.total}`,
    `- 問題：P0 ${summary.issues.p0} · P1 ${summary.issues.p1} · P2 ${summary.issues.p2} · P3 ${summary.issues.p3}`,
    `- 阻礙：${blockers.length ? blockers.map(item => `${blockerLabel(item, true)} ×${item.count}`).join('；') : '沒有'}`,
    `- 意見：${feedback.length} 個回應${feedback.length ? `，平均信心 ${(feedback.reduce((sum, item) => sum + item.confidence, 0) / feedback.length).toFixed(1)}/5` : ''}`,
  ] : [
    '# BuyerOS facilitator session report',
    '',
    `- Label: ${label}`,
    `- Evidence: ${summary.provenance === 'human' ? 'attested human session' : summary.provenance === 'qa_dry_run' ? 'QA dry run, not human evidence' : 'legacy unverified, not human evidence'}`,
    `- Mode: simulation task runner (0 provider calls, 0 emails sent)`,
    `- Started: ${session.startedAt}`,
    `- Ended: ${session.endedAt ?? 'not finished'}`,
    `- Duration: ${formatMs(summary.durationMs)}`,
    `- Completed: ${summary.completed}/${summary.total} · Unaided ${summary.unaided} · Hinted ${summary.hinted} · Assisted ${summary.assisted} · Not completed ${summary.notCompleted}`,
    `- Median task time: ${formatMs(summary.medianTaskMs)}`,
    `- Signals: ${summary.signalsObserved}/${summary.total}`,
    `- Issues: P0 ${summary.issues.p0} · P1 ${summary.issues.p1} · P2 ${summary.issues.p2} · P3 ${summary.issues.p3}`,
    `- Blockers: ${blockers.length ? blockers.map(item => `${blockerLabel(item, false)} ×${item.count}`).join('; ') : 'None'}`,
    `- Feedback: ${feedback.length} response${feedback.length === 1 ? '' : 's'}${feedback.length ? `, average confidence ${(feedback.reduce((sum, item) => sum + item.confidence, 0) / feedback.length).toFixed(1)}/5` : ''}`,
  ]
  lines.push('', zh ? '| 任務 | 狀態 | 協助程度 | 時間 | 系統訊號 | 問題 | 觀察備註 |' : '| Task | Status | Assistance | Time | Signal | Issue | Observer note |',
    '| --- | --- | --- | --- | --- | --- | --- |', ...tasks)
  return `${lines.join('\n')}\n`
}

function runStageText(stage: PilotCodeStage, zh: boolean): string {
  const labels: Record<PilotCodeStage, { zh: string; en: string }> = {
    'not-started': { zh: '未開始', en: 'Not started' },
    active: { zh: '進行中', en: 'Active' },
    finished: { zh: '已完結', en: 'Finished' },
    scored: { zh: '已評分', en: 'Scored' },
    exported: { zh: '已匯出套件', en: 'Kit exported' },
    imported: { zh: '已匯入套件', en: 'Imported kit' },
  }
  return labels[stage][zh ? 'zh' : 'en']
}

function runNextText(step: PilotCodeNextStep, zh: boolean): string {
  const labels: Record<PilotCodeNextStep, { zh: string; en: string }> = {
    start: { zh: '下一步：開始試用', en: 'Next: start session' },
    finish: { zh: '下一步：完結及記錄任務', en: 'Next: finish in task runner' },
    score: { zh: '下一步：填寫評分卡', en: 'Next: score this slot' },
    export: { zh: '下一步：匯出此代號套件', en: 'Next: export slot kit' },
    done: { zh: '完成', en: 'Complete' },
  }
  return labels[step][zh ? 'zh' : 'en']
}

function handoffText(key: HandoffCheckKey, zh: boolean): string {
  const labels: Record<HandoffCheckKey, { zh: string; en: string }> = {
    'imported-kits': { zh: '五位已匯入套件', en: 'Five imported kits' },
    scorecards: { zh: '五位完成評分卡', en: 'Five complete scorecards' },
    findings: { zh: '嚴重發現已處理', en: 'Critical findings triaged' },
    decision: { zh: '已儲存決定紀錄', en: 'Decision record saved' },
    'facilitator-pack': { zh: '已匯出主持證據包', en: 'Facilitator pack exported' },
    'evidence-report': { zh: '已匯出證據報告', en: 'Evidence report exported' },
  }
  return labels[key][zh ? 'zh' : 'en']
}

function handoffActionText(key: HandoffCheckKey, zh: boolean): string {
  const labels: Record<HandoffCheckKey, { zh: string; en: string }> = {
    'imported-kits': { zh: '打開套件匯入', en: 'Open kit import' },
    scorecards: { zh: '打開未完成評分卡', en: 'Open unfinished scorecard' },
    findings: { zh: '打開嚴重發現', en: 'Open critical finding' },
    decision: { zh: '打開決定紀錄', en: 'Open decision record' },
    'facilitator-pack': { zh: '打開證據包匯出', en: 'Open pack export' },
    'evidence-report': { zh: '打開證據報告匯出', en: 'Open evidence export' },
  }
  return labels[key][zh ? 'zh' : 'en']
}

function runHelperText(helper: 'attestation' | 'brand' | 'playbook' | 'runner', zh: boolean): string {
  const labels = {
    attestation: { zh: '前往聲明', en: 'Open attestation' },
    brand: { zh: '打開品牌', en: 'Open brand' },
    playbook: { zh: '打開品牌設定', en: 'Open playbook' },
    runner: { zh: '返回目前試用', en: 'Resume session' },
  }
  return labels[helper][zh ? 'zh' : 'en']
}

function exportFormatLabel(kind: PilotExportKind): string {
  if (kind === 'scorecard-csv') return 'CSV'
  if (kind === 'evidence-report' || kind === 'decision-record' || kind === 'run-sheet') return 'Markdown'
  return 'JSON'
}

function exportName(kind: PilotExportKind, zh: boolean) {
  if (kind.startsWith('slot-kit:')) return `${kind.slice('slot-kit:'.length)} ${zh ? '試用套件' : 'slot kit'}`
  const names: Record<string, [string, string]> = {
    'facilitator-pack': ['主持證據包', 'Facilitator pack'], 'decision-record': ['決定紀錄', 'Decision record'],
    'evidence-report': ['證據報告', 'Evidence report'], 'pilot-kit': ['試用套件', 'Pilot kit'],
    'run-sheet': ['執行清單', 'Run sheet'], 'scorecard-csv': ['評分卡 CSV', 'Scorecard CSV'],
  }
  return names[kind][zh ? 0 : 1]
}

function packFieldName(field: string, zh: boolean) {
  const names: Record<string, string> = {
    updatedAt: '更新時間', accuracy: '準確度', isolation: '品牌隔離', preservation: '保留原稿', confidence: '信心',
    notes: '備註', brandId: '品牌', sessionId: '試用', importedAt: '匯入時間', generatedAt: '建立時間',
    attempts: '試用紀錄', scorecard: '評分卡', checksum: '校驗碼', checksums: '校驗碼紀錄', state: '狀態',
    title: '標題', detail: '詳情', owner: '負責人', fixNote: '修正備註', retests: '重測', category: '類別',
    severity: '嚴重程度', decision: '決定', rationale: '理由', followUp: '跟進', basis: '依據', decidedAt: '決定時間',
  }
  return (zh && names[field]) || field.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`)
}

export function PilotSessionPanel({ s }: { s: Studio }) {
  const zh = s.lang === 'zh'
  const t = s.t
  const storage = typeof window !== 'undefined' ? window.localStorage : undefined
  const sessionKey = sessionStorageKey(s.pilotLogScope)
  const historyKey = sessionHistoryStorageKey(s.pilotLogScope)
  const scorecardKey = pilotScorecardsStorageKey(s.pilotLogScope)
  const importedKey = pilotImportedSlotsStorageKey(s.pilotLogScope)
  const findingsKey = pilotFindingsStorageKey(s.pilotLogScope)
  const decisionKey = pilotDecisionStorageKey(s.pilotLogScope)
  const purgeAuditKey = pilotPurgeAuditStorageKey(s.pilotLogScope)
  const exportsKey = pilotExportsStorageKey(s.pilotLogScope)
  const packAuditKey = pilotPackImportStorageKey(s.pilotLogScope)
  const recoveryKey = pilotPackRecoveryStorageKey(s.pilotLogScope)
  const [session, setSession] = useState<PilotSession | undefined>(() => loadSession(readStorage(storage, sessionKey)))
  const [history, setHistory] = useState<SessionSummary[]>(() => loadSessionHistory(readStorage(storage, historyKey)))
  const [scorecards, setScorecards] = useState<ParticipantScorecard[]>(() => loadScorecards(readStorage(storage, scorecardKey)))
  const [imported, setImported] = useState<ImportedSlotRecord[]>(() => loadImportedSlots(readStorage(storage, importedKey)))
  const [findings, setFindings] = useState<PilotFinding[]>(() => loadFindings(readStorage(storage, findingsKey)))
  const [decisionRecord, setDecisionRecord] = useState<PilotDecisionRecord | undefined>(() => loadDecisionRecord(readStorage(storage, decisionKey)))
  const [exportMarkers, setExportMarkers] = useState<PilotExportMarkers>(() => loadPilotExports(readStorage(storage, exportsKey)))
  const [decisionDraft, setDecisionDraft] = useState<{ decision: PilotDecision | ''; rationale: string; owner: string; followUp: string }>(() => {
    const saved = loadDecisionRecord(readStorage(storage, decisionKey))
    return saved
      ? { decision: saved.decision, rationale: saved.rationale ?? '', owner: saved.owner ?? '', followUp: saved.followUp ?? '' }
      : { decision: '', rationale: '', owner: '', followUp: '' }
  })
  const [purgeAudit, setPurgeAudit] = useState<PilotPurgeAudit | undefined>(() => loadPurgeAudit(readStorage(storage, purgeAuditKey)))
  const [redactExports, setRedactExports] = useState(true)
  const [showRedactionPreview, setShowRedactionPreview] = useState(false)
  const [confirmPurge, setConfirmPurge] = useState(false)
  const [reviewNotice, setReviewNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [packNotice, setPackNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [pendingPack, setPendingPack] = useState<PendingPackReview>()
  const [packRecovery, setPackRecovery] = useState(() => loadPackRecovery(readStorage(storage, recoveryKey), s.pilotLogScope))
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [packAudit, setPackAudit] = useState<FacilitatorImportAudit | undefined>(() => loadFacilitatorImportAudit(readStorage(storage, packAuditKey)))
  const [cohortNotice, setCohortNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [findingNotice, setFindingNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [findingDraft, setFindingDraft] = useState<FindingDraft>(blankFindingDraft)
  const [retestDrafts, setRetestDrafts] = useState<Record<string, { attemptId: string; note: string }>>({})
  const importInputRef = useRef<HTMLInputElement>(null)
  const packInputRef = useRef<HTMLInputElement>(null)
  const assigned = PILOT_ROSTER.find(person => person.id === s.assignedPilotCode)
  const [slotAttest, setSlotAttest] = useState<Record<string, { present: boolean; consent: boolean; offline: boolean }>>({})
  const [selectedFindingId, setSelectedFindingId] = useState<string | undefined>(() => consumePilotFindingRequest())
  const [tab, setTab] = useState<'cohort' | 'findings' | 'review' | 'runner' | 'report' | 'benchmark'>(
    selectedFindingId ? 'findings' : consumePilotReviewRequest() ? 'review' : s.assignedPilotCode && (!session || session.endedAt) ? 'cohort' : 'runner',
  )
  useEffect(() => {
    const openReview = () => { if (consumePilotReviewRequest()) setTab('review') }
    const openFinding = () => {
      const findingId = consumePilotFindingRequest()
      if (!findingId) return
      setSelectedFindingId(findingId)
      setTab('findings')
    }
    window.addEventListener(PILOT_REVIEW_EVENT, openReview)
    window.addEventListener(PILOT_FINDING_EVENT, openFinding)
    return () => {
      window.removeEventListener(PILOT_REVIEW_EVENT, openReview)
      window.removeEventListener(PILOT_FINDING_EVENT, openFinding)
    }
  }, [])
  const [label, setLabel] = useState('Facilitator dry run')
  const [now, setNow] = useState(() => new Date())
  const [note, setNote] = useState('')
  const [issue, setIssue] = useState<SessionIssue>('none')
  const [confirmFinish, setConfirmFinish] = useState(false)
  const [notice, setNotice] = useState('')
  const [benchmark, setBenchmark] = useState<PilotBenchmarkReport>()
  const [benchmarkBusy, setBenchmarkBusy] = useState(false)

  useEffect(() => {
    if (!session || session.endedAt) return
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [session?.id, session?.endedAt])

  useEffect(() => {
    const task = session?.tasks.find(item => item.id === session.current)
    setNote(task?.note ?? '')
    setIssue(task?.issue ?? 'none')
    setConfirmFinish(false)
  }, [session?.current])

  useEffect(() => {
    if (!session || session.endedAt) return
    if (session.threadId && session.threadId !== s.thread.id) return
    const next = observeSession(session, { room: s.room, events: s.pilotEvents, buyers: s.all }, new Date())
    if (next === session) return
    setSession(next)
    writeStorage(storage, sessionKey, serializeSession(next))
    notifyPilotStatus()
  }, [session, s.room, s.pilotEvents, s.all, s.thread.id, storage, sessionKey])

  useEffect(() => {
    if (!session?.endedAt) return
    setHistory(current => {
      if (current.some(item => item.id === session.id)) return current
      const next = appendSessionHistory(current, summarizeSession(session))
      writeStorage(storage, historyKey, serializeSessionHistory(next))
      return next
    })
  }, [session, storage, historyKey])

  function persist(next: PilotSession, nextHistory: SessionSummary[] = history) {
    setSession(next)
    setHistory(nextHistory)
    if (!writeStorage(storage, sessionKey, serializeSession(next))) {
      setNotice(t('未能儲存本機紀錄；請檢查瀏覽器儲存空間。', 'Could not save the local session record. Check browser storage.'))
    }
    writeStorage(storage, historyKey, serializeSessionHistory(nextHistory))
    notifyPilotStatus()
  }

  function startSession() {
    if (session && !session.endedAt) return
    const startedAt = new Date()
    const next = selectTask(createSession(label, startedAt, undefined, {
      provenance: 'qa_dry_run', threadId: s.thread.id, brandId: s.brand.id,
    }), SESSION_TASK_IDS[0], startedAt)
    persist(next)
    setTab('runner')
    setConfirmFinish(false)
    setNotice('')
  }

  function attestReady(participantId: string) {
    const item = slotAttest[participantId]
    return Boolean(item?.present && item.consent && item.offline && s.mode !== 'live')
  }

  function bindingFor(participantId: string) {
    const prior = [...history, ...imported.flatMap(record => record.attempts.map(attempt => attempt.summary))]
      .find(entry => entry.participantId === participantId && isHumanEvidence(entry) && entry.brandId)
    return slotBinding(participantId, {
      brandId: s.brand.id,
      playbookId: brandPlaybook(s.brand),
      workspaceBrands: s.archive.rooms.map(room => ({ id: room.brand.id, name: room.brand.name })),
      boundBrandId: prior?.brandId,
    })
  }

  function returnToBoundSession() {
    if (!session?.threadId || !session.brandId) {
      setNotice(t('原本品牌或對話已經唔喺度。冇開始替代試用。', 'The original brand or conversation is no longer available. No replacement session was started.'))
      return
    }
    if (!s.resumeBoundThread(session.brandId, session.threadId)) {
      setNotice(t('原本品牌或對話已經唔喺度。冇開始替代試用。', 'The original brand or conversation is no longer available. No replacement session was started.'))
    }
  }

  const sessionOpen = Boolean(session && !session.endedAt)
  const parkedRoom = session?.brandId ? s.archive.rooms.find(room => room.brand.id === session.brandId) : undefined
  const parkedThread = parkedRoom?.threads.find(item => item.id === session?.threadId)
    ?? (parkedRoom && parkedRoom.fresh?.id === session?.threadId ? parkedRoom.fresh : undefined)

  function setAttest(participantId: string, key: 'present' | 'consent' | 'offline', checked: boolean) {
    setSlotAttest(current => ({
      ...current,
      [participantId]: { ...(current[participantId] ?? { present: false, consent: false, offline: false }), [key]: checked },
    }))
  }

  function startSlot(participant: PilotParticipantDef) {
    if (s.assignedPilotCode && participant.id !== s.assignedPilotCode) return
    const item = slotAttest[participant.id]
    const prior = [...history, ...imported.flatMap(record => record.attempts.map(attempt => attempt.summary))]
      .find(entry => entry.participantId === participant.id && isHumanEvidence(entry) && entry.brandId)
    const decision = admitHumanSlot(participant.id, {
      brandId: s.brand.id,
      playbookId: brandPlaybook(s.brand),
      offline: s.mode !== 'live',
      present: Boolean(item?.present),
      consent: Boolean(item?.consent),
      threadId: s.thread.id,
      workspaceBrandIds: s.archive.rooms.map(room => room.brand.id),
      boundBrandId: prior?.brandId,
    }, session)
    if (!decision.ok) {
      const assignment = rosterAssignment(participant.id)
      if (decision.reason === 'active_session') {
        setNotice(t('請先完結目前試用，再開始下一個代號。', 'Finish the active session before starting another participant slot.'))
      } else if (decision.reason === 'playbook') {
        setNotice(t(
          `呢個對話用緊 ${brandPlaybook(s.brand)}。${participant.id} 需要 ${assignment?.playbookId}。請先喺呢個對話切換流程，計時未開始。`,
          `This conversation uses ${brandPlaybook(s.brand)}. ${participant.id} requires ${assignment?.playbookId}. Switch to that playbook in this chat before starting. The timer did not start.`,
        ))
      } else if (decision.reason === 'brand') {
        const boundName = s.archive.rooms.find(room => room.brand.id === prior?.brandId)?.brand.name ?? prior?.brandId
        const seededHere = Boolean(assignment && s.archive.rooms.some(room => room.brand.id === assignment.brandId))
        setNotice(seededHere && s.brand.id !== assignment?.brandId
          ? t(`指定品牌 ${assignment?.brandId} 已經喺呢個工作區。${participant.id} 唔可以喺 ${s.brand.name} 開始。計時未開始。`,
              `Assigned brand ${assignment?.brandId} is in this workspace. ${participant.id} cannot start in ${s.brand.name}. The timer did not start.`)
          : t(`${participant.id} 已經綁定 ${boundName ?? s.brand.name}。請返去嗰個品牌，計時未開始。`,
              `${participant.id} is bound to ${boundName ?? s.brand.name}. Open that brand before starting another attempt. The timer did not start.`))
      } else {
        setNotice(t('請先確認在場、同意、離線同正確品牌，先開始代號。', 'Confirm presence, consent, offline mode and the assigned brand before starting this slot.'))
      }
      return
    }
    const startedAt = new Date()
    const next = selectTask(createSession(participant.sessionLabel, startedAt, participant.id, {
      provenance: 'human', attestation: decision.attestation, threadId: s.thread.id, brandId: s.brand.id,
    }), SESSION_TASK_IDS[0], startedAt)
    setSlotAttest(current => ({ ...current, [participant.id]: { present: false, consent: false, offline: false } }))
    persist(next)
    setTab('runner')
    setConfirmFinish(false)
    setNotice('')
    setNow(startedAt)
  }

  function persistScorecards(next: ParticipantScorecard[]) {
    setScorecards(next)
    if (!writeStorage(storage, scorecardKey, serializeScorecards(next))) {
      setNotice(t('未能儲存本機評分；請檢查瀏覽器儲存空間。', 'Could not save the local scorecards. Check browser storage.'))
      return
    }
    notifyPilotStatus()
  }

  function scoreParticipant(row: PilotCohortRow, patch: Partial<Record<ScorecardCriterion, number | undefined>> & { notes?: string }) {
    if (!row.summary?.endedAt) return
    if (!history.some(item => item.id === row.summary?.id)) return
    if (row.summary.brandId && row.summary.brandId !== s.brand.id) return
    persistScorecards(updateScorecard(scorecards, row.participant.id, patch, new Date(), row.summary.id, row.summary.brandId))
  }

  function persistImported(next: ImportedSlotRecord[]) {
    if (!writeStorage(storage, importedKey, serializeImportedSlots(next))) {
      setCohortNotice({ tone: 'error', text: t('未能儲存匯入套件；請檢查瀏覽器儲存空間。', 'Could not save imported slot kits. Check browser storage.') })
      return false
    }
    setImported(next)
    notifyPilotStatus()
    return true
  }

  function recordExport(kind: PilotExportKind, checksum: string, meta?: { at?: string; redacted?: boolean }) {
    const fingerprint = exportFingerprint(kind, {
      history,
      activeSession: session,
      scorecards,
      importedSlots: imported,
      findings,
      ...(decisionRecord ? { decision: decisionRecord } : {}),
      mode: s.mode,
    })
    const next = sanitizePilotExports({
      ...exportMarkers,
      [kind]: {
        at: meta?.at ?? new Date().toISOString(),
        checksum,
        format: PILOT_EXPORT_FORMATS[kind],
        fingerprint,
        ...(meta?.redacted !== undefined ? { redacted: meta.redacted } : {}),
      },
    })
    setExportMarkers(next)
    writeStorage(storage, exportsKey, serializePilotExports(next))
  }

  function exportSlot(participantId: string) {
    if (!bindingFor(participantId).matches) {
      setCohortNotice({ tone: 'error', text: t('請先打開呢個代號已綁定嘅品牌，先可以匯出套件。', 'Open this code’s bound brand before exporting its slot kit.') })
      return
    }
    const exportedAt = new Date()
    const kit = buildSlotKit(participantId, { history, scorecards, session }, exportedAt, { redactNotes: redactExports })
    if (!kit) {
      setCohortNotice({ tone: 'error', text: t('呢個代號未有已完結而由本機建立嘅試用，未能匯出套件。', 'No finished local session is available to export for this code yet.') })
      return
    }
    downloadJson(kit, slotKitFilename(participantId))
    recordExport(`slot-kit:${participantId}` as PilotExportKind, kit.checksum, { at: exportedAt.toISOString(), redacted: redactExports })
    setCohortNotice({ tone: 'ok', text: t(`已匯出 ${participantId} 套件。請將檔案交俾主持合併。`, `Exported the ${participantId} slot kit. Give the file to the facilitator to merge.`) })
  }

  function removeImport(participantId: string) {
    if (!persistImported(removeImportedSlot(imported, participantId))) return
    setCohortNotice({ tone: 'ok', text: t(`已移除匯入嘅 ${participantId} 套件；本機紀錄不受影響。`, `Removed the imported ${participantId} kit; local records are unchanged.`) })
  }

  async function handleImportFile(file: File | undefined) {
    if (!file) return
    let parsed: unknown
    try { parsed = JSON.parse(await file.text()) } catch {
      setCohortNotice({ tone: 'error', text: SLOT_KIT_ERROR_LABELS.invalid_json[s.lang] })
      return
    }
    const checked = parseSlotKit(parsed)
    if (!checked.ok) {
      setCohortNotice({ tone: 'error', text: SLOT_KIT_ERROR_LABELS[checked.code][s.lang] })
      return
    }
    const result = importSlotKit(imported, checked.kit, { history, scorecards, now: new Date() })
    if (result.outcome === 'conflict') {
      setCohortNotice({
        tone: 'error',
        text: result.code === 'scorecard_conflict'
          ? t(`未能匯入 ${result.participantId}：同一嘗試已有唔同嘅本機評分卡。請先清空本機評分卡，或者用乾淨嘅主持帳戶匯入。`,
              `Could not import ${result.participantId}: this workspace already has a different local scorecard for the same attempt. Clear the local scorecard or import into a clean facilitator workspace.`)
          : result.code === 'not_human_evidence'
            ? t(`未能匯入 ${result.participantId}：套件唔係已確認嘅真人試用。QA 彩排同未驗證紀錄唔可以進入五人門檻。`,
                `Could not import ${result.participantId}: this kit is not attested human evidence. QA dry runs and unverified records cannot enter the five-person gates.`)
          : result.code === 'brand_conflict'
            ? t(`未能匯入 ${result.participantId}：之後嘅嘗試用咗另一個品牌。同一代號必須留喺第一次確認嘅品牌。`,
                `Could not import ${result.participantId}: a later attempt uses a different brand. The code must stay on its first attested brand.`)
          : t(`未能匯入 ${result.participantId}：套件入面有嘗試同本機紀錄衝突。`, `Could not import ${result.participantId}: an attempt conflicts with a local session record.`),
      })
      return
    }
    if (!persistImported(result.records)) return
    setCohortNotice({
      tone: 'ok',
      text: result.outcome === 'unchanged'
        ? t(`${result.participantId} 套件已經匯入，冇改動。`, `${result.participantId} kit is already imported; no changes.`)
        : result.outcome === 'updated'
          ? t(`已更新 ${result.participantId} 套件，合共 ${result.attempts} 次嘗試。`, `Updated ${result.participantId}: ${result.attempts} attempt(s) merged.`)
          : t(`已匯入 ${result.participantId} 套件（${result.attempts} 次嘗試）。`, `Imported ${result.participantId} kit (${result.attempts} attempt(s)).`),
    })
  }

  function activate(taskId: SessionTaskId) {
    if (!session || session.endedAt) return undefined
    const next = selectTask(session, taskId, new Date())
    if (next !== session) persist(next)
    return next
  }

  function starterPrompt(taskId: SessionTaskId): string | undefined {
    switch (taskId) {
      case 'sourced_answer': {
        const doc = s.documents[0]
        return doc ? firstDocumentQuestion(doc, s.lang) : t('呢份品牌文件有咩重點？', 'What are the key points in the brand file?')
      }
      case 'shortlist': {
        const [first, second] = s.all
        if (first && second) return t(
          `比較 ${first.name} 同 ${second.name}，然後為較合適嘅一間草擬英文開發信。`,
          `Compare ${first.name} and ${second.name}, then draft an English introduction to the better fit.`,
        )
        return first ? t(`為 ${first.name} 準備買家名單。`, `Shortlist ${first.name}.`) : undefined
      }
      case 'draft': {
        const buyer = s.all.find(item => s.thread.selected.includes(item.id) || item.id === s.active?.id) ?? s.all[0]
        return buyer ? t(`為 ${buyer.name} 起草一封開發電郵。`, `Draft an introduction email to ${buyer.name}.`) : undefined
      }
      case 'opportunity': {
        const buyer = s.all.find(item => s.thread.selected.includes(item.id) || item.id === s.active?.id) ?? s.all[0]
        if (!buyer) return undefined
        const topic = (s.brand.product || s.brand.name).split('|')[0].trim()
        return t(`為 ${buyer.name} 建立新商機：${topic}`, `New opportunity for ${buyer.name}: ${topic}`)
      }
      case 'buyer_switch': {
        const used = new Set([
          ...(s.room.drafts ?? []).map(draft => draft.buyerId),
          ...(s.thread.working ? [s.thread.working.buyerId] : []),
        ])
        const other = s.all.find(buyer => !used.has(buyer.id)) ?? s.all.find(buyer => buyer.id !== s.thread.working?.buyerId)
        return other ? t(`為 ${other.name} 起草一封開發電郵。`, `Draft an introduction email to ${other.name}.`) : undefined
      }
      default:
        return undefined
    }
  }

  function runStarter(taskId: SessionTaskId) {
    const prompt = starterPrompt(taskId)
    if (!prompt) return
    const next = activate(taskId)
    if (!next) return
    if (taskId === 'sourced_answer' && s.documents[0]) {
      s.prepareDocumentQuestion(s.documents[0].id, prompt)
      return
    }
    s.suggest(prompt)
  }

  function runAction(taskId: SessionTaskId) {
    const definition = SESSION_TASK_DEFINITIONS[taskId]
    if (!activate(taskId)) return
    if (definition.action === 'today') s.setPanel('today')
    else if (definition.action === 'drafts') s.setPanel('drafts')
    else s.setPanel(s.canWrite ? 'add' : 'buyers')
  }

  function record(taskId: SessionTaskId, assistance: SessionAssistance) {
    if (!session || session.endedAt) return
    const next = recordTaskResult(session, taskId, { assistance, issue, note }, new Date())
    persist(next)
    setNow(new Date())
  }

  function rememberDraft(taskId: SessionTaskId, patch: { note?: string; issue?: SessionIssue }) {
    if (!session || session.endedAt) return
    const next = updateTaskDraft(session, taskId, patch)
    if (next !== session) persist(next)
  }

  function finish() {
    if (!session || session.endedAt) return
    const ended = finishSession(session, new Date())
    const summary = summarizeSession(ended)
    const nextHistory = appendSessionHistory(history, summary)
    persist(ended, nextHistory)
    setConfirmFinish(false)
    setTab(session.participantId ? 'cohort' : 'report')
    setNow(new Date())
  }

  function eventsSince(startAt: string): PilotEvent[] {
    return s.pilotEvents.filter(event => event.at >= startAt && (!session?.endedAt || event.at <= session.endedAt))
  }

  function feedbackSince(startAt: string): LocalPilotFeedback[] {
    return loadLocalFeedback(readStorage(storage, localFeedbackStorageKey(s.pilotLogScope)))
      .filter(item => item.createdAt >= startAt && (!session?.endedAt || item.createdAt <= session.endedAt))
  }

  function exportReport(format: 'json' | 'markdown') {
    if (!session) return
    const summary = summarizeSession(session, now)
    const blockers = summarizeBlockers(eventsSince(session.startedAt))
    const feedback = feedbackSince(session.startedAt)
    if (format === 'json') {
      downloadJson(sessionReport(session, summary, blockers, feedback, zh, redactExports), 'studio-pilot-session-report.json')
    } else {
      downloadText('studio-pilot-session-report.md', reportMarkdown(session, summary, blockers, feedback, zh, redactExports))
    }
  }

  function runBenchmark() {
    if (benchmarkBusy) return
    setBenchmarkBusy(true)
    setTimeout(() => {
      try { setBenchmark(runPilotBenchmark(new Date())) }
      finally { setBenchmarkBusy(false) }
    }, 0)
  }

  function persistFindings(next: PilotFinding[]) {
    const clean = sanitizeFindings(next)
    if (!writeStorage(storage, findingsKey, serializeFindings(clean))) {
      setFindingNotice({ tone: 'error', text: t('未能儲存本機發現紀錄；請檢查瀏覽器儲存空間。', 'Could not save local findings. Check browser storage.') })
      return false
    }
    setFindings(clean)
    notifyPilotStatus()
    return true
  }

  function editFinding(id: string, patch: Partial<Pick<PilotFinding, 'owner' | 'fixNote'>>) {
    persistFindings(updateFinding(findings, id, patch, new Date()))
  }

  function fillObservedIssue(issue: ObservedFindingIssue) {
    const title = SESSION_TASK_DEFINITIONS[issue.taskId].title[s.lang]
    setFindingDraft({
      participantId: issue.participantId,
      taskId: issue.taskId,
      category: 'usability',
      severity: issue.issue,
      title: t(`${title} 需要檢視`, `${title} needs review`),
      detail: issue.note ?? '',
      owner: '',
      sourceAttemptId: issue.attemptId,
    })
    setFindingNotice({ tone: 'ok', text: t('已將觀察到嘅問題帶入下面表單；揀好類別同標題再按「新增發現」。', 'Loaded the observed issue into the form below; choose a category and title, then select “Add finding”.') })
  }

  function addFinding() {
    const title = findingDraft.title.trim()
    if (!title) {
      setFindingNotice({ tone: 'error', text: t('請輸入簡短嘅發現標題。', 'Enter a short finding title.') })
      return
    }
    let sourceAttemptId = findingDraft.sourceAttemptId
    let sourceAttemptAt: string | undefined
    let sourceSummary: SessionSummary | undefined
    if (sourceAttemptId) {
      const source = mergedAttempts.find(attempt =>
        attempt.summary.id === sourceAttemptId && attempt.summary.participantId === findingDraft.participantId)
      if (!source) {
        sourceAttemptId = ''
      } else {
        sourceAttemptAt = source.summary.endedAt ?? source.summary.startedAt
        sourceSummary = source.summary
      }
    }
    if (!sourceAttemptId) {
      const latest = mergedAttempts.find(attempt =>
        attempt.summary.participantId === findingDraft.participantId && attempt.summary.endedAt)
      if (latest) {
        sourceAttemptId = latest.summary.id
        sourceAttemptAt = latest.summary.endedAt
        sourceSummary = latest.summary
      }
    }
    if (sourceSummary && !isHumanEvidence(sourceSummary)) {
      setFindingNotice({ tone: 'error', text: t('QA 彩排同未驗證紀錄唔可以建立真人發現。', 'QA dry runs and unverified records cannot create a human finding.') })
      return
    }
    if (sourceSummary?.brandId && s.archive.rooms.some(room => room.brand.id === sourceSummary.brandId) && sourceSummary.brandId !== s.brand.id) {
      setFindingNotice({ tone: 'error', text: t('請先打開發現所屬品牌，先可以建立或連結發現。', 'Open the finding’s bound brand before creating or linking it.') })
      return
    }
    const created = createFinding({
      participantId: findingDraft.participantId,
      taskId: findingDraft.taskId,
      category: findingDraft.category,
      severity: findingDraft.severity,
      title,
      detail: findingDraft.detail,
      owner: findingDraft.owner,
      ...(sourceAttemptId ? { sourceAttemptId } : {}),
      ...(sourceAttemptAt ? { sourceAttemptAt } : {}),
      ...(sourceSummary?.brandId ? { brandId: sourceSummary.brandId } : {}),
      ...(sourceSummary?.attestation?.playbookId ? { playbookId: sourceSummary.attestation.playbookId } : {}),
      ...(sourceSummary ? { provenance: 'human' as const } : {}),
    }, new Date())
    if (!created) {
      setFindingNotice({ tone: 'error', text: t('未能新增發現；請檢查標題同欄位。', 'Could not add the finding. Check the title and fields.') })
      return
    }
    if (!persistFindings([...findings, created])) return
    setFindingDraft({ ...blankFindingDraft(), participantId: findingDraft.participantId })
    setFindingNotice({
      tone: 'ok',
      text: t('已新增發現。P0/P1 發現需要修正並喺之後嘅嘗試重測通過先可以解除阻擋。',
        'Finding added. P0/P1 findings keep the cohort blocked until fixed and retested on a later attempt.'),
    })
  }

  function beginFix(id: string) {
    const result = startFindingFix(findings, id, new Date())
    if (!result.ok) return
    if (!persistFindings(result.findings)) return
    setFindingNotice(null)
  }

  function markFixed(finding: PilotFinding) {
    const result = markFindingFixed(findings, finding.id, finding.fixNote ?? '', new Date())
    if (!result.ok) {
      setFindingNotice({
        tone: 'error',
        text: result.error === 'fix_note_required'
          ? t('請先填寫修正備註，再標記為待重測。', 'Enter a fix note before marking the finding ready for retest.')
          : t('未能更新發現狀態。', 'Could not update the finding state.'),
      })
      return
    }
    if (!persistFindings(result.findings)) return
    setFindingNotice({
      tone: 'ok',
      text: t('已標記為「已修正 · 待重測」。請喺之後完成嘅同代號嘗試重測。',
        'Marked as fixed and awaiting retest. Record the retest on a later attempt for the same code.'),
    })
  }

  function decideRetest(finding: PilotFinding, candidates: ReturnType<typeof retestCandidatesForFinding>, passed: boolean) {
    const draft = retestDrafts[finding.id]
    const attemptId = draft?.attemptId || candidates[0]?.summary.id || ''
    if (!attemptId) {
      setFindingNotice({
        tone: 'error',
        text: t('未有可連結嘅之後嘗試；請先完成一次新嘅同代號試用，再返嚟重測。',
          'No later finished attempt is available. Complete a new attempt for this code first.'),
      })
      return
    }
    const candidate = candidates.find(item => item.summary.id === attemptId)
    if (!candidate || !isHumanEvidence(candidate.summary) || (finding.brandId && candidate.summary.brandId !== finding.brandId)) {
      setFindingNotice({ tone: 'error', text: t('重測必須係同一品牌之後嘅真人嘗試。', 'A retest must be a later human attempt on the same brand.') })
      return
    }
    const result = recordFindingRetest(findings, finding.id, {
      attemptId, passed, note: draft?.note ?? '',
    }, new Date())
    if (!result.ok) {
      setFindingNotice({ tone: 'error', text: t('未能記錄重測結果。', 'Could not record the retest result.') })
      return
    }
    if (!persistFindings(result.findings)) return
    setRetestDrafts(current => {
      const next = { ...current }
      delete next[finding.id]
      return next
    })
    setFindingNotice({
      tone: passed ? 'ok' : 'error',
      text: passed
        ? t('重測通過，發現已關閉。原本事故仍然保留喺事故紀錄。',
            'Retest passed and the finding is closed. The original incident remains in the incident log.')
        : t('重測失敗，發現已重新打開。請更新修正備註，再安排下一次重測。',
            'Retest failed; the finding is open again. Update the fix note and schedule another retest.'),
    })
  }

  function reopenById(finding: PilotFinding) {
    const result = reopenFinding(findings, finding.id, new Date())
    if (!result.ok) return
    if (!persistFindings(result.findings)) return
    setFindingNotice({
      tone: 'ok',
      text: t('已重新打開發現；P0/P1 會再次阻擋建議。', 'Finding reopened; P0/P1 blocks the recommendation again.'),
    })
  }

  function exportScript() {
    downloadText('studio-pilot-task-script.md', taskScriptMarkdown(), 'text/markdown')
  }

  function persistDecision(record: PilotDecisionRecord) {
    const serialized = serializeDecisionRecord(record)
    if (!writeStorage(storage, decisionKey, serialized) || readStorage(storage, decisionKey) !== serialized) {
      setReviewNotice({ tone: 'error', text: t('未能儲存本機決定紀錄，請檢查瀏覽器儲存空間。', 'Could not save the local decision record. Check browser storage.') })
      return false
    }
    setDecisionRecord(record)
    notifyPilotStatus()
    setDecisionDraft({
      decision: record.decision,
      rationale: record.rationale ?? '',
      owner: record.owner ?? '',
      followUp: record.followUp ?? '',
    })
    return true
  }

  function saveDecision() {
    if (!decisionDraft.decision) {
      setReviewNotice({ tone: 'error', text: t('請先選擇一個決定，再儲存。', 'Choose a decision before saving.') })
      return
    }
    if (!canRecordDecision(decisionDraft.decision, cohort, { sessionOpen: Boolean(session && !session.endedAt) }) || !decisionDraft.rationale.trim()) {
      setReviewNotice({ tone: 'error', text: t('請填寫理由。所有試用同門檻完成後先可建議託管試用。',
        'Give a rationale. A hosted recommendation requires all five finished sessions and all gates to pass.') })
      return
    }
    const record = createDecisionRecord({
      decision: decisionDraft.decision,
      rationale: decisionDraft.rationale,
      owner: decisionDraft.owner,
      followUp: decisionDraft.followUp,
      basis: currentBasis,
    }, new Date())
    if (!record?.rationale) {
      setReviewNotice({ tone: 'error', text: t('未能儲存決定紀錄；請檢查欄位。', 'Could not save the decision record. Check the fields.') })
      return
    }
    if (decisionRecord?.decision === record.decision) record.decidedAt = decisionRecord.decidedAt
    if (!persistDecision(record)) return
    setReviewNotice({
      tone: 'ok',
      text: t('已儲存決定紀錄（只儲存喺目前瀏覽器範圍，會隨證據包匯出）。',
        'Decision record saved in this browser. Evidence exports include it.'),
    })
  }

  function exportDecision() {
    if (!decisionRecord) return
    const content = pilotDecisionMarkdown(decisionRecord, redactExports, assessment)
    downloadText('studio-pilot-decision-record.md', content, 'text/markdown')
    recordExport('decision-record', exportChecksum(content))
  }

  function exportFacilitatorPack() {
    const viewed = storage ? loadPilotViewed(s.pilotLogScope, storage) : {}
    const packContext = {
      history,
      activeSession: session,
      scorecards,
      importedSlots: imported,
      findings,
      ...(decisionRecord ? { decision: decisionRecord } : {}),
      mode: s.mode,
    }
    const packExports: PilotExportMarkers = {}
    for (const [kind, marker] of Object.entries(exportMarkers) as [PilotExportKind, PilotExportMarker | undefined][]) {
      if (!marker) continue
      if (kind.startsWith('slot-kit:')) {
        const code = runOfShow.codes.find(item => `slot-kit:${item.participantId}` === kind)
        if (code?.exportMarker === 'valid') packExports[kind] = marker
      } else if (isExportMarkerFresh(kind, marker, packContext)) {
        packExports[kind] = marker
      }
    }
    const pack = buildFacilitatorPack({
      scorecards,
      importedSlots: imported,
      findings,
      ...(decisionRecord ? { decision: decisionRecord } : {}),
      viewed,
      exports: packExports,
    }, new Date(), { redactNotes: redactExports })
    downloadJson(pack, 'studio-pilot-facilitator-pack.json')
    recordExport('facilitator-pack', pack.checksum)
    setPackNotice({
      tone: 'ok',
      text: t(`已匯出主持證據包（${redactExports ? '已移除私人文字' : '包含私人文字'}）。入面冇對話、草稿、活動或密件。`,
        `Facilitator pack exported (${redactExports ? 'private notes redacted' : 'private notes included'}). It contains no chats, drafts, events or secrets.`),
    })
  }

  async function handleFacilitatorPackFile(file: File | undefined) {
    if (!file) return
    setConfirmRestore(false)
    setPendingPack(undefined)
    let parsed: unknown
    try { parsed = JSON.parse(await file.text()) } catch {
      setPendingPack(undefined)
      setPackNotice({ tone: 'error', text: FACILITATOR_PACK_ERROR_LABELS.invalid_json[s.lang] })
      return
    }
    const checked = parseFacilitatorPack(parsed)
    if (!checked.ok) {
      setPendingPack(undefined)
      setPackNotice({ tone: 'error', text: FACILITATOR_PACK_ERROR_LABELS[checked.code][s.lang] })
      return
    }
    if (!storage) return packFailure('storage')
    try {
      setPendingPack(preparePackReview(storage, s.pilotLogScope, checked.pack))
    } catch { return packFailure('storage') }
    setPackNotice({
      tone: 'ok',
      text: t('套件已驗證，請先核對預覽，再確認匯入。','Pack validated. Review the preview before importing.'),
    })
  }

  function cancelFacilitatorPackImport() {
    setPendingPack(undefined)
    setPackNotice({ tone: 'ok', text: t('已取消匯入，本機資料冇改動。','Import cancelled. Local data is unchanged.') })
  }

  function packFailure(reason: 'storage' | 'incomplete' | 'invalid' | 'changed') {
    const messages = {
      storage: t('未能讀寫本機審核紀錄。請檢查瀏覽器儲存空間。', 'Could not read or save review records. Check browser storage.'),
      incomplete: t('未能完整復原。請重新載入並核對紀錄。', 'Rollback was incomplete. Reload and check the records before continuing.'),
      invalid: t('核對失敗。請重新載入再檢查證據包或還原點。', 'Verification failed. Reload and check the pack or restore point.'),
      changed: t('審核紀錄已更改，未有覆寫。請重新載入再核對。', 'Review records changed. Nothing was overwritten. Reload and review again.'),
    }
    setConfirmRestore(false)
    if (reason !== 'storage') setPendingPack(undefined)
    setPackNotice({ tone: 'error', text: messages[reason] })
  }

  function showReviewState(state: FacilitatorReviewState) {
    setScorecards(state.scorecards)
    setImported(state.importedSlots)
    setFindings(state.findings)
    setExportMarkers(state.exports ?? {})
    if (canonicalJson(state.decision) !== canonicalJson(decisionRecord)) {
      setDecisionRecord(state.decision)
      setDecisionDraft({
        decision: state.decision?.decision ?? '',
        rationale: state.decision?.rationale ?? '',
        owner: state.decision?.owner ?? '',
        followUp: state.decision?.followUp ?? '',
      })
    }
    setRetestDrafts(current => Object.fromEntries(Object.entries(current).filter(([id]) =>
      canonicalJson(state.findings.find(item => item.id === id)) === canonicalJson(findings.find(item => item.id === id)))))
    setPendingPack(undefined)
    setConfirmRestore(false)
    notifyPilotStatus()
  }

  function confirmFacilitatorPackImport() {
    if (!pendingPack) return
    if (!storage) return packFailure('storage')
    const result = commitPackReview(storage, s.pilotLogScope, pendingPack)
    if (!result.ok) return packFailure(result.reason)
    showReviewState(result.state)
    setPackAudit(result.audit)
    setPackRecovery(result.recovery)
    setPackNotice({ tone: 'ok', text: t(
      `已核對證據包。新增 ${result.audit.newCount}，取代 ${result.audit.replaced?.length ?? 0}，保留本機 ${result.audit.conflicts.length}。`,
      result.message,
    ) })
  }

  function confirmPackRestore() {
    if (!confirmRestore || packRecovery?.kind !== 'snapshot' || pendingPack) return
    if (!storage) return packFailure('storage')
    const result = restorePackReview(storage, s.pilotLogScope, packRecovery.checksum)
    if (!result.ok) return packFailure(result.reason)
    showReviewState(result.state)
    setPackRecovery(result.recovery)
    setPackNotice({ tone: 'ok', text: t('已還原匯入前嘅審核紀錄。', 'Restored review records from before the import.') })
  }

  function purgeLocalPilotData() {
    const feedbackItems = loadLocalFeedback(readStorage(storage, localFeedbackStorageKey(s.pilotLogScope)))
    const removed = {
      currentSession: Boolean(session !== undefined || readStorage(storage, sessionKey)),
      history: history.length,
      scorecards: scorecards.length,
      imported: imported.length,
      findings: findings.length,
      decision: Boolean(decisionRecord || readStorage(storage, decisionKey)),
      events: s.pilotEvents.length,
      feedback: feedbackItems.length,
    }
    const cleared = removePilotRecords(storage, [
      sessionKey, historyKey, scorecardKey, importedKey, findingsKey, decisionKey,
      pilotViewedStorageKey(s.pilotLogScope), exportsKey, packAuditKey, recoveryKey,
      pilotEventsStorageKey(s.pilotLogScope), localFeedbackStorageKey(s.pilotLogScope),
    ])
    setConfirmPurge(false)
    setConfirmRestore(false)
    setPendingPack(undefined)
    setPackNotice(null)
    setPackRecovery(undefined)
    setShowRedactionPreview(false)
    setRedactExports(true)
    if (!cleared) {
      setSession(loadSession(readStorage(storage, sessionKey)))
      setHistory(loadSessionHistory(readStorage(storage, historyKey)))
      setScorecards(loadScorecards(readStorage(storage, scorecardKey)))
      setImported(loadImportedSlots(readStorage(storage, importedKey)))
      setFindings(loadFindings(readStorage(storage, findingsKey)))
      setDecisionRecord(loadDecisionRecord(readStorage(storage, decisionKey)))
      if (readStorage(storage, pilotEventsStorageKey(s.pilotLogScope)) === null) s.resetPilotActivity()
      setReviewNotice({ tone: 'error', text: t('清除未完成，部分資料可能仍然保留。請檢查瀏覽器儲存空間再試。',
        'Cleanup incomplete. Some records may remain. Check browser storage and retry.') })
      return
    }
    s.resetPilotActivity()
    const audit: PilotPurgeAudit = { at: new Date().toISOString(), removed }
    setSession(undefined)
    setHistory([])
    setScorecards([])
    setImported([])
    setFindings([])
    setDecisionRecord(undefined)
    setExportMarkers({})
    setPackAudit(undefined)
    setDecisionDraft({ decision: '', rationale: '', owner: '', followUp: '' })
    setRetestDrafts({})
    setFindingDraft(blankFindingDraft())
    setCohortNotice(null)
    setFindingNotice(null)
    setLabel('Facilitator dry run')
    setNote('')
    setIssue('none')
    setNotice('')
    setBenchmark(undefined)
    const receipt = serializePurgeAudit(audit)
    if (!writeStorage(storage, purgeAuditKey, receipt) || readStorage(storage, purgeAuditKey) !== receipt) {
      setReviewNotice({ tone: 'error', text: t('本機試用資料已移除，但未能儲存清除紀錄。',
        'Local pilot records were removed, but the cleanup receipt could not be saved.') })
      return
    }
    setPurgeAudit(audit)
    notifyPilotStatus()
    setReviewNotice({
      tone: 'ok',
      text: t('已清除呢個瀏覽器範圍嘅本機試用資料；伺服器工作區同已匯出檔案不受影響。',
        'Cleared local pilot data for this account and workspace. Server data and downloaded files are unchanged.'),
    })
  }

  function exportScorecard() {
    const content = scorecardCsv(cohort, { redactNotes: redactExports })
    downloadText('studio-pilot-scorecard.csv', content, 'text/csv')
    recordExport('scorecard-csv', exportChecksum(content))
  }

  function exportKit() {
    const report = pilotKitReport(cohort, history, new Date(), imported, findings, { redactNotes: redactExports, decision: decisionRecord })
    downloadJson(report, 'studio-pilot-kit.json')
    recordExport('pilot-kit', exportChecksum(report))
  }

  function exportEvidenceReport() {
    const localTasks = session ? slotTaskResultsForSession(session, now) : {}
    const content = pilotEvidenceReportMarkdown(cohort, history, imported, new Date(), localTasks, undefined, findings, {
      redactNotes: redactExports, decision: decisionRecord,
    })
    downloadText('studio-pilot-evidence-report.md', content, 'text/markdown')
    recordExport('evidence-report', exportChecksum(content))
  }

  function exportRunSheet() {
    const content = pilotRunSheetMarkdown(cohort, {
      mode: s.mode, activeSession: session, now: new Date(), findings,
      redactNotes: redactExports, decision: decisionRecord,
    })
    downloadText('studio-pilot-run-sheet.md', content, 'text/markdown')
    recordExport('run-sheet', exportChecksum(content))
  }

  const summary = session ? summarizeSession(session, now) : undefined
  const localTasks = useMemo(() => session ? slotTaskResultsForSession(session, new Date()) : {}, [session])
  const mergedAttempts = useMemo(() => mergeAttemptEvidence(history, imported, localTasks).filter(item => isHumanEvidence(item.summary)), [history, imported, localTasks])
  const cohort = useMemo(
    () => evaluatePilotCohort(history, scorecards, session, undefined, imported, findings, localTasks),
    [history, scorecards, session, imported, findings, localTasks],
  )
  const observedIssues = useMemo<ObservedFindingIssue[]>(() => {
    const items: ObservedFindingIssue[] = []
    for (const attempt of mergedAttempts) {
      const code = attempt.summary.participantId
      if (!code) continue
      const attemptAt = attempt.summary.endedAt ?? attempt.summary.startedAt
      for (const task of attempt.taskResults ?? []) {
        if (task.issue === 'none') continue
        if (findings.some(finding => finding.sourceAttemptId === attempt.summary.id && finding.taskId === task.id)) continue
        items.push({
          key: `${attempt.summary.id}:${task.id}`,
          participantId: code,
          attemptId: attempt.summary.id,
          attemptAt,
          taskId: task.id,
          issue: task.issue,
          ...(task.note ? { note: task.note } : {}),
        })
      }
    }
    return items
  }, [mergedAttempts, findings])
  const runOfShow = useMemo(() => evaluateRunOfShow({
    roster: PILOT_ROSTER,
    history,
    scorecards,
    importedSlots: imported,
    findings,
    ...(decisionRecord ? { decision: decisionRecord } : {}),
    ...(session ? { activeSession: session } : {}),
    exports: exportMarkers,
    mode: s.mode,
  }), [history, scorecards, imported, findings, decisionRecord, session, exportMarkers, s.mode])

  function scrollAndFocus(selector: string) {
    const element = document.querySelector(selector) as HTMLElement | null
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    element?.focus()
  }

  function handleRunHelper(participantId: string, helper: 'attestation' | 'brand' | 'playbook' | 'runner') {
    if (helper === 'brand') { s.setPanel('brands'); return }
    if (helper === 'playbook') { s.setPanel('profile'); return }
    if (helper === 'runner') { setTab('runner'); return }
    const row = document.querySelector(`[data-cohort-row="${participantId}"]`)
    row?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const missing = row?.querySelector('[data-attest-present]:not(:checked), [data-attest-consent]:not(:checked), [data-attest-offline]:not(:checked)') as HTMLElement | null
    missing?.focus()
  }

  function handleHandoffAction(item: HandoffCheckItem) {
    const code = item.missing[0]
    if (item.key === 'imported-kits') {
      setTab('cohort')
      window.setTimeout(() => scrollAndFocus('[data-import-slot-button]'), 0)
      return
    }
    if (item.key === 'scorecards') {
      setTab('cohort')
      window.setTimeout(() => {
        const select = code
          ? document.querySelector(`[data-score-participant="${code}"][data-score-criterion="accuracy"]`) as HTMLElement | null
          : null
        if (select) { select.scrollIntoView({ behavior: 'smooth', block: 'center' }); select.focus() }
        else if (code) scrollAndFocus(`[data-cohort-row="${code}"]`)
      }, 0)
      return
    }
    if (item.key === 'findings') {
      setTab('findings')
      window.setTimeout(() => {
        const first = findings.find(finding =>
          isCriticalFinding(finding) && finding.state !== 'closed'
          && finding.provenance !== 'qa_dry_run' && finding.provenance !== 'legacy_unverified')
        scrollAndFocus(first ? `[data-finding="${first.id}"]` : '[data-finding-form]')
      }, 0)
      return
    }
    if (item.key === 'decision') { scrollAndFocus('[data-decision-select]'); return }
    if (item.key === 'facilitator-pack') { scrollAndFocus('[data-export-facilitator-pack]'); return }
    setTab('cohort')
    window.setTimeout(() => scrollAndFocus('[data-export-evidence-report]'), 0)
  }

  function openExportControl(kind: PilotExportKind) {
    if (kind === 'facilitator-pack' || kind === 'decision-record') {
      scrollAndFocus(kind === 'facilitator-pack' ? '[data-export-facilitator-pack]' : '[data-export-decision]')
      return
    }
    setTab('cohort')
    window.setTimeout(() => {
      if (kind.startsWith('slot-kit:')) {
        const code = kind.slice('slot-kit:'.length)
        const selector = `[data-export-slot="${code}"]`
        scrollAndFocus(document.querySelector(selector) ? selector : '[data-import-slot-button]')
      } else scrollAndFocus(`[data-export-${kind === 'scorecard-csv' ? 'scorecard' : kind}]`)
    }, 0)
  }

  function openRating(code: string, criterion: ScorecardCriterion) {
    setTab('cohort')
    window.setTimeout(() => {
      const selector = `[data-score-participant="${code}"][data-score-criterion="${criterion}"]`
      scrollAndFocus(document.querySelector(selector) ? selector : `[data-cohort-row="${code}"]`)
    }, 0)
  }

  const recommendation = pilotRecommendation(cohort)
  const assessment = useMemo(() => assessPilotDecision(decisionRecord, cohort, findings), [decisionRecord, cohort, findings])
  const { basis: currentBasis, changes: allBasisChanges } = assessment
  const decisionChanged = assessment.status === 'review'
  const packImpact = useMemo(() => pendingPack ? previewPackImpact(pendingPack, session, s.mode) : undefined, [pendingPack, session, s.mode])
  const staleExports = useMemo(() => stalePilotExports(exportMarkers, {
    history, scorecards, importedSlots: imported, findings, decision: decisionRecord, activeSession: session, mode: s.mode,
  }), [exportMarkers, history, scorecards, imported, findings, decisionRecord, session, s.mode])
  const restoreAvailable = useMemo(() => canRestorePack(storage, s.pilotLogScope, packRecovery),
    [storage, s.pilotLogScope, packRecovery, scorecards, imported, findings, decisionRecord, exportMarkers, tab])
  const ratingChanges = allBasisChanges.filter(change => change.kind === 'rating' && change.participantId && change.criterion)
  const criticalFinding = findings.find(item => isCriticalFinding(item) && item.state !== 'closed' && !findingExcludedFromHumanGate(item))
  const draftSource = mergedAttempts.find(attempt => findingDraft.sourceAttemptId
    ? attempt.summary.id === findingDraft.sourceAttemptId && attempt.summary.participantId === findingDraft.participantId
    : attempt.summary.participantId === findingDraft.participantId && Boolean(attempt.summary.endedAt))
  const brandIsHere = (brandId?: string) => Boolean(brandId && s.archive.rooms.some(room => room.brand.id === brandId))
  const draftReady = Boolean(draftSource && (!brandIsHere(draftSource.summary.brandId) || draftSource.summary.brandId === s.brand.id))
  const exportStatus = redactExports ? t('已移除私人文字','Redacted') : t('包含私人文字','Includes private notes')
  const readiness = evaluatePilotReadiness(cohort, { mode: s.mode, activeSession: session, importedCount: imported.length })
  const findingsStatus: 'clear' | 'tracking' | 'blocking' = cohort.unresolvedCriticalIncidents > 0 || cohort.criticalFindingsOpen > 0
    ? 'blocking' : findings.some(finding => finding.state !== 'closed') ? 'tracking' : 'clear'
  const synthesis = useMemo(() => buildPilotSynthesis(cohort, mergedAttempts, findings), [cohort, mergedAttempts, findings])
  const redactionSummary = useMemo(
    () => buildRedactionSummary(cohort, mergedAttempts, findings, decisionRecord),
    [cohort, mergedAttempts, findings, decisionRecord],
  )
  const redactedPreview = useMemo(() => {
    if (!showRedactionPreview) return ''
    return pilotEvidenceReportMarkdown(cohort, history, imported, new Date(), localTasks, undefined, findings, {
      redactNotes: true, decision: decisionRecord,
    })
  }, [showRedactionPreview, cohort, history, imported, localTasks, findings, decisionRecord])
  const parked = Boolean(session && !session.endedAt && ((session.threadId && session.threadId !== s.thread.id) || (session.brandId && session.brandId !== s.brand.id)))
  const active = Boolean(session && !session.endedAt && !parked)
  const current = session?.tasks.find(task => task.id === session.current)
  const nextPending = session && current?.status === 'done'
    ? session.tasks.find(task => task.status === 'pending') : undefined
  const blockers = session ? summarizeBlockers(eventsSince(session.startedAt)) : []
  const feedback = session ? feedbackSince(session.startedAt) : []
  const averageConfidence = feedback.length
    ? (feedback.reduce((sum, item) => sum + item.confidence, 0) / feedback.length).toFixed(1) : '—'
  const cohortStatusLabel = cohort.status === 'empty' ? t('未開始','Not started')
    : cohort.status === 'blocked' ? t('有嚴重事故 · 暫停','Blocked · pause')
      : cohort.status === 'ready' ? t('全部門檻達成','All gates met')
        : t('進行中','In progress')
  const tabs = useMemo(() => [
    { id: 'cohort' as const, label: zh ? '五人試用' : 'Pilot cohort', icon: Users },
    { id: 'findings' as const, label: zh ? '試用發現' : 'Pilot findings', icon: AlertTriangle },
    { id: 'review' as const, label: zh ? '試用檢視' : 'Pilot review', icon: BarChart3 },
    { id: 'runner' as const, label: zh ? '任務流程' : 'Task runner', icon: Play },
    { id: 'report' as const, label: zh ? '試用報告' : 'Session report', icon: ClipboardList },
    { id: 'benchmark' as const, label: zh ? '準確度基準' : 'Accuracy benchmark', icon: Activity },
  ], [zh])

  return <section className="bos-session" data-pilot-session aria-label={t('引導試用工作台','Facilitator session')}>
    <header className="bos-session-head">
      <div>
        <span className="bos-session-kicker"><ClipboardList size={14} aria-hidden />{t('引導試用工作台','Facilitator session')}</span>
        <h3>{t('五人試用、任務流程、報告同準確度基準','Pilot cohort, task runner, report and accuracy baseline')}</h3>
        <p>{t('喺同一個對話入面安排五位參加者嘅試用、記錄協助程度、為已完結試用評分、檢視阻礙，再匯出報告同任務腳本。',
          'Prepare the five-person pilot, run tasks, record assistance, score finished sessions, review blockers and export reports and the task script inside the same chat.')}</p>
      </div>
    </header>
    <p className="bos-session-banner" data-session-banner role="note">
      <ShieldCheck size={15} aria-hidden />
      {t('模擬任務工具：工具本身唔會呼叫模型或寄出電郵；只會儲存本機流程紀錄。對話回覆視乎目前模式。',
        'Simulation task tool: this tool makes no model calls or sends email; it only stores local workflow records. Chat replies follow the current mode.')}
    </p>
    <nav className="bos-session-tabs" role="tablist" aria-label={t('試用工作台分頁','Session workspace tabs')}>
      {tabs.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
        data-session-tab={item.id} tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)}>
        <item.icon size={15} aria-hidden />{item.label}
      </button>)}
    </nav>
    {notice && <p role="status" className="bos-session-notice">{notice}</p>}

    {tab === 'cohort' && <div role="tabpanel" className="bos-session-panel" data-session-cohort>
      {parked && session && <section className="bos-session-card" data-session-parked data-cohort-parked>
        <h4>{t('呢個試用屬於另一個對話','This session belongs to another conversation')}</h4>
        <p data-parked-brand={session.brandId}>
          {t('已綁定品牌','Bound brand')} {parkedRoom?.brand.name ?? session.brandId}
          {' · '}{t('原本對話','Original conversation')} {parkedThread?.title || session.label}
        </p>
        <p>{t('計時、任務同備註仍然綁住原本對話。返去嗰個對話先可以繼續。其他代號同 QA 彩排都會保持鎖定。',
          'The timer, tasks and notes stay on the original conversation. Return there to continue. Other slots and QA dry runs stay locked.')}</p>
        {session.threadId && session.brandId && <button type="button" className="g-primary" data-return-session onClick={returnToBoundSession}>
          {t('返回原本對話','Return to the original conversation')}
        </button>}
      </section>}
      {assigned && !active && <section className="bos-session-card" data-pilot-handoff={assigned.id}>
        <h4>{assigned.id} · {assigned.role[s.lang]} · {assigned.languageLabel[s.lang]}</h4>
        <p>{t('主持會記錄每項任務嘅時間、協助程度、問題同簡短備註。只用測試資料。你可以隨時停止。',
          'The facilitator will record task times, help received, issues and brief notes. Use only test data. You can stop at any time.')}</p>
        <label className="bos-redaction-toggle">
          <input type="checkbox" data-participant-present data-attest-present checked={Boolean(slotAttest[assigned.id]?.present)} onChange={event => setAttest(assigned.id, 'present', event.target.checked)} />
          {t('主持確認參加者在場。','I confirm the participant is present.')}
        </label>
        <label className="bos-redaction-toggle">
          <input type="checkbox" data-attest-consent checked={Boolean(slotAttest[assigned.id]?.consent)} onChange={event => setAttest(assigned.id, 'consent', event.target.checked)} />
          {t('參加者已同意今次離線試用。','The participant consented to this offline session.')}
        </label>
        <p className="bos-session-muted" data-attest-assignment={assigned.id}>
          {t('指定流程','Assigned playbook')} {rosterAssignment(assigned.id)?.playbookId} · {t('目前品牌','current brand')} {s.brand.name} · {t('離線模擬','offline simulation')}
        </p>
        <label className="bos-redaction-toggle">
          <input type="checkbox" data-attest-offline checked={Boolean(slotAttest[assigned.id]?.offline)} onChange={event => setAttest(assigned.id, 'offline', event.target.checked)} />
          {t('確認今次係離線模擬，唔會寄信或使用付費模型。','I confirm this session stays offline, with no sending and no paid model use.')}
        </label>
        <div className="bos-session-actions-row">
          <button type="button" className="g-primary" data-cohort-start={assigned.id} disabled={sessionOpen || !bindingFor(assigned.id).matches || !attestReady(assigned.id)}
            onClick={() => startSlot(assigned)}>
            <Play size={14} aria-hidden />{session?.endedAt ? t('開始重測','Start retest') : t('開始試用','Start session')} · {assigned.id}
          </button>
        </div>
      </section>}
      <section className="bos-session-card">
        <header className="bos-session-run-head">
          <div>
            <span className="bos-session-kicker"><Users size={14} aria-hidden />{t('五人內部試用 · P01–P05','Five-person internal pilot · P01–P05')}</span>
            <h4>{t('試用名單、任務腳本同評分卡','Pilot roster, task script and scorecard')}</h4>
            <p>{t('每位參加者喺自己嘅隔離工作區匯出代號套件，主持喺呢度匯入合併五人名單，再睇門檻同匯出證據報告。未標明代號嘅示範試用唔會計入。過程保持離線模擬：0 個模型呼叫、0 封寄出電郵。',
              'Each participant exports a coded slot kit from their isolated workspace; import the five kits here to merge the cohort, review gates and export the evidence report. Unlabeled dry runs never count toward the five-person roster. Stay in simulation: 0 model calls, 0 emails sent.')}</p>
          </div>
          <span className="bos-session-pill" data-cohort-status={cohort.status}>{cohortStatusLabel}</span>
        </header>
        <dl className="bos-session-metrics" data-cohort-metrics>
          <div><dt>{t('已記錄試用','Sessions recorded')}</dt><dd data-cohort-metric="run">{cohort.run}/{cohort.planned}</dd></div>
          <div><dt>{t('QA 彩排','QA dry runs')}</dt><dd data-cohort-metric="qa">{cohort.qaAttempts}</dd></div>
          <div><dt>{t('核心流程自行完成','Core path unaided')}</dt><dd data-cohort-metric="core-unaided">{cohort.coreUnaided}/{cohort.planned}</dd></div>
          <div><dt>{t('核心流程中位時間','Median core path')}</dt><dd data-cohort-metric="median-core">{cohort.coreCompleted > 0 && cohort.medianCoreMs > 0 ? formatMs(cohort.medianCoreMs) : '—'}</dd></div>
          <div><dt>{t('已完成評分卡','Scorecards complete')}</dt><dd data-cohort-metric="scorecards">{cohort.scorecardsComplete}/{cohort.planned}</dd></div>
          <div><dt>{t('已匯入套件','Imported kits')}</dt><dd data-cohort-metric="imported">{cohort.importedSlots}/{cohort.planned}</dd></div>
          <div><dt>{t('P0 / P1 事故','P0 / P1 incidents')}</dt><dd data-cohort-metric="critical">{cohort.criticalIssues}</dd></div>
        </dl>
        <p className="bos-cohort-recommendation" data-cohort-recommendation={recommendation.key}>
          <b>{recommendation.label[s.lang]}:</b> {recommendation.detail[s.lang]}
        </p>
        <div className="bos-session-actions-row">
          <button type="button" className="g-link" data-export-evidence-report onClick={exportEvidenceReport}>
            <Download size={14} aria-hidden />{t('證據報告 Markdown','Evidence report Markdown')}
          </button>
          <button type="button" className="g-link" data-export-task-script onClick={exportScript}>
            <Download size={14} aria-hidden />{t('任務腳本 Markdown','Task script Markdown')}
          </button>
          <button type="button" className="g-link" data-export-scorecard onClick={exportScorecard}>
            <Download size={14} aria-hidden />{t('評分卡 CSV（5 行）','Scorecard CSV (5 rows)')}
          </button>
          <button type="button" className="g-link" data-export-pilot-kit onClick={exportKit}>
            <Download size={14} aria-hidden />{t('試用套件 JSON','Pilot kit JSON')}
          </button>
          <button type="button" className="g-link" data-open-findings onClick={() => setTab('findings')}>
            <AlertTriangle size={14} aria-hidden />{t('試用發現同重測','Pilot findings & retests')} ({cohort.openFindings})
          </button>
          <label className="bos-redaction-toggle">
            <input type="checkbox" data-redaction-toggle checked={redactExports}
              onChange={event => { setRedactExports(event.target.checked); setShowRedactionPreview(false) }} />
            {t('匯出時移除私人文字','Redact private text on export')}
          </label>
        </div>
        <p className="bos-session-muted">{t(
          `標準流程 ${PILOT_SESSION_MINUTES} 分鐘（預先準備工作區；如由參加者設定可加最多 5 分鐘）。核心流程係任務 1–5：引用回答 → 買家名單 → 電郵草稿 → 商機 → 下次跟進；任務 6–7 切換買家同復原會分開報告。`,
          `${PILOT_SESSION_MINUTES}-minute standard flow with a pre-seeded workspace (add up to 5 min if the participant sets it up). The core path is tasks 1–5: sourced answer → shortlist → draft → opportunity → follow-up; tasks 6–7 test buyer switching and recovery and are reported separately.`,
        )}</p>
        {active && session && <p className="bos-session-notice" role="status" data-cohort-active>
          {session.participantId
            ? t(`${session.participantId} 試用進行中。請先完結先開始其他代號。`, `${session.participantId} is active. Finish it before starting another slot.`)
            : t('目前有一個未標記嘅示範試用進行中；請先完結，再開始五人試用。', 'A facilitator dry run is active. Finish it before starting a cohort slot.')}
          {' '}
          <button type="button" className="g-link" onClick={() => setTab('runner')}>{t('返去任務流程','Go to task runner')}</button>
        </p>}
      </section>
      <section className="bos-session-card" data-cohort-import>
        <header className="bos-session-report-head">
          <div>
            <h4>{t('匯入參加者套件','Import participant slot kits')}</h4>
            <p>{t('每位參加者喺自己嘅隔離工作區完結同評分之後，匯出該代號嘅套件；主持喺呢度逐份匯入合併。套件只包含代號、時間、協助程度、問題、備註同評分卡，冇對話或者買家資料。',
              'Each participant exports a coded slot kit from their isolated workspace after finishing and scoring; the facilitator imports the files here to merge the cohort. Kits contain only code, timings, assistance, issues, observer notes and scorecards — no chats or buyer data.')}</p>
          </div>
          <span className="bos-session-offline">{t('本地合併 · 0 模型呼叫','Local merge · 0 model calls')}</span>
        </header>
        <div className="bos-session-actions-row">
          <input ref={importInputRef} type="file" accept=".json,application/json" style={{ display: 'none' }}
            data-import-slot-input
            onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              void handleImportFile(file)
            }} />
          <button type="button" className="g-primary" data-import-slot-button onClick={() => importInputRef.current?.click()}>
            <Upload size={15} aria-hidden />{t('匯入試用套件 (.json)','Import slot kit (.json)')}
          </button>
          {imported.length > 0 && <button type="button" className="g-link" data-clear-all-imports onClick={() => {
            if (!persistImported([])) return
            setCohortNotice({ tone: 'ok', text: t('已移除全部匯入套件；本機紀錄不變。', 'Removed all imported kits; local records are unchanged.') })
          }}>{t('清除全部匯入','Clear imported kits')}</button>}
        </div>
        {cohortNotice && <p className="bos-session-notice" role={cohortNotice.tone === 'error' ? 'alert' : 'status'}
          data-cohort-notice={cohortNotice.tone}>{cohortNotice.text}</p>}
        <p className="bos-session-muted">{t('檔案內嘅 checksum 用嚟偵測修改或損壞，唔係加密簽署；請只從可信嘅參加者工作區匯出。',
          'The checksum inside each file detects modification or corruption; it is not a cryptographic signature. Export only from trusted participant workspaces.')}</p>
      </section>
      <section className="bos-session-card" data-cohort-gates>
        <h4>{t('五人試用門檻','Five-person pilot gates')}</h4>
        <ul className="bos-cohort-gates">
          {cohort.gates.map(gate => <li key={gate.key} data-cohort-gate={gate.key} data-passed={gate.passed}>
            <span className="bos-cohort-gate-mark" aria-hidden>{gate.passed ? <Check size={14} aria-hidden /> : '○'}</span>
            <div><b>{gate.label[s.lang]}</b><small>{gate.detail[s.lang]}</small></div>
          </li>)}
        </ul>
        <p className="bos-session-muted">{t('時間、協助程度同 P0/P1 數字由系統根據試用紀錄計算；引用準確度、隔離、保留同信心由主持按評分卡四項 1–5 分輸入。重跑某位參加者唔會抹走之前嘅 P0/P1 事故；自動化驗收只係準備，唔算真人試用證據。',
          'Time, assistance and P0/P1 counts are derived from session records. Citation accuracy, isolation, preservation and confidence come from the four facilitator-entered 1–5 ratings. Re-running a slot never clears earlier P0/P1 incidents; automated acceptance is preparation, not human-pilot evidence.')}</p>
      </section>
      <section className="bos-session-card" data-run-of-show>
        <h4>{t('試用流程檢查清單','Run-of-show checklist')}</h4>
        <p className="bos-session-muted">{t('每個代號只會顯示下一個未完成步驟；所有狀態由真實試用紀錄同已完成下載嘅匯出標記計算。開始試用仍然需要完成主持人聲明同品牌綁定。',
          'Each code shows only its next incomplete step. All states come from real session records and completed download markers. Starting still requires the facilitator attestation and brand binding.')}</p>
        <ul className="bos-run-list">
          {runOfShow.codes.map(item => {
            const participant = PILOT_ROSTER.find(person => person.id === item.participantId)
            const binding = bindingFor(item.participantId)
            const startDisabled = sessionOpen || !binding.matches || !attestReady(item.participantId) || s.mode === 'live'
            const exportDisabled = !binding.matches
            const attest = slotAttest[item.participantId]
            const missingAttestation = [
              !attest?.present ? t('在場','presence') : '',
              !attest?.consent ? t('同意','consent') : '',
              !attest?.offline ? t('離線','offline') : '',
            ].filter(Boolean)
            let blocker: { code: string; text: string; helper?: 'attestation' | 'brand' | 'playbook' | 'runner' } = { code: 'none', text: '' }
            if (item.nextStep === 'start') {
              if (s.mode === 'live') blocker = { code: 'mode', text: t('請切換至離線模擬模式','Switch to Offline simulation mode') }
              else if (sessionOpen) blocker = { code: 'session-open', text: t('請先完結或返回目前試用','Finish or resume the open session first'), helper: 'runner' }
              else if (!binding.matches) {
                if (binding.reason === 'playbook') {
                  blocker = { code: 'playbook', text: t(`需要 ${binding.playbookId} 流程`,`Switch to the ${binding.playbookId} playbook`), helper: 'playbook' }
                } else {
                  blocker = {
                    code: 'brand',
                    text: t(`請先打開 ${binding.requiredBrandName ?? binding.requiredBrandId ?? '指定品牌'}`,`Open ${binding.requiredBrandName ?? binding.requiredBrandId ?? 'the assigned brand'} first`),
                    helper: 'brand',
                  }
                }
              } else if (missingAttestation.length) {
                blocker = {
                  code: 'attestation',
                  text: t(`仍需確認：${missingAttestation.join('、')}`,`Needs ${missingAttestation.join(', ')} attestation`),
                  helper: 'attestation',
                }
              }
            } else if (item.nextStep === 'export' && !binding.matches) {
              if (binding.reason === 'playbook') {
                blocker = { code: 'playbook', text: t(`需要 ${binding.playbookId} 流程`,`Switch to the ${binding.playbookId} playbook`), helper: 'playbook' }
              } else {
                blocker = {
                  code: 'brand',
                  text: t(`請先打開 ${binding.requiredBrandName ?? binding.requiredBrandId ?? '指定品牌'}`,`Open ${binding.requiredBrandName ?? binding.requiredBrandId ?? 'the assigned brand'} first`),
                  helper: 'brand',
                }
              }
            }
            return <li key={item.participantId} className="bos-run-row" data-run-code={item.participantId}
              data-run-stage={item.stage} data-run-next={item.nextStep}
              data-run-blocker={blocker.code} data-run-export-marker={item.exportMarker ?? 'none'}>
              <b>{item.participantId}</b>
              <span data-run-stage-label>{runStageText(item.stage, zh)}</span>
              <small data-run-next-label>{runNextText(item.nextStep, zh)}</small>
              {item.exportMarker === 'stale' && <small data-run-marker-stale>{t('匯出標記已過時（checksum 不符）','Export marker stale (checksum mismatch)')}</small>}
              {blocker.text && <small data-run-blocker-reason>{blocker.text}</small>}
              {blocker.helper && <button type="button" className="g-link" data-run-helper={blocker.helper}
                data-run-participant={item.participantId} onClick={() => handleRunHelper(item.participantId, blocker.helper!)}>
                {runHelperText(blocker.helper, zh)}
              </button>}
              {item.nextStep === 'start' && participant && <button type="button" className="g-primary" data-run-action="start"
                data-run-participant={item.participantId} disabled={startDisabled} onClick={() => startSlot(participant)}>
                {t('開始試用','Start session')}
              </button>}
              {item.nextStep === 'finish' && <button type="button" className="g-btn" data-run-action="finish"
                data-run-participant={item.participantId} onClick={() => setTab('runner')}>
                {t('前往任務流程','Open runner')}
              </button>}
              {item.nextStep === 'score' && <button type="button" className="g-btn" data-run-action="score"
                data-run-participant={item.participantId} onClick={() => (document.querySelector(`[data-cohort-scorecard="${item.participantId}"] select`) as HTMLElement | null)?.focus()}>
                {t('前往評分','Score slot')}
              </button>}
              {item.nextStep === 'export' && <button type="button" className="g-btn" data-run-action="export"
                data-run-participant={item.participantId} disabled={exportDisabled} onClick={() => exportSlot(item.participantId)}>
                {t('匯出套件','Export kit')}
              </button>}
            </li>
          })}
        </ul>
      </section>
      <section className="bos-session-card" data-cohort-roster>
        <header className="bos-session-report-head">
          <div>
            <h4>{t('五位參加者代號','Five participant slots')}</h4>
            <p>{t('每位參加者只可以用一個代號。試用完結後喺所屬工作區評分同匯出套件；重跑會保留之前嘅嘗試同嚴重事故紀錄；匯入嘅套件喺主持工作區只讀。',
              'Use one code per participant. Score and export the kit inside that participant workspace after finishing; re-running keeps earlier attempts and critical incidents; imported kits are read-only in the facilitator workspace.')}</p>
          </div>
        </header>
        <ul className="bos-cohort-list">
          {cohort.rows.map(row => {
            const participant = row.participant
            const binding = bindingFor(participant.id)
            const rowSummary = row.summary
            const state = cohortRowStatus(row)
            const card = row.scorecard
            const finished = Boolean(rowSummary?.endedAt)
            const sameBrand = !rowSummary?.brandId || rowSummary.brandId === s.brand.id
            const source = evidenceSourceOf(row)
            const latestIsLocal = Boolean(rowSummary && history.some(item => item.id === rowSummary.id))
            const canScore = finished && latestIsLocal && sameBrand
            return <li key={participant.id} data-cohort-row={participant.id} data-cohort-state={state} tabIndex={-1}>
              <header className="bos-cohort-row-head">
                <div>
                  <span className="bos-cohort-code">{participant.id}</span>
                  <b>{participant.role[s.lang]}</b>
                  <small>{participant.languageLabel[s.lang]} · {participant.playbookLabel[s.lang]} · {participant.focus[s.lang]}</small>
                </div>
                <span className="bos-session-pill" data-cohort-state-pill={state}>{rowStateLabels[state][s.lang]}</span>
              </header>
              <p className="bos-session-muted bos-cohort-provenance" data-cohort-source={source} data-cohort-source-participant={participant.id}>
                <b>{source === 'mixed' ? t('本機＋匯入','Local + imported') : source === 'imported' ? t('已匯入','Imported') : source === 'local' ? t('本機工作區','Local workspace') : t('未有證據','No evidence yet')}</b>
                {source === 'mixed' ? ` · ${t('本機','local')} ${row.localAttempts ?? 0} · ${t('匯入','imported')} ${row.importedAttempts ?? 0}` : ''}
                {row.imported ? ` · checksum ${row.imported.checksum} · ${formatDate(row.imported.importedAt, zh)}` : ''}
                {row.openFindings ? ` · ${row.openFindings} ${t('個未關閉發現','open finding(s)')}` : ''}
              </p>
              <p className="bos-session-muted" data-slot-binding={participant.id} data-slot-match={binding.matches ? 'yes' : 'no'}>
                {t('指定流程','Assigned playbook')} {binding.playbookId}
                {' · '}{binding.boundBrandId
                  ? `${t('已綁定品牌','Bound brand')} ${binding.boundBrandName ?? binding.boundBrandId}`
                  : t('未綁定品牌','Not bound yet')}
                {' · '}{binding.matches
                  ? t('呢個對話符合','This chat matches')
                  : binding.reason === 'playbook'
                    ? t(`需要 ${binding.playbookId}`, `Requires ${binding.playbookId}`)
                    : t(`請先打開 ${binding.requiredBrandName ?? binding.requiredBrandId ?? binding.playbookId}`, `Open ${binding.requiredBrandName ?? binding.requiredBrandId ?? binding.playbookId} first`)}
              </p>
              {row.active && rowSummary && <p className="bos-session-muted">{t('新一次嘗試進行中；下面嘅摘要係之前已完結嘅紀錄。',
                'New attempt in progress; the summary below is from the previous finished session.')}</p>}
              {rowSummary
                ? <p className="bos-session-muted" data-cohort-summary={participant.id}>
                    {t('最近一次','Latest')}: {formatDate(rowSummary.endedAt ?? rowSummary.startedAt, zh)} · {t('完成','Completed')} {rowSummary.completed}/{rowSummary.total}
                    {' · '}{t('自行','unaided')} {rowSummary.unaided} · {t('核心流程','core path')} {rowSummary.coreCompleted ?? 0}/{CORE_PATH_TASK_IDS.length}
                    {' · '}{formatMs(rowSummary.durationMs)} · P0 {rowSummary.issues.p0} / P1 {rowSummary.issues.p1}
                    {row.attempts > 1 ? ` · ${t('嘗試次數','attempts')} ${row.attempts}` : ''}
                  </p>
                : <p className="bos-session-muted">{row.active
                    ? t('第一次嘗試進行中，完結後會顯示摘要。','First attempt in progress; the summary appears when you finish it.')
                    : t('仲未開始。','Not started yet.')}</p>}
              {row.priorCriticalIssues > 0 && <p className="bos-cohort-warning" data-cohort-prior-critical={participant.id}>
                {t(`之前嘅嘗試記錄咗 ${row.priorCriticalIssues} 個 P0/P1 事故；安全門檻會繼續保留。`,
                  `Earlier attempts recorded ${row.priorCriticalIssues} P0/P1 incident${row.priorCriticalIssues === 1 ? '' : 's'}; the safety gate keeps them.`)}
              </p>}
              <div className="bos-session-actions-row">
                {row.active ? (
                  <button type="button" className="g-btn" data-cohort-resume={participant.id} onClick={() => setTab('runner')}>
                    {t('返回任務流程','Resume in task runner')}
                  </button>
                ) : s.assignedPilotCode || (row.imported && (row.localAttempts ?? 0) === 0) ? null : (
                  <div data-attest={participant.id}>
                    <p className="bos-session-muted" data-attest-assignment={participant.id}>
                      {t('指定流程','Assigned playbook')} {rosterAssignment(participant.id)?.playbookId} · {t('目前品牌','current brand')} {s.brand.name} ({brandPlaybook(s.brand)}) · {t('離線模擬','offline simulation')}. {t('確認只係本機主持聲明，唔係身份證明。','This is a local facilitator statement, not identity proof.')}
                    </p>
                    <label className="bos-redaction-toggle">
                      <input type="checkbox" data-attest-present checked={Boolean(slotAttest[participant.id]?.present)} onChange={event => setAttest(participant.id, 'present', event.target.checked)} />
                      {t('參加者在場','Participant is present')}
                    </label>
                    <label className="bos-redaction-toggle">
                      <input type="checkbox" data-attest-consent checked={Boolean(slotAttest[participant.id]?.consent)} onChange={event => setAttest(participant.id, 'consent', event.target.checked)} />
                      {t('已記錄同意','Consent recorded')}
                    </label>
                    <label className="bos-redaction-toggle">
                      <input type="checkbox" data-attest-offline checked={Boolean(slotAttest[participant.id]?.offline)} onChange={event => setAttest(participant.id, 'offline', event.target.checked)} />
                      {t('離線模擬','Offline simulation')}
                    </label>
                  <button type="button" className={rowSummary ? 'g-btn' : 'g-primary'} data-cohort-start={participant.id} disabled={sessionOpen || !binding.matches || !attestReady(participant.id)}
                    onClick={() => startSlot(participant)}>
                    <Play size={14} aria-hidden />{rowSummary ? t('重新開始此代號','Start a new attempt') : t('開始此代號','Start slot')}
                  </button>
                  </div>
                )}
                {(row.localAttempts ?? 0) > 0 && <button type="button" className="g-btn" data-export-slot={participant.id} onClick={() => exportSlot(participant.id)}>
                  <Download size={14} aria-hidden />{t('匯出此代號套件','Export slot kit')} · {exportStatus}
                </button>}
                {row.imported && <button type="button" className="g-link" data-clear-import={participant.id} onClick={() => removeImport(participant.id)}>
                  {t('移除匯入','Remove imported')}
                </button>}
              </div>
              {canScore ? <div className="bos-cohort-scorecard" data-cohort-scorecard={participant.id}>
                <p className="bos-session-muted" data-score-brand={participant.id}>
                  {t('已綁定品牌','Bound brand')} {rowSummary?.brandId ?? '—'} · {rowSummary?.attestation?.playbookId ?? participant.playbook}
                </p>
                <div className="bos-cohort-criteria">
                  {SCORECARD_CRITERIA.map(item => <label key={item.key} className="bos-cohort-criterion">
                    <span>{item.label[s.lang]}<small>{item.help[s.lang]}</small></span>
                    <select aria-label={`${item.label[s.lang]} ${participant.id}`} data-score-criterion={item.key}
                      data-score-participant={participant.id} value={card?.[item.key] ?? ''}
                      onChange={event => {
                        const patch: Partial<Record<ScorecardCriterion, number | undefined>> = {}
                        patch[item.key] = event.target.value ? Number(event.target.value) : undefined
                        scoreParticipant(row, patch)
                      }}>
                      <option value="">—</option>
                      {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>)}
                </div>
                <label className="bos-session-note-label">{t('評分備註（可選）','Scorecard note (optional)')}
                  <input aria-label={`${t('評分備註','Scorecard note')} ${participant.id}`} data-score-note={participant.id}
                    value={card?.notes ?? ''} maxLength={240}
                    onChange={event => scoreParticipant(row, { notes: event.target.value })}
                    placeholder={t('例如：引用正確；需要提示先搵到儲存掣。','e.g. Citation correct; needed a hint to find Save.')} />
                </label>
              </div> : finished ? <div className="bos-cohort-scorecard bos-cohort-readonly" data-imported-scorecard={participant.id}>
                <p className="bos-session-muted">{card
                  ? `${t('匯入評分','Imported ratings')}: ${t('準確度','accuracy')} ${card.accuracy ?? '—'} · ${t('隔離','isolation')} ${card.isolation ?? '—'} · ${t('保留','preservation')} ${card.preservation ?? '—'} · ${t('信心','confidence')} ${card.confidence ?? '—'}${card.notes ? ` · ${t('備註','note')}: ${card.notes}` : ''}`
                  : t('匯入嘅已完結嘗試未有任何評分。評分請由參加者喺自己嘅工作區填寫，然後重新匯出套件。',
                      'The imported finished attempt has no ratings yet. Score it in the participant workspace and export an updated kit.')}</p>
              </div> : <p className="bos-session-muted">{row.active
                ? t('完結試用之後先可以評分。','Finish the session before scoring this slot.')
                : t('未有已完結試用可以評分。','No finished session to score yet.')}</p>}
            </li>
          })}
        </ul>
      </section>
      <section className="bos-session-card" data-cohort-readiness>
        <header className="bos-session-report-head">
          <div>
            <span className="bos-session-kicker"><ShieldCheck size={14} aria-hidden />{t('P01 開始前準備','Ready before P01 starts')}</span>
            <h4>{t('準備檢查同主持執行清單','Readiness checks and facilitator run sheet')}</h4>
            <p>{t('開始試用之前確認模式同證據界線；種子指令會建立五個獨立本機帳戶同一個主持合併帳戶，並核對指定品牌、簡介、買家、0 個模型呼叫同 0 封外寄電郵。',
              'Before P01 starts, confirm the mode and evidence boundary. The seed command creates five isolated local accounts plus a facilitator merge account and verifies each brand, brief, buyers, 0 provider calls and 0 mail.')}</p>
          </div>
          <span className="bos-session-pill" data-readiness-state={readiness.ready ? 'ready' : 'check'}>{readiness.ready ? t('可以開始','Ready') : t('需要檢查','Check needed')}</span>
        </header>
        <ul className="bos-cohort-gates">
          {readiness.checks.map(check => <li key={check.key} data-readiness-check={check.key} data-passed={check.ok}>
            <span className="bos-cohort-gate-mark" aria-hidden>{check.ok ? <Check size={14} aria-hidden /> : '!'}</span>
            <div><b>{check.label[s.lang]}</b><small>{check.detail[s.lang]}</small></div>
          </li>)}
        </ul>
        <div className="bos-cohort-commands" data-cohort-commands>
          <code>./scripts/start-studio-pilot.ps1 -Mode Seed -Offline</code>
          <code>./scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Status -RunId &lt;run-id&gt;</code>
          <code>./scripts/start-studio-pilot.ps1 -Mode Cohort -Offline -RunId &lt;run-id&gt;</code>
          <code>./scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Show -RunId &lt;run-id&gt; -Slot P01</code>
          <code>./scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Cleanup -RunId &lt;run-id&gt;</code>
        </div>
        <p className="bos-session-muted">{t('登入資料已喺 Windows 加密儲存。請私下逐個代號顯示，並用 LEAD 合併套件。',
          'Windows keeps the sign-ins encrypted. Show one code privately at a time. Use LEAD to merge the kits.')}</p>
        <div className="bos-session-actions-row">
          <button type="button" className="g-link" data-export-run-sheet onClick={exportRunSheet}>
            <Download size={14} aria-hidden />{t('匯出主持執行清單 Markdown','Export run sheet Markdown')} · {exportStatus}
          </button>
        </div>
      </section>
      <section className="bos-session-card">
        <details className="bos-cohort-rubric">
          <summary>{t('評分準則、流程時間同主持提示','Scoring rubric, timing and facilitator notes')}</summary>
          <div className="bos-cohort-rubric-grid">
            <div>
              <h4>{t('1–5 分準則','1–5 rubric')}</h4>
              <ul>{SCORING_RUBRIC.map(item => <li key={item.score}><b>{item.label[s.lang]}</b> — {item.detail[s.lang]}</li>)}</ul>
            </div>
            <div>
              <h4>{t('流程時間','Timed flow')}</h4>
              <ul>{PILOT_TIMED_SECTIONS.map(section => <li key={section.id}>{section.title[s.lang]} · {section.minutes} min</li>)}
                <li><b>{t('合計','Total')}</b> · {PILOT_SESSION_MINUTES} min</li></ul>
              <p className="bos-session-muted">{t('完整雙語腳本可以匯出 Markdown 或喺試用套件 JSON 查看。',
                'Export the full bilingual script as Markdown or open it in the pilot kit JSON.')}</p>
            </div>
          </div>
        </details>
      </section>
    </div>}

    {tab === 'findings' && <div role="tabpanel" className="bos-session-panel" data-session-findings>
      <section className="bos-session-card">
        <header className="bos-session-run-head">
          <div>
            <span className="bos-session-kicker"><AlertTriangle size={14} aria-hidden />{t('試用發現同重測','Pilot findings and retests')}</span>
            <h4>{t('將 P0–P3 問題整理成可追蹤嘅發現','Turn P0–P3 issues into traceable findings')}</h4>
            <p>{t('P0 要即時暫停；P1 要喺下一位前修正；P2–P3 先收集整理。P0/P1 發現會阻擋「繼續」建議，直到修正並喺之後嘅同代號嘗試重測通過；原本事故仍然保留喺事故紀錄。過程保持離線模擬：0 個模型呼叫、0 封寄出電郵。',
              'P0 stops the pilot; P1 must be fixed before the next participant; P2–P3 are batched. P0/P1 findings block the go recommendation until fixed and retested on a later attempt for the same code; the original incident stays in the incident log. Stay in offline simulation: 0 model calls, 0 emails sent.')}</p>
          </div>
          <span className="bos-session-pill" data-findings-status={findingsStatus}>
            {findingsStatus === 'blocking' ? t('有未解決嚴重發現','Critical findings open')
              : findingsStatus === 'tracking' ? t('有發現待整理','Findings in progress')
                : t('暫無阻擋','No blocking findings')}
          </span>
        </header>
        <dl className="bos-session-metrics" data-findings-metrics>
          <div><dt>{t('未關閉','Open')}</dt><dd data-findings-metric="open">{cohort.openFindings}</dd></div>
          <div><dt>{t('嚴重未關閉','Critical open')}</dt><dd data-findings-metric="critical-open">{cohort.criticalFindingsOpen}</dd></div>
          <div><dt>{t('歷史事故未解決','Unresolved incidents')}</dt><dd data-findings-metric="unresolved-incidents">{cohort.unresolvedCriticalIncidents}</dd></div>
          <div><dt>{t('已重測通過','Closed')}</dt><dd data-findings-metric="closed">{cohort.findingsClosed}</dd></div>
        </dl>
        <p className="bos-cohort-recommendation" data-findings-recommendation={recommendation.key}>
          <b>{recommendation.label[s.lang]}:</b> {recommendation.detail[s.lang]}
        </p>
        {findingNotice && <p className="bos-session-notice" role={findingNotice.tone === 'error' ? 'alert' : 'status'}
          data-findings-notice={findingNotice.tone}>{findingNotice.text}</p>}
      </section>
      {observedIssues.length > 0 && <section className="bos-session-card" data-observed-issues>
        <header className="bos-session-report-head">
          <div>
            <h4>{t('觀察到但未建立發現嘅問題','Observed task issues without a finding')}</h4>
            <p>{t('由本機或匯入嘅完成嘗試自動整理；揀「用呢個問題」可以帶入下面表單。',
              'Collected automatically from finished local or imported attempts; choose “Use this issue” to load it into the form below.')}</p>
          </div>
        </header>
        <ul className="bos-finding-suggestions">
          {observedIssues.map(observed => <li key={observed.key} data-observed-issue={observed.key}>
            <div className="bos-finding-suggestion-head">
              <span className={`bos-finding-severity bos-finding-severity-${observed.issue}`}>{observed.issue.toUpperCase()}</span>
              <b>{observed.participantId} · {SESSION_TASK_DEFINITIONS[observed.taskId].title[s.lang]}</b>
              <small>{formatDate(observed.attemptAt, zh)} · {observed.attemptId.slice(0, 8)}</small>
            </div>
            {observed.note && <p>{observed.note}</p>}
            <button type="button" className="g-btn" data-use-issue={observed.key} onClick={() => fillObservedIssue(observed)}>
              {t('用呢個問題','Use this issue')}
            </button>
          </li>)}
        </ul>
      </section>}
      <section className="bos-session-card" data-finding-form-card>
        <h4>{t('新增發現（手動或由觀察問題帶入）','Add a finding (manual or from an observed issue)')}</h4>
        <p className="bos-session-muted">{t('觀察備註同標題只寫行為同事實，唔好填真實客戶資料。未指定來源嘅手動發現會連結該代號最近一次完成嘗試；重測必須係之後嘅嘗試。',
          'Keep titles and notes to observed behaviour and facts; do not enter customer data. Manual findings link to the latest finished attempt for that code; a retest must be a later attempt.')}</p>
        <div className="bos-finding-form" data-finding-form>
          <label>{t('參加者代號','Participant code')}
            <select aria-label={t('參加者代號','Participant code')} data-finding-form-participant value={findingDraft.participantId}
              onChange={event => setFindingDraft(current => ({ ...current, participantId: event.target.value, sourceAttemptId: '' }))}>
              {PILOT_ROSTER.map(participant => <option key={participant.id} value={participant.id}>{participant.id} · {participant.role[s.lang]}</option>)}
            </select>
          </label>
          <label>{t('類別','Category')}
            <select aria-label={t('類別','Category')} data-finding-category value={findingDraft.category}
              onChange={event => setFindingDraft(current => ({ ...current, category: event.target.value as FindingCategory }))}>
              {FINDING_CATEGORIES.map(category => <option key={category} value={category}>{FINDING_CATEGORY_LABELS[category][s.lang]}</option>)}
            </select>
          </label>
          <label>{t('嚴重程度','Severity')}
            <select aria-label={t('嚴重程度','Severity')} data-finding-severity value={findingDraft.severity}
              onChange={event => setFindingDraft(current => ({ ...current, severity: event.target.value as FindingSeverity }))}>
              {FINDING_SEVERITIES.map(severity => <option key={severity} value={severity}>{FINDING_SEVERITY_LABELS[severity][s.lang]}</option>)}
            </select>
          </label>
          <label>{t('任務','Task')}
            <select aria-label={t('任務','Task')} data-finding-task value={findingDraft.taskId}
              onChange={event => setFindingDraft(current => ({ ...current, taskId: event.target.value as SessionTaskId | '' }))}>
              <option value="">{t('整體／事後訪談','Overall / debrief')}</option>
              {SESSION_TASK_IDS.map(id => <option key={id} value={id}>{SESSION_TASK_DEFINITIONS[id].title[s.lang]}</option>)}
            </select>
          </label>
          <label className="bos-finding-wide">{t('標題','Title')}
            <input aria-label={t('發現標題','Finding title')} data-finding-title value={findingDraft.title} maxLength={120}
              onChange={event => setFindingDraft(current => ({ ...current, title: event.target.value }))}
              placeholder={t('例如：揀選買家比較需要提示','e.g. Buyer comparison needed a hint')} />
          </label>
          <label className="bos-finding-wide">{t('觀察細節（可選）','Observation detail (optional)')}
            <input aria-label={t('觀察細節','Observation detail')} data-finding-detail value={findingDraft.detail} maxLength={300}
              onChange={event => setFindingDraft(current => ({ ...current, detail: event.target.value }))}
              placeholder={t('只寫觀察到嘅行為，唔好填客戶資料。','Observable behaviour only, no customer data.')} />
          </label>
          <label>{t('負責人（可選）','Owner (optional)')}
            <input aria-label={t('負責人','Owner')} data-finding-owner value={findingDraft.owner} maxLength={60}
              onChange={event => setFindingDraft(current => ({ ...current, owner: event.target.value }))}
              placeholder={t('例如：主持','e.g. Facilitator')} />
          </label>
        </div>
        <p className="bos-session-muted" data-finding-origin>{findingDraft.sourceAttemptId
          ? t(`來源：已連結觀察問題嘅嘗試 ${findingDraft.sourceAttemptId.slice(0, 8)}`, `Origin: linked observed attempt ${findingDraft.sourceAttemptId.slice(0, 8)}`)
          : draftSource
            ? t('來源：新增時會連結該代號最近一次完成嘅真人嘗試。', 'Origin: will link to the latest finished human attempt for this code.')
            : t('來源：呢個代號未有可連結嘅真人嘗試。QA 同未驗證紀錄唔可以選擇。', 'Origin: no human attempt is available for this code. QA and unverified records cannot be selected.')}</p>
        <p className="bos-session-muted" data-finding-source-binding={findingDraft.participantId} data-finding-source-ready={draftReady ? 'yes' : 'no'}>
          {findingDraft.participantId} · {draftSource?.summary.brandId ?? t('未綁定品牌','No bound brand')} · {draftSource?.summary.attestation?.playbookId ?? '—'} · {draftSource ? t('真人','Human') : t('未有真人證據','No human evidence')}
        </p>
        <div className="bos-session-actions-row">
          <button type="button" className="g-primary" data-add-finding disabled={!draftReady} onClick={addFinding}>
            {t('新增發現','Add finding')}
          </button>
        </div>
      </section>
      <section className="bos-session-card" data-finding-list>
        <h4>{t('發現清單','Findings log')}</h4>
        {findings.length === 0
          ? <p className="bos-session-muted">{t('仲未有發現。可以由上面觀察到嘅問題帶入，或者手動新增 debrief 主題。',
              'No findings yet. Start from an observed issue above or add a debrief theme manually.')}</p>
          : <ul className="bos-finding-list">
              {findings.map(finding => {
                const candidates = retestCandidatesForFinding(finding, mergedAttempts)
                const retestDraft = retestDrafts[finding.id]
                const chosenAttemptId = retestDraft?.attemptId ?? candidates[0]?.summary.id ?? ''
                const boundBrandIsHere = Boolean(finding.brandId && s.archive.rooms.some(room => room.brand.id === finding.brandId))
                const retestReady = finding.provenance === 'human' && Boolean(finding.brandId) && (!boundBrandIsHere || finding.brandId === s.brand.id)
                return <li key={finding.id} data-finding={finding.id} data-finding-state={finding.state} tabIndex={-1}
                  data-finding-severity={finding.severity} data-finding-participant={finding.participantId}
                  data-finding-blocking={isCriticalFinding(finding) && finding.state !== 'closed'}
                  data-finding-selected={selectedFindingId === finding.id ? 'yes' : 'no'}>
                  {selectedFindingId === finding.id && finding.state !== 'closed' && <p className="bos-session-muted" data-finding-viewed={finding.id}>
                    {t('已查看，真人門檻仍然打開。','Viewed, gate still open.')}
                  </p>}
                  <header className="bos-finding-head">
                    <div className="bos-finding-title-row">
                      <span className={`bos-finding-severity bos-finding-severity-${finding.severity}`}>{finding.severity.toUpperCase()}</span>
                      <b>{finding.title}</b>
                    </div>
                    <span className="bos-session-pill" data-finding-state-pill={finding.state}>{FINDING_STATE_LABELS[finding.state][s.lang]}</span>
                  </header>
                  <p className="bos-finding-meta">
                    {finding.participantId} · {finding.taskId ? SESSION_TASK_DEFINITIONS[finding.taskId].title[s.lang] : t('整體／事後訪談','Overall / debrief')}
                    {' · '}{FINDING_CATEGORY_LABELS[finding.category][s.lang]}
                    {' · '}{t('記錄','logged')} {formatDate(finding.createdAt, zh)}
                    {finding.sourceAttemptId ? ` · ${t('來源嘗試','source attempt')} ${finding.sourceAttemptId.slice(0, 8)}` : ''}
                  </p>
                  <p className="bos-session-muted" data-finding-binding={finding.id} data-finding-provenance={finding.provenance ?? 'unbound'}>
                    {finding.participantId} · {finding.brandId ?? t('未綁定品牌','No bound brand')} · {finding.playbookId ?? '—'} · {finding.provenance === 'human' ? t('真人','Human') : finding.provenance === 'qa_dry_run' ? 'QA' : t('未驗證','Unverified')}
                  </p>
                  {isCriticalFinding(finding) && !finding.brandId && <p className="bos-cohort-warning" data-finding-unbound={finding.id}>
                    {t('呢個嚴重發現未有綁定品牌，所以唔可以關閉真人事故。請連結同一品牌之後嘅真人嘗試。',
                      'This critical finding has no bound brand, so it cannot close a human incident. Link a later human attempt on its bound brand.')}
                  </p>}
                  {finding.detail && <p className="bos-finding-detail">{finding.detail}</p>}
                  <div className="bos-finding-fields">
                    <label>{t('負責人（可選）','Owner (optional)')}
                      <input aria-label={`${t('負責人','Owner')} ${finding.id}`} data-finding-owner-input={finding.id}
                        value={finding.owner ?? ''} maxLength={60}
                        onChange={event => editFinding(finding.id, { owner: event.target.value })}
                        placeholder={t('例如：主持／產品','e.g. Facilitator / product')} />
                    </label>
                    <label>{t('修正備註','Fix note')}
                      <input aria-label={`${t('修正備註','Fix note')} ${finding.id}`} data-finding-fix-note={finding.id}
                        value={finding.fixNote ?? ''} maxLength={300}
                        onChange={event => editFinding(finding.id, { fixNote: event.target.value })}
                        placeholder={t('標記待重測前必填：做咗咩修正？','Required before awaiting retest: what changed?')} />
                    </label>
                  </div>
                  <div className="bos-session-actions-row">
                    {finding.state === 'open' && <button type="button" className="g-btn" data-finding-start-fix={finding.id}
                      onClick={() => beginFix(finding.id)}>{t('開始修正','Start fix')}</button>}
                    {(finding.state === 'open' || finding.state === 'fixing') && <button type="button" className="g-primary"
                      data-finding-mark-fixed={finding.id} onClick={() => markFixed(finding)}>
                      {t('標記已修正 · 待重測','Mark fixed · awaiting retest')}
                    </button>}
                    {finding.state === 'closed' && <button type="button" className="g-link" data-finding-reopen={finding.id}
                      onClick={() => reopenById(finding)}>{t('重新打開','Reopen')}</button>}
                  </div>
                  {finding.state === 'fixed' && <div className="bos-finding-retest" data-finding-retest={finding.id}>
                    {!retestReady
                      ? <p className="bos-session-muted" data-finding-retest-locked={finding.id}>{t('重測只可以喺呢個發現嘅真人品牌入面進行。QA 同未驗證紀錄唔可以選擇。',
                          'Retest is available only in this finding’s human brand. QA and unverified records cannot be selected.')}</p>
                      : candidates.length === 0
                      ? <p className="bos-session-muted">{t('仲未有之後完成嘅同代號嘗試。請先完成一次新嘅 P0x 試用，再返嚟重測。',
                          'No later finished attempt for this code yet. Complete a new attempt first, then return to retest it.')}</p>
                      : <>
                          <label>{t('連結之後嘅重測嘗試','Linked retest attempt')}
                            <select aria-label={`${t('重測嘗試','Retest attempt')} ${finding.id}`} data-finding-retest-attempt={finding.id}
                              value={chosenAttemptId}
                              onChange={event => setRetestDrafts(current => ({
                                ...current,
                                [finding.id]: { attemptId: event.target.value, note: current[finding.id]?.note ?? '' },
                              }))}>
                              {candidates.map(candidate => <option key={candidate.summary.id} value={candidate.summary.id}>
                                {formatDate(candidate.summary.endedAt ?? candidate.summary.startedAt, zh)} · {t('嘗試','attempt')} {candidate.summary.id.slice(0, 8)}
                                {' · '}{candidate.summary.brandId ?? t('未綁定品牌','No bound brand')}
                                {' · '}P0 {candidate.summary.issues.p0} / P1 {candidate.summary.issues.p1}
                              </option>)}
                            </select>
                          </label>
                          <label>{t('重測備註（可選）','Retest note (optional)')}
                            <input aria-label={`${t('重測備註','Retest note')} ${finding.id}`} data-finding-retest-note={finding.id}
                              value={retestDraft?.note ?? ''} maxLength={240}
                              onChange={event => setRetestDrafts(current => ({
                                ...current,
                                [finding.id]: { attemptId: current[finding.id]?.attemptId ?? chosenAttemptId, note: event.target.value },
                              }))}
                              placeholder={t('例如：重跑同一流程，冇再需要提示。','e.g. Re-ran the same flow without a hint.')} />
                          </label>
                          <div className="bos-session-actions-row">
                            <button type="button" className="g-primary" data-finding-retest-pass={finding.id}
                              onClick={() => decideRetest(finding, candidates, true)}>{t('重測通過','Retest passed')}</button>
                            <button type="button" className="g-btn" data-finding-retest-fail={finding.id}
                              onClick={() => decideRetest(finding, candidates, false)}>{t('重測失敗','Retest failed')}</button>
                          </div>
                        </>}
                  </div>}
                  {finding.retests.length > 0 && <ul className="bos-finding-retests" data-finding-retests={finding.id}>
                    {finding.retests.map((retest, index) => <li key={`${retest.attemptId}:${index}`}>
                      <b>{retest.passed ? t('通過','PASS') : t('失敗','FAIL')}</b>
                      {' · '}{formatDate(retest.at, zh)} · {t('嘗試','attempt')} {retest.attemptId.slice(0, 8)}
                      {retest.note ? ` — ${retest.note}` : ''}
                    </li>)}
                  </ul>}
                </li>
              })}
            </ul>}
      </section>
    </div>}

    {tab === 'review' && <div role="tabpanel" className="bos-session-panel" data-session-review data-decision-status={assessment.status}>
      <section className="bos-session-card">
        <header className="bos-session-run-head">
          <div>
            <span className="bos-session-kicker"><BarChart3 size={14} aria-hidden />{t('證據檢視同決定紀錄','Evidence review and decision record')}</span>
            <h4>{t('五人試用結果','Five-person pilot results')}</h4>
            <p>{t('只用本機試用紀錄計算，唔會呼叫模型。','Calculated locally from recorded sessions, findings and ratings.')}</p>
          </div>
          <span className="bos-session-pill" data-review-recommendation={recommendation.key}>{recommendation.label[s.lang]}</span>
        </header>
        <dl className="bos-session-metrics" data-review-metrics>
          <div><dt>{t('已記錄試用','Sessions recorded')}</dt><dd data-review-metric="run">{cohort.run}/{cohort.planned}</dd></div>
          <div><dt>{t('核心流程自行完成','Core path unaided')}</dt><dd data-review-metric="core-unaided">{cohort.coreUnaided}/{cohort.planned}</dd></div>
          <div><dt>{t('核心流程中位時間','Median core path')}</dt><dd data-review-metric="median-core">{cohort.coreCompleted > 0 && cohort.medianCoreMs > 0 ? formatMs(cohort.medianCoreMs) : '—'}</dd></div>
          <div><dt>{t('歷史 P0/P1 事故','Historical P0/P1')}</dt><dd data-review-metric="historical-critical">{cohort.criticalIssues}</dd></div>
          <div><dt>{t('未解決嚴重事故','Unresolved critical')}</dt><dd data-review-metric="unresolved-critical">{cohort.unresolvedCriticalIncidents}</dd></div>
          <div><dt>{t('未關閉發現','Open findings')}</dt><dd data-review-metric="open-findings">{cohort.openFindings}</dd></div>
        </dl>
        <p className="bos-cohort-recommendation" data-review-recommendation-detail={recommendation.key}>
          <b>{recommendation.label[s.lang]}:</b> {recommendation.detail[s.lang]}
        </p>
      </section>
      {!pendingPack && (decisionChanged || criticalFinding || staleExports.length > 0 || restoreAvailable) &&
        <section className="bos-session-card bos-review-next" data-review-next>
          <h4>{t('下一步','Next steps')}</h4>
          {decisionChanged && <p>{t('需要覆核','Review required')} · {allBasisChanges.map(change => formatDecisionBasisChange(change, zh)).join(' · ')}</p>}
          <div className="bos-session-actions-row">
            {criticalFinding && <button type="button" className="g-btn" data-review-critical={criticalFinding.id} onClick={() => {
              setSelectedFindingId(criticalFinding.id)
              setTab('findings')
              window.setTimeout(() => scrollAndFocus(`[data-finding="${criticalFinding.id}"]`), 0)
            }}>{t('覆核問題及重測','Review finding and retest')} · {criticalFinding.participantId} {criticalFinding.severity.toUpperCase()}</button>}
            {ratingChanges.map(change => <button key={`${change.participantId}-${change.criterion}`} type="button" className="g-btn"
              data-review-rating={`${change.participantId}-${change.criterion}`} onClick={() => openRating(change.participantId!, change.criterion!)}>
              {t('核對','Check')} {change.participantId} · {ratingLabel(change.criterion!, zh)}
            </button>)}
            {decisionChanged && <button type="button" className="g-btn" data-review-reconfirm onClick={() => scrollAndFocus('[data-decision-select]')}>
              {t('覆核決定','Review decision')}
            </button>}
            {restoreAvailable && <button type="button" className="g-link" data-review-undo onClick={() => {
              setConfirmRestore(true)
              window.setTimeout(() => scrollAndFocus('[data-confirm-pack-restore]'), 0)
            }}>{t('復原上次匯入…','Undo last import…')}</button>}
          </div>
          {staleExports.length > 0 && <div data-refresh-exports>
            <small>{t('以下檔案需要重新匯出','Refresh these files')}</small>
            <div className="bos-session-actions-row">
              {staleExports.map(kind => <button type="button" key={kind} className="g-link" data-review-export={kind}
                onClick={() => openExportControl(kind)}>{exportName(kind, zh)} <ArrowRight size={13} aria-hidden /></button>)}
            </div>
          </div>}
          {restoreAvailable && <small>{t('如要復原，請先復原再編輯或重新匯出。','Undo before editing or refreshing files to keep later work safe.')}</small>}
        </section>}
      <section className="bos-session-card" data-review-gates>
        <h4>{t('試用門檻同下一步','Pilot gates and next steps')} · {currentBasis.passed.length}/{cohort.gates.length}</h4>
        <ul className="bos-cohort-gates">
          {cohort.gates.map(gate => <li key={gate.key} data-review-gate={gate.key} data-passed={gate.passed}>
            <span className="bos-cohort-gate-mark" aria-hidden>{gate.passed ? <Check size={14} /> : '○'}</span>
            <div>
              <b>{gate.passed ? t('通過','Pass') : t('未達成','Open')} · {gate.label[s.lang]}</b>
              <small>{gate.detail[s.lang]}</small>
            </div>
          </li>)}
        </ul>
        <div className="bos-session-actions-row">
          {findingsStatus === 'blocking' || observedIssues.length > 0
            ? <button type="button" className="g-link" data-triage-findings onClick={() => setTab('findings')}>{t('處理問題同重測','Triage findings and retests')}</button>
            : cohort.run < cohort.planned || cohort.scorecardsComplete < cohort.planned
              ? <button type="button" className="g-link" onClick={() => setTab('cohort')}>{t('檢查未完成試用同評分','Review missing sessions and ratings')}</button>
              : null}
        </div>
      </section>
      <section className="bos-session-card" data-task-profile>
        <h4>{t('任務表現概況（每個代號最近一次完成嘗試）','Task profile (latest finished attempt per code)')}</h4>
        <p className="bos-session-muted" data-task-coverage>{t(
          `任務細節覆蓋：${synthesis.attemptsWithTaskDetail}/${synthesis.attemptsConsidered} 個最近完成嘗試。缺少細節嘅嘗試會被排除，唔會估算。${synthesis.attemptsWithTaskDetail < 5 ? ' 樣本較細，只宜當觀察，唔好當比率。' : ''}`,
          `Task detail coverage: ${synthesis.attemptsWithTaskDetail}/${synthesis.attemptsConsidered} latest finished attempts. Missing detail is excluded, not estimated.${synthesis.attemptsWithTaskDetail < 5 ? ' Small sample — treat as observations, not rates.' : ''}`,
        )}</p>
        {synthesis.attemptsConsidered === 0
          ? <p className="bos-session-muted">{t('仲未有完成嘗試可以整理。','No finished attempts to summarize yet.')}</p>
          : <ul className="bos-review-list" data-review-task-list>
              {synthesis.taskProfiles.map(profile => <li key={profile.id} data-review-task={profile.id} data-observed={profile.observed}>
                <div className="bos-review-row-head">
                  <b>{SESSION_TASK_DEFINITIONS[profile.id].title[s.lang]}</b>
                  <span className="bos-session-pill" data-review-task-n={profile.observed}>{t('樣本','n')} {profile.observed}</span>
                </div>
                <p className="bos-session-muted">{profile.observed === 0
                  ? t('未有任務細節。','No task detail available.')
                  : `${t('自行','Unaided')} ${profile.unaided} · ${t('提示','Hinted')} ${profile.hinted} · ${t('協助','Assisted')} ${profile.assisted} · ${t('未能完成','Not completed')} ${profile.notCompleted} · ${t('中位時間','Median time')} ${formatMs(profile.medianMs)} · ${t('問題','Issues')} ${profile.issues} (P0 ${profile.issueP0} / P1 ${profile.issueP1} / P2 ${profile.issueP2} / P3 ${profile.issueP3})`}</p>
              </li>)}
            </ul>}
      </section>
      <section className="bos-session-card" data-finding-themes>
        <h4>{t('發現主題','Finding themes')}</h4>
        {synthesis.findingTotal === 0
          ? <p className="bos-session-muted">{t('仲未有發現。','No findings logged yet.')}</p>
          : <>
              <p className="bos-session-muted" data-finding-themes-summary>{t(
                `總數 ${synthesis.findingTotal} 個發現 · 未關閉 ${synthesis.findingOpen} · 已重測通過 ${synthesis.findingClosed} · 嚴重未關閉 ${synthesis.findingCriticalOpen}。只係數量整理（樣本 n=${synthesis.findingTotal}），唔會推算比率。`,
                `${synthesis.findingTotal} finding(s) · open ${synthesis.findingOpen} · closed ${synthesis.findingClosed} · critical open ${synthesis.findingCriticalOpen}. Counts only (n=${synthesis.findingTotal}); no rates are inferred.`,
              )}</p>
              <ul className="bos-review-list">
                {synthesis.findingThemes.map(theme => <li key={theme.category} data-review-theme={theme.category} data-total={theme.total}>
                  <div className="bos-review-row-head">
                    <b>{FINDING_CATEGORY_LABELS[theme.category][s.lang]}</b>
                    <span className="bos-session-pill">{t('總數','Total')} {theme.total}</span>
                  </div>
                  <p className="bos-session-muted">{`${t('未關閉','Open')} ${theme.open} · ${t('已關閉','Closed')} ${theme.closed} · ${t('嚴重未關閉','Critical open')} ${theme.criticalOpen} · P0 ${theme.p0} / P1 ${theme.p1} / P2 ${theme.p2} / P3 ${theme.p3}`}</p>
                </li>)}
              </ul>
            </>}
      </section>
      <section className="bos-session-card" data-scorecard-summary>
        <h4>{t('評分卡平均','Scorecard averages')}</h4>
        {synthesis.criteria.every(item => item.n === 0)
          ? <p className="bos-session-muted">{t('仲未有評分。','No ratings yet.')}</p>
          : <>
              <div className="bos-review-criteria">
                {synthesis.criteria.map(item => {
                  const criterion = SCORECARD_CRITERIA.find(entry => entry.key === item.key)
                  return <div key={item.key} className="bos-review-criterion" data-review-criterion={item.key} data-n={item.n}>
                    <span>{criterion?.label[s.lang] ?? item.key}</span>
                    <strong>{item.average === undefined ? '—' : item.average.toFixed(2)}</strong>
                    <small>{item.n === 0 || item.average === undefined ? t('未有評分','No ratings') : `${t('樣本','n')} ${item.n} · ${item.min}–${item.max}`}</small>
                  </div>
                })}
              </div>
              {cohort.scorecardsComplete < 5 && <p className="bos-session-muted">{t('樣本少於五位；平均只作觀察。','Fewer than five scorecards; the average is an observation only.')}</p>}
            </>}
      </section>
      <section className="bos-session-card" data-decision-form>
        <header className="bos-session-report-head">
          <div>
            <h4>{t('決定紀錄','Decision record')}</h4>
            <p>{t('記錄只供參考，唔會啟用託管、模型、付款或寄信。託管試用需要五位完成所有任務、通過全部門檻，再核實 9F 同批准。',
              'This local recommendation changes no settings. A hosted rehearsal requires five finished sessions, all gates passed, verified 9F staging and separate approvals.')}</p>
          </div>
        </header>
        <ul className="bos-session-list" data-decision-brands>
          {(currentBasis.brands ?? []).length
            ? currentBasis.brands!.map(item => <li key={item.participantId} data-decision-brand={item.participantId}>
                <span>{item.participantId} · {item.brandId} · {item.playbookId}</span>
              </li>)
            : <li>{t('未有已接納品牌。','No admitted brands yet.')}</li>}
        </ul>
        <p className="bos-session-muted" data-decision-excluded>
          {t(`已排除 QA 彩排 ${currentBasis.qaAttempts ?? 0} · 未驗證紀錄 ${currentBasis.legacyAttempts ?? 0}`,
            `Excluded QA dry runs ${currentBasis.qaAttempts ?? 0} · unverified records ${currentBasis.legacyAttempts ?? 0}`)}
        </p>
        <div className="bos-decision-form">
          <label>{t('決定','Decision')}
            <select aria-label={t('決定','Decision')} data-decision-select value={decisionDraft.decision}
              onChange={event => setDecisionDraft(current => ({ ...current, decision: event.target.value as PilotDecision | '' }))}>
              <option value="">{t('請選擇…','Select a decision…')}</option>
              {PILOT_DECISIONS.map(decision => <option key={decision} value={decision} disabled={!canRecordDecision(decision, cohort, { sessionOpen: Boolean(session && !session.endedAt) })}>{PILOT_DECISION_LABELS[decision][s.lang]}</option>)}
            </select>
          </label>
          <label>{t('負責人（可選）','Owner (optional)')}
            <input aria-label={t('決定負責人','Decision owner')} data-decision-owner value={decisionDraft.owner} maxLength={60}
              onChange={event => setDecisionDraft(current => ({ ...current, owner: event.target.value }))}
              placeholder={t('例如：產品負責人','e.g. Product lead')} />
          </label>
          <label className="bos-finding-wide">{t('理由','Rationale')}
            <textarea aria-label={t('決定理由','Decision rationale')} data-decision-rationale required value={decisionDraft.rationale} maxLength={600} rows={2}
              onChange={event => setDecisionDraft(current => ({ ...current, rationale: event.target.value }))}
              placeholder={t('引用門檻結果同主要發現，唔好填客戶資料。','Reference gate outcomes and key findings; no customer data.')} />
          </label>
          <label className="bos-finding-wide">{t('下一步／跟進（可選）','Follow-up (optional)')}
            <textarea aria-label={t('決定跟進','Decision follow-up')} data-decision-followup value={decisionDraft.followUp} maxLength={600} rows={2}
              onChange={event => setDecisionDraft(current => ({ ...current, followUp: event.target.value }))}
              placeholder={t('例如：修正 P1 後重跑 P01，再安排檢視。','e.g. Fix P1, re-run P01, then schedule a review.')} />
          </label>
        </div>
        <div className="bos-session-actions-row">
          <button type="button" className="g-primary" data-save-decision onClick={saveDecision}>
            {decisionChanged ? t('確認並儲存決定','Reconfirm and save decision') : t('儲存決定紀錄','Save decision record')}
          </button>
          {decisionRecord && <button type="button" className="g-link" data-export-decision onClick={exportDecision}>
            <Download size={14} aria-hidden />{t('匯出決定紀錄 Markdown','Export decision record Markdown')} · {exportStatus}
          </button>}
        </div>
        {decisionRecord && <p className="bos-session-muted" data-decision-saved>
          {t('已儲存','Saved')}: <b>{PILOT_DECISION_LABELS[decisionRecord.decision][s.lang]}</b> · {formatDate(decisionRecord.updatedAt, zh)}
          {decisionRecord.owner ? ` · ${t('負責人','Owner')} ${redactExports ? REDACTED_TEXT : decisionRecord.owner}` : ''}
          {(redactExports && (decisionRecord.rationale || decisionRecord.followUp)) ? ` · ${t('匯出時理由同下一步會移除','rationale and follow-up will be redacted on export')}` : ''}
        </p>}
        {!!decisionRecord?.basis?.brands?.length && <ul className="bos-session-list" data-saved-decision-brands>
          {decisionRecord.basis.brands.map(item => <li key={item.participantId} data-saved-decision-brand={item.participantId}>
            <span>{item.participantId} · {item.brandId} · {item.playbookId}</span>
          </li>)}
        </ul>}
        {decisionChanged && <p className="bos-session-notice" role="status" data-decision-outdated>
          {t('證據有變動，請重新檢視儲存嘅決定。','Evidence has changed. Review the saved decision before using it.')}
          {allBasisChanges.length ? ` ${allBasisChanges.map(change => formatDecisionBasisChange(change, zh)).join('; ')}` : ''}
        </p>}
        {assessment.improvements.length > 0 && <p className="bos-session-muted" data-rating-improvements>
          {t('評分提升','Improved ratings')} · {assessment.improvements.map(change => formatDecisionBasisChange(change, zh)).join(' · ')}
        </p>}
      </section>
      <section className="bos-session-card" data-handoff-checklist>
        <h4>{t('主持交接清單','Facilitator handoff checklist')}</h4>
        <ul className="bos-session-list">
          {runOfShow.handoff.map(item => <li key={item.key} data-handoff-item={item.key}
            data-handoff-done={item.done ? 'yes' : 'no'} data-handoff-stale={item.stale ? 'yes' : 'no'}>
            <span>{handoffText(item.key, zh)}{typeof item.count === 'number' && typeof item.total === 'number' ? ` · ${item.count}/${item.total}` : ''}</span>
            <small data-handoff-marker={item.marker ? 'yes' : 'no'}>{item.marker && item.markerKind
              ? `${exportFormatLabel(item.markerKind)} · ${formatDate(item.marker.at, zh)} · ${item.marker.checksum.slice(0, 8)}…`
              : item.done ? t('完成','Done')
                : `${t('缺少','Missing')}: ${item.missing.length ? item.missing.join(', ') : t('未完成','open')}`}</small>
            {!item.done && item.marker && <small data-handoff-missing>{`${t('缺少','Missing')}: ${item.missing.join(', ') || t('未完成','open')}`}</small>}
            {item.stale && <small data-handoff-stale-reason>{item.staleReason === 'decision-outdated'
              ? `${t('決定已過時','Decision out of date')}${item.decisionChanges?.length
                ? `: ${item.decisionChanges.map(change => formatDecisionBasisChange(change, zh)).join('; ')}`
                : ''}`
              : t('已過時：證據有變動，請重新匯出','Stale: evidence changed, re-export required')}</small>}
            {!item.done && <button type="button" className="g-link" data-handoff-action={item.key} onClick={() => handleHandoffAction(item)}>
              {item.key === 'decision' && item.stale ? t('檢視決定','Review decision') : handoffActionText(item.key, zh)}
            </button>}
          </li>)}
        </ul>
        <p className="bos-session-muted">{t('匯出標記只記錄本機檔案格式、時間同 checksum，唔代表已送達或已由其他人檢視。',
          'Export markers record only the local format, time and checksum; they do not claim delivery or review elsewhere.')}</p>
      </section>
      <section className="bos-session-card" data-facilitator-pack>
        <h4>{t('主持證據包','Facilitator review pack')}</h4>
        <p className="bos-session-muted">{t('只匯入本機審核紀錄。匯入唔會改動對話、草稿或進行中嘅試用，亦唔會啟用託管。',
          'Import review records in this browser. Chats, drafts and active sessions stay intact. Imported decisions cannot activate hosting.')}</p>
        <div className="bos-session-actions-row">
          <button type="button" className="g-btn" data-export-facilitator-pack onClick={exportFacilitatorPack}>
            <Download size={14} aria-hidden />{t('匯出主持證據包','Export facilitator pack')}
          </button>
          <input ref={packInputRef} type="file" accept=".json,application/json" style={{ display: 'none' }} data-import-facilitator-pack-input
            onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              void handleFacilitatorPackFile(file)
            }} />
          <button type="button" className="g-primary" data-import-facilitator-pack-button onClick={() => packInputRef.current?.click()}>
            <Upload size={15} aria-hidden />{t('匯入主持證據包','Import facilitator pack')}
          </button>
        </div>
        {pendingPack && <div data-pack-preview data-pack-preview-new={pendingPack.preview.newCount}
          data-pack-preview-same={pendingPack.preview.identicalCount}
          data-pack-preview-replace={pendingPack.preview.replaceCount}
          data-pack-preview-conflicts={pendingPack.preview.conflicts.length}
          data-pack-preview-redacted={pendingPack.preview.redacted ? 'yes' : 'no'}>
          <p className="bos-session-muted" data-pack-preview-summary aria-live="polite">
            {t(
              `新增 ${pendingPack.preview.newCount} · 相同 ${pendingPack.preview.identicalCount} · 取代 ${pendingPack.preview.replaceCount} · 保留本機 ${pendingPack.preview.conflicts.length} · ${pendingPack.preview.redacted ? '私人文字已移除' : '包含私人文字'}`,
              `New ${pendingPack.preview.newCount} · identical ${pendingPack.preview.identicalCount} · replace ${pendingPack.preview.replaceCount} · keep local ${pendingPack.preview.conflicts.length} · ${pendingPack.preview.redacted ? 'notes redacted' : 'notes included'}`,
            )}
          </p>
          {packImpact && <section className="bos-pack-impact" data-pack-impact data-impact-decision={packImpact.decisionAfter} aria-live="polite">
            <b>{t('確認後嘅影響','What will change')}</b>
            {packImpact.changes.map((change, index) =>
              <span key={index} data-impact-change={change.kind} data-impact-gate={change.gate}>
                {formatDecisionBasisChange(change, zh)}
              </span>)}
            {packImpact.averages.map(item => <span key={item.criterion} data-impact-average={item.criterion}>
              {t('平均','Average')} {ratingLabel(item.criterion, zh)} · {item.from?.toFixed(1) ?? '—'} → {item.to?.toFixed(1) ?? '—'}
            </span>)}
            <span>{packImpact.decisionAfter === 'review'
              ? (packImpact.decisionBefore === 'review' ? t('已儲存嘅決定仍需覆核','Saved decision still needs review') : t('已儲存嘅決定需要覆核','Saved decision will need review'))
              : packImpact.decisionAfter === 'current' ? t('決定仍然有效','Decision current after import') : t('未有已儲存嘅決定','No saved decision')}</span>
            {!!packImpact.newlyStale.length && <span data-impact-exports={packImpact.newlyStale.length}>
              {t(`要更新 ${packImpact.newlyStale.length} 份檔案`, `Files to refresh (${packImpact.newlyStale.length})`)} · {packImpact.newlyStale.map(kind => exportName(kind, zh)).join(' · ')}
            </span>}
          </section>}
          {pendingPack.preview.review.length > 0 && <ul className="bos-session-list" data-pack-preview-conflicts>
            {pendingPack.preview.review.map(conflict => {
              const key = facilitatorConflictKey(conflict)
              const incoming = pendingPack.useIncoming.includes(key)
              const title = {
                scorecard_conflict: t('評分卡', 'Scorecard'), imported_slot_conflict: t('已匯入套件', 'Imported kit'),
                finding_conflict: t('發現', 'Finding'), decision_conflict: t('已儲存決定', 'Saved decision'),
              }[conflict.code]
              return <li key={key} data-pack-conflict={conflict.code} data-conflict-participant={conflict.participantId ?? ''}
                data-conflict-finding={conflict.findingId ?? ''} data-pack-choice={incoming ? 'incoming' : 'local'}>
                <fieldset>
                  <legend>{[conflict.participantId, title, conflict.findingId].filter(Boolean).join(' · ')}</legend>
                  <p>{t('有改動嘅欄位','Changed fields')} · {conflict.changes?.map(field => packFieldName(field, zh)).join(zh ? '、' : ', ')}</p>
                  <div className="bos-pack-options">
                    {(['local', 'incoming'] as const).map(choice => {
                      const useIncoming = choice === 'incoming'
                      return <label key={choice}>
                        <input type="radio" name={`pack-${key}`} value={choice} checked={incoming === useIncoming}
                          onChange={() => setPendingPack(choosePackRecord(pendingPack, key, useIncoming))} />
                        <b>{useIncoming ? t('使用匯入版本', 'Use incoming') : t('保留本機版本', 'Keep local')}</b>
                        <small>{conflict[choice]}</small>
                      </label>
                    })}
                  </div>
                </fieldset>
              </li>
            })}
          </ul>}
          {pendingPack.preview.redacted && pendingPack.preview.replaceCount > 0 &&
            <p className="bos-session-notice">{t('選用已移除私人文字嘅版本會取代本機原文。', 'Using a redacted record replaces its local private text, too.')}</p>}
          {pendingPack.preview.blocked && <p className="bos-session-notice" role="alert" data-pack-blocked={pendingPack.preview.blocked}>
            {pendingPack.preview.blocked === 'capacity'
              ? t('合併會超出本機紀錄上限。請先核對現有紀錄。','This merge exceeds local record limits. Review the current records first.')
              : pendingPack.preview.blocked === 'decision'
              ? t('完成五人真人試用並通過所有門檻後，先可以匯入託管建議。','A hosted recommendation requires five completed human sessions, all gates passed and no active session.')
              : t('紀錄嘅品牌、試用或證據來源不相符。請保留相關本機紀錄，或揀選相符嘅套件。','Check the brand, session and evidence source. Keep the affected local records or choose a matching kit.')}
          </p>}
          {packRecovery?.kind === 'snapshot' && !pendingPack.preview.unchanged &&
            <small>{t('確認後會更新本機唯一嘅還原點。','Confirming replaces the previous restore point.')}</small>}
          <div className="bos-session-actions-row">
            <button type="button" className="g-primary" data-confirm-pack-import onClick={confirmFacilitatorPackImport} disabled={Boolean(pendingPack.preview.blocked)}>
              {pendingPack.preview.replaceCount
                ? t(`確認匯入並取代 ${pendingPack.preview.replaceCount} 項`, `Confirm import and replace ${pendingPack.preview.replaceCount}`)
                : pendingPack.preview.conflicts.length
                ? t('只匯入無衝突項目','Import safe records only')
                : t('確認匯入','Confirm import')}
            </button>
            <button type="button" className="g-btn" data-cancel-pack-import onClick={cancelFacilitatorPackImport}>
              {t('取消','Cancel')}
            </button>
          </div>
        </div>}
        {packAudit && <div data-pack-audit>
          <p className="bos-session-muted" data-pack-audit-summary>
            {t('上次匯入','Last import')}: {formatDate(packAudit.at, zh)} · {t('新增','new')} {packAudit.newCount}
            {' · '}{t('相同','identical')} {packAudit.identicalCount} · {t('已取代','replaced')} {packAudit.replaced?.length ?? 0} · {t('保留本機','kept local')} {packAudit.conflicts.length}
          </p>
          {!!packAudit.replaced?.length && <p className="bos-session-muted" data-pack-replaced>
            {packAudit.replaced.map(id => id.replace('_conflict:', ' · ').replace('imported_slot', 'imported kit')).join(' / ')}
          </p>}
          {packAudit.conflicts.length > 0 && <ul className="bos-session-list" data-pack-skipped-conflicts>
            {packAudit.conflicts.map(conflict => <li key={facilitatorConflictKey(conflict)}
              data-pack-skipped-conflict={conflict.code} data-conflict-participant={conflict.participantId ?? ''} data-conflict-finding={conflict.findingId ?? ''}>
              <span>{conflict.message}</span>
              <small>{conflict.local ? `${t('本機','Local')}: ${conflict.local}` : ''}{conflict.incoming ? ` · ${t('套件','Incoming')}: ${conflict.incoming}` : ''}</small>
            </li>)}
          </ul>}
        </div>}
        {!pendingPack && packRecovery?.kind === 'snapshot' && restoreAvailable && <div data-pack-recovery className="bos-session-actions-row">
          <small>{t('匯入前嘅本機還原點','Local restore point')} · {formatDate(packRecovery.at, zh)}</small>
          {confirmRestore
            ? <div className="bos-session-confirm" role="group" aria-label={t('還原審核紀錄','Restore review records')}>
              <span>{t('還原呢次匯入前嘅所有審核紀錄？呢個還原點只可以用一次。','Undo all changes from this import? You can use this restore point once.')}</span>
              <button type="button" className="g-primary" data-confirm-pack-restore onClick={confirmPackRestore}>{t('確認還原','Confirm restore')}</button>
              <button type="button" className="g-btn" data-cancel-pack-restore onClick={() => setConfirmRestore(false)}>{t('取消','Cancel')}</button>
            </div>
            : <button type="button" className="g-btn" data-restore-pack onClick={() => setConfirmRestore(true)}>{t('還原匯入前嘅紀錄','Restore pre-import records')}</button>}
        </div>}
        {!pendingPack && packRecovery?.kind === 'snapshot' && !restoreAvailable && <small data-pack-restore-unavailable>
          {t('紀錄已更改，已停用復原以保留較新嘅工作。','Restore unavailable because review records changed after import.')}
        </small>}
        {packRecovery?.kind === 'restored' && <p className="bos-session-muted" data-pack-restore-audit>
          {t('已還原','Restored')} {formatDate(packRecovery.restoredAt, zh)} · {t('還原點','Snapshot')} {formatDate(packRecovery.at, zh)} · {packRecovery.snapshotChecksum}
        </p>}
        {packNotice && <p role={packNotice.tone === 'error' ? 'alert' : 'status'} className="bos-session-notice" data-pack-notice={packNotice.tone}>{packNotice.text}</p>}
      </section>
      {reviewNotice && <p className="bos-session-notice" role={reviewNotice.tone === 'error' ? 'alert' : 'status'}
        data-review-notice={reviewNotice.tone}>{reviewNotice.text}</p>}
      <section className="bos-session-card" data-sharing-retention>
        <h4>{t('分享同本機保留','Sharing and local retention')}</h4>
        <p className="bos-session-muted">{t('預設移除自訂標籤、對話 ID、意見、備註、發現同決定嘅私人文字。保留參加者代號、時間、評分同狀態。本機原文不變。',
          'Exports hide custom labels, chat IDs, feedback text, notes, finding text and decision details by default. Participant codes, timing, ratings and status remain. Local records stay intact.')}</p>
        <p className="bos-session-muted" data-redaction-summary>
          {t(
            `目前在匯出時會移除：觀察備註 ${redactionSummary.observerNotes} · 評分備註 ${redactionSummary.scorecardNotes} · 發現 ${redactionSummary.findings}（${redactionSummary.findingTextFields} 個文字欄位）· 決定欄位 ${redactionSummary.decisionFields} · 狀態 ${redactExports ? '已開啟' : '未開啟'}`,
            `Evidence report · observer notes ${redactionSummary.observerNotes} · scorecard notes ${redactionSummary.scorecardNotes} · findings ${redactionSummary.findings} (${redactionSummary.findingTextFields} text fields) · decision fields ${redactionSummary.decisionFields} · redaction status ${redactExports ? 'ON' : 'OFF'}`,
          )}
        </p>
        <div className="bos-session-actions-row">
          <label className="bos-redaction-toggle">
            <input type="checkbox" data-redaction-toggle-review checked={redactExports}
              onChange={event => { setRedactExports(event.target.checked); setShowRedactionPreview(false) }} />
            {t('匯出時移除私人文字','Redact private text on export')}
          </label>
          <button type="button" className="g-btn" data-redaction-preview-button onClick={() => setShowRedactionPreview(current => !current)}>
            {showRedactionPreview ? t('收起移除備註預覽','Hide redacted preview') : t('預覽移除備註版證據報告','Preview redacted evidence report')}
          </button>
        </div>
        {showRedactionPreview && <pre className="bos-redaction-preview" data-redaction-preview-content>{redactedPreview}</pre>}
        <p className="bos-session-muted" data-local-retention>
          {t('本機保留（只限目前瀏覽器範圍）：','Local retention (this browser scope only): ')}
          {t('現有試用','current session')} {session ? (session.endedAt ? t('已完結','finished') : t('進行中','active')) : t('沒有','none')}
          {` · ${t('歷史','history')} ${history.length} · ${t('評分卡','scorecards')} ${scorecards.length} · ${t('匯入套件','imported kits')} ${imported.length} · ${t('發現','findings')} ${findings.length} · ${t('決定紀錄','decision')} ${decisionRecord ? t('有','yes') : t('沒有','no')}`}
        </p>
        <div className="bos-session-actions-row">
          {!confirmPurge
            ? <button type="button" className="g-btn" data-purge-local onClick={() => setConfirmPurge(true)}>{t('清除本機試用資料','Purge local pilot data')}</button>
            : <div className="bos-session-confirm" data-purge-confirm-box role="group" aria-label={t('確認清除本機試用資料','Confirm local pilot data purge')}>
                <span>{t('會清除目前瀏覽器範圍嘅試用紀錄、歷史、評分卡、匯入套件、發現、決定紀錄、事件同本機意見；唔會刪除伺服器工作區資料、種子帳戶或已匯出檔案。請先下載需要嘅匯出檔案。',
                  'This clears the current browser scope: session, history, scorecards, imported kits, findings, decision record, events and local feedback. It does not delete server workspace data, seeded accounts or exported files. Download any exports you need first.')}</span>
                <button type="button" className="g-primary" data-confirm-purge onClick={purgeLocalPilotData}>{t('確認清除','Confirm purge')}</button>
                <button type="button" className="g-btn" data-cancel-purge onClick={() => setConfirmPurge(false)}>{t('取消','Cancel')}</button>
              </div>}
        </div>
        {purgeAudit && <p className="bos-session-muted" data-purge-audit>
          {t('上次本機清除','Last local purge')}: {formatDate(purgeAudit.at, zh)} · {t('移除','removed')} {t('歷史','history')} {purgeAudit.removed.history} · {t('評分卡','scorecards')} {purgeAudit.removed.scorecards} · {t('匯入套件','imported kits')} {purgeAudit.removed.imported} · {t('發現','findings')} {purgeAudit.removed.findings} · {t('事件','events')} {purgeAudit.removed.events} · {t('意見','feedback')} {purgeAudit.removed.feedback} · {t('決定紀錄','decision')} {purgeAudit.removed.decision ? t('有','yes') : t('沒有','no')}{purgeAudit.removed.currentSession ? ` · ${t('包括當時試用','included current session')}` : ''}
        </p>}
      </section>
    </div>}

    {tab === 'runner' && <div role="tabpanel" className="bos-session-panel" data-session-runner>
      {parked && <section className="bos-session-card" data-session-parked>
        <h4>{t('呢個試用屬於另一個對話','This session belongs to another conversation')}</h4>
        <p>{t('計時、任務同備註仍然綁住原本對話。返去嗰個對話先可以繼續，呢度唔會轉移或覆蓋。',
          'The timer, tasks and notes stay on the original conversation. Return there to continue. This chat will not transfer or overwrite that session.')}</p>
        {session?.threadId && session.brandId && <button type="button" className="g-primary" data-return-session onClick={returnToBoundSession}>
          {t('返回原本對話','Return to the original conversation')}
        </button>}
      </section>}
      {!active && !parked && <>
        <section className="bos-session-card">
          <h4>{t('開始一個引導試用','Start a facilitator dry run')}</h4>
          <p data-session-provenance="qa_dry_run">{t('呢個係 QA 彩排，唔係真人證據，亦唔會計入五人門檻。標籤請用角色或縮寫。',
            'This is a QA dry run, not human evidence, and it never counts toward the five-person gates. Use a role or initials for the label.')}</p>
          <div className="bos-session-start">
            <label>{t('試用標籤','Session label')}
              <input aria-label={t('試用標籤','Session label')} value={label} maxLength={60}
                onChange={event => setLabel(event.target.value)} placeholder={t('例如：Facilitator dry run','e.g. Facilitator dry run')} />
            </label>
            <button type="button" className="g-primary" data-start-session onClick={startSession}>
              <Play size={15} aria-hidden />{t('開始 QA 彩排','Start QA dry run')}
            </button>
          </div>
          {session?.endedAt && <p className="bos-session-muted">
            {t('上一個試用已完結；可喺「試用報告」查看或再開始新一次。',
              'The previous session is finished. View it in Session report or start a new one.')}
          </p>}
          <p className="bos-session-muted">{t('呢度嘅試用唔會計入五人名單；要開始 P01–P05 代號，請用「五人試用」分頁。',
            'Dry runs started here never count toward the five-person cohort; start coded P01–P05 slots from the Pilot cohort tab.')}</p>
        </section>
        {history.length > 0 && <section className="bos-session-card" data-session-history>
          <h4>{t('過往試用','Previous sessions')}</h4>
          <ul className="bos-session-list">{history.slice(0, 5).map(item => <li key={item.id}>
            <span>{item.label}</span>
            <small data-history-provenance={item.provenance}>{item.provenance === 'human' ? t('真人','Human') : item.provenance === 'qa_dry_run' ? t('QA','QA') : t('未驗證','Unverified')}</small>
            <small>{formatDate(item.endedAt ?? item.startedAt, zh)} · {t('完成','Completed')} {item.completed}/{item.total}
              {' · '}{t('自行','unaided')} {item.unaided} · {formatMs(item.durationMs)}</small>
          </li>)}</ul>
        </section>}
      </>}

      {active && session && <>
        <section className="bos-session-run-head">
          <div>
            <span className="bos-session-live"><Timer size={14} aria-hidden />{t('試用進行中','Session active')}</span>
            {session.participantId && <span className="bos-session-pill" data-session-participant={session.participantId}>
              {session.participantId} · {t('五人試用','Cohort slot')}
            </span>}
            <h4>{session.label}</h4>
            <small>{formatDate(session.startedAt, zh)} · {t('已記錄','Recorded')} {summary!.recorded}/{summary!.total}
              {' · '}{t('自行完成','unaided')} {summary!.unaided}</small>
          </div>
          <div className="bos-session-clock" aria-label={t('總時長','Session timer')}>
            <strong>{formatMs(Math.max(0, now.getTime() - Date.parse(session.startedAt)))}</strong>
            <small>{t('總時長','session')}</small>
          </div>
        </section>
        <ol className="bos-session-taskbar" aria-label={t('任務列表','Task list')}>
          {session.tasks.map(task => <li key={task.id}>
            <button type="button" data-session-task={task.id} data-status={task.status}
              aria-pressed={session.current === task.id} onClick={() => activate(task.id)}>
              {task.status === 'done' ? <Check size={14} aria-hidden />
                : task.status === 'active' ? <Play size={13} aria-hidden /> : <span aria-hidden>○</span>}
              {sessionTaskTitle(task.id, s.lang)}
            </button>
          </li>)}
        </ol>
        {current && <section className="bos-session-card bos-session-current" data-session-current={current.id}
          data-session-signal={current.signalAt ? 'observed' : 'pending'}>
          <header>
            <div>
              <span className="bos-session-step">{t('目前任務','Current task')} · {session.tasks.findIndex(task => task.id === current.id) + 1}/{session.tasks.length}</span>
              <h4>{sessionTaskTitle(current.id, s.lang)}</h4>
            </div>
            <span className="bos-session-pill" data-session-signal-pill={current.signalAt ? 'observed' : 'pending'}>
              {signalLabel(current, zh)}
            </span>
          </header>
          <p className="bos-session-prompt">{sessionTaskPrompt(current.id, s.lang)}</p>
          {current.id === 'recovery' && !current.signalAt && <p className="bos-session-hint" data-recovery-signal="needs-undo">
            {t('已儲存工作可以打開，但仲未用 Undo。復原訊號要等 Undo 成功先算觀察到；記錄完成唔代表已驗證復原。',
              'Saved work can be opened, but Undo has not been used. Recovery stays unobserved until Undo succeeds. Recording completion does not verify recovery.')}
          </p>}
          <p className="bos-session-hint"><b>{t('主持提示','Facilitator hint')}:</b> {SESSION_TASK_DEFINITIONS[current.id].hint[s.lang]}</p>
          <div className="bos-session-actions-row">
            {current.id === 'followup' && <button type="button" className="g-primary" data-session-action="followup"
              onClick={() => runAction('followup')}>{t('打開 Today','Open Today')}<ArrowRight size={15} aria-hidden /></button>}
            {current.id === 'recovery' && <button type="button" className="g-primary" data-session-action="drafts"
              onClick={() => runAction('recovery')}>{t('打開已儲存工作','Open Saved work')}<ArrowRight size={15} aria-hidden /></button>}
            {SESSION_TASK_DEFINITIONS[current.id].starter && starterPrompt(current.id) &&
              <button type="button" className="g-primary" data-session-starter={current.id}
                onClick={() => runStarter(current.id)}>
                {t('將提示放入對話','Put prompt in chat')}<ArrowRight size={15} aria-hidden />
              </button>}
            {SESSION_TASK_DEFINITIONS[current.id].starter && !starterPrompt(current.id) &&
              <button type="button" className="g-primary" data-session-action={current.id}
                onClick={() => runAction(current.id)}>
                {t('先開啟買家名單','Open buyers first')}<ArrowRight size={15} aria-hidden />
              </button>}
            {current.status === 'active' && <span className="bos-session-task-timer" data-session-task-timer>
              <Timer size={14} aria-hidden />{t('此任務','Task')} {formatMs(taskElapsed(current, now))}
            </span>}
          </div>
          <div className="bos-session-record">
            <div className="bos-session-note-row">
              <label>{t('問題級別','Issue severity')}
                <select aria-label={t('問題級別','Issue severity')} value={issue}
                  onChange={event => {
                    const nextIssue = event.target.value as SessionIssue
                    setIssue(nextIssue)
                    if (current) rememberDraft(current.id, { issue: nextIssue, note })
                  }}>
                  {ISSUE_LEVELS.map(value => <option key={value} value={value}>
                    {issueLabels[value][s.lang]}
                  </option>)}
                </select>
              </label>
              <label className="bos-session-note-label">{t('觀察備註（可選）','Observer note (optional)')}
                <input aria-label={t('觀察備註','Observer note')} value={note} maxLength={240}
                  onChange={event => {
                    const nextNote = event.target.value
                    setNote(nextNote)
                    if (current) rememberDraft(current.id, { note: nextNote, issue })
                  }}
                  placeholder={t('例如：需要提示先搵到引用。','e.g. Needed a hint to open the citation.')} />
              </label>
            </div>
            <div className="bos-session-assist" role="group" aria-label={t('記錄協助程度','Record assistance level')}>
              {ASSISTANCE_LEVELS.map(level => <button key={level} type="button" data-record-assistance={level}
                className={level === 'unaided' ? 'g-primary' : 'g-btn'} disabled={!s.canWrite}
                onClick={() => record(current.id, level)}>
                {assistanceLabels[level][s.lang]}
              </button>)}
            </div>
          </div>
          {nextPending && current.status === 'done' && <div className="bos-session-next-hint">
            <span>{t('仲有下一個任務：','Next pending task: ')}{sessionTaskTitle(nextPending.id, s.lang)}</span>
            <button type="button" className="g-link" onClick={() => activate(nextPending.id)}>
              {t('繼續下一個','Continue')}<ArrowRight size={14} aria-hidden />
            </button>
          </div>}
        </section>}
        <div className="bos-session-finish-row">
          {!confirmFinish
            ? <button type="button" className="g-btn" data-finish-session onClick={() => setConfirmFinish(true)}>
              <Square size={14} aria-hidden />{t('完結試用並產生報告','Finish session and generate report')}
            </button>
            : <div className="bos-session-confirm" role="group" aria-label={t('確認完結試用','Confirm finishing session')}>
              <span>{t('完結後可查看報告，亦可以開始新一次試用。','Finish to view the report; you can still start another session later.')}</span>
              <button type="button" className="g-primary" data-confirm-finish onClick={finish}>
                {t('確認完結','Confirm finish')}
              </button>
              <button type="button" className="g-btn" onClick={() => setConfirmFinish(false)}>{t('取消','Cancel')}</button>
            </div>}
        </div>
      </>}
    </div>}

    {tab === 'report' && <div role="tabpanel" className="bos-session-panel" data-session-report>
      {!session && <section className="bos-session-card">
        <h4>{t('仲未有試用紀錄','No session yet')}</h4>
        <p>{t('先喺「任務流程」開始一次引導試用，報告就會顯示喺呢度。',
          'Start a facilitator dry run in Task runner and its report will appear here.')}</p>
        <button type="button" className="g-btn" onClick={() => setTab('runner')}>{t('前往任務流程','Go to task runner')}</button>
      </section>}
      {session && summary && <>
        <section className="bos-session-card">
          <header className="bos-session-report-head">
            <div>
              <span className="bos-session-kicker"><ClipboardList size={14} aria-hidden />{session.endedAt
                ? t('已完成試用','Completed session') : t('進行中試用','Session in progress')}</span>
              {session.participantId && <span className="bos-session-pill" data-session-participant={session.participantId}>
                {session.participantId} · {t('五人試用','Cohort slot')}
              </span>}
              <h4>{session.label}</h4>
              <small>{formatDate(session.startedAt, zh)} → {session.endedAt ? formatDate(session.endedAt, zh) : t('進行中','in progress')}</small>
            </div>
            <div className="bos-session-export">
              <label className="bos-redaction-toggle">
                <input type="checkbox" data-redaction-toggle-report checked={redactExports}
                  onChange={event => { setRedactExports(event.target.checked); setShowRedactionPreview(false) }} />
                {t('匯出時移除私人文字','Redact private text on export')}
              </label>
              <button type="button" className="g-link" data-export-session-json onClick={() => exportReport('json')}>
                <Download size={14} aria-hidden />{t('匯出 JSON','Export JSON')}
              </button>
              <button type="button" className="g-link" data-export-session-md onClick={() => exportReport('markdown')}>
                <Download size={14} aria-hidden />{t('匯出 Markdown','Export Markdown')}
              </button>
            </div>
          </header>
          <dl className="bos-session-metrics" data-session-summary>
            <div><dt>{t('完成','Completed')}</dt><dd>{summary.completed}/{summary.total}</dd></div>
            <div><dt>{t('自行完成','Unaided')}</dt><dd>{summary.unaided}</dd></div>
            <div><dt>{t('中位時間','Median task')}</dt><dd>{formatMs(summary.medianTaskMs)}</dd></div>
            <div><dt>{t('系統訊號','Signals')}</dt><dd>{summary.signalsObserved}/{summary.total}</dd></div>
            <div><dt>{t('總時長','Total time')}</dt><dd>{formatMs(summary.durationMs)}</dd></div>
            <div><dt>{t('提出問題','Issues')}</dt><dd>P0 {summary.issues.p0} · P1 {summary.issues.p1}</dd></div>
          </dl>
          <p className="bos-session-muted">{t('協助程度：','Assistance: ')}
            {t('自行','unaided')} {summary.unaided} · {t('提示','hinted')} {summary.hinted}
            {' · '}{t('協助','assisted')} {summary.assisted} · {t('未能完成','not completed')} {summary.notCompleted}
            {' · '}{t('已記錄','recorded')} {summary.recorded}/{summary.total}</p>
        </section>
        <section className="bos-session-card">
          <h4>{t('任務結果','Task results')}</h4>
          <ul className="bos-session-results">{session.tasks.map(task => <li key={task.id}
            data-report-task={task.id} data-done={task.status === 'done'}>
            <div className="bos-session-result-main">
              <b>{sessionTaskTitle(task.id, s.lang)}</b>
              {task.status === 'done' && task.assistance && <span className="bos-session-pill" data-assistance={task.assistance}>
                {assistanceLabels[task.assistance][s.lang]}
              </span>}
              {task.status !== 'done' && <span className="bos-session-pill">{task.status === 'active'
                ? t('進行中','In progress') : t('未開始','Not started')}</span>}
            </div>
            <small>{t('時間','Time')} {formatMs(taskElapsed(task))} · {signalLabel(task, zh)}
              {task.issue && task.issue !== 'none' ? ` · ${issueLabels[task.issue][s.lang]}` : ''}</small>
            {task.note && <p>{task.note}</p>}
          </li>)}</ul>
        </section>
        <div className="bos-session-report-grid">
          <section className="bos-session-card">
            <h4>{t('對話阻礙','Session blockers')}</h4>
            {blockers.length ? <ul className="bos-session-list">{blockers.map(item => <li key={`${item.name}:${item.code}`}>
              <span>{blockerLabel(item, zh)}</span><small>{item.count} · {formatDate(item.lastAt, zh)}</small>
            </li>)}</ul> : <p className="bos-session-muted">{t('今次試用未錄到阻礙。','No blockers recorded in this session.')}</p>}
          </section>
          <section className="bos-session-card">
            <h4>{t('試用意見','Feedback in this session')}</h4>
            <p className="bos-session-muted">{feedback.length
              ? `${feedback.length} ${t('個回應','response' + (feedback.length === 1 ? '' : 's'))} · ${t('平均信心','average confidence')} ${averageConfidence}/5`
              : t('今次試用期間未提交意見。','No feedback submitted during this session yet.')}</p>
            {feedback.some(item => item.friction) && <ul className="bos-session-list">{feedback
              .filter(item => item.friction).slice(0, 5).map(item => <li key={item.id}><span>{item.friction}</span>
                <small>{item.confidence}/5 · {formatDate(item.createdAt, zh)}</small></li>)}</ul>}
          </section>
        </div>
        {!session.endedAt && <button type="button" className="g-btn" onClick={() => setTab('runner')}>
          {t('返去任務流程繼續','Return to task runner')}
        </button>}
        {history.length > 0 && <section className="bos-session-card" data-session-history>
          <h4>{t('過往試用','Previous sessions')}</h4>
          <ul className="bos-session-list">{history.slice(0, 8).map(item => <li key={item.id}>
            <span>{item.label}</span>
            <small>{formatDate(item.endedAt ?? item.startedAt, zh)} · {t('完成','Completed')} {item.completed}/{item.total}
              {' · '}{t('自行','unaided')} {item.unaided} · {formatMs(item.durationMs)}</small>
          </li>)}</ul>
        </section>}
      </>}
    </div>}

    {tab === 'benchmark' && <div role="tabpanel" className="bos-session-panel" data-session-benchmark>
      <section className="bos-session-card">
        <header className="bos-session-benchmark-head">
          <div>
            <span className="bos-session-kicker"><Activity size={14} aria-hidden />{t('離線準確度基準','Offline accuracy baseline')}</span>
            <h4>{BENCHMARK_CASE_COUNT} {t('個固定個案 · 5 個 playbook · 英文及廣東話','fixed cases · 5 playbooks · English and Cantonese')}</h4>
            <p>{t('檢查規劃路由、引用保留、品牌隔離、聲明限制、草稿保留同雙語對應。只跑本機規則，唔會呼叫模型或花費 Go 額度。',
              'Checks planner routing, citation retention, brand isolation, claim limits, draft preservation and bilingual mappings. Local rules only: no model calls or Go spend.')}</p>
          </div>
          <span className="bos-session-offline">{t('0 模型呼叫','0 model calls')}</span>
        </header>
        <div className="bos-session-actions-row">
          <button type="button" className="g-primary" data-run-benchmark disabled={benchmarkBusy} onClick={runBenchmark}>
            <Play size={15} aria-hidden />{benchmarkBusy ? t('執行中…','Running…') : t('執行離線基準','Run offline benchmark')}
          </button>
          {benchmark && <button type="button" className="g-link" data-export-benchmark
            onClick={() => downloadJson(benchmark, 'studio-pilot-benchmark.json')}>
            <Download size={14} aria-hidden />{t('匯出基準 JSON','Export benchmark JSON')}
          </button>}
        </div>
        {benchmark && <div className="bos-session-benchmark-result" data-benchmark-result
          data-passed={benchmark.passed} data-total={benchmark.total} data-percent={benchmark.percent}>
          <div className="bos-session-score">
            <strong>{benchmark.passed}/{benchmark.total}</strong>
            <span>{benchmark.passed === benchmark.total
              ? t('基線全部通過','Baseline passed') : t('有項目需要檢視','Needs review')}</span>
            <small>{benchmark.percent}% · {formatDate(benchmark.ranAt, zh)}</small>
          </div>
          <div className="bos-session-category-grid">{benchmark.categories.map(item => <span key={item.category}
            data-benchmark-category={item.category} data-passed={item.passed === item.total}>
            {categoryLabels[item.category][s.lang]} · {item.passed}/{item.total}
          </span>)}</div>
          <ol className="bos-session-benchmark-list">{benchmark.cases.map(item => <li key={item.id}
            data-benchmark-case={item.id} data-passed={item.passed}>
            <span className="bos-session-case-mark">{item.passed ? <Check size={14} aria-hidden /> : '!'}</span>
            <div><b>{item.title}</b><small>{item.id} · {categoryLabels[item.category][s.lang]} · {item.base === 'all'
              ? t('全部','All') : item.base} · {item.lang === 'zh' ? '中文' : 'EN'}</small>
              {!item.passed && <p>{item.detail}</p>}</div>
          </li>)}</ol>
        </div>}
        <p className="bos-session-muted">{t('呢個係本機工具嘅回歸基準，唔代表真實模型質素。如要評估 Go 模型，需另行批准、設定呼叫上限同核對帳本。',
          'This is a deterministic regression baseline for local tooling, not a live model-quality claim. Any Go model evaluation needs separate approval, a call cap and ledger verification.')}</p>
      </section>
    </div>}
  </section>
}
