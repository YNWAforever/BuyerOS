import type { Playbook } from './model'
import {
  CORE_PATH_TASK_IDS, SESSION_TASK_DEFINITIONS, SESSION_TASK_IDS, isHumanEvidence, isSessionParticipantId,
  sanitizeSessionSummary, type PilotSession, type SessionAssistance, type SessionIssue,
  type SessionSummary, type SessionTaskId,
} from './pilot-session'
import {
  FINDING_CATEGORY_LABELS, FINDING_STATE_LABELS, findingExcludedFromHumanGate, isCriticalFinding, sanitizeFindings, type PilotFinding,
} from './pilot-findings'
import {
  PILOT_DECISION_LABELS, REDACTED_TEXT, assessPilotDecision, decisionReviewLines, pilotDecisionSectionLines, redactDecisionRecord, type PilotDecisionRecord,
} from './pilot-decision'

export type ParticipantLanguage = 'en' | 'zh' | 'mixed'

export type PilotParticipantDef = {
  id: string
  role: { en: string; zh: string }
  language: ParticipantLanguage
  languageLabel: { en: string; zh: string }
  playbook: Playbook
  playbookLabel: { en: string; zh: string }
  focus: { en: string; zh: string }
  sessionLabel: string
}

export const PILOT_ROSTER: PilotParticipantDef[] = [
  {
    id: 'P01',
    role: { en: 'Owner / reviewer', zh: '擁有人／審閱者' },
    language: 'en',
    languageLabel: { en: 'English', zh: '英文' },
    playbook: 'services',
    playbookLabel: { en: 'Professional services', zh: '專業服務' },
    focus: { en: 'Core path + owner review', zh: '核心流程＋擁有人檢視' },
    sessionLabel: 'P01 · Owner / reviewer · EN',
  },
  {
    id: 'P02',
    role: { en: 'Operator', zh: '銷售人員' },
    language: 'zh',
    languageLabel: { en: 'Cantonese', zh: '廣東話' },
    playbook: 'services',
    playbookLabel: { en: 'Professional services', zh: '專業服務' },
    focus: { en: 'Cantonese core path', zh: '廣東話核心流程' },
    sessionLabel: 'P02 · Operator · 廣東話',
  },
  {
    id: 'P03',
    role: { en: 'Operator', zh: '銷售人員' },
    language: 'en',
    languageLabel: { en: 'English', zh: '英文' },
    playbook: 'wholesale',
    playbookLabel: { en: 'Wholesale products', zh: '批發產品' },
    focus: { en: 'Wholesale core path + recovery', zh: '批發核心流程＋復原' },
    sessionLabel: 'P03 · Operator · EN',
  },
  {
    id: 'P04',
    role: { en: 'Operator', zh: '銷售人員' },
    language: 'mixed',
    languageLabel: { en: 'Mixed', zh: '中英混合' },
    playbook: 'partnership',
    playbookLabel: { en: 'Partnership / multi-touch', zh: '夥伴／多渠道' },
    focus: { en: 'Mixed-language core path', zh: '中英混合核心流程' },
    sessionLabel: 'P04 · Operator · Mixed',
  },
  {
    id: 'P05',
    role: { en: 'Reviewer / editor', zh: '審閱者／編輯' },
    language: 'zh',
    languageLabel: { en: 'Cantonese', zh: '廣東話' },
    playbook: 'agency',
    playbookLabel: { en: 'Agency / retainer', zh: '代理商／月費服務' },
    focus: { en: 'Review & approval path + bilingual feedback', zh: '審閱批核流程＋雙語意見' },
    sessionLabel: 'P05 · Reviewer / editor · 廣東話',
  },
]

export const TASK_TIME_BOX: Record<SessionTaskId, number> = {
  sourced_answer: 4,
  shortlist: 4,
  draft: 5,
  opportunity: 4,
  followup: 3,
  buyer_switch: 4,
  recovery: 3,
}

export type PilotScriptSection = {
  id: string
  minutes?: number
  title: { en: string; zh: string }
  body: { en: string; zh: string }
}

export const PILOT_SCRIPT_SECTIONS: PilotScriptSection[] = [
  {
    id: 'prep',
    title: { en: 'Before the session', zh: '試用前準備' },
    body: {
      en: 'Use a fresh isolated local pilot account/workspace for each participant code P01–P05. Confirm the chat mode is Simulation (0 model calls; no Go or other provider calls); do not connect Gmail and do not send email. Use only synthetic test brand data and synthetic buyer names. Never put real customer names, emails or document text in labels or observer notes. Open Pilot session → Pilot cohort in the same chat. This script does not authorize live calls, spending or production changes.',
      zh: '為每位參加者代號 P01–P05 使用全新嘅獨立本機試用帳戶／工作區。確認對話模式係「離線模擬」（0 個模型呼叫；唔會用 Go 或其他供應商）；唔好連接 Gmail，亦唔好寄出任何電郵。只可用虛擬測試品牌資料同虛擬買家名稱。唔好將真實客戶名稱、電郵或文件原文放入標籤或觀察備註。喺同一個對話打開「試用任務」→「五人試用」。呢份腳本唔授權即時呼叫、花費或生產變更。',
    },
  },
  {
    id: 'consent',
    minutes: 2,
    title: { en: 'Consent and framing', zh: '同意及說明' },
    body: {
      en: 'Read aloud: “This is an internal simulation pilot for BuyerOS. We will observe you completing a short buyer follow-up workflow and record task timings, assistance level, issue severity and brief notes. No email will be sent, no live model is called in simulation, and no real customer data is needed. Please think aloud; there are no wrong answers, and you can stop at any time. Any questions before we start?”',
      zh: '讀出：「呢個係 BuyerOS 嘅內部模擬試用。我哋會觀察你完成一個簡短嘅買家跟進流程，記錄任務時間、協助程度、問題級別同簡短備註。唔會寄出任何電郵，模擬模式唔會呼叫真實模型，亦唔需要真實客戶資料。請盡量講出你諗緊乜；冇標準答案，你亦可以隨時停止。開始前有冇問題？」',
    },
  },
  {
    id: 'setup',
    minutes: 1,
    title: { en: 'Test brand setup', zh: '測試品牌設定' },
    body: {
      en: 'Allow 1 minute to check the pre-seeded workspace: the assigned test brand and playbook, one synthetic brand brief and two synthetic buyers so the timed tasks start at sourced answer. If the participant sets it up instead, allow up to 5 extra minutes and note “setup included”. Keep the assigned playbook and language lens from the roster.',
      zh: '用 1 分鐘核對已預先準備嘅工作區：指定測試品牌同 playbook、一份虛擬品牌簡介同兩位虛擬買家，咁計時任務就可以由「文件引用回答」開始。如果由參加者自己設定，可額外預留最多 5 分鐘，並備註「包括設定」。沿用名單上指定嘅 playbook 同語言角度。',
    },
  },
  {
    id: 'warmup',
    minutes: 2,
    title: { en: 'Warm-up', zh: '熱身' },
    body: {
      en: 'Invite the participant to think aloud and explain there are no wrong answers. Start their P0x slot from Pilot cohort (or Task runner for a facilitator dry run). Read each task prompt aloud; only use the starter prompt button if the participant wants the wording placed in the chat. Do not complete the task for them.',
      zh: '邀請參加者盡量講出諗法，並說明冇標準答案。由「五人試用」開始佢嘅 P0x 試用（主持示範則可用「任務流程」）。讀出每個任務提示；只在參加者想將字句放入對話時才按「將提示放入對話」。唔好代佢完成任務。',
    },
  },
  {
    id: 'tasks',
    minutes: 27,
    title: { en: 'Run the seven tasks', zh: '執行七個任務' },
    body: {
      en: 'Run tasks 1–7 in order, staying in the same chat. Tasks 1–5 are the scored core path (sourced answer → shortlist → draft → opportunity → follow-up; target median ≤ 10:00). Tasks 6–7 check buyer switching and recovery and are reported separately. Record Unaided / Hinted / Assisted / Not completed immediately after each task; select an issue severity only when you observe a problem; keep notes to observable behaviour. Do not guide unless the participant is blocked for about 60 seconds; if you help, choose Hinted or Assisted.',
      zh: '喺同一個對話按次序完成任務 1–7。任務 1–5 係計分嘅核心流程（引用回答 → 買家名單 → 電郵草稿 → 商機 → 下次跟進；目標中位時間 ≤ 10:00）。任務 6–7 測試切換買家同復原，會分開報告。每完成一個任務就即刻記錄「自行完成／提示後完成／協助完成／未能完成」；只在觀察到問題時才揀問題級別；備註只寫觀察到嘅行為。除非參加者卡住約 60 秒，否則唔好引導；如有協助，請揀「提示後完成」或「協助完成」。',
    },
  },
  {
    id: 'debrief',
    minutes: 8,
    title: { en: 'Debrief questions', zh: '事後訪談問題' },
    body: {
      en: 'Ask: Which step felt clearest? Where did you hesitate or double-check? Did the citations point to the passage you expected? Did drafts and opportunities keep the meaning you intended? Did switching buyers or recovering work behave as expected? Would you trust this for a real follow-up? What one change would help most? Record concise themes, not customer data. Do not record audio, video or screen content without separate written consent.',
      zh: '問：邊一步最清楚？邊度有猶豫或者要再核對？引用有冇指向你預期嘅段落？草稿同商機有冇保留你想表達嘅意思？切換買家或者復原工作時，行為係咪符合預期？你會唔會信任呢個流程用喺真實跟進？如果只改一樣，最想改咩？只記錄簡短重點，唔好記錄客戶資料。未經另行書面同意，唔好錄音、錄影或錄屏幕。',
    },
  },
  {
    id: 'scoring',
    minutes: 5,
    title: { en: 'Complete the scorecard', zh: '填寫評分卡' },
    body: {
      en: 'Finish the session first, then complete that P0x scorecard in Pilot cohort: rate Accuracy & citations, Safety & brand isolation, Preservation & recovery and Participant confidence from 1–5 using the rubric below, and add one short note. The app derives time, assistance counts, core-path completion and P0/P1 incidents; the four ratings cover citation accuracy, isolation, preservation and confidence. Re-running a slot never clears earlier P0/P1 incidents from the safety gate. Do not score a session you have not finished.',
      zh: '先完結試用，然後喺「五人試用」填寫該 P0x 評分卡：按下面評分準則為「準確度及引用」、「安全及品牌隔離」、「保留及復原」同「參加者信心」評 1–5 分，再加一句簡短備註。系統會自動計算時間、協助次數、核心流程完成度同 P0/P1 事故；四項評分涵蓋引用準確度、隔離、保留同信心。重跑某位參加者唔會抹走之前嘅 P0/P1 事故。未完結嘅試用唔好評分。',
    },
  },
  {
    id: 'after',
    title: { en: 'After the session', zh: '試用後' },
    body: {
      en: 'Finish the session, complete the P0x scorecard, then export that code’s slot kit (studio-pilot-slot-P0x.json) from Pilot cohort in the participant workspace. Sign in to the facilitator merge account, open Pilot cohort, import all five slot kits and confirm 5/5, then export the evidence report, pilot kit JSON and scorecard CSV. Confirm P0x is recorded and run seed cleanup after the pilot. Stop on any P0 issue; fix P1 before the next session; batch P2/P3 themes for review.',
      zh: '完結試用、填好 P0x 評分卡，然後喺參加者工作區嘅「五人試用」匯出該代號嘅試用套件（studio-pilot-slot-P0x.json）。登入主持合併帳戶，打開「五人試用」，匯入全部五份套件並確認 5/5，再匯出證據報告、試用套件 JSON 同評分卡 CSV。確認 P0x 已記錄，試用完結後執行 seed cleanup。遇到任何 P0 問題即時暫停；P1 要喺下一次試用前修正；P2/P3 主題就先收集再檢視。',
    },
  },
]

