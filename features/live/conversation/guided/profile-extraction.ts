import type { Brand, Playbook } from './model'

export type ProfileField = 'name' | 'project' | 'product' | 'market' | 'positioning'
  | 'criteria' | 'tone' | 'exclusions' | 'approvedClaims' | 'glossary' | 'playbook'

export type ProfileSuggestion = { field: ProfileField; value: string; source: string }

export const profileFieldLabels: Record<ProfileField, { zh: string; en: string }> = {
  name: { zh: '品牌名稱', en: 'Brand name' },
  project: { zh: '專案名稱', en: 'Project' },
  product: { zh: '產品或服務', en: 'Products or services' },
  market: { zh: '優先市場', en: 'Priority markets' },
  positioning: { zh: '品牌定位', en: 'Positioning' },
  criteria: { zh: '買家條件', en: 'Buyer criteria' },
  tone: { zh: '寫信語氣', en: 'Writing tone' },
  exclusions: { zh: '避免使用', en: 'Exclusions' },
  approvedClaims: { zh: '已批准聲明', en: 'Approved claims' },
  glossary: { zh: '品牌術語', en: 'Glossary' },
  playbook: { zh: '跟進模式', en: 'Follow-up playbook' },
}

const profileLabels: Record<string, ProfileField> = {
  'brand name': 'name', '品牌名稱': 'name', '品牌名': 'name', name: 'name',
  'project': 'project', '專案': 'project',
  'products': 'product', 'product': 'product', '產品': 'product', '產品或服務': 'product',
  'markets': 'market', 'market': 'market', '市場': 'market', '優先市場': 'market',
  'positioning': 'positioning', '定位': 'positioning', '品牌定位': 'positioning',
  'buyer criteria': 'criteria', 'criteria': 'criteria', '買家條件': 'criteria', '理想買家條件': 'criteria',
  'tone': 'tone', '語氣': 'tone', '寫信語氣': 'tone',
  'approved claims': 'approvedClaims', 'claims': 'approvedClaims', '已批准聲明': 'approvedClaims',
  'glossary': 'glossary', '術語': 'glossary', '品牌術語': 'glossary',
  'exclusions': 'exclusions', '避免': 'exclusions', '避免使用': 'exclusions',
  'follow-up playbook': 'playbook', 'follow up playbook': 'playbook', 'playbook': 'playbook', '跟進模式': 'playbook',
}

const playbookValues = new Set<Playbook>(['wholesale', 'services', 'partnership', 'agency', 'saas'])

function sentenceAround(text: string, index: number, length = 0): string {
  const head = text.slice(0, index)
  const start = Math.max(head.lastIndexOf('\n'), head.lastIndexOf('.'), head.lastIndexOf('。'),
    head.lastIndexOf('!'), head.lastIndexOf('？'), head.lastIndexOf('?')) + 1
  const rest = text.slice(index + length)
  const next = rest.search(/[.!?。！？\n]/)
  const end = Math.min(text.length, index + length + (next >= 0 ? next + 1 : 180))
  return text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 240)
}

function firstSentence(text: string): { value: string; index: number } | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const match = trimmed.match(/^([\s\S]{2,280}?)(?:[.!?。！？](?=\s|$)|\n|$)/)
  const value = (match?.[1] ?? trimmed.split('\n')[0]).trim()
  if (!value) return undefined
  return { value, index: text.indexOf(value) }
}

function productList(clause: string, lang: 'en' | 'zh'): string {
  const parts = clause.replace(/\band\b/gi, ';')
    .split(/\s*(?:,|，|、|;|；|\s+同\s+|\s+以及\s+)\s*/)
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => part.replace(/^(?:a|an|the)\s+/i, '').trim())
    .filter(Boolean)
    .map(part => lang === 'zh' ? part : part.charAt(0).toLocaleUpperCase() + part.slice(1))
  return parts.join(' | ')
}

function playbookSuggestion(text: string): { value: Playbook; source: string } | undefined {
  const checks: [Playbook, RegExp][] = [
    ['partnership', /partner|alliance|reseller|channel|multi[- ]touch|合作|夥伴|渠道夥伴/i],
    ['saas', /\bsaas\b|software|platform|subscription|軟件|訂閱|平台/i],
    ['agency', /retainer|creative|marketing|agency|月費|廣告|創意/i],
    ['services', /services|consult\w*|advisory|professional|顧問|專業服務/i],
    ['wholesale', /wholesale|distributor|retail|批發|零售/i],
  ]
  for (const [value, pattern] of checks) {
    const match = pattern.exec(text)
    if (match) return { value, source: sentenceAround(text, match.index, match[0].length) }
  }
  return undefined
}

