import type {
  Buyer, DocumentCitation, Lang, ProjectData,
} from './model'
import { isSampleBuyer } from './model'
import type { Archive, Room, Thread } from './session'
import { currentUpdate, resolvePlaybook, stageLabelFor } from './opportunities'

export type RecallKind = 'brand' | 'buyer' | 'opportunity' | 'document' | 'knowledge' | 'draft' | 'thread'
export type RecallResult = {
  id: string
  kind: RecallKind
  brandId: string
  brandName: string
  title: string
  snippet: string
  detail: string
  score: number
  meta?: string
  buyerId?: string
  dealId?: string
  threadId?: string
  draftId?: string
  knowledgeId?: string
  citation?: DocumentCitation
}

export const recallKindLabels: Record<RecallKind, { en: string; zh: string }> = {
  brand: { en: 'Brand', zh: '品牌' },
  buyer: { en: 'Buyer', zh: '買家' },
  opportunity: { en: 'Opportunity', zh: '商機' },
  document: { en: 'Document', zh: '文件' },
  knowledge: { en: 'Knowledge', zh: '知識' },
  draft: { en: 'Draft', zh: '草稿' },
  thread: { en: 'Chat', zh: '對話' },
}

function tokens(query: string) {
  return [...new Set(query.toLowerCase().trim().split(/\s+/).filter(Boolean))].slice(0, 8)
}

function match(terms: string[], ...fields: (string | null | undefined)[]) {
  if (!terms.length) return 0
  const texts = fields.filter((value): value is string => Boolean(value))
    .map(value => value.toLowerCase())
  const haystack = texts.join('\n')
  if (!terms.every(term => haystack.includes(term))) return 0
  let score = 0
  for (const term of terms) {
    if (texts[0]?.includes(term)) score += 12
    score += Math.min(6, haystack.split(term).length - 1)
  }
  return score
}

function snippet(text: string, query: string, limit = 180) {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= limit) return clean
  const lower = clean.toLowerCase()
  const first = tokens(query).map(term => lower.indexOf(term)).filter(index => index >= 0)
  const start = Math.max(0, (first.length ? Math.min(...first) : 0) - 40)
  const end = Math.min(clean.length, start + limit)
  return (start > 0 ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '')
}

function buyerRecords(room: Room, projects: ProjectData[]): Buyer[] {
  const project = projects.find(item => item.brand.id === room.brand.id)
  return [...(room.manual ?? []), ...(project?.buyers ?? [])].filter(buyer => !isSampleBuyer(buyer))
}

function threadText(thread: Thread) {
  return [
    thread.title,
    ...(thread.log ?? []).map(line => line.text),
    thread.working?.subject, thread.working?.body,
    thread.compose,
  ].filter(Boolean).join('\n')
}

