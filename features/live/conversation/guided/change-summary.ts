import type { Archive, Room } from './session'

export type ChangeKind =
  | 'brand' | 'profile' | 'playbook' | 'memory' | 'document' | 'knowledge' | 'buyer'
  | 'shortlist' | 'draft' | 'thread' | 'opportunity' | 'followup' | 'cadence' | 'notes'
  | 'onboarding' | 'demo' | 'library'

export type ChangeSummary = {
  items: string[]
  kinds: ChangeKind[]
}

type Translator = (zh: string, en: string) => string

const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right)
const byId = <T extends { id: string }>(items: T[] | undefined) => new Map((items ?? []).map(item => [item.id, item]))
const addedIds = <T extends { id: string }>(before: T[] | undefined, after: T[] | undefined) => {
  const existing = new Set((before ?? []).map(item => item.id))
  return (after ?? []).filter(item => !existing.has(item.id))
}
const changedIds = <T extends { id: string }>(before: T[] | undefined, after: T[] | undefined) => {
  const prior = byId(before)
  return (after ?? []).filter(item => {
    const old = prior.get(item.id)
    return old !== undefined && !same(old, item)
  })
}
const removedIds = <T extends { id: string }>(before: T[] | undefined, after: T[] | undefined) => {
  const current = new Set((after ?? []).map(item => item.id))
  return (before ?? []).filter(item => !current.has(item.id))
}
const plural = (count: number, one: string, many: string) => count === 1 ? one : many

