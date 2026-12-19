import type {KnowledgeDriftCode, LearningProposal} from '../../../studio-pilot/contracts'
import type {Brand, KnowledgeEntry, KnowledgeRole, Lang, ReviewDecision, ReviewDecisionKind} from './model'
import type {Room} from './session'
import {conversationSuggestions, knowledgeLifecycle} from './knowledge-lifecycle'
import {knowledgeReuseDrift} from './knowledge-reuse-model'

export type ReviewQueueStatus = 'open' | 'assigned' | 'resolved' | 'rejected'
export type ReviewReasonCode =
  | 'stale_document' | 'due_document' | 'stale_knowledge' | 'due_knowledge' | 'pending_knowledge'
  | 'imported_draft' | 'reuse_drift_updated' | 'reuse_drift_pending' | 'reuse_drift_retired'
  | 'reuse_drift_changed' | 'variant_updated'
  | 'learning_knowledge' | 'learning_language' | 'learning_stage'
  | 'source_updated' | 'source_removed' | 'banned_phrase' | 'unapproved_claim' | 'numeric_conflict'
  | 'unsupported' | 'conflict' | 'reply' | 'recent' | 'history'

export type KnowledgeReviewItem = {
  key: string
  kind: ReviewDecisionKind
  reasonCode: ReviewReasonCode
  title: string
  subtitle: string
  preview: string
  targetId?: string
  threadId?: string
  documentId?: string
  knowledgeId?: string
  knowledgeStatus?: string
  reviewBy?: string
  term?: string
  values?: string[]
  sourceKind?: string
  citedVersion?: number
  currentVersion?: number | null
  importedVersion?: number
  sourceVersion?: number
  drift?: KnowledgeDriftCode
  updateAvailable?: boolean
  variantVersion?: number
  variantSiblingId?: string
  variantLanguage?: Lang
  variantSiblingLanguage?: Lang
  suggestionRole?: KnowledgeRole
  question?: string
  learning?: LearningProposal
  canReopen?: boolean
  status: ReviewQueueStatus
  assignedActorId?: string | null
  history: ReviewDecision[]
}

export type KnowledgeReviewQueue = {
  items: KnowledgeReviewItem[]
  history: ReviewDecision[]
  counts: Record<ReviewQueueStatus | 'total', number>
}