export function recallSearch(
  archive: Archive,
  projects: ProjectData[],
  query: string,
  kind: RecallKind | 'all' = 'all',
  lang: Lang = 'en',
): RecallResult[] {
  const terms = tokens(query)
  if (!terms.length) return []
  const results: RecallResult[] = []
  for (const room of archive.rooms) {
    const brand = room.brand
    const base = { brandId: brand.id, brandName: brand.name }
    if (kind === 'all' || kind === 'brand') {
      const score = match(terms, brand.name, brand.project, brand.product, brand.market,
        brand.positioning, brand.criteria, brand.glossary)
      if (score) results.push({
        ...base, id: brand.id, kind: 'brand', title: brand.name,
        snippet: snippet([brand.product, brand.market, brand.positioning, brand.criteria].filter(Boolean).join(' · '), query),
        detail: [brand.product, brand.market, brand.positioning, brand.criteria, brand.exclusions]
          .filter(Boolean).join('\n'), score, meta: brand.project,
      })
    }
    if (kind === 'all' || kind === 'buyer') {
      const seen = new Set<string>()
      for (const buyer of buyerRecords(room, projects)) {
        if (seen.has(buyer.id)) continue
        seen.add(buyer.id)
        const signal = buyer.signal?.[lang] ?? buyer.signal?.en ?? ''
        const question = buyer.question?.[lang] ?? buyer.question?.en ?? ''
        const region = buyer.region?.[lang] ?? buyer.region?.en ?? ''
        const score = match(terms, buyer.name, region, signal, question)
        if (!score) continue
        results.push({
          ...base, id: buyer.id, kind: 'buyer', buyerId: buyer.id, title: buyer.name,
          snippet: snippet([region, signal, question].filter(Boolean).join(' · '), query),
          detail: [region, signal, question].filter(Boolean).join('\n'), score,
          meta: buyer.eligibility ?? (buyer.version ? 'accepted' : 'pending'),
        })
      }
    }
    if (kind === 'all' || kind === 'opportunity') {
      for (const deal of room.opportunities ?? []) {
        const update = currentUpdate(deal)
        const eventText = (deal.events ?? []).map(event => event.kind === 'update'
          ? [event.note, event.requirements, event.questions, event.action, event.timing].filter(Boolean).join(' ')
          : event.kind === 'draft' ? [event.subject, event.body].filter(Boolean).join(' ') : '')
          .join('\n')
        const buyer = buyerRecords(room, projects).find(item => item.id === deal.buyerId)
        const playbook = resolvePlaybook(room, deal)
        const stage = update ? stageLabelFor(update.stage, lang, playbook) : lang === 'zh' ? '已撤銷' : 'Undone'
        const score = match(terms, deal.name, eventText, buyer?.name)
        if (!score) continue
        results.push({
          ...base, id: deal.id, kind: 'opportunity', dealId: deal.id, buyerId: deal.buyerId,
          title: deal.name, snippet: snippet(eventText || buyer?.name || deal.name, query),
          detail: [eventText, update ? `Stage: ${stage}` : ''].filter(Boolean).join('\n'),
          score, meta: [buyer?.name, stage].filter(Boolean).join(' · '),
        })
      }
    }
    if (kind === 'all' || kind === 'document') {
      for (const doc of room.documents ?? []) {
        doc.chunks.slice(0, 60).forEach(chunk => {
          const score = match(terms, doc.name, chunk.heading, chunk.text)
          if (!score) return
          const citation: DocumentCitation = {
            docId: doc.id, docName: doc.name, sourceType: doc.sourceType,
            docVersion: doc.version, url: doc.url, chunkId: chunk.id,
            heading: chunk.heading, excerpt: chunk.text,
          }
          results.push({
            ...base, id: `${doc.id}:${chunk.id}`, kind: 'document', citation, title: doc.name,
            snippet: snippet(chunk.text, query),
            detail: [chunk.heading, chunk.text].filter(Boolean).join('\n'), score,
            meta: [chunk.heading, chunk.id, `v${doc.version}`].filter(Boolean).join(' · '),
          })
        })
      }
    }
    if (kind === 'all' || kind === 'knowledge') {
      for (const entry of room.knowledgeEntries ?? []) {
        const score = match(terms, entry.title, entry.body, entry.role)
        if (!score) continue
        results.push({
          ...base, id: entry.id, kind: 'knowledge', knowledgeId: entry.id, title: entry.title,
          snippet: snippet(entry.body, query), detail: entry.body, score,
          meta: [entry.role, entry.status, entry.sensitive ? 'sensitive' : ''].filter(Boolean).join(' · '),
        })
      }
    }
    if (kind === 'all' || kind === 'draft') {
      const buyers = buyerRecords(room, projects)
      for (const draft of room.drafts ?? []) {
        const buyer = buyers.find(item => item.id === draft.buyerId)
        const score = match(terms, draft.subject, draft.body, buyer?.name)
        if (!score) continue
        results.push({
          ...base, id: draft.id, kind: 'draft', draftId: draft.id, threadId: draft.threadId,
          buyerId: draft.buyerId, title: draft.subject,
          snippet: snippet([buyer?.name, draft.subject, draft.body].filter(Boolean).join(' · '), query),
          detail: draft.body, score,
          meta: [buyer?.name, `v${draft.version}`].filter(Boolean).join(' · '),
        })
      }
    }
    if (kind === 'all' || kind === 'thread') {
      for (const thread of room.threads ?? []) {
        const score = match(terms, threadText(thread))
        if (!score) continue
        const last = thread.log?.findLast(line => line.text.toLowerCase()
          .includes(terms[0]))?.text ?? thread.log?.at(-1)?.text ?? thread.title
        results.push({
          ...base, id: thread.id, kind: 'thread', threadId: thread.id,
          title: thread.title || (lang === 'zh' ? '未命名對話' : 'Untitled chat'),
          snippet: snippet(last, query), detail: threadText(thread), score,
          meta: thread.stage,
        })
      }
    }
  }
  return results.sort((a, b) => b.score - a.score ||
    a.brandName.localeCompare(b.brandName) || a.title.localeCompare(b.title)).slice(0, 80)
}

export function recallCounts(results: RecallResult[]) {
  const counts = { all: results.length, brand: 0, buyer: 0, opportunity: 0, document: 0,
    knowledge: 0, draft: 0, thread: 0 } as Record<RecallKind | 'all', number>
  for (const result of results) counts[result.kind] += 1
  return counts
}