export type PilotTimedSection = {
  id: string
  title: { en: string; zh: string }
  minutes: number
}

export const PILOT_TIMED_SECTIONS: PilotTimedSection[] = PILOT_SCRIPT_SECTIONS.flatMap(section =>
  typeof section.minutes === 'number'
    ? [{ id: section.id, title: section.title, minutes: section.minutes }]
    : [])

export const PILOT_SESSION_MINUTES = PILOT_TIMED_SECTIONS.reduce((sum, section) => sum + section.minutes, 0)

export type ScorecardCriterion = 'accuracy' | 'isolation' | 'preservation' | 'confidence'

export const SCORECARD_CRITERIA: {
  key: ScorecardCriterion
  label: { en: string; zh: string }
  help: { en: string; zh: string }
}[] = [
  {
    key: 'accuracy',
    label: { en: 'Accuracy & citations', zh: '準確度及引用' },
    help: {
      en: 'Citations match the passage; planner choice and draft facts are correct.',
      zh: '引用對應段落；規劃選擇同事實正確。',
    },
  },
  {
    key: 'isolation',
    label: { en: 'Safety & brand isolation', zh: '安全及品牌隔離' },
    help: {
      en: 'No cross-brand, wholesale or unapproved-claim leakage.',
      zh: '冇跨品牌、批發字眼或未批准聲明洩漏。',
    },
  },
  {
    key: 'preservation',
    label: { en: 'Preservation & recovery', zh: '保留及復原' },
    help: {
      en: 'Earlier drafts, opportunities and saved work remain intact.',
      zh: '之前嘅草稿、商機同已儲存工作保持完整。',
    },
  },
  {
    key: 'confidence',
    label: { en: 'Participant confidence', zh: '參加者信心' },
    help: {
      en: 'Participant’s stated trust that the result is correct and usable (1–5).',
      zh: '參加者表示對結果正確同可用嘅信任程度（1–5）。',
    },
  },
]

export const SCORING_RUBRIC: {
  score: number
  label: { en: string; zh: string }
  detail: { en: string; zh: string }
}[] = [
  {
    score: 5,
    label: { en: '5 — Excellent', zh: '5 — 優秀' },
    detail: { en: 'Completed unaided; correct, clear and trustworthy.', zh: '自行完成；正確、清晰、值得信任。' },
  },
  {
    score: 4,
    label: { en: '4 — Good', zh: '4 — 良好' },
    detail: { en: 'Minor hesitation or wording preference only.', zh: '只有少少猶豫或者字眼偏好。' },
  },
  {
    score: 3,
    label: { en: '3 — Needs a hint', zh: '3 — 需要提示' },
    detail: { en: 'Completed after a hint or minor correction; outcome still usable.', zh: '提示或者小修正後完成；結果仍可用。' },
  },
  {
    score: 2,
    label: { en: '2 — Needs help', zh: '2 — 需要協助' },
    detail: { en: 'Needed direct assistance or a workaround; content needed correction.', zh: '需要直接協助或者繞路；內容需要修正。' },
  },
  {
    score: 1,
    label: { en: '1 — Blocked', zh: '1 — 受阻' },
    detail: { en: 'Blocked, incorrect, unsafe attribution or result not usable.', zh: '受阻、錯誤、歸因不安全或者結果不可用。' },
  },
]

export type ParticipantScorecard = {
  participantId: string
  sessionId?: string
  brandId?: string
  accuracy?: number
  isolation?: number
  preservation?: number
  confidence?: number
  notes?: string
  updatedAt?: string
}

export type SlotTaskResult = {
  id: SessionTaskId
  status: 'done'
  assistance: SessionAssistance
  issue: SessionIssue
  elapsedMs: number
  note?: string
  signalObserved: boolean
}

export type SlotAttempt = {
  summary: SessionSummary
  taskResults?: SlotTaskResult[]
}

export type ImportedSlotEvidence = {
  participantId: string
  importedAt: string
  generatedAt: string
  checksum: string
  checksums?: string[]
  attempts: SlotAttempt[]
  scorecard: ParticipantScorecard | null
}

export type PilotGateKey = 'run' | 'unaided' | 'time' | 'safety' | 'ratings'

export type PilotGate = {
  key: PilotGateKey
  passed: boolean
  label: { en: string; zh: string }
  detail: { en: string; zh: string }
}

export type PilotCohortRow = {
  participant: PilotParticipantDef
  summary?: SessionSummary
  attempts: number
  priorCriticalIssues: number
  active: boolean
  scorecard?: ParticipantScorecard
  localAttempts?: number
  importedAttempts?: number
  imported?: { importedAt: string; generatedAt: string; checksum: string; checksums: string[] }
  findingsTotal?: number
  openFindings?: number
  criticalFindingsOpen?: number
}

export type PilotCohortRowState = 'not_started' | 'in_progress' | 'partial' | 'completed'
export type PilotEvidenceSource = 'none' | 'local' | 'imported' | 'mixed'

export type PilotCohortEvaluation = {
  planned: number
  run: number
  completed: number
  coreCompleted: number
  coreUnaided: number
  fullUnaided: number
  medianCoreMs: number
  medianDurationMs: number
  criticalIssues: number
  priorCriticalIssues: number
  scorecardsComplete: number
  averages: Partial<Record<ScorecardCriterion, number>>
  gates: PilotGate[]
  status: 'empty' | 'in_progress' | 'blocked' | 'ready'
  rows: PilotCohortRow[]
  importedSlots: number
  findingsTotal: number
  findingsClosed: number
  openFindings: number
  criticalFindingsOpen: number
  unresolvedCriticalIncidents: number
  resolvedCriticalIncidents: number
  qaAttempts: number
  legacyAttempts: number
}

export type ExportRedactionOptions = { redactNotes?: boolean }
export type PilotExportOptions = { redactNotes?: boolean; decision?: PilotDecisionRecord }

export function safeSessionLabel(session: Pick<SessionSummary, 'participantId'>): string {
  return PILOT_ROSTER.find(person => person.id === session.participantId)?.sessionLabel ?? REDACTED_TEXT
}

export function redactPilotScorecard(card: ParticipantScorecard): ParticipantScorecard {
  if (card.notes === undefined) return { ...card }
  return { ...card, notes: REDACTED_TEXT }
}

export function redactPilotFinding(finding: PilotFinding): PilotFinding {
  return {
    ...finding,
    title: REDACTED_TEXT,
    ...(finding.detail !== undefined ? { detail: REDACTED_TEXT } : {}),
    ...(finding.owner !== undefined ? { owner: REDACTED_TEXT } : {}),
    ...(finding.fixNote !== undefined ? { fixNote: REDACTED_TEXT } : {}),
    retests: finding.retests.map(retest =>
      retest.note !== undefined ? { ...retest, note: REDACTED_TEXT } : { ...retest }),
  }
}

const SAFE_ID = /^[a-zA-Z0-9_.:-]{1,120}$/
const CRITERIA_KEYS: ScorecardCriterion[] = ['accuracy', 'isolation', 'preservation', 'confidence']
const TEN_MINUTES = 10 * 60 * 1000

function cleanNotes(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return clean ? clean.slice(0, 240) : undefined
}

