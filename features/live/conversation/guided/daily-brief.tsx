'use client'

import {useState} from 'react'
import {ArrowRight, CalendarDays, CheckCircle2, Mail, Plus} from 'lucide-react'
import type {Studio} from './use-studio'
import {
  buildDailyBrief, outcomeReasonLabels, singaporeDate, type DailyBriefEntry, type DailyBriefGroup,
  type FollowupOutcome, type OutcomeReason,
} from './followup'
import {currentUpdate, resolvePlaybook, stageLabelFor, stagesFor, type Stage} from './opportunities'
import {outcomeLabel} from './playbook-pack'
import './daily-brief.css'

const groupLabel: Record<DailyBriefGroup, {en: string; zh: string}> = {
  reply: {en: 'Buyer reply', zh: '買家回覆'},
  due: {en: 'Due / overdue', zh: '到期／逾期'},
  sequence: {en: 'Sequence due', zh: '節奏到期'},
  stalled: {en: 'Stalled', zh: '停滯'},
}
const outcomeOptions: FollowupOutcome[] = ['no_response', 'sent', 'replied', 'sample_requested',
  'quotation_requested', 'won', 'lost']

function displayDate(value: string, lang: 'en' | 'zh') {
  if (!value) return ''
  const date = value.length === 10 ? new Date(value + 'T00:00:00Z') : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-HK' : 'en-GB',
    {day: 'numeric', month: 'short', timeZone: 'Asia/Singapore'}).format(date)
}

function BriefItem({s, entry}: {s: Studio; entry: DailyBriefEntry}) {
  const {t, lang} = s
  const {item, group} = entry
  const [panel, setPanel] = useState<'log' | 'update' | undefined>()
  const [channel, setChannel] = useState<'email' | 'whatsapp' | 'call'>('email')
  const [result, setResult] = useState<FollowupOutcome>('no_response')
  const [reason, setReason] = useState<OutcomeReason | ''>('')
  const [nextDays, setNextDays] = useState(3)
  const deal = item.dealId ? s.room.opportunities?.find(value => value.id === item.dealId) : undefined
  const playbook = deal ? resolvePlaybook(s.room, deal) : undefined
  const [stage, setStage] = useState<Stage>(() =>
    currentUpdate(deal)?.stage ?? item.stage ?? 'identified')
  const [note, setNote] = useState('')
  const isReply = group === 'reply'
  const cadence = item.cadence
  const date = entry.date
  return <article className="db-item" data-brief-group={group} data-brief-deal={item.dealId ?? ''}>
    <header>
      <span className="db-kind">{groupLabel[group][lang]}</span>
      <b>{item.buyerName}</b>
      {date && <small>{group === 'stalled' ? t('靜止','Quiet') : ''} {displayDate(date, lang)}</small>}
    </header>
    <p><strong>{isReply ? t('買家回覆待核對','Buyer reply needs review') : item.dealName}</strong>
      {' '}· {isReply ? item.evidence : item.action}</p>
    {cadence?.active && cadence.next && <small className="db-step">
      {t('節奏步驟','Cadence step')} {cadence.next.step}/{cadence.total} · {cadence.next.goal[lang]}
      {cadence.nextDate ? ` · ${displayDate(cadence.nextDate, lang)}` : ''}
    </small>}
    {s.canWrite && !s.isTemp && <div className="db-actions">
      {isReply && item.threadId && <button type="button" className="g-primary"
        onClick={() => s.openReplyThread(item.threadId!)}>
        <Mail size={14}/>{t('核對回覆','Review reply')}</button>}
      {!isReply && item.dealId && <>
        <button type="button" className="g-primary" onClick={() => s.openFollowup(item.dealId!)}>
          <Plus size={14}/>{t('準備草稿','Prepare draft')}</button>
        <button type="button" className="g-link" onClick={() => s.snoozeFollowup(item.dealId!)}>
          {t('順延','Snooze')}</button>
        {cadence?.active && !cadence.paused && cadence.next && <button type="button" className="g-link"
          onClick={() => s.controlCadence(item.dealId!, 'skip', cadence.next!.step,
            t('由每日簡報略過今次聯絡','Skipped from daily brief'))}>
          {t('略過','Skip')}</button>}
        <button type="button" className="g-link" aria-expanded={panel === 'log'}
          onClick={() => setPanel(panel === 'log' ? undefined : 'log')}>
          {t('記錄結果','Log outcome')}</button>
        <button type="button" className="g-link" aria-expanded={panel === 'update'}
          onClick={() => {
            if (panel === 'update') { setPanel(undefined); return }
            setStage(currentUpdate(deal)?.stage ?? item.stage ?? 'identified')
            setNote('')
            setPanel('update')
          }}>
          {t('更新商機','Update')}</button>
      </>}
    </div>}
    {panel === 'log' && item.dealId && <div className="db-form">
      <label>{t('渠道','Channel')}<select aria-label={t('每日簡報外聯渠道','Daily brief outreach channel')}
        value={channel} onChange={event => setChannel(event.target.value as typeof channel)}>
        <option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="call">{t('電話','Call')}</option>
      </select></label>
      <label>{t('結果','Outcome')}<select aria-label={t('每日簡報外聯結果','Daily brief outreach outcome')}
        value={result} onChange={event => {setResult(event.target.value as FollowupOutcome); setReason('')}}>
        {outcomeOptions.map(value => <option key={value} value={value}>
          {outcomeLabel(value, playbook, lang)}
        </option>)}
      </select></label>
      {result !== 'sent' && result !== 'no_response' && <label>{t('原因（可選）','Reason (optional)')}
        <select aria-label={t('每日簡報結果原因','Daily brief outcome reason')} value={reason}
          onChange={event => setReason(event.target.value as OutcomeReason | '')}>
          <option value="">{t('未指定','Not set')}</option>
          {(Object.keys(outcomeReasonLabels) as OutcomeReason[]).map(key =>
            <option key={key} value={key}>{outcomeReasonLabels[key][lang]}</option>)}
        </select></label>}
      {result !== 'won' && result !== 'lost' && <label>{t('下次跟進','Next follow-up')}
        <select aria-label={t('每日簡報下次跟進','Daily brief next follow-up')}
          value={nextDays} onChange={event => setNextDays(Number(event.target.value))}>
          <option value={2}>{t('2 個工作日','2 working days')}</option>
          <option value={3}>{t('3 個工作日','3 working days')}</option>
          <option value={5}>{t('5 個工作日','5 working days')}</option>
        </select></label>}
      <button type="button" className="g-primary" onClick={() => {
        s.logOutreach(item.dealId!, channel, result, nextDays, reason || undefined)
        setPanel(undefined)
      }}><CheckCircle2 size={14}/>{t('儲存結果','Save outcome')}</button>
    </div>}
    {panel === 'update' && item.dealId && deal && <div className="db-form">
      <label>{t('銷售階段','Sales stage')}<select aria-label={t('每日簡報銷售階段','Daily brief sales stage')}
        value={stage} onChange={event => setStage(event.target.value as Stage)}>
        {stagesFor(playbook).map(value => <option key={value} value={value}>
          {stageLabelFor(value, lang, playbook)}
        </option>)}
      </select></label>
      <label className="db-wide">{t('更新內容','Update note')}
        <textarea rows={2} maxLength={2000} value={note} aria-label={t('每日簡報更新內容','Daily brief update note')}
          onChange={event => setNote(event.target.value)}/></label>
      <button type="button" className="g-primary" disabled={!note.trim()} onClick={() => {
        if (s.updateOpportunityFromBrief(item.dealId!, stage, note)) setPanel(undefined)
      }}><CheckCircle2 size={14}/>{t('儲存更新','Save update')}</button>
    </div>}
  </article>
}

