export type Lang = 'zh' | 'en'
export type Channel = 'w' | 'r' | 'f'
export type Playbook = 'wholesale' | 'services' | 'partnership' | 'agency' | 'saas'
export type PlaybookStage = 'identified' | 'contacted' | 'interested' | 'discovery' | 'meeting'
  | 'sample' | 'evaluation' | 'proposal' | 'quotation' | 'negotiation' | 'won' | 'lost'
export type PlaybookGap = 'needs' | 'scope' | 'format' | 'feedback' | 'volume'
  | 'approver' | 'timing' | 'budget' | 'decision' | 'terms'
export type PlaybookCopy = { en: string; zh: string }
export type PlaybookStageCopy = { stage: PlaybookStage; goal: PlaybookCopy; question: PlaybookCopy }
export type PlaybookCadenceStep = {
  step: number; afterDays: number; channel: 'email'; goal: PlaybookCopy; question: PlaybookCopy
  stageCopy?: PlaybookStageCopy[]
}
export type PlaybookMessageTemplate = { subject: PlaybookCopy; opening: PlaybookCopy }
export type PlaybookTemplates = {
  followup: PlaybookMessageTemplate
  objection: PlaybookMessageTemplate
}
export type PlaybookConfig = {
  base: Playbook
  name: string
  version: number
  visibleStages: PlaybookStage[]
  stageLabels: Partial<Record<PlaybookStage, PlaybookCopy>>
  stageGaps: Partial<Record<PlaybookStage, PlaybookGap[]>>
  gapQuestions: Partial<Record<PlaybookGap, PlaybookCopy>>
  gapActions: Partial<Record<PlaybookGap, PlaybookCopy>>
  cadence: PlaybookCadenceStep[]
  cadenceStops?: PlaybookStage[]
  templates: PlaybookTemplates
  summary: string
  publishedBy: string
  publishedAt: string
}
export type PlaybookProposal = {
  id: string
  baseVersion: number | null
  config: PlaybookConfig
  authorId: string
  authorName?: string | null
  createdAt: string
  note?: string | null
}
export type PlaybookTemplate = {
  id: string
  name: string
  summary: string
  base: Playbook
  visibleStages: PlaybookStage[]
  stageLabels: Partial<Record<PlaybookStage, PlaybookCopy>>
  stageGaps: Partial<Record<PlaybookStage, PlaybookGap[]>>
  gapQuestions: Partial<Record<PlaybookGap, PlaybookCopy>>
  gapActions: Partial<Record<PlaybookGap, PlaybookCopy>>
  cadence: PlaybookCadenceStep[]
  cadenceStops?: PlaybookStage[]
  templates: PlaybookTemplates
  createdBy: string
  createdAt: string
}
export type KnowledgeRole = 'general' | 'profile' | 'offer' | 'proof' | 'objection' | 'template'
export type KnowledgeSourceOrigin = {
  sourceBrandId:string;sourceBrandName:string;sourceKnowledgeId:string;sourceKnowledgeVersion:number
  importedAt:string;targetVersion:number;replacedAt:string;approvedBy?:string;approvedAt?:string
}
export type KnowledgeEntry = {
  id:string;role:KnowledgeRole;language?:Lang;variantGroupId?:string;variantGroupVersion?:number
  title:string;body:string;owner?:string;reviewBy?:string
  sensitive:boolean;status:'draft'|'in_review'|'approved'|'expired';version:number
  authorId:string;approvedBy?:string;approvedAt?:string;suggestedFrom?:string
  sourceBrandId?:string;sourceBrandName?:string;sourceKnowledgeId?:string
  sourceKnowledgeVersion?:number;importedAt?:string;retiredAt?:string;retiredBy?:string
  sourceHistory?:KnowledgeSourceOrigin[];supersededByKnowledgeId?:string
}
export type LearningEvidence = {
  source:'unsupported_answer'|'language_unavailable'|'buyer_reply_signal'|'outcome_stage'
  topic:string;count:number;base:Playbook
  role?:KnowledgeRole;language?:Lang;currentAnswers?:number
  sourceId?:string;sourceVersion?:number;playbookVersion?:number
  gap?:PlaybookGap;responses?:number;opportunities?:number
}
export type ReviewDecisionKind = 'document'|'knowledge'|'source_change'|'claim_conflict'|'numeric_conflict'|'suggestion'|'learning'
export type ReviewDecisionAction = 'assigned'|'resolved'|'rejected'|'reopened'|'renewed'|'approved'|'edited'|'retired'
export type ReviewDecision = {
  id:string;itemKey:string;kind:ReviewDecisionKind;action:ReviewDecisionAction
  targetId?:string;targetVersion?:number
  learningEvidence?:LearningEvidence
  assignedActorId?:string;reason?:string;date:string;actorId:string
}
export type LocalText = { zh: string; en: string }
export type Buyer = {
  id: string; name: string; channel: Channel; region: LocalText
  signal: LocalText; question: LocalText; date: string; url?: string
  eligibility?: 'accepted'|'pending'|'stale'|'blocked'
  version?: number
  unclassified?: boolean
  sample?: boolean
}
export const DEMO_BUYER_ID = '00000000-0000-4000-8000-0000000000a1'
export function isSampleBuyer(buyer?: Pick<Buyer, 'id' | 'sample'> | null): boolean {
  return Boolean(buyer && (buyer.sample || buyer.id === DEMO_BUYER_ID))
}
export type Brand = {
  packaging?:string; terminology?:string; glossary?:string; needsFirst?:boolean
  playbook?:Playbook; signature?:string; defaultLanguage?:Lang
  playbookConfig?:PlaybookConfig
  bannedPhrases?:string; approvedClaims?:string
  approvalPolicy?:'author_allowed'|'separate_reviewer'; requireSecondApproval?:boolean
  aiModel?:string; aiBudgetUsd?:number
  id: string; name: string; project: string; product: string; market: string
  positioning: string; criteria: string; tone: string; exclusions: string
}
export const brandSignature = (brand: Brand) => brand.signature?.trim() || brand.name
export const brandPlaybook = (brand: Brand): Playbook =>
  brand.playbook === 'services' || brand.playbook === 'partnership' || brand.playbook === 'agency' ||
  brand.playbook === 'saas' ? brand.playbook : 'wholesale'
