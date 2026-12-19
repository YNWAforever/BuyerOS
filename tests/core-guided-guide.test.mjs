import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const root = new URL('../features/live/conversation/guided/', import.meta.url)
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(root.href) && specifier === './model') {
      return next('./model.ts', context)
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.startsWith(root.href)) return next(url, context)
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: '' }
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      fileName: new URL(url).pathname,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    return { format: 'module', shortCircuit: true, source }
  },
})

const buyers = [
  ['a', 'Longdan', 'w'], ['b', 'Adams Foodservice', 'f'],
  ['c', 'Hoo Hing', 'w'], ['d', 'Ocado Retail', 'r'],
].map(([id, name, channel]) => ({
  id, name, channel, date: '2026-09-18',
  region: { zh: '倫敦', en: 'London' },
  signal: { zh: '有泰國米', en: 'Lists Thai rice' },
  question: { zh: '邊個入貨？', en: 'Who buys it?' },
}))
const guide = () => import(new URL('guide.ts', root))

test('a compound shortlist keeps the email and counts buyers, not the source list or letters', async () => {
  const { parseGoal } = await guide()
  assert.deepEqual(parseGoal('由24間揀三間值得跟進嘅英國買家，再寫一封英文開發信', buyers),
    { intent: 'list', count: 3, market: '英國', email: true, language: 'en' })
  assert.deepEqual(parseGoal('Shortlist three UK wholesalers for Thai rice and draft an email in English.', buyers),
    { intent: 'list', count: 3, market: 'UK', product: 'Thai rice', channel: 'w', email: true, language: 'en' })
  assert.deepEqual(parseGoal('揀兩間 Singapore retailers，再 draft 封中文 email', buyers),
    { intent: 'list', count: 2, market: 'Singapore', channel: 'r', email: true, language: 'zh' })
})

test('corrections keep the new product form, market, channel and quantity', async () => {
  const { parseGoal } = await guide()
  const zh = parseGoal('唔係香港，改做新加坡。唔要樽裝茶，改做散裝烏龍茶。三間改做兩間，轉做餐飲供應商', buyers)
  assert.deepEqual(zh, { intent: 'list', market: '新加坡', product: '散裝烏龍茶', count: 2, channel: 'f' })
  const en = parseGoal('Switch from Hong Kong to Singapore. Use loose-leaf tea instead of bottled tea. Make it five.', buyers)
  assert.equal(en.market, 'Singapore')
  assert.equal(en.product, 'loose-leaf tea')
  assert.equal(en.count, 5)
  assert.equal(parseGoal('產品改做燕麥奶', buyers).product, '燕麥奶')
  assert.equal(parseGoal('Change the product to organic coffee beans', buyers).product, 'organic coffee beans')
})

test('no inferred defaults, pack sizes, dates, email counts or invented buyer matches', async () => {
  const { parseGoal } = await guide()
  assert.deepEqual(parseGoal('   ', buyers), { intent: 'unknown' })
  assert.deepEqual(parseGoal('Find buyers', buyers), { intent: 'list' })
  assert.deepEqual(parseGoal('Draft one email to ADAMS FOODSERVICE', buyers),
    { intent: 'email', email: true, buyerId: 'b' })
  assert.deepEqual(parseGoal('寫封英文信俾Longdan，問10kg泰國米採購', buyers),
    { intent: 'email', email: true, language: 'en', buyerId: 'a', product: '泰國米' })
  assert.deepEqual(parseGoal('2026-09-18 Longdanish', buyers), { intent: 'unknown' })
  assert.deepEqual(parseGoal('Compare Longdan and Hoo Hing', buyers), { intent: 'compare' })
})