export function summarizeArchiveChange(before: Archive, after: Archive, brandId: string, t: Translator): ChangeSummary {
  if (before === after) return { items: [], kinds: [] }
  const items: string[] = []
  const kinds: ChangeKind[] = []
  const add = (kind: ChangeKind, zh: string, en: string) => {
    if (!kinds.includes(kind)) kinds.push(kind)
    items.push(t(zh, en))
  }
  const oldRoom = before.rooms.find(room => room.brand.id === brandId)
  const room = after.rooms.find(entry => entry.brand.id === brandId)
  if (!oldRoom && room) {
    add('brand', '建立新品牌', 'Created a new brand')
    return { items, kinds }
  }
  if (oldRoom && !room) {
    add('brand', '移除品牌', 'Removed a brand')
    return { items, kinds }
  }
  if (!room || !oldRoom) return { items, kinds }
  const prior = oldRoom as Room
  const next = room as Room

  const profileFields = ['name', 'project', 'product', 'market', 'positioning', 'criteria', 'tone',
    'exclusions', 'glossary', 'approvedClaims', 'signature', 'bannedPhrases', 'defaultLanguage',
    'needsFirst', 'packaging', 'terminology', 'aiModel', 'aiBudgetUsd', 'approvalPolicy', 'requireSecondApproval']
  const profileChanges = profileFields.filter(field =>
    !same((prior.brand as unknown as Record<string, unknown>)[field], (next.brand as unknown as Record<string, unknown>)[field]))
  if (profileChanges.length) {
    add('profile', `更新品牌檔案（${profileChanges.length} 個欄位）`,
      `Updated brand profile (${profileChanges.length} ${plural(profileChanges.length, 'field', 'fields')})`)
  }
  if (!same(prior.brand.playbookConfig, next.brand.playbookConfig)
      || !same(prior.brand.playbook, next.brand.playbook)
      || !same(prior.playbookProposal, next.playbookProposal)
      || !same(prior.playbookHistory, next.playbookHistory)) {
    add('playbook', '更新 Playbook 設定', 'Updated playbook settings')
  }
  if (!same(before.playbookLibrary, after.playbookLibrary)) {
    add('library', '更新 Playbook 範本庫', 'Updated the playbook library')
  }
  if (!same(before.personal, after.personal) || !same(prior.memories, next.memories)) {
    add('memory', '更新偏好或品牌記憶', 'Updated preferences or brand memory')
  }
  const addedDocs = addedIds(prior.documents, next.documents)
  const changedDocs = changedIds(prior.documents, next.documents)
  const removedDocs = removedIds(prior.documents, next.documents)
  if (addedDocs.length) add('document', `加入 ${addedDocs.length} 份品牌文件`,
    `Added ${addedDocs.length} brand ${plural(addedDocs.length, 'document', 'documents')}`)
  if (changedDocs.length) add('document', `更新 ${changedDocs.length} 份品牌文件`,
    `Updated ${changedDocs.length} brand ${plural(changedDocs.length, 'document', 'documents')}`)
  if (removedDocs.length) add('document', `移除 ${removedDocs.length} 份品牌文件`,
    `Removed ${removedDocs.length} brand ${plural(removedDocs.length, 'document', 'documents')}`)
  const addedKnowledge = addedIds(prior.knowledgeEntries, next.knowledgeEntries)
  const changedKnowledge = changedIds(prior.knowledgeEntries, next.knowledgeEntries)
  const removedKnowledge = removedIds(prior.knowledgeEntries, next.knowledgeEntries)
  if (addedKnowledge.length) add('knowledge', `加入 ${addedKnowledge.length} 個知識答案`,
    `Added ${addedKnowledge.length} knowledge ${plural(addedKnowledge.length, 'answer', 'answers')}`)
  if (changedKnowledge.length) add('knowledge', `更新 ${changedKnowledge.length} 個知識答案`,
    `Updated ${changedKnowledge.length} knowledge ${plural(changedKnowledge.length, 'answer', 'answers')}`)
  if (removedKnowledge.length) add('knowledge', `移除 ${removedKnowledge.length} 個知識答案`,
    `Removed ${removedKnowledge.length} knowledge ${plural(removedKnowledge.length, 'answer', 'answers')}`)
  const addedBuyers = addedIds(prior.manual, next.manual)
  const changedBuyers = changedIds(prior.manual, next.manual)
  if (addedBuyers.length) add('buyer', `加入 ${addedBuyers.length} 個買家`,
    `Added ${addedBuyers.length} ${plural(addedBuyers.length, 'buyer', 'buyers')}`)
  if (changedBuyers.length) add('buyer', `更新 ${changedBuyers.length} 個買家資料`,
    `Updated ${changedBuyers.length} buyer ${plural(changedBuyers.length, 'record', 'records')}`)
  const previousLists = new Map(prior.saved.map(item => [item.threadId, item]))
  const addedShortlists = next.saved.filter(item => !same(previousLists.get(item.threadId), item))
  if (addedShortlists.length) add('shortlist', `儲存 ${addedShortlists.length} 份買家名單`,
    `Saved ${addedShortlists.length} ${plural(addedShortlists.length, 'shortlist', 'shortlists')}`)
  const addedDrafts = addedIds(prior.drafts, next.drafts)
  const changedDrafts = changedIds(prior.drafts, next.drafts)
  if (addedDrafts.length) add('draft', `儲存 ${addedDrafts.length} 個草稿版本`,
    `Saved ${addedDrafts.length} draft ${plural(addedDrafts.length, 'version', 'versions')}`)
  if (changedDrafts.length) add('draft', `更新 ${changedDrafts.length} 個草稿`,
    `Updated ${changedDrafts.length} ${plural(changedDrafts.length, 'draft', 'drafts')}`)
  const addedThreads = addedIds(prior.threads, next.threads)
  const priorThreads = byId(prior.threads)
  const logAdded = (next.threads ?? []).reduce((sum, thread) => {
    const previous = priorThreads.get(thread.id)
    return sum + Math.max(0, (thread.log?.length ?? 0) - (previous?.log?.length ?? 0))
  }, 0)
  if (addedThreads.length) add('thread', `新增 ${addedThreads.length} 個對話`,
    `Started ${addedThreads.length} new ${plural(addedThreads.length, 'conversation', 'conversations')}`)
  else if (logAdded > 0) add('thread', `新增 ${logAdded} 則對話訊息`,
    `Added ${logAdded} ${plural(logAdded, 'message', 'messages')}`)
  const addedDeals = addedIds(prior.opportunities, next.opportunities)
  const changedDeals = changedIds(prior.opportunities, next.opportunities)
  if (addedDeals.length) add('opportunity', `新增 ${addedDeals.length} 個商機`,
    `Created ${addedDeals.length} ${plural(addedDeals.length, 'opportunity', 'opportunities')}`)
  if (changedDeals.length) add('opportunity', `更新 ${changedDeals.length} 個商機`,
    `Updated ${changedDeals.length} ${plural(changedDeals.length, 'opportunity', 'opportunities')}`)
  const addedFollowups = addedIds(prior.followups, next.followups)
  const changedFollowups = changedIds(prior.followups, next.followups)
  if (addedFollowups.length) add('followup', `安排或記錄 ${addedFollowups.length} 次跟進`,
    `Scheduled or logged ${addedFollowups.length} ${plural(addedFollowups.length, 'follow-up', 'follow-ups')}`)
  if (changedFollowups.length) add('followup', `更新 ${changedFollowups.length} 次跟進`,
    `Updated ${changedFollowups.length} ${plural(changedFollowups.length, 'follow-up', 'follow-ups')}`)
  if (!same(prior.cadenceEvents, next.cadenceEvents)) {
    add('cadence', '更新跟進節奏控制', 'Updated cadence controls')
  }
  if (!same(prior.buyerNotes, next.buyerNotes)) {
    add('notes', '更新買家筆記', 'Updated buyer notes')
  }
  const onboarding = before.onboarding ?? {}
  const nextOnboarding = after.onboarding ?? {}
  if (!same(onboarding, nextOnboarding)) {
    if (!onboarding.profileConfirmed && nextOnboarding.profileConfirmed) {
      add('profile', '確認品牌檔案', 'Confirmed the brand profile')
    }
    if (!onboarding.sampleReplyDone && nextOnboarding.sampleReplyDone) {
      add('draft', '儲存示例回覆', 'Saved a sample reply')
    }
    if (!onboarding.demoOpen && nextOnboarding.demoOpen) add('demo', '開啟示範沙盒', 'Opened the demo sandbox')
    else if (onboarding.demoOpen && !nextOnboarding.demoOpen) add('demo', '返回我嘅品牌', 'Returned from the demo sandbox')
    if (items.length === 0) add('onboarding', '更新品牌起步設定', 'Updated setup settings')
  }
  return { items: items.slice(0, 4), kinds }
}
