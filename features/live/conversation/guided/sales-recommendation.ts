import type { PilotPlan } from '../../../studio-pilot/contracts'
import { focusableSalesItems, salesFocus, singaporeDate, type Cockpit, type FollowupItem } from './followup'
import type { Buyer, Lang } from './model'
import { message } from './route'
import type { Thread } from './session'

export const LOCAL_SALES_PLAN_ID = 'local-sales-advice-v1'
export const LOCAL_SALES_DECISION = 'local_sales_advice'

export type SalesAskIntent = 'next_action' | 'replies' | 'due' | 'overdue' | 'quiet' | 'unscheduled' | 'buyer_next'
export type SalesAsk = { intent: SalesAskIntent; buyerIds?: string[]; query?: string }
export type SalesAdviceAction = 'review_reply' | 'prepare_followup' | 'schedule_followup' | 'wait'
export type SalesAdviceReason = 'reply' | 'overdue' | 'today' | 'stalled' | 'unscheduled' | 'future'
export type SalesAdviceRole = 'owner' | 'editor' | 'viewer'
export type SalesAdviceScope = { role?: SalesAdviceRole; actorId?: string }
export type SalesAdviceClarifyReason =
  | 'ambiguous_buyer' | 'unknown_buyer' | 'inactive_buyer' | 'no_active_opportunity' | 'not_assigned' | 'viewer'

export type SalesAdviceItem = {
  key: string
  kind: FollowupItem['kind']
  buyerId: string
  buyerName: string
  dealId?: string
  dealName?: string
  threadId?: string
  dueDate?: string
  updateDate?: string
  hint?: string
  action: SalesAdviceAction
  reason: SalesAdviceReason
  days?: number
}

export type SalesAdviceResult =
  | {
      kind: 'items'
      intent: SalesAskIntent
      buyer?: { id: string; name: string }
      items: SalesAdviceItem[]
      total: number
      waiting: number
      mode: 'act' | 'later' | 'clear'
    }
  | {
      kind: 'clarify'
      reason: SalesAdviceClarifyReason
      query?: string
      buyerName?: string
      names?: string[]
    }

const DAY = 86_400_000
const LEADING_ACTION = '(?:draft|write|send|schedule|reschedule|snooze|prepare|log|assign|mark|create|add|delete|remove|update|save|edit|translate|confirm|cancel|pause|resume|skip|complete|record)'
const ZH_ACTION = '(?:寫|擬|起草|草擬|準備|安排|寄|發送|傳送|記錄|更新|儲存|儲起|改|翻譯|暫停|恢復|完成|略過|核對|加|新增|刪除|移除|分派|建立|開)'

export function cleanInput(value: string) {
  return value.normalize('NFKC').replace(/[’‘]/g, "'").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ').trim()
}

export function looksLikeActionRequest(lower: string) {
  if (new RegExp(`^(?:(?:please|kindly)\\s+)?(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?${LEADING_ACTION}\\b`, 'i').test(lower)) return true
  if (new RegExp(`\\b(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?${LEADING_ACTION}\\b`, 'i').test(lower)) return true
  if (new RegExp(`\\b(?:should|shall)\\s+(?:i|we)\\s+(?:please\\s+)?(?:draft|write|send|schedule|reschedule|snooze|prepare|log|assign|mark|create|add|delete|remove|update|save|edit|translate|confirm|cancel|pause|resume|skip|complete|record)\\b`, 'i').test(lower)) return true
  if (new RegExp(`^(?:請|麻煩|幫我|幫手|同我|可否|可以幫我)?\\s*${ZH_ACTION}(?!吓|下)`, 'i').test(lower)) return true
  if (new RegExp(`(?:幫我|幫手|同我|請你|麻煩你|可以幫我)\\s*${ZH_ACTION}`, 'i').test(lower)) return true
  return /(?:跟進|開發|介紹|回覆|回信|感謝|報價)信|(?:跟進|開發|介紹|回覆|感謝|報價)電郵|\b(?:follow[- ]?up|intro|reply|outreach|proposal|thank[- ]?you) (?:email|e-mail|letter|draft)\b/i.test(lower)
}

