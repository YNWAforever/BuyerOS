import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
        for (const extension of ['.ts', '.tsx']) {
          try { return next(specifier + extension, context) } catch {}
        }
      }
      throw error
    }
  },
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: '' }
    if (!/\.tsx?$/.test(url)) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    return { format: 'module', shortCircuit: true, source }
  },
})

const {
  BRAND_KIT_FORMAT, brandKitFromRoom, brandReadiness, parseBrandKit, roomFromKit, seedFromTemplate,
} = await import('../features/live/conversation/guided/brand-kit.ts')
const {
  defaultPlaybookDraft, playbookDiff, playbookDraftFromConfig, playbookDraftIssue, playbookPreview,
  playbookWarnings, playbookTemplateIssue, publishablePlaybookDraft, templateFromDraft,
} = await import('../features/live/conversation/guided/playbook-draft.ts')
const { recallSearch, recallCounts } = await import('../features/live/conversation/guided/recall.ts')
const {
  cadenceFor, cadenceState, cadenceStopsFor, pauseCadence, sequencePreview, skipCadence,
} = await import('../features/live/conversation/guided/followup.ts')
const { BrandPortfolioStudio, BrandSwitcher } = await import('../features/live/conversation/guided/brand-studio.tsx')
const { RecallPanel } = await import('../features/live/conversation/guided/recall-panel.tsx')
const { SequencePreview } = await import('../features/live/conversation/guided/sequence-preview.tsx')
const { PlaybookStudio } = await import('../features/live/conversation/guided/settings.tsx')

const labels = {
  identified: { en: 'Identified', zh: '已識別' },
  contacted: { en: 'Contacted', zh: '已聯絡' },
  interested: { en: 'Interested', zh: '有興趣' },
  discovery: { en: 'Discovery', zh: '需求了解' },
  proposal: { en: 'Proposal', zh: '方案提案' },
  negotiation: { en: 'Negotiation', zh: '洽談' },
  won: { en: 'Won', zh: '成交' },
  lost: { en: 'Lost', zh: '失敗' },
}
const gaps = ['needs', 'scope', 'approver', 'timing', 'budget', 'decision', 'terms']
const copy = (text) => ({ en: text, zh: text })
const baseCopy = (text) => ({ en: text, zh: `中譯 ${text}` })

function playbook(version = 1, overrides = {}) {
  const visible = ['identified', 'contacted', 'interested', 'discovery', 'proposal', 'negotiation', 'won', 'lost']
  return {
    base: 'services', name: `Northstar playbook v${version}`, summary: 'Advisory follow-up', version,
    visibleStages: visible,
    stageLabels: Object.fromEntries(visible.map(stage => [stage, labels[stage]])),
    stageGaps: Object.fromEntries(visible.map(stage => [stage, ['won', 'lost'].includes(stage) ? [] : ['scope']])),
    gapQuestions: Object.fromEntries(gaps.map(gap => [gap, baseCopy(`What about ${gap}?`)])),
    gapActions: Object.fromEntries(gaps.map(gap => [gap, baseCopy(`Confirm ${gap}`)])),
    cadence: [0, 3, 7, 14].map((afterDays, index) => ({
      step: index + 1, afterDays, channel: 'email',
      goal: baseCopy(`Goal v${version} step ${index + 1}`),
      question: baseCopy(`Question v${version} step ${index + 1}?`),
    })),
    cadenceStops: ['proposal'],
    templates: {
      followup: { subject: baseCopy(`Checking in on {opportunity} v${version}`),
        opening: baseCopy('Short follow-up on {opportunity}.') },
      objection: { subject: baseCopy('Reply on scope'), opening: baseCopy('Thanks for the note.') },
    },
    publishedBy: 'owner-1', publishedAt: '2026-12-16T00:00:00Z',
    ...overrides,
  }
}

