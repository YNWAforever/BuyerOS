import type { Lang } from './model'

const canonical = (value: string) => value.normalize('NFKC').replace(/\s+/g, '')
  .replaceAll('国', '國').replaceAll('细', '細').replaceAll('装', '裝').toLowerCase()

export function glossaryPairs(text?: string) {
  const pairs: [string, string][] = []
  if (!text) return pairs
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^(.+?)\s*(?:=>|＝|=)\s*(.+)$/)
    if (!match) continue
    const zh = match[1].trim(), en = match[2].trim()
    if (!zh || !en || zh.length > 80 || en.length > 80) continue
    pairs.push([zh, en])
  }
  return pairs
}

export function glossaryLookup(value: string, lang: Lang, glossary?: string) {
  const key = canonical(value)
  if (!key || !glossary) return undefined
  for (const [zh, en] of glossaryPairs(glossary)) {
    if (canonical(lang === 'zh' ? en : zh) === key) return lang === 'zh' ? zh : en
  }
  return undefined
}
