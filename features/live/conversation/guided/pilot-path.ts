import type { PilotFeedbackTask } from '../../../studio-pilot/contracts'
import type { Buyer, Lang } from './model'
import { isSampleBuyer } from './model'
import type { OnboardingState, Room, Thread } from './session'
import { isPlaceholderBrandName } from './session'

export const PILOT_PATH_STEPS = ['profile', 'document', 'sourced', 'shortlist', 'draft', 'opportunity', 'followup'] as const
export type PilotPathStep = typeof PILOT_PATH_STEPS[number]

export type PilotPathStepState = {
  id: PilotPathStep
  done: boolean
  count: number
}

export type PilotPath = {
  steps: PilotPathStepState[]
  done: number
  total: number
  next?: PilotPathStep
  complete: boolean
  percent: number
}

export type ModeSummary = {
  key: 'live' | 'simulation' | 'rules'
  zh: string
  en: string
  detailZh: string
  detailEn: string
}

function realBuyerIds(room: Room, buyers: Buyer[] = []): Set<string> {
  return new Set([...(room.manual ?? []), ...buyers]
    .filter(buyer => !isSampleBuyer(buyer))
    .map(buyer => buyer.id))
}

function hasSourcedAnswer(room: Room): boolean {
  return (room.threads ?? []).some(thread =>
    (thread.log ?? []).some(line => Boolean(line.citations?.length || line.citation))
    || Boolean(thread.plan?.assistant?.document?.supported
      && (thread.plan.assistant.document.citations?.length || thread.plan.assistant.document.citation)))
}

function hasRealProfile(room: Pick<Room, 'brand'>, onboarding?: OnboardingState): boolean {
  const brand = room.brand
  if (isPlaceholderBrandName(brand.name)) return false
  return Boolean(onboarding?.profileConfirmed || (
    brand.product?.trim() && brand.market?.trim() && brand.positioning?.trim() && brand.criteria?.trim()
  ))
}

export function pilotPath(room: Room, onboarding?: OnboardingState, buyers: Buyer[] = []): PilotPath {
  const buyersById = realBuyerIds(room, buyers)
  const documents = room.documents ?? []
  const threads = room.threads ?? []
  const selected = new Set(threads.flatMap(thread => thread.selected ?? []).filter(id => buyersById.has(id)))
  const shortlistCount = Math.max((room.saved ?? []).length, selected.size)
  const workingDrafts = threads.filter(thread =>
    Boolean(thread.working) && !isSampleBuyer({ id: thread.working!.buyerId })).length
  const draftCount = (room.drafts ?? []).length + workingDrafts
  const opportunities = (room.opportunities ?? []).filter(deal => !isSampleBuyer({ id: deal.buyerId }))
  const sampleDeals = new Set((room.opportunities ?? [])
    .filter(deal => isSampleBuyer({ id: deal.buyerId })).map(deal => deal.id))
  const followups = (room.followups ?? []).filter(record => !sampleDeals.has(record.dealId))
  const steps: PilotPathStepState[] = [
    { id: 'profile', done: hasRealProfile(room, onboarding), count: hasRealProfile(room, onboarding) ? 1 : 0 },
    { id: 'document', done: documents.length > 0, count: documents.length },
    { id: 'sourced', done: hasSourcedAnswer(room), count: hasSourcedAnswer(room) ? 1 : 0 },
    { id: 'shortlist', done: shortlistCount > 0, count: shortlistCount },
    { id: 'draft', done: draftCount > 0, count: draftCount },
    { id: 'opportunity', done: opportunities.length > 0, count: opportunities.length },
    { id: 'followup', done: followups.length > 0, count: followups.length },
  ]
  const done = steps.filter(step => step.done).length
  const next = steps.find(step => !step.done)?.id
  return {
    steps,
    done,
    total: steps.length,
    next,
    complete: done === steps.length,
    percent: Math.round(100 * done / steps.length),
  }
}