export function DailyBrief({s, compact = false}: {s: Studio; compact?: boolean}) {
  const {t} = s
  if (s.isTemp || !s.room.enabled) return null
  const brief = buildDailyBrief(s.cockpit, singaporeDate(), compact ? 3 : 6)
  if (!brief.entries.length) return null
  const summary = `${t('每日簡報','Daily brief')} · ${brief.counts.total} ${t('項待跟進','to act on')}`
  const content = <>
    <div className="db-head">
      <div><span className="db-kicker"><CalendarDays size={14}/>{t('每日簡報','Daily brief')}</span>
        <b>{brief.counts.total} {t('項待跟進','to act on')}</b></div>
      <button type="button" className="g-link" onClick={() => s.setPanel('today')}>
        {t('開啟工作台','Open Today')}<ArrowRight size={14}/></button>
    </div>
    <div className="db-counts">
      {(['reply', 'due', 'sequence', 'stalled'] as DailyBriefGroup[]).filter(group => brief.counts[group] > 0)
        .map(group => <span key={group} data-brief-count={group}>{groupLabel[group][s.lang]} {brief.counts[group]}</span>)}
    </div>
    <div className="db-list">{brief.entries.map(entry => <BriefItem key={entry.key} s={s} entry={entry}/>)}</div>
  </>
  if (compact) return <details className="db-brief db-compact" data-daily-brief>
    <summary>{summary}</summary>
    {content}
  </details>
  return <section className="db-brief" data-daily-brief aria-label={t('每日簡報','Daily brief')}>
    {content}
  </section>
}
