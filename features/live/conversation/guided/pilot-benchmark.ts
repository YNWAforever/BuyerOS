import type { Brand, Brief, Buyer, DocumentCitation, Lang, Playbook, ProjectData } from './model'
import { DEMO_BUYER_ID } from './model'
import { newDraft, reviewDraft, verifiedTemplate } from './draft-model'
import { handleRequest } from './route'
import { saveDraft, start, type Room, type Thread } from './session'
import { citationLabel, historyFor } from './history'
import { modeSummary, pilotPath } from './pilot-path'
import { summarizeArchiveChange } from './change-summary'
import {
  channelLabel, channelOptions, defaultBuyerQuestion, defaultMeetingQuestions, isRelationshipPlaybook,
  outcomeLabel, previewBuyerName,
} from './playbook-pack'

export const BENCHMARK_CATEGORIES = [
  'planner', 'citation', 'isolation', 'claims', 'draft_preservation', 'translation',
] as const
export type BenchmarkCategory = typeof BENCHMARK_CATEGORIES[number]

export type BenchmarkCaseDefinition = {
  id: string
  title: string
  category: BenchmarkCategory
  base: Playbook | 'all'
  lang: Lang
}

export type BenchmarkCaseResult = BenchmarkCaseDefinition & {
  passed: boolean
  detail: string
}

export type PilotBenchmarkReport = {
  format: 'studio-pilot-benchmark-v1'
  ranAt: string
  mode: 'offline'
  modelCalls: 0
  total: number
  passed: number
  failed: number
  percent: number
  categories: { category: BenchmarkCategory; passed: number; total: number }[]
  cases: BenchmarkCaseResult[]
}

type CaseSpec = BenchmarkCaseDefinition & { check: () => { passed: boolean; detail: string } }

const PRODUCTS: Record<Playbook, string> = {
  wholesale: 'Thai jasmine rice',
  services: 'Forecast model and operating cadence',
  partnership: 'Channel partnership programme',
  agency: 'Campaign retainer',
  saas: 'Forecast workspace',
}

const BUYERS: Buyer[] = [
  {
    id: 'buyer-1', name: 'Harbour Foods', channel: 'w',
    region: { en: 'UK', zh: '英國' },
    signal: { en: 'Evaluating advisory support after a weak forecast cycle.', zh: '預測週期後正評估顧問支援。' },
    question: { en: 'Which outcomes matter most?', zh: '最重視邊啲成果？' },
    date: '2026-12-17', eligibility: 'accepted', version: 1,
  },
  {
    id: 'buyer-2', name: 'Contoso Retail', channel: 'r',
    region: { en: 'UK', zh: '英國' },
    signal: { en: 'Revenue operations lead wants weekly forecast review.', zh: '營運主管想每週覆核預測。' },
    question: { en: 'Who owns the review cadence?', zh: '邊位負責覆核節奏？' },
    date: '2026-12-17', eligibility: 'accepted', version: 1,
  },
]

const BRIEF: Brief = {
  product: PRODUCTS.services, market: 'UK', count: 2, email: true, language: 'en', revision: 1,
}

const DOCUMENT = {
  id: 'doc-1', name: 'northstar-brief.md', kind: 'file' as const, sourceType: 'md' as const,
  date: '2026-12-17', version: 1, characters: 78,
  chunks: [{ id: 'c1', heading: 'Deliverables', text: 'Deliverables include a forecast model and weekly operating cadence.' }],
}

const CITATION: DocumentCitation = {
  docId: 'doc-1', docName: 'northstar-brief.md', sourceType: 'md', docVersion: 1, chunkId: 'c1',
  heading: 'Deliverables', excerpt: 'Forecast model and weekly operating cadence.',
}

function makeBrand(base: Playbook): Brand {
  return {
    id: `brand-${base}`,
    name: 'Northstar Advisory',
    project: 'Pilot workspace',
    product: PRODUCTS[base],
    market: 'UK',
    positioning: 'Clear outcome-led support',
    criteria: 'COOs and finance leaders',
    tone: 'Clear and practical',
    exclusions: 'No guarantees',
    playbook: base,
    signature: 'Northstar Team',
    defaultLanguage: 'en',
  }
}

function makeRoom(base: Playbook): Room {
  return {
    brand: makeBrand(base),
    enabled: true,
    memories: [],
    threads: [],
    drafts: [],
    saved: [],
    manual: [],
    documents: [],
    opportunities: [],
    followups: [],
  }
}

function makeProject(base: Playbook): ProjectData {
  return { brand: makeBrand(base), buyers: BUYERS }
}

