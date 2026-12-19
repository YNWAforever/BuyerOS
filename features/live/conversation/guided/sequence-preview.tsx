'use client'

import {CalendarDays} from 'lucide-react'
import type {Studio} from './use-studio'
import type {Opportunity} from './opportunities'
import {resolvePlaybook, stageLabelFor} from './opportunities'
import {sequencePreview} from './followup'
import './sequence-preview.css'

function displayDate(value: string, lang: 'en' | 'zh') {
  if (!value) return ''
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-HK' : 'en-GB',
    {day: 'numeric', month: 'short', timeZone: 'UTC'}).format(new Date(value + 'T00:00:00Z'))
}

export function SequencePreview({s, deal, compact = false}: {s: Studio; deal: Opportunity; compact?: boolean}) {
  const {t, lang} = s
  const preview = sequencePreview(s.room, deal, lang)
  const playbook = resolvePlaybook(s.room, deal)
  const statusText = {
    done: t('已完成','Done'), next: t('下一步','Next'), upcoming: t('稍後','Upcoming'), stopped: t('已停止','Stopped'),
  }
  return <details className={'sp-preview' + (compact ? ' sp-compact' : '')} data-sequence-preview
    data-playbook-version={preview.version ?? ''} data-sequence-state={preview.state.reason ?? (preview.state.active ? 'active' : '')}>
    <summary><CalendarDays size={15}/>{t('四步節奏預覽','Sequence preview')}
      {preview.name ? ' · ' + preview.name : ''}{preview.version ? ` · v${preview.version}` : ''}
      {preview.stageLabel ? ' · ' + preview.stageLabel : ''}</summary>
    <p className="sp-stops">{t('停止：買家回覆 · 停止聯絡 · 成交／失敗 · 四步完成',
      'Stops on reply · opt-out · won/lost · four touches')}
      {preview.stops.stages.length ? ' · ' + preview.stops.stages.map(stage =>
        stageLabelFor(stage, lang, playbook)).join(' · ') : ''}</p>
    <ol>{preview.steps.map(step => <li key={step.step} data-step={step.step} data-step-status={step.status}>
      <div><b>{t('第 ','Step ')}{step.step}{t(' 步','')} · +{step.afterDays}d</b>
        <span>{displayDate(step.date, lang)}</span></div>
      <small>{statusText[step.status]}{step.stageAdjusted
        ? ' · ' + t('階段','Stage') + ': ' + stageLabelFor(step.stageAdjusted, lang, playbook) : ''}</small>
      <p>{step.goal[lang]}</p>
      <p>{step.question[lang]}</p>
    </li>)}</ol>
    <small className="sp-note">{t('只作模擬預覽；唔會寄出或自動安排電郵。',
      'Simulation preview only. No email is sent or scheduled.')}</small>
  </details>
}
