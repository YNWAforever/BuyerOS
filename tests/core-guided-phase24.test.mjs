import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (specifier.startsWith('.')) {
        try { return next(specifier + '.ts', context) } catch { /* fall through */ }
      }
      throw error
    }
  },
  load(url, context, next) {
    if (/\.ts$/.test(url)) {
      return {
        format: 'module', shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      }
    }
    return next(url, context)
  },
})

const { profileSuggestions, suggestProfile } = await import('../features/live/conversation/guided/profile-extraction.ts')
const { cleanBrand, isPlaceholderBrandName, localizePlaceholderBrand } =
  await import('../features/live/conversation/guided/session.ts')
const { newDraft, verifiedTemplate } = await import('../features/live/conversation/guided/draft-model.ts')
const {
  PACK_BASES, channelLabel, channelOptions, conversionMetrics, defaultBuyerQuestion, defaultMeetingQuestions,
  isRelationshipPlaybook, outcomeLabel, previewBuyerName, relationshipStageBand, topicsFor,
} = await import('../features/live/conversation/guided/playbook-pack.ts')
const { gapsFor, resolvePlaybook, stagesFor } = await import('../features/live/conversation/guided/opportunities.ts')
const { DEMO_BUYER_ID, isSampleBuyer } = await import('../features/live/conversation/guided/model.ts')
const { eligibleBuyers } = await import('../features/live/conversation/guided/guide.ts')
const { marketKey, marketKeys, usableBuyers } = await import('../features/live/conversation/guided/route.ts')
const { buildCockpit } = await import('../features/live/conversation/guided/followup.ts')
const { outcomeLearning } = await import('../features/live/conversation/guided/outcome-learning.ts')
const { playbookImpact } = await import('../features/live/conversation/guided/playbook-draft.ts')

const naturalBrief = [
  'Northstar Advisory helps B2B revenue teams in the United Kingdom turn forecasts into a weekly operating cadence.',
  'We offer a four-week diagnostic, weekly operating reviews and an implementation roadmap.',
  'We work best with COOs and finance leaders at growing mid-market companies.',
  'Our tone is clear and practical.',
  'We avoid guarantees.',
].join(' ')

test('natural brief suggestions are reviewable fields with source excerpts, not prose in Brand name', () => {
  const suggestions = profileSuggestions(naturalBrief)
  const byField = Object.fromEntries(suggestions.map(item => [item.field, item]))
  assert.equal(byField.name.value, 'Northstar Advisory')
  assert.equal(byField.product.value, 'Four-week diagnostic | Weekly operating reviews | Implementation roadmap')
  assert.equal(byField.market.value, 'United Kingdom')
  assert.match(byField.positioning.value, /^Northstar Advisory helps B2B revenue teams/)
  assert.equal(byField.criteria.value, 'COOs and finance leaders at growing mid-market companies')
  assert.equal(byField.tone.value, 'clear and practical')
  assert.equal(byField.exclusions.value, 'guarantees')
  assert.equal(byField.playbook.value, 'services')
  for (const item of suggestions) {
    assert.ok(item.value.trim())
    assert.ok(item.source.trim())
    assert.notEqual(item.field === 'name' ? item.value : '', naturalBrief)
  }
})

test('unlabelled prose without a reliable brand pattern leaves Brand name untouched', () => {
  const text = 'We help growing teams improve their reporting. Our team is friendly.'
  assert.equal(profileSuggestions(text).some(item => item.field === 'name'), false)
  const current = { ...cleanBrand('en'), name: 'My brand' }
  assert.equal(suggestProfile(text, current).name, 'My brand')
})

test('labelled lines remain an explicit fallback and placeholder names localize cleanly', () => {
  const suggestions = profileSuggestions([
    'Brand name: Northstar Advisory', 'Products: Forecast model | Operating cadence',
    'Markets: United Kingdom', 'Follow-up playbook: services',
  ].join('\n'))
  const byField = Object.fromEntries(suggestions.map(item => [item.field, item]))
  assert.equal(byField.name.value, 'Northstar Advisory')
  assert.equal(byField.product.value, 'Forecast model | Operating cadence')
  assert.equal(byField.playbook.value, 'services')
  const zh = { brand: cleanBrand('zh') }
  const localized = localizePlaceholderBrand(zh, 'en')
  assert.equal(localized.brand.name, 'My brand')
  assert.equal(localized.brand.project, 'Getting started')
  const named = localizePlaceholderBrand({ brand: { ...zh.brand, name: 'Northstar Advisory', project: 'UK growth' } }, 'en')
  assert.equal(named.brand.name, 'Northstar Advisory')
  assert.equal(named.brand.project, 'UK growth')
  assert.equal(isPlaceholderBrandName('My brand'), true)
  assert.equal(isPlaceholderBrandName(' 我的品牌 '), true)
  assert.equal(isPlaceholderBrandName(''), true)
  assert.equal(isPlaceholderBrandName('Northstar Advisory'), false)
})

