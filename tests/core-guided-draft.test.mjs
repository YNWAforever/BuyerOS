import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './draft-model') return next('./draft-model.ts', context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.endsWith('/draft-editor.css')) return { format: 'module', shortCircuit: true, source: '' }
    if (!/\/guided\/draft-[^/]+\.tsx?$/.test(url)) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    return { format: 'module', shortCircuit: true, source }
  },
})

const { newDraft, needsReview, reviewDraft, draftReviewHash, draftConfirmed } = await import('../features/live/conversation/guided/draft-model.ts')
const { DraftEditor } = await import('../features/live/conversation/guided/draft-editor.tsx')
hooks.deregister()

const brand = {
  id: 'a', name: 'Golden Fields', product: 'bottled tea', market: 'UK', project: 'internal pilot',
  positioning: 'certified', tone: 'internal', criteria: 'MOQ 500', exclusions: '£42',
}
const buyer = {
  id: 'b', name: 'Tea Market', region: { zh: '英國', en: 'UK' }, channel: 'w', date: '2026-01-02',
  signal: { zh: '只限內部', en: 'internal signal' }, question: { zh: '有現貨', en: 'in stock' },
  url: 'https://private.invalid',
}
const brief = { product: 'loose tea', language: 'en', market: 'UK', count: 3, email: true, revision: 2 }

test('uses the selected buyer and corrected product, retaining an independent brief snapshot', () => {
  const input = { ...brief }
  const draft = newDraft(brand, buyer, input)
  input.product = 'coffee'
  assert.deepEqual(draft.brief, brief)
  assert.equal(draft.brandId, 'a')
  assert.equal(draft.buyerId, 'b')
  assert.equal(draft.brandName, 'Golden Fields')
  assert.equal(draft.version, 0)
  assert.match(draft.id, /^[\da-f-]{36}$/)
  assert.equal(new Date(draft.date).toISOString(), draft.date)
  const next = newDraft(brand, { ...buyer, id: 'c', name: 'Corner Shop' }, { ...brief, product: '' })
  assert.notEqual(next.id, draft.id)
  assert.match(next.body, /Corner Shop/)
  assert.match(next.body, /bottled tea/)
  assert.doesNotMatch(next.body, /Tea Market/)
})

for (const language of ['en', 'zh']) {
  for (const kind of ['intro', 'objection']) {
    test(`${kind} in ${language} uses only public names and product, with no commercial promises`, () => {
      const { subject, body } = newDraft(brand, buyer, { ...brief, language }, kind)
      assert.ok(subject.includes('loose tea'))
      assert.match(body, /Tea Market/)
      assert.match(body, /Golden Fields/)
      assert.match(body, /loose tea/)
      assert.match(body, language === 'zh' ? /[你哋咩]/u : /\?/)
      assert.equal(/pric|價/i.test(body), kind === 'objection')
      assert.doesNotMatch(subject + body, /bottled|certified|internal|MOQ|£|內部|現貨|in stock|private|@|discount|available|折扣/i)
    })
  }
}

test('review tracks only the identity, product and language used by the draft', () => {
  const draft = newDraft(brand, buyer, brief)
  assert.equal(needsReview(draft, brand, { ...brief, count: 5, market: 'HK', channel: 'f', revision: 8 }), false)
  assert.equal(needsReview(draft, { ...brand, name: 'Renamed' }, brief), true)
  assert.equal(needsReview(draft, brand, { ...brief, product: 'coffee' }), true)
  assert.equal(needsReview(draft, brand, { ...brief, language: 'zh' }), true)
})

test('draft confirmation binds the exact wording and context without binding a saved version id', () => {
  const draft = { ...newDraft(brand, buyer, brief), subject: 'Detailed introduction', body: 'Generated copy.', needsReview: true }
  const hash = draftReviewHash(draft, brand, buyer)
  assert.equal(draftConfirmed(draft, brand, buyer), false)
  assert.equal(draftConfirmed({ ...draft, confirmedHash: hash }, brand, buyer), true)
  assert.equal(draftReviewHash({ ...draft, id: 'saved-version', version: 4 }, brand, buyer), hash)
  assert.notEqual(draftReviewHash({ ...draft, body: 'Changed copy.' }, brand, buyer), hash)
  assert.notEqual(draftReviewHash({ ...draft, subject: 'Changed subject' }, brand, buyer), hash)
  assert.notEqual(draftReviewHash(draft, { ...brand, name: 'Renamed' }, buyer), hash)
  assert.notEqual(draftReviewHash(draft, brand, { ...buyer, name: 'Renamed buyer' }), hash)
  assert.notEqual(draftReviewHash(draft, brand, { ...brief, product: 'coffee' }), hash)
})

