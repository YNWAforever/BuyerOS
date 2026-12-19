import type { Buyer, Lang } from './model'
import { isSampleBuyer } from './model'
import type { PilotPathStep } from './pilot-path'
import { pilotPath } from './pilot-path'
import type { PilotEvent } from './pilot-events'
import type { Room } from './session'

export const SESSION_TASK_IDS = [
  'sourced_answer', 'shortlist', 'draft', 'opportunity', 'followup', 'buyer_switch', 'recovery',
] as const
export type SessionTaskId = typeof SESSION_TASK_IDS[number]

export const CORE_PATH_TASK_IDS = [
  'sourced_answer', 'shortlist', 'draft', 'opportunity', 'followup',
] as const
export type CorePathTaskId = typeof CORE_PATH_TASK_IDS[number]

export const ASSISTANCE_LEVELS = ['unaided', 'hinted', 'assisted', 'not_completed'] as const
export type SessionAssistance = typeof ASSISTANCE_LEVELS[number]

export const ISSUE_LEVELS = ['none', 'p0', 'p1', 'p2', 'p3'] as const
export type SessionIssue = typeof ISSUE_LEVELS[number]

export const SESSION_PROVENANCE = ['human', 'qa_dry_run', 'legacy_unverified'] as const
export type SessionProvenance = typeof SESSION_PROVENANCE[number]

export type SessionAttestation = {
  participantPresent: true
  consentRecorded: true
  assignedBrandId?: string
  playbookId: string
  offline: true
  attestedAt: string
}

const ROSTER_ASSIGNMENTS: Record<string, { brandId: string; playbookId: string }> = {
  P01: { brandId: 'brand-2601-0001', playbookId: 'services' },
  P02: { brandId: 'brand-2601-0002', playbookId: 'services' },
  P03: { brandId: 'brand-2601-0003', playbookId: 'wholesale' },
  P04: { brandId: 'brand-2601-0004', playbookId: 'partnership' },
  P05: { brandId: 'brand-2601-0005', playbookId: 'agency' },
}

export type SessionTask = {
  id: SessionTaskId
  status: 'pending' | 'active' | 'done'
  startedAt?: string
  elapsedMs: number
  assistance?: SessionAssistance
  issue?: SessionIssue
  note?: string
  signalAt?: string
}

export type PilotSession = {
  id: string
  label: string
  participantId?: string
  provenance: SessionProvenance
  attestation?: SessionAttestation
  threadId?: string
  brandId?: string
  startedAt: string
  endedAt?: string
  current?: SessionTaskId
  tasks: SessionTask[]
}

export type SessionSummary = {
  id: string
  label: string
  participantId?: string
  startedAt: string
  endedAt?: string
  provenance: SessionProvenance
  attestation?: SessionAttestation
  brandId?: string
  durationMs: number
  total: number
  recorded: number
  completed: number
  unaided: number
  hinted: number
  assisted: number
  notCompleted: number
  medianTaskMs: number
  signalsObserved: number
  issues: { p0: number; p1: number; p2: number; p3: number }
  coreTotal?: number
  coreRecorded?: number
  coreCompleted?: number
  coreUnaided?: number
  coreElapsedMs?: number
}

export type SessionTaskDefinition = {
  id: SessionTaskId
  title: { zh: string; en: string }
  prompt: { zh: string; en: string }
  hint: { zh: string; en: string }
  starter?: 'sourced' | 'shortlist' | 'draft' | 'opportunity' | 'buyer_switch'
  action?: 'today' | 'drafts'
}

