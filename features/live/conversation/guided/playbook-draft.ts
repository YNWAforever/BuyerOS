import type {
  Brand, Buyer, Lang, LocalText, Playbook, PlaybookConfig, PlaybookCopy, PlaybookGap, PlaybookStage,
  PlaybookTemplate,
} from './model'
import { brandPlaybook, brandSignature } from './model'
import { DEMO_BUYER_ID, isSampleBuyer } from './model'
import type { Room } from './session'
import {
  currentUpdate, defaultActionFor, defaultGapsFor, defaultPlaybookTemplates, gapsFor, gapOrder, opportunityDraft,
  questionFor, renderPlaybookTemplate, resolvePlaybook, stageLabelFor, stageOrder, stages, stagesFor, strategy,
  type Stage,
} from './opportunities'
import { cadenceFor, cadenceStopsFor } from './followup'
import { previewBuyerName } from './playbook-pack'

export const playbookBaseLabels: Record<Playbook, LocalText> = {
  wholesale: { en: 'Wholesale products', zh: '批發產品' },
  services: { en: 'Professional services', zh: '專業服務' },
  partnership: { en: 'Partnership / multi-touch', zh: '夥伴／多渠道' },
  agency: { en: 'Agency / retainer', zh: '代理商／月費服務' },
  saas: { en: 'B2B SaaS sales', zh: 'B2B SaaS 銷售' },
}

const summaries: Record<Playbook, LocalText> = {
  wholesale: { en: 'Product-led outreach with samples and volume qualification.',
    zh: '以產品、樣辦同訂購量為核心嘅跟進流程。' },
  services: { en: 'Outcome-led advisory follow-up focused on scope and stakeholders.',
    zh: '以成果、範圍同持份者為核心嘅專業服務跟進。' },
  partnership: { en: 'Joint value, pilot segments and shared approvals.',
    zh: '共同價值、試點客群同雙方批核。' },
  agency: { en: 'Outcome-led retainer follow-up focused on scope, cycles and approvals.',
    zh: '以成果、範圍、覆核週期同批核為核心嘅月費合作跟進。' },
  saas: { en: 'Use-case, pilot and security review qualification for B2B SaaS.',
    zh: '以使用情景、試點同安全審核為核心嘅 B2B SaaS 銷售流程。' },
}

export type PlaybookPreviewTurn = {
  step: number
  afterDays: number
  goal: string
  question: string
  stageAdjusted?: PlaybookStage
  stage: string
  stageLabel: string
  stageVariants: {stage: PlaybookStage; stageLabel: string; goal: string; question: string}[]
  qualificationQuestion: string
  nextAction: string
  followupSubject: string
  followupBody: string
}

export type PlaybookPreview = {
  buyerName: string
  signature: string
  turns: PlaybookPreviewTurn[]
  stopStages: PlaybookStage[]
  objectionSubject: string
  objectionOpening: string
  objectionQuestion: string
}

const stageKeys = Object.keys(stages) as PlaybookStage[]
const closed = new Set<PlaybookStage>(['won', 'lost'])
const allowedTemplate = /\{opportunity\}/g

