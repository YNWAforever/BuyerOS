'use client'

import {useEffect,useState} from 'react'
import {ArrowRight, Check, ChevronRight, Clock3, RotateCcw, X} from 'lucide-react'
import type {LearningProposal} from '../../../studio-pilot/contracts'
import type {Studio} from './use-studio'
import type {KnowledgeEntry, KnowledgeRole, ReviewDecision, ReviewDecisionAction} from './model'
import {buildKnowledgeReviewQueue, type KnowledgeReviewItem, type ReviewQueueStatus} from './knowledge-review'
import {renewalDate} from './knowledge-lifecycle'
import {knowledgeLanguageLabel, knowledgeRoleLabels, knowledgeRoles} from './knowledge'
import {learningEvidenceSummary, learningHandoffHint, learningPrimaryLabel, learningProposalTitle} from './learning-proposals'
import './knowledge-review-inbox.css'

const kindLabels: Record<KnowledgeReviewItem['kind'], {en: string; zh: string}> = {
  document: {en: 'Document', zh: '文件'},
  knowledge: {en: 'Knowledge', zh: '知識'},
  source_change: {en: 'Source change', zh: '來源更新'},
  claim_conflict: {en: 'Claim', zh: '聲明'},
  numeric_conflict: {en: 'Numeric', zh: '數值'},
  suggestion: {en: 'From chat', zh: '對話建議'},
  learning: {en: 'Learning', zh: '學習建議'},
}
const statusLabels: Record<ReviewQueueStatus, {en: string; zh: string}> = {
  open: {en: 'Open', zh: '待處理'},
  assigned: {en: 'Assigned', zh: '已分派'},
  resolved: {en: 'Resolved', zh: '已解決'},
  rejected: {en: 'Rejected', zh: '已拒絕'},
}
const actionLabels: Record<ReviewDecisionAction, {en: string; zh: string}> = {
  assigned: {en: 'Assigned', zh: '分派'},
  resolved: {en: 'Resolved', zh: '解決'},
  rejected: {en: 'Rejected', zh: '拒絕'},
  reopened: {en: 'Reopened', zh: '重開'},
  renewed: {en: 'Renewed', zh: '續期'},
  approved: {en: 'Approved', zh: '批准'},
  edited: {en: 'Edited', zh: '修改'},
  retired: {en: 'Retired', zh: '已停用'},
}

