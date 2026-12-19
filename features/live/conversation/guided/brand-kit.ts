import type {
  Brand, KnowledgeEntry, KnowledgeRole, Lang, Playbook, PlaybookConfig, PlaybookTemplate,
} from './model'
import type { ProjectData } from './model'
import { isSampleBuyer } from './model'
import type { Room } from './session'
import {
  defaultPlaybookDraft, playbookDraftFromConfig, playbookDraftFromTemplate,
  playbookDraftIssue, playbookTemplateIssue, publishablePlaybookDraft,
} from './playbook-draft'

export const BRAND_KIT_FORMAT = 'buyeros-brand-kit-v1' as const
export const BRAND_KIT_PROFILE_FIELDS = [
  'name', 'project', 'market', 'product', 'positioning', 'tone', 'criteria', 'exclusions',
  'packaging', 'terminology', 'glossary', 'signature', 'defaultLanguage', 'bannedPhrases',
  'approvedClaims', 'needsFirst', 'playbook',
] as const
export const BRAND_KIT_KNOWLEDGE_FIELDS = ['role', 'title', 'body', 'owner', 'reviewBy'] as const
const PLAYBOOK_BODY_FIELDS = [
  'base', 'name', 'summary', 'visibleStages', 'stageLabels', 'stageGaps',
  'gapQuestions', 'gapActions', 'cadence', 'cadenceStops', 'templates',
] as const
const ROLES: KnowledgeRole[] = ['general', 'profile', 'offer', 'proof', 'objection', 'template']
const BASES: Playbook[] = ['wholesale', 'services', 'partnership', 'agency', 'saas']
const STAGES = ['identified', 'contacted', 'interested', 'discovery', 'meeting', 'sample',
  'evaluation', 'proposal', 'quotation', 'negotiation', 'won', 'lost'] as const
const SECRET_OR_RECORD_KEYS = new Set([
  'api_key', 'apikey', 'token', 'tokens', 'passphrase', 'password', 'secret', 'secrets',
  'session', 'sessions', 'refresh_token', 'access_token', 'authorization', 'credential', 'credentials',
  'buyers', 'manual', 'opportunities', 'threads', 'drafts', 'saved', 'documents', 'buyercontacts',
  'mailboxitems', 'cadenceevents', 'followups', 'playbookproposal', 'playbooklibrary', 'memories',
])

export type BrandKitKnowledge = Pick<KnowledgeEntry, 'role' | 'title' | 'body' | 'owner' | 'reviewBy'>
export type BrandKitPlaybook = Omit<PlaybookConfig, 'version' | 'publishedBy' | 'publishedAt'>
export type BrandKit = {
  format: typeof BRAND_KIT_FORMAT
  version: 1
  exportedAt: string
  profile: Partial<Brand> & Pick<Brand, 'name'>
  playbook: BrandKitPlaybook | null
  knowledge: BrandKitKnowledge[]
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function scanKeys(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(scanKeys)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_OR_RECORD_KEYS.has(key.toLowerCase())) throw new Error('invalid_brand_kit')
    scanKeys(item)
  }
}

function optionalString(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length > max) throw new Error('invalid_brand_kit')
  return value
}

export function playbookKitBody(config: PlaybookConfig): BrandKitPlaybook {
  const normalized = publishablePlaybookDraft(config, 1, 'kit-export', 'kit-export')
  return {
    base: normalized.base,
    name: normalized.name,
    summary: normalized.summary,
    visibleStages: clone(normalized.visibleStages),
    stageLabels: clone(normalized.stageLabels),
    stageGaps: clone(normalized.stageGaps),
    gapQuestions: clone(normalized.gapQuestions),
    gapActions: clone(normalized.gapActions),
    cadence: clone(normalized.cadence),
    ...(normalized.cadenceStops?.length ? {cadenceStops: clone(normalized.cadenceStops)} : {}),
    templates: clone(normalized.templates),
  }
}

