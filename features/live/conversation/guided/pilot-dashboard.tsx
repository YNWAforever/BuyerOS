'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Activity, ArrowRight, Check, ClipboardList, Download, Eraser, ShieldCheck, Sparkles, Undo2 } from 'lucide-react'
import type { PilotFeedbackItem, PilotFeedbackSummary, PilotFeedbackTask } from '../../../studio-pilot/contracts'
import { downloadJson } from '../../../studio-pilot/admin'
import type { Studio } from './use-studio'
import { firstDocumentQuestion } from './onboarding'
import {
  feedbackTaskForStage, modeSummary, stepHint, stepLabel, type PilotPathStep,
} from './pilot-path'
import {
  appendLocalFeedback, loadLocalFeedback, localFeedbackStorageKey, readStorage,
  serializeLocalFeedback, summarizeBlockers, writeStorage,
  type PilotEvent, type PilotEventCode, type PilotEventName,
} from './pilot-events'
import './pilot-dashboard.css'

const feedbackTaskLabels: Record<PilotFeedbackTask, { zh: string; en: string }> = {
  setup: { zh: '品牌設定', en: 'Brand setup' },
  review: { zh: '審閱批准', en: 'Review and approval' },
  knowledge: { zh: '知識答案', en: 'Knowledge answers' },
  operations: { zh: '每日跟進', en: 'Daily operations' },
  handoff: { zh: '交接與乾跑', en: 'Handoff and dry run' },
  overall: { zh: '整體體驗', en: 'Overall experience' },
}

const blockerCodeLabels: Record<PilotEventCode, { zh: string; en: string }> = {
  privacy: { zh: '零資料保留檢查', en: 'Zero-retention check' },
  sync: { zh: '同步或確認失敗', en: 'Sync or verification failed' },
  timeout: { zh: '等候逾時', en: 'Timed out' },
  document_failed: { zh: '文件讀取失敗', en: 'Document could not be read' },
  storage: { zh: '瀏覽器儲存不可用', en: 'Browser storage unavailable' },
  conflict: { zh: '另一部裝置已修改', en: 'Changed on another device' },
  invalid: { zh: '無效輸入', en: 'Invalid input' },
  unknown: { zh: '其他阻礙', en: 'Other blocker' },
}

export function ModeLabel({ s }: { s: Studio }) {
  if (!s.pilot) return null
  const summary = modeSummary(s.mode, s.isTemp)
  const visible = s.lang === 'zh' ? summary.zh : summary.en
  const detail = s.lang === 'zh' ? summary.detailZh : summary.detailEn
  return <p className="ga-mode-label" data-mode-label={summary.key} role="note" title={detail}
    aria-label={`${visible} — ${detail}`}>
    <span className="ga-mode-dot" aria-hidden />
    {visible}
  </p>
}

export function ChangeSummary({ s }: { s: Studio }) {
  const change = s.lastChange
  if (!change || s.isTemp) return null
  return <section className="bos-change" data-change-summary data-change-items={change.items.length}
    aria-label={s.t('最近修改','Recent change')}>
    <div className="bos-change-body">
      <b>{s.t('今次改動','Last change')}</b>
      <ul>{change.items.slice(0, 3).map(item => <li key={item}>{item}</li>)}</ul>
    </div>
    {s.undo
      ? <button type="button" className="g-btn bos-change-undo" data-undo-change disabled={!s.canUndoChange} onClick={s.undoLast}>
        <Undo2 size={14} aria-hidden />{s.t('復原最近改動','Undo recent change')}
      </button>
      : <small>{s.t('呢項改動未能自動復原。','This change cannot be undone automatically.')}</small>}
  </section>
}

