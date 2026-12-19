import type { BrandDocument, KnowledgeEntry, KnowledgeRole, Lang, LocalText, Playbook } from './model'

export const knowledgeRoles: KnowledgeRole[] =
  ['general', 'profile', 'offer', 'proof', 'objection', 'template']

export const knowledgeRoleLabels: Record<KnowledgeRole, LocalText> = {
  general: { en: 'General', zh: '一般資料' },
  profile: { en: 'Company profile', zh: '公司簡介' },
  offer: { en: 'Services and deliverables', zh: '服務及交付範圍' },
  proof: { en: 'Cases and proof', zh: '案例及成效證明' },
  objection: { en: 'Objections and comparisons', zh: '異議及比較' },
  template: { en: 'Proposal or email guidance', zh: '提案／電郵指引' },
}

export function knowledgeLanguageLabel(language: Lang | undefined, interfaceLanguage: Lang) {
  if (!language) return interfaceLanguage === 'zh' ? '未指定語言' : 'Unspecified language'
  if (language === 'zh') return '繁體中文'
  return interfaceLanguage === 'zh' ? '英文' : 'English'
}

export function recommendedKnowledgeRoles(playbook?: Playbook): KnowledgeRole[] {
  if (playbook === 'services' || playbook === 'agency' || playbook === 'saas')
    return ['profile', 'offer', 'proof', 'objection', 'template']
  if (playbook === 'partnership') return ['profile', 'offer', 'proof', 'template']
  return ['profile', 'offer', 'proof', 'objection']
}

export function knowledgeCoverage(documents: BrandDocument[], playbook?: Playbook) {
  const roles = {} as Record<KnowledgeRole, number>
  for (const role of knowledgeRoles) roles[role] = 0
  for (const document of documents) roles[document.role ?? 'general']++
  const recommended = recommendedKnowledgeRoles(playbook)
  return { roles, recommended, missing: recommended.filter(role => roles[role] === 0) }
}

export function preserveKnowledgeProvenance(existing: KnowledgeEntry | undefined,
  entry: KnowledgeEntry): KnowledgeEntry {
  if (!existing) return entry
  return {
    ...entry,
    ...(existing.sourceBrandId ? { sourceBrandId: existing.sourceBrandId } : {}),
    ...(existing.sourceBrandName ? { sourceBrandName: existing.sourceBrandName } : {}),
    ...(existing.sourceKnowledgeId ? { sourceKnowledgeId: existing.sourceKnowledgeId } : {}),
    ...(existing.sourceKnowledgeVersion !== undefined
      ? { sourceKnowledgeVersion: existing.sourceKnowledgeVersion } : {}),
    ...(existing.importedAt ? { importedAt: existing.importedAt } : {}),
    ...(existing.sourceHistory?.length ? { sourceHistory: existing.sourceHistory } : {}),
  }
}