export function brandKitFromRoom(room: Room, includeKnowledge = false): BrandKit {
  const brand = room.brand
  const profile: Partial<Brand> & Pick<Brand, 'name'> = { name: brand.name }
  for (const key of BRAND_KIT_PROFILE_FIELDS) {
    const value = brand[key]
    if (value !== undefined && value !== null && value !== '') {
      (profile as Record<string, unknown>)[key] = value
    }
  }
  if (!profile.playbook) profile.playbook = brand.playbook ?? 'wholesale'
  const config = brand.playbookConfig ?? defaultPlaybookDraft(brand.playbook ?? 'wholesale', 'en')
  const today = new Date().toISOString().slice(0, 10)
  const knowledge = includeKnowledge ? (room.knowledgeEntries ?? [])
    .filter(entry => entry.status === 'approved' && !entry.sensitive &&
      (!entry.reviewBy || entry.reviewBy >= today))
    .slice(0, 100)
    .map(entry => ({
      role: entry.role, title: entry.title, body: entry.body,
      ...(entry.owner ? { owner: entry.owner } : {}),
      ...(entry.reviewBy ? { reviewBy: entry.reviewBy } : {}),
    })) : []
  return {
    format: BRAND_KIT_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    profile,
    playbook: playbookKitBody(config),
    knowledge,
  }
}

function parsePlaybook(value: unknown): BrandKitPlaybook | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_brand_kit')
  const body = value as Record<string, unknown>
  if (Object.keys(body).some(key => !(PLAYBOOK_BODY_FIELDS as readonly string[]).includes(key)))
    throw new Error('invalid_brand_kit')
  if (typeof body.base !== 'string' || !BASES.includes(body.base as Playbook) ||
      typeof body.name !== 'string' || !body.name.trim() ||
      typeof body.summary !== 'string' || !body.summary.trim())
    throw new Error('invalid_brand_kit')
  if (!Array.isArray(body.visibleStages) || !body.visibleStages.length ||
      body.visibleStages.some(stage => typeof stage !== 'string' ||
        !(STAGES as readonly string[]).includes(stage)))
    throw new Error('invalid_brand_kit')
  if (!Array.isArray(body.cadence) || body.cadence.length !== 4)
    throw new Error('invalid_brand_kit')
  if (!body.templates || typeof body.templates !== 'object' ||
      !body.gapQuestions || typeof body.gapQuestions !== 'object' ||
      !body.gapActions || typeof body.gapActions !== 'object' ||
      !body.stageLabels || typeof body.stageLabels !== 'object' ||
      !body.stageGaps || typeof body.stageGaps !== 'object')
    throw new Error('invalid_brand_kit')
  const hydrated = playbookDraftFromConfig({
    ...(clone(body) as unknown as PlaybookConfig),
    version: 1, publishedBy: 'kit-export', publishedAt: 'kit-export',
    name: body.name, summary: body.summary, base: body.base as Playbook,
  }, 'en')
  const issue = playbookDraftIssue(hydrated) ?? playbookTemplateIssue(hydrated)
  if (issue || hydrated.base !== body.base) throw new Error('invalid_brand_kit')
  const normalized = publishablePlaybookDraft(hydrated, 1, 'kit-export', 'kit-export')
  return playbookKitBody(normalized)
}