function citationThread(room: Room, supported = true, withCitation = true): Thread {
  const assistant = {
    sourceVersion: 1,
    citations: withCitation ? ['document'] : [],
    document: {
      title: 'Brief deliverables', detail: 'Includes a forecast model and weekly operating cadence.',
      supported, ...(withCitation ? { citations: [CITATION] } : {}),
    },
    steps: [
      { action: 'document', status: 'done' }, { action: 'compare', status: 'done' },
      { action: 'draft', status: 'choice' },
    ],
  }
  return {
    ...start(room),
    id: 'thread-1',
    stage: 'shortlist',
    selected: ['buyer-1'],
    source: false,
    sourceIds: ['doc-1'],
    log: [{ by: 'user', text: 'What is in the brief?' }],
    plan: { assistant } as never,
  } as Thread
}

function archiveFor(room: Room) {
  return {
    version: 1 as const, current: room.brand.id, lang: 'en' as const,
    rooms: [room], onboarding: { mode: 'clean' as const, profileConfirmed: true },
  }
}

function check(condition: boolean, detail: string): { passed: boolean; detail: string } {
  return { passed: condition, detail: condition ? 'Passed' : detail }
}

function plannerCase(base: Playbook, lang: Lang): CaseSpec {
  return {
    id: `planner-${base}-${lang}`,
    title: `Plan a bilingual ${base} comparison`,
    category: 'planner',
    base,
    lang,
    check: () => {
      const room = makeRoom(base)
      const prompt = lang === 'en'
        ? 'Compare Harbour Foods and Contoso Retail, then draft an English introduction to the better fit.'
        : '比較 Harbour Foods 同 Contoso Retail，再為較合適嘅一間用廣東話寫封跟進信。'
      const result = handleRequest(start(room), room, [makeProject(base)], lang, prompt)
      const passed = result.stage === 'shortlist' && result.brief.language === lang
        && result.selected.includes('buyer-1') && result.selected.includes('buyer-2')
      return check(passed, `stage=${result.stage}, language=${result.brief.language}, selected=${result.selected.join(',')}`)
    },
  }
}

function relationshipClean(base: Playbook, lang: Lang): boolean {
  if (!isRelationshipPlaybook(base)) return false
  const labels = channelOptions(base, lang).map(option => option.label)
  const question = defaultBuyerQuestion(base)[lang]
  const meetings = defaultMeetingQuestions(base).map(item => item[lang])
  const text = [...labels, question, ...meetings].join(' ')
  return labels.length === 3 && Boolean(question) && meetings.length === 2
    && (lang === 'zh'
      ? !/批發|餐飲|零售|採購|包裝|樣辦|試食/.test(text)
      : !/wholesal|foodservice|retailer|purchas|pack size|packag|samples?|range review/i.test(text))
}

