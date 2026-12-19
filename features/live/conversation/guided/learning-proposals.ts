import type {LearningProposal} from '../../../studio-pilot/contracts'
import type {KnowledgeRole, Lang, PlaybookGap, PlaybookStage} from './model'
import {knowledgeLanguageLabel, knowledgeRoleLabels} from './knowledge'
import {gaps, stages} from './opportunities'

function roleText(value: unknown, lang: Lang) {
  const role = typeof value === 'string' ? value as KnowledgeRole : 'general'
  return knowledgeRoleLabels[role]?.[lang] ?? role
}

function stageText(value: unknown, lang: Lang) {
  const stage = typeof value === 'string' ? value as PlaybookStage : 'identified'
  return stages[stage]?.[lang] ?? stage
}

function gapText(value: unknown, lang: Lang) {
  const gap = typeof value === 'string' ? value as PlaybookGap : 'needs'
  return gaps[gap]?.[lang] ?? gap
}

export function learningProposalTitle(proposal: LearningProposal, lang: Lang) {
  const evidence = proposal.evidence
  if (evidence.source === 'outcome_stage') {
    return lang === 'zh'
      ? `${gapText(evidence.gap, lang)}問題 · ${stageText(evidence.topic, lang)}`
      : `${gapText(evidence.gap, lang)} question · ${stageText(evidence.topic, lang)}`
  }
  if (evidence.source === 'language_unavailable') {
    const role = roleText(evidence.role, lang)
    const language = knowledgeLanguageLabel(evidence.language, lang)
    return lang === 'zh' ? `補充${role}${language}答案` : `Add ${language} ${role} answer`
  }
  if (evidence.source === 'buyer_reply_signal') {
    return lang === 'zh'
      ? `補充「${String(evidence.topic)}」相關答案`
      : `Cover ${String(evidence.topic)} in approved answers`
  }
  return lang === 'zh'
    ? `補充${roleText(evidence.role, lang)}知識`
    : `Add ${roleText(evidence.role, lang)} knowledge`
}

export function learningEvidenceSummary(proposal: LearningProposal, lang: Lang) {
  const evidence = proposal.evidence
  if (evidence.source === 'outcome_stage') {
    const opportunities = evidence.opportunities ?? evidence.count
    const attempts = evidence.count
    return lang === 'zh'
      ? `${opportunities} 個${stageText(evidence.topic, lang)}商機 · ${attempts} 次外聯未有回覆 · 可考慮釐清「${gapText(evidence.gap, lang)}」問題`
      : `${opportunities} ${opportunities === 1 ? 'opportunity' : 'opportunities'} · ${attempts} outreach ${attempts === 1 ? 'attempt' : 'attempts'} at ${stageText(evidence.topic, lang)} had no response · consider clarifying the “${gapText(evidence.gap, lang)}” question`
  }
  if (evidence.source === 'language_unavailable') {
    const role = roleText(evidence.role, lang)
    const language = knowledgeLanguageLabel(evidence.language, lang)
    return lang === 'zh'
      ? `重複出現 ${evidence.count} 次 · ${role}未有${language}已批准答案（現有 ${evidence.currentAnswers ?? 0} 個）`
      : `${evidence.count} recurring mentions · no approved ${language} answer for ${role} (${evidence.currentAnswers ?? 0} current)`
  }
  if (evidence.source === 'buyer_reply_signal') {
    return lang === 'zh'
      ? `${evidence.count} 個買家回覆訊號「${String(evidence.topic)}」 · 未有已批准答案涵蓋${roleText(evidence.role, lang)}`
      : `${evidence.count} buyer reply signals for “${String(evidence.topic)}” · no approved answer covers ${roleText(evidence.role, lang)}`
  }
  return lang === 'zh'
    ? `${evidence.count} 個未有答案嘅重複問題 · 對應${roleText(evidence.role, lang)}（現有 ${evidence.currentAnswers ?? 0} 個已批准答案）`
    : `${evidence.count} recurring unanswered questions mapped to ${roleText(evidence.role, lang)} (${evidence.currentAnswers ?? 0} current approved answers)`
}

export function learningHandoffHint(proposal: LearningProposal, lang: Lang) {
  const evidence = proposal.evidence
  if (evidence.source === 'outcome_stage') {
    return lang === 'zh'
      ? '準備一份未發佈 Playbook 修訂，只調整呢條資格問題；擁有人仍需審閱及發佈。'
      : 'Prepare an unpublished Playbook revision changing only this qualification question; an owner must still review and publish it.'
  }
  if (evidence.sourceId) {
    return lang === 'zh'
      ? `由現有${roleText(evidence.role, lang)}答案建立未發佈語言草稿；原本答案保持不變。`
      : `Create an unpublished language draft from the current ${roleText(evidence.role, lang)} answer; the original answer stays unchanged.`
  }
  return lang === 'zh'
    ? '建立待審閱答案草稿；你必須填寫內容，再經品牌批准。'
    : 'Create a draft answer awaiting review; you must enter the content and obtain brand approval.'
}

export function learningPrimaryLabel(proposal: LearningProposal, lang: Lang) {
  const evidence = proposal.evidence
  if (evidence.source === 'outcome_stage') {
    return lang === 'zh' ? '準備 Playbook 修訂' : 'Prepare Playbook revision'
  }
  if (evidence.sourceId) {
    return lang === 'zh' ? '準備語言草稿' : 'Prepare language draft'
  }
  return lang === 'zh' ? '撰寫答案草稿' : 'Write answer draft'
}