test('shared playbook pack drives topics, stages, outcomes and preview persona', () => {
  assert.equal(isRelationshipPlaybook({ base: 'services' }), true)
  assert.equal(isRelationshipPlaybook({ base: 'wholesale' }), false)
  assert.deepEqual(topicsFor({ base: 'services' }), ['scope', 'outcome', 'budget'])
  assert.ok(topicsFor({ base: 'wholesale' }).includes('packaging'))
  assert.equal(relationshipStageBand('proposal', 'en'), 'Proposal stage')
  assert.equal(relationshipStageBand('discovery', 'zh'), '需求了解中')
  assert.equal(outcomeLabel('sample_requested', { base: 'services' }, 'en'), 'Meeting requested')
  assert.equal(outcomeLabel('quotation_requested', { base: 'services' }, 'en'), 'Proposal requested')
  assert.equal(outcomeLabel('sample_requested', { base: 'wholesale' }, 'en'), 'Sample requested')
  assert.equal(conversionMetrics({ base: 'services' }, 'en').quotes, 'Proposals')
  assert.equal(previewBuyerName('en'), 'Demo buyer')
})

test('client draft templates use the active playbook and keep wholesale wording isolated', () => {
  const buyer = {
    id: 'b1', name: 'Harbour Foods', channel: 'w', region: { en: 'UK', zh: '英國' },
    signal: { en: 'Evaluating support.', zh: '研究支援。' }, question: { en: 'Who runs reviews?', zh: '邊個負責？' },
    date: '2026-12-16', eligibility: 'accepted', version: 1,
  }
  const brief = { product: 'Forecast model and operating cadence', market: 'UK', count: 1, email: true, language: 'en', revision: 1 }
  const base = {
    id: 'northstar', name: 'Northstar Advisory', project: 'UK advisory', product: 'Forecast model and operating cadence',
    market: 'UK', positioning: '', criteria: '', tone: 'Clear', exclusions: '', playbook: 'services',
  }
  const english = newDraft(base, buyer, brief, 'intro')
  assert.match(english.subject, /Exploring Forecast model and operating cadence with Harbour Foods/)
  assert.doesNotMatch(english.subject + ' ' + english.body, /supplier|purchasing|product overview|pack/i)
  assert.equal(verifiedTemplate(english, buyer, base), true)
  const chinese = newDraft(base, buyer, { ...brief, language: 'zh' }, 'followup')
  assert.doesNotMatch(chinese.subject + ' ' + chinese.body, /採購|包裝|樣辦|供應商/)
  const wholesale = newDraft({ ...base, id: 'golden', name: 'Golden Resources', playbook: 'wholesale' }, buyer, brief, 'intro')
  assert.match(wholesale.body, /purchasing/i)
})

test('all five packs provide native English and Cantonese contract wording', () => {
  assert.deepEqual([...PACK_BASES].sort(), ['agency', 'partnership', 'saas', 'services', 'wholesale'])
  for (const base of PACK_BASES) {
    const relationship = base !== 'wholesale'
    assert.equal(isRelationshipPlaybook(base), relationship)
    assert.equal(stagesFor(base).includes('sample'), !relationship)
    assert.equal(gapsFor(base).includes('format'), !relationship)
    for (const lang of ['en', 'zh']) {
      const options = channelOptions(base, lang)
      assert.equal(options.length, 3)
      for (const option of options) {
        assert.equal(option.label, channelLabel(option.id, base, lang))
        assert.ok(option.label.trim())
        if (relationship) assert.doesNotMatch(option.label, /wholesal|foodservice|retailer|批發|餐飲|零售/i)
      }
      const buyerQuestion = defaultBuyerQuestion(base)[lang]
      assert.ok(buyerQuestion.trim())
      if (relationship) assert.doesNotMatch(buyerQuestion, /purchas|pack size|samples?|採購|包裝|樣辦/i)
      const meeting = defaultMeetingQuestions(base).map(item => item[lang])
      assert.equal(meeting.length, 2)
      for (const line of meeting) {
        assert.ok(line.trim())
        if (relationship) assert.doesNotMatch(line, /pack size|packag|samples?|range review|包裝|樣辦|試食/i)
      }
      const sampleOutcome = outcomeLabel('sample_requested', base, lang)
      const quoteOutcome = outcomeLabel('quotation_requested', base, lang)
      if (relationship) {
        assert.match(sampleOutcome, lang === 'zh' ? /會議/ : /Meeting/)
        assert.match(quoteOutcome, lang === 'zh' ? /提案/ : /Proposal/)
      } else {
        assert.match(sampleOutcome, lang === 'zh' ? /樣辦/ : /Sample/)
        assert.match(quoteOutcome, lang === 'zh' ? /報價/ : /Quotation/)
      }
      assert.match(conversionMetrics(base, lang).quotes, relationship
        ? (lang === 'zh' ? /提案/ : /Proposals/) : (lang === 'zh' ? /報價/ : /Quotes/))
      assert.equal(previewBuyerName(lang), lang === 'zh' ? '示例買家' : 'Demo buyer')
    }
  }
})