const buyer = (id, name, brandId = 'northstar') => ({
  id, name, channel: 'w', region: { en: 'UK', zh: '英國' },
  signal: { en: `${name} asked about scope`, zh: `${name} 查詢範圍` },
  question: { en: 'Who reviews?', zh: '邊位審閱？' }, date: '2026-12-16',
  eligibility: 'accepted', version: 1,
})

function brand(id = 'northstar', name = 'Northstar Advisory', extra = {}) {
  return {
    id, name, project: `${name} · UK`, product: 'Advisory', market: 'UK', positioning: 'Outcome-led',
    criteria: 'COOs', tone: 'Direct', exclusions: 'No guarantees', glossary: 'Cadence = 節奏',
    signature: `${name} Team`, defaultLanguage: 'en', approvedClaims: 'Weekly cadence',
    bannedPhrases: 'Guarantee', playbook: 'services', aiModel: 'mimo-v2.6-flash', aiBudgetUsd: 0, ...extra,
  }
}

function roomFor(id = 'northstar', name = 'Northstar Advisory', extra = {}) {
  const config = playbook(1)
  const room = {
    brand: { ...brand(id, name), playbookConfig: config }, playbookHistory: [config],
    enabled: true, memories: [], threads: [], manual: [], drafts: [], saved: [],
    documents: [], knowledgeEntries: [], opportunities: [], followups: [], cadenceEvents: [],
  }
  return { ...room, ...extra }
}

test('16B brand kit allowlists profile, playbook and approved non-sensitive knowledge only', () => {
  const config = playbook(2)
  const room = roomFor('northstar', 'Northstar Advisory', {
    brand: { ...brand(), playbookConfig: config }, playbookHistory: [config],
    manual: [buyer('B1', 'Longdan')],
    opportunities: [{ id: 'D1', buyerId: 'B1', brandId: 'northstar', buyerVersion: 1, name: 'Pilot',
      events: [{ id: 'E1', date: '2026-12-16', kind: 'update', stage: 'identified', note: 'private',
        requirements: '', questions: '', action: '', timing: '', gaps: [], topics: [] }] }],
    threads: [{ id: 'T1', title: 'Private chat', compose: '', log: [], stage: 'home',
      brief: { product: '', market: '', count: 1, email: false, language: 'en', revision: 1 }, previous: [],
      selected: [], source: false }],
    drafts: [{ id: 'DR1', threadId: 'T1', buyerId: 'B1', brandId: 'northstar', brandName: 'Northstar',
      subject: 'Private draft', body: 'Secret wording', version: 1, date: '2026-12-16',
      brief: { product: '', market: '', count: 1, email: false, language: 'en', revision: 1 } }],
    knowledgeEntries: [
      { id: 'K1', role: 'proof', title: 'Approved result', body: 'Advisory outcome', sensitive: false,
        status: 'approved', version: 1, authorId: 'owner', approvedBy: 'owner', approvedAt: '2026-12-16T00:00:00Z' },
      { id: 'K2', role: 'proof', title: 'Sensitive result', body: 'Private', sensitive: true,
        status: 'approved', version: 1, authorId: 'owner', approvedBy: 'owner', approvedAt: '2026-12-16T00:00:00Z' },
      { id: 'K3', role: 'proof', title: 'Expired result', body: 'Old', sensitive: false,
        status: 'approved', version: 1, authorId: 'owner', approvedBy: 'owner', approvedAt: '2026-12-16T00:00:00Z',
        reviewBy: '2025-01-01' },
      { id: 'K4', role: 'proof', title: 'Draft result', body: 'Pending', sensitive: false,
        status: 'draft', version: 1, authorId: 'owner' },
    ],
  })
  const kit = brandKitFromRoom(room, true)
  assert.equal(kit.format, BRAND_KIT_FORMAT)
  assert.equal(kit.profile.name, 'Northstar Advisory')
  assert.equal(kit.profile.glossary, 'Cadence = 節奏')
  assert.equal(kit.profile.approvedClaims, 'Weekly cadence')
  assert.equal(kit.playbook.base, 'services')
  assert.deepEqual(kit.playbook.cadenceStops, ['proposal'])
  assert.equal(kit.knowledge.length, 1)
  assert.equal(kit.knowledge[0].title, 'Approved result')
  const serialized = JSON.stringify(kit)
  for (const forbidden of ['Longdan', 'Private chat', 'Private draft', 'Sensitive result', 'Secret wording', '"buyers"', '"threads"', '"drafts"'])
    assert.equal(serialized.includes(forbidden), false, forbidden)
  assert.throws(() => parseBrandKit({ ...kit, buyers: [] }))
  assert.throws(() => parseBrandKit({ ...kit, token: 'x' }))
  assert.throws(() => parseBrandKit({ ...kit, knowledge: [{ role: 'proof', title: 'x', body: 'y', sensitive: true }] }))
  const parsed = parseBrandKit(JSON.parse(serialized))
  assert.deepEqual(parsed.knowledge, kit.knowledge)
})

