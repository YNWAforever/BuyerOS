'use client'

import {AlertTriangle, BookOpen, CalendarClock, MessageSquare} from 'lucide-react'
import type {Studio} from './use-studio'
import {
  conversationSuggestions, knowledgeLifecycle, renewalDate, type ConversationSuggestion,
} from './knowledge-lifecycle'
import './knowledge-lifecycle.css'

export function KnowledgeLifecyclePanel({s, onSuggest}: {s: Studio; onSuggest?: (candidate: ConversationSuggestion) => void}) {
  const {t, lang, canWrite, isTemp} = s
  const zh = lang === 'zh'
  const lifecycle = knowledgeLifecycle(s.room, s.brand)
  const suggestions = isTemp ? [] : conversationSuggestions(s.room)
  const counts = lifecycle.counts
  const actionLabel = (reason: ConversationSuggestion['reason']) => reason === 'unsupported'
    ? t('未有文件答案','No file answer')
    : reason === 'conflict' ? t('文件答案有差異','Conflicting file answer')
      : reason === 'reply' ? t('買家回覆待處理','Buyer reply needs review') : t('近期對話','Recent chat')
  return <section className="kl-panel" data-knowledge-lifecycle data-alerts={counts.totalAlerts}>
    <header>
      <h4><CalendarClock size={16}/>{t('知識生命週期及聲明防護','Knowledge lifecycle & claim guardrails')}</h4>
      <div className="kl-head-actions">
        <span data-lifecycle-alerts={counts.totalAlerts}>{counts.totalAlerts} {t('項提示','alerts')}</span>
        <button type="button" className="g-link" onClick={() => s.setPanel('knowledgeReviews')}>
          {t('審閱收件匣','Review inbox')}
        </button>
      </div>
    </header>
    {counts.totalAlerts === 0 && <p className="g-muted">{t('文件、知識答案同聲明未見覆核或衝突提示。','No review, source-change or claim conflicts detected.')}</p>}
    {(counts.staleDocuments > 0 || counts.staleKnowledge > 0) && <div className="kl-group" data-lifecycle-group="stale">
      <b><AlertTriangle size={14}/>{t('覆核已過期','Review overdue')} · {counts.staleDocuments + counts.staleKnowledge}</b>
      <ul>
        {lifecycle.staleDocuments.map(doc => <li key={'doc:' + doc.id}>
          <span><b>{doc.name}</b><small>{t('文件','File')} · {doc.reviewBy}</small></span>
          {canWrite && !isTemp && <button type="button" className="g-link"
            onClick={() => s.updateDocumentMetadata(doc.id, {reviewBy: renewalDate(lifecycle.today)})}>
            {t('續期 90 日','Renew 90 days')}</button>}
        </li>)}
        {lifecycle.staleKnowledge.map(item => {
          const entry = (s.room.knowledgeEntries ?? []).find(value => value.id === item.id)
          return <li key={'knowledge:' + item.id}>
            <span><b>{item.title}</b><small>{t('知識答案','Knowledge answer')} · {item.reviewBy}</small></span>
            {canWrite && !isTemp && entry && <button type="button" className="g-link"
              onClick={() => s.saveKnowledgeEntry({...entry, status: 'in_review', approvedBy: undefined, approvedAt: undefined,
                reviewBy: renewalDate(lifecycle.today)})}>
              {t('重新提交審閱','Reopen review')}</button>}
          </li>
        })}
      </ul>
    </div>}
    {(counts.dueSoonDocuments > 0 || counts.dueSoonKnowledge > 0) && <div className="kl-group" data-lifecycle-group="due-soon">
      <b><CalendarClock size={14}/>{t('14 日內需覆核','Review due within 14 days')} · {counts.dueSoonDocuments + counts.dueSoonKnowledge}</b>
      <ul>
        {lifecycle.dueSoonDocuments.map(doc => <li key={'doc:' + doc.id}>
          <span><b>{doc.name}</b><small>{t('文件','File')} · {doc.reviewBy}</small></span>
          {canWrite && !isTemp && <button type="button" className="g-link"
            onClick={() => s.updateDocumentMetadata(doc.id, {reviewBy: renewalDate(lifecycle.today)})}>
            {t('續期 90 日','Renew 90 days')}</button>}
        </li>)}
        {lifecycle.dueSoonKnowledge.map(item => <li key={'knowledge:' + item.id}>
          <span><b>{item.title}</b><small>{t('知識答案','Knowledge answer')} · {item.reviewBy}</small></span>
        </li>)}
      </ul>
    </div>}
    {counts.pendingReview > 0 && <div className="kl-group" data-lifecycle-group="pending">
      <b>{t('待審閱知識','Knowledge awaiting review')} · {counts.pendingReview}</b>
      <small>{lifecycle.pendingKnowledgeReview.slice(0, 5).map(item => item.title).join(' · ')}</small>
    </div>}
    {counts.sourceChanges > 0 && <div className="kl-group" data-lifecycle-group="source-change">
      <b><BookOpen size={14}/>{t('對話引用嘅來源已更新','Sources changed after chat citations')} · {counts.sourceChanges}</b>
      <ul>{lifecycle.sourceChanges.slice(0, 6).map(change => <li key={change.threadId + change.docId}>
        <span><b>{change.docName}</b><small>{change.threadTitle} · {t('引用','cited')} v{change.citedVersion}
          {change.currentVersion ? ` → v${change.currentVersion}` : ' → ' + t('已移除','removed')}</small></span>
        <button type="button" className="g-link" onClick={() => s.openThread(change.threadId)}>
          {t('開啟對話','Open chat')}</button>
      </li>)}</ul>
    </div>}
    {counts.claimConflicts > 0 && <div className="kl-group" data-lifecycle-group="claim">
      <b><AlertTriangle size={14}/>{t('聲明防護','Claim guardrails')} · {counts.claimConflicts}</b>
      <ul>{lifecycle.claimConflicts.slice(0, 8).map(conflict => <li key={conflict.kind + conflict.sourceId + conflict.term}>
        <span><b>{conflict.term}</b><small>{conflict.kind === 'banned_phrase' ? t('禁用字眼','Banned phrase') : t('未批准聲明','Unapproved claim')}
          {' · '}{conflict.sourceName} · {conflict.sourceKind}</small>
          <small>{conflict.excerpt}</small></span>
      </li>)}</ul>
      <button type="button" className="g-link" onClick={() => s.setPanel('profile')}>
        {t('核對品牌聲明','Review brand claims')}
      </button>
    </div>}
    {counts.numericConflicts > 0 && <div className="kl-group" data-lifecycle-group="numeric">
      <b><AlertTriangle size={14}/>{t('文件及聲明數值差異','Numeric conflicts across claims and files')} · {counts.numericConflicts}</b>
      <ul>{lifecycle.numericConflicts.slice(0, 5).map(conflict => <li key={conflict.unit + conflict.sharedTerm + conflict.values.join()}>
        <span><b>{conflict.unit}: {conflict.values.join(' / ')}</b>
          <small>{conflict.sources.map(source => `${source.name} (${source.values.join(' / ')})`).join(' · ')}</small></span>
      </li>)}</ul>
      <button type="button" className="g-link" onClick={() => s.setPanel('sources')}>
        {t('核對來源','Review sources')}
      </button>
    </div>}
    {suggestions.length > 0 && <div className="kl-group" data-lifecycle-group="suggestions">
      <b><MessageSquare size={14}/>{t('由對話建議知識','Knowledge suggestions from conversations')}</b>
      <ul>{suggestions.map(candidate => <li key={candidate.threadId + candidate.question}>
        <span><b>{candidate.question.slice(0, 120)}</b>
          <small>{candidate.threadTitle} · {actionLabel(candidate.reason)}</small></span>
        {canWrite && !isTemp && onSuggest && <button type="button" className="g-link"
          onClick={() => onSuggest(candidate)}>{t('建立待審閱建議','Create review suggestion')}</button>}
      </li>)}</ul>
      <small>{t('建議只會以「待審閱」建立，唔會自動批准。','Suggestions are created as In review only; nothing is auto-approved.')}</small>
    </div>}
    <small className="g-muted">{t('所有提示只作人工覆核參考；買家資料仍以來源證據為準。','All alerts support human review; source evidence remains authoritative.')}</small>
  </section>
}