export function advancePilotStep(s: Studio, next: PilotPathStep) {
  if (next === 'profile' || next === 'document') {
    s.setPanel('onboarding')
    return
  }
  if (next === 'sourced') {
    const doc = s.documents[0]
    if (doc) s.prepareDocumentQuestion(doc.id, firstDocumentQuestion(doc, s.lang))
    else s.setPanel('onboarding')
    return
  }
  if (next === 'shortlist') {
    if (!s.all.length) {
      s.setPanel(s.canWrite ? 'add' : 'buyers')
      return
    }
    const [first, second] = s.all
    s.suggest(second
      ? s.t(`比較 ${first.name} 同 ${second.name}，然後為較合適嘅一間草擬英文開發信。`,
        `Compare ${first.name} and ${second.name}, then draft an English introduction to the better fit.`)
      : s.t(`為 ${first.name} 準備買家名單。`, `Shortlist ${first.name}.`))
    return
  }
  if (next === 'draft') {
    const buyer = s.all.find(item => item.id === s.thread.selected[0] || item.id === s.active?.id) ?? s.all[0]
    if (!buyer) {
      s.setPanel(s.canWrite ? 'add' : 'buyers')
      return
    }
    s.suggest(s.lang === 'zh'
      ? `為 ${buyer.name} 起草一封開發電郵。`
      : `Draft an introduction email to ${buyer.name}.`)
    return
  }
  if (next === 'opportunity') {
    const buyer = s.all.find(item => item.id === s.thread.selected[0] || item.id === s.active?.id) ?? s.all[0]
    if (!buyer) {
      s.setPanel('buyers')
      return
    }
    const topic = (s.brand.product || s.brand.name).split('|')[0].trim()
    s.suggest(s.lang === 'zh'
      ? `為 ${buyer.name} 建立新商機：${topic}`
      : `New opportunity for ${buyer.name}: ${topic}`)
    return
  }
  s.setPanel('today')
}

export function PilotPathCard({ s }: { s: Studio }) {
  const path = s.path
  if (!s.pilot || s.isTemp || s.demoActive || !s.tenantClean || path.complete) return null
  const next = path.next
  if (!next) return null
  return <section className="bos-pilot-path" data-pilot-path data-pilot-done={path.done}
    aria-label={s.t('起步流程','First-run path')}>
    <header className="bos-pilot-path-head">
      <div>
        <span className="bos-pilot-kicker"><Sparkles size={14} aria-hidden />{s.t('起步流程','First-run path')}</span>
        <h2>{s.t('由文件回答到跟進，一步一步完成','From sourced answer to follow-up, one step at a time')}</h2>
      </div>
      <span className="bos-pilot-count" data-pilot-progress>{path.done} / {path.total}</span>
    </header>
    <div className="bos-pilot-actions">
      <button type="button" className="g-btn" data-open-session onClick={() => s.setPanel('pilotSession')}>
        <ClipboardList size={15} aria-hidden />{s.t('開啟任務流程、報告及基準','Open task runner, report and benchmark')}
      </button>
    </div>
    <div className="bos-pilot-progress-track" aria-hidden>
      <span style={{ width: `${path.percent}%` }} />
    </div>
    <ol className="bos-pilot-steps">
      {path.steps.map(step => <li key={step.id} data-pilot-step={step.id} data-done={step.done}>
        {step.done ? <Check size={14} aria-hidden /> : <span aria-hidden>○</span>}
        {stepLabel(step.id, s.lang)}
      </li>)}
    </ol>
    <div className="bos-pilot-next" data-pilot-next-step={next}>
      <div>
        <b>{s.t('下一步：','Next: ')}{stepLabel(next, s.lang)}</b>
        <p>{stepHint(next, s.lang)}</p>
      </div>
      <button type="button" className="g-primary" data-pilot-next={next} onClick={() => advancePilotStep(s, next)} disabled={s.planning}>
        {next === 'followup' ? s.t('打開 Today','Open Today') : s.t('進行下一步','Go to next step')}
        <ArrowRight size={16} aria-hidden />
      </button>
    </div>
    <footer className="bos-pilot-foot">
      <button type="button" className="g-link" onClick={() => s.setPanel('pilot')}>
        {s.t('開啟試用總覽','Open pilot overview')}<Activity size={14} aria-hidden />
      </button>
      <small>{s.t('只在本機記錄步驟、次數、時間同錯誤代碼，唔會記錄訊息或文件內容。',
        'Local only: steps, counts, timings and error codes only. No message or document text is recorded.')}</small>
    </footer>
  </section>
}