export function profileSuggestions(text: string): ProfileSuggestion[] {
  const suggestions = new Map<ProfileField, ProfileSuggestion>()
  const add = (field: ProfileField, value: string, source: string) => {
    const clean = value.trim()
    if (clean && !suggestions.has(field)) suggestions.set(field, { field, value: clean, source: source.trim().slice(0, 240) })
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([^:=：]+?)\s*[:：=]\s*(.+?)\s*$/)
    if (!match) continue
    const field = profileLabels[match[1].trim().toLowerCase()]
    if (!field) continue
    const value = match[2].trim()
    if (field === 'playbook') {
      if (playbookValues.has(value.toLowerCase() as Playbook)) add(field, value.toLowerCase(), line)
    } else add(field, value, line)
  }
  const first = firstSentence(text)
  if (first && !suggestions.has('name')) {
    const named = first.value.match(
      /^(?!We\b|Our\b|The\b|This\b|It\b)([A-Z][\p{L}\p{N}'’&.-]*(?:\s+(?!(?:helps?|offers?|provides?|builds?|delivers?|speciali[sz]es?|is|was|makes?|turns?|works?|focuses?|serves?)\b)[\p{L}\p{N}'’&.-]+){0,4})\s+(?:helps?|offers?|provides?|builds?|delivers?|speciali[sz]es?|is|was|makes?|turns?|works?|focuses?|serves?)\b/u,
    )
    if (named) add('name', named[1], sentenceAround(text, first.index, first.value.length))
  }
  if (!suggestions.has('product')) {
    const offer = /(?:\b(?:we offer|we provide|our services include|our products include|we speciali[sz]e in)\s*([^.!?\n]+))|(?:(?:我哋提供|我們提供|服務包括|產品包括)\s*([^。！？\n]+))/iu.exec(text)
    if (offer) {
      const clause = offer[1] ?? offer[2] ?? ''
      const value = productList(clause, /[\u4e00-\u9fff]/.test(clause) ? 'zh' : 'en')
      if (value) add('product', value, sentenceAround(text, offer.index, offer[0].length))
    }
  }
  if (!suggestions.has('market')) {
    const markets: [string, RegExp][] = [
      ['United Kingdom', /\b(?:United Kingdom|Great Britain|Britain|U\.K\.|UK)\b/i],
      ['Singapore', /\bSingapore\b/i], ['Hong Kong', /\bHong Kong\b/i], ['Taiwan', /\bTaiwan\b/i],
      ['China', /\bChina\b/i], ['United States', /\b(?:United States|USA|U\.S\.)\b/i],
      ['Canada', /\bCanada\b/i], ['Australia', /\bAustralia\b/i], ['Malaysia', /\bMalaysia\b/i],
    ]
    const found = markets.map(([value, pattern]) => {
      const match = pattern.exec(text)
      return match ? { value, index: match.index, length: match[0].length } : undefined
    }).filter(Boolean).sort((a, b) => a!.index - b!.index)[0]
    if (found) add('market', found.value, sentenceAround(text, found.index, found.length))
  }
  if (first && !suggestions.has('positioning') && first.value.length <= 240
      && (suggestions.get('name')?.value && first.value.startsWith(suggestions.get('name')!.value))) {
    add('positioning', first.value, first.value)
  }
  if (!suggestions.has('criteria')) {
    const own = /\b(?:we work best with|we work with|ideal (?:buyers?|customers?) (?:are|include)|our (?:ideal|best) (?:buyers?|customers?) (?:are|include)|best suited (?:to|for))\s+([^.!?\n]+)/i.exec(text)
    const chinese = /(?:最適合|最啱|理想買家係|我哋最擅長同)\s*([^。！？\n]+)/u.exec(text)
    const match = own ?? chinese
    if (match) add('criteria', match[1], sentenceAround(text, match.index, match[0].length))
  }
  if (!suggestions.has('tone')) {
    const match = /\b(?:our )?(?:writing )?tone is\s+([^.!?\n]+)/i.exec(text)
      ?? /(?:寫信語氣|語氣)(?:係|是|為)\s*([^。！？\n]+)/u.exec(text)
    if (match) add('tone', match[1], sentenceAround(text, match.index, match[0].length))
  }
  if (!suggestions.has('exclusions')) {
    const match = /\bwe avoid\s+([^.!?\n]+)/i.exec(text)
      ?? /(?:避免|唔會用|不用)\s*([^。！？\n]+)/u.exec(text)
    if (match) add('exclusions', match[1], sentenceAround(text, match.index, match[0].length))
  }
  if (!suggestions.has('playbook')) {
    const suggestedPlaybook = playbookSuggestion(text)
    if (suggestedPlaybook) add('playbook', suggestedPlaybook.value, suggestedPlaybook.source)
  }
  const order: ProfileField[] = ['name', 'product', 'market', 'positioning', 'criteria',
    'tone', 'exclusions', 'approvedClaims', 'glossary', 'playbook']
  return order.flatMap(field => suggestions.get(field) ? [suggestions.get(field)!] : [])
}

export function suggestProfile(text: string, current: Brand): Brand {
  const found: Partial<Brand> = {}
  for (const suggestion of profileSuggestions(text)) {
    if (suggestion.field === 'playbook') found.playbook = suggestion.value as Playbook
    else if (suggestion.field !== 'project') (found as Record<string, string>)[suggestion.field] = suggestion.value
  }
  if (!found.project && found.name) found.project = found.name + (current.defaultLanguage === 'zh' ? ' · 市場開拓' : ' · Market development')
  return { ...current, ...found }
}