test('16B imported brand kits create independent role-aware drafts with explicit publication', () => {
  const kit = parseBrandKit({
    format: BRAND_KIT_FORMAT, version: 1, exportedAt: '2026-12-16T00:00:00Z',
    profile: { name: 'Agency Two', project: 'Agency Two · SG', product: 'Retainer', market: 'SG',
      positioning: 'Senior team', criteria: 'Founders', tone: 'Warm', glossary: 'Scope = 範圍',
      signature: 'Agency Two', defaultLanguage: 'en', approvedClaims: 'Clear scope', bannedPhrases: 'Guarantee',
      playbook: 'agency' },
    playbook: (() => {
      const config = defaultPlaybookDraft('agency', 'en')
      config.version = 1
      return (({ version, publishedBy, publishedAt, ...body }) => body)(config)
    })(),
    knowledge: [{ role: 'offer', title: 'Approved offer', body: 'Monthly retainer' }],
  })
  const ownerRoom = roomFromKit(kit, 'owner-1', 'owner', 'en', '2026-12-17T00:00:00Z')
  assert.notEqual(ownerRoom.brand.id, 'northstar')
  assert.match(ownerRoom.brand.id, /^brand-/)
  assert.equal(ownerRoom.brand.playbookConfig.version, 1)
  assert.equal(ownerRoom.playbookHistory.length, 1)
  assert.equal(ownerRoom.knowledgeEntries[0].status, 'approved')
  assert.equal(ownerRoom.knowledgeEntries[0].approvedBy, 'owner-1')
  assert.equal(ownerRoom.opportunities.length, 0)
  assert.equal(ownerRoom.threads.length, 0)
  const editorRoom = roomFromKit(kit, 'editor-1', 'editor', 'en', '2026-12-17T00:00:00Z')
  assert.equal(editorRoom.brand.playbookConfig, undefined)
  assert.equal(editorRoom.playbookProposal.authorId, 'editor-1')
  assert.equal(editorRoom.playbookProposal.config.version, 1)

  const ready = brandReadiness(ownerRoom, { brand: ownerRoom.brand, buyers: [buyer('B1', 'Buyer')] }, ownerRoom.brand.playbookConfig)
  assert.equal(ready.checks.profile, true)
  assert.equal(ready.checks.voice, true)
  assert.equal(ready.checks.playbook, true)
  assert.equal(ready.checks.knowledge, true)
  assert.equal(ready.checks.buyers, true)
  assert.equal(ready.checks.sources, false)
  assert.equal(ready.status, 'needs_setup')
  const seeded = brandReadiness({ ...ownerRoom, brand: { ...ownerRoom.brand, playbookConfig: undefined } },
    undefined, seedFromTemplate(templateFromDraft(playbook(1), 'Starter', 'Summary', 'tpl-1', 'owner-1', '2026-12-16T00:00:00Z'), 'en'))
  assert.equal(seeded.playbookDraft, true)
  assert.equal(seeded.status, 'draft')
})