export const SESSION_TASK_DEFINITIONS: Record<SessionTaskId, SessionTaskDefinition> = {
  sourced_answer: {
    id: 'sourced_answer',
    title: { zh: '文件引用回答', en: 'Answer from a brand file' },
    prompt: { zh: '用已選品牌文件問一條問題，核對回答引用咗正確段落。', en: 'Ask a question from the selected brand file and check that the answer cites the right passage.' },
    hint: { zh: '睇 participant 有冇揀文件、提問，再打開引用核對。', en: 'Watch whether the participant selects the file, asks a question and opens the citation to verify it.' },
    starter: 'sourced',
  },
  shortlist: {
    id: 'shortlist',
    title: { zh: '揀選買家名單', en: 'Shortlist buyers' },
    prompt: { zh: '比較買家，揀選最值得先跟進嘅公司，然後儲存名單。', en: 'Compare buyers, choose the most promising company and save the shortlist.' },
    hint: { zh: '留意名單原因、證據連結同儲存動作。', en: 'Watch the ranking reason, evidence link and save action.' },
    starter: 'shortlist',
  },
  draft: {
    id: 'draft',
    title: { zh: '起草並儲存電郵', en: 'Draft and save an email' },
    prompt: { zh: '為名單買家起草電郵，檢查語氣、語言同收件人，然後儲存草稿。', en: 'Prepare an email for a shortlisted buyer, check tone, language and recipient, then save the draft.' },
    hint: { zh: '留意 participant 有冇核對買家名稱、語氣同儲存版本。', en: 'Watch whether the participant checks the buyer name, tone and saved version.' },
    starter: 'draft',
  },
  opportunity: {
    id: 'opportunity',
    title: { zh: '建立商機', en: 'Create an opportunity' },
    prompt: { zh: '將對話整理成商機，填寫互動紀錄並確認階段。', en: 'Turn the conversation into an opportunity, add an interaction note and confirm the stage.' },
    hint: { zh: '留意商機名稱、階段、下一步同待確認資料。', en: 'Watch the opportunity name, stage, next action and qualification gaps.' },
    starter: 'opportunity',
  },
  followup: {
    id: 'followup',
    title: { zh: '安排下次跟進', en: 'Schedule the next follow-up' },
    prompt: { zh: '喺 Today 為商機安排下次跟進日期，確認冇寄出任何電郵。', en: 'Schedule the next follow-up date in Today and confirm no email was sent.' },
    hint: { zh: '留意日期、模擬模式標示同冇外寄紀錄。', en: 'Watch the date, simulation labeling and absence of any sent mail.' },
    action: 'today',
  },
  buyer_switch: {
    id: 'buyer_switch',
    title: { zh: '切換買家', en: 'Switch buyer' },
    prompt: { zh: '為另一位買家準備草稿，再確認之前嘅草稿仍然保留。', en: 'Prepare a draft for a different buyer, then confirm the earlier draft is still intact.' },
    hint: { zh: '留意草稿版本、收件人同步同跨買家隔離。', en: 'Watch draft versions, recipient synchronization and buyer isolation.' },
    starter: 'buyer_switch',
  },
  recovery: {
    id: 'recovery',
    title: { zh: '復原及資料保留', en: 'Recovery and preservation' },
    prompt: { zh: '開啟已儲存工作，確認草稿同商機仍在；如有可復原改動，試用 Undo 並核對結果。', en: 'Open Saved work, confirm the draft and opportunity remain, and use Undo on a reversible change if available.' },
    hint: { zh: '留意 participant 能否解釋復原範圍同保留咗咩。', en: 'Watch whether the participant can explain what Undo covers and what was preserved.' },
    action: 'drafts',
  },
}

const SAFE_ID = /^[a-zA-Z0-9_.:-]{1,120}$/
const PARTICIPANT_ID = /^P0[1-5]$/
const MAX_SESSION_MS = 24 * 60 * 60 * 1000

export function isSessionParticipantId(value: unknown): value is string {
  return typeof value === 'string' && PARTICIPANT_ID.test(value)
}

export function humanAttestation(participantId: string, at = new Date()): SessionAttestation | undefined {
  const assignment = ROSTER_ASSIGNMENTS[participantId]
  if (!assignment) return undefined
  return {
    participantPresent: true,
    consentRecorded: true,
    assignedBrandId: assignment.brandId,
    playbookId: assignment.playbookId,
    offline: true,
    attestedAt: at.toISOString(),
  }
}

export function rosterAssignment(participantId: string): { brandId: string; playbookId: string } | undefined {
  return ROSTER_ASSIGNMENTS[participantId]
}

export type AdmissionContext = {
  brandId?: string
  playbookId?: string
  offline: boolean
  present: boolean
  consent: boolean
  threadId?: string
  workspaceBrandIds?: string[]
  boundBrandId?: string
}