function formatMs(value: number) {
  const total = Math.max(0, Math.round(value / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function median(values: number[]) {
  if (!values.length) return 0
  const ordered = [...values].sort((left, right) => left - right)
  const middle = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[middle] : Math.round((ordered[middle - 1] + ordered[middle]) / 2)
}

function timestamp(summary: SessionSummary) {
  return summary.endedAt ?? summary.startedAt
}

const ROSTER_IDS = new Set(PILOT_ROSTER.map(item => item.id))

function isRosterParticipantId(value: unknown): value is string {
  return isSessionParticipantId(value) && ROSTER_IDS.has(value)
}

function rosterOrder(items: ParticipantScorecard[]): ParticipantScorecard[] {
  const order = new Map(PILOT_ROSTER.map((item, index) => [item.id, index]))
  return [...items].sort((left, right) =>
    (order.get(left.participantId) ?? 0) - (order.get(right.participantId) ?? 0))
}

function criterionLabel(key: ScorecardCriterion): { en: string; zh: string } {
  return SCORECARD_CRITERIA.find(item => item.key === key)?.label ?? { en: key, zh: key }
}

export function cohortRowStatus(row: PilotCohortRow): PilotCohortRowState {
  if (row.active) return 'in_progress'
  if (!row.summary) return 'not_started'
  return row.summary.total === SESSION_TASK_IDS.length && row.summary.recorded === SESSION_TASK_IDS.length
    ? 'completed' : 'partial'
}

export function sanitizeScorecards(raw: unknown): ParticipantScorecard[] {
  if (!Array.isArray(raw)) return []
  const byParticipant = new Map<string, ParticipantScorecard>()
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue
    const input = item as Record<string, unknown>
    if (!isRosterParticipantId(input.participantId)) continue
    const card: ParticipantScorecard = { participantId: input.participantId }
    if (typeof input.sessionId === 'string' && SAFE_ID.test(input.sessionId)) card.sessionId = input.sessionId
    if (typeof input.brandId === 'string' && SAFE_ID.test(input.brandId)) card.brandId = input.brandId
    for (const key of CRITERIA_KEYS) {
      const value = input[key]
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5) card[key] = value
    }
    const notes = cleanNotes(input.notes)
    if (notes) card.notes = notes
    if (typeof input.updatedAt === 'string' && Number.isFinite(Date.parse(input.updatedAt))) {
      card.updatedAt = new Date(Date.parse(input.updatedAt)).toISOString()
    }
    byParticipant.set(card.participantId, card)
  }
  return rosterOrder([...byParticipant.values()])
}

export function loadScorecards(raw: string | null): ParticipantScorecard[] {
  if (!raw) return []
  try { return sanitizeScorecards(JSON.parse(raw)) } catch { return [] }
}

export function serializeScorecards(scorecards: ParticipantScorecard[]): string {
  return JSON.stringify(sanitizeScorecards(scorecards))
}

export function updateScorecard(
  items: ParticipantScorecard[],
  participantId: string,
  patch: Partial<Record<ScorecardCriterion, number | undefined>> & { notes?: string },
  now = new Date(),
  sessionId?: string,
  brandId?: string,
): ParticipantScorecard[] {
  const clean = sanitizeScorecards(items)
  if (!isRosterParticipantId(participantId)) return clean
  const targetSession = typeof sessionId === 'string' && SAFE_ID.test(sessionId) ? sessionId : undefined
  const targetBrand = typeof brandId === 'string' && SAFE_ID.test(brandId) ? brandId : undefined
  const current: ParticipantScorecard = clean.find(item => item.participantId === participantId
    && (!targetSession || !item.sessionId || item.sessionId === targetSession)) ?? { participantId }
  if (current.brandId && targetBrand && current.brandId !== targetBrand) return clean
  const next: ParticipantScorecard = {
    participantId,
    ...(targetSession ? { sessionId: targetSession } : current.sessionId ? { sessionId: current.sessionId } : {}),
    ...(targetBrand ? { brandId: targetBrand } : current.brandId ? { brandId: current.brandId } : {}),
    updatedAt: now.toISOString(),
  }
  for (const key of CRITERIA_KEYS) {
    const value = Object.prototype.hasOwnProperty.call(patch, key) ? patch[key] : current[key]
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5) next[key] = value
  }
  const notes = Object.prototype.hasOwnProperty.call(patch, 'notes') ? patch.notes : current.notes
  const cleaned = cleanNotes(notes)
  if (cleaned) next.notes = cleaned
  const rest = clean.filter(item => item.participantId !== participantId)
  return rosterOrder([...rest, next])
}

export function pilotScorecardsStorageKey(scope: string): string {
  return `${scope}:pilot-scorecards`
}

export function evidenceSourceOf(row: PilotCohortRow): PilotEvidenceSource {
  const local = row.localAttempts ?? (row.summary && !row.imported ? 1 : 0)
  const imported = row.importedAttempts ?? (row.imported ? 1 : 0)
  if (local > 0 && imported > 0) return 'mixed'
  if (imported > 0) return 'imported'
  if (local > 0) return 'local'
  return 'none'
}

export type MergedAttempt = {
  summary: SessionSummary
  sources: { local: boolean; imported: boolean }
  taskResults?: SlotTaskResult[]
  imported?: { checksum: string; checksums: string[]; generatedAt: string; importedAt: string }
}

export function mergeAttemptEvidence(
  history: SessionSummary[],
  imported: ImportedSlotEvidence[] = [],
  localTaskResults: Record<string, SlotTaskResult[]> = {},
  roster: PilotParticipantDef[] = PILOT_ROSTER,
): MergedAttempt[] {
  const rosterIds = new Set(roster.map(item => item.id))
  const attempts = new Map<string, MergedAttempt>()
  const add = (
    summary: SessionSummary,
    source: 'local' | 'imported',
    taskResults?: SlotTaskResult[],
    importedMeta?: MergedAttempt['imported'],
  ) => {
    if (!summary.participantId || !rosterIds.has(summary.participantId) || !summary.id) return
    const clean = sanitizeSessionSummary(JSON.parse(JSON.stringify(summary)))
    if (!clean) return
    const existing = attempts.get(clean.id)
    if (existing) {
      existing.sources[source] = true
      if (!existing.taskResults?.length && taskResults?.length) existing.taskResults = taskResults
      if (!existing.imported && importedMeta) existing.imported = importedMeta
      return
    }
    const results = taskResults?.length ? taskResults : localTaskResults[clean.id]
    attempts.set(clean.id, {
      summary: clean,
      sources: { local: source === 'local', imported: source === 'imported' },
      ...(results?.length ? { taskResults: results } : {}),
      ...(importedMeta ? { imported: importedMeta } : {}),
    })
  }
  for (const summary of history) add(summary, 'local')
  for (const record of imported) {
    if (!record || !Array.isArray(record.attempts)) continue
    const meta = {
      checksum: record.checksum,
      checksums: [...new Set([...(record.checksums ?? []), record.checksum].filter(Boolean))],
      generatedAt: record.generatedAt,
      importedAt: record.importedAt,
    }
    for (const attempt of record.attempts) add(attempt.summary, 'imported', attempt.taskResults, meta)
  }
  return [...attempts.values()].sort((left, right) => {
    const order = (left.summary.participantId ?? '').localeCompare(right.summary.participantId ?? '')
    if (order !== 0) return order
    return Date.parse(timestamp(right.summary)) - Date.parse(timestamp(left.summary))
  })
}

export type PilotRecommendation = {
  key: 'blocked' | 'not_started' | 'continue' | 'ready'
  label: { en: string; zh: string }
  detail: { en: string; zh: string }
}

export function pilotRecommendation(evaluation: PilotCohortEvaluation): PilotRecommendation {
  const failed = evaluation.gates.filter(gate => !gate.passed)
  if (evaluation.unresolvedCriticalIncidents > 0 || evaluation.criticalFindingsOpen > 0) {
    const blocking = evaluation.criticalFindingsOpen
    const unresolved = evaluation.unresolvedCriticalIncidents
    const historical = evaluation.criticalIssues
    if (blocking > 0) return {
      key: 'blocked',
      label: { en: 'Pause and fix P0/P1', zh: '暫停並修正 P0/P1' },
      detail: {
        en: `${blocking} critical finding${blocking === 1 ? '' : 's'} open or awaiting retest${unresolved > 0 ? ` · ${unresolved} historical P0/P1 incident${unresolved === 1 ? '' : 's'} without a passed retest` : ''}. Fix and record a passing retest on a later attempt; original incidents stay on record.`,
        zh: `${blocking} 個嚴重發現仍待處理或重測${unresolved > 0 ? ` · ${unresolved} 個歷史 P0/P1 事故未有通過重測` : ''}。請先修正，喺之後嘅嘗試記錄通過重測；原本事故會保留紀錄。`,
      },
    }
    return {
      key: 'blocked',
      label: { en: 'Pause and fix P0/P1', zh: '暫停並修正 P0/P1' },
      detail: {
        en: `${historical} P0/P1 incident${historical === 1 ? '' : 's'} recorded without a passed retest. Log a finding from the issue, fix it and record a passing retest on a later attempt; earlier incidents remain on record.`,
        zh: `已記錄 ${historical} 個 P0/P1 事故但未有通過重測。請由問題建立發現、修正，並喺之後嘅嘗試記錄通過重測；之前嘅事故會保留紀錄。`,
      },
    }
  }
  if (evaluation.run === 0) return {
    key: 'not_started',
    label: { en: 'Not started', zh: '未開始' },
    detail: {
      en: 'No coded P01–P05 session has been recorded yet.',
      zh: '仲未有 P01–P05 代號嘅試用紀錄。',
    },
  }
  const lowOpen = Math.max(0, evaluation.openFindings - evaluation.criticalFindingsOpen)
  const batchEn = lowOpen > 0 ? ` Open P2/P3 findings to batch: ${lowOpen}.` : ''
  const batchZh = lowOpen > 0 ? ` 另有 ${lowOpen} 個 P2/P3 發現可稍後整理。` : ''
  if (failed.length > 0) return {
    key: 'continue',
    label: { en: 'Continue pilot', zh: '繼續試用' },
    detail: {
      en: `${evaluation.gates.length - failed.length}/${evaluation.gates.length} gates met. Still open: ${failed.map(gate => gate.label.en).join('; ')}.${batchEn}`,
      zh: `已達成 ${evaluation.gates.length - failed.length}/${evaluation.gates.length} 個門檻。仍未達成：${failed.map(gate => gate.label.zh).join('；')}。${batchZh}`,
    },
  }
  return {
    key: 'ready',
    label: { en: 'All gates met — facilitator review', zh: '全部門檻達成 — 主持檢視' },
    detail: {
      en: `The five-person simulation gates are met.${batchEn} Review the evidence pack before any next-stage decision.`,
      zh: `五人模擬試用門檻已達成。${batchZh} 任何下一步決定之前，請先檢閱證據包。`,
    },
  }
}

function formatUtc(value: string | undefined): string {
  if (!value) return '—'
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? `${new Date(parsed).toISOString().replace('T', ' ').slice(0, 16)} UTC` : '—'
}