export function parseBrandKit(raw: unknown): BrandKit {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_brand_kit')
  scanKeys(raw)
  const value = raw as Record<string, unknown>
  if (Object.keys(value).some(key => !['format', 'version', 'exportedAt', 'profile', 'playbook', 'knowledge'].includes(key)))
    throw new Error('invalid_brand_kit')
  if (value.format !== BRAND_KIT_FORMAT || value.version !== 1) throw new Error('invalid_brand_kit')
  if (typeof value.exportedAt !== 'string' || !value.exportedAt.trim() ||
      value.exportedAt.length > 60 || /[\x00-\x1f]/.test(value.exportedAt))
    throw new Error('invalid_brand_kit')
  if (!value.profile || typeof value.profile !== 'object' || Array.isArray(value.profile))
    throw new Error('invalid_brand_kit')
  const profileRaw = value.profile as Record<string, unknown>
  if (Object.keys(profileRaw).some(key => !(BRAND_KIT_PROFILE_FIELDS as readonly string[]).includes(key)))
    throw new Error('invalid_brand_kit')
  const name = optionalString(profileRaw.name, 240)
  if (!name?.trim() || /[\r\n]/.test(name)) throw new Error('invalid_brand_kit')
  const profile: Partial<Brand> & Pick<Brand, 'name'> = { name }
  const limits: Partial<Record<keyof Brand, number>> = {
    project: 240, market: 240, product: 240, packaging: 240, terminology: 240, signature: 240,
    positioning: 8000, tone: 8000, criteria: 8000, exclusions: 8000, glossary: 4000,
    bannedPhrases: 1200, approvedClaims: 2000,
  }
  for (const [key, max] of Object.entries(limits) as [keyof Brand, number][]) {
    const text = optionalString(profileRaw[key], max)
    if (text !== undefined) (profile as Record<string, unknown>)[key] = text
  }
  if (profileRaw.defaultLanguage !== undefined) {
    if (profileRaw.defaultLanguage !== 'en' && profileRaw.defaultLanguage !== 'zh')
      throw new Error('invalid_brand_kit')
    profile.defaultLanguage = profileRaw.defaultLanguage as Lang
  }
  if (profileRaw.needsFirst !== undefined) {
    if (typeof profileRaw.needsFirst !== 'boolean') throw new Error('invalid_brand_kit')
    profile.needsFirst = profileRaw.needsFirst
  }
  if (profileRaw.playbook !== undefined) {
    if (typeof profileRaw.playbook !== 'string' || !BASES.includes(profileRaw.playbook as Playbook))
      throw new Error('invalid_brand_kit')
    profile.playbook = profileRaw.playbook as Playbook
  }
  const playbook = parsePlaybook(value.playbook)
  const base = playbook?.base ?? profile.playbook ?? 'wholesale'
  if (profile.playbook && profile.playbook !== base) throw new Error('invalid_brand_kit')
  profile.playbook = base
  const knowledgeRaw = value.knowledge ?? []
  if (!Array.isArray(knowledgeRaw) || knowledgeRaw.length > 100) throw new Error('invalid_brand_kit')
  const knowledge: BrandKitKnowledge[] = []
  const seen = new Set<string>()
  for (const item of knowledgeRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('invalid_brand_kit')
    const entry = item as Record<string, unknown>
    if (Object.keys(entry).some(key => !(BRAND_KIT_KNOWLEDGE_FIELDS as readonly string[]).includes(key)))
      throw new Error('invalid_brand_kit')
    if (typeof entry.role !== 'string' || !ROLES.includes(entry.role as KnowledgeRole) ||
        typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 200 ||
        typeof entry.body !== 'string' || !entry.body.trim() || entry.body.length > 4000)
      throw new Error('invalid_brand_kit')
    const owner = optionalString(entry.owner, 240)
    const reviewBy = optionalString(entry.reviewBy, 10)
    if (reviewBy !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(reviewBy))
      throw new Error('invalid_brand_kit')
    const key = `${entry.role}\u0000${entry.title.trim()}\u0000${entry.body.trim()}`
    if (seen.has(key)) continue
    seen.add(key)
    knowledge.push({
      role: entry.role as KnowledgeRole, title: entry.title.trim(), body: entry.body.trim(),
      ...(owner?.trim() ? { owner: owner.trim() } : {}),
      ...(reviewBy ? { reviewBy } : {}),
    })
  }
  return {
    format: BRAND_KIT_FORMAT, version: 1, exportedAt: value.exportedAt,
    profile, playbook, knowledge,
  }
}

export function kitServerPayload(kit: BrandKit): Record<string, unknown> {
  const normalized = parseBrandKit(kit)
  return {
    format: normalized.format, version: 1, exportedAt: normalized.exportedAt,
    profile: normalized.profile, playbook: normalized.playbook, knowledge: normalized.knowledge,
  }
}

function newBrandId() {
  return 'brand-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
}

export function brandFromKit(kit: BrandKit, brandId = newBrandId(), lang: Lang = 'en'): Brand {
  const profile = parseBrandKit(kit).profile
  const name = profile.name.trim()
  return {
    id: brandId,
    name,
    project: profile.project ?? name + (lang === 'zh' ? ' · 市場開拓' : ' · Market development'),
    market: profile.market ?? '', product: profile.product ?? '',
    positioning: profile.positioning ?? '', criteria: profile.criteria ?? '',
    tone: profile.tone ?? '', exclusions: profile.exclusions ?? '',
    packaging: profile.packaging, terminology: profile.terminology,
    glossary: profile.glossary ?? '', signature: profile.signature || name,
    defaultLanguage: profile.defaultLanguage ?? lang,
    bannedPhrases: profile.bannedPhrases ?? '', approvedClaims: profile.approvedClaims ?? '',
    needsFirst: profile.needsFirst, playbook: profile.playbook ?? kit.playbook?.base ?? 'wholesale',
    aiModel: 'mimo-v2.6-flash', aiBudgetUsd: 0,
  }
}