export type AdmissionDecision =
  | { ok: true; attestation: SessionAttestation }
  | { ok: false; reason: 'offline' | 'present' | 'consent' | 'brand' | 'playbook' | 'active_session' | 'assignment' }

export function admitHumanSlot(
  participantId: string,
  context: AdmissionContext,
  activeSession?: PilotSession,
  now = new Date(),
): AdmissionDecision {
  const assignment = rosterAssignment(participantId)
  if (!assignment) return { ok: false, reason: 'assignment' }
  if (activeSession && !activeSession.endedAt) return { ok: false, reason: 'active_session' }
  if (!context.offline) return { ok: false, reason: 'offline' }
  if (!context.present) return { ok: false, reason: 'present' }
  if (!context.consent) return { ok: false, reason: 'consent' }
  if (!context.brandId || !SAFE_ID.test(context.brandId)) return { ok: false, reason: 'brand' }
  if (context.playbookId !== assignment.playbookId) return { ok: false, reason: 'playbook' }
  const workspaceIds = (context.workspaceBrandIds ?? []).filter(id => SAFE_ID.test(id))
  if (workspaceIds.includes(assignment.brandId) && context.brandId !== assignment.brandId) return { ok: false, reason: 'brand' }
  if (context.boundBrandId && context.boundBrandId !== context.brandId) return { ok: false, reason: 'brand' }
  const attestation = sanitizeAttestation({
    participantPresent: true,
    consentRecorded: true,
    assignedBrandId: context.brandId,
    playbookId: assignment.playbookId,
    offline: true,
    attestedAt: now.toISOString(),
  }, participantId)
  return attestation ? { ok: true, attestation } : { ok: false, reason: 'assignment' }
}