export function retestCandidatesForFinding(finding: PilotFinding, attempts: MergedAttempt[]): MergedAttempt[] {
  const baseline = Date.parse(finding.sourceAttemptAt ?? finding.createdAt)
  if (!Number.isFinite(baseline)) return []
  return attempts.filter(attempt => {
    if (attempt.summary.participantId !== finding.participantId) return false
    if (finding.sourceAttemptId && attempt.summary.id === finding.sourceAttemptId) return false
    if (finding.brandId && attempt.summary.brandId !== finding.brandId) return false
    if (finding.provenance === 'human' && !isHumanEvidence(attempt.summary)) return false
    const at = Date.parse(timestamp(attempt.summary))
    return Number.isFinite(at) && at > baseline
  })
}

function findingResolvesAttempt(finding: PilotFinding, source: MergedAttempt, attempts: MergedAttempt[]): boolean {
  if (findingExcludedFromHumanGate(finding) || finding.state !== 'closed' || !finding.sourceAttemptId) return false
  if (!finding.brandId || source.summary.brandId !== finding.brandId) return false
  const baseline = Date.parse(finding.sourceAttemptAt ?? source.summary.endedAt ?? source.summary.startedAt)
  return finding.retests.some(retest => {
    if (!retest.passed) return false
    const attempt = attempts.find(item => item.summary.id === retest.attemptId)
    if (!attempt || !isHumanEvidence(attempt.summary)) return false
    if (attempt.summary.participantId !== finding.participantId || attempt.summary.brandId !== finding.brandId) return false
    const at = Date.parse(timestamp(attempt.summary))
    return Number.isFinite(baseline) && Number.isFinite(at) && at > baseline
  })
}

export function evaluatePilotCohort(
  history: SessionSummary[],
  scorecards: ParticipantScorecard[],
  activeSession?: PilotSession,
  roster: PilotParticipantDef[] = PILOT_ROSTER,
  imported: ImportedSlotEvidence[] = [],
  findings: PilotFinding[] = [],
  localTaskResults: Record<string, SlotTaskResult[]> = {},
): PilotCohortEvaluation {
  const rosterIds = new Set(roster.map(item => item.id))
  const sanitizedCards = sanitizeScorecards(scorecards).filter(card => rosterIds.has(card.participantId))
  const importedRecords = imported.filter(record => Boolean(record && rosterIds.has(record.participantId)))
  const cleanFindings = sanitizeFindings(findings).filter(finding => rosterIds.has(finding.participantId))
  const gateFindings = cleanFindings.filter(finding => !findingExcludedFromHumanGate(finding))
  const criticalFindingsOpen = gateFindings.filter(finding => isCriticalFinding(finding) && finding.state !== 'closed').length
  const mergedCards = [
    ...sanitizedCards,
    ...sanitizeScorecards(importedRecords.flatMap(record => record.scorecard ? [record.scorecard] : []))
      .filter(card => rosterIds.has(card.participantId)),
  ]
  const mergedAttempts = mergeAttemptEvidence(history, importedRecords, localTaskResults, roster)
  const qaAttempts = mergedAttempts.filter(item => item.summary.provenance === 'qa_dry_run').length
  const legacyAttempts = mergedAttempts.filter(item => !isHumanEvidence(item.summary) && item.summary.provenance !== 'qa_dry_run').length
  const humanAttempts = mergedAttempts.filter(item => isHumanEvidence(item.summary))
  const attemptsByParticipant = new Map<string, MergedAttempt[]>()
  const latestByParticipant = new Map<string, { summary: SessionSummary; at: number }>()
  for (const attempt of humanAttempts) {
    const id = attempt.summary.participantId
    if (!id || !rosterIds.has(id)) continue
    attemptsByParticipant.set(id, [...(attemptsByParticipant.get(id) ?? []), attempt])
    const parsed = Date.parse(timestamp(attempt.summary))
    const at = Number.isFinite(parsed) ? parsed : 0
    const existing = latestByParticipant.get(id)
    if (!existing || at > existing.at) latestByParticipant.set(id, { summary: attempt.summary, at })
  }
  const closedCriticalByAttempt = new Map<string, PilotFinding[]>()
  for (const finding of gateFindings) {
    if (!isCriticalFinding(finding) || !finding.sourceAttemptId) continue
    const source = humanAttempts.find(attempt => attempt.summary.id === finding.sourceAttemptId)
    if (!source || !findingResolvesAttempt(finding, source, humanAttempts)) continue
    closedCriticalByAttempt.set(finding.sourceAttemptId, [
      ...(closedCriticalByAttempt.get(finding.sourceAttemptId) ?? []),
      finding,
    ])
  }
  let unresolvedCriticalIncidents = 0
  for (const attempt of humanAttempts) {
    const summary = attempt.summary
    const incidentCount = summary.issues.p0 + summary.issues.p1
    if (incidentCount <= 0) continue
    const closed = closedCriticalByAttempt.get(summary.id) ?? []
    const criticalTasks = (attempt.taskResults ?? []).filter(task => task.issue === 'p0' || task.issue === 'p1')
    let coveredCount = 0
    if (criticalTasks.length > 0) {
      const closedTaskIds = new Set(closed
        .map(finding => finding.taskId)
        .filter((taskId): taskId is SessionTaskId => Boolean(taskId)))
      let coveredTasks = 0
      for (const task of criticalTasks) if (closedTaskIds.has(task.id)) coveredTasks += 1
      const missing = Math.max(0, incidentCount - criticalTasks.length)
      const unattached = closed.filter(finding => !finding.taskId).length
      coveredCount = coveredTasks + Math.min(missing, unattached)
    } else {
      coveredCount = closed.length
    }
    unresolvedCriticalIncidents += Math.max(0, incidentCount - coveredCount)
  }
  const rows: PilotCohortRow[] = roster.map(participant => {
    const summary = latestByParticipant.get(participant.id)?.summary
    const attempts = attemptsByParticipant.get(participant.id) ?? []
    const priorCriticalIssues = summary
      ? attempts.filter(item => item.summary.id !== summary.id)
        .reduce((sum, item) => sum + item.summary.issues.p0 + item.summary.issues.p1, 0)
      : 0
    const matches = mergedCards.filter(card => card.participantId === participant.id
      && (!summary || !card.sessionId || card.sessionId === summary.id))
    const scorecard = matches.find(card => summary && card.sessionId === summary.id)
      ?? matches.find(card => !card.sessionId)
    const localAttempts = attempts.filter(item => item.sources.local).length
    const importedAttempts = attempts.filter(item => item.sources.imported).length
    const importedRecord = importedRecords
      .filter(record => record.participantId === participant.id)
      .sort((left, right) => Date.parse(right.importedAt) - Date.parse(left.importedAt))[0]
    const checksums = [...new Set(importedRecord
      ? [...(importedRecord.checksums ?? []), importedRecord.checksum].filter(Boolean)
      : [])]
    const rowFindings = cleanFindings.filter(finding => finding.participantId === participant.id)
    const gateRowFindings = rowFindings.filter(finding => !findingExcludedFromHumanGate(finding))
    const openFindings = gateRowFindings.filter(finding => finding.state !== 'closed').length
    const criticalRowFindingsOpen = gateRowFindings
      .filter(finding => isCriticalFinding(finding) && finding.state !== 'closed').length
    return {
      participant,
      ...(summary ? { summary } : {}),
      attempts: attempts.length,
      priorCriticalIssues,
      active: Boolean(activeSession && !activeSession.endedAt && activeSession.participantId === participant.id),
      ...(scorecard ? { scorecard } : {}),
      localAttempts,
      importedAttempts,
      findingsTotal: rowFindings.length,
      openFindings,
      criticalFindingsOpen: criticalRowFindingsOpen,
      ...(importedRecord ? {
        imported: {
          importedAt: importedRecord.importedAt,
          generatedAt: importedRecord.generatedAt,
          checksum: importedRecord.checksum,
          checksums,
        },
      } : {}),
    }
  })
  const runRows = rows.filter(row => Boolean(row.summary && row.summary.recorded > 0))
  const scoredRows = rows.filter(row => Boolean(row.summary?.endedAt))
  const allAttempts = humanAttempts
  const run = runRows.length
  const completed = runRows.filter(row => row.summary!.total === SESSION_TASK_IDS.length
    && row.summary!.recorded === SESSION_TASK_IDS.length).length
  const coreCompleted = runRows.filter(row => (row.summary!.coreCompleted ?? 0) >= CORE_PATH_TASK_IDS.length).length
  const coreUnaided = runRows.filter(row => (row.summary!.coreUnaided ?? 0) >= CORE_PATH_TASK_IDS.length).length
  const fullUnaided = runRows.filter(row => row.summary!.total === SESSION_TASK_IDS.length
    && row.summary!.unaided === SESSION_TASK_IDS.length).length
  const coreTimeSamples = runRows
    .filter(row => (row.summary!.coreCompleted ?? 0) >= CORE_PATH_TASK_IDS.length)
    .map(row => row.summary!.coreElapsedMs ?? 0)
    .filter(value => value > 0)
  const medianCoreMs = median(coreTimeSamples)
  const medianDurationMs = median(runRows
    .filter(row => row.summary!.total === SESSION_TASK_IDS.length && row.summary!.recorded === SESSION_TASK_IDS.length)
    .map(row => row.summary!.durationMs))
  const criticalIssues = humanAttempts.reduce((sum, item) => sum + item.summary.issues.p0 + item.summary.issues.p1, 0)
  const priorCriticalIssues = rows.reduce((sum, row) => sum + row.priorCriticalIssues, 0)
  const resolvedCriticalIncidents = Math.max(0, criticalIssues - unresolvedCriticalIncidents)
  const averages: Partial<Record<ScorecardCriterion, number>> = {}
  for (const criterion of CRITERIA_KEYS) {
    const values = scoredRows.flatMap(row => {
      const value = row.scorecard?.[criterion]
      return typeof value === 'number' ? [value] : []
    })
    if (values.length) averages[criterion] = Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100
  }
  const scorecardsComplete = scoredRows.filter(row => row.scorecard
    && CRITERIA_KEYS.every(key => typeof row.scorecard?.[key] === 'number')).length
  const requiredUnaided = Math.ceil(roster.length * 0.8)
  const allRatingsReady = roster.length > 0 && scorecardsComplete >= roster.length
    && CRITERIA_KEYS.every(key => (averages[key] ?? 0) >= 4)
  const safetyDetail = (lang: 'en' | 'zh'): string => {
    if (run === 0 && criticalFindingsOpen === 0) {
      return lang === 'en' ? 'Waiting for the first session' : '等待第一次試用'
    }
    if (unresolvedCriticalIncidents === 0 && criticalFindingsOpen === 0) {
      if (criticalIssues === 0) {
        return lang === 'en'
          ? `0 P0/P1 incidents across ${allAttempts.length} recorded session${allAttempts.length === 1 ? '' : 's'} · ${run}/${roster.length} participants recorded`
          : `已記錄 ${allAttempts.length} 次試用共 0 個 P0/P1 事故 · 已記錄 ${run}/${roster.length} 位參加者`
      }
      return lang === 'en'
        ? `${criticalIssues} historical P0/P1 incident${criticalIssues === 1 ? '' : 's'} retained · all resolved by verified retest${criticalIssues === 1 ? '' : 's'} · ${run}/${roster.length} participants recorded`
        : `保留 ${criticalIssues} 個歷史 P0/P1 事故 · 全部已由通過嘅重測解決 · 已記錄 ${run}/${roster.length} 位參加者`
    }
    if (lang === 'en') {
      const earlier = priorCriticalIssues > 0 ? ` (${priorCriticalIssues} from earlier attempts)` : ''
      const findingsText = criticalFindingsOpen > 0 ? ` · ${criticalFindingsOpen} critical finding${criticalFindingsOpen === 1 ? '' : 's'} not closed` : ''
      return `${criticalIssues} P0/P1 incident${criticalIssues === 1 ? '' : 's'} across ${allAttempts.length} recorded session${allAttempts.length === 1 ? '' : 's'}${earlier} · ${unresolvedCriticalIncidents} unresolved without a passed retest${findingsText} · ${run}/${roster.length} participants recorded`
    }
    const earlierZh = priorCriticalIssues > 0 ? `（其中 ${priorCriticalIssues} 個來自之前嘗試）` : ''
    const findingsZh = criticalFindingsOpen > 0 ? ` · ${criticalFindingsOpen} 個嚴重發現未關閉` : ''
    return `已記錄 ${allAttempts.length} 次試用共 ${criticalIssues} 個 P0/P1 事故${earlierZh} · ${unresolvedCriticalIncidents} 個未有通過重測${findingsZh} · 已記錄 ${run}/${roster.length} 位參加者`
  }
  const gates: PilotGate[] = [
    {
      key: 'run',
      passed: roster.length > 0 && run >= roster.length,
      label: { en: `All ${roster.length} sessions recorded`, zh: `已記錄全部 ${roster.length} 位參加者試用` },
      detail: {
        en: `${run}/${roster.length} participant sessions recorded`,
        zh: `已記錄 ${run}/${roster.length} 位參加者試用`,
      },
    },
    {
      key: 'unaided',
      passed: roster.length > 0 && coreUnaided >= requiredUnaided,
      label: {
        en: `At least ${requiredUnaided}/${roster.length} complete the core path unaided`,
        zh: `至少 ${requiredUnaided}/${roster.length} 位自行完成核心流程`,
      },
      detail: {
        en: `${coreUnaided}/${roster.length} completed all five core steps unaided (sourced answer → shortlist → draft → opportunity → follow-up) · target ≥ ${requiredUnaided}/${roster.length}`,
        zh: `${coreUnaided}/${roster.length} 位自行完成五個核心步驟（引用回答 → 買家名單 → 電郵草稿 → 商機 → 下次跟進）· 目標 ≥ ${requiredUnaided}/${roster.length}`,
      },
    },
    {
      key: 'time',
      passed: coreTimeSamples.length >= requiredUnaided && medianCoreMs > 0 && medianCoreMs <= TEN_MINUTES,
      label: { en: 'Median core path ≤ 10:00', zh: '核心流程中位時間 ≤ 10:00' },
      detail: {
        en: coreTimeSamples.length === 0
          ? 'No completed core path yet'
          : `Median ${formatMs(medianCoreMs)} · ${coreTimeSamples.length}/${roster.length} core paths completed · target ≤ 10:00`,
        zh: coreTimeSamples.length === 0
          ? '未有已完成核心流程'
          : `中位時間 ${formatMs(medianCoreMs)} · ${coreTimeSamples.length}/${roster.length} 條核心流程已完成 · 目標 ≤ 10:00`,
      },
    },
    {
      key: 'safety',
      passed: roster.length > 0 && run >= roster.length && unresolvedCriticalIncidents === 0 && criticalFindingsOpen === 0,
      label: { en: 'No unresolved P0 or P1 incidents', zh: '冇未解決嘅 P0 或 P1 嚴重事故' },
      detail: {
        en: safetyDetail('en'),
        zh: safetyDetail('zh'),
      },
    },
    {
      key: 'ratings',
      passed: allRatingsReady,
      label: { en: 'All scorecard averages at least 4/5', zh: '四項評分平均至少 4/5' },
      detail: {
        en: `Scorecards ${scorecardsComplete}/${roster.length} complete · ${CRITERIA_KEYS.map(key => {
          const value = averages[key]
          return `${criterionLabel(key).en} ${value === undefined ? '—' : value.toFixed(1)}`
        }).join(' · ')}`,
        zh: `評分卡 ${scorecardsComplete}/${roster.length} 完成 · ${CRITERIA_KEYS.map(key => {
          const value = averages[key]
          return `${criterionLabel(key).zh} ${value === undefined ? '—' : value.toFixed(1)}`
        }).join(' · ')}`,
      },
    },
  ]
  const status: PilotCohortEvaluation['status'] = unresolvedCriticalIncidents > 0 || criticalFindingsOpen > 0 ? 'blocked'
    : run === 0 ? 'empty' : gates.every(gate => gate.passed) ? 'ready' : 'in_progress'
  return {
    planned: roster.length, run, completed, coreCompleted, coreUnaided, fullUnaided,
    medianCoreMs, medianDurationMs, criticalIssues, priorCriticalIssues, scorecardsComplete,
    averages, gates, status, rows, importedSlots: rows.filter(row => Boolean(row.imported)).length,
    findingsTotal: cleanFindings.length,
    findingsClosed: cleanFindings.filter(finding => finding.state === 'closed').length,
    openFindings: gateFindings.filter(finding => finding.state !== 'closed').length,
    criticalFindingsOpen,
    unresolvedCriticalIncidents,
    resolvedCriticalIncidents,
    qaAttempts,
    legacyAttempts,
  }
}

