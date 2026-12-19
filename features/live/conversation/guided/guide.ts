import type { Buyer, Channel, Lang } from './model'
import { isSampleBuyer } from './model'

type Goal = {
  channel?: Channel
  count?: number
  product?: string
  market?: string
  email?: boolean
  language?: Lang
  buyerId?: string
  intent: 'list' | 'compare' | 'email' | 'meeting' | 'objection' | 'report' | 'document' | 'unknown'
  chains?: boolean
  research?: boolean
}

export function eligibleBuyers(buyers: Buyer[], channel?: Channel): Buyer[] {
  return buyers.filter(buyer => !isSampleBuyer(buyer) && !buyer.unclassified && (!channel || buyer.channel === channel))
}

// Remove company names before looking for words like "Wholesale" and "Retail".
function identifyBuyers(text: string, buyers: Buyer[]) {
  const ids = new Set<string>()
  const names = new Map<string, string[]>()
  for (const buyer of buyers) {
    for (const part of buyer.name.split('/')) {
      const name = part.trim().normalize('NFKC').toLowerCase()
      if (name) names.set(name, [...(names.get(name) ?? []), buyer.id])
    }
  }
  for (const name of [...names.keys()].sort((a, b) => b.length - a.length)) {
    const literal = name.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')
    text = text.replace(new RegExp('(?<![a-z0-9])' + literal + '(?![a-z0-9])', 'gi'), () => {
      for (const id of names.get(name)!) ids.add(id)
      return ' '
    })
  }
  return { text, ids }
}

const englishNumbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']
const numberPattern = new RegExp(
  '(?<![a-z0-9.-])(?:\\d+|twenty[- ](?:one|two|three|four|five|six|seven|eight|nine)|' +
  englishNumbers.join('|') + ')(?![a-z0-9-]|\\.\\d)|[一二兩三四五六七八九十廿]+', 'gi',
)

function quantity(value: string) {
  if (/^\d+$/.test(value)) return Number(value)
  if (/^[a-z]/.test(value)) {
    return value.split(/[ -]/).reduce((sum, part) => sum + englishNumbers.indexOf(part), 0)
  }
  const digit = (s: string) => '零一二三四五六七八九'.indexOf(s)
  const [tens, ones] = value.replace('兩', '二').replace('廿', '二十').split('十')
  return ones === undefined ? digit(tens) : 10 * (tens ? digit(tens) : 1) + digit(ones)
}

function buyerCount(text: string) {
  let count: number | undefined
  for (const match of text.toLowerCase().matchAll(numberPattern)) {
    const before = text.slice(0, match.index).trim()
    const after = text.slice(match.index! + match[0].length).trim()
    if (/第$|\b(?:of|from|out of)$/i.test(before) || /^(?:kg|g\b|ml|封|頁|公斤|包|份|emails?\b|letters?\b)/i.test(after)) continue
    const asksForNumber = /(?:揀|搵|選|要|改做|改為|改成|轉做|頭|只睇|\b(?:pick|select|find|choose|shortlist|top|make it|change (?:it |count )?to|only))$/i.test(before)
    const buyerUnit = /^(?:間|家|名|個(?:買家|客戶)|買家|批發|零售|餐飲|(?:[\w-]+\s+){0,3}(?:buyers?|companies|prospects?|firms?|retailers?|wholesalers?|importers?|distributors?|chains?|leads?|suppliers?)\b)/i.test(after)
    if (asksForNumber || buyerUnit || (!before && !after)) {
      const n = quantity(match[0])
      if (Number.isSafeInteger(n) && n > 0) count = n
    }
  }
  return count
}

const markets = /英國|大不列顛|新加坡|香港|澳門|台灣|臺灣|中國|日本|韓國|馬來西亞|美國|加拿大|澳洲|澳大利亞|法國|德國|越南|泰國(?!香?米|茉莉米)|\b(?:United Kingdom|Great Britain|Britain|British|U\.?K|GB|Singapore|SG|Hong Kong|HK|Maca[ou]|Taiwan|China|Japan|South Korea|Malaysia|United States|USA|Canada|Australia|France|Germany|Vietnam|Thailand)\b/gi
const products = /(?:泰國?|越南|日本)?(?:茉莉香?|香|糙|白|大)?米|(?:散裝|散葉|即溶|速溶|即飲|瓶裝|樽裝)?(?:烏龍|綠|紅|茉莉)?茶(?:葉|包|飲品)?|\b(?:(?:Thai|Vietnamese|Japanese) )?(?:(?:jasmine|fragrant|white|brown) )?rice\b|\b(?:(?:instant|loose[- ]leaf|ready[- ]to[- ]drink|bottled|RTD) )?(?:(?:oolong|green|black|jasmine) )?tea(?: bags?| leaves)?\b|\bloose[- ](?:leaf|leaves)\b/gi
const channelWords = /批發|分銷|經銷|入口商|進口商|零售|超市|餐飲|餐廳|食肆|\b(?:food[- ]?service|catering|restaurants?)(?: (?:suppliers?|distributors?|wholesalers?))?\b|\b(?:wholesale(?:rs?)?|distributors?|importers?|retail(?:ers?)?|supermarkets?|grocers?)\b/gi