function normalizeName(value: string) {
  return cleanInput(value).toLowerCase().replace(/\s+/g, ' ')
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function mentionBuyers(text: string, buyers: Buyer[]) {
  const aliases = new Map<string, Set<string>>()
  for (const buyer of buyers) {
    for (const part of [buyer.name, ...buyer.name.split('/')]) {
      const alias = normalizeName(part)
      if (alias.length < 2) continue
      const ids = aliases.get(alias) ?? new Set<string>()
      ids.add(buyer.id)
      aliases.set(alias, ids)
    }
  }
  const ids = new Set<string>()
  let remaining = text
  for (const alias of [...aliases.keys()].sort((left, right) => right.length - left.length)) {
    const start = /^[a-z0-9]/.test(alias) ? '(?<![a-z0-9])' : ''
    const end = /[a-z0-9]$/.test(alias) ? '(?![a-z0-9])' : ''
    const next = remaining.replace(new RegExp(start + escapeRegExp(alias) + end, 'g'), ' ')
    if (next === remaining) continue
    remaining = next
    for (const id of aliases.get(alias)!) ids.add(id)
  }
  return { ids: [...ids], remaining }
}

function hasBuyerAdviceCue(lower: string) {
  return /\bwhat should (?:i|we) do\b|\bwhat(?:'s| is) (?:the )?next (?:step|action|move)\b|\bnext (?:step|action|move)\b|\b(?:recommend\w*|suggest\w*|advice|recommendation)\b|\bworth (?:following[- ]?up|contacting|checking)\b|\bneeds? (?:a |my )?(?:follow[- ]?up|attention|reply|response)\b|\bany updates?\b|\bstatus\b|\bshould (?:i|we) (?:follow[- ]?up with|contact|check in with|prioriti[sz]e)\b|\bfollow[- ]?up\s*\?$/.test(lower)
    || /(?:下一步|點跟進|應該(?:點|點做|跟進)|要唔要跟進|需唔需要跟進|係咪要跟進|有冇需要跟進|建議|值得跟進|跟進(?:未|咗未|咩|啲咩|邊方面|建議)|有咩(?:要)?(?:做|跟)|點做|如何跟進|需要(?:跟進|做啲咩)|要點跟進)/.test(lower)
    || /(?:跟進|跟)\s*[?？]$/.test(lower)
}

function looksLikeUnsupportedTask(text: string, length: number) {
  if (length > 240) return true
  return /\b(?:draft|write|shortlist|research|analy[sz]e|summari[sz]e|translate|create|edit|save|assign|log|snooze|complete|reschedule|prepare|propose|book|explain|compare|e-?mails?|letters?|meetings?|agendas?|proposals?|quotations?|questions?|discounts?|competitors?|complaints?|contracts?|negotiat\w*|objections?|tastings?|samples?)\b/i.test(text)
    || /(?:寫|擬|起草|草擬|短訊|電郵|郵件|封信|會議|提案|報價|問題|草稿|翻譯|研究|規劃|計劃|比較|篩選|整理|分析|解釋|修改|建立|製作|折扣|投訴|樣辦|試食|談判|合約|品質|因為|佢話|佢要求)/.test(text)
}

function detectGeneralIntent(lower: string): SalesAskIntent | undefined {
  const replyList = /\b(?:any|what|which|show(?: me)?|list|are there|do (?:i|we) have)\b[^?]{0,100}\b(?:buyer |customer )?(?:repl(?:y|ies)|respons(?:e|es))\b[^?]{0,100}\b(?:waiting|pending|to review|for review|need(?:s|ing)? (?:review|attention|me|us)|unanswered|unreviewed|unhandled|not (?:reviewed|handled)|for me|to (?:handle|respond|answer|review))\b/
  const replyOpen = /\b(?:repl(?:y|ies)|respons(?:e|es))\b[^?]{0,60}\b(?:waiting|pending|to review|needs? review|for review|unanswered|unreviewed|unhandled)\b/
  const replyWho = /\b(?:who|which (?:buyers?|companies|accounts?))\b[^?]{0,50}\b(?:repl(?:y|ied|ies)|respond(?:ed|ed|ing|s)?)\b/
  const replyNeed = /\bwho\b[^?]{0,60}\b(?:needs?|requires?|waiting for)\b[^?]{0,45}\b(?:reply|replies|response|responses)\b/
  if (replyNeed.test(lower) || replyList.test(lower) || replyOpen.test(lower) || replyWho.test(lower)
    || /\bwho (?:should|shall) (?:i|we) (?:reply|respond) to\b/.test(lower)
    || /\bwho (?:is|are) waiting (?:for )?(?:a |my )?(?:reply|response)\b/.test(lower)) return 'replies'
  if (/(?:回覆|回應)[^？?。]{0,24}(?:待核對|未核對|等緊|未處理|未睇|未回覆|要跟進|需要跟進|要處理|等待)|(?:買家|客戶|邊個|邊間|有冇|有咩|邊啲)[^？?。]{0,24}(?:等緊|需要|要)[^？?。]{0,10}(?:回覆|回應)|(?:邊個|邊間|有冇|有咩|邊啲)[^？?。]{0,20}(?:覆咗|回覆咗|回應咗)/.test(lower)) return 'replies'
  if (/\b(?:overdue|past due|late follow[- ]?ups?|missed follow[- ]?ups?|behind on follow[- ]?ups?)\b/.test(lower)
    || /(?:逾期|過期|過咗期|遲咗(?:嘅)?跟進|逾期未跟)/.test(lower)) return 'overdue'
  if (/\b(?:gone quiet|gone cold|stalled|stale (?:opportunities|deals|buyers|leads)|quiet (?:for|deals|opportunities|buyers|accounts|leads)|neglected|no (?:reply|response|contact|word) (?:for|in|since)|who should (?:i|we) check[- ]?in (?:with|on)|haven't (?:contacted|followed up with) .* (?:in a while|for a while))\b/.test(lower)
    || /(?:靜咗|好耐(?:冇|無)(?:回覆|聯絡|消息|動靜|跟進)|停滯|沉咗|冷淡|失聯|好耐未跟進|邊個要問候)/.test(lower)) return 'quiet'
  if (/\b(?:without (?:a )?(?:follow[- ]?up )?date|no (?:follow[- ]?up )?date|needs? a (?:follow[- ]?up )?date|unscheduled|not (?:yet )?scheduled|hasn't been scheduled|have no (?:follow[- ]?up|date)|which (?:opportunities|deals|buyers) (?:have )?no date)\b/.test(lower)
    || /(?:未有跟進日期|冇跟進日期|沒有跟進日期|未安排(?:跟進|日期)?|需要安排(?:日期|跟進)?|未排期|仲未排期|無日期|未有日期|邊個未排)/.test(lower)) return 'unscheduled'
  if (/\b(?:due|scheduled for) today\b|\b(?:what(?:'s| is)|who(?:'s| is)|anything|any)\b[^?]{0,30}\bdue\b|\bwhich follow[- ]?ups? (?:are )?due\b|\bdue (?:now|this week)\b|\bfollow[- ]?ups? due\b|\bdue follow[- ]?ups?\b/.test(lower)
    || /(?:今日(?:有咩|有乜|邊啲|邊個)?(?:要)?到期|今日要跟(?:進)?(?:邊個|乜|咩)?|而家到期|邊個今日要跟|有咩(?:今日)?到期|到期(?:嘅)?(?:跟進|商機)?)/.test(lower)) return 'due'
  if (/\bwhat (?:should|shall|can) (?:i|we) do (?:next|now|today)\b|\bwhat(?:'s| is) (?:next|the next (?:step|action|move)|my next (?:step|action|move)|the priority)\b|\b(?:next best action|next action|next step|best action|best next step|where should (?:i|we) (?:start|focus|begin))\b|\b(?:what|which)\b[^?]{0,60}\b(?:needs? (?:my |our )?attention|is (?:most |the most )?(?:urgent|important|priority))\b|\bwhat should (?:i|we) (?:focus on|work on|handle|do first|tackle)\b|\bwhat needs doing\b|^(?:who|which (?:buyers?|companies?|accounts?)) (?:should|shall) (?:i|we) (?:follow[- ]?up with|contact|prioriti[sz]e)(?: (?:first|today|now))?\s*\??$/.test(lower)
    || /(?:下一個?最佳行動|下一個?(?:應該|要)?(?:做|跟進)(?:啲?咩|乜|邊個)?|下一步(?:應該|要)?(?:做|跟進)?(?:啲?咩|乜|係咩|點做)?|而家(?:最)?(?:應該|要|值得)?(?:做|跟進)(?:啲?咩|乜|邊個)?|今日(?:最)?(?:應該|要|值得)?(?:做|跟進)(?:啲?咩|乜|邊個)?|有咩(?:要|需要)?(?:跟進|做|處理)|有乜(?:要|需要)?(?:跟進|做|處理)|應該(?:先)?跟進邊個|邊個(?:最)?(?:值得|需要|應|要)(?:先)?跟進|邊個最優先|最優先(?:跟進|處理)?|今日有咩要做)/.test(lower)) return 'next_action'
  return undefined
}

function cleanBuyerQuery(value: string) {
  const cleaned = value.replace(/^[\s"'“”]+|[\s"'“”？?。.!！,，:：]+$/g, '').replace(/\s+/g, ' ')
    .replace(/^(?:(?:the|certain|a)\s+)?(?:buyer|company|customer)\s+/i, '').replace(/^(?:買家|客戶)\s*/, '').trim()
  if (!cleaned || cleaned.length > 80) return undefined
  if (/^(?:today|now|next|anything|everything|what|which|who|this|that|my|our|the team|all|今日|今天|而家|現在|聽日|明天|所有|全部|我哋|我|啲|咩|乜)$/i.test(cleaned)) return undefined
  if (/[?？]{2,}|\n/.test(cleaned)) return undefined
  return cleaned
}

function extractBuyerQuery(text: string) {
  const patterns = [
    /\bwhat should (?:i|we) do(?: (?:next|now|today|first))? (?:about|with|for|regarding) (.+?)[?.!]*$/i,
    /\bwhat(?:'s| is) (?:the )?next (?:step|action|move) (?:for|with|regarding) (.+?)[?.!]*$/i,
    /\b(?:should|do) (?:i|we) (?:follow[- ]?up with|contact|check in with|prioriti[sz]e) (.+?)[?.!]*$/i,
    /\b(?:recommend|suggest|advice|recommendation|next step|next action)\b[^,.?]{0,25}\b(?:for|about|on|regarding) (.+?)[?.!]*$/i,
    /(?:關於|對於)\s*(.+?)\s*(?:嘅)?(?:下一步|跟進|建議|點跟進|點做|要點做)[?？。！!]*$/i,
    /^(?:幫我睇吓|幫我睇下|睇吓|睇下|分析吓|分析下)\s*(.+?)\s*(?:嘅)?(?:下一步|要點跟進|應該點做|要唔要跟進|跟進建議)[?？。！!]*$/i,
    /^(.+?)\s*(?:嘅)?(?:下一步(?:係咩|是什麼|點做)?|要唔要跟進|需唔需要跟進|有冇需要跟進|應該點跟進|點跟進|跟進建議|跟進未)[?？。！!]*$/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (!match) continue
    const query = cleanBuyerQuery(match[1])
    if (query) return query
  }
  return undefined
}

export function parseSalesAsk(input: string, buyers: Buyer[]): SalesAsk | undefined {
  const clean = cleanInput(input)
  if (!clean) return undefined
  const lower = clean.toLowerCase()
  if (looksLikeActionRequest(lower) || /\b(?:documents?|files?|sources?)\b|文件|文檔|來源|(?:回覆|覆咗我)\s*:|佢話/i.test(lower)) return undefined
  if (/\b(?:replied|wrote|said)\b/.test(lower) && !/^(?:who|which (?:buyers?|companies|accounts?))\b/.test(lower)) return undefined
  if (/\b(?:and|then)\s+(?:schedule|send|update|mark)\b|(?:跟住|再|然後)\s*(?:安排|寄|改|更新)/.test(lower)) return undefined
  const { ids: buyerIds, remaining } = mentionBuyers(lower, buyers)
  if (looksLikeUnsupportedTask(remaining, clean.length)) return undefined
  if (buyerIds.length > 1) {
    return hasBuyerAdviceCue(lower) ? { intent: 'buyer_next', buyerIds } : undefined
  }
  if (buyerIds.length === 1) {
    return hasBuyerAdviceCue(lower) ? { intent: 'buyer_next', buyerIds } : undefined
  }
  const query = extractBuyerQuery(clean)
  if (query) return { intent: 'buyer_next', query }
  const intent = detectGeneralIntent(lower)
  return intent ? { intent } : undefined
}

function dayValue(value: string) {
  const parsed = Date.parse(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isFinite(parsed) ? parsed : undefined
}

function daysBetween(later: string, earlier: string) {
  const end = dayValue(later)
  const start = dayValue(earlier)
  return end === undefined || start === undefined ? 0 : Math.max(0, Math.floor((end - start) / DAY))
}

function allowedForRole(item: FollowupItem, scope: Required<SalesAdviceScope>) {
  return scope.role === 'owner' || item.kind === 'reply' || item.ownerId === scope.actorId
}

function adviceItem(item: FollowupItem, today: string): SalesAdviceItem {
  const quietDays = item.updateDate ? daysBetween(today, item.updateDate) : 0
  let action: SalesAdviceAction = 'schedule_followup'
  let reason: SalesAdviceReason = 'unscheduled'
  let days: number | undefined
  if (item.kind === 'reply') {
    action = 'review_reply'
    reason = 'reply'
  } else if (item.dueDate) {
    if (item.dueDate < today) {
      action = 'prepare_followup'
      reason = 'overdue'
      days = daysBetween(today, item.dueDate)
    } else if (item.dueDate === today) {
      action = 'prepare_followup'
      reason = 'today'
    } else {
      action = 'wait'
      reason = 'future'
      days = daysBetween(item.dueDate, today)
    }
  } else if (quietDays >= 14) {
    action = 'prepare_followup'
    reason = 'stalled'
    days = quietDays
  }
  return {
    key: item.key,
    kind: item.kind,
    buyerId: item.buyerId,
    buyerName: item.buyerName,
    ...(item.dealId ? { dealId: item.dealId } : {}),
    ...(item.dealName ? { dealName: item.dealName } : {}),
    ...(item.threadId ? { threadId: item.threadId } : {}),
    ...(item.dueDate ? { dueDate: item.dueDate } : {}),
    ...(item.updateDate ? { updateDate: item.updateDate } : {}),
    ...(item.kind === 'reply' ? { hint: item.evidence } : item.action ? { hint: item.action } : {}),
    action,
    reason,
    ...(days !== undefined ? { days } : {}),
  }
}

export function resolveSalesAdvice(input: {
  text: string
  buyers: Buyer[]
  cockpit: Cockpit
  today?: string
  role?: SalesAdviceRole
  actorId?: string
}): SalesAdviceResult | undefined {
  const role = input.role ?? 'owner'
  const scope = { role, actorId: input.actorId ?? '' }
  const today = input.today ?? singaporeDate()
  const parsed = parseSalesAsk(input.text, input.buyers)
  if (!parsed) return undefined
  if (role === 'viewer') return { kind: 'clarify', reason: 'viewer' }
  const focusScope = { role, actorId: scope.actorId }
  const defaultLimit = 3
  if (parsed.intent === 'buyer_next') {
    if (parsed.buyerIds && parsed.buyerIds.length > 1) {
      return {
        kind: 'clarify', reason: 'ambiguous_buyer',
        names: input.buyers.filter(item => parsed.buyerIds!.includes(item.id)).map(item => item.name),
      }
    }
    const buyer = parsed.buyerIds?.length ? input.buyers.find(item => item.id === parsed.buyerIds![0]) : undefined
    if (!buyer) return { kind: 'clarify', reason: 'unknown_buyer', ...(parsed.query ? { query: parsed.query } : {}) }
    if (buyer.eligibility !== 'accepted' || buyer.unclassified || !buyer.version) {
      return { kind: 'clarify', reason: 'inactive_buyer', buyerName: buyer.name }
    }
    const actionable = focusableSalesItems(input.cockpit, today, scope.actorId, focusScope).filter(item => item.buyerId === buyer.id)
    const seen = new Set(actionable.map(item => item.key))
    const upcoming = input.cockpit.upcoming
      .filter(item => item.buyerId === buyer.id && !seen.has(item.key) && allowedForRole(item, scope))
      .sort((left, right) => (left.dueDate ?? '').localeCompare(right.dueDate ?? ''))
    const matched = [...actionable, ...upcoming]
    if (!matched.length) {
      const hasOpenWork = [...input.cockpit.replies, ...input.cockpit.due, ...input.cockpit.upcoming, ...input.cockpit.stalled, ...input.cockpit.undated]
        .some(item => item.buyerId === buyer.id)
      return hasOpenWork && role !== 'owner'
        ? { kind: 'clarify', reason: 'not_assigned', buyerName: buyer.name }
        : { kind: 'clarify', reason: 'no_active_opportunity', buyerName: buyer.name }
    }
    const items = matched.slice(0, defaultLimit).map(item => adviceItem(item, today))
    return {
      kind: 'items', intent: 'buyer_next', buyer: { id: buyer.id, name: buyer.name }, items,
      total: matched.length,
      waiting: items.filter(item => item.action === 'wait').length,
      mode: items.some(item => item.action !== 'wait') ? 'act' : 'later',
    }
  }
  const ranked = focusableSalesItems(input.cockpit, today, scope.actorId, focusScope)
  let matched = ranked
  if (parsed.intent === 'replies') matched = ranked.filter(item => item.kind === 'reply')
  else if (parsed.intent === 'overdue') matched = ranked.filter(item => item.kind === 'followup' && Boolean(item.dueDate && item.dueDate < today))
  else if (parsed.intent === 'due') matched = ranked.filter(item => item.kind === 'followup' && Boolean(item.dueDate && item.dueDate <= today))
  else if (parsed.intent === 'quiet') matched = ranked.filter(item => item.kind === 'followup' && !item.dueDate && Boolean(item.updateDate && daysBetween(today, item.updateDate) >= 14))
  else if (parsed.intent === 'unscheduled') matched = ranked.filter(item => item.kind === 'followup' && !item.dueDate && !(item.updateDate && daysBetween(today, item.updateDate) >= 14))
  const focus = salesFocus(input.cockpit, today, scope.actorId, focusScope)
  const items = matched.slice(0, defaultLimit).map(item => adviceItem(item, today))
  const mode = items.length ? 'act' : parsed.intent === 'next_action' ? focus.mode : 'clear'
  return {
    kind: 'items', intent: parsed.intent, items, total: matched.length,
    waiting: parsed.intent === 'next_action' ? focus.counts.waiting : 0, mode,
  }
}

export function isLocalSalesPlan(plan: PilotPlan | undefined): boolean {
  return Boolean(plan && plan.id === LOCAL_SALES_PLAN_ID && plan.decision === LOCAL_SALES_DECISION
    && !plan.assistant && Array.isArray(plan.steps) && plan.steps.length === 0)
}

export function buildLocalSalesTurn(base: Thread, result: SalesAdviceResult, text: string, lang: Lang): Thread {
  const summary = salesAdviceSummary(result, lang)
  const asked = message({ ...base, compose: '' }, { by: 'user', text })
  const answered = message(asked, { by: 'assistant', text: summary })
  const plan: PilotPlan = {
    id: LOCAL_SALES_PLAN_ID, brief: base.brief, steps: [], decision: LOCAL_SALES_DECISION,
  }
  return {
    ...answered, plan, stage: 'report', proposal: undefined, awaitingSource: false,
    blockedBy: undefined, requestedBuyer: undefined, lastSearch: false, chains: false,
  }
}

const COPY = {
  origin: { zh: '本機銷售排序 · 未呼叫模型', en: 'Local sales ranking · No model call' },
  readonly: { zh: '確認前唔會改動任何資料', en: 'Nothing changes until you confirm' },
  openToday: { zh: '打開 Today', en: 'Open Today' },
  suggested: { zh: '建議下一步', en: 'Suggested next move' },
}

function pick(value: { zh: string; en: string }, lang: Lang) {
  return lang === 'zh' ? value.zh : value.en
}

function formatDay(value: string, lang: Lang) {
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-HK' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(date)
}

export function adviceOriginLabel(lang: Lang) { return pick(COPY.origin, lang) }
export function adviceReadOnlyLabel(lang: Lang) { return pick(COPY.readonly, lang) }
export function adviceOpenTodayLabel(lang: Lang) { return pick(COPY.openToday, lang) }
export function adviceSuggestedLabel(lang: Lang) { return pick(COPY.suggested, lang) }

export function adviceTitle(result: SalesAdviceResult, lang: Lang) {
  const zh = lang === 'zh'
  if (result.kind === 'clarify') {
    return zh ? {
      ambiguous_buyer: '你想睇邊間買家？', unknown_buyer: '搵唔到呢間買家', inactive_buyer: '買家未有活躍資格',
      no_active_opportunity: '未有需要跟進嘅商機', not_assigned: '已分派畀其他同事', viewer: '只讀檢視',
    }[result.reason] : {
      ambiguous_buyer: 'Which buyer do you mean?', unknown_buyer: 'Buyer not found', inactive_buyer: 'Buyer not active yet',
      no_active_opportunity: 'No active follow-up', not_assigned: 'Assigned to another teammate', viewer: 'Read-only access',
    }[result.reason]
  }
  if (result.intent === 'buyer_next' && result.buyer) return `${result.buyer.name} · ${zh ? '下一步' : 'Next step'}`
  return zh ? {
    next_action: '下一步建議', replies: '買家回覆待核對', due: '到期跟進', overdue: '逾期跟進',
    quiet: '停滯商機', unscheduled: '待安排日期', buyer_next: '下一步建議',
  }[result.intent] : {
    next_action: 'Next steps', replies: 'Replies to review', due: 'Follow-ups due', overdue: 'Overdue follow-ups',
    quiet: 'Quiet opportunities', unscheduled: 'Needs a follow-up date', buyer_next: 'Next steps',
  }[result.intent]
}

export function adviceReasonText(item: SalesAdviceItem, lang: Lang) {
  const zh = lang === 'zh'
  if (item.reason === 'reply') return zh ? '買家回覆待核對' : 'Buyer reply needs review'
  if (item.reason === 'overdue') return zh ? `已逾期 ${item.days ?? 0} 日` : `Overdue by ${item.days ?? 0} day${item.days === 1 ? '' : 's'}`
  if (item.reason === 'today') return zh ? '今日到期' : 'Due today'
  if (item.reason === 'stalled') return zh ? `停滯 ${item.days ?? 0} 日` : `Quiet for ${item.days ?? 0} days`
  if (item.reason === 'unscheduled') return zh ? '未有跟進日期' : 'No follow-up date'
  return zh ? `已安排 ${formatDay(item.dueDate ?? '', lang)}` : `Scheduled for ${formatDay(item.dueDate ?? '', lang)}`
}

export function adviceDetailText(item: SalesAdviceItem, lang: Lang) {
  const zh = lang === 'zh'
  if (item.reason === 'overdue' && item.dueDate) return zh ? `原定 ${formatDay(item.dueDate, lang)} 到期` : `Was due ${formatDay(item.dueDate, lang)}`
  if (item.reason === 'stalled' && item.updateDate) return zh ? `最近更新 ${formatDay(item.updateDate, lang)}` : `Last updated ${formatDay(item.updateDate, lang)}`
  if (item.reason === 'future' && item.dueDate) return zh ? `仲有 ${item.days ?? 0} 日` : `In ${item.days ?? 0} day${item.days === 1 ? '' : 's'}`
  return item.hint ?? ''
}

export function adviceActionText(action: SalesAdviceAction, lang: Lang) {
  const zh = lang === 'zh'
  return zh ? {
    review_reply: '核對回覆', prepare_followup: '準備跟進', schedule_followup: '安排跟進日期', wait: '暫時毋須行動',
  }[action] : {
    review_reply: 'Review reply', prepare_followup: 'Prepare follow-up', schedule_followup: 'Schedule follow-up', wait: 'No action needed yet',
  }[action]
}

export function adviceEmptyText(result: Extract<SalesAdviceResult, { kind: 'items' }>, lang: Lang) {
  const zh = lang === 'zh'
  if (result.intent === 'next_action') {
    if (result.mode === 'later') return zh ? `而家冇到期工作。之後有 ${result.waiting} 項已安排跟進。` : `Nothing is due now. You have ${result.waiting} scheduled follow-up${result.waiting === 1 ? '' : 's'} for later.`
    return zh ? '而家清空咗。目前冇需要處理嘅回覆、到期或停滯商機。' : 'You’re clear for now. No replies, due follow-ups or quiet opportunities need action.'
  }
  return zh ? {
    replies: '暫時冇買家回覆等緊核對。', due: '今日冇到期跟進。', overdue: '暫時冇逾期跟進。',
    quiet: '暫時冇停滯商機。', unscheduled: '所有活躍商機都已有跟進日期。', buyer_next: '暫時冇需要跟進嘅項目。',
  }[result.intent] : {
    replies: 'No buyer replies are waiting for review.', due: 'Nothing is due today.', overdue: 'No follow-ups are overdue.',
    quiet: 'No opportunities have gone quiet.', unscheduled: 'Every active opportunity already has a follow-up date.', buyer_next: 'Nothing needs follow-up right now.',
  }[result.intent]
}

export function adviceClarifyText(result: Extract<SalesAdviceResult, { kind: 'clarify' }>, lang: Lang) {
  const zh = lang === 'zh'
  if (result.reason === 'ambiguous_buyer') return zh ? '呢個要求提到多過一間買家。請揀清楚其中一間再問，唔會估。' : 'More than one buyer matches that request. Name one buyer to get a suggestion; nothing was guessed.'
  if (result.reason === 'unknown_buyer') return zh ? `喺目前品牌嘅買家入面搵唔到「${result.query ?? ''}」。冇猜測其他買家。` : `I couldn’t match “${result.query ?? ''}” to a buyer in this brand. No other buyer was guessed.`
  if (result.reason === 'inactive_buyer') return zh ? `${result.buyerName ?? '呢間買家'} 尚未獲批活躍跟進。` : `${result.buyerName ?? 'This buyer'} is not active for follow-up yet.`
  if (result.reason === 'no_active_opportunity') return zh ? `${result.buyerName ?? '呢間買家'} 目前冇需要跟進嘅活躍商機。` : `${result.buyerName ?? 'This buyer'} has no active opportunity that needs follow-up.`
  if (result.reason === 'not_assigned') return zh ? `${result.buyerName ?? '呢間買家'} 嘅待辦已分派畀其他同事。` : `${result.buyerName ?? 'This buyer'}’s open work is assigned to another teammate.`
  return zh ? '檢視者權限只可閱讀，未可以取得待辦建議。' : 'Viewer access can’t get follow-up suggestions. Ask an owner or editor.'
}

export function salesAdviceSummary(result: SalesAdviceResult, lang: Lang) {
  const title = adviceTitle(result, lang)
  if (result.kind === 'clarify') return `${title} · ${adviceClarifyText(result, lang)}`
  if (!result.items.length) return `${title} · ${adviceEmptyText(result, lang)}`
  const zh = lang === 'zh'
  const lines = [`${title} · ${adviceOriginLabel(lang)}`]
  result.items.forEach((item, index) => {
    const about = `${item.buyerName}${item.dealName ? ` · ${item.dealName}` : ''}`
    const detail = adviceDetailText(item, lang)
    lines.push(`${index + 1}. ${about} — ${adviceReasonText(item, lang)}${zh ? '；' : '; '}${adviceSuggestedLabel(lang)}${zh ? '：' : ': '}${adviceActionText(item.action, lang)}${detail ? ` · ${detail}` : ''}`)
  })
  if (result.total > result.items.length) lines.push(zh ? `仲有 ${result.total - result.items.length} 項。` : `${result.total - result.items.length} more not shown.`)
  return lines.join('\n')
}
