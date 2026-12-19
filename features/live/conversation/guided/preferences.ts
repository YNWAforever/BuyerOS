import type { Channel, Lang, Memory } from './model'

type Preference =
  | { key: 'channel'; value: Channel }
  | { key: 'language'; value: Lang }
  | { key: 'length'; value: 'short' | 'standard' }

export const preferenceText = {
  w: { zh: '優先睇批發商', en: 'Prioritize wholesalers' },
  f: { zh: '優先睇餐飲供應商', en: 'Prioritize foodservice' },
  r: { zh: '優先睇零售商', en: 'Prioritize retailers' },
  en: { zh: '用英文', en: 'Use English' },
  zh: { zh: '用中文', en: 'Use Chinese' },
  short: { zh: '寫短啲', en: 'Keep emails short' },
  standard: { zh: '用標準長度', en: 'Use standard length' },
}

export const preferenceOptions = {
  channel: ['w', 'f', 'r'],
  language: ['en', 'zh'],
  length: ['short', 'standard'],
} as const

const request = /^(?:(?:請|幫我|麻煩你)\s*)?(?:記住|記低|記得|記下)|^(?:please\s+)?remember\b(?:\s+(?:that|to))?/i
const preference = /^(?:以後|之後都|下次|往後|日後|每次|一向|我(?:哋)?(?:比較|最|都)?(?:偏好|鍾意|喜歡|習慣)|偏好|優先|首選|(?:i|we)\s+(?:prefer|like|always)\b|(?:my|our) preferred\b|always\b|next time\b|from now on\b|going forward\b|in (?:the )?future\b|prioriti[sz]e\b)/i
const ongoing = /\s+(?:from now on|going forward|in (?:the )?future|every time)[.!！。]*$/i

function preferenceDetail(text: string) {
  return text.trim().replace(request, '').replace(/^[\s:：,，]+/, '')
    .replace(preference, '').replace(ongoing, '').replace(/^[，,\s]+|[。.!！\s]+$/g, '')
}

const channelTerms: Record<Channel, RegExp> = {
  w: /批發(?:商|渠道)?|\bwholesal(?:e|ers?)\b/i,
  r: /零售(?:商|渠道)?|\bretail(?:ers?)?\b/i,
  f: /餐飲(?:供應商|渠道)?|\bfood[\s-]?service(?: suppliers?| distributors?)?\b/i,
}

// A channel changes buyer ranking. Only accept a single, positive choice.
export function preferenceChannel(text: string): Channel | undefined {
  if (text.length > 200 || text.includes('#')) return
  const choice = preferenceDetail(text)
  for (const channel of Object.keys(channelTerms) as Channel[]) {
    const rest = choice.replace(channelTerms[channel], '#')
    if (/^(?:(?:都|要|想|會|先|優先|揀|睇|搵|選|考慮|集中|做|用|係|主力|目標|英國)\s*)+#(?:先|優先|為主)?$/.test(rest)
      || /^(?:(?:look at|focus on|start with|prioriti[sz]e|prefer|choose|target|show me|go for|uk|british)\s+)*#(?:\s+(?:first|as a priority))?$/i.test(rest)
      || /^#(?:先|優先|為主)$/.test(rest)) return channel
  }
}

export function requestedPreference(input: string) {
  if (!request.test(input) && !preference.test(input) && !ongoing.test(input)) return
  const value = input.replace(request, '').replace(/^[\s:：,，]+/, '').trim()
  const detail = preferenceDetail(value)
  if (detail) return { value, detail }
}

export function classifyPreference(text: string): Preference | undefined {
  if (!text || text.length > 200) return
  const channel = preferenceChannel(text)
  if (channel) return { key: 'channel', value: channel }
  const detail = preferenceDetail(text).toLowerCase().replace(/\s+/g, ' ')
  const language = detail.match(/^(?:use |(?:write|reply|respond)(?: e-?mails?)?(?: in)? )?(english|chinese|cantonese)(?: e-?mails?)?$/)
    ?? detail.match(/^(?:都)?(?:用|寫)?(英文|中文|廣東話)(?:寫信|寫電郵|電郵|開發信|回覆)?$/)
  if (language) return { key: 'language', value: /^(english|英文)$/.test(language[1]) ? 'en' : 'zh' }

  const length = detail.match(/^(?:(?:keep|make|write|use) )?(?:(?:it|them|e-?mails?|drafts?|replies|messages?|answers?) )?(short|shorter|brief|concise|standard length|longer)(?: (?:e-?mails?|drafts?|replies|messages?|answers?))?$/)
    ?? detail.match(/^(?:都)?(?:用|寫|覆|保持)?(?:信|回覆|電郵|開發信)?(?:寫)?(短|簡短|精簡|簡潔|長|標準長度)(?:啲|一點|少少)?(?:嘅?(?:信|回覆|電郵|開發信))?$/)
  if (length) {
    const standard = /^(?:longer|standard length|長|標準長度)$/.test(length[1])
    return { key: 'length', value: standard ? 'standard' : 'short' }
  }
}

// Project only the fields a confirmed pilot preference is allowed to store.
export function canonicalPreference(item: Memory, lang: Lang): Memory | undefined {
  const preference = classifyPreference(item.text)
  if (!preference || (preference.key === 'channel' && item.scope === 'workspace')) return
  return {
    id: item.id, date: item.date, scope: item.scope ?? 'brand',
    text: preferenceText[preference.value][lang],
    ...(preference.key === 'channel' && { channel: preference.value }),
  }
}

export function upsertPreference(items: Memory[], item: Memory): Memory[] {
  const preference = classifyPreference(item.text)
  if (!preference || (preference.key === 'channel' && item.scope === 'workspace')) return items
  return [item, ...items.filter(existing =>
    (existing.scope ?? 'brand') !== (item.scope ?? 'brand') || classifyPreference(existing.text)?.key !== preference.key
  )]
}
