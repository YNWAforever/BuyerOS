import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyPreference, canonicalPreference, upsertPreference } from '../features/live/conversation/guided/preferences.ts'

const base = { id: 'm', date: '2026-12-12' }

test('a single preference saves only the localized allowlisted text and matching channel', () => {
  for (const [input, key, value, en, zh] of [
    ['Wholesalers first', 'channel', 'w', 'Prioritize wholesalers', '優先睇批發商'],
    ['以後先睇餐飲供應商', 'channel', 'f', 'Prioritize foodservice', '優先睇餐飲供應商'],
    ['Look at retailers first', 'channel', 'r', 'Prioritize retailers', '優先睇零售商'],
    ['以後用英文寫信', 'language', 'en', 'Use English', '用英文'],
    ['Always write in Cantonese', 'language', 'zh', 'Use Chinese', '用中文'],
    ['以後寫短啲', 'length', 'short', 'Keep emails short', '寫短啲'],
    ['From now on, use standard length.', 'length', 'standard', 'Use standard length', '用標準長度'],
  ]) {
    for (const text of [input, en, zh]) assert.deepEqual(classifyPreference(text), { key, value }, text)
    for (const [lang, text] of [['en', en], ['zh', zh]]) {
      assert.deepEqual(canonicalPreference({ ...base, text: input, privateNote: 'Alice' }, lang), {
        ...base, text, scope: 'brand', ...(key === 'channel' && { channel: value }),
      })
    }
  }
})

test('short and standard length work for enduring bilingual requests', () => {
  for (const text of ['From now on, keep emails short', 'write shorter emails going forward', 'Always keep it short',
    'I prefer concise replies', '我鍾意短啲嘅開發信', '以後寫信簡短啲']) {
    assert.deepEqual(classifyPreference(text), { key: 'length', value: 'short' }, text)
  }
  assert.deepEqual(classifyPreference('以後寫長啲'), { key: 'length', value: 'standard' })
  assert.deepEqual(classifyPreference('Always write longer emails'), { key: 'length', value: 'standard' })
})

test('unknown, compound, one-off, negative and commercial text cannot become a pilot preference', () => {
  for (const text of [
    '', 'I prefer a direct tone', 'short and friendly', '英文同中文', '以後寫短啲，但今次用英文。',
    '今次用英文', 'Use English this time', 'Do not use English', '唔好寫短啲', 'Never prioritize retailers',
    'Prioritize retailers and wholesalers', 'Keep emails short for Alice', 'Use English. We guarantee stock.',
    '記住我哋有有機認證', '以後用英文報價 $10', 'Prioritize wholesalers pat@example.com', 'short'.repeat(90),
  ]) {
    assert.equal(classifyPreference(text), undefined, text)
    assert.equal(canonicalPreference({ ...base, text, channel: 'w' }, 'en'), undefined, text)
  }
})

test('only language and length can be personal, without stale channel or free text', () => {
  const personal = { ...base, scope: 'workspace' }
  assert.equal(canonicalPreference({ ...personal, text: 'Retailers first' }, 'en'), undefined)
  assert.deepEqual(canonicalPreference({ ...personal, text: 'Always use English', channel: 'r' }, 'zh'),
    { ...personal, text: '用英文' })
  assert.deepEqual(canonicalPreference({ ...personal, text: 'Always write shorter emails' }, 'en'),
    { ...personal, text: 'Keep emails short' })
})

test('upsert replaces only the same preference kind in its own scope and leaves the previous list intact', () => {
  const channel = { ...base, id: 'c', text: '優先睇批發商', channel: 'w' }
  const language = { ...base, id: 'l', text: 'Use Chinese', scope: 'brand' }
  const length = { ...base, id: 's', text: 'Keep emails short' }
  const personal = { ...base, id: 'p', text: 'Use Chinese', scope: 'workspace' }
  const before = Object.freeze([channel, language, length, personal])
  const updated = { ...base, text: '用英文' }
  assert.deepEqual(upsertPreference(before, updated), [updated, channel, length, personal])
  const edited = { ...length, text: '用標準長度', scope: 'brand' }
  assert.deepEqual(upsertPreference(before, edited), [edited, channel, language, personal])
  assert.deepEqual(upsertPreference(before, { ...base, text: 'Use English for Alice' }), before)
  assert.deepEqual(upsertPreference(before, { ...channel, scope: 'workspace' }), before)
})