export function modeSummary(mode: 'rules' | 'simulation' | 'live', isTemp = false): ModeSummary {
  if (isTemp) return {
    key: 'rules',
    zh: '無痕 · 本機規則',
    en: 'Temporary · local rules',
    detailZh: '只用品牌檔案，不讀取記憶，離開即清除。',
    detailEn: 'Uses the brand profile only. Memory is skipped; the chat is cleared on exit.',
  }
  if (mode === 'live') return {
    key: 'live',
    zh: '即時模式 · Go',
    en: 'Live · Go',
    detailZh: '只使用 Go 額度，付費後備已關閉；只輸入測試資料，唔會寄出電郵。',
    detailEn: 'Go allowance only; paid fallback is off. Sample data only; no email is sent.',
  }
  if (mode === 'simulation') return {
    key: 'simulation',
    zh: '離線模擬 · 無模型用量',
    en: 'Offline simulation · no model',
    detailZh: '不會呼叫模型；回覆只作介面示範，不會寄出電郵。',
    detailEn: 'No model calls. Responses are simulated in the interface; no email is sent.',
  }
  return {
    key: 'rules',
    zh: '本機規則 · 無模型用量',
    en: 'Local rules · no model',
    detailZh: '只用本機規則，不會呼叫模型或寄出電郵。',
    detailEn: 'Deterministic local rules only; no model call and no email delivery.',
  }
}

export function feedbackTaskForStage(stage: Thread['stage'] | undefined, next?: PilotPathStep): PilotFeedbackTask {
  if (stage === 'document') return 'knowledge'
  if (stage === 'draft' || stage === 'shortlist' || stage === 'choose') return 'review'
  if (stage === 'meeting' || stage === 'report') return 'operations'
  if (next === 'profile' || next === 'document') return 'setup'
  if (next === 'sourced') return 'knowledge'
  if (next === 'shortlist' || next === 'draft') return 'review'
  if (next === 'opportunity' || next === 'followup') return 'operations'
  return 'overall'
}

export function stepLabel(step: PilotPathStep, lang: Lang): string {
  const labels: Record<PilotPathStep, { zh: string; en: string }> = {
    profile: { zh: '品牌檔案', en: 'Brand profile' },
    document: { zh: '品牌文件', en: 'Brand document' },
    sourced: { zh: '引用回答', en: 'Sourced answer' },
    shortlist: { zh: '買家名單', en: 'Buyer shortlist' },
    draft: { zh: '電郵草稿', en: 'Email draft' },
    opportunity: { zh: '商機', en: 'Opportunity' },
    followup: { zh: '跟進安排', en: 'Follow-up scheduled' },
  }
  return labels[step][lang]
}

export function stepHint(step: PilotPathStep, lang: Lang): string {
  const hints: Record<PilotPathStep, { zh: string; en: string }> = {
    profile: { zh: '輸入品牌名稱、產品或服務同優先市場，確認品牌檔案。', en: 'Enter your brand name, products or services and priority markets, then confirm the profile.' },
    document: { zh: '上載品牌簡介或加入網頁，作為回答依據。', en: 'Upload a brand brief or add a page to ground your answers.' },
    sourced: { zh: '用已選文件提問，核對回答有冇引用正確段落。', en: 'Ask about the selected file and check that the answer cites the right passage.' },
    shortlist: { zh: '先加入買家，再從名單揀選最值得先跟進嘅公司。', en: 'Add a buyer, then shortlist the company most worth approaching first.' },
    draft: { zh: '為名單買家起草電郵，確認語氣同語言。', en: 'Prepare an email for a shortlisted buyer and review the wording.' },
    opportunity: { zh: '將買家對話整理成商機，確認階段同待跟進事項。', en: 'Turn the buyer conversation into an opportunity and confirm its stage and next step.' },
    followup: { zh: '打開 Today，為商機安排下次跟進日期。', en: 'Open Today and schedule the next follow-up date for the opportunity.' },
  }
  return hints[step][lang]
}