test('relationship drafts stay free of wholesale vocabulary for every pack and language', () => {
  const buyer = {
    id: 'b1', name: 'Harbour Foods', channel: 'w', region: { en: 'UK', zh: '英國' },
    signal: { en: 'Evaluating support.', zh: '研究支援。' }, question: { en: 'Who owns reviews?', zh: '邊個負責？' },
    date: '2026-12-16', eligibility: 'accepted', version: 1,
  }
  const brief = { product: 'Forecast model and operating cadence', market: 'UK', count: 1, email: true, language: 'en', revision: 1 }
  for (const base of PACK_BASES.filter(value => value !== 'wholesale')) {
    const brand = {
      id: base, name: 'Northstar Advisory', project: 'UK advisory', product: 'Forecast model and operating cadence',
      market: 'UK', positioning: '', criteria: '', tone: 'Clear', exclusions: '', playbook: base, signature: 'Northstar Team',
    }
    for (const language of ['en', 'zh']) {
      for (const kind of ['intro', 'followup', 'objection']) {
        const draft = newDraft(brand, buyer, { ...brief, language }, kind)
        assert.doesNotMatch(`${draft.subject}\n${draft.body}`,
          /supplier|purchasing|product overview|pack size|packaging|samples?|range review|採購|包裝|樣辦|試食|供應商/i)
        assert.equal(verifiedTemplate(draft, buyer, brand), true)
      }
    }
  }
})

test('legacy demo buyer IDs are isolated without the new sample flag', () => {
  const demo = {
    id: DEMO_BUYER_ID, name: 'Demo buyer', channel: 'w', region: { en: 'UK', zh: '英國' },
    signal: { en: 'Sample only.', zh: '只作示範。' }, question: { en: 'What matters?', zh: '最重視咩？' },
    date: '2026-12-16', eligibility: 'accepted', version: 1,
  }
  const real = { ...demo, id: 'b1', name: 'Real Buyer' }
  assert.equal(isSampleBuyer(demo), true)
  assert.equal(isSampleBuyer(real), false)
  const brand = {
    id: 'northstar', name: 'Northstar Advisory', project: 'UK', market: 'UK', product: 'Advisory',
    positioning: '', criteria: '', tone: '', exclusions: '', playbook: 'services',
  }
  const room = {
    brand, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [demo, real],
  }
  const project = { brand, buyers: [] }
  assert.deepEqual(usableBuyers(room, [project], { market: 'UK' }).map(item => item.id), ['b1'])
  assert.deepEqual(eligibleBuyers([demo, real]).map(item => item.id), ['b1'])

  const event = (id, stage) => ({
    id, kind: 'update', stage, date: '2026-12-16T00:00:00Z', note: 'Demo update', requirements: '',
    questions: '', action: '', timing: '', gaps: [], topics: [],
  })
  const deal = {
    id: 'demo-deal', buyerId: DEMO_BUYER_ID, buyerVersion: 1, brandId: brand.id,
    name: 'Demo opportunity', events: [event('e1', 'identified'), event('e2', 'contacted')],
  }
  const followups = [
    { id: 'f1', dealId: 'demo-deal', eventId: 'e1', dueDate: '2026-12-16', status: 'done',
      date: '2026-12-16T00:00:00Z', result: 'sample_requested', playbookBase: 'wholesale' },
    { id: 'f2', dealId: 'demo-deal', eventId: 'e2', dueDate: '2026-12-18', status: 'open', date: '2026-12-16T00:00:00Z' },
  ]
  const withDeal = { ...room, opportunities: [deal], followups }
  const cockpit = buildCockpit(withDeal, [demo], [], '2026-12-17', 'en')
  assert.equal(cockpit.counts.active, 0)
  assert.equal(cockpit.counts.samples, 0)
  assert.equal(cockpit.counts.completedWeek, 0)
  assert.equal(cockpit.priority.length, 0)
  const learning = outcomeLearning(withDeal)
  assert.equal(learning.versions.reduce((sum, item) => sum + item.opportunities, 0), 0)
  assert.equal(learning.touches.reduce((sum, item) => sum + item.outreach, 0), 0)
  assert.deepEqual(learning.recommendations, [])
  assert.equal(playbookImpact(withDeal).versions.reduce((sum, item) => sum + item.opportunities, 0), 0)
})