function detailText(s: Studio, item: KnowledgeReviewItem) {
  const {t, lang} = s
  switch (item.reasonCode) {
    case 'history': return actionLabels[item.history.at(-1)!.action][lang]
    case 'learning_knowledge': case 'learning_language': case 'learning_stage':
      return item.learning ? learningEvidenceSummary(item.learning, lang) : t('由學習建議產生。','From a learning proposal.')
    case 'stale_document': return `${t('文件覆核已過期','Document review overdue')} · ${item.reviewBy ?? ''}`
    case 'due_document': return `${t('14 日內需覆核','Review due within 14 days')} · ${item.reviewBy ?? ''}`
    case 'stale_knowledge': return `${t('知識答案覆核已過期','Knowledge review overdue')} · ${item.reviewBy ?? ''}`
    case 'due_knowledge': return `${t('14 日內需覆核','Review due within 14 days')} · ${item.reviewBy ?? ''}`
    case 'imported_draft': return `${t('由其他品牌匯入，等候目標品牌審閱','Imported from another brand; awaiting target-brand review')}${item.subtitle?' · '+item.subtitle:''}`
    case 'reuse_drift_updated': return `${t('來源已更新','Source updated')} · ${item.subtitle} · v${item.importedVersion ?? 1} → v${item.sourceVersion ?? '?'}`
    case 'reuse_drift_pending': return `${t('來源修訂待批','Source revision pending')} · ${item.subtitle} · v${item.importedVersion ?? 1} → v${item.sourceVersion ?? '?'}`
    case 'reuse_drift_retired': return `${t('來源已停用','Source retired')} · ${item.subtitle} · ${t('副本保留','copy remains')} v${item.importedVersion ?? 1}`
    case 'reuse_drift_changed': return `${t('來源版本有變','Source version changed')} · ${item.subtitle} · v${item.importedVersion ?? 1} → v${item.sourceVersion ?? '?'}`
    case 'variant_updated': return `${t('連結語言版本已更新','Linked language variant updated')} · ${knowledgeLanguageLabel(item.variantLanguage, lang)} · ${t('對照','linked from')} ${knowledgeLanguageLabel(item.variantSiblingLanguage, lang)} · v${item.importedVersion ?? 1} → v${item.variantVersion ?? '?'}`
    case 'pending_knowledge': return t('知識答案待審閱','Knowledge answer awaiting review')
    case 'source_updated': return `${item.subtitle} · ${t('引用','cited')} v${item.citedVersion ?? 1} → v${item.currentVersion ?? '?'}`
    case 'source_removed': return `${item.subtitle} · ${t('引用來源已移除','Cited source removed')}`
    case 'banned_phrase': return `${t('禁用字眼','Banned phrase')} · ${item.subtitle}`
    case 'unapproved_claim': return `${t('未批准聲明','Unapproved claim')} · ${item.subtitle}`
    case 'numeric_conflict': return `${t('數值差異','Numeric conflict')} · ${item.subtitle}`
    case 'unsupported': return `${item.subtitle} · ${t('未有文件答案','No file answer')}`
    case 'conflict': return `${item.subtitle} · ${t('文件答案有差異','Conflicting file answer')}`
    case 'reply': return `${item.subtitle} · ${t('買家回覆待處理','Buyer reply needs review')}`
    default: return `${item.subtitle} · ${t('近期對話','Recent chat')}`
  }
}

function nextStepHint(item: KnowledgeReviewItem, lang: 'en' | 'zh') {
  const zh = lang === 'zh'
  if (item.reasonCode === 'history') return ''
  if (item.kind === 'learning') return item.learning ? learningHandoffHint(item.learning, lang) : ''
  if (item.reasonCode.startsWith('reuse_drift_')) {
    if (item.reasonCode === 'reuse_drift_updated') return zh
      ? '由來源建立更新草稿，再由目標品牌批准；唔會自動改動現有副本。'
      : 'Create an updated target draft from the source, then approve it. The existing copy is not changed automatically.'
    if (item.reasonCode === 'reuse_drift_pending') return zh
      ? '來源修訂尚未批准，暫時未能套用；可保留現有獨立副本。'
      : 'The source revision is not approved yet. Keep the current independent copy for now.'
    if (item.reasonCode === 'reuse_drift_retired') return zh
      ? '確認保留獨立副本；來源停用唔會自動改動目標品牌批准。'
      : 'Keep the independent copy to acknowledge the source retirement. Target-brand approval is unchanged.'
    return zh ? '核對目標副本；系統唔會自動套用來源變更。'
      : 'Review the target copy; source changes are never applied automatically.'
  }
  if (item.reasonCode === 'variant_updated') return zh
    ? '核對並修改此語言版本；其他語言嘅修改唔會自動套用或批准。'
    : 'Review and edit this language variant separately; linked changes are never applied or approved automatically.'
  switch (item.kind) {
    case 'document': return zh ? '更新覆核日期，或替換文件後重新提問。' : 'Renew the review date or replace the file, then ask again.'
    case 'knowledge': return item.status === 'rejected'
      ? (zh ? '可重新開啟並修改答案，再送交審閱。' : 'Reopen and edit the answer, then submit it for review.')
      : (zh ? '修改答案內容，再由指定同事批准。' : 'Edit the answer, then have an authorised teammate approve it.')
    case 'source_change': return zh ? '開啟原對話重新提問；解決此項唔會改動引用。' : 'Open the chat and ask again; resolving this does not rewrite the citation.'
    case 'claim_conflict': return zh ? '核對品牌聲明或修正來源；解決此項唔會改動證據。' : 'Check the brand claims or correct the source; resolving does not edit evidence.'
    case 'numeric_conflict': return zh ? '核對來源數值；解決此項只記錄核對結果。' : 'Reconcile the source values; resolving records the check only.'
    case 'suggestion': return zh ? '先修改答案再提交；建立後只會進入待審閱。' : 'Edit the answer before submitting; it enters review only.'
  }
}