function lastMention(text: string, pattern: RegExp) {
  return text.match(pattern)?.at(-1)
}

function channelFor(word: string): Channel {
  if (/餐飲|餐廳|食肆|food|catering|restaurant/i.test(word)) return 'f'
  if (/零售|超市|retail|supermarket|grocer/i.test(word)) return 'r'
  return 'w'
}

function intentFor(text: string, goal: Goal, mentions: number): Goal['intent'] {
  if (/太貴|嫌貴|異議|反對|拒絕|點覆|\b(?:objections?|too expensive|too (?:high|pricey)|pushback)\b/i.test(text)) return 'objection'
  if (/會議|開會|見客|會面|個會|見面|\b(?:meeting|agenda|talking points)\b/i.test(text)) return 'meeting'
  if (/報告|匯報|進度|周報|週報|\b(?:reports?|progress update|status update)\b/i.test(text)) return 'report'
  if (/文件|摘錄|附件|試點計劃|\b(?:documents?|pdf|file|tc[- ]?01|pilot|excerpt)\b/i.test(text)) return 'document'
  if (/揀|搵|篩選|挑選|列出|\b(?:shortlist|pick|choose|select|find|identify|rank)\b/i.test(text)) return 'list'
  if (/比較|對比|邊間|\b(?:compar(?:e|ing|ison)|versus|vs)\b/i.test(text) || mentions > 1) return 'compare'
  if (goal.email) return 'email'
  if (goal.count || goal.channel || goal.market || goal.product || goal.chains || goal.research ||
    /買家|買手|名單|客戶|\b(?:list|buyers?|prospects?|leads?)\b/i.test(text)) return 'list'
  return mentions ? 'compare' : 'unknown'
}

export function parseGoal(input: string, buyers: Buyer[]): Goal {
  const goal: Goal = { intent: 'unknown' }
  // Keep later corrections, and exclude the rejected alternative in "X instead of Y".
  const normalized = input.normalize('NFKC').replace(/\s+/g, ' ').trim()
    .replace(/(?:\binstead of\b|\brather than\b|而唔係|而不是|唔係|不要|唔要|\bnot\b(?! only))[^,。.?!;]*?(?=改做|改為|轉做|係|而是|\bbut\b|[,。.?!;]|$)/gi, ' ')
  const { text, ids } = identifyBuyers(normalized, buyers)
  if (ids.size === 1) goal.buyerId = [...ids][0]

  const market = lastMention(text, markets)
  if (market) goal.market = /^(British|Britain|U\.?K|GB|United Kingdom|Great Britain)$/i.test(market) ? 'UK' : market
  const product = lastMention(text, products)
  if (product) goal.product = product
  const namedMarket = text.match(/(?:市場\s*(?:改做|改為|轉做|係|是|:)|\bmarket\s*(?:to|is|:))\s*([^,.;。!?]+)/i)
  const namedProduct = text.match(/(?:產品\s*(?:改做|改為|轉做|係|是|:)|\bproduct\s*(?:to|is|:))\s*([^,.;。!?]+)/i)
  if (!market && namedMarket) goal.market = namedMarket[1].trim()
  if (!product && namedProduct) goal.product = namedProduct[1].trim()

  const count = buyerCount(text)
  if (count) goal.count = count
  const channels = (text.match(channelWords) ?? []).map(channelFor)
  // Comparing channels is not a choice of the last one mentioned.
  if (channels.length && (new Set(channels).size === 1 || /改做|轉做|改為|改成|switch|change to/i.test(text))) {
    goal.channel = channels.at(-1)
  }
  if (/連鎖|餐廳集團|\bchains?\b/i.test(text)) goal.chains = true
  if (/研究|調研|搜尋|搜索|\b(?:research|search|look up)\b/i.test(text)) {
    goal.research = !/(?:唔使|不用|唔好|\bno\b|without\b|don['’]t\b).{0,10}(?:研究|搜尋|搜索|research|search)/i.test(text)
  }
  const language = lastMention(text, /英文|英語|中文|廣東話|粵語|繁中|\b(?:English|Chinese|Cantonese)\b/gi)
  if (language) goal.language = /英|English/i.test(language) ? 'en' : 'zh'
  if (/電郵|郵件|開發信|介紹信|跟進信|(?:寫|擬|起草|草擬).{0,10}信|\b(?:e-?mails?|mail|outreach|introductory letter|draft (?:an? )?(?:english )?introduction|reach out)\b/i.test(text)) {
    goal.email = !/(?:唔使|不用|暫時唔|唔好|no\b|without\b|don['’]t\b).{0,12}(?:信|電郵|郵件|e-?mail|outreach)/i.test(text)
  }
  goal.intent = intentFor(text, goal, ids.size)
  return goal
}
