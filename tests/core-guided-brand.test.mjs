import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
      return next(specifier + '.ts', context)
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.endsWith('/settings.css')) return { format: 'module', shortCircuit: true, source: '' }
    if (!/\.tsx?$/.test(url)) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    return { format: 'module', shortCircuit: true, source }
  },
})

const { detectMemory } = await import('../features/live/conversation/guided/brand.ts')

test('explicit channel choices yield a localized preference without storage metadata', () => {
  assert.deepEqual(detectMemory('以後先睇批發商', 'zh'), { text: '優先睇批發商', channel: 'w' })
  assert.deepEqual(detectMemory('Please remember: retailers first.', 'en'), { text: 'Prioritize retailers', channel: 'r' })
  assert.equal(detectMemory('下次都優先搵餐飲供應商。', 'zh')?.channel, 'f')
  assert.equal(detectMemory('From now on, start with wholesalers', 'en')?.channel, 'w')
  assert.equal(detectMemory('我偏好 foodservice', 'zh')?.channel, 'f')
  assert.equal(detectMemory('以後批發商優先', 'zh')?.channel, 'w')
  assert.equal(detectMemory('Remember to prioritize food service distributors', 'en')?.channel, 'f')
})

test('writing and buyer criteria keep the user’s words without setting a channel', () => {
  assert.deepEqual(detectMemory('  記住我鍾意短啲嘅開發信  ', 'zh'), { text: '我鍾意短啲嘅開發信' })
  assert.deepEqual(detectMemory('Remember to keep emails short and friendly', 'en'), { text: 'keep emails short and friendly' })
  assert.deepEqual(detectMemory('I prefer a direct tone', 'en'), { text: 'I prefer a direct tone' })
  assert.deepEqual(detectMemory('記低優先揀直接進口嘅買家', 'zh'), { text: '優先揀直接進口嘅買家' })
  assert.deepEqual(detectMemory('以後寫信短啲，唔好太硬銷', 'zh'), { text: '以後寫信短啲，唔好太硬銷' })
  assert.deepEqual(detectMemory('My preferred style is brief and professional', 'en'), { text: 'My preferred style is brief and professional' })
})

test('a separate one-off instruction stays out of the proposed memory in either order', () => {
  for (const [input, text] of [
    ['以後寫短啲，但今次用英文。', '以後寫短啲'],
    ['今次用英文，以後寫短啲。', '以後寫短啲'],
    ['From now on, keep emails short, but use English this time.', 'From now on, keep emails short'],
    ['Keep it short from now on, but use English for this one.', 'Keep it short from now on'],
    ['In future, write shorter emails. This time use English.', 'In future, write shorter emails'],
    ['Always keep it short and friendly, but use English this time.', 'Always keep it short and friendly'],
    ['This time use English, but write shorter emails going forward.', 'write shorter emails going forward'],
    ['Always keep it short but 今次用英文', 'Always keep it short'],
  ]) assert.deepEqual(detectMemory(input, 'zh'), { text }, input)
  assert.deepEqual(detectMemory('Always use Chinese, but this time use English.', 'en'), { text: 'Always use Chinese' })
  assert.deepEqual(detectMemory('以後先睇批發商，今次睇零售商', 'en'), { text: 'Prioritize wholesalers', channel: 'w' })
})

test('skip one-off tasks, withdrawn consent, vague or ambiguous choices', () => {
  for (const text of [
    '', 'remember', 'remember #', '記住呢樣', '搵三間批發商', 'Write a short email',
    '今次先睇批發商', '只限今次，記住先睇零售商', '唔好記住我鍾意短啲',
    'Do not remember my preferred tone', 'I prefer wholesalers for this chat only',
    'Remember not to prioritize retailers', '以後唔好先睇批發商',
    'Remember to compare retailers and wholesalers', 'Do you remember my style?',
    '以後寫短啲，但只限今次。', '以後寫短啲，但今次用英文，唔好記住。',
    'Always use English, but only this time.', 'Always write shorter emails, but forget that.',
    'This time use English, but keep it short.', 'Always write to Alice, but this time use English.',
    'Always keep it short and mention Alice, but use English this time.',
    'I prefer short emails, but this time only. Use English.',
  ]) assert.equal(detectMemory(text, 'en'), undefined, text)
})