function copy(value: PlaybookCopy | undefined, fallback: PlaybookCopy): PlaybookCopy {
  return { en: value?.en ?? fallback.en, zh: value?.zh ?? fallback.zh }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value as Record<string, unknown>).sort().map(key =>
      JSON.stringify(key) + ':' + stableJson((value as Record<string, unknown>)[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function defaultPlaybookDraft(base: Playbook, lang: Lang): PlaybookConfig {
  const stagesForBase = stagesFor(base)
  const gaps = gapsFor(base)
  const cadence = cadenceFor(base)
  return {
    base,
    name: playbookBaseLabels[base][lang],
    version: 1,
    visibleStages: stagesForBase,
    stageLabels: Object.fromEntries(stagesForBase.map(stage => [stage, { ...stages[stage] }])) as
      Partial<Record<PlaybookStage, PlaybookCopy>>,
    stageGaps: Object.fromEntries(stagesForBase.map(stage => [stage, defaultGapsFor(base, stage)])) as
      Partial<Record<PlaybookStage, PlaybookGap[]>>,
    gapQuestions: Object.fromEntries(gaps.map(gap => [gap, { ...questionFor(base, gap) }])) as
      Partial<Record<PlaybookGap, PlaybookCopy>>,
    gapActions: Object.fromEntries(gaps.map(gap => [gap, { ...defaultActionFor(base, gap) }])) as
      Partial<Record<PlaybookGap, PlaybookCopy>>,
    cadence: cadence.map(item => ({
      step: item.step, afterDays: item.afterDays, channel: 'email',
      goal: { ...item.goal }, question: { ...item.question },
    })),
    templates: defaultPlaybookTemplates(),
    summary: summaries[base][lang],
    publishedBy: 'session',
    publishedAt: '',
  }
}

function hydrate(source: PlaybookConfig, base: Playbook, lang: Lang): PlaybookConfig {
  const defaults = defaultPlaybookDraft(base, lang)
  const visible = stagesFor(base).filter(stage => source.visibleStages.includes(stage))
  const allowedStages = visible.length ? visible : defaults.visibleStages
  const allowedGaps = gapsFor(base)
  return {
    base,
    version: source.version ?? defaults.version,
    publishedBy: source.publishedBy ?? defaults.publishedBy,
    publishedAt: source.publishedAt ?? defaults.publishedAt,
    visibleStages: allowedStages,
    stageLabels: Object.fromEntries(allowedStages.map(stage => [
      stage, copy(source.stageLabels?.[stage], defaults.stageLabels[stage] ?? stages[stage]),
    ])) as Partial<Record<PlaybookStage, PlaybookCopy>>,
    stageGaps: Object.fromEntries(allowedStages.map(stage => [
      stage, closed.has(stage) ? [] : (source.stageGaps?.[stage] ?? defaults.stageGaps?.[stage] ?? []),
    ])) as Partial<Record<PlaybookStage, PlaybookGap[]>>,
    gapQuestions: Object.fromEntries(allowedGaps.map(gap => [
      gap, copy(source.gapQuestions?.[gap], defaults.gapQuestions?.[gap] ?? questionFor(base, gap)),
    ])) as Partial<Record<PlaybookGap, PlaybookCopy>>,
    gapActions: Object.fromEntries(allowedGaps.map(gap => [
      gap, copy(source.gapActions?.[gap], defaults.gapActions?.[gap] ?? defaultActionFor(base, gap)),
    ])) as Partial<Record<PlaybookGap, PlaybookCopy>>,
    cadence: source.cadence?.length === 4
      ? source.cadence.map((item, index) => {
          const variants = (item.stageCopy ?? [])
            .filter(variant => allowedStages.includes(variant.stage) && !closed.has(variant.stage))
            .map(variant => ({
              stage: variant.stage, goal: copy(variant.goal, defaults.cadence[index].goal),
              question: copy(variant.question, defaults.cadence[index].question),
            }))
          return {
            step: index + 1, afterDays: item.afterDays, channel: 'email' as const,
            goal: copy(item.goal, defaults.cadence[index].goal),
            question: copy(item.question, defaults.cadence[index].question),
            ...(variants.length ? { stageCopy: variants } : {}),
          }
        })
      : defaults.cadence,
    templates: {
      followup: {
        subject: copy(source.templates?.followup?.subject, defaults.templates.followup.subject),
        opening: copy(source.templates?.followup?.opening, defaults.templates.followup.opening),
      },
      objection: {
        subject: copy(source.templates?.objection?.subject, defaults.templates.objection.subject),
        opening: copy(source.templates?.objection?.opening, defaults.templates.objection.opening),
      },
    },
    summary: source.summary ?? defaults.summary,
    name: source.name ?? defaults.name,
    ...(source.cadenceStops?.length ? {
      cadenceStops: [...new Set(source.cadenceStops)].filter(stage =>
        allowedStages.includes(stage) && !closed.has(stage) && stage !== 'identified'),
    } : {}),
  }
}

export function playbookDraftFromBrand(brand: Brand, lang: Lang): PlaybookConfig {
  const base = brandPlaybook(brand)
  return brand.playbookConfig ? hydrate(brand.playbookConfig, brand.playbookConfig.base, lang)
    : defaultPlaybookDraft(base, lang)
}

export function playbookDraftFromConfig(config: PlaybookConfig, lang: Lang): PlaybookConfig {
  return hydrate(config, config.base, lang)
}

export function playbookDraftFromTemplate(template: PlaybookTemplate, lang: Lang): PlaybookConfig {
  const body = clone(template)
  return hydrate({
    ...defaultPlaybookDraft(template.base, lang),
    ...body,
    name: template.name,
    summary: template.summary,
    base: template.base,
    version: 1,
    publishedBy: 'session',
    publishedAt: '',
  } as PlaybookConfig, template.base, lang)
}

export function templateFromDraft(draft: PlaybookConfig, name: string, summary: string,
  id: string, actorId: string, createdAt: string): PlaybookTemplate {
  const normalized = publishablePlaybookDraft({ ...draft, name, summary }, 1, actorId, createdAt)
  return {
    id,
    name: normalized.name,
    summary: normalized.summary,
    base: normalized.base,
    visibleStages: normalized.visibleStages,
    stageLabels: normalized.stageLabels,
    stageGaps: normalized.stageGaps,
    gapQuestions: normalized.gapQuestions,
    gapActions: normalized.gapActions,
    cadence: normalized.cadence,
    ...(normalized.cadenceStops?.length ? {cadenceStops: normalized.cadenceStops} : {}),
    templates: normalized.templates,
    createdBy: actorId || 'session',
    createdAt: createdAt || new Date().toISOString(),
  }
}

export function nextPlaybookVersion(brand: Brand, history: PlaybookConfig[] = []): number {
  const versions = history.map(item => item.version)
  if (brand.playbookConfig) versions.push(brand.playbookConfig.version)
  return Math.max(0, ...versions) + 1
}

export function playbookTemplateIssue(config: PlaybookConfig): string | null {
  const templates = config.templates
  for (const kind of ['followup', 'objection'] as const) {
    for (const field of ['subject', 'opening'] as const) {
      for (const language of ['en', 'zh'] as const) {
        const value = templates[kind][field][language].trim()
        if (!value) return 'template_required'
        const stripped = value.replace(allowedTemplate, '')
        if (stripped.includes('{') || stripped.includes('}')) return 'template_placeholder'
      }
    }
  }
  return null
}

export type PlaybookDiff = {
  baseChanged: boolean
  profileChanged: boolean
  stagesAdded: PlaybookStage[]
  stagesRemoved: PlaybookStage[]
  stageLabelsChanged: PlaybookStage[]
  stageGapsChanged: PlaybookStage[]
  gapActionsChanged: PlaybookGap[]
  gapQuestionsChanged: PlaybookGap[]
  cadenceChanged: number[]
  cadenceStopsChanged: boolean
  templatesChanged: ('followup' | 'objection')[]
  changed: boolean
}

export function playbookDiff(before: PlaybookConfig, after: PlaybookConfig): PlaybookDiff {
  const left = publishablePlaybookDraft(before, before.version, 'diff', '')
  const right = publishablePlaybookDraft(after, after.version, 'diff', '')
  const visibleLeft = new Set(left.visibleStages)
  const visibleRight = new Set(right.visibleStages)
  const stagesAdded = right.visibleStages.filter(stage => !visibleLeft.has(stage))
  const stagesRemoved = left.visibleStages.filter(stage => !visibleRight.has(stage))
  const stageLabelsChanged = stageOrder.filter(stage => visibleLeft.has(stage) && visibleRight.has(stage)
    && stableJson(left.stageLabels[stage] ?? null) !== stableJson(right.stageLabels[stage] ?? null)) as PlaybookStage[]
  const stageGapsChanged = stageOrder.filter(stage => visibleLeft.has(stage) && visibleRight.has(stage)
    && stableJson(left.stageGaps[stage] ?? []) !== stableJson(right.stageGaps[stage] ?? [])) as PlaybookStage[]
  const gapOrderAll = gapOrder
  const gapActionsChanged = gapOrderAll.filter(gap =>
    stableJson(left.gapActions[gap] ?? null) !== stableJson(right.gapActions[gap] ?? null))
  const gapQuestionsChanged = gapOrderAll.filter(gap =>
    stableJson(left.gapQuestions[gap] ?? null) !== stableJson(right.gapQuestions[gap] ?? null))
  const cadenceChanged = left.cadence.map((item, index) =>
    stableJson(item) === stableJson(right.cadence[index]) ? -1 : index + 1).filter(index => index > 0)
  const cadenceStopsChanged = stableJson(left.cadenceStops ?? []) !== stableJson(right.cadenceStops ?? [])
  const templatesChanged = (['followup', 'objection'] as const).filter(kind =>
    stableJson(left.templates[kind]) !== stableJson(right.templates[kind]))
  const baseChanged = left.base !== right.base
  const profileChanged = left.name !== right.name || left.summary !== right.summary
  const changed = baseChanged || profileChanged || stagesAdded.length > 0 || stagesRemoved.length > 0
    || stageLabelsChanged.length > 0 || stageGapsChanged.length > 0 || gapActionsChanged.length > 0
    || gapQuestionsChanged.length > 0 || cadenceChanged.length > 0 || templatesChanged.length > 0
    || cadenceStopsChanged
  return { baseChanged, profileChanged, stagesAdded, stagesRemoved, stageLabelsChanged, stageGapsChanged,
    gapActionsChanged, gapQuestionsChanged, cadenceChanged, cadenceStopsChanged, templatesChanged, changed }
}

export type PlaybookWarning = 'banned_phrase' | 'claim_review' | 'language_mismatch'
  | 'question_punctuation' | 'missing_opportunity_token'

const claimPattern = /\b(?:guarantee\w*|warrant\w*|certif\w*|organic|in stock|available|lowest price|discount|free delivery|lead[ -]time|award[ -]winning)\b|保證|認證|有機|現貨|有貨|最低價|折扣|免運費|交貨期|獲獎/gi

export function playbookWarnings(config: PlaybookConfig, brand: Brand): PlaybookWarning[] {
  const found = new Set<PlaybookWarning>()
  const banned = (brand.bannedPhrases ?? '').split(/[\n,，;；]+/).map(item => item.trim()).filter(item => item.length >= 2)
  const approved = (brand.approvedClaims ?? '').toLowerCase()
  const entries: { value: string; lang: 'en' | 'zh'; copy: boolean; question?: boolean; followupRequired?: boolean }[] = []
  for (const kind of ['followup', 'objection'] as const) {
    for (const field of ['subject', 'opening'] as const) {
      for (const lang of ['en', 'zh'] as const) {
        entries.push({ value: config.templates[kind][field][lang], lang, copy: true,
          followupRequired: kind === 'followup' })
      }
    }
  }
  for (const item of config.cadence) {
    for (const lang of ['en', 'zh'] as const) {
      entries.push({ value: item.goal[lang], lang, copy: true })
      entries.push({ value: item.question[lang], lang, copy: true, question: true })
    }
    for (const variant of item.stageCopy ?? []) {
      for (const lang of ['en', 'zh'] as const) {
        entries.push({ value: variant.goal[lang], lang, copy: true })
        entries.push({ value: variant.question[lang], lang, copy: true, question: true })
      }
    }
  }
  for (const gap of gapOrder) {
    for (const lang of ['en', 'zh'] as const) {
      const action = config.gapActions[gap]?.[lang]
      const question = config.gapQuestions[gap]?.[lang]
      if (action !== undefined) entries.push({ value: action, lang, copy: true })
      if (question !== undefined) entries.push({ value: question, lang, copy: true, question: true })
    }
  }
  for (const stage of stageOrder) {
    for (const lang of ['en', 'zh'] as const) {
      const label = config.stageLabels[stage]?.[lang]
      if (label !== undefined) entries.push({ value: label, lang, copy: true })
    }
  }
  entries.push({ value: config.name, lang: 'en', copy: false }, { value: config.summary, lang: 'en', copy: false })
  for (const entry of entries) {
    const text = entry.value ?? ''
    const lower = text.toLowerCase()
    if (banned.some(phrase => lower.includes(phrase.toLowerCase()))) found.add('banned_phrase')
    for (const match of text.matchAll(claimPattern)) {
      if (!approved.includes(match[0].toLowerCase())) found.add('claim_review')
    }
    if (entry.copy) {
      if (entry.lang === 'en' && /\p{Script=Han}/u.test(text)) found.add('language_mismatch')
      if (entry.lang === 'zh' && text.trim() && !/\p{Script=Han}/u.test(text)) found.add('language_mismatch')
    }
    if (entry.question && text.trim() && !/[?？]$/.test(text.trim())) found.add('question_punctuation')
    if (entry.followupRequired && !text.includes('{opportunity}')) found.add('missing_opportunity_token')
  }
  return (['banned_phrase', 'claim_review', 'language_mismatch', 'question_punctuation',
    'missing_opportunity_token'] as PlaybookWarning[]).filter(code => found.has(code))
}

export type PlaybookImpactRow = {
  version: number | null
  name?: string | null
  base: Playbook
  active: boolean
  opportunities: number
  outreach: number
  responses: number
  samples: number
  quotes: number
  won: number
  replyRate: number
  eligible: boolean
}

export type PlaybookImpactSummary = {
  minimumSample: number
  associationOnly: true
  versions: PlaybookImpactRow[]
}

export function playbookImpact(room: Room): PlaybookImpactSummary {
  const sampleBuyers = new Set<string>([DEMO_BUYER_ID])
  for (const buyer of room.manual ?? []) if (isSampleBuyer(buyer)) sampleBuyers.add(buyer.id)
  const history = room.playbookHistory ?? []
  const activeVersion = room.brand.playbookConfig?.version ?? null
  const buckets = new Map<number | null, PlaybookImpactRow>()
  for (const item of history) {
    buckets.set(item.version, {
      version: item.version, name: item.name, base: item.base, active: item.version === activeVersion,
      opportunities: 0, outreach: 0, responses: 0, samples: 0, quotes: 0, won: 0, replyRate: 0, eligible: false,
    })
  }
  const outcomes = new Map<string, string>()
  for (const record of room.followups ?? []) {
    if (record.status === 'done' && record.result) outcomes.set(record.dealId, record.result)
  }
  for (const deal of room.opportunities ?? []) {
    if (deal.brandId !== room.brand.id) continue
    if (sampleBuyers.has(deal.buyerId)) continue
    const key = typeof deal.playbookVersion === 'number' ? deal.playbookVersion : null
    if (!buckets.has(key)) {
      buckets.set(key, {
        version: key, name: null, base: brandPlaybook(room.brand), active: key === activeVersion,
        opportunities: 0, outreach: 0, responses: 0, samples: 0, quotes: 0, won: 0, replyRate: 0, eligible: false,
      })
    }
    const stats = buckets.get(key)!
    stats.opportunities += 1
    const outcome = outcomes.get(deal.id)
    if (outcome) {
      stats.outreach += 1
      if (!['sent', 'no_response'].includes(outcome)) stats.responses += 1
      if (outcome === 'sample_requested') stats.samples += 1
      if (outcome === 'quotation_requested') stats.quotes += 1
    }
    if (currentUpdate(deal)?.stage === 'won' || outcome === 'won') stats.won += 1
  }
  const versions = [...buckets.values()].map(stats => ({
    ...stats,
    replyRate: stats.outreach ? Math.round(100 * stats.responses / stats.outreach) : 0,
    eligible: stats.opportunities >= 3 && stats.outreach >= 3,
  })).sort((left, right) => (left.version === null ? 1 : 0) - (right.version === null ? 1 : 0)
    || (right.version ?? 0) - (left.version ?? 0))
  return { minimumSample: 3, associationOnly: true, versions }
}

export type MigrationFlag = 'stage_hidden' | 'gaps_changed' | 'cadence_changed' | 'templates_changed'
export type MigrationItem = {
  dealId: string
  name: string
  currentVersion?: number
  currentLabel: string
  targetVersion: number
  stage?: Stage
  stageLabel?: string
  flags: MigrationFlag[]
  eligible: boolean
}

export function migrationPreview(room: Room, lang: Lang = 'en'): { targetVersion?: number; items: MigrationItem[] } {
  const active = room.brand.playbookConfig
  if (!active) return { items: [] }
  const targetStages = stagesFor(active)
  const targetCadence = stableJson(cadenceFor(active))
  const targetStops = stableJson(cadenceStopsFor(active))
  const targetTemplates = stableJson(active.templates ?? defaultPlaybookTemplates())
  const allowed = gapsFor(active)
  const items: MigrationItem[] = []
  const sampleBuyers = new Set<string>([DEMO_BUYER_ID])
  for (const buyer of room.manual ?? []) if (isSampleBuyer(buyer)) sampleBuyers.add(buyer.id)
  for (const deal of room.opportunities ?? []) {
    if (deal.brandId !== room.brand.id || deal.playbookVersion === active.version) continue
    if (sampleBuyers.has(deal.buyerId)) continue
    const source = resolvePlaybook(room, deal)
    const update = currentUpdate(deal)
    const flags: MigrationFlag[] = []
    if (update && !targetStages.includes(update.stage)) flags.push('stage_hidden')
    if (update) {
      const targetGaps = defaultGapsFor(active, update.stage)
      if (update.gaps.some(gap => !allowed.includes(gap) || !targetGaps.includes(gap))) flags.push('gaps_changed')
    }
    if (stableJson(cadenceFor(source)) !== targetCadence || stableJson(cadenceStopsFor(source)) !== targetStops)
      flags.push('cadence_changed')
    const sourceTemplates = stableJson(source.config?.templates ?? defaultPlaybookTemplates())
    if (sourceTemplates !== targetTemplates) flags.push('templates_changed')
    items.push({
      dealId: deal.id,
      name: deal.name,
      currentVersion: deal.playbookVersion,
      currentLabel: source.version ? `${source.name ?? 'Playbook'} · v${source.version}`
        : (lang === 'zh' ? '內建流程' : 'Built-in playbook'),
      targetVersion: active.version,
      stage: update?.stage,
      stageLabel: update ? stageLabelFor(update.stage, lang, source) : undefined,
      flags,
      eligible: !flags.includes('stage_hidden'),
    })
  }
  return { targetVersion: active.version, items }
}

export type PlaybookTemplateExport = {
  format: 'buyeros-playbook-template-v1'
  templates: Omit<PlaybookTemplate, 'id' | 'createdBy' | 'createdAt'>[]
}

export function templateExportPayload(template: PlaybookTemplate): PlaybookTemplateExport {
  return {
    format: 'buyeros-playbook-template-v1',
    templates: [{
      name: template.name, summary: template.summary, base: template.base,
      visibleStages: template.visibleStages, stageLabels: template.stageLabels, stageGaps: template.stageGaps,
      gapQuestions: template.gapQuestions, gapActions: template.gapActions,
      cadence: template.cadence, templates: template.templates,
      ...(template.cadenceStops?.length ? {cadenceStops: template.cadenceStops} : {}),
    }],
  }
}

export function parsePlaybookTemplateImport(raw: unknown): Omit<PlaybookTemplate, 'id' | 'createdBy' | 'createdAt'>[] {
  if (!raw || typeof raw !== 'object') throw new Error('invalid_template_import')
  const value = raw as Record<string, unknown>
  if (value.format !== undefined && value.format !== 'buyeros-playbook-template-v1')
    throw new Error('invalid_template_import')
  const list = Array.isArray(value.templates) ? value.templates
    : (typeof value.base === 'string' && typeof value.name === 'string' ? [value] : null)
  if (!list || !list.length || list.length > 50) throw new Error('invalid_template_import')
  return list.map(item => {
    if (!item || typeof item !== 'object') throw new Error('invalid_template_import')
    const entry = item as Record<string, unknown>
    const base = entry.base
    if (typeof base !== 'string' || !(base in playbookBaseLabels)) throw new Error('invalid_template_import')
    if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 240
        || typeof entry.summary !== 'string' || !entry.summary.trim() || entry.summary.length > 240)
      throw new Error('invalid_template_import')
    if (!Array.isArray(entry.visibleStages) || !Array.isArray(entry.cadence) || entry.cadence.length !== 4)
      throw new Error('invalid_template_import')
    if (!entry.templates || typeof entry.templates !== 'object') throw new Error('invalid_template_import')
    return {
      name: entry.name.trim(), summary: entry.summary.trim(), base: base as Playbook,
      visibleStages: clone(entry.visibleStages) as PlaybookStage[],
      stageLabels: clone((entry.stageLabels as object) ?? {}) as Partial<Record<PlaybookStage, PlaybookCopy>>,
      stageGaps: clone((entry.stageGaps as object) ?? {}) as Partial<Record<PlaybookStage, PlaybookGap[]>>,
      gapQuestions: clone((entry.gapQuestions as object) ?? {}) as Partial<Record<PlaybookGap, PlaybookCopy>>,
      gapActions: clone((entry.gapActions as object) ?? {}) as Partial<Record<PlaybookGap, PlaybookCopy>>,
      cadence: clone(entry.cadence) as PlaybookConfig['cadence'],
      templates: clone(entry.templates) as PlaybookConfig['templates'],
      ...(Array.isArray(entry.cadenceStops) ? {
        cadenceStops: clone(entry.cadenceStops).filter(stage =>
          typeof stage === 'string' && stageKeys.includes(stage as PlaybookStage)) as PlaybookStage[],
      } : {}),
    }
  })
}

export function downloadPlaybookTemplate(template: PlaybookTemplate): void {
  if (typeof document === 'undefined') return
  const blob = new Blob([JSON.stringify(templateExportPayload(template), null, 2) + '\n'], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${template.name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').slice(0, 80) || 'playbook'}.json`
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function playbookDraftIssue(config: PlaybookConfig): string | null {
  if (!config.name.trim() || !config.summary.trim()) return 'profile_required'
  const visible = stageKeys.filter(stage => config.visibleStages.includes(stage))
  if (!(['identified', 'won', 'lost'] as PlaybookStage[]).every(stage => visible.includes(stage))) return 'stages_required'
  if (config.cadence.length !== 4) return 'cadence_required'
  for (const [index, item] of config.cadence.entries()) {
    if (item.step !== index + 1 || item.channel !== 'email') return 'cadence_required'
    if (!Number.isInteger(item.afterDays) || item.afterDays < (index === 0 ? 0 : 1) || item.afterDays > 30)
      return 'cadence_days'
    for (const language of ['en', 'zh'] as const) {
      if (!item.goal[language].trim() || !item.question[language].trim()) return 'cadence_copy'
    }
    const variants = item.stageCopy ?? []
    if (variants.length > 4 || new Set(variants.map(variant => variant.stage)).size !== variants.length)
      return 'cadence_stage_copy'
    for (const variant of variants) {
      if (!visible.includes(variant.stage) || closed.has(variant.stage)) return 'cadence_stage_copy'
      for (const language of ['en', 'zh'] as const) {
        if (!variant.goal[language]?.trim() || !variant.question[language]?.trim()) return 'cadence_stage_copy'
      }
    }
  }
  const stops = config.cadenceStops ?? []
  if (new Set(stops).size !== stops.length ||
      stops.some(stage => !visible.includes(stage) || closed.has(stage) || stage === 'identified'))
    return 'cadence_stops'
  for (const stage of visible) {
    for (const language of ['en', 'zh'] as const) {
      if (!config.stageLabels[stage]?.[language]?.trim()) return 'stage_label'
    }
  }
  const allowed = new Set(gapsFor(config.base))
  for (const stage of visible) {
    if (closed.has(stage) && (config.stageGaps[stage]?.length ?? 0) > 0) return 'stage_gaps'
    if ((config.stageGaps[stage] ?? []).some(gap => !allowed.has(gap))) return 'stage_gaps'
  }
  for (const gap of allowed) {
    for (const language of ['en', 'zh'] as const) {
      if (!config.gapQuestions[gap]?.[language]?.trim() || !config.gapActions[gap]?.[language]?.trim())
        return 'gap_copy'
    }
  }
  return playbookTemplateIssue(config)
}

export function publishablePlaybookDraft(config: PlaybookConfig, version: number,
  actorId: string, publishedAt: string): PlaybookConfig {
  const visible = stageKeys.filter(stage => config.visibleStages.includes(stage))
  const visibleSet = new Set(visible)
  const allowed = gapsFor(config.base)
  return {
    base: config.base,
    version,
    visibleStages: visible,
    stageLabels: Object.fromEntries(visible.map(stage => [
      stage, { en: config.stageLabels[stage]?.en.trim() ?? stages[stage].en,
        zh: config.stageLabels[stage]?.zh.trim() ?? stages[stage].zh },
    ])) as Partial<Record<PlaybookStage, PlaybookCopy>>,
    stageGaps: Object.fromEntries(visible.map(stage => [
      stage, closed.has(stage) ? [] : gapOrder.filter(gap =>
        (config.stageGaps[stage] ?? []).includes(gap) && (allowed as PlaybookGap[]).includes(gap)),
    ])) as Partial<Record<PlaybookStage, PlaybookGap[]>>,
    gapQuestions: Object.fromEntries(allowed.map(gap => [
      gap, { en: config.gapQuestions[gap]?.en.trim() ?? '', zh: config.gapQuestions[gap]?.zh.trim() ?? '' },
    ])) as Partial<Record<PlaybookGap, PlaybookCopy>>,
    gapActions: Object.fromEntries(allowed.map(gap => [
      gap, { en: config.gapActions[gap]?.en.trim() ?? '', zh: config.gapActions[gap]?.zh.trim() ?? '' },
    ])) as Partial<Record<PlaybookGap, PlaybookCopy>>,
    cadence: config.cadence.slice(0, 4).map((item, index) => ({
      step: index + 1, afterDays: item.afterDays, channel: 'email',
      goal: { en: item.goal.en.trim(), zh: item.goal.zh.trim() },
      question: { en: item.question.en.trim(), zh: item.question.zh.trim() },
      ...(item.stageCopy?.length ? {
        stageCopy: stageKeys.filter(stage => visibleSet.has(stage) && !closed.has(stage) &&
          item.stageCopy!.some(variant => variant.stage === stage)).map(stage => {
            const variant = item.stageCopy!.find(entry => entry.stage === stage)!
            return {
              stage,
              goal: {en: variant.goal.en.trim(), zh: variant.goal.zh.trim()},
              question: {en: variant.question.en.trim(), zh: variant.question.zh.trim()},
            }
          }),
      } : {}),
    })),
    ...(config.cadenceStops?.length ? {
      cadenceStops: stageKeys.filter(stage => visibleSet.has(stage) && !closed.has(stage) &&
        stage !== 'identified' && config.cadenceStops!.includes(stage)),
    } : {}),
    templates: {
      followup: {
        subject: { en: config.templates.followup.subject.en.trim(), zh: config.templates.followup.subject.zh.trim() },
        opening: { en: config.templates.followup.opening.en.trim(), zh: config.templates.followup.opening.zh.trim() },
      },
      objection: {
        subject: { en: config.templates.objection.subject.en.trim(), zh: config.templates.objection.subject.zh.trim() },
        opening: { en: config.templates.objection.opening.en.trim(), zh: config.templates.objection.opening.zh.trim() },
      },
    },
    name: config.name.trim(),
    summary: config.summary.trim(),
    publishedBy: actorId || 'session',
    publishedAt: publishedAt || new Date().toISOString(),
  }
}

export function playbookPreview(config: PlaybookConfig, brand: Brand, lang: Lang): PlaybookPreview {
  const draft = publishablePlaybookDraft(config, config.version, 'session', config.publishedAt)
  const previewBrand: Brand = { ...brand, playbook: draft.base, playbookConfig: draft }
  const buyer: Buyer = {
    id: 'preview-buyer', name: previewBuyerName(lang), channel: 'w',
    region: { en: 'Sample market', zh: '示例市場' },
    signal: { en: 'Wants to review the proposal', zh: '想了解方案內容' },
    question: { en: 'Who reviews the proposal?', zh: '邊位會批閱方案？' },
    date: '2026-12-16', eligibility: 'accepted', version: 1, unclassified: false,
  }
  const activeStages = stagesFor(draft).filter(stage => !closed.has(stage))
  const baseRoom: Room = {
    brand: previewBrand, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [],
    opportunities: [], playbookHistory: [draft],
  }
  const opportunityName = lang === 'zh' ? '示例商機' : 'Sample opportunity'
  const turns = draft.cadence.map((step, index) => {
    const stage = activeStages[Math.min(index, activeStages.length - 1)] ?? 'identified'
    const gaps = defaultGapsFor(draft, stage)
    const gap = gaps[0] ?? ('needs' as PlaybookGap)
    const update = {
      id: 'preview-update', date: '2026-12-16T00:00:00Z', kind: 'update' as const, stage,
      note: lang === 'zh' ? '示例買家回覆，等待下一步。' : 'Demo buyer reply awaiting the next step.',
      requirements: '', questions: '', action: '', timing: '', gaps, topics: [],
    }
    const playbook = resolvePlaybook(baseRoom, { playbookVersion: draft.version })
    update.action = strategy(update, lang, gap, playbook).action
    const deal = {
      id: 'preview-deal', buyerId: buyer.id, buyerVersion: 1, brandId: brand.id,
      playbookVersion: draft.version, name: opportunityName, events: [update],
    }
    const room = { ...baseRoom, opportunities: [deal] }
    const followup = opportunityDraft(room, buyer, deal, lang)
    const staged = cadenceFor(draft, stage)[index] ?? step
    return {
      step: step.step,
      afterDays: step.afterDays,
      goal: staged.goal[lang],
      question: staged.question[lang],
      ...(staged.stageApplied ? {stageAdjusted: staged.stageApplied} : {}),
      stage,
      stageLabel: stageLabelFor(stage, lang, draft),
      stageVariants: (step.stageCopy ?? []).map(variant => ({
        stage: variant.stage, stageLabel: stageLabelFor(variant.stage, lang, draft),
        goal: variant.goal[lang], question: variant.question[lang],
      })),
      qualificationQuestion: questionFor(draft, gap)[lang],
      nextAction: update.action,
      followupSubject: followup.subject,
      followupBody: followup.body,
    }
  })
  const objection = draft.templates.objection
  const objectionGap = defaultGapsFor(draft, activeStages[0] ?? 'identified')[0] ?? 'needs'
  return {
    buyerName: buyer.name,
    signature: brandSignature(brand),
    turns,
    stopStages: [...(draft.cadenceStops ?? [])],
    objectionSubject: renderPlaybookTemplate(objection.subject[lang], opportunityName),
    objectionOpening: renderPlaybookTemplate(objection.opening[lang], opportunityName),
    objectionQuestion: questionFor(draft, objectionGap)[lang],
  }
}
