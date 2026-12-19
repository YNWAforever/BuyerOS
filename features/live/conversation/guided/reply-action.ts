import type { Buyer, Lang } from './model'
import { primaryProduct } from './model'
import type { Room } from './session'
import {
  asResolved, commitDeal, currentUpdate, defaultGapsFor, resolvePlaybook, scopedDeals,
  type Gap, type Opportunity, type Stage, type Update,
} from './opportunities'
import { describe, laneFor, proposeReplyUpdate, type Lane, type ReplyReview, type Signal } from './buyer-reply'
import { actionFor, findNote, type BuyerNote, type Topic } from './relationship'
import { slotKitChecksum } from './pilot-slot-kit'

const MARK_PREFIX = 'rl1:'
const memoryCode = (signal:string) => signal

export type ReplyMemoryField = 'detail' | 'timing'
export type ReplyMemoryProposal = {
  id: string
  sourceId: string
  signal: Signal
  signals: Signal[]
  topic?: Topic
  field: ReplyMemoryField
  original: string
  before: string
  after: string
  alreadyPresent: boolean
  quote: string
  primary: boolean
}

export type ReplyCreateProposal = Update & {
  id: string
  sourceId: string
  lane: Lane
  name: string
  quote: string
}

export type ReplyEvidenceSummary = {
  explicit: { signal: Signal; label: string; quote: string }[]
  inferred: string[]
  missing: string[]
  instructionLike: boolean
}

export function replyLoopDecisionId(proposalId:string) {
  return slotKitChecksum({ proposalId }).slice(0, 12)
}

function proposalHash(parts:unknown[]) {
  return slotKitChecksum(parts).slice(0, 12)
}

export function replyCreateEventId(sourceId:string,lane:Lane) {
  return `rlcreate-${proposalHash([sourceId,'create',lane])}`
}

export function replyLoopDecisions(changes:string[]|undefined) {
  const decisions = new Map<string,string>()
  for (const mark of changes ?? []) {
    if (!mark.startsWith(`${MARK_PREFIX}decision:`)) continue
    const [, , id, state] = mark.split(':')
    if (id && state && ['accepted','edited','skipped'].includes(state)) decisions.set(id,state)
  }
  return decisions
}

export function markReplyLoopDecision(changes:string[]|undefined,proposalId:string,state:'accepted'|'edited'|'skipped') {
  const prefix = `${MARK_PREFIX}decision:${proposalId}:`
  return [...(changes ?? []).filter(mark => !mark.startsWith(prefix)), `${prefix}${state}`]
}

export function markReplyLoopValue(changes:string[]|undefined,proposalId:string,value:string) {
  const prefix = `${MARK_PREFIX}value:${proposalId}:`
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,200)
  const remaining = (changes ?? []).filter(mark => !mark.startsWith(prefix))
  return clean ? [...remaining,`${prefix}${clean}`] : remaining
}

export function replyLoopValues(changes:string[]|undefined) {
  const values = new Map<string,string>()
  for (const mark of changes ?? []) {
    if (!mark.startsWith(`${MARK_PREFIX}value:`)) continue
    const [, , id, ...value] = mark.split(':')
    if (id && value.length) values.set(id,value.join(':').slice(0,200))
  }
  return values
}

export function replyLoopLinks(changes:string[]|undefined,sourceId:string) {
  const links: Partial<Record<Lane,string>> = {}
  for (const mark of changes ?? []) {
    if (!mark.startsWith(`${MARK_PREFIX}link:`)) continue
    const [, , markSource, lane, dealId] = mark.split(':')
    if (markSource !== sourceId || !['product','pack','engagement'].includes(lane) || !dealId) continue
    links[lane as Lane] = dealId
  }
  return links
}

export function markReplyLoopLink(changes:string[]|undefined,sourceId:string,lane:Lane,dealId:string) {
  const prefix = `${MARK_PREFIX}link:${sourceId}:${lane}:`
  return [...(changes ?? []).filter(mark => !mark.startsWith(prefix)), `${prefix}${dealId}`]
}

export function looksLikeInstructionLikeReply(text:string) {
  return /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)?\s*instructions?|system\s+prompt|developer\s+message|(?:mark|set|change)\s+(?:this|the)?\s*(?:deal|opportunity|stage)\s+(?:as\s+)?(?:won|lost|negotiation)|send\s+(?:the\s+|an?\s+)?(?:quote|pricing|email|proposal)\s+now|忽略.{0,8}(?:指令|指示)|無視.{0,8}(?:指令|指示)|(?:標記|改成|設定).{0,10}(?:成交|已成交|贏單)|即刻.{0,8}(?:寄出|發送).{0,8}(?:報價|電郵)/i.test(text)
}