test('pilot writing choices can be proposed through the regular memory detector', () => {
  for (const text of ['以後用標準長度', '以後寫長啲', 'Always reply in Chinese', 'Always keep replies longer']) {
    assert.equal(detectMemory(text, 'en')?.text, text)
  }
})

test('never propose contact details, claims, prices, or actions even with a preference cue', () => {
  for (const text of [
    '記住我哋有有機認證', '以後先睇批發商，報價每包五十蚊', '記低批發商電話 9123 4567',
    'Remember our wholesale price is $19', 'Remember we have exclusive supply',
    'Remember wholesalers first, write to pat@example.com', 'Remember our stock is always available',
    'Remember to tell retailers we are certified organic', '記住我哋保證有貨',
    'Always send a short email to Alice', 'Remember my contact is Alice',
  ]) assert.equal(detectMemory(text, 'zh'), undefined, text)
})

const brand = {
  id: 'brand-1', name: 'Harbour', project: 'North', product: 'Rice', market: 'UK',
  positioning: 'Everyday', criteria: 'Importers', tone: 'Warm', exclusions: 'Chains',
}
const proposal = { id: 'm-1', date: '2026-12-12', text: 'Look at retailers first', channel: 'r' }

test('brand glossary drives localized opportunity previews and is editable in the pilot profile', async () => {
  const { previewName, opportunityDraft } = await import('../features/live/conversation/guided/opportunities.ts')
  const custom = {
    ...brand, id: 'brand-2', name: 'Northstar Coffee', product: 'Cold brew coffee',
    glossary: '冷萃咖啡 = Cold brew coffee\n特選咖啡豆 = House blend beans',
  }
  assert.equal(previewName('冷萃咖啡', 'en', '', custom.glossary), 'Cold brew coffee')
  assert.equal(previewName('House blend beans', 'zh', '', custom.glossary), '特選咖啡豆')
  const deal = {
    id: 'd-1', name: '冷萃咖啡', brandId: custom.id, buyerId: 'b-1', buyerVersion: 1,
    events: [{
      id: 'e-1', kind: 'update', stage: 'identified', note: 'Requested terms', requirements: '',
      questions: '', action: 'Confirm needs', timing: '', topics: [], gaps: ['needs'], date: '2026-12-12T00:00:00.000Z',
    }],
  }
  const room = {
    brand: custom, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [], opportunities: [deal],
  }
  const buyer = { id: 'b-1', name: 'Longdan', channel: 'w', region: { en: 'London', zh: '倫敦' }, eligibility: 'accepted', version: 1 }
  const copy = opportunityDraft(room, buyer, deal, 'en')
  assert.equal(copy.subject, 'Following up on Cold brew coffee')
  assert.match(copy.body, /Best regards,\nNorthstar Coffee$/)
  const { BrandSettings } = await import('../features/live/conversation/guided/settings.tsx')
  const html = renderToStaticMarkup(createElement(BrandSettings, {
    brand: custom, lang: 'en', pilot: true, enabled: true, memories: [], onMemories() {}, onEnabled() {},
  }))
  assert.match(html, /Email preview translations/)
  assert.match(html, /冷萃咖啡 = Cold brew coffee/)
})

test('services playbook, brand voice and onboarding checklist render with brand signature', async () => {
  const { BrandSettings } = await import('../features/live/conversation/guided/settings.tsx')
  const { start } = await import('../features/live/conversation/guided/session.ts')
  const service = {
    ...brand, id: 'brand-3', name: 'Northstar Advisory', product: 'Sales operations advisory',
    playbook: 'services', signature: 'Northstar Advisory Team', defaultLanguage: 'zh',
    approvedClaims: 'ISO 27001 certified', bannedPhrases: 'guarantee',
  }
  const room = { brand: service, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [] }
  assert.equal(start(room).brief.language, 'zh')
  const html = renderToStaticMarkup(createElement(BrandSettings, {
    brand: service, lang: 'en', pilot: true, enabled: true, memories: [], documents: [{ name: 'northstar-brief.md' }],
    onMemories() {}, onEnabled() {}, onSave() {}, onCreate() {},
  }))
  assert.match(html, /Follow-up playbook/)
  assert.match(html, /value="services" selected/)
  assert.match(html, /Northstar Advisory Team/)
  assert.match(html, /ISO 27001 certified/)
  assert.match(html, /Brand setup checklist/)
  assert.match(html, /northstar-brief\.md|Brand documents/)
})