test('16B brand switcher and studio render readiness filters, QA and kit controls', () => {
  const room = roomFor()
  const archive = { version: 1, current: room.brand.id, rooms: [room], lang: 'en' }
  const studio = {
    t: (zh, en) => en, lang: 'en', archive, brand: room.brand, room, playbookSeed: undefined,
    pilot: true, workspaceRole: 'owner', canWrite: true, isTemp: false,
    changeBrand() {}, setPanel() {}, exportBrandKit: async () => brandKitFromRoom(room), importBrandKit: async () => room.brand.id,
  }
  const switcher = renderToStaticMarkup(createElement(BrandSwitcher, { s: studio }))
  assert.match(switcher, /data-brand-switcher/)
  assert.match(switcher, /Needs setup/)
  assert.match(switcher, /Playbook v1/)
  const portfolio = renderToStaticMarkup(createElement(BrandPortfolioStudio, { s: studio }))
  assert.match(portfolio, /data-brand-studio/)
  assert.match(portfolio, /Export brand kit/)
  assert.match(portfolio, /Import brand kit/)
  assert.match(portfolio, /New brand/)
})

test('17A recall searches visible brands, buyers, files, knowledge, drafts, opportunities and chats across brands', () => {
  const sharedName = buyer('B1', 'Longdan')
  const configA = playbook(1)
  const configB = playbook(1)
  const roomA = roomFor('brand-a', 'Northstar Advisory', {
    brand: { ...brand('brand-a', 'Northstar Advisory'), playbookConfig: configA },
    manual: [sharedName],
    opportunities: [{ id: 'D1', buyerId: 'B1', brandId: 'brand-a', buyerVersion: 1, name: 'Longdan discovery',
      events: [{ id: 'E1', date: '2026-12-16', kind: 'update', stage: 'identified',
        note: 'Longdan asked for advisory scope', requirements: '', questions: '', action: '', timing: '', gaps: [], topics: [] }] }],
    documents: [{ id: 'DOC1', name: 'northstar-brief.md', kind: 'file', sourceType: 'md', date: '2026-12-16', version: 1,
      characters: 24, chunks: [{ id: 'c1', heading: 'Scope', text: 'Longdan scope and outcomes.' }] }],
    knowledgeEntries: [{ id: 'K1', role: 'proof', title: 'Longdan proof', body: 'Approved case', sensitive: false,
      status: 'approved', version: 1, authorId: 'owner', approvedBy: 'owner', approvedAt: '2026-12-16T00:00:00Z' }],
    drafts: [{ id: 'DR1', threadId: 'T1', buyerId: 'B1', brandId: 'brand-a', brandName: 'Northstar Advisory',
      subject: 'Longdan follow-up', body: 'Scope note', version: 1, date: '2026-12-16',
      brief: { product: '', market: '', count: 1, email: true, language: 'en', revision: 1 } }],
    threads: [{ id: 'T1', title: 'Longdan advisory chat', compose: '', log: [{ by: 'user', text: 'Longdan needs scope' }],
      stage: 'shortlist', brief: { product: '', market: '', count: 1, email: false, language: 'en', revision: 1 },
      previous: [], selected: [], source: false }],
  })
  const roomB = roomFor('brand-b', 'Harbour Tea', {
    brand: { ...brand('brand-b', 'Harbour Tea'), playbookConfig: configB },
    manual: [sharedName],
    opportunities: [{ id: 'D2', buyerId: 'B1', brandId: 'brand-b', buyerVersion: 1, name: 'Longdan tea pilot',
      events: [{ id: 'E2', date: '2026-12-16', kind: 'update', stage: 'identified',
        note: 'Longdan tea pilot note', requirements: '', questions: '', action: '', timing: '', gaps: [], topics: [] }] }],
  })
  const archive = { version: 1, current: 'brand-a', rooms: [roomA, roomB], lang: 'en' }
  const hiddenProject = { brand: { ...brand('brand-hidden', 'Hidden Brand'), playbookConfig: configA },
    buyers: [buyer('BH', 'Longdan', 'brand-hidden')] }
  const before = JSON.stringify(archive)
  const results = recallSearch(archive, [hiddenProject], 'longdan')
  assert.ok(results.some(result => result.brandId === 'brand-a' && result.kind === 'buyer'))
  assert.ok(results.some(result => result.brandId === 'brand-b' && result.kind === 'buyer'))
  assert.equal(results.some(result => result.brandId === 'brand-hidden'), false)
  assert.deepEqual(new Set(results.filter(result => result.kind === 'opportunity').map(result => result.brandId)),
    new Set(['brand-a', 'brand-b']))
  for (const kind of ['document', 'knowledge', 'draft', 'thread']) {
    assert.ok(results.some(result => result.brandId === 'brand-a' && result.kind === kind), kind)
  }
  const filtered = recallSearch(archive, [hiddenProject], 'longdan', 'document')
  assert.equal(filtered.every(result => result.kind === 'document'), true)
  assert.equal(recallCounts(recallSearch(archive, [hiddenProject], 'longdan')).all, results.length)
  assert.equal(recallSearch(archive, [hiddenProject], '').length, 0)
  assert.equal(JSON.stringify(archive), before)
})