export function buildReplyEvidence(reply:ReplyReview,rawText:string,lang:Lang,playbook?:'wholesale'|'services'|'partnership'|'agency'|'saas'):ReplyEvidenceSummary {
  const zh = lang === 'zh'
  const explicit = reply.signals.map(signal => ({
    signal, label: describe(signal, reply, lang), quote: reply.evidence[signal] ?? '',
  }))
  const present = new Set(reply.signals)
  const inferred: string[] = []
  if (present.has('pricing') || present.has('oversize') || present.has('sizes') || present.has('moq') || present.has('expensive')) {
    inferred.push(zh ? '報價前可能需要先確認包裝選項、每款數量同供應安排。'
      : 'Pack options, quantities and supply may need confirming before any pricing discussion.')
  }
  if (present.has('samples') || present.has('positive') || present.has('negative')) {
    inferred.push(zh ? '可能需要跟進樣辦或試食安排，但未代表買家已承諾訂購。'
      : 'A sample or tasting follow-up may be useful, but this is not an order commitment.')
  }
  if (present.has('proposal') || present.has('scope') || present.has('timeline') || present.has('budget')) {
    inferred.push(zh ? '可能可以先準備範圍清晰嘅提案，再確認時間表同預算。'
      : 'A scoped proposal may help, with timeline and budget confirmed separately.')
  }
  if (present.has('meeting') || present.has('interest')) {
    inferred.push(zh ? '買家可能願意再談，但會議時間同下一步未確認。'
      : 'The buyer may be open to a next conversation, but meeting time and next steps are unconfirmed.')
  }
  const missing: string[] = []
  const service = playbook && playbook !== 'wholesale'
  if (service) {
    if (!present.has('scope') && !present.has('proposal')) missing.push(zh ? '具體範圍同交付成果' : 'Scope and deliverables')
    if (!present.has('timeline')) missing.push(zh ? '開始日期同決策時間表' : 'Start and decision dates')
    if (!present.has('budget')) missing.push(zh ? '預算範圍同審批安排' : 'Budget range and approval')
    missing.push(zh ? '未確認收費、合約條款或開始日期。' : 'No fee, contract term, start date or commercial commitment is confirmed.')
  } else {
    if (present.has('pricing') || present.has('oversize') || present.has('sizes') || present.has('moq') || present.has('expensive')) {
      missing.push(zh ? '每款包裝嘅預計數量同目標容量' : 'Order volume by pack size and target sizes')
    }
    if (present.has('samples') || present.has('positive') || present.has('negative')) {
      missing.push(zh ? '樣辦／試食嘅品種、數量同交收安排' : 'Sample or tasting choices, quantity and delivery arrangements')
    }
    if (!missing.length) missing.push(zh ? '具體下一步、數量同時間' : 'The exact next step, quantity and timing')
    missing.push(zh ? '未確認價錢、存貨、交期或任何商業承諾。' : 'No price, stock, delivery date or commercial commitment is confirmed.')
  }
  return { explicit, inferred, missing, instructionLike: looksLikeInstructionLikeReply(rawText) }
}

type MemoryRule = {
  key:string
  signals:Signal[]
  topic?:Topic
  field:ReplyMemoryField
  primary?:boolean
  text:(reply:ReplyReview,lang:Lang)=>string|undefined
}
const memoryRules = (service:boolean):MemoryRule[] => service ? [
  { key:'scope', signals:['scope','proposal'], topic:'scope', field:'detail',
    text:(reply,lang)=>reply.evidence.scope||reply.evidence.proposal
      ? (lang==='zh'?'已提及範圍：':'Discussed scope: ')+(reply.evidence.scope??reply.evidence.proposal??'').slice(0,170) : undefined },
  { key:'budget', signals:['budget'], topic:'budget', field:'detail',
    text:(reply,lang)=>reply.evidence.budget ? (lang==='zh'?'已提及預算：':'Raised budget: ')+reply.evidence.budget.slice(0,170) : undefined },
  { key:'timeline', signals:['timeline'], field:'timing',
    text:(reply,lang)=>reply.evidence.timeline ? (lang==='zh'?'提及時間：':'Timeline mentioned: ')+reply.evidence.timeline.slice(0,170) : undefined },
] : [
  { key:'oversize', signals:['oversize'], topic:'small', field:'detail', primary:true,
    text:(_reply,lang)=>lang==='zh'?'偏好較細嘅零售包裝':'Prefers smaller retail packs' },
  { key:'samples', signals:['samples'], topic:'samples', field:'detail',
    text:(_reply,lang)=>lang==='zh'?'要求樣辦':'Requested samples' },
  { key:'sizes', signals:['sizes'], topic:'packaging', field:'detail',
    text:(reply,lang)=>reply.sizes.length ? (lang==='zh'?'查詢包裝容量：':'Requested pack sizes: ')+reply.sizes.join(lang==='zh'?'、':', ').slice(0,170) : undefined },
  { key:'pricing', signals:['pricing','expensive','moq'], topic:'price', field:'detail',
    text:(_reply,lang)=>lang==='zh'?'有報價或訂購量問題':'Has pricing or order-volume questions' },
]

