'use client'

import {useState} from 'react'
import {ArrowRight, BookOpen, FileText, MessageSquare, Search, X} from 'lucide-react'
import type {Studio} from './use-studio'
import {recallCounts, recallKindLabels, recallSearch, type RecallKind} from './recall'
import './recall.css'

const kinds: (RecallKind | 'all')[] = ['all', 'brand', 'buyer', 'opportunity', 'document', 'knowledge', 'draft', 'thread']

export function RecallPanel({s}: {s: Studio}) {
  const {t, lang} = s
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<RecallKind | 'all'>('all')
  const allResults = recallSearch(s.archive, s.projects, query, 'all', lang)
  const counts = recallCounts(allResults)
  const results = kind === 'all' ? allResults : allResults.filter(result => result.kind === kind)
  const selected = s.recallResult
  const kindLabel = (value: RecallKind) => recallKindLabels[value][lang]
  return <div className="recall-panel" data-recall-panel>
    <div className="recall-search">
      <Search size={16} aria-hidden/>
      <input aria-label={t('搜尋工作區','Search workspace')} value={query} maxLength={120}
        placeholder={t('品牌、買家、商機、文件、草稿或對話','Brands, buyers, opportunities, files, drafts or chats')}
        onChange={event => setQuery(event.target.value)} autoFocus/>
      {query && <button type="button" className="g-icon" aria-label={t('清除搜尋','Clear search')}
        onClick={() => setQuery('')}><X size={14}/></button>}
    </div>
    <div className="recall-filters" role="group" aria-label={t('搜尋類別','Search types')}>
      {kinds.map(value => <button type="button" key={value} aria-pressed={kind === value}
        disabled={value !== 'all' && !counts[value]}
        onClick={() => setKind(value)}>
        {value === 'all' ? t('全部','All') : kindLabel(value)} {counts[value]}
      </button>)}
    </div>
    {!s.canWrite && <p className="recall-readonly">{t('唯讀存取 · 只顯示你有權查看嘅記錄','Read only · only records visible to you are shown')}</p>}
    {selected && <article className="recall-detail" data-recall-detail={selected.kind}>
      <header>
        <span><small>{kindLabel(selected.kind)} · {selected.brandName}
          {selected.meta ? ' · ' + selected.meta : ''}</small><b>{selected.title}</b></span>
        <button type="button" className="g-icon" aria-label={t('關閉詳情','Close details')}
          onClick={s.clearRecall}><X size={14}/></button>
      </header>
      <p>{selected.detail || selected.snippet}</p>
      <div className="recall-detail-actions">
        {selected.kind === 'brand' && <button type="button" className="g-btn"
          onClick={() => s.setPanel('profile')}>{t('開啟我的品牌','Open My brand')}</button>}
        {selected.kind === 'opportunity' && selected.buyerId && <button type="button" className="g-btn"
          onClick={() => s.showEvidence(selected.buyerId!)}><BookOpen size={14}/>{t('買家依據','Buyer evidence')}</button>}
        {selected.kind === 'knowledge' && <button type="button" className="g-btn"
          onClick={() => s.setPanel('sources')}><BookOpen size={14}/>{t('品牌知識','Brand knowledge')}</button>}
        {selected.kind === 'draft' && selected.threadId && <button type="button" className="g-btn"
          onClick={() => s.openRecallThread(selected.brandId, selected.threadId!)}>
          <MessageSquare size={14}/>{t('開啟原有對話','Open existing chat')}</button>}
      </div>
    </article>}
    {!query.trim() ? <div className="recall-empty">
      <FileText size={20}/><b>{t('喺同一個對話搵返所有記錄','Recall every record in this chat')}</b>
      <small>{t('只搜尋呢個工作區入面，你有權查看嘅品牌同資料。','Searches only visible records in this workspace.')}</small>
    </div> : !results.length ? <p className="g-muted">{t('未搵到相關記錄。','No matching records.')}</p>
      : <ul className="recall-results">{results.map(result => <li key={result.kind + ':' + result.brandId + ':' + result.id}>
        <button type="button" data-recall-kind={result.kind} data-brand-id={result.brandId}
          onClick={() => s.openRecall(result)}>
          <span className="recall-kind">{kindLabel(result.kind)}</span>
          <span className="recall-body"><b>{result.title}</b>
            <small>{result.brandName}{result.meta ? ' · ' + result.meta : ''}</small>
            <p>{result.snippet}</p></span>
          <ArrowRight size={15}/></button>
      </li>)}</ul>}
  </div>
}