test('paused memory remains dated, scoped to the brand, and manageable', async () => {
  const { BrandSettings } = await import('../features/live/conversation/guided/settings.tsx')
  const html = renderToStaticMarkup(createElement(BrandSettings, { brand, lang: 'en', enabled: false, memories: [proposal] }))
  assert.match(html, /aria-checked="false"/)
  for (const value of [...Object.values(brand).slice(1), proposal.text, proposal.date, 'Forget']) {
    assert.ok(html.includes(value), value)
  }
})

test('inline proposal shows the brand and exact editable value, with a one-chat option', async () => {
  const { MemoryPrompt } = await import('../features/live/conversation/guided/settings.tsx')
  const html = renderToStaticMarkup(createElement(MemoryPrompt, { brand, lang: 'zh', proposal }))
  assert.match(html, /Harbour/)
  assert.match(html, /<textarea[^>]*>Look at retailers first<\/textarea>/)
  assert.match(html, /只限今次/)
  assert.match(html, /零售商/)
})

test('pilot confirmation defaults to the brand and only offers wider scope for language or length', async () => {
  const { MemoryPrompt } = await import('../features/live/conversation/guided/settings.tsx')
  const prompt = (text, lang = 'en') => renderToStaticMarkup(createElement(MemoryPrompt, {
    brand, lang, pilot: true, proposal: { id: 'p', date: proposal.date, text, scope: 'workspace' },
  }))
  for (const [text, lang, expected] of [
    ['以後寫短啲', 'en', 'Keep emails short'],
    ['Always use English', 'zh', '用英文'],
  ]) {
    const html = prompt(text, lang)
    assert.match(html, /Harbour/)
    assert.match(html, /type="checkbox"/)
    assert.doesNotMatch(html, /checked=""|<textarea|本機|local preview/)
    assert.ok(html.includes(expected))
    assert.match(html, /This chat only|只限今次/)
  }
  const channel = prompt('Look at retailers first')
  assert.match(channel, /Prioritize retailers/)
  assert.doesNotMatch(channel, /checkbox|<textarea/)
  assert.equal(prompt('I prefer a direct tone'), '')
  assert.equal(prompt('Always use English for Alice'), '')
})

test('paused pilot keeps brand and personal preferences separately manageable and locks the existing project', async () => {
  const { BrandSettings } = await import('../features/live/conversation/guided/settings.tsx')
  for (const lang of ['en', 'zh']) {
    const html = renderToStaticMarkup(createElement(BrandSettings, {
      brand, lang, pilot: true, enabled: false, memories: [proposal], onPersonal() {}, onMemories() {},
      personal: [{ id: 'p', date: proposal.date, text: 'Use English', scope: 'workspace' }],
    }))
    assert.match(html, /aria-checked="false"/)
    assert.doesNotMatch(html, /本機|local preview/)
    assert.match(html, /<input(?=[^>]*name="project")(?=[^>]*readOnly)/i)
    assert.match(html, /<section[^>]*>.*?Harbour.*?Look at retailers first.*?<\/section>.*?<section[^>]*>.*?Use English.*?<\/section>/s)
    assert.equal(html.match(/>Forget<|>忘記</g)?.length, 2)
    assert.equal(html.match(/>Edit<|>修改</g)?.length, 2)
  }
})

test('personal defaults are still visible when changes are unavailable', async () => {
  const { BrandSettings } = await import('../features/live/conversation/guided/settings.tsx')
  const html = renderToStaticMarkup(createElement(BrandSettings, {
    brand, lang: 'en', pilot: true, enabled: true, memories: [],
    personal: [{ id: 'p', date: proposal.date, text: 'Use English', scope: 'workspace' }],
  }))
  assert.ok(html.includes('Use English'))
  assert.doesNotMatch(html, />Edit<|>Forget</)
})