test('a language and product patch retains objection intent, manual additions and historical content', () => {
  const original = newDraft(brand, buyer, brief, 'objection')
  const draft = Object.freeze({ ...original, body: original.body + '\n\nPS — 茶具都可以傾。' })
  const updated = { ...brand, name: 'Fields & Co' }
  const revised = { ...brief, product: '茶葉', language: 'zh', revision: 3 }
  const { proposed, changes, unresolved } = reviewDraft(draft, buyer, updated, revised)
  assert.ok(changes.length)
  assert.equal(unresolved, false)
  assert.equal(needsReview(proposed, updated, revised), false)
  assert.match(proposed.body, /價/)
  assert.match(proposed.body, /Fields & Co/)
  assert.match(proposed.body, /茶葉/)
  assert.ok(proposed.body.endsWith('\n\nPS — 茶具都可以傾。'))
  assert.doesNotMatch(proposed.subject + proposed.body, /loose tea|Golden Fields/)
  assert.equal(draft.brief.revision, 2)
  assert.equal(proposed.id, draft.id)
})

test('old facts in custom prose require manual review without modifying the buyer name or unrelated text', () => {
  const old = { ...brief, product: 'Tea' }
  const draft = { ...newDraft(brand, buyer, old), subject: 'Our Tea comparison', body: 'Tea Market — details on Tea' }
  const review = reviewDraft(draft, buyer, brand, brief)
  assert.equal(review.unresolved, true)
  assert.equal(review.proposed.body, draft.body)
  const manual = { ...draft, subject: 'Next steps', body: 'Tea Market — details on loose tea' }
  const checked = reviewDraft(manual, buyer, brand, brief)
  assert.equal(checked.unresolved, false)
  assert.equal(checked.proposed.body, manual.body)
})

function render(overrides = {}) {
  const noop = () => {}
  return renderToStaticMarkup(createElement(DraftEditor, {
    lang: 'en', draft: newDraft(brand, buyer, brief), buyer, brand, brief, versions: [],
    onChange: noop, onSave: noop, onEvidence: noop, ...overrides,
  }))
}

test('a generated pilot draft offers explicit confirmation without asking to restore the template', () => {
  const generated = {
    ...newDraft(brand, buyer, brief), subject: 'Detailed introduction', body: 'Generated copy.',
    generated: { subject: 'Detailed introduction', body: 'Generated copy.' }, needsReview: true,
  }
  const markup = render({ draft: generated, pilot: { status: 'saved', canWrite: true } })
  assert.match(markup, /data-draft-confirmation/)
  assert.match(markup, /Confirm draft/)
  assert.match(markup, /Use brand template/)
  const confirmed = render({
    draft: { ...generated, confirmedHash: draftReviewHash(generated, brand, buyer) },
    pilot: { status: 'saved', canWrite: true },
  })
  assert.doesNotMatch(confirmed, /data-draft-confirmation/)
  assert.match(confirmed, /role="status">Draft confirmed\. Ready to copy\./)
})

test('a shorter new product cannot hide the old phrase in manually edited text', () => {
  const draft = newDraft(brand, buyer, brief)
  draft.body += '\nWe could discuss loose tea next week.'
  const result = reviewDraft(draft, buyer, brand, { ...brief, product: 'tea' })
  assert.equal(result.unresolved, true)
})

test('a language change with a completely custom message requires a revision in the target language', () => {
  const draft = { ...newDraft(brand, buyer, brief), subject: 'A question', body: 'Would you like an overview?' }
  const revised = { ...brief, language: 'zh' }
  assert.equal(reviewDraft(draft, buyer, brand, revised).unresolved, true)
  const manual = { ...draft, subject: '產品介紹', body: '想唔想睇下產品介紹？' }
  assert.equal(reviewDraft(manual, buyer, brand, revised).unresolved, false)
})

test('a draft from another brand stays hidden and cannot be copied or saved', () => {
  const html = render({ draft: { ...newDraft(brand, buyer, brief), brandId: 'other', subject: 'Secret' } })
  assert.doesNotMatch(html, /Secret|Copy|Save draft/)
  assert.match(html, /role="alert"/)
})

test('temporary chats replace Save with a bilingual notice and keep the other actions', () => {
  assert.match(render(), /Save draft/)
  for (const lang of ['en', 'zh']) {
    const html = render({ lang, temporary: true })
    assert.doesNotMatch(html, /Save draft|儲存草稿/)
    assert.match(html, lang === 'zh' ? /無痕對話 · 不儲存/ : /Temporary chat · not saved/)
    assert.match(html, /Copy|複製/)
    assert.match(html, /View evidence|睇依據/)
    assert.match(html, /<textarea/)
  }
})

test('copy is disabled during review and the proposed change is visible before applying it', () => {
  const html = render({ brief: { ...brief, product: 'coffee' } })
  assert.match(html, /coffee/)
  assert.match(html, /loose tea/)
  assert.match(html, /<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*?Copy/)
  assert.doesNotMatch(render(), /<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*?Copy/)
})

test('localizes controls independently of email, keeps history scoped and handles empty versions', () => {
  const saved = { ...newDraft(brand, buyer, brief), version: 1, subject: 'First subject' }
  const html = render({ lang: 'zh', versions: [saved, { ...saved, id: 'other', buyerId: 'c', subject: 'Private' }] })
  assert.match(html, /主旨/)
  assert.match(html, /複製/)
  assert.match(html, /First subject/)
  assert.doesNotMatch(html, /Private|mailto:/)
  assert.match(render(), /no saved versions/i)
})
