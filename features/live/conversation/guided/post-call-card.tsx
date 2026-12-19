'use client'

import {useState} from 'react'
import {Check} from 'lucide-react'
import type {Studio} from './use-studio'
import {applyPostCall, markPostCall, postCallDecision, postCallOutcomes, resolvePostCall, type PostCallKind, type PostCallProposal} from './post-call'
import {currentUpdate, scopedDeals} from './opportunities'
import {useActionConfirmation} from './action-confirmation'
import './post-call.css'

function Row({s,proposal,dealId}:{s:Studio;proposal:PostCallProposal;dealId?:string}){
  const {t,lang,room,thread}=s
  const buyer=s.all.find(item=>item.id===thread.plan?.buyerId)
  const deal=(buyer?scopedDeals(room,buyer):[]).find(item=>item.id===dealId)
  const initial=proposal.id==='draft'?proposal.body??proposal.editable:proposal.editable
  const [value,setValue]=useState(initial)
  const [subject,setSubject]=useState(proposal.subject??'')
  const confirmation=useActionConfirmation()
  const state=postCallDecision(thread.changes,proposal.id)
  if(!buyer)return null
  if(state)return <li data-post-call-proposal={proposal.id} data-post-call-state={state}>
    <p><Check size={15} aria-hidden/> {state==='skipped'?t('已略過','Skipped'):state==='edited'?t('已修改並確認','Edited and confirmed'):t('已確認','Confirmed')} · {proposal.label}</p>
  </li>
  const confirm=()=>confirmation.perform(()=>{
    const edited=value.trim()!==initial.trim()||(proposal.id==='draft'&&subject.trim()!==(proposal.subject??''))
    const nextRoom=applyPostCall(room,buyer,deal,proposal,value,lang,proposal.id==='draft'?subject:undefined)
    s.update({...thread,changes:markPostCall(thread.changes,proposal.id,edited?'edited':'accepted')},nextRoom)
    return t('已儲存，不會寄出。','Saved. Nothing was sent.')
  },()=>Boolean(value.trim()))
  const skip=()=>s.update({...thread,changes:markPostCall(thread.changes,proposal.id,'skipped')})
  return <li className="pc-proposal" data-post-call-proposal={proposal.id}>
    <b>{proposal.label}</b>
    {proposal.id==='followup'?<label>{t('跟進日期','Follow-up date')}
      <input type="date" value={value} onChange={event=>setValue(event.target.value)}/>
    </label>:proposal.id==='draft'?<>
      <label>{t('主旨','Subject')}<input value={subject} maxLength={500} onChange={event=>setSubject(event.target.value)}/></label>
      <label>{t('內文','Body')}<textarea rows={7} maxLength={8000} value={value} onChange={event=>setValue(event.target.value)}/></label>
    </>:<label>{proposal.id==='memory'?t('記憶內容（可修改）','Memory wording (editable)'):t('商機備註（可修改）','Opportunity note (editable)')}
      <textarea rows={3} maxLength={1800} value={value} onChange={event=>setValue(event.target.value)}/></label>}
    <small>{t('確認先儲存；唔會寄出任何電郵。','Saved only after confirmation. No email is sent.')}</small>
    <div className="g-flex">
      <button type="button" className="g-btn" disabled={confirmation.busy||!value.trim()} data-post-call-confirm onClick={confirm}>
        <Check size={15} aria-hidden/>{t('確認','Confirm')} · {proposal.label}
      </button>
      <button type="button" className="g-btn" data-post-call-skip onClick={skip}>{t('略過','Skip')}</button>
    </div>
    {confirmation.receipt&&<small role="status">{confirmation.receipt}</small>}
    {confirmation.error&&<small role="alert">{t('未能儲存，請檢查資料或重新載入。','Could not save. Check the details or reload.')}</small>}
  </li>
}

export function PostCallCard({s}:{s:Studio}){
  const {thread,t}=s
  const notes=thread.log.findLast(line=>line.by==='user')?.text??''
  const result=resolvePostCall({text:notes,buyers:s.all,room:s.room,lang:s.lang,temporary:s.isTemp,role:s.workspaceRole})
  if(!result)return null
  const outcomes=postCallOutcomes(thread.changes)
  if(result.kind==='clarify')return <section className="pc-card" data-post-call="clarify">{result.text}</section>
  const buyer=s.all.find(item=>item.id===result.buyer.id)
  if(!buyer)return <section className="pc-card" data-post-call="unavailable">{t('買家資料已更新，請重新整理。','Buyer details changed. Start the debrief again.')}</section>
  const deal=result.dealId?scopedDeals(s.room,buyer).find(item=>item.id===result.dealId):undefined
  return <section className="pc-card" data-post-call="call" data-debrief-buyer={buyer.name} data-debrief-stopped={result.stopped?'true':'false'}>
    <header><small>{s.brand.name} · {t('會後整理','Post-call debrief')}</small><h2>{buyer.name}</h2></header>
    {result.stopped?<p role="alert">{t('買家要求停止聯絡，或者你記錄咗停止聯絡。已收起所有更新同草稿建議。','This records a stop request. No updates, follow-up or draft are proposed.')}</p>:
      result.proposals.length?<>
        <p>{t('逐項確認先會儲存；所有草稿只留喺私人工作區。','Confirm each suggestion separately. Drafts stay private and nothing is sent.')}</p>
        <ul>{result.proposals.map(proposal=><Row key={proposal.id} s={s} proposal={proposal} dealId={result.dealId}/>)}</ul>
      </>:<p>{t('筆記未有足夠資料提出更新。可以再寫明買家偏好、下一步或跟進時間。','The notes do not contain enough detail for a suggestion. Add a buyer preference, next step or timing.')}</p>}
    {(outcomes.accepted+outcomes.edited+outcomes.skipped)>0&&<footer data-post-call-outcomes>
      {t('今次會後整理','This debrief')} · {t('已確認','confirmed')} {outcomes.accepted} · {t('修改後確認','edited')} {outcomes.edited} · {t('已略過','skipped')} {outcomes.skipped}
    </footer>}
  </section>
}
