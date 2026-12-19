'use client'

import {useState} from 'react'
import {ArrowRight, CalendarDays, Mail, MessageSquare} from 'lucide-react'
import type {Studio} from './use-studio'
import {focusableSalesItems, salesFocus, singaporeDate, type FollowupItem, type SalesFocusAction} from './followup'
import './sales-focus.css'

export function SalesFocus({s}:{s:Studio}){
  const {t}=s
  const [selected,setSelected]=useState<string|undefined>()
  if(s.isTemp||!s.room.enabled||s.workspaceRole==='viewer')return null
  const today=singaporeDate()
  const role=s.workspaceRole??'owner'
  const {item,action,mode,reason,counts}=salesFocus(s.cockpit,today,s.actorId,{role,selected})
  const actionLabel:Record<SalesFocusAction,string>={
    review_reply:t('核對回覆','Review reply'),
    prepare_followup:t('準備跟進','Prepare follow-up'),
    schedule_followup:reason==='stalled'?t('準備跟進','Prepare follow-up'):t('安排日期','Schedule follow-up'),
  }
  const why=reason==='reply'?t('買家回覆待核對','Buyer reply needs review'):reason==='overdue'?t('已逾期','Overdue'):
    reason==='today'?t('今日到期','Due today'):reason==='stalled'?t('停滯 14 日','Quiet 14 days'):
    reason==='unscheduled'?t('未有跟進日期','No follow-up date'):t('之後到期','Scheduled later')
  const perform=(entry:FollowupItem)=>{
    if(action==='review_reply'){if(entry.threadId)s.openReplyThread(entry.threadId);return}
    if(action==='prepare_followup'){if(entry.dealId)s.openFollowup(entry.dealId);return}
    const selector=`[data-sales-task="${entry.dealId??''}"]`
    const target=document.querySelector(selector) as HTMLElement|null
    target?.scrollIntoView({behavior:'smooth',block:'center'})
    target?.querySelector<HTMLInputElement>('input[type="date"]')?.focus()
  }
  if(mode!=='act'){
    return <section className="sf-card sf-clear" data-sales-focus data-focus-mode={mode} aria-label={t('下一個最佳行動','Next best action')}>
      <CalendarDays size={17} aria-hidden />
      <div><h3>{mode==='later'?t('而家冇到期工作','Nothing due now'):t('而家清空咗','You’re clear for now')}</h3>
        <p>{mode==='later'?t(`之後有 ${counts.waiting} 項已安排工作。`,`You have ${counts.waiting} scheduled item${counts.waiting===1?'':'s'} for later.`):
          t('冇待處理回覆、到期或停滯商機。','No replies, due follow-ups or quiet opportunities need you now.')}</p></div>
    </section>
  }
  if(!item||!action)return null
  const items=focusableSalesItems(s.cockpit,today,s.actorId,{role})
  const index=Math.max(0,items.findIndex(entry=>entry.key===item.key))
  const next=items.length>1?items[(index+1)%items.length]:undefined
  return <section className="sf-card" data-sales-focus data-focus-mode="act" data-focus-action={action}
    data-focus-key={item.key} data-focus-reason={reason} data-focus-buyer={item.buyerName}
    data-focus-due={item.dueDate??''} aria-label={t('下一個最佳行動','Next best action')}>
    <div className="sf-head">
      <span className="sf-kicker">{t('下一個最佳行動','Next best action')}</span>
      <span className="sf-ready">{t(`${counts.ready} 項可而家處理`,`${counts.ready} ready now`)}</span>
    </div>
    <div className="sf-main">
      {item.kind==='reply'?<MessageSquare size={19} aria-hidden />:<Mail size={19} aria-hidden />}
      <div><h3>{item.buyerName}{item.dealName?` · ${item.dealName}`:''}</h3>
        <p><b>{why}</b>{item.kind==='reply'?` · ${item.evidence}`:item.action?` · ${item.action}`:''}</p>
        {action==='schedule_followup'&&reason==='stalled'&&<small>{t('先了解買家近況，再決定下一步。','Check in with the buyer before choosing a date.')}</small>}
      </div>
    </div>
    <div className="sf-actions">
      <button type="button" className="g-primary" data-sales-focus-action onClick={()=>perform(item)}>
        {actionLabel[action]}<ArrowRight size={14} aria-hidden />
      </button>
      {next&&<button type="button" className="g-link" data-sales-focus-next onClick={()=>setSelected(next.key)}>
        {t('下一項','Next task')}
      </button>}
      <button type="button" className="g-link" data-sales-focus-all onClick={()=>{
        const list=document.querySelector('[data-sales-worklist]') as HTMLElement|null
        list?.scrollIntoView({behavior:'smooth',block:'start'})
        list?.focus()
      }}>{t('睇全部','See all work')}</button>
    </div>
    <small className="sf-counts">{t(`${counts.ready} 項可處理 · ${counts.waiting} 項已排期`,`${counts.ready} ready · ${counts.waiting} scheduled later`)}</small>
  </section>
}