function actorName(s: Studio, id?: string | null) {
  if (!id) return s.t('未分派','Unassigned')
  if (id === s.actorId) return s.t('你','You')
  return s.members?.find(member => member.actorId === id)?.name ?? id
}

function DecisionLine({s, decision}: {s: Studio; decision: ReviewDecision}) {
  return <li><b>{actionLabels[decision.action][s.lang]}</b> · {actorName(s, decision.actorId)}
    {decision.action==='assigned'&&<> → {actorName(s,decision.assignedActorId)}</>}
    {' · '}{new Date(decision.date).toLocaleString(s.lang === 'zh' ? 'zh-HK' : 'en-GB')}
    {decision.reason ? ' · ' + decision.reason : ''}</li>
}

export function KnowledgeReviewRow({s, item}: {s: Studio; item: KnowledgeReviewItem}) {
  const {t, lang, canWrite, isTemp, brand, room} = s
  const today = new Date().toISOString().slice(0, 10)
  const entry = item.knowledgeId ? (room.knowledgeEntries ?? []).find(value => value.id === item.knowledgeId) : undefined
  const learning = item.kind === 'learning' ? item.learning : undefined
  const learningEvidence = learning?.evidence
  const learningSource = learningEvidence?.sourceId
    ? (room.knowledgeEntries ?? []).find(value => value.id === learningEvidence.sourceId) : undefined
  const owner = canWrite && (s.workspaceRole ? s.workspaceRole === 'owner' : true)
  function initialDraft() {
    if (learning) {
      const role = (learningEvidence?.role ?? 'general') as KnowledgeRole
      return {
        role,
        title: (learningSource?.title ?? knowledgeRoleLabels[role]?.[lang] ?? role).slice(0,200),
        body: learningSource?.body ?? '',
        owner: learningSource?.owner ?? '',
        reviewBy: learningSource?.reviewBy && learningSource.reviewBy >= today
          ? learningSource.reviewBy : renewalDate(today),
        sensitive: learningSource?.sensitive ?? false,
      }
    }
    return {
      role: (item.suggestionRole ?? entry?.role ?? 'general') as KnowledgeRole,
      title: (entry?.title ?? item.question ?? item.title).slice(0,200),
      body: entry?.body ?? '',
      owner: entry?.owner ?? '',
      reviewBy: entry?.reviewBy ?? renewalDate(today),
      sensitive: entry?.sensitive ?? false,
    }
  }
  const [reason, setReason] = useState('')
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState(initialDraft)
  const canAct = canWrite && !isTemp && room.enabled
  const syncing = !!s.pilot && s.pilot.status!=='saved'
  const active = item.status === 'open' || item.status === 'assigned'
  const isDrift = item.reasonCode.startsWith('reuse_drift_')
  const isVariant = item.reasonCode === 'variant_updated'
  const separateBlocked = brand.approvalPolicy === 'separate_reviewer' && entry?.sensitive &&
    entry?.authorId === s.actorId
  const assignees = (s.members ?? []).filter(member => member.active && member.role !== 'viewer')
  function record(action: ReviewDecisionAction, patch: {assignedActorId?: string; reason?: string} = {}) {
    if (!canAct || syncing) return false
    const ok = s.recordKnowledgeReviewDecision({itemKey: item.key, kind: item.kind, action,
      targetId: item.documentId ?? item.knowledgeId, targetVersion: entry?.version, ...patch})
    if (ok) { setReason(''); setError('') }
    return ok
  }
  function openEditor() {
    setDraft(initialDraft())
    setEditing(true)
    setError('')
  }
  function prepareLearning() {
    if (!canAct || syncing || !learning || !owner) return
    if (learningEvidence?.source === 'outcome_stage' || learningEvidence?.sourceId) {
      if (!s.prepareLearningProposal(learning)) {
        setError(t('未能準備草稿，請重新載入建議。','Could not prepare the draft; reload the proposal.'))
      }
    } else openEditor()
  }
  function saveEditor() {
    if (!canAct || syncing || !draft.title.trim() || !draft.body.trim()) {
      setError(t('請填寫標題及答案內容。','Enter a title and answer body.'))
      return
    }
    const reviewBy = draft.reviewBy || renewalDate(today)
    if (item.kind === 'learning') {
      if (!learning || !owner || learningEvidence?.source === 'outcome_stage' || learningEvidence?.sourceId) return
      const next: KnowledgeEntry = {
        id: 'knowledge-' + crypto.randomUUID(), role: draft.role,
        ...(learningEvidence?.language ? {language: learningEvidence.language} : {}),
        title: draft.title.trim(), body: draft.body.trim(),
        ...(draft.owner.trim() ? {owner: draft.owner.trim()} : {}),
        reviewBy, sensitive: draft.sensitive, status: 'in_review', version: 1, authorId: s.actorId,
      }
      const ok = s.saveKnowledgeEntry(next, {
        itemKey: item.key, kind: 'learning', action: 'resolved',
        reason: t('由學習建議建立待審閱草稿','Created a review draft from a learning proposal'),
        ...(learningEvidence ? {learningEvidence} : {}),
      })
      if (ok) setEditing(false)
      return
    } else if (item.kind === 'suggestion') {
      if (!item.threadId) return
      const next: KnowledgeEntry = {
        id: 'knowledge-' + crypto.randomUUID(), role: draft.role, title: draft.title.trim(),
        body: draft.body.trim(), ...(draft.owner.trim() ? {owner: draft.owner.trim()} : {}),
        reviewBy, sensitive: draft.sensitive, status: 'in_review', version: 1,
        authorId: s.actorId, suggestedFrom: item.threadId,
      }
      s.saveKnowledgeEntry(next, {itemKey: item.key, kind: 'suggestion', action: 'resolved',
        reason: t('由對話建議建立，進入待審閱','Created from conversation suggestion for review')})
    } else if (item.kind === 'knowledge' && entry) {
      s.saveKnowledgeEntry({
        ...entry, role: draft.role, title: draft.title.trim(), body: draft.body.trim(),
        ...(draft.owner.trim() ? {owner: draft.owner.trim()} : {owner: undefined}),
        ...(item.reasonCode === 'variant_updated' && item.variantVersion !== undefined
          ? {variantGroupVersion: item.variantVersion} : {}),
        reviewBy, sensitive: draft.sensitive, status: 'in_review',
        approvedBy: undefined, approvedAt: undefined,
      }, {itemKey: item.key, kind: 'knowledge', action: 'edited',
        reason: t('在審閱收件匣修改','Edited in review inbox')})
    }
    setEditing(false)
  }
  function approveEntry() {
    if (!canAct || syncing || !entry || !['in_review','draft'].includes(entry.status) || separateBlocked) return
    if (entry.status === 'draft' && !entry.sourceKnowledgeId) return
    const reviewBy = !entry.reviewBy || entry.reviewBy < today ? renewalDate(today) : entry.reviewBy
    s.saveKnowledgeEntry({
      ...entry, status: 'approved', approvedBy: s.actorId, approvedAt: new Date().toISOString(), reviewBy,
    }, {itemKey: item.key, kind: 'knowledge', action: 'approved',
      reason: t('在審閱收件匣批准','Approved in review inbox')})
  }
  function reopenKnowledge() {
    if (!canAct || syncing || !entry) return
    s.saveKnowledgeEntry({
      ...entry, status: 'in_review', approvedBy: undefined, approvedAt: undefined, reviewBy: renewalDate(today),
    }, {itemKey: item.key, kind: 'knowledge', action: 'reopened',
      reason: t('重新提交審閱','Reopened for review')})
  }
  const displayTitle = learning ? learningProposalTitle(learning, lang)
    : item.kind === 'learning' ? t('學習建議','Learning proposal') : item.title
  return <article className="kri-item" data-review-key={item.key} data-review-kind={item.kind}
    data-review-status={item.status} data-assigned={item.assignedActorId ?? ''}
    data-reuse-drift={item.drift} data-variant-review={isVariant ? 'true' : undefined}
    data-learning-proposal={learning?.key} data-learning-source={learningEvidence?.source}
    data-learning-role={learningEvidence?.role} data-learning-language={learningEvidence?.language}
    data-learning-stage={learningEvidence?.source === 'outcome_stage' ? learningEvidence.topic : undefined}
    data-learning-gap={learningEvidence?.gap}>
    <header>
      <span className="kri-kind">{kindLabels[item.kind][lang]}</span>
      <b>{displayTitle}</b>
      <span className="kri-status" data-status={item.status}>{statusLabels[item.status][lang]}</span>
    </header>
    <p>{detailText(s, item)}</p>
    <small className="kri-next" data-review-next={item.kind === 'knowledge' ? entry?.status ?? 'new' : item.kind}>
      {entry?.sourceKnowledgeId && entry.status === 'draft'
        ? t('核對匯入內容；可直接批准，或先修改再批准。','Review the imported answer; approve it or edit it first.')
        : nextStepHint(item, lang)}
    </small>
    {entry?.sourceKnowledgeId && <small className="kri-assigned" data-review-source>
      {t('來源','Source')} · {entry.sourceBrandName ?? entry.sourceBrandId} · v{entry.sourceKnowledgeVersion ?? 1}
      {' → '}{brand.name} v{entry.version}
    </small>}
    {isDrift && <small className="kri-assigned" data-reuse-drift-detail={item.drift}>
      {t('來源版本','Source version')} v{item.importedVersion ?? 1} → v{item.sourceVersion ?? '?'}
      {' · '}{t('目標副本','Target copy')} v{entry?.version ?? '?'}
    </small>}
    {isVariant && <small className="kri-assigned" data-variant-link>
      {t('連結語言版本','Linked language variant')} · {knowledgeLanguageLabel(item.variantLanguage, lang)}
      {' · '}{t('對照','linked from')} {knowledgeLanguageLabel(item.variantSiblingLanguage, lang)}
      {' · v'}{item.importedVersion ?? 1} → v{item.variantVersion ?? '?'}
    </small>}
    {item.assignedActorId && <small className="kri-assigned">{t('負責同事','Assigned')} · {actorName(s, item.assignedActorId)}</small>}
    {(item.preview || item.history.length > 0) && <details className="kri-preview">
      <summary><ChevronRight size={14}/>{t('預覽及紀錄','Preview & history')}</summary>
      {item.preview && <blockquote>{item.preview}</blockquote>}
      {item.history.length > 0 && <ol>{item.history.map(decision =>
        <DecisionLine key={decision.id} s={s} decision={decision}/>)}</ol>}
    </details>}
    {active && canAct && !editing && <fieldset className="kri-actions" disabled={syncing}>
      {!learning && assignees.length > 0 && <label>{t('分派','Assign')}
        <select aria-label={t('分派審閱','Assign review')} value={item.assignedActorId ?? ''}
          onChange={event => record('assigned', {assignedActorId: event.target.value})}>
          <option value="">{t('未分派','Unassigned')}</option>
          {assignees.map(member => <option key={member.actorId} value={member.actorId}>{member.name}</option>)}
        </select>
      </label>}
      {learning && <>
        <button type="button" className="g-primary" data-prepare-learning
          disabled={syncing || !owner || (learning.evidence.source === 'outcome_stage' && !!room.playbookProposal)}
          onClick={prepareLearning}>{learningPrimaryLabel(learning, lang)}</button>
        {learning.evidence.source === 'outcome_stage' && room.playbookProposal &&
          <small data-learning-playbook-pending>{t('已有待審閱 Playbook 提案。','A Playbook proposal is already waiting for review.')}</small>}
        {!owner && <small role="status">{t('只有擁有人可以處理學習建議。','Only an owner can act on learning proposals.')}</small>}
      </>}
      {isDrift && entry && <>
        {item.updateAvailable && entry.status === 'approved' && <button type="button" className="g-primary"
          data-update-from-source disabled={syncing}
          onClick={() => s.updateKnowledgeFromSource(entry.id, item.key)}>
          <ArrowRight size={14}/>{t('由來源建立更新草稿','Update draft from source')}
        </button>}
        <button type="button" className="g-link" data-keep-independent disabled={syncing}
          onClick={() => record('resolved', {
            reason: t('保留獨立品牌副本','Keep independent brand copy'),
          })}><Check size={14}/>{t('保留獨立副本','Keep independent copy')}</button>
      </>}
      {isVariant && entry && <>
        <button type="button" className="g-primary" data-review-variant disabled={syncing}
          onClick={openEditor}>{t('編輯此語言版本','Edit this language variant')}</button>
        <button type="button" className="g-link" data-keep-variant disabled={syncing}
          onClick={() => record('resolved', {
            reason: t('保留獨立語言版本','Keep independent language variant'),
          })}><Check size={14}/>{t('保留獨立版本','Keep variant independent')}</button>
      </>}
      {item.kind==='document' && item.documentId && <button type="button" className="g-link"
        onClick={() => {
          s.updateDocumentMetadata(item.documentId!, {reviewBy: renewalDate(today)}, {
            itemKey: item.key, kind: 'document', action: 'renewed',
            reason: t('覆核期續期 90 日','Review renewed for 90 days'),
          })
        }}><Clock3 size={14}/>{t('續期 90 日','Renew 90 days')}</button>}
      {(item.kind === 'knowledge' || item.kind === 'suggestion') && !isDrift && !isVariant && <button type="button" className="g-link"
        onClick={openEditor}>{t('編輯','Edit')}</button>}
      {item.kind === 'knowledge' && !isDrift && !isVariant && entry?.status === 'approved' && <button type="button" className="g-link"
        onClick={reopenKnowledge}><RotateCcw size={14}/>{t('重開審閱','Reopen review')}</button>}
      {item.kind === 'knowledge' && !isDrift && !isVariant && entry && (entry.status === 'in_review' || (entry.status === 'draft' && entry.sourceKnowledgeId)) && <button type="button" className="g-primary"
        disabled={separateBlocked} onClick={approveEntry}><Check size={14}/>{t('批准','Approve')}</button>}
      {item.kind === 'source_change' && item.threadId && <button type="button" className="g-link"
        onClick={() => s.openThread(item.threadId!)}>{t('開啟對話','Open chat')}<ArrowRight size={14}/></button>}
      {(item.kind === 'claim_conflict' || item.kind === 'numeric_conflict') && <button type="button" className="g-link"
        onClick={() => s.setPanel(item.kind === 'claim_conflict' ? 'profile' : 'sources')}>
        {item.kind === 'claim_conflict' ? t('核對品牌聲明','Review brand claims') : t('核對來源','Review sources')}
      </button>}
      {entry?.status!=='approved'&& !isDrift && !isVariant && (!learning || owner) &&<label className="kri-reason">{t('處理備註','Decision note')}
        <input aria-label={t('處理備註','Decision note')} value={reason} maxLength={240}
          placeholder={t('可選；拒絕時必填','Optional; required for reject')}
          onChange={event => setReason(event.target.value)}/>
      </label>}
      {!entry&& !learning && <button type="button" className="g-link" onClick={() => record('resolved', {
        reason: reason.trim() || t('已在審閱收件匣核對','Reviewed in review inbox'),
      })}><Check size={14}/>{t('解決','Resolve')}</button>}
      {entry?.status!=='approved'&& !isDrift && !isVariant && (!learning || owner) &&<button type="button" className="g-link" disabled={!reason.trim()} onClick={() => {
        if (item.kind === 'knowledge' && entry?.status === 'in_review') {
          s.saveKnowledgeEntry({...entry, status: 'draft', approvedBy: undefined, approvedAt: undefined},
            {itemKey: item.key, kind: 'knowledge', action: 'rejected', reason: reason.trim()})
        } else {
          record('rejected', {reason: reason.trim()})
        }
      }}><X size={14}/>{t('拒絕','Reject')}</button>}
    </fieldset>}
    {active && separateBlocked && <small role="status">{t('敏感聲明需要另一位同事批准。','A different teammate must approve this sensitive claim.')}</small>}
    {!active && canAct && (item.reasonCode!=='history'||item.canReopen) && <div className="kri-actions">
      <button type="button" className="g-link" disabled={syncing} onClick={() => !isDrift && item.canReopen?reopenKnowledge():record('reopened', {
        reason: reason.trim() || t('在審閱收件匣重開','Reopened in review inbox'),
      })}><RotateCcw size={14}/>{t('重開','Reopen')}</button>
    </div>}
    {active && canAct && editing && !isDrift && <form className="kri-edit" onSubmit={event => {event.preventDefault(); saveEditor()}}>
      <label>{t('類別','Role')}<select value={draft.role} disabled={!!learning}
        onChange={event => setDraft({...draft, role: event.target.value as KnowledgeRole})}>
        {knowledgeRoles.map(role => <option key={role} value={role}>{knowledgeRoleLabels[role][lang]}</option>)}
      </select></label>
      <label>{t('標題','Title')}<input value={draft.title} maxLength={200}
        onChange={event => setDraft({...draft, title: event.target.value})}/></label>
      <label className="kri-wide">{t('答案內容','Answer body')}<textarea rows={3} value={draft.body} maxLength={4000}
        onChange={event => setDraft({...draft, body: event.target.value})}/></label>
      <label>{t('負責人','Owner')}<input value={draft.owner} maxLength={120}
        onChange={event => setDraft({...draft, owner: event.target.value})}/></label>
      <label>{t('下次覆核日期','Next review date')}<input type="date" value={draft.reviewBy}
        onChange={event => setDraft({...draft, reviewBy: event.target.value})}/></label>
      <label className="g-check"><input type="checkbox" checked={draft.sensitive}
        onChange={event => setDraft({...draft, sensitive: event.target.checked})}/>
        {t('敏感聲明，需要另一位同事批准','Sensitive claim; requires a different reviewer')}</label>
      {error && <p role="alert">{error}</p>}
      <div className="g-flex">
        <button type="submit" className="g-primary" disabled={syncing}>
          {item.kind === 'learning' ? t('建立待審閱草稿','Create review draft')
            : item.kind === 'suggestion' ? t('建立待審閱建議','Create review suggestion') : t('儲存為待審閱','Save for review')}
        </button>
        <button type="button" className="g-link" onClick={() => setEditing(false)}>{t('取消','Cancel')}</button>
      </div>
    </form>}
  </article>
}