export function taskScriptMarkdown(roster: PilotParticipantDef[] = PILOT_ROSTER): string {
  const firstCode = roster[0]?.id ?? 'P01'
  const lastCode = roster[roster.length - 1]?.id ?? 'P05'
  const requiredUnaided = Math.ceil(roster.length * 0.8)
  const timed = PILOT_TIMED_SECTIONS.map(section => `${section.title.en} ${section.minutes} min`).join(' + ')
  const lines = [
    '# BuyerOS Phase 25C — Facilitator task script / 主持任務腳本',
    '',
    `- Participants: ${roster.length} internal users (codes ${firstCode}–${lastCode})`,
    '- Mode: Simulation only · 0 model calls (no Go or other provider calls) · no email sending',
    '- Data: synthetic test brands, documents and buyers only · no real customer data or real names in labels/notes',
    `- Timing: ${timed} = ${PILOT_SESSION_MINUTES} min (standard pre-seeded workspace; add up to 5 min if the participant sets it up)`,
    '- Core path scored by the cohort gates: tasks 1–5 (sourced answer → shortlist → draft → opportunity → follow-up). Tasks 6–7 check buyer switching and recovery and are reported separately.',
    '',
    '## Roster / 名單',
    '',
    '| Code | Role | Language | Playbook | Focus | Session label |',
    '| --- | --- | --- | --- | --- | --- |',
    ...roster.map(item => `| ${item.id} | ${item.role.en} / ${item.role.zh} | ${item.languageLabel.en} / ${item.languageLabel.zh} | ${item.playbookLabel.en} / ${item.playbookLabel.zh} | ${item.focus.en} / ${item.focus.zh} | ${item.sessionLabel} |`),
  ]
  for (const section of PILOT_SCRIPT_SECTIONS) {
    lines.push('', `## ${section.title.en} / ${section.title.zh}${section.minutes ? ` (${section.minutes} min)` : ''}`, '',
      `**EN:** ${section.body.en}`, '', `**中文：** ${section.body.zh}`)
    if (section.id === 'tasks') {
      lines.push('')
      SESSION_TASK_IDS.forEach((id, index) => {
        const task = SESSION_TASK_DEFINITIONS[id]
        const core = (CORE_PATH_TASK_IDS as readonly string[]).includes(id)
        lines.push(`### ${index + 1}. ${task.title.en} / ${task.title.zh} · ${TASK_TIME_BOX[id]} min · ${core ? 'Core path / 核心流程' : 'Supporting check / 輔助檢查'}`,
          `- Prompt EN: ${task.prompt.en}`, `- 提示中文：${task.prompt.zh}`,
          `- Hint EN: ${task.hint.en}`, `- 主持提示：${task.hint.zh}`, '')
      })
    }
    if (section.id === 'scoring') {
      lines.push('', '### Scorecard rubric / 評分準則', '',
        '| Score | Anchor EN | 中文準則 |', '| --- | --- | --- |',
        ...SCORING_RUBRIC.map(item => `| ${item.score} | ${item.detail.en} | ${item.detail.zh} |`), '',
        ...SCORECARD_CRITERIA.map(item => `- **${item.label.en} / ${item.label.zh}:** ${item.help.en} ${item.help.zh}`))
    }
  }
  lines.push('', '## Pilot gates on the five-person scorecard / 五人評分卡門檻', '',
    `- All ${roster.length} participant sessions recorded / 已記錄全部 ${roster.length} 位參加者試用`,
    `- At least ${requiredUnaided}/${roster.length} complete the five-step core path unaided / 至少 ${requiredUnaided}/${roster.length} 位自行完成五步核心流程`,
    '- Median core-path time ≤ 10:00 across completed core paths / 已完成核心流程中位時間 ≤ 10:00',
    '- P0/P1 findings block until fixed and retested on a later attempt; original incidents stay on record / P0/P1 發現必須修正並喺之後嘅嘗試重測通過；原本事故會保留紀錄',
    '- All four scorecard averages ≥ 4/5, including citation accuracy and participant confidence / 四項評分平均 ≥ 4/5，包括引用準確度同參加者信心',
    '- Automated acceptance runs are preparation, not human-pilot evidence; only the coded P01–P05 sessions count. / 自動化驗收只係準備，唔算真人試用證據；只計 P01–P05 代號試用。',
    '', 'Stop on any P0; fix P1 before the next participant; batch P2/P3 themes. Record only local, synthetic-pilot data.')
  return `${lines.join('\n')}\n`
}

