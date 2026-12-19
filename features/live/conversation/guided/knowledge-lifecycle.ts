import type {Brand, KnowledgeRole, Lang, LocalText} from './model'
import type {Room} from './session'

const REVIEW_WINDOW_DAYS = 14
const NUMBERED_FACT = /(?<![\w.])(\d+(?:\.\d+)?)\s*(%|(?:hours?|days?|weeks?|months?|years?|usd|hkd|sgd|eur|gbp)\b)/gi
const CLAIM_TERM = /(?<!\w)(?:(?:guarantee\w*|warrant\w*|certif\w*|organic|in stock|lowest price|discount|free delivery|lead[ -]time|award[ -]winning|proven|best[- ]in[- ]class|risk[- ]free|leading)\b|100%)|百分之百|保證|認證|有機|現貨|有貨|最低價|折扣|免運費|交貨期|獲獎/gi
const WORD = /[a-z]{4,}|[\u4e00-\u9fff]{2,}/gi
const STOP_WORDS = new Set(['that', 'this', 'with', 'from', 'have', 'will', 'your', 'their', 'they',
  'them', 'were', 'been', 'into', 'about', 'which', 'when', 'where', 'what', 'more', 'most', 'than',
  'then', 'also', 'over', 'within', 'under', 'between', 'after', 'before', 'should', 'would', 'could',
  'there', 'these', 'those', 'each', 'only', 'just', '一般', '以及', '或者', '我們', '你們', '他們',
  '可以', '包括', '服務'])

export type LifecycleDocument = {id: string; name: string; reviewBy?: string | null; owner?: string | null}
export type LifecycleKnowledge = {id: string; title: string; reviewBy?: string | null;
  status: string; version: number}
export type SourceChange = {threadId: string; threadTitle: string; docId: string; docName: string;
  citedVersion: number; currentVersion: number | null; state: 'updated' | 'removed'}
export type ClaimConflict = {kind: 'banned_phrase' | 'unapproved_claim'; term: string;
  sourceKind: 'document' | 'knowledge' | 'claim'; sourceId: string; sourceName: string; excerpt: string}
export type KnowledgeReuseConflict = {
  code: 'banned_phrase' | 'unconfirmed_claim' | 'excluded_topic'
  term: string
}
export type NumericConflict = {unit: string; values: string[]; sharedTerm: string;
  sources: {kind: string; id: string; name: string; values: string[]; excerpt: string}[]}
export type KnowledgeLifecycle = {
  today: string
  reviewWindowDays: number
  staleDocuments: LifecycleDocument[]
  dueSoonDocuments: LifecycleDocument[]
  missingReviewDocuments: LifecycleDocument[]
  staleKnowledge: LifecycleKnowledge[]
  dueSoonKnowledge: LifecycleKnowledge[]
  pendingKnowledgeReview: LifecycleKnowledge[]
  expiredKnowledge: LifecycleKnowledge[]
  missingReviewKnowledge: LifecycleKnowledge[]
  sourceChanges: SourceChange[]
  claimConflicts: ClaimConflict[]
  numericConflicts: NumericConflict[]
  counts: {
    staleDocuments: number; dueSoonDocuments: number; missingReviewDocuments: number;
    staleKnowledge: number; dueSoonKnowledge: number; pendingReview: number;
    expiredKnowledge: number; missingReviewKnowledge: number; sourceChanges: number;
    claimConflicts: number; numericConflicts: number; totalAlerts: number;
  }
}
export type ConversationSuggestion = {
  threadId: string
  threadTitle: string
  question: string
  reason: 'unsupported' | 'conflict' | 'reply' | 'recent'
  role: KnowledgeRole
}