export function KnowledgeReviewInbox({s}: {s: Studio}) {
  const {t, lang} = s
  const [proposals, setProposals] = useState<LearningProposal[]>()
  const [proposalError, setProposalError] = useState('')
  const decisions = s.room.reviewDecisions?.length ?? 0
  const entries = s.room.knowledgeEntries?.length ?? 0
  useEffect(() => {
    if (!s.pilot?.insights || s.isTemp || !s.room.enabled) {
      setProposals([])
      return
    }
    let active = true
    void s.pilot.insights(s.brand.id).then(result => {
      if (active) {
        setProposals(result.learningProposals ?? [])
        setProposalError('')
      }
    }).catch(() => {
      if (active) {
        setProposals([])
        setProposalError(t('未能載入學習建議。','Could not load learning proposals.'))
      }
    })
    return () => { active = false }
  }, [s.pilot?.insights, s.brand.id, s.isTemp, s.room.enabled, s.pilot?.status,
    decisions, entries, s.room.threads?.length, s.room.opportunities?.length, s.room.followups?.length])
  const queue = buildKnowledgeReviewQueue(s.room, s.brand, s.archive?.rooms ?? [s.room], proposals ?? [])
  const [tab, setTab] = useState<'active' | 'closed' | 'all'>('active')
  const [kind, setKind] = useState<'all' | KnowledgeReviewItem['kind']>('all')
  const visible = queue.items.filter(item => {
    const statusOk = tab === 'all' ? true : tab === 'active'
      ? item.status === 'open' || item.status === 'assigned'
      : item.status === 'resolved' || item.status === 'rejected'
    return statusOk && (kind === 'all' || item.kind === kind)
  })
  return <section className="kri-inbox" data-knowledge-review-inbox data-open={queue.counts.open + queue.counts.assigned}>
    <header>
      <h3>{t('知識審閱收件匣','Knowledge review inbox')}</h3>
      <span className="kri-counts">{t('待處理','Active')} {queue.counts.open + queue.counts.assigned}
        {' · '}{t('已解決','Resolved')} {queue.counts.resolved}
        {' · '}{t('已拒絕','Rejected')} {queue.counts.rejected}</span>
    </header>
    {s.room.playbookProposal && <section className="kri-playbook-ready" data-pending-playbook-revision>
      <div>
        <b>{t('Playbook 修訂待審閱','Playbook revision ready for review')}</b>
        <small>{t('開啟 Playbook Studio 核對差異，再批准或拒絕。',
          'Open Playbook Studio to review the diff, then approve or reject.')}</small>
      </div>
      <button type="button" className="g-primary" onClick={() => s.setPanel('profile')}>
        {t('審閱修訂','Review revision')}
      </button>
    </section>}
    {proposalError && <p role="alert" className="g-plan-error">{proposalError}</p>}
    <div className="kri-filters">
      <div role="group" aria-label={t('狀態','Status')}>
        {(['active', 'closed', 'all'] as const).map(value => <button type="button" key={value}
          aria-pressed={tab === value} onClick={() => setTab(value)}>
          {value === 'active' ? t('待處理','Active') : value === 'closed' ? t('已結束','Closed') : t('全部','All')}
        </button>)}
      </div>
      <label>{t('類別','Type')}<select aria-label={t('類別','Type')} value={kind}
        onChange={event => setKind(event.target.value as typeof kind)}>
        <option value="all">{t('全部','All')}</option>
        {(Object.keys(kindLabels) as KnowledgeReviewItem['kind'][]).map(value =>
          <option key={value} value={value}>{kindLabels[value][lang]}</option>)}
      </select></label>
    </div>
    {visible.length ? <div className="kri-list">{visible.map(item =>
      <KnowledgeReviewRow key={item.key} s={s} item={item}/>)}</div>
      : <p className="g-muted">{t('呢個篩選未有項目。','No items match this filter.')}</p>}
    {queue.history.length > 0 && <details className="kri-history" data-review-history={queue.history.length}>
      <summary>{t('最近審閱決定','Recent review decisions')} · {queue.history.length}</summary>
      <ol>{queue.history.map(decision => <DecisionLine key={decision.id} s={s} decision={decision}/>)}</ol>
    </details>}
  </section>
}