test('multi-market brands keep each in-market buyer visible without exposing other regions', () => {
  const brand = {
    id: 'meridian', name: 'Meridian Data Partners', project: 'Partnership pilot',
    product: 'Retail analytics referral partnership', market: 'Singapore and Hong Kong',
    positioning: '', criteria: '', tone: '', exclusions: '', playbook: 'partnership',
  }
  const buyer = (id, name, market) => ({
    id, name, channel: 'w', region: { en: market, zh: market },
    signal: { en: 'Test buyer observation.', zh: '測試買家觀察。' },
    question: { en: 'What matters?', zh: '最重視咩？' }, date: '2026-12-18',
    eligibility: 'accepted', version: 1,
  })
  const room = {
    brand, enabled: true, memories: [], threads: [], drafts: [], saved: [],
    manual: [buyer('sg', 'Lumen Retail Group', 'Singapore'), buyer('hk', 'Kowloon Market Lab', 'Hong Kong'),
      buyer('uk', 'Outside Region Ltd', 'United Kingdom')],
  }
  const project = { brand, buyers: [] }
  const brief = { product: brand.product, channel: undefined, count: 2, email: true, language: 'en', revision: 1 }
  assert.deepEqual(marketKeys('Singapore and Hong Kong'), ['hk', 'sg'])
  assert.equal(marketKey('Singapore and Hong Kong'), marketKey('Hong Kong and Singapore'))
  assert.deepEqual(usableBuyers(room, [project], { ...brief, market: 'Singapore and Hong Kong' }).map(item => item.id), ['sg', 'hk'])
  assert.deepEqual(usableBuyers(room, [project], { ...brief, market: 'Hong Kong' }).map(item => item.id), ['hk'])
  assert.deepEqual(usableBuyers(room, [project], { ...brief, market: 'SG' }).map(item => item.id), ['sg'])
  assert.deepEqual(usableBuyers(room, [project], { ...brief, market: 'United Kingdom' }).map(item => item.id), ['uk'])
})

test('follow-up base and pinned versions preserve historical outcome meaning after a pack change', () => {
  const brand = {
    id: 'northstar', name: 'Northstar Advisory', project: 'UK', market: 'UK', product: 'Advisory',
    positioning: '', criteria: '', tone: '', exclusions: '', playbook: 'services',
  }
  const buyer = {
    id: 'b1', name: 'Harbour Foods', channel: 'w', region: { en: 'UK', zh: '英國' },
    signal: { en: 'Evaluating.', zh: '評估中。' }, question: { en: 'What matters?', zh: '最重視咩？' },
    date: '2026-12-16', eligibility: 'accepted', version: 1,
  }
  const update = (id, stage) => ({
    id, kind: 'update', stage, date: '2026-12-16T00:00:00Z', note: 'Update', requirements: '',
    questions: '', action: '', timing: '', gaps: [], topics: [],
  })
  const deal = {
    id: 'deal-1', buyerId: 'b1', buyerVersion: 1, brandId: 'northstar', name: 'Historic opportunity',
    events: [update('e1', 'identified'), update('e2', 'contacted')],
  }
  const room = {
    brand, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [buyer],
    opportunities: [deal],
    followups: [
      { id: 'f1', dealId: 'deal-1', eventId: 'e1', dueDate: '2026-12-16', status: 'done',
        date: '2026-12-16T00:00:00Z', result: 'sample_requested', playbookBase: 'wholesale' },
      { id: 'f2', dealId: 'deal-1', eventId: 'e2', dueDate: '2026-12-18', status: 'open', date: '2026-12-16T00:00:00Z' },
    ],
  }
  const cockpit = buildCockpit(room, [buyer], [], '2026-12-17', 'en')
  const item = [...cockpit.upcoming, ...cockpit.undated, ...cockpit.due][0]
  assert.ok(item)
  assert.equal(item.lastOutcome, 'sample_requested')
  assert.equal(item.playbookBase, 'wholesale')
  assert.equal(outcomeLabel(item.lastOutcome, item.playbookBase, 'en'), 'Sample requested')
  assert.equal(resolvePlaybook(room, deal).base, 'services')

  const pinned = {
    base: 'wholesale', version: 1, name: 'Wholesale v1', visibleStages: stagesFor('wholesale'),
    stageLabels: {}, stageGaps: {}, gapQuestions: {}, gapActions: {}, cadence: [], templates: {},
  }
  const pinnedRoom = {
    ...room, brand: { ...brand, playbook: 'services', playbookConfig: { ...pinned, base: 'services' } },
    playbookHistory: [pinned],
    opportunities: [{ ...deal, playbookVersion: 1 }],
  }
  const resolved = resolvePlaybook(pinnedRoom, pinnedRoom.opportunities[0])
  assert.equal(resolved.base, 'wholesale')
  assert.equal(outcomeLabel('sample_requested', resolved, 'en'), 'Sample requested')
})