function stableKey(prefix: string, value: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${prefix}-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

const kindOrder: Record<ReviewDecisionKind, number> = {
  claim_conflict: 0, numeric_conflict: 1, source_change: 2, document: 3, knowledge: 4, learning: 5, suggestion: 6,
}
const statusOrder: Record<ReviewQueueStatus, number> = {open: 0, assigned: 1, resolved: 2, rejected: 3}

export function buildKnowledgeReviewQueue(room: Room, brand: Brand,
  archiveRooms: Room[] = [room], learningProposals: LearningProposal[] = []): KnowledgeReviewQueue {
  const today = new Date().toISOString().slice(0, 10)
  const lifecycle = knowledgeLifecycle(room, brand, today)
  const decisions = room.reviewDecisions ?? []
  const identities = new Map<string,string>()
  identities.set('brand-claims',brand.approvedClaims ?? '')
  for (const doc of room.documents ?? []) for (const chunk of doc.chunks)
    identities.set(`${doc.id}:${chunk.id}`,`${doc.version}:${stableKey('text',chunk.text)}`)
  for (const entry of room.knowledgeEntries ?? []) identities.set(entry.id,String(entry.version))
  const firstText = (chunks: {text: string}[] | undefined) =>
    (chunks ?? []).map(chunk => chunk.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, 600)
  const items: KnowledgeReviewItem[] = []
  const add = (item: Omit<KnowledgeReviewItem, 'status' | 'assignedActorId' | 'history'>) => {
    items.push({...item, status: 'open', assignedActorId: null, history: []})
  }
  for (const document of lifecycle.staleDocuments) {
    const source = room.documents?.find(entry => entry.id === document.id)
    add({
      key: stableKey('doc', `${document.id}:${source?.version}:${document.reviewBy}:stale`), kind: 'document', reasonCode: 'stale_document',
      title: document.name, subtitle: document.reviewBy ?? '', preview: firstText(source?.chunks),
      targetId: document.id, documentId: document.id, reviewBy: document.reviewBy ?? undefined,
    })
  }
  for (const document of lifecycle.dueSoonDocuments) {
    const source = room.documents?.find(entry => entry.id === document.id)
    add({
      key: stableKey('doc', `${document.id}:${source?.version}:${document.reviewBy}:due`), kind: 'document', reasonCode: 'due_document',
      title: document.name, subtitle: document.reviewBy ?? '', preview: firstText(source?.chunks),
      targetId: document.id, documentId: document.id, reviewBy: document.reviewBy ?? undefined,
    })
  }
  for (const entry of lifecycle.staleKnowledge) {
    const source = room.knowledgeEntries?.find(item => item.id === entry.id)
    add({
      key: stableKey('knowledge', `${entry.id}:${entry.version}:${entry.reviewBy}:stale`), kind: 'knowledge', reasonCode: 'stale_knowledge',
      title: entry.title, subtitle: entry.reviewBy ?? '', preview: source?.body ?? '',
      targetId: entry.id, knowledgeId: entry.id, knowledgeStatus: entry.status, reviewBy: entry.reviewBy ?? undefined,
    })
  }
  for (const entry of lifecycle.dueSoonKnowledge) {
    const source = room.knowledgeEntries?.find(item => item.id === entry.id)
    add({
      key: stableKey('knowledge', `${entry.id}:${entry.version}:${entry.reviewBy}:due`), kind: 'knowledge', reasonCode: 'due_knowledge',
      title: entry.title, subtitle: entry.reviewBy ?? '', preview: source?.body ?? '',
      targetId: entry.id, knowledgeId: entry.id, knowledgeStatus: entry.status, reviewBy: entry.reviewBy ?? undefined,
    })
  }
  for (const entry of lifecycle.pendingKnowledgeReview) {
    const source = room.knowledgeEntries?.find(item => item.id === entry.id)
    add({
      key: stableKey('knowledge', `${entry.id}:${entry.version}:pending`), kind: 'knowledge', reasonCode: 'pending_knowledge',
      title: entry.title, subtitle: '', preview: source?.body ?? '',
      targetId: entry.id, knowledgeId: entry.id, knowledgeStatus: entry.status, reviewBy: entry.reviewBy ?? undefined,
    })
  }
  for (const entry of room.knowledgeEntries ?? []) {
    if (entry.status !== 'draft' || !entry.sourceKnowledgeId) continue
    add({
      key: stableKey('reuse', `${entry.id}:${entry.version}`), kind: 'knowledge', reasonCode: 'imported_draft',
      title: entry.title, subtitle: entry.sourceBrandName ?? entry.sourceBrandId ?? '',
      preview: entry.body, targetId: entry.id, knowledgeId: entry.id,
      knowledgeStatus: entry.status, reviewBy: entry.reviewBy ?? undefined,
    })
  }
  const roomsByBrand = new Map((archiveRooms.length ? archiveRooms : [room])
    .map(item => [item.brand.id, item]))
  for (const entry of room.knowledgeEntries ?? []) {
    if (entry.status !== 'approved' || !entry.sourceBrandId || !entry.sourceKnowledgeId) continue
    const source = roomsByBrand.get(entry.sourceBrandId)?.knowledgeEntries
      ?.find(item => item.id === entry.sourceKnowledgeId)
    const drift = knowledgeReuseDrift(entry, source, today)
    if (!drift) continue
    add({
      key: stableKey('reuse-drift', `${entry.id}:${drift.copyVersion}:${drift.sourceVersion}:${drift.code}`),
      kind: 'knowledge',
      reasonCode: drift.code === 'source_updated' ? 'reuse_drift_updated'
        : drift.code === 'source_retired' ? 'reuse_drift_retired'
        : drift.code === 'source_pending' ? 'reuse_drift_pending' : 'reuse_drift_changed',
      title: entry.title, subtitle: entry.sourceBrandName ?? entry.sourceBrandId ?? '',
      preview: entry.body, targetId: entry.id, knowledgeId: entry.id,
      knowledgeStatus: entry.status, sourceKind: 'knowledge', drift: drift.code,
      sourceVersion: drift.sourceVersion, importedVersion: drift.copyVersion,
      updateAvailable: drift.updateAvailable, reviewBy: entry.reviewBy ?? undefined,
    })
  }
  const variantGroups = new Map<string, KnowledgeEntry[]>()
  for (const entry of room.knowledgeEntries ?? []) {
    if (!entry.variantGroupId || entry.status === 'expired') continue
    const group = variantGroups.get(entry.variantGroupId) ?? []
    group.push(entry)
    variantGroups.set(entry.variantGroupId, group)
  }
  for (const entries of variantGroups.values()) {
    if (entries.length < 2) continue
    const maxVersion = Math.max(...entries.map(entry => entry.variantGroupVersion ?? 1))
    const leaders = entries.filter(entry => (entry.variantGroupVersion ?? 1) === maxVersion)
    for (const entry of entries) {
      if (entry.status !== 'approved' || (entry.variantGroupVersion ?? 1) >= maxVersion) continue
      const sibling = leaders.find(item => item.id !== entry.id)
      if (!sibling) continue
      add({
        key: stableKey('variant', `${entry.id}:${entry.variantGroupVersion ?? 1}:${maxVersion}:${sibling.id}`),
        kind: 'knowledge', reasonCode: 'variant_updated', title: entry.title,
        subtitle: sibling.title, preview: sibling.body, targetId: entry.id, knowledgeId: entry.id,
        knowledgeStatus: entry.status, sourceKind: 'knowledge',
        variantVersion: maxVersion, variantSiblingId: sibling.id,
        variantLanguage: entry.language,
        variantSiblingLanguage: sibling.language,
        importedVersion: entry.variantGroupVersion ?? 1, sourceVersion: maxVersion,
        reviewBy: entry.reviewBy ?? undefined,
      })
    }
  }
  for (const change of lifecycle.sourceChanges) {
    const source = room.documents?.find(item => item.id === change.docId)
    add({
      key: stableKey('source', `${change.threadId}:${change.docId}:${change.citedVersion}:${change.currentVersion}`), kind: 'source_change',
      reasonCode: change.state === 'removed' ? 'source_removed' : 'source_updated',
      title: change.docName, subtitle: change.threadTitle, preview: firstText(source?.chunks),
      targetId: change.docId, documentId: change.docId, threadId: change.threadId,
      citedVersion: change.citedVersion, currentVersion: change.currentVersion,
    })
  }
  for (const conflict of lifecycle.claimConflicts) {
    add({
      key: stableKey('claim', JSON.stringify([conflict.kind,conflict.sourceId,identities.get(conflict.sourceId),
        conflict.term.toLowerCase(),conflict.excerpt])),
      kind: 'claim_conflict', reasonCode: conflict.kind, title: conflict.term,
      subtitle: conflict.sourceName, preview: conflict.excerpt,
      targetId: conflict.sourceId, term: conflict.term, sourceKind: conflict.sourceKind,
    })
  }
  for (const conflict of lifecycle.numericConflicts) {
    add({
      key: stableKey('numeric', JSON.stringify([conflict.unit,conflict.sharedTerm,
        conflict.sources.map(source=>[source.id,identities.get(source.id),source.values,source.excerpt])])),
      kind: 'numeric_conflict', reasonCode: 'numeric_conflict',
      title: `${conflict.sharedTerm} · ${conflict.unit} ${conflict.values.join(' / ')}`,
      subtitle: conflict.sources.map(source => source.name).join(' · '),
      preview: conflict.sources.map(source => source.excerpt).filter(Boolean).join(' · '),
      term: conflict.sharedTerm, values: conflict.values,
    })
  }
  const converted = new Set(decisions.filter(item=>item.kind==='suggestion'&&item.targetId).map(item=>item.targetId))
  for (const candidate of conversationSuggestions(room)) {
    if (room.knowledgeEntries?.some(entry=>entry.suggestedFrom===candidate.threadId &&
      (converted.has(entry.id)||entry.title===candidate.question.slice(0,200)))) continue
    add({
      key: stableKey('suggestion', `${candidate.threadId}:${candidate.question}`), kind: 'suggestion',
      reasonCode: candidate.reason, title: candidate.question.slice(0, 140),
      subtitle: candidate.threadTitle, preview: candidate.question,
      targetId: candidate.threadId, threadId: candidate.threadId,
      suggestionRole: candidate.role, question: candidate.question,
    })
  }
  for (const proposal of learningProposals) {
    add({
      key: proposal.key, kind: 'learning',
      reasonCode: proposal.evidence.source === 'outcome_stage' ? 'learning_stage'
        : proposal.evidence.source === 'language_unavailable' ? 'learning_language' : 'learning_knowledge',
      title: proposal.evidence.topic, subtitle: '', preview: '', learning: proposal,
    })
  }
  const histories = new Map<string, ReviewDecision[]>()
  for (const decision of decisions) {
    const list = histories.get(decision.itemKey) ?? []
    list.push(decision)
    histories.set(decision.itemKey, list)
  }
  const present = new Set(items.map(item=>item.key))
  for (const [key, history] of histories) {
    const latest = history.at(-1)!
    if (present.has(key)||!['approved','renewed','rejected','resolved','retired'].includes(latest.action)) continue
    const document = room.documents?.find(doc=>doc.id===latest.targetId)
    const entry = room.knowledgeEntries?.find(value=>value.id===latest.targetId)
    const current = latest.kind==='knowledge'&&entry&&entry.version===latest.targetVersion
    const learning = latest.kind==='learning'&&latest.learningEvidence
      ? {key,evidence:latest.learningEvidence} : undefined
    add({key,kind:latest.kind,reasonCode:'history',title:document?.name??entry?.title??key,
      subtitle:latest.action,preview:current?entry.body:'',targetId:latest.targetId,
      knowledgeId:current?entry.id:undefined,canReopen:!!current&&['draft','approved'].includes(entry.status),
      ...(learning?{learning}:{})})
  }
  for (const item of items) {
    const history = histories.get(item.key) ?? []
    item.history = history
    const latest = history.at(-1)
    const assignment = [...history].reverse().find(decision => decision.action==='assigned')?.assignedActorId ?? null
    item.assignedActorId = assignment
    if (!latest) item.status = assignment ? 'assigned' : 'open'
    else if (['resolved', 'renewed', 'approved', 'retired'].includes(latest.action)) item.status = 'resolved'
    else if (latest.action === 'rejected') item.status = 'rejected'
    else item.status = assignment ? 'assigned' : 'open'
  }
  items.sort((left, right) =>
    statusOrder[left.status] - statusOrder[right.status]
    || kindOrder[left.kind] - kindOrder[right.kind]
    || left.title.localeCompare(right.title))
  const counts = {open: 0, assigned: 0, resolved: 0, rejected: 0, total: items.length}
  for (const item of items) counts[item.status] += 1
  return {items, history: [...decisions].reverse(), counts}
}