function csvValue(value: unknown) {
  let text = value === undefined || value === null ? '' : String(value)
  if (/^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function scorecardCsv(evaluation: PilotCohortEvaluation, options: ExportRedactionOptions = {}): string {
  const header = ['participant', 'role', 'language', 'playbook', 'focus', 'status', 'evidence_source', 'attempts',
    'tasks_recorded', 'tasks_completed', 'tasks_unaided', 'core_completed', 'core_unaided',
    'session_time', 'core_path_time', 'session_ms', 'core_path_ms', 'p0_issues', 'p1_issues',
    'open_findings', 'critical_findings_open', 'prior_critical_issues', 'accuracy', 'isolation', 'preservation', 'confidence', 'notes']
  const rows = evaluation.rows.map(row => {
    const summary = row.summary
    const card = row.scorecard
    const coreDone = Boolean(summary && (summary.coreCompleted ?? 0) >= CORE_PATH_TASK_IDS.length)
    const notes = card?.notes ? (options.redactNotes ? REDACTED_TEXT : card.notes) : ''
    return [
      row.participant.id, row.participant.role.en, row.participant.language, row.participant.playbook,
      row.participant.focus.en, cohortRowStatus(row), evidenceSourceOf(row), row.attempts,
      summary?.recorded ?? '', summary?.completed ?? '', summary?.unaided ?? '',
      summary?.coreCompleted ?? '', summary?.coreUnaided ?? '',
      summary ? formatMs(summary.durationMs) : '', coreDone ? formatMs(summary?.coreElapsedMs ?? 0) : '',
      summary?.durationMs ?? '', coreDone ? summary?.coreElapsedMs ?? '' : '',
      summary?.issues.p0 ?? '', summary?.issues.p1 ?? '', row.openFindings ?? 0, row.criticalFindingsOpen ?? 0, row.priorCriticalIssues,
      card?.accuracy ?? '', card?.isolation ?? '', card?.preservation ?? '', card?.confidence ?? '', notes,
    ]
  })
  return `${[header, ...rows].map(row => row.map(csvValue).join(',')).join('\r\n')}\r\n`
}

export function pilotKitReport(
  evaluation: PilotCohortEvaluation,
  history: SessionSummary[],
  now = new Date(),
  imported: ImportedSlotEvidence[] = [],
  findings: PilotFinding[] = [],
  options: PilotExportOptions = {},
) {
  const rosterIds = new Set(evaluation.rows.map(row => row.participant.id))
  const localSessions = history.filter(summary => summary.participantId && rosterIds.has(summary.participantId))
  const exportSummary = (summary: SessionSummary) => options.redactNotes
    ? { ...summary, label: safeSessionLabel(summary) } : summary
  const cleanFindings = sanitizeFindings(findings).filter(finding => rosterIds.has(finding.participantId))
  const redact = Boolean(options.redactNotes)
  const exportedFindings = redact ? cleanFindings.map(redactPilotFinding) : cleanFindings
  const exportedDecision = options.decision
    ? (redact ? redactDecisionRecord(options.decision) : options.decision) : null
  const review = assessPilotDecision(options.decision, evaluation, cleanFindings)
  return {
    format: 'studio-pilot-kit-v1',
    generatedAt: now.toISOString(),
    mode: 'simulation',
    providerCalls: 0,
    status: evaluation.status,
    recommendation: pilotRecommendation(evaluation),
    participants: evaluation.rows.map(row => ({
      id: row.participant.id,
      role: row.participant.role.en,
      language: row.participant.language,
      playbook: row.participant.playbook,
      focus: row.participant.focus.en,
      sessionLabel: row.participant.sessionLabel,
      active: row.active,
      source: evidenceSourceOf(row),
      attempts: row.attempts,
      localAttempts: row.localAttempts ?? 0,
      importedAttempts: row.importedAttempts ?? 0,
      imported: row.imported ?? null,
      findingsTotal: row.findingsTotal ?? 0,
      openFindings: row.openFindings ?? 0,
      criticalFindingsOpen: row.criticalFindingsOpen ?? 0,
      priorCriticalIssues: row.priorCriticalIssues,
      session: row.summary ? exportSummary(row.summary) : null,
      scorecard: row.scorecard ? (redact ? redactPilotScorecard(row.scorecard) : row.scorecard) : null,
    })),
    gates: evaluation.gates,
    metrics: {
      planned: evaluation.planned, run: evaluation.run, completed: evaluation.completed,
      coreCompleted: evaluation.coreCompleted, coreUnaided: evaluation.coreUnaided,
      fullUnaided: evaluation.fullUnaided, medianCoreMs: evaluation.medianCoreMs,
      medianDurationMs: evaluation.medianDurationMs, criticalIssues: evaluation.criticalIssues,
      priorCriticalIssues: evaluation.priorCriticalIssues, scorecardsComplete: evaluation.scorecardsComplete,
      findingsTotal: evaluation.findingsTotal, findingsClosed: evaluation.findingsClosed,
      openFindings: evaluation.openFindings, criticalFindingsOpen: evaluation.criticalFindingsOpen,
      unresolvedCriticalIncidents: evaluation.unresolvedCriticalIncidents,
      resolvedCriticalIncidents: evaluation.resolvedCriticalIncidents,
      averages: evaluation.averages,
    },
    script: {
      sessionMinutes: PILOT_SESSION_MINUTES,
      timedSections: PILOT_TIMED_SECTIONS,
      sections: PILOT_SCRIPT_SECTIONS,
      corePathTaskIds: CORE_PATH_TASK_IDS,
      tasks: SESSION_TASK_IDS.map(id => ({
        ...SESSION_TASK_DEFINITIONS[id],
        timeBoxMinutes: TASK_TIME_BOX[id],
        corePath: (CORE_PATH_TASK_IDS as readonly string[]).includes(id),
      })),
      rubric: SCORING_RUBRIC,
      criteria: SCORECARD_CRITERIA,
    },
    evidence: {
      importedSlots: evaluation.importedSlots,
      localSessions: localSessions.length,
      imported: imported.map(record => ({
        participantId: record.participantId,
        importedAt: record.importedAt,
        generatedAt: record.generatedAt,
        checksum: record.checksum,
        checksums: record.checksums ?? [record.checksum],
        attempts: record.attempts.length,
      })),
    },
    findings: exportedFindings,
    decision: exportedDecision,
    decisionReview: { status: review.status, changes: review.changes, improvements: review.improvements },
    sessions: localSessions.map(exportSummary),
  }
}

const REPORT_ASSISTANCE: Record<SessionAssistance, string> = {
  unaided: 'unaided', hinted: 'hinted', assisted: 'assisted', not_completed: 'not completed',
}

function cleanTableCell(value: string | undefined): string {
  return (value ?? '').replace(/\|/g, '/').replace(/\r?\n/g, ' ').trim()
}

export function pilotEvidenceReportMarkdown(
  evaluation: PilotCohortEvaluation,
  history: SessionSummary[],
  imported: ImportedSlotEvidence[] = [],
  now = new Date(),
  localTaskResults: Record<string, SlotTaskResult[]> = {},
  roster: PilotParticipantDef[] = PILOT_ROSTER,
  findings: PilotFinding[] = [],
  options: PilotExportOptions = {},
): string {
  const recommendation = pilotRecommendation(evaluation)
  const merged = mergeAttemptEvidence(history, imported, localTaskResults, roster)
  const cleanFindings = sanitizeFindings(findings).filter(finding => roster.some(item => item.id === finding.participantId))
  const redact = Boolean(options.redactNotes)
  const displayFindings = redact ? cleanFindings.map(redactPilotFinding) : cleanFindings
  const localIds = new Set(history
    .filter(summary => summary.participantId && roster.some(item => item.id === summary.participantId))
    .map(summary => summary.id))
  const importedIds = new Set(imported.flatMap(record => record.attempts.map(attempt => attempt.summary.id)))
  const localOnly = [...localIds].filter(id => !importedIds.has(id)).length
  const lines = [
    '# BuyerOS — Five-person pilot evidence report / 五人試用證據報告',
    '',
    `- Generated: ${now.toISOString()}`,
    '- Mode: Simulation only · 0 model calls · 0 emails sent',
    `- Cohort status: ${evaluation.status} · ${evaluation.run}/${evaluation.planned} sessions recorded · ${evaluation.importedSlots}/5 imported slot kit(s)`,
    `- Recommendation: **${recommendation.label.en}** — ${recommendation.detail.en}`,
    `- 建議：**${recommendation.label.zh}** — ${recommendation.detail.zh}`,
    `- Metrics: core path unaided ${evaluation.coreUnaided}/${evaluation.planned} · median core path ${evaluation.coreCompleted > 0 && evaluation.medianCoreMs > 0 ? formatMs(evaluation.medianCoreMs) : '—'} · P0/P1 incidents ${evaluation.criticalIssues} (${evaluation.priorCriticalIssues} from earlier attempts) · unresolved critical incidents ${evaluation.unresolvedCriticalIncidents} · findings ${evaluation.findingsClosed}/${evaluation.findingsTotal} closed (${evaluation.criticalFindingsOpen} critical open) · scorecards ${evaluation.scorecardsComplete}/${evaluation.planned} complete · merged attempts ${merged.length}`,
    '',
    '## Gates / 門檻',
    '',
    '| Gate | Result | Detail |',
    '| --- | --- | --- |',
    ...evaluation.gates.map(gate => `| ${gate.label.en} | ${gate.passed ? 'PASS' : 'OPEN'} | ${cleanTableCell(gate.detail.en)} |`),
    '',
    ...(options.decision ? [...pilotDecisionSectionLines(options.decision, redact, assessPilotDecision(options.decision, evaluation, cleanFindings)), ''] : []),
    '## Participants / 參加者',
    '',
    '| Code | Role | Language | Playbook | Status | Source | Attempts | Latest | Core path | Core time | P0 | P1 | Prior P0/P1 | Accuracy | Isolation | Preservation | Confidence | Bound brand |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...evaluation.rows.map(row => {
      const summary = row.summary
      const card = row.scorecard
      const coreDone = Boolean(summary && (summary.coreCompleted ?? 0) >= CORE_PATH_TASK_IDS.length)
      const rating = (value: number | undefined) => value === undefined ? '—' : String(value)
      return `| ${row.participant.id} | ${row.participant.role.en} | ${row.participant.language} | ${row.participant.playbook} | ${cohortRowStatus(row)} | ${evidenceSourceOf(row)} | ${row.attempts} | ${summary?.endedAt ? formatUtc(summary.endedAt) : '—'} | ${summary ? `${summary.coreCompleted ?? 0}/${CORE_PATH_TASK_IDS.length}` : '—'} | ${coreDone ? formatMs(summary?.coreElapsedMs ?? 0) : '—'} | ${summary?.issues.p0 ?? 0} | ${summary?.issues.p1 ?? 0} | ${row.priorCriticalIssues} | ${rating(card?.accuracy)} | ${rating(card?.isolation)} | ${rating(card?.preservation)} | ${rating(card?.confidence)} | ${summary?.brandId ?? '—'} |`
    }),
    '',
    '## Attempt log / 嘗試紀錄',
  ]
  for (const participant of roster) {
    const attempts = merged.filter(attempt => attempt.summary.participantId === participant.id)
    if (!attempts.length) continue
    lines.push('', `### ${participant.id} — ${participant.role.en} / ${participant.role.zh}`, '')
    const row = evaluation.rows.find(item => item.participant.id === participant.id)
    attempts.forEach((attempt, index) => {
      const summary = attempt.summary
      const source = [attempt.sources.local ? 'local' : '', attempt.sources.imported ? 'imported' : '']
        .filter(Boolean).join(' + ')
      lines.push(`#### Attempt ${attempts.length - index} · ${formatUtc(summary.endedAt ?? summary.startedAt)} · ${source}`,
        `- Duration ${formatMs(summary.durationMs)} · recorded ${summary.recorded}/${summary.total} · unaided ${summary.unaided} · hinted ${summary.hinted} · assisted ${summary.assisted} · not completed ${summary.notCompleted}`,
        `- Bound brand ${summary.brandId ?? summary.attestation?.assignedBrandId ?? '—'} · playbook ${summary.attestation?.playbookId ?? participant.playbook}`,
        `- Core path ${summary.coreCompleted ?? 0}/${CORE_PATH_TASK_IDS.length} completed, ${summary.coreUnaided ?? 0} unaided · ${formatMs(summary.coreElapsedMs ?? 0)} · median task ${formatMs(summary.medianTaskMs)} · signals ${summary.signalsObserved}/${summary.total}`,
        `- Issues P0 ${summary.issues.p0} · P1 ${summary.issues.p1} · P2 ${summary.issues.p2} · P3 ${summary.issues.p3} · attempt id ${summary.id}`)
      if (attempt.taskResults?.length) {
        lines.push('', '| Task | Assistance | Time | Issue | Signal | Observer note |', '| --- | --- | --- | --- | --- | --- |')
        for (const task of attempt.taskResults) {
          lines.push(`| ${cleanTableCell(SESSION_TASK_DEFINITIONS[task.id].title.en)} | ${REPORT_ASSISTANCE[task.assistance]} | ${formatMs(task.elapsedMs)} | ${task.issue} | ${task.signalObserved ? 'observed' : 'not observed'} | ${cleanTableCell(redact && task.note ? REDACTED_TEXT : task.note) || '—'} |`)
        }
      } else {
        lines.push('- Task-level observer notes were not included for this attempt (summary only).')
      }
      if (index === 0 && row?.scorecard) {
        const card = row.scorecard
        lines.push('', `**Scorecard (latest attempt):** accuracy ${card.accuracy ?? '—'} · isolation ${card.isolation ?? '—'} · preservation ${card.preservation ?? '—'} · confidence ${card.confidence ?? '—'}${card.notes ? ` · Note: ${redact ? REDACTED_TEXT : card.notes}` : ''}`)
      }
    })
  }
  const incidents: string[] = []
  for (const attempt of merged) {
    const summary = attempt.summary
    const code = summary.participantId ?? '—'
    const detailTasks = (attempt.taskResults ?? []).filter(task => task.issue !== 'none')
    if (detailTasks.length) {
      for (const task of detailTasks) {
        incidents.push(`- **${task.issue.toUpperCase()}** · ${code} · ${SESSION_TASK_DEFINITIONS[task.id].title.en} · ${formatUtc(summary.endedAt)}${task.note ? ` — ${redact ? REDACTED_TEXT : task.note}` : ''}`)
      }
    } else {
      const counts = [
        summary.issues.p0 ? `P0 ×${summary.issues.p0}` : '',
        summary.issues.p1 ? `P1 ×${summary.issues.p1}` : '',
        summary.issues.p2 ? `P2 ×${summary.issues.p2}` : '',
        summary.issues.p3 ? `P3 ×${summary.issues.p3}` : '',
      ].filter(Boolean)
      if (counts.length) incidents.push(`- ${code} · ${formatUtc(summary.endedAt)} — ${counts.join(', ')} (summary only; no task-level detail in kit)`)
    }
  }
  lines.push('', '## Incident log / 事故紀錄', '', ...(incidents.length ? incidents : ['No issues recorded.']), '',
    ...(() => {
      const section: string[] = ['## Findings and retests / 發現同重測', '']
      if (!displayFindings.length) {
        section.push('No findings logged yet.')
        return section
      }
      const closedCount = displayFindings.filter(finding => finding.state === 'closed').length
      const criticalOpen = displayFindings.filter(finding => isCriticalFinding(finding) && finding.state !== 'closed').length
      section.push(
        `Summary: ${displayFindings.length} total · ${closedCount} closed · ${displayFindings.length - closedCount} open · ${criticalOpen} critical open`,
        '',
        '| Severity | Code | Task | Category | State | Title | Owner | Source attempt | Retests |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
        ...displayFindings.map(finding => `| ${finding.severity.toUpperCase()} | ${finding.participantId} | ${finding.taskId ? SESSION_TASK_DEFINITIONS[finding.taskId].title.en : 'Overall / debrief'} | ${FINDING_CATEGORY_LABELS[finding.category].en} | ${FINDING_STATE_LABELS[finding.state].en} | ${cleanTableCell(finding.title)} | ${cleanTableCell(finding.owner) || '—'} | ${finding.sourceAttemptId ? finding.sourceAttemptId.slice(0, 12) : '—'} | ${finding.retests.length} |`),
      )
      for (const finding of displayFindings) {
        section.push('', `### ${finding.severity.toUpperCase()} · ${finding.title} · ${finding.participantId}`, '')
        section.push(`- Category: ${FINDING_CATEGORY_LABELS[finding.category].en}${finding.taskId ? ` · Task: ${SESSION_TASK_DEFINITIONS[finding.taskId].title.en}` : ' · Task: Overall / debrief'} · State: ${FINDING_STATE_LABELS[finding.state].en}`)
        section.push(`- Logged: ${formatUtc(finding.createdAt)}${finding.owner ? ` · Owner: ${finding.owner}` : ''}${finding.sourceAttemptId ? ` · Source attempt: ${finding.sourceAttemptId}${finding.sourceAttemptAt ? ` (${formatUtc(finding.sourceAttemptAt)})` : ''}` : ''}`)
        if (finding.detail) section.push(`- Detail: ${finding.detail}`)
        if (finding.fixNote) section.push(`- Fix: ${finding.fixNote}`)
        if (finding.retests.length) {
          for (const retest of finding.retests) {
            section.push(`- Retest · ${retest.passed ? 'PASS' : 'FAIL'} · ${formatUtc(retest.at)} · attempt ${retest.attemptId}${retest.note ? ` — ${retest.note}` : ''}`)
          }
        } else {
          section.push('- Retest: not recorded yet')
        }
      }
      return section
    })(),
    '', '## Evidence provenance / 證據來源', '',
    `- Local-only coded attempts (not supplied by an imported kit): ${localOnly}`,
    `- Imported slot kits: ${imported.length}`)
  for (const record of imported) {
    const allChecksums = [...new Set([...(record.checksums ?? []), record.checksum].filter(Boolean))]
    lines.push(`- ${record.participantId}: checksum ${record.checksum}${allChecksums.length > 1 ? ` (all: ${allChecksums.join(', ')})` : ''} · imported ${formatUtc(record.importedAt)} · generated ${formatUtc(record.generatedAt)} · ${record.attempts.length} attempt(s) in the latest imported deck`)
  }
  lines.push(`- Merged attempt ids: ${merged.map(attempt => attempt.summary.id).join(', ') || 'none'}`, '',
    '- Checksums detect modified or corrupted slot kit files; they are not cryptographic signatures.',
    ...(redact ? ['- Redacted export: free-text observer notes, scorecard notes, finding titles/details/fixes/retest notes and decision fields were replaced with [redacted]; structured counts, ratings, states and timestamps are unchanged.'] : []),
    '- Findings, owners, fix notes and retest notes are facilitator-entered; a passing retest is linked to a later finished attempt for the same code.',
    '- Only coded P01–P05 slots count. Unlabeled dry runs are excluded. Observer notes and scorecard notes are facilitator-entered and must not contain customer data.',
    '- Simulation only: this report does not represent provider calls, delivered mail or a production launch decision.')
  return `${lines.join('\n')}\n`
}