export function roomFromKit(kit: BrandKit, actorId: string, workspaceRole: 'owner' | 'editor' | 'viewer' | undefined,
  lang: Lang = 'en', now = new Date().toISOString()): Room {
  const normalized = parseBrandKit(kit)
  const brand = brandFromKit(normalized, newBrandId(), lang)
  const room: Room = {
    brand, documents: [], knowledgeEntries: [], opportunities: [], followups: [], cadenceEvents: [],
    buyerContacts: [], mailboxItems: [], buyerNotes: [], enabled: true, memories: [],
    threads: [], manual: [], drafts: [], saved: [],
  }
  if (normalized.playbook) {
    const config = publishablePlaybookDraft(playbookDraftFromConfig({
      ...normalized.playbook, version: 1, publishedBy: actorId, publishedAt: now,
    } as PlaybookConfig, lang), 1, actorId, now)
    if (!workspaceRole || workspaceRole === 'owner') {
      room.brand = { ...brand, playbook: config.base, playbookConfig: config }
      room.playbookHistory = [config]
    } else {
      room.brand = { ...brand, playbook: config.base }
      room.playbookProposal = {
        id: crypto.randomUUID(), baseVersion: null, config, authorId: actorId,
        createdAt: now, note: 'Imported from brand kit',
      }
    }
  }
  room.knowledgeEntries = normalized.knowledge.map((entry, index) => ({
    ...entry, id: `kit-${crypto.randomUUID()}-${index}`, sensitive: false,
    status: 'approved' as const, version: 1, authorId: actorId,
    approvedBy: actorId, approvedAt: now,
  }))
  return room
}

export function downloadBrandKit(kit: BrandKit): void {
  if (typeof document === 'undefined') return
  const blob = new Blob([JSON.stringify(kitServerPayload(kit), null, 2) + '\n'], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  const filename = `${(kit.profile.name || 'brand').trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ').slice(0, 80) || 'brand'}-kit.json`
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export type ReadinessKey = 'profile' | 'voice' | 'playbook' | 'sources' | 'knowledge' | 'buyers'
export type BrandReadiness = {
  score: number
  total: number
  status: 'ready' | 'draft' | 'needs_setup'
  checks: Record<ReadinessKey, boolean>
  missing: ReadinessKey[]
  playbookDraft: boolean
}

export function brandReadiness(room: Room, project?: ProjectData, seed?: PlaybookConfig): BrandReadiness {
  const brand = room.brand
  const named = Boolean(brand.name && !['My brand', '我的品牌'].includes(brand.name.trim()))
  const profile = named && Boolean(brand.product?.trim() && brand.market?.trim() &&
    brand.positioning?.trim() && brand.criteria?.trim())
  const voice = Boolean(brand.signature?.trim() && brand.tone?.trim() &&
    (brand.glossary?.trim() || brand.approvedClaims?.trim() || brand.bannedPhrases?.trim()))
  const playbookDraft = Boolean(!brand.playbookConfig && seed)
  const playbook = Boolean(brand.playbookConfig)
  const sources = (room.documents?.length ?? 0) > 0
  const knowledge = (room.knowledgeEntries ?? [])
    .some(entry => entry.status === 'approved' && !entry.sensitive)
  const buyers = (room.manual ?? []).filter(buyer => !isSampleBuyer(buyer)).length
    + (project?.buyers ?? []).filter(buyer => !isSampleBuyer(buyer)).length > 0
  const checks: Record<ReadinessKey, boolean> = { profile, voice, playbook, sources, knowledge, buyers }
  const missing = (Object.keys(checks) as ReadinessKey[]).filter(key => !checks[key])
  const score = Object.values(checks).filter(Boolean).length
  const status = score === 6 ? 'ready' : (!profile || playbookDraft) ? 'draft' : 'needs_setup'
  return { score, total: 6, status, checks, missing, playbookDraft }
}

export function seedFromKit(kit: BrandKit, lang: Lang): PlaybookConfig | undefined {
  if (!kit.playbook) return undefined
  return publishablePlaybookDraft(playbookDraftFromConfig({
    ...kit.playbook, version: 1, publishedBy: 'session', publishedAt: '',
  } as PlaybookConfig, lang), 1, 'session', '')
}

export function seedFromTemplate(template: PlaybookTemplate, lang: Lang): PlaybookConfig {
  return playbookDraftFromTemplate(template, lang)
}