test('routes the other worked examples and marks research and chain requests separately', async () => {
  const { parseGoal } = await guide()
  for (const [text, intent] of [
    ['睇份文件，搵邊類客最啱', 'document'], ['Which channels are in TC-01?', 'document'],
    ['呢間啱唔啱？幫我準備聽日個會', 'meeting'], ['Prep a meeting with Hoo Hing', 'meeting'],
    ['上次話太貴，點覆？', 'objection'], ['Handle a price objection', 'objection'],
    ['出一頁進度畀老闆', 'report'], ['Write a progress report', 'report'],
    ['比較渠道', 'compare'], ['揀三間，再擬信', 'list'],
  ]) assert.equal(parseGoal(text, buyers).intent, intent, text)
  assert.equal(parseGoal('揀三間，再擬信', buyers).email, true)
  assert.deepEqual(parseGoal('搵十二間連鎖餐廳', buyers), { intent: 'list', count: 12, channel: 'f', chains: true })
  assert.deepEqual(parseGoal('Research instant tea bags in Hong Kong', buyers),
    { intent: 'list', research: true, product: 'instant tea bags', market: 'Hong Kong' })
  assert.deepEqual(parseGoal('Pick 3 of 24 foodservice distributors, no email', buyers),
    { intent: 'list', count: 3, channel: 'f', email: false })
})

test('eligibility filters only by channel and preserves the caller’s ranking', async () => {
  const { eligibleBuyers } = await guide()
  const ranked = [buyers[2], buyers[1], buyers[0]]
  assert.deepEqual(eligibleBuyers(ranked, 'w'), [buyers[2], buyers[0]])
  assert.deepEqual(eligibleBuyers(ranked), ranked)
  assert.deepEqual(eligibleBuyers(ranked, 'r'), [])
})

test('unpunctuated corrections keep the replacement and compound requests keep both steps', async () => {
  const { parseGoal } = await guide()
  assert.deepEqual(parseGoal('唔係香港改做新加坡，唔係即飲茶係散裝茶葉', buyers),
    { intent: 'list', market: '新加坡', product: '散裝茶葉' })
  assert.equal(parseGoal('Not Hong Kong but Singapore', buyers).market, 'Singapore')
  assert.equal(parseGoal('Change from bottled tea to loose leaf', buyers).product, 'loose leaf')
  assert.deepEqual(parseGoal('比較批發同零售，再揀３間，再寫封英文信', buyers),
    { intent: 'list', count: 3, email: true, language: 'en' })
  assert.equal(parseGoal('Compare buyers from our list', buyers).intent, 'compare')
  assert.equal(parseGoal('用現有名單揀三間，唔使再做研究', buyers).research, false)
  assert.equal(parseGoal('只要兩間，唔使寫信', buyers).email, false)
})

const render = async (props) => {
  const { Shortlist } = await import(new URL('shortlist.tsx', root))
  return renderToStaticMarkup(createElement(Shortlist, { buyers, lang: 'en', saved: false, ...props }))
}

test('shortlist follows selection order, with dated evidence, uncertainty and eligible replacements only', async () => {
  const html = await render({ selected: ['c', 'a'], activeId: 'a' })
  assert.ok(html.indexOf('Hoo Hing') < html.indexOf('Longdan'))
  assert.match(html, /2026-09-18/)
  assert.match(html, /Lists Thai rice/)
  assert.match(html, /Who buys it\?/)
  assert.match(html, /<option[^>]*value="b"/)
  assert.doesNotMatch(html, /<option[^>]*value="[ac]"/)
  assert.match(html, /Draft email.*Longdan/)
})

test('single buyer has a localized draft action, no impossible swap, and a saved state', async () => {
  const html = await render({ buyers: [buyers[0]], selected: ['a'], lang: 'zh', saved: true })
  assert.match(html, /有泰國米/)
  assert.match(html, /邊個入貨？/)
  assert.match(html, /寫信.*Longdan/)
  assert.match(html, /已儲存/)
  assert.doesNotMatch(html, /<select|Lists Thai rice/)
})

test('temporary chats replace Save even if saved was true, keeping evidence, swap and draft', async () => {
  for (const lang of ['zh', 'en']) {
    const html = await render({ lang, selected: ['a'], temporary: true, saved: true })
    assert.match(html, lang === 'zh' ? /無痕對話 · 不儲存/ : /Temporary chat · not saved/)
    assert.doesNotMatch(html, /<header[^>]*>.*<button[^>]*>.*<\/header>/)
    assert.match(html, /<select/)
    assert.match(html, lang === 'zh' ? /睇依據 · Longdan/ : /Evidence · Longdan/)
    assert.match(html, lang === 'zh' ? /寫信俾Longdan/ : /Draft email to Longdan/)
  }
  assert.match(await render({ selected: ['a'] }), /Save shortlist/)
})