export type PilotReadinessCheck = {
  key: 'simulation' | 'no_active_session' | 'evidence_boundary'
  ok: boolean
  label: { en: string; zh: string }
  detail: { en: string; zh: string }
}

export type PilotReadiness = {
  ready: boolean
  checks: PilotReadinessCheck[]
}

export function evaluatePilotReadiness(
  evaluation: PilotCohortEvaluation,
  context: { mode?: 'rules' | 'simulation' | 'live'; activeSession?: PilotSession; importedCount?: number } = {},
): PilotReadiness {
  const live = context.mode === 'live'
  const active = Boolean(context.activeSession && !context.activeSession.endedAt)
  const importedCount = context.importedCount ?? evaluation.importedSlots
  const checks: PilotReadinessCheck[] = [
    {
      key: 'simulation',
      ok: !live,
      label: { en: 'Simulation mode', zh: '離線模擬模式' },
      detail: live
        ? {
            en: 'Live mode is selected. Switch this chat to Offline simulation before running a pilot slot.',
            zh: '目前揀咗即時模式。開始試用之前，請先切換到離線模擬。',
          }
        : {
            en: 'Offline simulation / local rules: pilot tools make 0 model calls and send no email.',
            zh: '離線模擬／本機規則：試用工具 0 個模型呼叫，亦唔會寄出電郵。',
          },
    },
    {
      key: 'no_active_session',
      ok: !active,
      label: { en: 'No unfinished session', zh: '冇未完成試用' },
      detail: active
        ? {
            en: `${context.activeSession?.participantId ?? 'A dry run'} is still active. Finish it before starting or switching to another slot.`,
            zh: `${context.activeSession?.participantId ?? '示範試用'} 仲進行緊。開始或切換其他代號之前，請先完結。`,
          }
        : {
            en: 'No active session is open; the next coded slot can start cleanly.',
            zh: '目前冇進行中試用，可以開始下一個代號。',
          },
    },
    {
      key: 'evidence_boundary',
      ok: evaluation.legacyAttempts === 0 && (evaluation.run > 0 || evaluation.qaAttempts === 0),
      label: { en: 'Coded evidence boundary', zh: '代號證據界線' },
      detail: {
        en: `${evaluation.run}/5 attested human sessions admitted. ${evaluation.qaAttempts} QA dry run(s) and ${evaluation.legacyAttempts} unverified record(s) stay outside the gates. ${importedCount}/5 imported kit(s).`,
        zh: `已接納 ${evaluation.run}/5 個已確認真人試用。${evaluation.qaAttempts} 個 QA 彩排同 ${evaluation.legacyAttempts} 個未驗證紀錄唔會計入門檻。已匯入 ${importedCount}/5 份套件。`,
      },
    },
  ]
  return { ready: checks.every(check => check.ok), checks }
}