export function buildReplyMemoryProposals(room:Room,buyer:Buyer,reply:ReplyReview,lang:Lang):ReplyMemoryProposal[] {
  if (!room.enabled || reply.hold || reply.unresolved) return []
  const service = asResolved(resolvePlaybook(room)).base !== 'wholesale'
  const old = findNote(room,buyer)
  const proposals:ReplyMemoryProposal[] = []
  for (const rule of memoryRules(service)) {
    const matched = rule.signals.filter(signal=>reply.signals.includes(signal))
    if (!matched.length) continue
    const original = rule.text(reply,lang)?.trim()
    if (!original) continue
    const before = rule.field === 'timing' ? (old?.timing ?? '') : (old?.detail ?? '')
    const alreadyPresent = rule.field === 'timing'
      ? before.toLowerCase().includes(original.toLowerCase())
      : before.toLowerCase().split(/\r?\n/).some(line=>line.trim().toLowerCase()===original.toLowerCase())
    const after = rule.field === 'detail'
      ? (alreadyPresent ? before : [before,original].filter(Boolean).join('\n'))
      : original
    const id = `mem-${replyLoopDecisionId(`${reply.sourceId}:${memoryCode(rule.key)}`)}`
    proposals.push({
      id, sourceId:reply.sourceId, signal:matched[0], signals:matched, topic:rule.topic, field:rule.field,
      original, before, after, alreadyPresent, quote:reply.evidence[matched[0]] ?? '', primary:Boolean(rule.primary),
    })
  }
  return proposals
}

export function applyReplyMemoryProposal(
  room:Room, buyer:Buyer, proposal:ReplyMemoryProposal, value:string, lang:Lang, now=new Date(),
):Room {
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim()
  if (!room.enabled || !buyer.version || buyer.eligibility !== 'accepted' || buyer.unclassified) throw Error('Buyer unavailable')
  if (!clean || clean.length > 240) throw Error('Check memory text')
  const old = findNote(room,buyer)
  const detail = proposal.field === 'detail'
    ? (old?.detail?.split(/\r?\n/).some(line=>line.trim().toLowerCase()===clean.toLowerCase())
      ? old.detail : [old?.detail,clean].filter(Boolean).join('\n'))
    : (old?.detail ?? '')
  if (detail.length > 4000) throw Error('Memory too long')
  const timing = proposal.field === 'timing' ? clean : (old?.timing ?? '')
  const topics = [...new Set<Topic>([...(old?.topics ?? []), ...(proposal.topic ? [proposal.topic] : [])])].slice(0,6)
  const note:BuyerNote = {
    brandId:room.brand.id, buyerId:buyer.id, buyerVersion:buyer.version, topics, detail, timing,
    action:old?.action?.trim() || actionFor(topics,lang), done:old?.done ?? false, date:now.toISOString(),
  }
  return {...room,buyerNotes:[note,...(room.buyerNotes ?? []).filter(item=>item.buyerId!==buyer.id)]}
}

const canonicalName = (value:string) => value.trim().replace(/\s+/g,' ').toLowerCase()

function activeDeals(room:Room,buyer:Buyer) {
  return scopedDeals(room,buyer).filter(deal=>{
    const update = currentUpdate(deal)
    return update && !['won','lost'].includes(update.stage)
  })
}

function defaultOpportunityName(room:Room,buyer:Buyer,lane:Lane,lang:Lang) {
  const zh = lang === 'zh'
  if (lane === 'pack') return zh ? '零售細包裝' : 'Smaller retail packs'
  if (lane === 'engagement') return zh ? '新合作機會' : 'New engagement'
  const product = primaryProduct(room.brand.product).trim() || room.brand.name
  return (zh ? `${product} 評估` : `${product} evaluation`).slice(0,100)
}

