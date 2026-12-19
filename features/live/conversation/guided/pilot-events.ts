import type { PilotFeedbackTask } from '../../../studio-pilot/contracts'
import { PILOT_PATH_STEPS, type PilotPathStep } from './pilot-path'
import type { Thread } from './session'

export const PILOT_EVENT_NAMES = [
  'session.opened', 'mode.changed', 'chat.sent', 'path.step',
  'source.confirmed', 'document.added', 'document.failed', 'buyer.added', 'shortlist.saved',
  'draft.saved', 'opportunity.updated', 'followup.scheduled', 'followup.completed', 'followup.logged',
  'knowledge.updated', 'profile.updated', 'feedback.submitted', 'change.undone',
  'storage.failed', 'sync.blocked',
] as const
export type PilotEventName = typeof PILOT_EVENT_NAMES[number]
export type PilotEventOutcome = 'ok' | 'blocked' | 'error'
export type PilotEventCode = 'privacy' | 'sync' | 'timeout' | 'document_failed' | 'storage' | 'conflict' | 'invalid' | 'unknown'
export type PilotEventMode = 'live' | 'simulation' | 'rules' | 'fallback'

export type PilotEvent = {
  id: string
  at: string
  name: PilotEventName
  outcome?: PilotEventOutcome
  mode?: PilotEventMode
  stage?: string
  step?: PilotPathStep
  task?: PilotFeedbackTask
  confidence?: number
  durationMs?: number
  count?: number
  code?: PilotEventCode
}

export type LocalPilotFeedback = {
  id: string
  task: PilotFeedbackTask
  confidence: number
  friction?: string
  createdAt: string
  threadId?: string
  stage?: Thread['stage']
}

export type BlockerSummary = {
  name: PilotEventName
  code: PilotEventCode
  outcome: 'blocked' | 'error'
  count: number
  lastAt: string
}

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>

export const MAX_PILOT_EVENTS = 200
export const MAX_LOCAL_FEEDBACK = 100
const EVENT_NAMES = new Set<string>(PILOT_EVENT_NAMES)
const OUTCOMES = new Set(['ok', 'blocked', 'error'])
const MODES = new Set(['live', 'simulation', 'rules', 'fallback'])
const CODES = new Set(['privacy', 'sync', 'timeout', 'document_failed', 'storage', 'conflict', 'invalid', 'unknown'])
const TASKS = new Set(['setup', 'review', 'knowledge', 'operations', 'handoff', 'overall'])
const STAGES = new Set(['home', 'choose', 'shortlist', 'document', 'draft', 'meeting', 'report',
  'unavailable', 'clarify', 'profile', 'recipient', 'gap', 'list', 'blocked'])
const STEPS = new Set<string>(PILOT_PATH_STEPS)
const SAFE_ID = /^[a-zA-Z0-9_.:-]{1,120}$/