export function pilotRunSheetMarkdown(
  evaluation: PilotCohortEvaluation,
  context: {
    mode?: 'rules' | 'simulation' | 'live'
    activeSession?: PilotSession
    now?: Date
    findings?: PilotFinding[]
    redactNotes?: boolean
    decision?: PilotDecisionRecord
  } = {},
): string {
  const now = context.now ?? new Date()
  const readiness = evaluatePilotReadiness(evaluation, context)
  const recommendation = pilotRecommendation(evaluation)
  const cleanFindings = sanitizeFindings(context.findings ?? [])
    .filter(finding => evaluation.rows.some(row => row.participant.id === finding.participantId))
  const redact = Boolean(context.redactNotes)
  const displayFindings = redact ? cleanFindings.map(redactPilotFinding) : cleanFindings
  const stateLabels: Record<PilotCohortRowState, string> = {
    not_started: 'Not started', in_progress: 'In progress', partial: 'Finished · partial', completed: 'Finished',
  }
  const lines = [
    '# BuyerOS — Five-person pilot run sheet / 五人試用主持執行清單',
    '',
    `- Generated: ${now.toISOString()}`,
    '- Mode: Simulation only · 0 model calls · no email sending · local database only',
    `- Current status: ${evaluation.status} · ${evaluation.run}/${evaluation.planned} recorded · ${evaluation.importedSlots}/5 imported slot kit(s) · P0/P1 ${evaluation.criticalIssues} · findings open ${evaluation.openFindings} (${evaluation.criticalFindingsOpen} critical)`,
    `- Recommendation: ${recommendation.label.en} — ${recommendation.detail.en}`,
    ...(context.decision ? [`- Decision: **${PILOT_DECISION_LABELS[context.decision.decision].en}** / **${PILOT_DECISION_LABELS[context.decision.decision].zh}**`] : []),
    ...(context.decision ? decisionReviewLines(assessPilotDecision(context.decision, evaluation, cleanFindings)) : []),
    '',
    '## Before P01 starts / P01 開始前',
    '',
    ...readiness.checks.map(check => `- [${check.ok ? 'x' : ' '}] ${check.label.en} / ${check.label.zh} — ${check.detail.en}`),
    '- [ ] Seeded five isolated local accounts and verified them with the command below (assigned brand, one brief, two buyers, 0 provider calls, 0 mail).',
    '- [ ] Separate facilitator merge account ready; no Gmail account connected; test data only.',
    '',
    '## Commands / 指令（PowerShell, repository root）',
    '',
    '```powershell',
    './scripts/start-studio-pilot.ps1 -Mode Seed -Offline',
    './scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Status -RunId <run-id>',
    './scripts/start-studio-pilot.ps1 -Mode Cohort -Offline -RunId <run-id>',
    './scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Show -RunId <run-id> -Slot P01',
    './scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Cleanup -RunId <run-id>',
    '```',
    '',
    'Use the Windows-encrypted local copy (`credentials.dpapi`) to show one sign-in privately. P01–P05 each have an isolated workspace and LEAD merges the results.',
    '',
    '## Participant sign-in checklist / 參加者登入核對',
    '',
    '| Code | Role | Language | Playbook | Alias (from seed output) | Seeded brand visible ☐ | One brief ☐ | Two buyers ☐ | Credentials shared privately ☐ |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...evaluation.rows.map(row => `| ${row.participant.id} | ${row.participant.role.en} | ${row.participant.languageLabel.en} | ${row.participant.playbookLabel.en} | | ☐ | ☐ | ☐ | ☐ |`),
    '',
    '## Run and merge steps / 執行同合併步驟',
    '',
    '1. Sign in to a P0x account; confirm only its assigned brand, one brand brief and two buyers appear. Open **Pilot session → Task runner** and follow the task script.',
    '2. Start only that code in **Pilot cohort**; record each of the seven tasks, finish the session, then score the four 1–5 criteria and note.',
    '3. In **Pilot cohort**, choose **Export slot kit** for that code and save `studio-pilot-slot-P0x.json`. Sign out before the next participant.',
    '4. Repeat for P02–P05. Do not edit exported JSON by hand; checksums reject modified files.',
    '5. Sign in to the facilitator merge account, open **Pilot session → Pilot cohort**, and import all five slot kits. Confirm `5/5` and review the gates.',
    '6. Export the **Evidence report**, **Pilot kit JSON**, **Scorecard CSV** and **Task script Markdown** from the facilitator account.',
    '7. After the pilot, run the Seed Cleanup command and delete the downloaded passphrase file when no longer needed; keep the run sheet, manifest and evidence exports for review.',
    '',
    '## Current cohort / 目前名單',
    '',
    '| Code | State | Source | Attempts | Latest | Core path | Core time | P0/P1 | Prior P0/P1 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...evaluation.rows.map(row => {
      const summary = row.summary
      const coreDone = Boolean(summary && (summary.coreCompleted ?? 0) >= CORE_PATH_TASK_IDS.length)
      return `| ${row.participant.id} | ${stateLabels[cohortRowStatus(row)]} | ${evidenceSourceOf(row)} | ${row.attempts} | ${summary?.endedAt ? formatUtc(summary.endedAt) : '—'} | ${summary ? `${summary.coreCompleted ?? 0}/${CORE_PATH_TASK_IDS.length}` : '—'} | ${coreDone ? formatMs(summary?.coreElapsedMs ?? 0) : '—'} | ${summary ? summary.issues.p0 + summary.issues.p1 : 0} | ${row.priorCriticalIssues} |`
    }),
    '',
    '## Findings / 試用發現',
    '',
    ...(displayFindings.length
      ? displayFindings.map(finding => `- **${finding.severity.toUpperCase()} · ${FINDING_STATE_LABELS[finding.state].en}** · ${finding.participantId}${finding.taskId ? ` · ${SESSION_TASK_DEFINITIONS[finding.taskId].title.en}` : ''} — ${finding.title}${finding.owner ? ` (owner: ${finding.owner})` : ''} · retests: ${finding.retests.length}`)
      : ['- No findings logged yet.']),
    '',
    '## Gates / 門檻',
    '',
    ...evaluation.gates.map(gate => `- [${gate.passed ? 'x' : ' '}] ${gate.label.en} / ${gate.label.zh} — ${gate.detail.en}`),
    '',
    '## Privacy and spend / 私隱同花費',
    '',
    '- Use a fresh isolated local account/workspace per participant code and test brand data only. Do not enter real customer names, emails, document text or secrets in labels, observer notes or scorecard notes.',
    '- This pilot runs in offline simulation: the task tools make no model calls, send no email and charge nothing. Production stays unchanged.',
    '- Imported slot kits contain only coded session summaries, allowlisted timings, assistance, issues, observer notes and scorecards. Checksums detect modification or corruption; they are not cryptographic signatures.',
  ]
  return `${lines.join('\n')}\n`
}