export const brandProducts = (value: string) => value.split(/\||\r?\n/).map(item => item.trim()).filter(Boolean)
export const primaryProduct = (value: string) => brandProducts(value)[0] ?? value.trim()
export type DocumentChunk = { id: string; heading?: string | null; text: string }
export type BrandDocument = {
  id: string; name: string; kind: 'file' | 'url'; sourceType: 'pdf' | 'docx' | 'md' | 'txt' | 'url'
  url?: string | null; role?: KnowledgeRole; owner?: string; reviewBy?: string; date: string; version: number; characters: number; chunks: DocumentChunk[]
}
export type DocumentCitation = {
  docId: string; docName: string; sourceType: 'pdf' | 'docx' | 'md' | 'txt' | 'url'
  docVersion?: number; url?: string | null; chunkId: string; heading?: string | null; excerpt: string
  evidenceOnly?: boolean | null; instructionLike?: boolean | null; instructionSignals?: string[] | null
  contextBefore?: string | null; contextAfter?: string | null
}
export type Memory = { id: string; text: string; channel?: Channel; date: string; scope?: 'brand'|'workspace' }
export type Brief = {
  product: string; market: string; count: number; channel?: Channel
  email: boolean; language: Lang; revision: number; concise?: boolean
}
export type Draft = {
  generated?:{subject:string;body:string}
  translationOf?:string
  translationBase?:{subject:string;body:string}
  kind?: 'intro' | 'objection' | 'followup'
  needsReview?: boolean; confirmedHash?: string; buyerVersion?:number; sourceVersion?:number
  id: string; buyerId: string; brandId: string; subject: string; body: string
  version: number; brief: Brief; date: string; brandName: string
}
export const channels: Record<Channel, LocalText> = {
  w: { zh: '批發商', en: 'Wholesalers' },
  f: { zh: '餐飲供應商', en: 'Foodservice' },
  r: { zh: '零售商', en: 'Retailers' },
}
export type ProjectData = {
  brand: Brand; buyers: Buyer[]; source?: { name: string; excerpt: string; date: string; version?:number }
  projectId?:string; clipped?:boolean
}