test('17A recall panel renders read-only detail and viewer status without sending', () => {
  const room = roomFor()
  const archive = { version: 1, current: room.brand.id, rooms: [room], lang: 'en' }
  const studio = {
    t: (zh, en) => en, lang: 'en', archive, projects: [], canWrite: false,
    recallResult: { id: 'brand-a', kind: 'brand', brandId: 'brand-a', brandName: 'Northstar',
      title: 'Northstar', snippet: 'Advisory', detail: 'Advisory profile', score: 1 },
    clearRecall() {}, openRecall() {}, setPanel() {}, showEvidence() {}, openRecallThread() {},
  }
  const html = renderToStaticMarkup(createElement(RecallPanel, { s: studio }))
  assert.match(html, /data-recall-panel/)
  assert.match(html, /Read only/)
  assert.match(html, /data-recall-detail="brand"/)
  assert.match(html, /Open My brand/)
})

test('17B stage-aware cadence, explicit stage stops and inline preview stay pinned to the opportunity', () => {
  const v1 = playbook(1)
  v1.cadence[1].stageCopy = [{ stage: 'interested',
    goal: { en: 'Interested-specific goal', zh: '有興趣專用目標' },
    question: { en: 'Interested-specific question?', zh: '有興趣專用問題？' } }]
  const v2 = playbook(2)
  const event = (id, stage) => ({ id, date: '2026-12-16T00:00:00Z', kind: 'update', stage,
    note: `${stage} note`, requirements: '', questions: '', action: '', timing: '', gaps: [], topics: [] })
  const deal = { id: 'D1', buyerId: 'B1', buyerVersion: 1, brandId: 'northstar', playbookVersion: 1,
    name: 'Advisory pilot', events: [event('E1', 'interested')] }
  const baseRoom = {
    brand: { ...brand(), playbookConfig: v2 }, playbookHistory: [v1, v2], enabled: true, memories: [],
    threads: [], drafts: [], saved: [], manual: [buyer('B1', 'Longdan')], documents: [], knowledgeEntries: [],
    opportunities: [deal], followups: [], cadenceEvents: [],
  }
  assert.equal(cadenceStopsFor(v1)[0], 'proposal')
  assert.equal(cadenceState(baseRoom, deal, '2026-12-16').next.goal.en, 'Goal v1 step 1')
  const interested = cadenceFor(v1, 'interested')
  assert.equal(interested[1].goal.en, 'Interested-specific goal')
  assert.equal(interested[1].stageApplied, 'interested')
  const stageStopDeal = { ...deal, events: [event('E2', 'proposal')] }
  assert.equal(cadenceState({ ...baseRoom, opportunities: [stageStopDeal] }, stageStopDeal, '2026-12-16').reason, 'stage')
  const optoutThread = { id: 'T1', title: 'Reply', compose: '', log: [], stage: 'home',
    brief: { product: '', market: '', count: 1, email: false, language: 'en', revision: 1 }, previous: [],
    selected: [], source: false, activeId: 'B1',
    plan: { id: 'P1', assistant: { reply: { hold: 'optout' } } } }
  assert.equal(cadenceState({ ...baseRoom, opportunities: [stageStopDeal], threads: [optoutThread] },
    stageStopDeal, '2026-12-16').reason, 'optout')
  const preview = sequencePreview(baseRoom, deal, 'en', '2026-12-16')
  assert.equal(preview.version, 1)
  assert.equal(preview.steps.length, 4)
  assert.deepEqual(preview.stops.stages, ['proposal'])
  assert.equal(preview.steps[0].status, 'next')
  assert.ok(preview.steps.every(step => step.date >= '2026-12-16'))
  const skipped = skipCadence(baseRoom, deal, 1, 'Not now', new Date('2026-12-16T00:00:00Z'))
  assert.equal(cadenceState(skipped, deal, '2026-12-16').next.step, 2)
  assert.deepEqual(skipped.opportunities[0].events, deal.events)
  const paused = pauseCadence(skipped, deal, 'Buyer asked to wait', new Date('2026-12-16T00:00:00Z'))
  assert.equal(cadenceState(paused, deal, '2026-12-16').paused, true)

  const draft = playbookDraftFromConfig(v1, 'en')
  assert.equal(playbookDraftIssue(draft), null)
  const bad = structuredClone(draft)
  bad.cadence[0].stageCopy = [{ stage: 'won', goal: baseCopy('No'), question: baseCopy('No?') }]
  assert.equal(playbookDraftIssue(bad), 'cadence_stage_copy')
  const badStop = structuredClone(draft)
  badStop.cadenceStops = ['identified']
  assert.equal(playbookDraftIssue(badStop), 'cadence_stops')
  const changed = structuredClone(v2)
  changed.cadenceStops = ['negotiation']
  assert.equal(playbookDiff(v1, changed).cadenceStopsChanged, true)
  const previewBook = playbookPreview(v1, brand(), 'en')
  assert.equal(previewBook.stopStages[0], 'proposal')
  assert.ok(playbookWarnings(v1, brand()).length >= 0)
  assert.equal(playbookTemplateIssue(draft), null)
})