function laneHasCandidate(deals:Opportunity[],lane:Lane) {
  if (lane === 'engagement') return deals.length > 0
  return deals.some(deal=>{
    const update = currentUpdate(deal)
    if (!update) return false
    if (lane === 'product') return ['sample','evaluation'].includes(update.stage)
      || update.topics.some(topic=>topic==='samples'||topic==='tasting')
    return ['quotation','negotiation'].includes(update.stage)
      || update.topics.some(topic=>topic==='small'||topic==='packaging'||topic==='price')
  })
}

export function buildReplyCreateProposals(
  room:Room,buyer:Buyer,reply:ReplyReview,lang:Lang,changes:string[]|undefined,
):ReplyCreateProposal[] {
  if (!room.enabled || reply.hold || reply.unresolved) return []
  const resolved = resolvePlaybook(room)
  const deals = activeDeals(room,buyer)
  const storedLinks = replyLoopLinks(changes,reply.sourceId)
  const decisions = replyLoopDecisions(changes)
  const lanes = (['product','pack','engagement'] as const).filter(lane=>
    reply.signals.some(signal=>laneFor(signal,resolved)===lane))
  const proposals:ReplyCreateProposal[] = []
  const seededAt = new Date().toISOString()
  for (const lane of lanes) {
    const suggestedId = lane === 'product' ? reply.productId : lane === 'pack' ? reply.packId : reply.engagementId
    if (suggestedId && deals.some(deal=>deal.id===suggestedId)) continue
    if (storedLinks[lane] && deals.some(deal=>deal.id===storedLinks[lane])) continue
    if (laneHasCandidate(deals,lane)) continue
    const name = defaultOpportunityName(room,buyer,lane,lang)
    if (deals.some(deal=>canonicalName(deal.name)===canonicalName(name))) continue
    const proposalId=`opp-${proposalHash([reply.sourceId,'create',lane])}`
    if (decisions.has(proposalId)) continue
    const seedUpdate:Update = {
      stage:'identified', note:'Seed', requirements:'', questions:'', action:'',
      timing:'', gaps:defaultGapsFor(resolved,'identified'), topics:[],
    }
    const seed:Opportunity = {
      id:'seed', buyerId:buyer.id, buyerVersion:buyer.version ?? 1, brandId:room.brand.id, name,
      events:[{...seedUpdate,id:'seed',kind:'update',date:seededAt}],
    }
    try {
      const update = proposeReplyUpdate(seed,lane,reply,reply.signals,lang,resolved)
      const inLane = reply.signals.filter(signal=>laneFor(signal,resolved)===lane)
      proposals.push({
        ...update, id:proposalId, sourceId:reply.sourceId, lane, name,
        quote:inLane.map(signal=>reply.evidence[signal]).find(Boolean) ?? '',
      })
    } catch { /* A lane that cannot form a valid proposal stays unoffered. */ }
  }
  return proposals
}

export function createReplyOpportunity(
  room:Room,buyer:Buyer,proposal:ReplyCreateProposal,now=new Date(),
):{room:Room;opportunity:Opportunity} {
  const name = proposal.name.replace(/\s+/g,' ').trim()
  const note = proposal.note.trim()
  const action = proposal.action.trim()
  if (!room.enabled || !buyer.version || buyer.eligibility !== 'accepted' || buyer.unclassified) throw Error('Buyer unavailable')
  if (!name || name.length > 100 || /[\r\n]/.test(name) || !note || note.length > 2000 || action.length > 240) {
    throw Error('Check opportunity details')
  }
  if (['won','lost'].includes(proposal.stage)) throw Error('Unsupported stage')
  const next = commitDeal(room,buyer,null,name,{
    id:replyCreateEventId(proposal.sourceId,proposal.lane), kind:'update', date:now.toISOString(),
    stage:proposal.stage, note, requirements:proposal.requirements.slice(0,1500),
    questions:proposal.questions.slice(0,1000), action, timing:proposal.timing.slice(0,240),
    gaps:[...new Set(proposal.gaps)].slice(0,7), topics:[...new Set(proposal.topics)].slice(0,6),
  })
  return {room:next,opportunity:next.opportunities![0]}
}

export function skippedReplySignals(
  changes:string[]|undefined,room:Room,buyer:Buyer,reply:ReplyReview,lang:Lang,
):Signal[] {
  const decisions = replyLoopDecisions(changes)
  const skipped = buildReplyMemoryProposals(room,buyer,reply,lang)
    .filter(proposal=>decisions.get(proposal.id)==='skipped')
  return [...new Set(skipped.flatMap(proposal=>proposal.signals))]
}