function addDays(value: string, days: number) {
  const date = new Date(value + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function renewalDate(today: string, days = 90) {
  return addDays(today, days)
}

export function knowledgeReuseConflicts(title: string, body: string, brand: Brand): KnowledgeReuseConflict[] {
  const text = `${title}\n${body}`
  const conflicts: KnowledgeReuseConflict[] = []
  const seen = new Set<string>()
  const add = (code: KnowledgeReuseConflict['code'], term: string) => {
    const key = `${code}:${term.toLowerCase()}`
    if (!term.trim() || seen.has(key)) return
    seen.add(key)
    conflicts.push({ code, term: term.trim() })
  }
  for (const phrase of (brand.bannedPhrases ?? '').split(/[\n,，;；]+/).map(value => value.trim())) {
    if (phrase.length >= 2 && text.toLowerCase().includes(phrase.toLowerCase())) add('banned_phrase', phrase)
  }
  const approved = new Set(sentences((brand.approvedClaims ?? '').toLowerCase()))
  for (const statement of sentences(text)) {
    if (approved.has(statement.toLowerCase())) continue
    for (const match of statement.matchAll(CLAIM_TERM)) add('unconfirmed_claim', match[0])
  }
  for (const term of (brand.exclusions ?? '').split(/[\n,，;；。]+/).map(value => value.trim())) {
    if (term.length >= 3 && text.toLowerCase().includes(term.toLowerCase())) add('excluded_topic', term)
  }
  return conflicts
}

function snippet(text: string, term: string, limit = 160) {
  const clean = (text || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= limit) return clean
  const position = clean.toLowerCase().indexOf(term.toLowerCase())
  const start = Math.max(0, position >= 0 ? position - 50 : 0)
  const end = Math.min(clean.length, start + limit)
  return (start ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '')
}

function sentences(text: string) {
  return (text || '').split(/\.(?!\d)|[!?。！？\n;；]+/).map(value => value.trim().replace(/\s+/g,' ')).filter(Boolean)
}

export function currentSources(room:Room,today=new Date().toISOString().slice(0,10)){
  const sources=new Map<string,{name:string;version:number}>((room.documents??[]).map(doc=>[doc.id,doc]))
  for(const entry of room.knowledgeEntries??[]){
    if(entry.status==='approved'&&(!entry.reviewBy||entry.reviewBy>=today)&&entry.body.trim()&&entry.title.trim())
      sources.set(`knowledge:${entry.id}`,{name:entry.title,version:entry.version})
  }
  return sources
}

function lifecycleSources(room: Room, brand: Brand) {
  const result: {kind: string; id: string; name: string; text: string}[] = []
  if (brand.approvedClaims?.trim())
    result.push({kind: 'claim', id: 'brand-claims', name: 'Approved claims', text: brand.approvedClaims})
  for (const doc of room.documents ?? []) for (const chunk of doc.chunks)
    result.push({kind: 'document', id: `${doc.id}:${chunk.id}`, name: doc.name, text: chunk.text})
  for (const entry of room.knowledgeEntries ?? []) {
    if (entry.status === 'approved' && !entry.sensitive)
      result.push({kind: 'knowledge', id: entry.id, name: entry.title, text: entry.body})
  }
  return result
}

function numericConflictsFor(sources: {kind: string; id: string; name: string; text: string}[]): NumericConflict[] {
  const conflicts: NumericConflict[] = []
  const seen = new Set<string>()
  const prepared: {source: typeof sources[number]; facts: [string, string][]; tokens: Set<string>; sentence: string}[] = []
  for (const source of sources) for (const sentence of sentences(source.text)) {
    const facts: [string, string][] = []
    NUMBERED_FACT.lastIndex = 0
    for (const match of sentence.matchAll(NUMBERED_FACT))
      facts.push([match[2].toLowerCase(), match[1]])
    if (!facts.length) continue
    WORD.lastIndex = 0
    const tokens = new Set((sentence.toLowerCase().match(WORD) ?? []).filter(token => !STOP_WORDS.has(token)))
    prepared.push({source, facts, tokens, sentence})
  }
  for (let leftIndex = 0; leftIndex < prepared.length; leftIndex += 1) {
    const left = prepared[leftIndex]
    for (const right of prepared.slice(leftIndex + 1)) {
      if (left.source.kind === right.source.kind && left.source.id === right.source.id) continue
      const shared = [...left.tokens].filter(token => right.tokens.has(token)).sort()
      if (!shared.length) continue
      const units = new Set(left.facts.map(([unit]) => unit).filter(unit => right.facts.some(([other]) => other === unit)))
      for (const unit of units) {
        const leftValues = [...new Set(left.facts.filter(([u]) => u === unit).map(([, value]) => value))].sort()
        const rightValues = [...new Set(right.facts.filter(([u]) => u === unit).map(([, value]) => value))].sort()
        if (leftValues.join() === rightValues.join()) continue
        const key = [unit, shared[0], leftValues.join(','), rightValues.join(','), left.source.id, right.source.id].join('|')
        if (seen.has(key)) continue
        seen.add(key)
        conflicts.push({
          unit, values: [...new Set([...leftValues, ...rightValues])].sort(), sharedTerm: shared[0],
          sources: [
            {kind: left.source.kind, id: left.source.id, name: left.source.name,
              values: leftValues, excerpt: snippet(left.sentence, shared[0])},
            {kind: right.source.kind, id: right.source.id, name: right.source.name,
              values: rightValues, excerpt: snippet(right.sentence, shared[0])},
          ],
        })
        if (conflicts.length >= 20) return conflicts
      }
    }
  }
  return conflicts
}

export function knowledgeLifecycle(room: Room, brand: Brand, today = new Date().toISOString().slice(0, 10)): KnowledgeLifecycle {
  const horizon = addDays(today, REVIEW_WINDOW_DAYS)
  const staleDocuments: LifecycleDocument[] = []
  const dueSoonDocuments: LifecycleDocument[] = []
  const missingReviewDocuments: LifecycleDocument[] = []
  for (const doc of room.documents ?? []) {
    const item = {id: doc.id, name: doc.name, reviewBy: doc.reviewBy, owner: doc.owner}
    if (!doc.reviewBy) missingReviewDocuments.push(item)
    else if (doc.reviewBy < today) staleDocuments.push(item)
    else if (doc.reviewBy <= horizon) dueSoonDocuments.push(item)
  }
  const staleKnowledge: LifecycleKnowledge[] = []
  const dueSoonKnowledge: LifecycleKnowledge[] = []
  const pendingKnowledgeReview: LifecycleKnowledge[] = []
  const expiredKnowledge: LifecycleKnowledge[] = []
  const missingReviewKnowledge: LifecycleKnowledge[] = []
  for (const entry of room.knowledgeEntries ?? []) {
    const item = {id: entry.id, title: entry.title, reviewBy: entry.reviewBy, status: entry.status, version: entry.version}
    if (entry.status === 'in_review') pendingKnowledgeReview.push(item)
    else if (entry.status === 'expired') expiredKnowledge.push(item)
    if (entry.status === 'approved') {
      if (!entry.reviewBy) missingReviewKnowledge.push(item)
      else if (entry.reviewBy < today) staleKnowledge.push(item)
      else if (entry.reviewBy <= horizon) dueSoonKnowledge.push(item)
    }
  }
  const documents = currentSources(room,today)
  const sourceChanges: SourceChange[] = []
  const seenChanges = new Set<string>()
  for (const thread of room.threads ?? []) {
    const citations = [
      ...(thread.log ?? []).flatMap(line => line.citations ?? []),
      ...(thread.plan?.assistant?.document?.citations ?? []),
      ...(thread.plan?.assistant?.document?.citation ? [thread.plan.assistant.document.citation] : []),
    ]
    for (const citation of citations) {
      if (!citation?.docId) continue
      const key = `${thread.id}:${citation.docId}`
      if (seenChanges.has(key)) continue
      const current = documents.get(citation.docId)
      const citedVersion = citation.docVersion ?? 1
      if (!current) {
        seenChanges.add(key)
        sourceChanges.push({threadId: thread.id, threadTitle: thread.title || 'Chat', docId: citation.docId,
          docName: citation.docName, citedVersion, currentVersion: null, state: 'removed'})
      } else if (citedVersion !== current.version) {
        seenChanges.add(key)
        sourceChanges.push({threadId: thread.id, threadTitle: thread.title || 'Chat', docId: citation.docId,
          docName: current.name, citedVersion, currentVersion: current.version, state: 'updated'})
      }
    }
  }
  const approvedClaims = new Set(sentences((brand.approvedClaims ?? '').toLowerCase()))
  const banned = (brand.bannedPhrases ?? '').split(/[\n,，;；]+/).map(item => item.trim())
    .filter(item => item.length >= 2)
  const claimConflicts: ClaimConflict[] = []
  const seenClaims = new Set<string>()
  const sources = lifecycleSources(room, brand)
  for (const source of sources) {
    if (source.kind === 'claim') continue
    for (const phrase of banned) if (source.text.toLowerCase().includes(phrase.toLowerCase())) {
      const key = `banned|${source.id}|${phrase.toLowerCase()}`
      if (seenClaims.has(key)) continue
      seenClaims.add(key)
      claimConflicts.push({kind: 'banned_phrase', term: phrase, sourceKind: source.kind as ClaimConflict['sourceKind'],
        sourceId: source.id, sourceName: source.name, excerpt: snippet(source.text, phrase)})
    }
    CLAIM_TERM.lastIndex = 0
    const unconfirmed = sentences(source.text).filter(statement => !approvedClaims.has(statement.toLowerCase()))
    for (const match of unconfirmed.join('\n').matchAll(CLAIM_TERM)) {
      const term = match[0]
      const key = `claim|${source.id}|${term.toLowerCase()}`
      if (seenClaims.has(key)) continue
      seenClaims.add(key)
      claimConflicts.push({kind: 'unapproved_claim', term, sourceKind: source.kind as ClaimConflict['sourceKind'],
        sourceId: source.id, sourceName: source.name, excerpt: snippet(source.text, term)})
      if (claimConflicts.length >= 50) break
    }
    if (claimConflicts.length >= 50) break
  }
  const numericConflicts = numericConflictsFor(sources)
  const counts = {
    staleDocuments: staleDocuments.length, dueSoonDocuments: dueSoonDocuments.length,
    missingReviewDocuments: missingReviewDocuments.length, staleKnowledge: staleKnowledge.length,
    dueSoonKnowledge: dueSoonKnowledge.length, pendingReview: pendingKnowledgeReview.length,
    expiredKnowledge: expiredKnowledge.length, missingReviewKnowledge: missingReviewKnowledge.length,
    sourceChanges: sourceChanges.length, claimConflicts: claimConflicts.length,
    numericConflicts: numericConflicts.length, totalAlerts: 0,
  }
  counts.totalAlerts = counts.staleDocuments + counts.dueSoonDocuments + counts.staleKnowledge
    + counts.pendingReview + counts.expiredKnowledge + counts.sourceChanges
    + counts.claimConflicts + counts.numericConflicts
  return {
    today, reviewWindowDays: REVIEW_WINDOW_DAYS,
    staleDocuments, dueSoonDocuments, missingReviewDocuments: missingReviewDocuments.slice(0, 20),
    staleKnowledge, dueSoonKnowledge, pendingKnowledgeReview, expiredKnowledge,
    missingReviewKnowledge: missingReviewKnowledge.slice(0, 50),
    sourceChanges: sourceChanges.slice(0, 50), claimConflicts, numericConflicts, counts,
  }
}

function roleFor(question: string): KnowledgeRole {
  if (/pric\w*|fee|cost|discount|objection|expensive|價|貴|收費|折扣|異議/i.test(question)) return 'objection'
  if (/case|proof|result|testimonial|案例|成效|證明/i.test(question)) return 'proof'
  if (/scope|deliver|service|process|time|範圍|交付|服務|流程|時間/i.test(question)) return 'offer'
  if (/about|company|background|certif|背景|認證|經驗|簡介/i.test(question)) return 'profile'
  if (/email|proposal|write|wording|電郵|提案|撰寫/i.test(question)) return 'template'
  return 'general'
}

export function conversationSuggestions(room: Room): ConversationSuggestion[] {
  const suggestions: ConversationSuggestion[] = []
  const seen = new Set<string>()
  for (const thread of room.threads ?? []) {
    const question = [...(thread.log ?? [])].reverse().find(line => line.by === 'user')?.text?.trim()
    if (!question) continue
    const answer = thread.plan?.assistant?.document
    const reply = thread.plan?.assistant?.reply
    let reason: ConversationSuggestion['reason'] | undefined
    if (answer && answer.supported === false) reason = 'unsupported'
    else if (answer?.conflict) reason = 'conflict'
    else if (reply?.blocked || reply?.hold) reason = 'reply'
    if (!reason) continue
    const key = `${thread.id}|${question.slice(0, 80)}`
    if (seen.has(key)) continue
    seen.add(key)
    suggestions.push({threadId: thread.id, threadTitle: thread.title || 'Chat', question,
      reason, role: roleFor(question)})
    if (suggestions.length >= 6) break
  }
  if (suggestions.length < 6) {
    for (const thread of (room.threads ?? []).slice(0, 6)) {
      const question = [...(thread.log ?? [])].reverse().find(line => line.by === 'user')?.text?.trim()
      if (!question) continue
      const key = `${thread.id}|${question.slice(0, 80)}`
      if (seen.has(key)) continue
      seen.add(key)
      suggestions.push({threadId: thread.id, threadTitle: thread.title || 'Chat', question,
        reason: 'recent', role: roleFor(question)})
      if (suggestions.length >= 6) break
    }
  }
  return suggestions
}
