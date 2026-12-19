'use client'

import { useEffect, useState } from 'react'
import { ArrowRight, ListChecks } from 'lucide-react'
import type { Studio } from './use-studio'
import { singaporeDate } from './followup'
import { useActionConfirmation } from './action-confirmation'
import {
  adviceActionText, adviceClarifyText, adviceDetailText, adviceEmptyText, adviceOpenTodayLabel, adviceOriginLabel,
  adviceReadOnlyLabel, adviceReasonText, adviceSuggestedLabel, adviceTitle, isLocalSalesPlan, resolveSalesAdvice,
  type SalesAdviceItem,
} from './sales-recommendation'
import './sales-advice.css'

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

function formatDate(value: string, lang: 'en' | 'zh') {
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-HK' : 'en-GB',
    { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(parsed)
}

export function SalesAdvice({s}:{s:Studio}){
  const zh=s.lang==='zh'
  const t=(zhText:string,enText:string)=>zh?zhText:enText
  const [selected,setSelected]=useState<string>()
  const [preview,setPreview]=useState(false)
  const [scheduleMode,setScheduleMode]=useState(false)
  const [date,setDate]=useState('')
  const [handled,setHandled]=useState<string[]>([])
  const confirmation=useActionConfirmation()
  const local=isLocalSalesPlan(s.thread.plan)
  const role=s.workspaceRole??'owner'
  const question=s.thread.log.findLast(line=>line.by==='user')?.text??''
  const turnMarker=`${s.thread.log.length}:${question}`
  const resolve=(studio:Studio)=>resolveSalesAdvice({text:question,buyers:studio.all,cockpit:studio.cockpit,
    today:singaporeDate(),role:studio.workspaceRole??'owner',actorId:studio.actorId})
  const result=local?resolve(s):undefined
  const selectedItem=result?.kind==='items'?result.items.find(item=>item.key===selected):undefined
  useEffect(()=>{
    if(selected&&!selectedItem){setSelected(undefined);setPreview(false);setScheduleMode(false);confirmation.clear()}
  },[selected,selectedItem])
  useEffect(()=>{
    setSelected(undefined);setPreview(false);setScheduleMode(false);setDate('');confirmation.clear()
    setHandled([])
  },[turnMarker])
  if(!local||!result)return null
  const title=adviceTitle(result,s.lang)
  const canConfirm=Boolean(s.canWrite&&!s.isTemp&&s.room.enabled&&role!=='viewer'&&result.kind==='items')
  const openToday=canConfirm&&result.kind==='items'
  const state=result.kind==='items'?result.mode:result.reason
  const onlyWaiting=result.kind==='items'&&result.mode==='later'&&result.intent==='buyer_next'
  const shownItems=result.kind==='items'?(s.simple?result.items.filter(item=>!handled.includes(item.key)).slice(0,1):result.items):[]
  const remaining=result.kind==='items'?result.items.filter(item=>!handled.includes(item.key)).length:0
  const markHandled=(key:string)=>setHandled(current=>current.includes(key)?current:[...current,key])
  function choose(item:SalesAdviceItem){
    if(!canConfirm||item.action==='wait')return
    confirmation.clear()
    setSelected(item.key)
    setPreview(true)
    setScheduleMode(item.action==='schedule_followup')
    setDate(item.action==='schedule_followup'?(item.dueDate??''):'')
  }
  function cancel(){setPreview(false);setSelected(undefined);setScheduleMode(false);setDate('');confirmation.clear()}
  function resetSelection(){
    setPreview(false);setSelected(undefined);setScheduleMode(false);setDate('')
  }
  function stillCurrent(item:SalesAdviceItem){
    const now=resolve(s)
    const fresh=now?.kind==='items'?now.items.find(candidate=>candidate.key===item.key):undefined
    return Boolean(fresh&&fresh.action===item.action&&fresh.reason===item.reason
      &&fresh.dueDate===item.dueDate&&fresh.buyerId===item.buyerId)
  }
  function prepareConfirmation(item:SalesAdviceItem){
    const done=item.kind==='reply'?confirmation.perform(()=>{
        s.openReplyThread(item.threadId!)
        return t('已開啟回覆核對。','Reply review opened.')
      },()=>stillCurrent(item)):confirmation.perform(()=>{
      s.openFollowup(item.dealId!)
      return t('已把跟進指示放入輸入框，尚未起草或寄出。',
        'Follow-up instruction placed in the composer. No draft has been sent.')
    },()=>stillCurrent(item))
    if(done)resetSelection()
    if(done)markHandled(item.key)
    return done
  }
  function scheduleConfirmation(item:SalesAdviceItem){
    const done=confirmation.perform(()=>{
      if(!validDate(date))return undefined
      if(!s.scheduleFollowup(item.dealId!,date))return undefined
      return t(`已安排跟進：${formatDate(date,s.lang)}`, `Follow-up scheduled: ${formatDate(date,s.lang)}`)
    },()=>stillCurrent(item)&&validDate(date))
    if(done)resetSelection()
    if(done)markHandled(item.key)
    return done
  }
  return <section className="sa-card" role="region" aria-label={title} data-sales-advice
    data-advice-kind={result.kind} data-advice-intent={result.kind==='items'?result.intent:'clarify'}
    data-advice-state={state} data-advice-mode="local" data-model-call="no" data-advice-confirmable={canConfirm?'yes':'no'}>
    <header className="sa-head">
      <span className="sa-origin"><ListChecks size={14} aria-hidden />{adviceOriginLabel(s.lang)}</span>
      <h2>{title}</h2>
    </header>
    {result.kind==='items'&&result.items.length>1&&<p className="sa-more" data-advice-focus-progress>
      {s.simple?t(`一次專注一項 · 仲有 ${remaining} 項`,`One focus at a time · ${remaining} remaining`)
        :t(`一次過顯示 ${result.items.length} 項，可逐項確認。`,`Showing ${result.items.length} items. Confirm each separately.`)}
    </p>}
    {confirmation.receipt&&<p className="sa-receipt" role="status" data-advice-receipt>{confirmation.receipt}</p>}
    {confirmation.error&&<p className="sa-confirm-error" role="alert" data-advice-error={confirmation.error}>
      {confirmation.error==='stale'
        ?t('呢項工作喺你確認前已經更新。冇任何改動，請重新揀選。','This work item changed before confirmation. Nothing was applied; choose again.')
        :t('未能完成。冇任何改動。','Could not complete this action. Nothing was applied.')}
    </p>}
    {result.kind==='items'?<>
      {onlyWaiting&&<p className="sa-empty">{t('而家毋須行動，已安排之後跟進。','Nothing needs action now. Follow-up is scheduled for later.')}</p>}
      {result.items.length>0&&shownItems.length>0&&<ol className="sa-list" data-advice-focus={s.simple?'one':'all'}>
        {shownItems.map(item=>{
          const detail=adviceDetailText(item,s.lang)
          const chosen=preview&&selected===item.key
          return <li key={item.key} data-sales-advice-item={item.key} data-advice-buyer={item.buyerId}
            data-advice-action={item.action} data-advice-reason={item.reason} data-advice-selected={chosen?'yes':'no'}>
            <div className="sa-item-head">
              <h3>{item.buyerName}{item.dealName?` · ${item.dealName}`:''}</h3>
              <span className="sa-reason">{adviceReasonText(item,s.lang)}</span>
            </div>
            {detail&&<p className="sa-detail">{detail}</p>}
            <div className="sa-item-foot">
              <div className="sa-hint"><span>{adviceSuggestedLabel(s.lang)}</span><b>{adviceActionText(item.action,s.lang)}</b>
                <ArrowRight size={13} aria-hidden /></div>
              {canConfirm&&item.action!=='wait'&&!chosen&&<button type="button" className="g-btn sa-choose"
                data-sales-advice-select onClick={()=>choose(item)}>{t('選取','Choose')}</button>}
              {chosen&&<span className="sa-chosen">{t('已選取','Selected')}</span>}
            </div>
          </li>
        })}
      </ol>}
      {result.items.length>0&&!shownItems.length&&<p className="sa-empty" data-advice-batch-done>{t('已完成本輪項目。可以打開 Today 查看其他工作。','This round is complete. Open Today for other work.')}</p>}
      {!result.items.length&&<p className="sa-empty" data-advice-empty>{adviceEmptyText(result,s.lang)}</p>}
      {result.total>result.items.length&&<p className="sa-more">{t(
        `顯示 ${result.total} 項中前 ${result.items.length} 項。`,`Showing top ${result.items.length} of ${result.total}.`,
      )}</p>}
    </>:<div className="sa-clarify" data-advice-clarify={result.reason}>
      <p>{adviceClarifyText(result,s.lang)}</p>
      {!!result.names?.length&&<ul>{result.names.map(name=><li key={name}>{name}</li>)}</ul>}
    </div>}
    {preview&&selectedItem&&<section className="sa-confirm" data-advice-confirm data-confirm-key={selectedItem.key}
      data-confirm-action={selectedItem.kind==='reply'?'review_reply':scheduleMode?'schedule_followup':'prepare_followup'}
      aria-label={t('確認行動','Confirm action')}>
      <h3>{t('確認下一步','Confirm next step')}</h3>
      <p><b>{selectedItem.buyerName}{selectedItem.dealName?` · ${selectedItem.dealName}`:''}</b></p>
      <small>{selectedItem.kind==='reply'
        ?t('只會開啟現有買家回覆核對，未確認任何要求。','Opens the existing buyer reply review. No buyer request is confirmed yet.')
        :scheduleMode
          ?t('只會更改呢個商機嘅跟進日期，唔會寄出電郵。','Only this opportunity’s follow-up date will change. No email is sent.')
          :t('只會把現有跟進指示放入輸入框，唔會自動起草、儲存或寄出。','Places an instruction in the composer. Nothing is drafted, saved or sent automatically.')}</small>
      {selectedItem.kind==='reply'?<div className="sa-confirm-actions">
          <button type="button" className="g-primary" data-advice-confirm-action disabled={confirmation.busy}
            onClick={()=>prepareConfirmation(selectedItem)}>{t('確認開啟核對','Open reply review')}</button>
          <button type="button" className="g-btn" data-advice-cancel onClick={cancel}>{t('取消','Cancel')}</button>
        </div>:<>
          {selectedItem.action==='prepare_followup'&&!scheduleMode&&<div className="sa-confirm-actions">
            <button type="button" className="g-primary" data-advice-confirm-action disabled={confirmation.busy}
              onClick={()=>prepareConfirmation(selectedItem)}>{t('確認準備跟進','Prepare follow-up')}</button>
            <button type="button" className="g-btn" data-advice-schedule-toggle onClick={()=>{setScheduleMode(true);confirmation.clear()}}>
              {t('改為安排日期','Schedule a date instead')}</button>
            <button type="button" className="g-link" data-advice-cancel onClick={cancel}>{t('取消','Cancel')}</button>
          </div>}
          {(scheduleMode||selectedItem.action==='schedule_followup')&&<div className="sa-confirm-actions">
            <label>{t('跟進日期','Follow-up date')}
              <input type="date" value={date} data-advice-date required onChange={event=>{setDate(event.target.value);confirmation.clear()}}/>
            </label>
            <button type="button" className="g-primary" data-advice-confirm-action disabled={confirmation.busy||!validDate(date)}
              onClick={()=>scheduleConfirmation(selectedItem)}>{t('確認安排日期','Confirm date')}</button>
            {selectedItem.action==='prepare_followup'&&<button type="button" className="g-btn" data-advice-prepare-toggle
              onClick={()=>{setScheduleMode(false);setDate('');confirmation.clear()}}>{t('返回準備跟進','Back to prepare follow-up')}</button>}
            <button type="button" className="g-link" data-advice-cancel onClick={cancel}>{t('取消','Cancel')}</button>
          </div>}
        </>}
      {selectedItem.action==='prepare_followup'&&scheduleMode&&date&&validDate(date)&&<small>{t(
        `安排後會顯示：${formatDate(date,s.lang)}`,`After confirmation the follow-up date will be ${formatDate(date,s.lang)}.`,
      )}</small>}
    </section>}
    <footer className="sa-foot">
      <small>{confirmation.receipt
        ?t('已儲存你確認嘅行動','Confirmed action saved')
        :adviceReadOnlyLabel(s.lang)}</small>
      {openToday&&<button type="button" className="g-btn" data-sales-advice-open-today onClick={()=>s.setPanel('today')}>
        {adviceOpenTodayLabel(s.lang)}<ArrowRight size={14} aria-hidden /></button>}
    </footer>
  </section>
}
