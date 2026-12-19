import type { ReviewQueueItem } from '../../../studio-pilot/contracts'
import type { Cockpit, FollowupItem } from './followup'
import type { MailboxItem } from './inbox'
import type { KnowledgeReviewItem, KnowledgeReviewQueue } from './knowledge-review'
import type { Brand, Lang } from './model'
import type { Room } from './session'

export type ActionKind = 'review' | 'knowledge' | 'followup' | 'reply'
export type ActionStatus = 'active' | 'closed'
export type ActionInboxFilters = {kind:'all'|ActionKind;status:'active'|'closed'|'all';mine:boolean}

export type WorkloadRow = {
  ownerId:string|null
  reviews:number
  knowledge:number
  followups:number
  replies:number
  total:number
  secondSignature:number
}

export type RuleTuningSuggestion = {
  id:string
  kind:'claims'|'sources'|'rules'
  count:number
  terms:string[]
  target:'profile'|'sources'|'knowledgeReviews'
  suggestionOnly:true
}

export type ActionEntry = {
  id:string
  kind:ActionKind
  status:ActionStatus
  priority:number
  brandId:string
  title:string
  subtitle:string
  review?:ReviewQueueItem
  knowledge?:KnowledgeReviewItem
  task?:FollowupItem
  mailbox?:MailboxItem
}

const kindLabels: Record<ActionKind, {en:string;zh:string}> = {
  review: {en:'Thread review', zh:'對話審閱'},
  knowledge: {en:'Knowledge', zh:'知識審閱'},
  followup: {en:'Follow-up', zh:'跟進'},
  reply: {en:'Buyer reply', zh:'買家回覆'},
}

export function actionKindLabel(kind:ActionKind, lang:Lang) {
  return kindLabels[kind][lang]
}

const kindOrder:Record<ActionKind,number> = {reply:0, review:1, knowledge:2, followup:3}

function knowledgePriority(item:KnowledgeReviewItem) {
  if (['resolved','rejected'].includes(item.status)) return 0
  if (['banned_phrase','unapproved_claim','numeric_conflict'].includes(item.reasonCode)) return 89
  if (item.reasonCode.startsWith('reuse_drift_')) return 86
  if (item.reasonCode === 'variant_updated') return 85
  if (['source_updated','source_removed'].includes(item.reasonCode)) return 84
  if (item.reasonCode === 'pending_knowledge') return 80
  if (item.status === 'assigned') return 79
  if (item.reasonCode === 'stale_document' || item.reasonCode === 'stale_knowledge') return 77
  if (item.kind === 'suggestion') return 74
  return 61
}

function reviewPriority(item:ReviewQueueItem, actorId:string) {
  const closed = item.reviewState === 'approved' && item.approvalValid
  if (closed) return 0
  let score = item.stalled ? 97 : item.reviewState === 'changes_requested' ? 92 :
    item.reviewState === 'in_review' ? 87 : item.reviewState === 'approved' ? 82 : 70
  if (item.assignedActorId === actorId) score += 3
  return score
}

export function buildActionInbox(input:{
  room:Room; brand:Brand; cockpit:Cockpit; knowledge:KnowledgeReviewQueue;
  threadReviews?:ReviewQueueItem[]; mailboxPending?:MailboxItem[]; actorId:string;
}):ActionEntry[] {
  const {brand,cockpit,knowledge,actorId} = input
  const entries:ActionEntry[] = []
  for (const review of input.threadReviews ?? []) {
    const closed = review.reviewState === 'approved' && review.approvalValid
    entries.push({
      id:`review:${review.threadId}`, kind:'review', status:closed?'closed':'active',
      priority:reviewPriority(review,actorId), brandId:review.brandId ?? brand.id,
      title:review.title, subtitle:review.brandName ?? brand.name, review,
    })
  }
  for (const item of knowledge.items) {
    const closed = item.status === 'resolved' || item.status === 'rejected'
    entries.push({
      id:`knowledge:${item.key}`, kind:'knowledge', status:closed?'closed':'active',
      priority:knowledgePriority(item), brandId:brand.id, title:item.title,
      subtitle:item.subtitle || brand.name, knowledge:item,
    })
  }
  for (const task of cockpit.due) {
    entries.push({
      id:`followup:${task.key}`, kind:'followup', status:'active',
      priority:76 + Math.min(12, task.priority?.score ?? 0), brandId:brand.id,
      title:task.buyerName, subtitle:task.dealName ?? task.action, task,
    })
  }
  const replyThreads = new Set<string>()
  for (const task of cockpit.replies) {
    if (task.threadId) replyThreads.add(task.threadId)
    entries.push({
      id:`reply:${task.key}`, kind:'reply', status:'active',
      priority:101 + Math.min(8, task.priority?.score ?? 0), brandId:brand.id,
      title:task.buyerName, subtitle:task.evidence, task,
    })
  }
  for (const item of input.mailboxPending ?? []) {
    if (replyThreads.has(item.threadId)) continue
    entries.push({
      id:`mailbox:${item.id}`, kind:'reply', status:'active', priority:99, brandId:brand.id,
      title:item.senderName || item.sender, subtitle:item.subject, mailbox:item,
    })
  }
  return entries.sort((left,right)=>
    right.priority-left.priority || kindOrder[left.kind]-kindOrder[right.kind] ||
    left.title.localeCompare(right.title) || left.id.localeCompare(right.id))
}