const CASES: CaseSpec[] = [
  ...(['wholesale', 'services', 'partnership', 'agency', 'saas'] as Playbook[]).flatMap(base => [
    plannerCase(base, 'en'), plannerCase(base, 'zh'),
  ]),
  {
    id: 'citation-sourced-en', title: 'A cited document answer completes the sourced step',
    category: 'citation', base: 'services', lang: 'en',
    check: () => {
      const room = { ...makeRoom('services'), documents: [DOCUMENT], threads: [citationThread(makeRoom('services'))] }
      const done = pilotPath(room, { mode: 'clean', profileConfirmed: true }, BUYERS)
        .steps.find(step => step.id === 'sourced')?.done
      return check(Boolean(done), 'sourced step was not marked done for a supported citation')
    },
  },
  {
    id: 'citation-empty-en', title: 'A document without a cited answer is not marked sourced',
    category: 'citation', base: 'services', lang: 'en',
    check: () => {
      const room = { ...makeRoom('services'), documents: [DOCUMENT] }
      const done = pilotPath(room, { mode: 'clean', profileConfirmed: true }, BUYERS)
        .steps.find(step => step.id === 'sourced')?.done
      return check(done === false, 'sourced step was marked done without a citation')
    },
  },
  {
    id: 'citation-history-zh', title: 'A sourced shortlist keeps its exact citation in Cantonese',
    category: 'citation', base: 'services', lang: 'zh',
    check: () => {
      const room = makeRoom('services')
      const result = historyFor(citationThread(room), 'zh', BUYERS)
      const line = result.log.find(entry => entry.citations?.length)
      const label = line?.citations?.[0] ? citationLabel(line.citations[0]) : ''
      return check(Boolean(line) && label === 'northstar-brief.md · Deliverables · c1',
        `citation label was “${label}”`)
    },
  },
  {
    id: 'citation-unsupported-en', title: 'An unsupported answer never creates a citation',
    category: 'citation', base: 'services', lang: 'en',
    check: () => {
      const room = makeRoom('services')
      const thread = {...citationThread(room, false, true),
        plan: {assistant: {steps: [{action: 'document', status: 'done'}], document: {supported: false}}}}
      const result = historyFor(thread as Thread, 'en', BUYERS)
      return check(!result.log.some(entry => entry.citations?.length), 'unsupported answer carried a citation')
    },
  },
  {
    id: 'isolation-labels-en', title: 'Relationship packs avoid wholesale labels in English',
    category: 'isolation', base: 'all', lang: 'en',
    check: () => check((['services', 'partnership', 'agency', 'saas'] as Playbook[]).every(base =>
      relationshipClean(base, 'en')) && !isRelationshipPlaybook('wholesale') && isRelationshipPlaybook('services'),
    'relationship pack labels leaked wholesale vocabulary'),
  },
  {
    id: 'isolation-labels-zh', title: 'Relationship packs avoid wholesale labels in Cantonese',
    category: 'isolation', base: 'all', lang: 'zh',
    check: () => check((['services', 'partnership', 'agency', 'saas'] as Playbook[]).every(base =>
      relationshipClean(base, 'zh')) && (['wholesale', 'services', 'partnership', 'agency', 'saas'] as Playbook[])
      .every(base => channelOptions(base, 'zh').every(option => option.label.trim())),
    'relationship pack labels leaked wholesale Cantonese vocabulary'),
  },
  {
    id: 'isolation-legacy-demo-en', title: 'A legacy demo buyer never enters the shortlist funnel',
    category: 'isolation', base: 'services', lang: 'en',
    check: () => {
      const room = makeRoom('services')
      const legacy = {...BUYERS[0], id: DEMO_BUYER_ID, name: 'Demo buyer'}
      const sampleRoom = {
        ...room, manual: [legacy], threads: [{...start(room), stage: 'shortlist' as const, selected: [DEMO_BUYER_ID]}],
        opportunities: [{id: 'demo', buyerId: DEMO_BUYER_ID, buyerVersion: 1, brandId: room.brand.id,
          name: 'Demo', events: []}],
      }
      const path = pilotPath(sampleRoom, { mode: 'clean', profileConfirmed: true }, [legacy])
      return check(path.steps.find(step => step.id === 'shortlist')?.count === 0
        && path.steps.find(step => step.id === 'opportunity')?.count === 0,
      'legacy demo buyer was counted in shortlist or opportunities')
    },
  },
  {
    id: 'isolation-draft-leak-zh', title: 'A services draft keeps brand-native Cantonese wording',
    category: 'isolation', base: 'services', lang: 'zh',
    check: () => {
      const brand = makeBrand('services')
      const draft = newDraft(brand, BUYERS[0], {...BRIEF, language: 'zh'}, 'intro')
      const text = `${draft.subject}\n${draft.body}`
      return check(!/Golden Resources|Thai rice|泰國米|採購|包裝|樣辦|供應商/.test(text)
        && /團隊，你哋好/.test(draft.body), 'services draft leaked wholesale vocabulary')
    },
  },
  {
    id: 'claims-services-en', title: 'English services drafts avoid unapproved claims',
    category: 'claims', base: 'services', lang: 'en',
    check: () => {
      const brand = makeBrand('services')
      const drafts = (['intro', 'followup', 'objection'] as const)
        .map(kind => newDraft(brand, BUYERS[0], BRIEF, kind))
      const text = drafts.map(draft => `${draft.subject}\n${draft.body}`).join('\n')
      return check(drafts.every(draft => verifiedTemplate(draft, BUYERS[0], brand))
        && !/guarantee|guaranteed|pricing|certified|discount|MOQ|£|\$\d/i.test(text),
      'a generated services draft contained a claim or failed template verification')
    },
  },
  {
    id: 'claims-services-zh', title: 'Cantonese services drafts avoid unapproved claims',
    category: 'claims', base: 'services', lang: 'zh',
    check: () => {
      const brand = makeBrand('services')
      const drafts = (['intro', 'followup', 'objection'] as const)
        .map(kind => newDraft(brand, BUYERS[0], {...BRIEF, language: 'zh'}, kind))
      const text = drafts.map(draft => `${draft.subject}\n${draft.body}`).join('\n')
      return check(drafts.every(draft => verifiedTemplate(draft, BUYERS[0], brand))
        && !/保證|最平|最低價|免費|折扣|認證|必勝|穩賺|£/.test(text),
      'a generated Cantonese services draft contained an unapproved claim')
    },
  },
  {
    id: 'draft-preservation-version-en', title: 'Saving a new draft version preserves the earlier version exactly',
    category: 'draft_preservation', base: 'services', lang: 'en',
    check: () => {
      const brand = makeBrand('services')
      const room = makeRoom('services')
      const draft = {...newDraft(brand, BUYERS[0], BRIEF, 'intro'), version: 0}
      const first = saveDraft(room, draft, 'thread-1')
      const second = saveDraft(first, {...draft, body: `${draft.body}\n\nPS — Keep the forecast review weekly.`}, 'thread-1')
      const before = archiveFor(first)
      const after = archiveFor(second)
      const summary = summarizeArchiveChange(before, after, room.brand.id, (zh, en) => en)
      const prior = first.drafts[0]
      const preserved = second.drafts.some(item => item.id === prior.id && item.body === prior.body
        && item.version === prior.version)
      return check(first.drafts.length === 1 && second.drafts.length === 2 && preserved
        && summary.items.some(item => item === 'Saved 1 draft version'),
      'saving a second draft version did not preserve the earlier version or summary')
    },
  },
  {
    id: 'draft-preservation-manual-zh', title: 'Manual Cantonese additions survive template review',
    category: 'draft_preservation', base: 'services', lang: 'zh',
    check: () => {
      const {signature: _signature, ...baseBrand} = makeBrand('services')
      const brand = baseBrand
      const brief = {...BRIEF, language: 'zh' as const}
      const draft = newDraft(brand, BUYERS[0], brief, 'followup')
      const manual = `${draft.body}\n\n補充：下星期再傾。`
      const updated = {...brand, name: 'Northstar Advisory UK', signature: 'Northstar UK Team'}
      const review = reviewDraft({...draft, body: manual}, BUYERS[0], updated, brief)
      return check(review.proposed.body.endsWith('\n\n補充：下星期再傾。')
        && review.changes.length > 0 && review.unresolved === false,
      'manual addition was dropped, unresolved, or template changes were not detected')
    },
  },
  {
    id: 'translation-services-en-zh', title: 'English relationship outcomes map exactly to Cantonese',
    category: 'translation', base: 'services', lang: 'zh',
    check: () => {
      const labels = [
        outcomeLabel('sample_requested', 'services', 'zh'),
        outcomeLabel('quotation_requested', 'services', 'zh'),
        outcomeLabel('no_response', 'services', 'zh'),
        channelLabel('w', 'services', 'zh'),
      ]
      const summary = modeSummary('simulation')
      return check(labels[0] === '要求會議' && labels[1] === '要求提案' && labels[2] === '冇回覆'
        && labels[3] === '主要買家' && previewBuyerName('zh') === '示例買家'
        && /不會呼叫模型|無模型/.test(summary.detailZh) && /唔會寄出|不會寄出/.test(summary.detailZh)
        && !/批發|餐飲|零售/.test(labels.join(' ')),
      `unexpected Cantonese mapping: ${labels.join(' | ')}`)
    },
  },
  {
    id: 'translation-services-zh-en', title: 'Cantonese relationship outcomes map exactly to English',
    category: 'translation', base: 'services', lang: 'en',
    check: () => {
      const labels = [
        outcomeLabel('sample_requested', 'services', 'en'),
        outcomeLabel('quotation_requested', 'services', 'en'),
        channelLabel('w', 'services', 'en'),
        previewBuyerName('en'),
      ]
      const meetingQuestion = defaultMeetingQuestions('services')[0].en
      const draft = newDraft(makeBrand('services'), BUYERS[0], BRIEF, 'followup')
      return check(labels[0] === 'Meeting requested' && labels[1] === 'Proposal requested'
        && labels[2] === 'Primary buyers' && labels[3] === 'Demo buyer'
        && meetingQuestion === 'Which business outcome should the first phase improve?'
        && verifiedTemplate(draft, BUYERS[0], makeBrand('services'))
        && draft.subject.startsWith('Following up on '),
      `unexpected English mapping: ${labels.join(' | ')}`)
    },
  },
]

export const BENCHMARK_CASE_DEFINITIONS: BenchmarkCaseDefinition[] = CASES.map(({ check: _check, ...definition }) => definition)
export const BENCHMARK_CASE_COUNT = CASES.length

export function runPilotBenchmark(now = new Date()): PilotBenchmarkReport {
  const cases: BenchmarkCaseResult[] = CASES.map(({ check: evaluate, ...definition }) => {
    const result = evaluate()
    return { ...definition, passed: result.passed, detail: result.detail }
  })
  const passed = cases.filter(item => item.passed).length
  const categories = BENCHMARK_CATEGORIES.map(category => {
    const rows = cases.filter(item => item.category === category)
    return { category, passed: rows.filter(item => item.passed).length, total: rows.length }
  })
  return {
    format: 'studio-pilot-benchmark-v1',
    ranAt: now.toISOString(),
    mode: 'offline',
    modelCalls: 0,
    total: cases.length,
    passed,
    failed: cases.length - passed,
    percent: cases.length ? Math.round(100 * passed / cases.length) : 0,
    categories,
    cases,
  }
}