function eventLabel(event: PilotEvent, zh: boolean) {
  const mode = event.mode ? ` · ${event.mode}` : ''
  const duration = event.durationMs !== undefined ? ` · ${event.durationMs} ms` : ''
  const code = event.code ? ` · ${zh ? blockerCodeLabels[event.code].zh : blockerCodeLabels[event.code].en}` : ''
  switch (event.name) {
    case 'session.opened': return zh ? '開啟工作區' : 'Opened the workspace'
    case 'mode.changed': return (zh ? '切換模式' : 'Switched mode') + mode
    case 'chat.sent':
      if (event.outcome === 'ok') return (zh ? '對話送出' : 'Chat turn completed') + duration
      return (zh ? '對話未能完成' : 'Chat turn blocked') + code + duration
    case 'path.step': return (zh ? '完成起步步驟' : 'Completed first-run step') + (event.step ? ` · ${stepLabel(event.step as PilotPathStep, zh ? 'zh' : 'en')}` : '')
    case 'source.confirmed': return zh ? '確認使用所選文件' : 'Confirmed selected sources'
    case 'document.added': return zh ? '加入品牌文件' : 'Added a brand document'
    case 'document.failed': return (zh ? '文件未能讀取' : 'Document failed') + code
    case 'buyer.added': return zh ? '加入買家' : 'Added a buyer'
    case 'shortlist.saved': return zh ? '儲存買家名單' : 'Saved a shortlist'
    case 'draft.saved': return zh ? '儲存草稿版本' : 'Saved a draft version'
    case 'opportunity.updated': return zh ? '更新商機' : 'Updated an opportunity'
    case 'followup.scheduled': return zh ? '安排跟進' : 'Scheduled a follow-up'
    case 'followup.completed': return zh ? '完成跟進' : 'Completed a follow-up'
    case 'followup.logged': return zh ? '記錄外聯結果' : 'Logged outreach'
    case 'knowledge.updated': return zh ? '更新品牌知識' : 'Updated knowledge answers'
    case 'profile.updated': return zh ? '更新品牌檔案' : 'Updated brand profile'
    case 'feedback.submitted': return zh ? '提交試用意見' : 'Submitted pilot feedback'
    case 'change.undone': return zh ? '復原最近改動' : 'Undid the recent change'
    case 'storage.failed': return zh ? '瀏覽器儲存失敗' : 'Browser storage failed'
    case 'sync.blocked': return (zh ? '同步受阻' : 'Sync blocked') + code
    default: return event.name
  }
}

function blockerLabel(name: PilotEventName, code: PilotEventCode, zh: boolean) {
  const reason = zh ? blockerCodeLabels[code].zh : blockerCodeLabels[code].en
  if (name === 'chat.sent') return zh ? `對話被攔截 · ${reason}` : `Chat blocked · ${reason}`
  if (name === 'document.failed') return zh ? `文件處理受阻 · ${reason}` : `Document blocked · ${reason}`
  if (name === 'sync.blocked') return zh ? `同步受阻 · ${reason}` : `Sync blocked · ${reason}`
  if (name === 'storage.failed') return zh ? '本機儲存受阻' : 'Local storage blocked'
  return zh ? `其他阻礙 · ${reason}` : `Blocked step · ${reason}`
}

function stageContext(stage: Studio['thread']['stage'] | undefined, zh: boolean) {
  if (!stage) return zh ? '未有進行中對話' : 'No active conversation'
  const labels: Partial<Record<Studio['thread']['stage'], { zh: string; en: string }>> = {
    document: { zh: '文件問答', en: 'Document Q&A' },
    shortlist: { zh: '買家名單', en: 'Buyer shortlist' },
    choose: { zh: '選擇買家', en: 'Choosing buyers' },
    draft: { zh: '草稿檢視', en: 'Draft review' },
    meeting: { zh: '會議準備', en: 'Meeting preparation' },
    report: { zh: '回覆或進度', en: 'Reply or progress' },
  }
  const label = labels[stage]
  return zh ? `目前對話 · ${label?.zh ?? '一般對話'}` : `Current conversation · ${label?.en ?? 'General chat'}`
}