function newId(now: Date): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ?? `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function validDate(value: unknown, fallback: Date): string {
  if (typeof value !== 'string' || value.length > 40) return fallback.toISOString()
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback.toISOString()
}

function finiteNumber(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function sanitizePilotEvent(input: unknown, now = new Date()): PilotEvent | undefined {
  if (!input || typeof input !== 'object') return undefined
  const source = input as Record<string, unknown>
  if (typeof source.name !== 'string' || !EVENT_NAMES.has(source.name)) return undefined
  const event: PilotEvent = {
    id: typeof source.id === 'string' && SAFE_ID.test(source.id) ? source.id : newId(now),
    at: validDate(source.at, now),
    name: source.name as PilotEventName,
  }
  if (typeof source.outcome === 'string' && OUTCOMES.has(source.outcome)) {
    event.outcome = source.outcome as PilotEventOutcome
  }
  if (typeof source.mode === 'string' && MODES.has(source.mode)) event.mode = source.mode as PilotEventMode
  if (typeof source.stage === 'string' && STAGES.has(source.stage)) event.stage = source.stage
  if (typeof source.step === 'string' && STEPS.has(source.step)) event.step = source.step as PilotPathStep
  if (typeof source.task === 'string' && TASKS.has(source.task)) event.task = source.task as PilotFeedbackTask
  const confidence = finiteNumber(source.confidence, 1, 5)
  if (confidence !== undefined) event.confidence = confidence
  const duration = finiteNumber(source.durationMs, 0, 3_600_000)
  if (duration !== undefined) event.durationMs = duration
  const count = finiteNumber(source.count, 0, 100_000)
  if (count !== undefined) event.count = count
  if (typeof source.code === 'string' && CODES.has(source.code)) event.code = source.code as PilotEventCode
  return event
}

export function loadPilotEvents(raw: string | null): PilotEvent[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const events: PilotEvent[] = []
    for (const item of parsed.slice(-MAX_PILOT_EVENTS)) {
      const event = sanitizePilotEvent(item)
      if (event) events.push(event)
    }
    return events
  } catch {
    return []
  }
}

export function serializePilotEvents(events: PilotEvent[]): string {
  return JSON.stringify(events.slice(-MAX_PILOT_EVENTS))
}

export function appendPilotEvent(events: PilotEvent[], input: Omit<PilotEvent, 'id' | 'at'> & Partial<Pick<PilotEvent, 'id' | 'at'>>, now = new Date()): PilotEvent[] {
  const event = sanitizePilotEvent({ ...input, id: newId(now), at: now.toISOString() }, now)
  if (!event) return events.slice(-MAX_PILOT_EVENTS)
  return [...events, event].slice(-MAX_PILOT_EVENTS)
}

export function summarizeBlockers(events: PilotEvent[]): BlockerSummary[] {
  const rows = new Map<string, BlockerSummary>()
  for (const event of events) {
    if (event.outcome !== 'blocked' && event.outcome !== 'error') continue
    const code = event.code ?? 'unknown'
    const key = `${event.name}|${code}`
    const existing = rows.get(key)
    if (existing) {
      existing.count += 1
      if (event.at > existing.lastAt) existing.lastAt = event.at
    } else {
      rows.set(key, { name: event.name, code, outcome: event.outcome, count: 1, lastAt: event.at })
    }
  }
  return [...rows.values()].sort((left, right) => right.count - left.count || right.lastAt.localeCompare(left.lastAt))
}

function cleanFriction(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return clean ? clean.slice(0, 1000) : undefined
}

export function sanitizeLocalFeedback(input: unknown, now = new Date()): LocalPilotFeedback | undefined {
  if (!input || typeof input !== 'object') return undefined
  const source = input as Record<string, unknown>
  if (typeof source.task !== 'string' || !TASKS.has(source.task)) return undefined
  if (typeof source.confidence !== 'number' || !Number.isInteger(source.confidence)) return undefined
  if (source.confidence < 1 || source.confidence > 5) return undefined
  const friction = cleanFriction(source.friction)
  return {
    id: typeof source.id === 'string' && SAFE_ID.test(source.id) ? source.id : newId(now),
    task: source.task as PilotFeedbackTask,
    confidence: source.confidence,
    ...(friction ? { friction } : {}),
    ...(typeof source.threadId === 'string' && SAFE_ID.test(source.threadId) && typeof source.stage === 'string' &&
      STAGES.has(source.stage) ? { threadId: source.threadId, stage: source.stage as Thread['stage'] } : {}),
    createdAt: validDate(source.createdAt, now),
  }
}

export function loadLocalFeedback(raw: string | null): LocalPilotFeedback[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const items: LocalPilotFeedback[] = []
    for (const item of parsed.slice(-MAX_LOCAL_FEEDBACK)) {
      const clean = sanitizeLocalFeedback(item)
      if (clean) items.push(clean)
    }
    return items
  } catch {
    return []
  }
}

export function serializeLocalFeedback(items: LocalPilotFeedback[]): string {
  return JSON.stringify(items.slice(-MAX_LOCAL_FEEDBACK))
}

export function appendLocalFeedback(items: LocalPilotFeedback[], input: Omit<LocalPilotFeedback, 'id' | 'createdAt'>, now = new Date()): LocalPilotFeedback[] {
  const clean = sanitizeLocalFeedback({ ...input, id: newId(now), createdAt: now.toISOString() }, now)
  if (!clean) return items.slice(-MAX_LOCAL_FEEDBACK)
  return [...items, clean].slice(-MAX_LOCAL_FEEDBACK)
}

export function readStorage(storage: KeyValueStorage | undefined, key: string): string | null {
  try { return storage?.getItem(key) ?? null } catch { return null }
}

export function writeStorage(storage: KeyValueStorage | undefined, key: string, value: string): boolean {
  try {
    if (!storage) return false
    storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function pilotEventsStorageKey(scope: string): string {
  return `${scope}:pilot-events`
}

export function localFeedbackStorageKey(scope: string): string {
  return `${scope}:pilot-feedback`
}