export function filterActionInbox(entries:ActionEntry[], filters:ActionInboxFilters, actorId:string) {
  return entries.filter(entry=>
    (filters.kind === 'all' || entry.kind === filters.kind) &&
    (filters.status === 'all' || entry.status === filters.status) &&
    (!filters.mine || (
      (entry.kind === 'review' && entry.review?.assignedActorId === actorId) ||
      (entry.kind === 'knowledge' && entry.knowledge?.assignedActorId === actorId) ||
      (entry.kind === 'followup' && entry.task?.ownerId === actorId)
    )))
}

export function actionInboxCounts(entries:ActionEntry[]) {
  const byKind:Record<ActionKind,number> = {review:0,knowledge:0,followup:0,reply:0}
  let active = 0
  let closed = 0
  for (const entry of entries) {
    byKind[entry.kind] += 1
    if (entry.status === 'active') active += 1
    else closed += 1
  }
  return {total:entries.length,active,closed,byKind}
}

export function reviewerWorkload(entries:ActionEntry[]):WorkloadRow[] {
  const rows = new Map<string,WorkloadRow>()
  for (const entry of entries) {
    if (entry.status !== 'active') continue
    let ownerId:string|null = null
    if (entry.kind === 'review') ownerId = entry.review?.assignedActorId ?? null
    else if (entry.kind === 'knowledge') ownerId = entry.knowledge?.assignedActorId ?? null
    else if (entry.task) ownerId = entry.task.ownerId ?? null
    const key = ownerId ?? '__unassigned'
    let row = rows.get(key)
    if (!row) {
      row = {ownerId,reviews:0,knowledge:0,followups:0,replies:0,total:0,secondSignature:0}
      rows.set(key,row)
    }
    row[entry.kind === 'review' ? 'reviews' : entry.kind === 'knowledge' ? 'knowledge'
      : entry.kind === 'followup' ? 'followups' : 'replies'] += 1
    row.total += 1
    if (entry.review?.approvalPending) row.secondSignature += 1
  }
  return [...rows.values()].sort((left,right)=>
    Number(left.ownerId === null) - Number(right.ownerId === null) ||
    right.total-left.total || (left.ownerId??'').localeCompare(right.ownerId??''))
}

export function ruleTuningSuggestions(
  rules:{code:string;acknowledgements:number;invalidations:number}[],
  knowledge:KnowledgeReviewQueue,
):RuleTuningSuggestion[] {
  const claims = new Map<string,number>()
  let sourceCount = 0
  for (const item of knowledge.items) {
    if (!['open','assigned'].includes(item.status)) continue
    if ((item.reasonCode === 'banned_phrase' || item.reasonCode === 'unapproved_claim') && item.term) {
      claims.set(item.term, (claims.get(item.term) ?? 0) + 1)
    }
    if (['source_updated','source_removed','stale_document','stale_knowledge'].includes(item.reasonCode)) {
      sourceCount += 1
    }
  }
  const suggestions:RuleTuningSuggestion[] = []
  if (claims.size) {
    const terms = [...claims.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))
    suggestions.push({id:'claims',kind:'claims',count:[...claims.values()].reduce((a,b)=>a+b,0),
      terms:terms.slice(0,4).map(([term])=>term),target:'profile',suggestionOnly:true})
  }
  if (sourceCount) {
    suggestions.push({id:'sources',kind:'sources',count:sourceCount,terms:[],
      target:'sources',suggestionOnly:true})
  }
  const usedRules = rules.filter(item=>item.acknowledgements+item.invalidations>0)
  if (usedRules.length) {
    const terms = usedRules.slice(0,4).map(item=>item.code)
    suggestions.push({id:'rules',kind:'rules',
      count:usedRules.reduce((sum,item)=>sum+item.acknowledgements+item.invalidations,0),
      terms,target:'profile',suggestionOnly:true})
  }
  return suggestions
}

export function formatDuration(seconds:number|null|undefined, lang:Lang) {
  if (seconds === null || seconds === undefined) return '—'
  if (seconds < 60) return lang === 'zh' ? `${seconds} 秒` : `${seconds}s`
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60)
    const rest = seconds % 60
    return lang === 'zh' ? `${minutes} 分 ${rest} 秒` : `${minutes}m ${rest}s`
  }
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.round((seconds % 3600) / 60)
  return lang === 'zh' ? `${hours} 小時 ${minutes} 分` : `${hours}h ${minutes}m`
}