function formatTime(value: string, zh: boolean) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(zh ? 'zh-HK' : 'en-GB',
    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

export function PilotDashboard({ s }: { s: Studio }) {
  const { t, lang, path, thread, home, pilotEvents } = s
  const zh = lang === 'zh'
  const suggestedTask = feedbackTaskForStage(home ? undefined : thread.stage, path.next)
  const [manualTask, setManualTask] = useState(false)
  const [task, setTask] = useState<PilotFeedbackTask>(suggestedTask)
  const [confidence, setConfidence] = useState(4)
  const [friction, setFriction] = useState('')
  const [status, setStatus] = useState<'' | 'saved' | 'failed'>('')
  const [busy, setBusy] = useState(false)
  const [ownFeedback, setOwnFeedback] = useState<PilotFeedbackItem[]>([])
  const [teamSummary, setTeamSummary] = useState<PilotFeedbackSummary>()
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!manualTask) setTask(suggestedTask)
  }, [suggestedTask, manualTask])
  useEffect(() => {
    let active = true
    setLoaded(false)
    const storage = typeof window !== 'undefined' ? window.localStorage : undefined
    if (s.workspaceId && s.pilot?.workspaces) {
      void s.pilot.workspaces.pilotFeedback().then(items => {
        if (!active) return
        setOwnFeedback(items)
        setLoaded(true)
      }).catch(() => { if (active) setLoaded(true) })
      if (s.workspaceRole === 'owner') {
        void s.pilot.workspaces.pilotFeedbackSummary().then(summary => {
          if (active) setTeamSummary(summary)
        }).catch(() => {})
      }
    } else {
      setOwnFeedback(loadLocalFeedback(readStorage(storage, localFeedbackStorageKey(s.pilotLogScope))))
      setLoaded(true)
    }
    return () => { active = false }
  }, [s.workspaceId, s.workspaceRole, s.pilotLogScope])
  const blockers = summarizeBlockers(pilotEvents)
  const recent = [...pilotEvents].reverse().slice(0, 8)
  async function submitFeedback(event: FormEvent) {
    event.preventDefault()
    if (busy || !s.pilot) return
    setBusy(true)
    setStatus('')
    try {
      const note = friction.trim()
      const body = { task, confidence, ...(note ? { friction: note } : {}), ...(!home ? { threadId: thread.id } : {}) }
      let saved: PilotFeedbackItem
      if (s.workspaceId && s.pilot.workspaces) {
        saved = await s.pilot.workspaces.submitPilotFeedback(body)
      } else {
        const storage = typeof window !== 'undefined' ? window.localStorage : undefined
        const key = localFeedbackStorageKey(s.pilotLogScope)
        const items = appendLocalFeedback(loadLocalFeedback(readStorage(storage, key)),
          { ...body, ...(!home ? { stage: thread.stage } : {}) })
        if (!writeStorage(storage, key, serializeLocalFeedback(items))) throw Error('feedback_storage')
        saved = items.at(-1)!
      }
      setOwnFeedback(current => [saved, ...current])
      s.trackEvent('feedback.submitted', { task, confidence, stage: home ? undefined : thread.stage })
      setFriction('')
      setStatus('saved')
      if (s.workspaceId && s.workspaceRole === 'owner' && s.pilot.workspaces) {
        void s.pilot.workspaces.pilotFeedbackSummary().then(setTeamSummary).catch(() => {})
      }
    } catch {
      setStatus('failed')
    } finally {
      setBusy(false)
    }
  }
  return <section className="bos-pilot-dashboard" data-pilot-dashboard aria-label={t('試用總覽','Pilot overview')}>
    <header className="bos-pilot-dash-head">
      <div>
        <span className="bos-pilot-kicker"><Activity size={14} aria-hidden />{t('試用總覽','Pilot overview')}</span>
        <h3>{t('起步進度同試用訊號','First-run progress and pilot signals')}</h3>
        <p>{t('喺同一個對話檢視起步流程、本機活動、重複阻礙同試用意見。只記錄流程訊號，唔會傳送訊息或文件內容。',
          'Review the first-run path, local activity, recurring blockers and feedback in the same chat. Only workflow signals are recorded; no message or document content is sent.')}</p>
      </div>
      <span className="bos-pilot-count" data-pilot-progress>{path.done} / {path.total}</span>
    </header>
    <div className="bos-pilot-actions">
      <button type="button" className="g-btn" data-open-session onClick={() => s.setPanel('pilotSession')}>
        <ClipboardList size={15} aria-hidden />{t('開啟任務流程、報告及基準','Open task runner, report and benchmark')}
      </button>
    </div>

    <section className="bos-pilot-panel" aria-label={t('起步流程','First-run path')}>
      <header><h4>{t('起步流程','First-run path')}</h4><small>{t('完成每一步先會打勾。','Each step is ticked when it is completed.')}</small></header>
      <div className="bos-pilot-progress-track" aria-hidden><span style={{ width: `${path.percent}%` }} /></div>
      <ol className="bos-pilot-dash-steps">
        {path.steps.map(step => <li key={step.id} data-pilot-step={step.id} data-done={step.done}>
          <span className="bos-pilot-step-mark">{step.done ? <Check size={14} aria-hidden /> : <span aria-hidden>○</span>}</span>
          <span><b>{stepLabel(step.id, lang)}</b><small>{stepHint(step.id, lang)}</small></span>
          {step.count > 0 && <em>{step.count}</em>}
        </li>)}
      </ol>
      {!path.complete && path.next && <div className="bos-pilot-dash-next" data-pilot-next-step={path.next}>
        <div><b>{t('下一步：','Next: ')}{stepLabel(path.next, lang)}</b><p>{stepHint(path.next, lang)}</p></div>
        <button type="button" className="g-primary" data-pilot-next={path.next} disabled={s.planning}
          onClick={() => advancePilotStep(s, path.next!)}>
          {path.next === 'followup' ? t('打開 Today','Open Today') : t('進行下一步','Go to next step')}
          <ArrowRight size={16} aria-hidden />
        </button>
      </div>}
      {path.complete && <p className="g-inform" role="status" data-pilot-complete>
        <Check size={15} aria-hidden />{t('七個起步步驟全部完成。你可以繼續用對話跟進買家。',
          'All seven first-run steps are complete. You can keep following up with buyers in the chat.')}
      </p>}
    </section>

    <section className="bos-pilot-panel" aria-label={t('重複阻礙','Recurring blockers')} data-pilot-blockers>
      <header><h4>{t('重複阻礙','Recurring blockers')}</h4><small>{t('只按事件名稱同錯誤代碼統計，冇訊息內容。',
        'Grouped only by event name and error code, never message content.')}</small></header>
      {blockers.length ? <ul className="bos-pilot-list">
        {blockers.slice(0, 5).map(item => <li key={`${item.name}:${item.code}`} data-blocker-code={item.code}>
          <span>{blockerLabel(item.name, item.code, zh)}</span>
          <small>{item.count} {t('次',item.count === 1 ? 'time' : 'times')} · {formatTime(item.lastAt, zh)}</small>
        </li>)}
      </ul> : <p className="bos-pilot-empty">{t('暫未錄到重複阻礙。','No recurring blockers recorded yet.')}</p>}
    </section>

    <section className="bos-pilot-panel" aria-label={t('本機活動','Local activity')} data-pilot-activity>
      <header>
        <div><h4>{t('本機活動','Local activity')}</h4><small>{t('只儲存喺呢個瀏覽器，最多 200 條。','Stored only in this browser, capped at 200 events.')}</small></div>
        <span className="bos-pilot-actions">
          <button type="button" className="g-link" onClick={() => downloadJson({
            format: 'studio-pilot-local-events-v1', exportedAt: new Date().toISOString(),
            events: pilotEvents,
          }, 'studio-pilot-local-events.json')}><Download size={14} aria-hidden />{t('匯出 JSON','Export JSON')}</button>
          <button type="button" className="g-link" onClick={s.clearPilotEvents} disabled={!pilotEvents.length}>
            <Eraser size={14} aria-hidden />{t('清除紀錄','Clear log')}</button>
        </span>
      </header>
      {recent.length ? <ul className="bos-pilot-list">
        {recent.map(event => <li key={event.id} data-event-name={event.name} data-event-code={event.code ?? ''}>
          <span>{eventLabel(event, zh)}</span>
          <small>{formatTime(event.at, zh)}</small>
        </li>)}
      </ul> : <p className="bos-pilot-empty">{t('開始使用對話之後，流程訊號會顯示喺呢度。',
        'Workflow signals will appear here once you start using the conversation.')}</p>}
    </section>

    <section className="bos-pilot-panel" aria-label={t('試用意見','Pilot feedback')} data-pilot-feedback>
      <header>
        <div><h4>{t('試用意見','Pilot feedback')}</h4>
          <small>{t('意見會連繫到目前任務同對話階段，但唔會傳送訊息、文件名稱或買家資料。',
            'Feedback is tied to the current task and conversation stage, without sending message text, file names or buyer data.')}</small></div>
      </header>
      <p className="bos-pilot-context" data-feedback-context>{stageContext(home ? undefined : thread.stage, zh)}
        {!s.workspaceId && <> · {t('只儲存喺呢個瀏覽器','Stored in this browser only')}</>}</p>
      <form className="bos-pilot-feedback-form" onSubmit={event => void submitFeedback(event)}>
        <label>{t('任務','Task')}
          <select aria-label={t('意見任務','Feedback task')} value={task} onChange={event => {
            setManualTask(true); setTask(event.target.value as PilotFeedbackTask)
          }}>
            {(Object.keys(feedbackTaskLabels) as PilotFeedbackTask[]).map(key =>
              <option key={key} value={key}>{zh ? feedbackTaskLabels[key].zh : feedbackTaskLabels[key].en}</option>)}
          </select>
        </label>
        {manualTask && <button type="button" className="g-link bos-pilot-reset-task"
          onClick={() => setManualTask(false)}>{t('用目前對話建議','Use current chat suggestion')}</button>}
        <label>{t('信心程度（1 低，5 高）','Confidence (1 low, 5 high)')}
          <select aria-label={t('信心程度','Confidence')} value={confidence}
            onChange={event => setConfidence(Number(event.target.value))}>
            {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="bos-pilot-wide">{t('遇到咩困難或建議（可選）','Friction or suggestion (optional)')}
          <textarea aria-label={t('困難或建議','Friction or suggestion')} rows={2} maxLength={1000}
            value={friction} placeholder={t('例如：邊一步唔清楚，或者想加咩提示。請勿輸入買家私隱或文件原文。',
              'e.g. which step was unclear or what hint would help. Do not include buyer secrets or document text.')}
            onChange={event => setFriction(event.target.value)}/>
        </label>
        <button type="submit" className="g-primary" disabled={busy}>
          {busy ? t('儲存中…','Saving…') : t('儲存試用意見','Save pilot feedback')}
        </button>
      </form>
      {status === 'saved' && <p role="status" className="bos-pilot-saved"><Check size={14} aria-hidden />{t('已儲存試用意見，謝謝。',
        'Pilot feedback saved. Thank you.')}</p>}
      {status === 'failed' && <p role="alert" className="g-plan-error">{t('未能儲存意見，請再試。',
        'Could not save feedback. Try again.')}</p>}
      {loaded && ownFeedback.length > 0 && <details className="bos-pilot-own-feedback">
        <summary>{t('你已提交','You have submitted')} {ownFeedback.length} {t('項意見','feedback entries')}</summary>
        <ul className="bos-pilot-list">{ownFeedback.slice(0, 5).map(item => <li key={item.id}>
          <span>{zh ? feedbackTaskLabels[item.task].zh : feedbackTaskLabels[item.task].en} · {item.confidence}/5
            {item.friction ? ` · ${item.friction}` : ''}</span>
          <small>{item.threadId === thread.id ? `${t('呢個對話','This chat')} · ` : ''}{formatTime(item.createdAt, zh)}</small>
        </li>)}</ul>
      </details>}
      {s.workspaceId && s.workspaceRole === 'owner' && teamSummary && <details className="bos-pilot-team-feedback" data-team-feedback>
        <summary>{t('團隊意見摘要','Team feedback summary')}</summary>
        {teamSummary.tasks.length ? <ul className="bos-pilot-list">{teamSummary.tasks.map(item => <li key={item.task}>
          <span>{zh ? feedbackTaskLabels[item.task].zh : feedbackTaskLabels[item.task].en} · {item.responses} {t('個回應','responses')}</span>
          <small>{t('平均信心','Average confidence')} {item.averageConfidence}/5</small>
        </li>)}</ul> : <p className="bos-pilot-empty">{t('暫未有意見回應。','No feedback responses yet.')}</p>}
        {teamSummary.comments.length > 0 && <ul className="bos-pilot-comments">{teamSummary.comments.slice(0, 20).map(item => <li key={item.id}>
          <small>{item.actorName} · {zh ? feedbackTaskLabels[item.task].zh : feedbackTaskLabels[item.task].en} · {item.confidence}/5</small>
          <p>{item.friction}</p>
        </li>)}</ul>}
        <button type="button" className="g-link" onClick={() => downloadJson({
          format: 'studio-pilot-feedback-v1', exportedAt: new Date().toISOString(), workspace: s.workspaceName,
          ...teamSummary,
        }, 'studio-pilot-feedback.json')}><Download size={14} aria-hidden />{t('匯出意見 JSON','Export feedback JSON')}</button>
      </details>}
    </section>

    <p className="bos-pilot-privacy"><ShieldCheck size={15} aria-hidden />{t('本機活動同個人意見只會儲存喺呢個瀏覽器；團隊意見摘要只供工作區擁有人檢視。冇任何買家電郵或訊息內容會 upload 到外部分析工具。',
      'Local activity and personal feedback stay in this browser. Team summaries are visible only to workspace owners. No buyer email or message content is uploaded to external analytics.')}</p>
  </section>
}