test('17B sequence preview and studio expose stage-aware copy, stops and simulation wording', () => {
  const v1 = playbook(1)
  v1.cadence[0].stageCopy = [{ stage: 'identified', goal: { en: 'First touch stage goal', zh: '第一輪階段目標' },
    question: { en: 'First touch stage question?', zh: '第一輪階段問題？' } }]
  const deal = { id: 'D1', buyerId: 'B1', buyerVersion: 1, brandId: 'northstar', playbookVersion: 1,
    name: 'Advisory pilot', events: [{ id: 'E1', date: '2026-12-16T00:00:00Z', kind: 'update',
      stage: 'identified', note: 'Initial note', requirements: '', questions: '', action: '', timing: '',
      gaps: [], topics: [] }] }
  const room = roomFor('northstar', 'Northstar Advisory', {
    brand: { ...brand(), playbookConfig: v1 }, playbookHistory: [v1], opportunities: [deal],
  })
  const studio = {
    t: (zh, en) => en, lang: 'en', room,
  }
  const preview = renderToStaticMarkup(createElement(SequencePreview, { s: studio, deal }))
  assert.match(preview, /data-sequence-preview/)
  assert.match(preview, /Stops on reply/)
  assert.match(preview, /First touch stage goal/)
  assert.match(preview, /Simulation preview only/)
  const studioHtml = renderToStaticMarkup(createElement(PlaybookStudio, {
    lang: 'en', brand: room.brand, history: [v1], teamRole: 'owner', canWrite: true, actorId: 'owner-1',
    onSavePlaybook() {},
  }))
  assert.match(studioHtml, /Stage-aware wording/)
  assert.match(studioHtml, /data-cadence-stops/)
  assert.match(studioHtml, /First touch stage goal/)
  assert.match(studioHtml, /Stops: buyer reply/)
})