export function sanitizeAttestation(raw: unknown, participantId: string | undefined): SessionAttestation | undefined {
  if (!participantId || !raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const assignment = ROSTER_ASSIGNMENTS[participantId]
  if (!assignment) return undefined
  const input = raw as Record<string, unknown>
  const attestedAt = isoDate(input.attestedAt)
  if (input.participantPresent !== true || input.consentRecorded !== true || input.offline !== true || !attestedAt) return undefined
  const assignedBrandId = typeof input.assignedBrandId === 'string' && SAFE_ID.test(input.assignedBrandId)
    ? input.assignedBrandId : undefined
  if (input.playbookId !== assignment.playbookId) return undefined
  if (input.assignedBrandId !== undefined && !assignedBrandId) return undefined
  return {
    participantPresent: true,
    consentRecorded: true,
    ...(assignedBrandId ? { assignedBrandId } : {}),
    playbookId: assignment.playbookId,
    offline: true,
    attestedAt,
  }
}

export function isHumanEvidence(record: {
  provenance?: SessionProvenance
  participantId?: string
  attestation?: SessionAttestation
  brandId?: string
}): boolean {
  const attestation = sanitizeAttestation(record.attestation, record.participantId)
  return record.provenance === 'human' && Boolean(attestation?.assignedBrandId)
    && (!record.brandId || record.brandId === attestation?.assignedBrandId)
}

export type BoundRoomRef = { brandId: string; threadIds: string[]; freshId?: string }

export function locateBoundThread(rooms: BoundRoomRef[], brandId?: string, threadId?: string): 'thread' | 'fresh' | 'missing' {
  if (!brandId || !threadId) return 'missing'
  const room = rooms.find(item => item.brandId === brandId)
  if (!room) return 'missing'
  if (room.threadIds.includes(threadId)) return 'thread'
  if (room.freshId === threadId) return 'fresh'
  return 'missing'
}

export type SlotBinding = {
  playbookId: string
  boundBrandId?: string
  boundBrandName?: string
  requiredBrandId?: string
  requiredBrandName?: string
  seeded: boolean
  matches: boolean
  reason?: 'playbook' | 'brand' | 'assignment'
}

export function slotBinding(participantId: string, context: {
  brandId?: string
  playbookId?: string
  workspaceBrands?: { id: string; name?: string }[]
  boundBrandId?: string
}): SlotBinding {
  const assignment = rosterAssignment(participantId)
  const brands = context.workspaceBrands ?? []
  const nameOf = (id?: string) => id ? brands.find(item => item.id === id)?.name : undefined
  if (!assignment) return { playbookId: '', seeded: false, matches: false, reason: 'assignment' }
  const seeded = brands.some(item => item.id === assignment.brandId)
  const requiredBrandId = seeded ? assignment.brandId : context.boundBrandId
  const base = {
    playbookId: assignment.playbookId,
    ...(context.boundBrandId ? { boundBrandId: context.boundBrandId, boundBrandName: nameOf(context.boundBrandId) } : {}),
    ...(requiredBrandId ? { requiredBrandId, requiredBrandName: nameOf(requiredBrandId) } : {}),
    seeded,
  }
  if (context.playbookId !== assignment.playbookId) return { ...base, matches: false, reason: 'playbook' }
  if (requiredBrandId && context.brandId !== requiredBrandId) return { ...base, matches: false, reason: 'brand' }
  return { ...base, matches: true }
}

function isCorePathTask(task: SessionTask): task is SessionTask & { id: CorePathTaskId } {
  return (CORE_PATH_TASK_IDS as readonly SessionTaskId[]).includes(task.id)
}

function isCompletedAssistance(assistance: SessionTask['assistance']): boolean {
  return assistance === 'unaided' || assistance === 'hinted' || assistance === 'assisted'
}

function newId(now: Date) {
  return globalThis.crypto?.randomUUID?.() ?? `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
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

export function sessionTaskTitle(id: SessionTaskId, lang: Lang): string {
  return SESSION_TASK_DEFINITIONS[id].title[lang]
}

export function sessionTaskPrompt(id: SessionTaskId, lang: Lang): string {
  return SESSION_TASK_DEFINITIONS[id].prompt[lang]
}

export function taskElapsed(task: Pick<SessionTask, 'status' | 'startedAt' | 'elapsedMs'>, now = new Date()): number {
  if (task.status !== 'active' || !task.startedAt) return Math.max(0, task.elapsedMs)
  const started = Date.parse(task.startedAt)
  if (!Number.isFinite(started)) return Math.max(0, task.elapsedMs)
  return Math.max(0, task.elapsedMs + Math.max(0, now.getTime() - started))
}

function defaultTasks(): SessionTask[] {
  return SESSION_TASK_IDS.map(id => ({ id, status: 'pending', elapsedMs: 0 }))
}

export function createSession(
  label: string,
  now = new Date(),
  participantId?: string,
  options?: {
    provenance?: SessionProvenance
    attestation?: SessionAttestation
    threadId?: string
    brandId?: string
  },
): PilotSession {
  const participant = isSessionParticipantId(participantId) ? participantId : undefined
  const attestation = sanitizeAttestation(options?.attestation, participant)
  const provenance: SessionProvenance = attestation
    ? 'human'
    : options?.provenance === 'legacy_unverified' ? 'legacy_unverified' : 'qa_dry_run'
  const threadId = typeof options?.threadId === 'string' && SAFE_ID.test(options.threadId) ? options.threadId : undefined
  const brandId = typeof options?.brandId === 'string' && SAFE_ID.test(options.brandId) ? options.brandId : undefined
  const assigned = participant ? rosterAssignment(participant) : undefined
  const admitted = Boolean(attestation && assigned && brandId && attestation.assignedBrandId === brandId && attestation.playbookId === assigned.playbookId)
  return {
    id: newId(now),
    label: cleanText(label, 60) ?? 'Facilitator dry run',
    ...(participant ? { participantId: participant } : {}),
    provenance: admitted ? 'human' : provenance === 'legacy_unverified' ? 'legacy_unverified' : 'qa_dry_run',
    ...(admitted && attestation ? { attestation } : {}),
    ...(threadId ? { threadId } : {}),
    ...(brandId ? { brandId } : {}),
    startedAt: now.toISOString(),
    tasks: defaultTasks(),
  }
}

function flushActive(task: SessionTask, now: Date): SessionTask {
  if (task.status !== 'active') return task
  return { ...task, status: 'pending', elapsedMs: taskElapsed(task, now), startedAt: undefined }
}

export function selectTask(session: PilotSession, taskId: SessionTaskId, now = new Date()): PilotSession {
  if (session.endedAt || session.current === taskId || !SESSION_TASK_IDS.includes(taskId)) return session
  const target = session.tasks.find(task => task.id === taskId)
  if (!target) return session
  const tasks = session.tasks.map(task => {
    if (task.status === 'active') return flushActive(task, now)
    if (task.id === taskId && task.status === 'pending') {
      return { ...task, status: 'active' as const, startedAt: now.toISOString() }
    }
    return task
  })
  return { ...session, current: taskId, tasks }
}

export function recordTaskResult(
  session: PilotSession,
  taskId: SessionTaskId,
  input: { assistance: SessionAssistance; issue?: SessionIssue; note?: string },
  now = new Date(),
  options?: { autoAdvance?: boolean },
): PilotSession {
  if (session.endedAt || !SESSION_TASK_IDS.includes(taskId)) return session
  if (!ASSISTANCE_LEVELS.includes(input.assistance)) return session
  const target = session.tasks.find(task => task.id === taskId)
  if (!target) return session
  const wasDone = target.status === 'done'
  const issue = ISSUE_LEVELS.includes(input.issue ?? 'none') ? input.issue ?? 'none' : 'none'
  const note = cleanText(input.note, 240)
  let tasks = session.tasks.map(task => {
    if (task.id === taskId) {
      return {
        ...task,
        status: 'done' as const,
        startedAt: undefined,
        elapsedMs: task.status === 'active' ? taskElapsed(task, now) : task.elapsedMs,
        assistance: input.assistance,
        issue,
        note,
      }
    }
    return task.status === 'active' ? flushActive(task, now) : task
  })
  let current: SessionTaskId | undefined = session.current
  if (options?.autoAdvance !== false && !wasDone) {
    const index = SESSION_TASK_IDS.indexOf(taskId)
    const ordered = [...SESSION_TASK_IDS.slice(index + 1), ...SESSION_TASK_IDS.slice(0, index)]
    const nextId = ordered.find(id => tasks.some(task => task.id === id && task.status === 'pending'))
    if (nextId) {
      tasks = tasks.map(task => task.id === nextId
        ? { ...task, status: 'active' as const, startedAt: now.toISOString() } : task)
      current = nextId
    } else current = undefined
  } else if (current === taskId && !tasks.some(task => task.status === 'active')) {
    current = undefined
  }
  return { ...session, current, tasks }
}

export function updateTaskDraft(
  session: PilotSession,
  taskId: SessionTaskId,
  draft: { note?: string; issue?: SessionIssue },
): PilotSession {
  if (session.endedAt || !SESSION_TASK_IDS.includes(taskId)) return session
  const issue = draft.issue && ISSUE_LEVELS.includes(draft.issue) ? draft.issue : undefined
  const note = typeof draft.note === 'string'
    ? draft.note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, 240) : undefined
  let changed = false
  const tasks = session.tasks.map(task => {
    if (task.id !== taskId) return task
    const next = {
      ...task,
      ...(issue ? { issue } : {}),
      ...(note !== undefined ? { note } : {}),
    }
    if (next.issue !== task.issue || next.note !== task.note) changed = true
    return next
  })
  return changed ? { ...session, tasks } : session
}

export function finishSession(session: PilotSession, now = new Date()): PilotSession {
  if (session.endedAt) return session
  return {
    ...session,
    endedAt: now.toISOString(),
    current: undefined,
    tasks: session.tasks.map(task => flushActive(task, now)),
  }
}

export function summarizeSession(session: PilotSession, now = new Date()): SessionSummary {
  const end = session.endedAt ? Date.parse(session.endedAt) : now.getTime()
  const start = Date.parse(session.startedAt)
  const durationMs = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0
  const recorded = session.tasks.filter(task => task.status === 'done')
  const notCompleted = recorded.filter(task => task.assistance === 'not_completed').length
  const completed = recorded.filter(task => isCompletedAssistance(task.assistance)).length
  const times = recorded.map(task => taskElapsed(task, now)).filter(value => value >= 0).sort((a, b) => a - b)
  const medianTaskMs = times.length
    ? (times.length % 2 ? times[Math.floor(times.length / 2)] : Math.round((times[times.length / 2 - 1] + times[times.length / 2]) / 2))
    : 0
  const issues = { p0: 0, p1: 0, p2: 0, p3: 0 }
  for (const task of recorded) if (task.issue && task.issue !== 'none') issues[task.issue] += 1
  const coreRecorded = recorded.filter(isCorePathTask)
  const coreCompleted = coreRecorded.filter(task => isCompletedAssistance(task.assistance)).length
  const coreUnaided = coreRecorded.filter(task => task.assistance === 'unaided').length
  const coreElapsedMs = coreRecorded.reduce((sum, task) => sum + taskElapsed(task, now), 0)
  return {
    id: session.id,
    label: session.label,
    ...(session.participantId ? { participantId: session.participantId } : {}),
    startedAt: session.startedAt,
    ...(session.endedAt ? { endedAt: session.endedAt } : {}),
    provenance: session.provenance,
    ...(session.attestation ? { attestation: session.attestation } : {}),
    ...(session.brandId ? { brandId: session.brandId } : {}),
    durationMs,
    total: session.tasks.length,
    recorded: recorded.length,
    completed,
    unaided: recorded.filter(task => task.assistance === 'unaided').length,
    hinted: recorded.filter(task => task.assistance === 'hinted').length,
    assisted: recorded.filter(task => task.assistance === 'assisted').length,
    notCompleted,
    medianTaskMs,
    signalsObserved: session.tasks.filter(task => Boolean(task.signalAt)).length,
    issues,
    coreTotal: CORE_PATH_TASK_IDS.length,
    coreRecorded: coreRecorded.length,
    coreCompleted,
    coreUnaided,
    coreElapsedMs,
  }
}

export function sanitizeSession(raw: unknown, now = new Date()): PilotSession | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const input = raw as Record<string, unknown>
  const startedAt = isoDate(input.startedAt)
  if (!startedAt) return undefined
  const endedAt = isoDate(input.endedAt)
  const label = cleanText(input.label, 60) ?? 'Facilitator dry run'
  const sourceTasks = new Map<string, Record<string, unknown>>()
  if (Array.isArray(input.tasks)) {
    for (const item of input.tasks.slice(0, SESSION_TASK_IDS.length)) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string') {
        sourceTasks.set((item as Record<string, unknown>).id as string, item as Record<string, unknown>)
      }
    }
  }
  const tasks: SessionTask[] = SESSION_TASK_IDS.map(id => {
    const item = sourceTasks.get(id) ?? {}
    const rawStatus = typeof item.status === 'string' ? item.status : 'pending'
    const status: SessionTask['status'] = rawStatus === 'done' || rawStatus === 'active' ? rawStatus : 'pending'
    const elapsedRaw = typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs) ? Math.round(item.elapsedMs) : 0
    const assistance = typeof item.assistance === 'string' && ASSISTANCE_LEVELS.includes(item.assistance as SessionAssistance)
      ? item.assistance as SessionAssistance : undefined
    const issue = typeof item.issue === 'string' && ISSUE_LEVELS.includes(item.issue as SessionIssue)
      ? item.issue as SessionIssue : undefined
    const task: SessionTask = {
      id,
      status: endedAt && status === 'active' ? 'pending' : status,
      ...(isoDate(item.startedAt) ? { startedAt: isoDate(item.startedAt) } : {}),
      elapsedMs: Math.min(MAX_SESSION_MS, Math.max(0, elapsedRaw)),
      ...(assistance ? { assistance } : {}),
      ...(issue ? { issue } : {}),
      ...(cleanText(item.note, 240) ? { note: cleanText(item.note, 240) } : {}),
      ...(isoDate(item.signalAt) ? { signalAt: isoDate(item.signalAt) } : {}),
    }
    return task
  })
  const current = typeof input.current === 'string' && SESSION_TASK_IDS.includes(input.current as SessionTaskId)
    ? input.current as SessionTaskId : undefined
  const active = tasks.find(task => task.status === 'active')
  const participant = isSessionParticipantId(input.participantId) ? input.participantId : undefined
  const attestation = sanitizeAttestation(input.attestation, participant)
  const requested = (SESSION_PROVENANCE as readonly string[]).includes(String(input.provenance))
    ? input.provenance as SessionProvenance : undefined
  const provenance: SessionProvenance = attestation
    ? 'human'
    : requested === 'qa_dry_run' || (!requested && !participant) ? 'qa_dry_run'
      : requested === 'legacy_unverified' || participant ? 'legacy_unverified' : 'qa_dry_run'
  const threadId = typeof input.threadId === 'string' && SAFE_ID.test(input.threadId) ? input.threadId : undefined
  const brandId = typeof input.brandId === 'string' && SAFE_ID.test(input.brandId) ? input.brandId : undefined
  const assigned = participant ? rosterAssignment(participant) : undefined
  const admitted = Boolean(attestation && assigned && brandId && attestation.assignedBrandId === brandId && attestation.playbookId === assigned.playbookId)
  return {
    id: typeof input.id === 'string' && SAFE_ID.test(input.id) ? input.id : newId(now),
    label,
    ...(participant ? { participantId: participant } : {}),
    provenance: admitted ? 'human' : provenance === 'qa_dry_run' ? 'qa_dry_run' : 'legacy_unverified',
    ...(admitted && attestation ? { attestation } : {}),
    ...(threadId ? { threadId } : {}),
    ...(brandId ? { brandId } : {}),
    startedAt,
    ...(endedAt ? { endedAt } : {}),
    ...(active ? { current: active.id } : current && !endedAt && tasks.some(task => task.id === current && task.status === 'done')
      ? { current } : {}),
    tasks,
  }
}

export function loadSession(raw: string | null, now = new Date()): PilotSession | undefined {
  if (!raw) return undefined
  try { return sanitizeSession(JSON.parse(raw), now) } catch { return undefined }
}

export function serializeSession(session: PilotSession): string {
  const clean = sanitizeSession(JSON.parse(JSON.stringify(session)))
  return JSON.stringify(clean ?? session)
}

function provenanceForSummary(input: Record<string, unknown>): Pick<SessionSummary, 'provenance' | 'attestation'> {
  const participant = isSessionParticipantId(input.participantId) ? input.participantId : undefined
  const attestation = sanitizeAttestation(input.attestation, participant)
  const brandId = typeof input.brandId === 'string' ? input.brandId : undefined
  const assigned = participant ? rosterAssignment(participant) : undefined
  const admitted = Boolean(attestation && assigned && brandId && attestation.assignedBrandId === brandId && attestation.playbookId === assigned.playbookId)
  const requested = (SESSION_PROVENANCE as readonly string[]).includes(String(input.provenance))
    ? input.provenance as SessionProvenance : undefined
  const provenance: SessionProvenance = attestation
    && admitted ? 'human'
    : requested === 'qa_dry_run' || (!requested && !participant) ? 'qa_dry_run'
      : requested === 'human' && !admitted ? 'legacy_unverified' : 'legacy_unverified'
  return {
    provenance,
    ...(admitted && attestation && provenance === 'human' ? { attestation } : {}),
    ...(typeof input.brandId === 'string' && SAFE_ID.test(input.brandId) ? { brandId: input.brandId } : {}),
  }
}

export function sanitizeSessionSummary(raw: unknown): SessionSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const input = raw as Record<string, unknown>
  const startedAt = isoDate(input.startedAt)
  if (!startedAt) return undefined
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1000, Math.max(0, Math.round(value))) : 0
  const ms = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MAX_SESSION_MS, Math.max(0, Math.round(value))) : 0
  const issuesRaw = input.issues && typeof input.issues === 'object' ? input.issues as Record<string, unknown> : {}
  const coreTotal = CORE_PATH_TASK_IDS.length
  const coreRecorded = Math.min(coreTotal, count(input.coreRecorded))
  const coreCompleted = Math.min(coreRecorded, count(input.coreCompleted))
  const coreUnaided = Math.min(coreCompleted, count(input.coreUnaided))
  return {
    id: typeof input.id === 'string' && SAFE_ID.test(input.id) ? input.id : newId(new Date()),
    label: cleanText(input.label, 60) ?? 'Facilitator dry run',
    ...(isSessionParticipantId(input.participantId)
      ? { participantId: input.participantId } : {}),
    startedAt,
    ...(isoDate(input.endedAt) ? { endedAt: isoDate(input.endedAt) } : {}),
    ...provenanceForSummary(input),
    durationMs: ms(input.durationMs),
    total: Math.min(SESSION_TASK_IDS.length, count(input.total)),
    recorded: Math.min(SESSION_TASK_IDS.length, count(input.recorded)),
    completed: Math.min(SESSION_TASK_IDS.length, count(input.completed)),
    unaided: count(input.unaided),
    hinted: count(input.hinted),
    assisted: count(input.assisted),
    notCompleted: count(input.notCompleted),
    medianTaskMs: ms(input.medianTaskMs),
    signalsObserved: Math.min(SESSION_TASK_IDS.length, count(input.signalsObserved)),
    issues: { p0: count(issuesRaw.p0), p1: count(issuesRaw.p1), p2: count(issuesRaw.p2), p3: count(issuesRaw.p3) },
    coreTotal,
    coreRecorded,
    coreCompleted,
    coreUnaided,
    coreElapsedMs: ms(input.coreElapsedMs),
  }
}

export function loadSessionHistory(raw: string | null): SessionSummary[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.slice(0, 20).flatMap(item => {
      const clean = sanitizeSessionSummary(item)
      return clean ? [clean] : []
    })
  } catch { return [] }
}

export function serializeSessionHistory(history: SessionSummary[]): string {
  return JSON.stringify(history.slice(0, 20))
}

export function appendSessionHistory(history: SessionSummary[], summary: SessionSummary): SessionSummary[] {
  return [summary, ...history.filter(item => item.id !== summary.id)].slice(0, 20)
}

const PATH_STEP_FOR_TASK: Partial<Record<SessionTaskId, PilotPathStep>> = {
  sourced_answer: 'sourced',
  shortlist: 'shortlist',
  draft: 'draft',
  opportunity: 'opportunity',
  followup: 'followup',
}

function distinctRealBuyerIds(room: Room, buyers: Buyer[] = []): Set<string> {
  const sampleIds = new Set<string>([...buyers, ...(room.manual ?? [])].filter(isSampleBuyer).map(buyer => buyer.id))
  const ids = new Set<string>()
  const add = (id: string | undefined) => { if (id && !sampleIds.has(id)) ids.add(id) }
  for (const draft of room.drafts ?? []) add(draft.buyerId)
  for (const thread of room.threads ?? []) {
    if (thread.working) add(thread.working.buyerId)
    if (thread.stage !== 'shortlist' && thread.stage !== 'choose') add(thread.activeId)
  }
  return ids
}

export function observeSession(
  session: PilotSession,
  context: { room: Room; events: PilotEvent[]; buyers?: Buyer[] },
  now = new Date(),
): PilotSession {
  if (session.endedAt) return session
  const path = pilotPath(context.room, undefined, context.buyers ?? [])
  const events = context.events.filter(event => event.at >= session.startedAt)
  const recoveryEvent = events.some(event => event.name === 'change.undone' && event.outcome !== 'blocked' && event.outcome !== 'error')
  const workPreserved = Boolean((context.room.drafts?.length ?? 0) > 0
    || (context.room.opportunities?.length ?? 0) > 0
    || (context.room.followups?.length ?? 0) > 0)
  let changed = false
  const tasks = session.tasks.map(task => {
    if (task.status === 'done' || task.signalAt) return task
    let observed = false
    const step = PATH_STEP_FOR_TASK[task.id]
    if (step) observed = Boolean(path.steps.find(item => item.id === step)?.done)
    else if (task.id === 'buyer_switch') observed = distinctRealBuyerIds(context.room, context.buyers).size >= 2
    else if (task.id === 'recovery') observed = recoveryEvent && workPreserved
    if (!observed) return task
    changed = true
    return { ...task, signalAt: now.toISOString() }
  })
  return changed ? { ...session, tasks } : session
}

export function sessionStorageKey(scope: string): string {
  return `${scope}:pilot-session`
}

export function sessionHistoryStorageKey(scope: string): string {
  return `${scope}:pilot-session-history`
}
