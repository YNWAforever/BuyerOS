import type { Brand, Channel, Lang, LocalText, Playbook, PlaybookConfig, PlaybookStage } from './model'
import type { Topic } from './relationship'
import type { FollowupOutcome } from './followup'

export type PackSource = Playbook | PlaybookConfig | Brand | { base?: Playbook | null } | undefined

const BASES: Playbook[] = ['wholesale', 'services', 'partnership', 'agency', 'saas']
export const RELATIONSHIP_BASES: Playbook[] = ['services', 'partnership', 'agency', 'saas']
export const FOLLOWUP_OUTCOMES: FollowupOutcome[] = [
  'sent', 'no_response', 'replied', 'sample_requested', 'quotation_requested', 'won', 'lost',
]
export const PACK_BASES = BASES
const CHANNELS: Channel[] = ['w', 'f', 'r']
const WHOLESALE_CHANNELS: Record<Channel, LocalText> = {
  w: { en: 'Wholesalers', zh: '批發商' },
  f: { en: 'Foodservice', zh: '餐飲供應商' },
  r: { en: 'Retailers', zh: '零售商' },
}
const RELATIONSHIP_CHANNELS: Record<Channel, LocalText> = {
  w: { en: 'Primary buyers', zh: '主要買家' },
  f: { en: 'Referrals', zh: '轉介買家' },
  r: { en: 'Partners', zh: '合作夥伴' },
}
const BUYER_QUESTIONS: Record<Playbook, LocalText> = {
  wholesale: { en: 'Who is responsible for purchasing?', zh: '邊位負責採購？' },
  services: { en: 'What business outcome matters most to your team?', zh: '你哋團隊最重視邊個商業成果？' },
  partnership: { en: 'Which customer problem could we solve together?', zh: '我哋可以一齊解決買家邊個問題？' },
  agency: { en: 'Which outcome matters most for this retainer?', zh: '今次月費合作最想達成邊個成果？' },
  saas: { en: 'Which workflow should the pilot improve?', zh: '試點最想改善邊個工作流程？' },
}
const MEETING_QUESTIONS: Record<Playbook, LocalText[]> = {
  wholesale: [
    { en: 'Which pack sizes and specifications work best for your customers?', zh: '邊種包裝同規格最適合你哋嘅客戶？' },
    { en: 'Who reviews samples, and when is the next range review?', zh: '試樣由邊位審批？下次幾時檢討產品組合？' },
  ],
  services: [
    { en: 'Which business outcome should the first phase improve?', zh: '第一階段最想改善邊個商業成果？' },
    { en: 'What should the first phase include, and what is out of scope?', zh: '第一階段包括啲咩，又有啲咩唔包括？' },
  ],
  partnership: [
    { en: 'Which customer problem should we solve together?', zh: '我哋想一齊解決買家邊個問題？' },
    { en: 'Which customer segment and joint activities should the pilot cover?', zh: '試點會針對邊個客群同聯合活動？' },
  ],
  agency: [
    { en: 'Which retainer outcome should we focus on first?', zh: '我哋應該先聚焦邊個合作成果？' },
    { en: 'Which deliverables and review cycles should the retainer cover?', zh: '月費合作包括邊啲交付同覆核週期？' },
  ],
  saas: [
    { en: 'Which workflow should the pilot improve?', zh: '試點最想改善邊個工作流程？' },
    { en: 'Which users, data sources and integrations should the pilot cover?', zh: '試點會涉及邊啲用戶、資料來源同整合？' },
  ],
}

export function playbookBase(source?: PackSource): Playbook {
  if (!source) return 'wholesale'
  if (typeof source === 'string') return BASES.includes(source as Playbook) ? source as Playbook : 'wholesale'
  const value = 'playbook' in source && typeof source.playbook === 'string'
    ? source.playbook
    : 'base' in source ? source.base : undefined
  return BASES.includes(value as Playbook) ? value as Playbook : 'wholesale'
}

export function isRelationshipPlaybook(source?: PackSource): boolean {
  return RELATIONSHIP_BASES.includes(playbookBase(source))
}

export function channelLabel(channel: Channel, source: PackSource, lang: Lang): string {
  return (isRelationshipPlaybook(source) ? RELATIONSHIP_CHANNELS : WHOLESALE_CHANNELS)[channel][lang]
}

export function channelOptions(source: PackSource, lang: Lang): { id: Channel; label: string }[] {
  return CHANNELS.map(id => ({ id, label: channelLabel(id, source, lang) }))
}

export function defaultBuyerQuestion(source: PackSource): LocalText {
  return BUYER_QUESTIONS[playbookBase(source)]
}

export function defaultMeetingQuestions(source: PackSource): LocalText[] {
  return MEETING_QUESTIONS[playbookBase(source)]
}

export function topicsFor(source?: PackSource): Topic[] {
  return isRelationshipPlaybook(source)
    ? ['scope', 'outcome', 'budget']
    : ['small', 'samples', 'tasting', 'packaging', 'price', 'distribution', 'scope', 'outcome', 'budget']
}

export function relationshipStageBand(stage: PlaybookStage, lang: Lang): string | undefined {
  if (stage === 'won' || stage === 'lost') return undefined
  if (stage === 'negotiation') return lang === 'zh' ? '洽談中' : 'Negotiation'
  if (stage === 'proposal') return lang === 'zh' ? '提案階段' : 'Proposal stage'
  if (stage === 'discovery' || stage === 'evaluation') return lang === 'zh' ? '需求了解中' : 'Discovery in progress'
  return lang === 'zh' ? '跟進中' : 'Active opportunity'
}

export function outcomeLabel(value: FollowupOutcome, source: PackSource, lang: Lang): string {
  const zh = lang === 'zh'
  const relationship = isRelationshipPlaybook(source)
  if (value === 'sent') return zh ? '已發出，未有回覆' : 'Sent, no reply yet'
  if (value === 'no_response') return zh ? '冇回覆' : 'No response'
  if (value === 'replied') return zh ? '有回覆' : 'Replied'
  if (value === 'sample_requested') return relationship
    ? (zh ? '要求會議' : 'Meeting requested')
    : (zh ? '要求樣辦' : 'Sample requested')
  if (value === 'quotation_requested') return relationship
    ? (zh ? '要求提案' : 'Proposal requested')
    : (zh ? '要求報價' : 'Quotation requested')
  if (value === 'won') return zh ? '已成交' : 'Won'
  return zh ? '未能成交' : 'Lost'
}

export function conversionMetrics(source: PackSource, lang: Lang) {
  const zh = lang === 'zh'
  const relationship = isRelationshipPlaybook(source)
  return {
    attempts: zh ? '已外聯' : 'Attempted',
    responses: zh ? '有回覆' : 'Responded',
    samples: relationship ? (zh ? '會議' : 'Meetings') : (zh ? '要求樣辦' : 'Samples'),
    quotes: relationship ? (zh ? '提案' : 'Proposals') : (zh ? '要求報價' : 'Quotes'),
    won: zh ? '成交' : 'Won',
  }
}

export function previewBuyerName(lang: Lang): string {
  return lang === 'zh' ? '示例買家' : 'Demo buyer'
}
