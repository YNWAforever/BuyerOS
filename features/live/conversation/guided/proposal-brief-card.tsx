'use client'

import {useState} from 'react'
import {Check, FileText} from 'lucide-react'
import type {Studio} from './use-studio'
import {addWorkingDays,latestFollowup,singaporeDate} from './followup'
import {currentUpdate,scopedDeals} from './opportunities'
import {
  buildProposalRecord,markProposalBrief,nextProposalBriefVersion,proposalFollowUpWording,resolveProposalBrief,
  savedProposalBriefId,proposalChanges,type ProposalBriefRecord,
} from './proposal-brief'
import './proposal-brief.css'

function validDate(value:string){
  return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value
}

export function ProposalBriefCard({s}:{s:Studio}){
  const {t,lang,room,thread}=s
  const savedId=savedProposalBriefId(thread.changes)
  const saved=room.proposalBriefs?.find(item=>item.id===savedId)
  const query=thread.log.findLast(line=>line.by==='user')?.text??''
  const result=saved?undefined:resolveProposalBrief({text:query,buyers:s.all,room,lang,today:singaporeDate(),actorId:s.actorId,
    temporary:s.isTemp,role:s.workspaceRole,context:{buyerId:thread.activeId}})
  const initial=saved??(result?.kind==='brief'?result.draft:undefined)
  const [title,setTitle]=useState(initial?.title??'')
  const [summary,setSummary]=useState(initial?.summary??'')
  const [scope,setScope]=useState(initial?.scope??'')
  const [assumptions,setAssumptions]=useState(initial?.assumptions??'')
  const [openQuestions,setOpenQuestions]=useState(initial?.openQuestions??'')
  const [nextStep,setNextStep]=useState(initial?.nextStep??'')
  const [savedError,setSavedError]=useState(false)
  const [date,setDate]=useState(addWorkingDays(singaporeDate(),3))
  const [scheduled,setScheduled]=useState<string|undefined>()
  const [updating,setUpdating]=useState(false)
  if(!initial)return <section className="prob-card" data-proposal-brief="clarify">
    <p>{result?.kind==='clarify'?result.text:t('目前未能準備提案摘要，請重新提出要求。','The proposal brief could not be prepared. Try the request again.')}</p>
  </section>
  const buyer=s.all.find(item=>item.id===initial.buyerId)
  if(!buyer)return <section className="prob-card" data-proposal-brief="clarify">{t('買家資料已更新，請重新準備摘要。','Buyer details changed. Prepare the brief again.')}</section>
  const changes=saved&&!updating?proposalChanges(room,buyer,saved,lang):undefined
  const deal=(saved?scopedDeals(room,buyer).find(item=>item.id===saved.dealId):result?.kind==='brief'?scopedDeals(room,buyer).find(item=>item.id===result.dealId):undefined)
  const update=deal?currentUpdate(deal):undefined
  const existingSchedule=deal&&update?latestFollowup(room,deal.id,update.id):undefined
  const scheduledDate=scheduled??(existingSchedule?.status==='open'?existingSchedule.dueDate:undefined)
  const wording=saved?proposalFollowUpWording(saved,buyer.name,lang,scheduledDate):''
  const save=()=>{
    if(!initial.title||!title.trim()||!summary.trim()||!scope.trim()||!assumptions.trim()||!openQuestions.trim()||!nextStep.trim()){setSavedError(true);return}
    try{
      const version=nextProposalBriefVersion(room,initial.buyerId,initial.dealId??'')
      const record=buildProposalRecord({...initial,title:title.trim(),summary:summary.trim(),scope:scope.trim(),
        assumptions:assumptions.trim(),openQuestions:openQuestions.trim(),nextStep:nextStep.trim()},s.actorId,version)
      s.update({...thread,changes:markProposalBrief(thread.changes,record.id)},
        {...room,proposalBriefs:[record,...(room.proposalBriefs??[])]})
      setUpdating(false)
    }catch{setSavedError(true)}
  }
  const editable=(
    <div className="prob-fields">
      <label>{t('摘要標題','Brief title')}<input data-proposal-field="title" value={title} maxLength={240} onChange={event=>setTitle(event.target.value)}/></label>
      <label>{t('摘要','Summary')}<textarea data-proposal-field="summary" rows={3} maxLength={2000} value={summary} onChange={event=>setSummary(event.target.value)}/></label>
      <label>{t('已確認需要同範圍','Confirmed needs and scope')}<textarea data-proposal-confirmed data-proposal-field="scope" rows={5} maxLength={4000} value={scope} onChange={event=>setScope(event.target.value)}/></label>
      <label>{t('建議假設同界線','Suggested assumptions and boundaries')}<textarea data-proposal-assumptions data-proposal-field="assumptions" rows={4} maxLength={3000} value={assumptions} onChange={event=>setAssumptions(event.target.value)}/></label>
      <label>{t('未確認事項','Open questions')}<textarea data-proposal-open data-proposal-field="openQuestions" rows={4} maxLength={3000} value={openQuestions} onChange={event=>setOpenQuestions(event.target.value)}/></label>
      <label>{t('下一步','Next step')}<textarea data-proposal-field="nextStep" rows={2} maxLength={240} value={nextStep} onChange={event=>setNextStep(event.target.value)}/></label>
    </div>
  )
  const displaySaved=saved&&!updating?saved:undefined
  const versions=saved?(room.proposalBriefs??[]).filter(item=>item.buyerId===saved.buyerId&&item.dealId===saved.dealId).sort((a,b)=>b.version-a.version):[]
  return <section className="prob-card" aria-label={t('提案摘要','Proposal brief')} data-proposal-brief={displaySaved?'saved':'draft'} data-proposal-updating={updating?'true':'false'} data-proposal-buyer={buyer.name}>
    <header><small>{room.brand.name} · {t('提案／報價摘要','Proposal / quote brief')}</small><h2>{initial.title}</h2><span>{buyer.name}{deal?` · ${deal.name}`:''}</span></header>
    <p className="prob-guard">{t('只整理已確認紀錄；假設同未確認事項會分開標明。未確認前唔會儲存或寄出。','Built only from confirmed records. Assumptions and open questions stay separate. Nothing is saved or sent until you confirm.')}</p>
    {displaySaved?<>
      <div className="prob-saved" role="status" data-proposal-saved>
        <Check size={15} aria-hidden/>{t(`已儲存私人摘要 v${displaySaved.version}，不會寄出。`,`Private brief v${displaySaved.version} saved. Nothing was sent.`)}
      </div>
      {versions.length>1&&<small data-proposal-versions>{t('已保留版本','Saved versions')} · {versions.map(item=>`v${item.version}`).join(' · ')}</small>}
      {changes?.hasChanges&&<section className="prob-changes" data-proposal-changes>
        <h3>{t(`自 v${displaySaved.version} 後有 ${changes.items.length} 項變化`,`${changes.items.length} changes since v${displaySaved.version}`)}</h3>
        <ul>{changes.items.map(item=><li key={item.id} data-change-kind={item.kind}>
          <b>{item.label}</b>
          {item.before&&<small>{t('之前','Before')} · {item.before}</small>}
          <p>{item.after}</p>
        </li>)}</ul>
        <button type="button" className="g-btn" data-proposal-update onClick={()=>{
          const proposed=changes.proposed
          setSummary(proposed.summary);setScope(proposed.scope);setAssumptions(proposed.assumptions)
          setOpenQuestions(proposed.openQuestions);setNextStep(proposed.nextStep);setUpdating(true);setSavedError(false)
        }}>{t(`更新並儲存為 v${displaySaved.version+1}`,`Update and save as v${displaySaved.version+1}`)}</button>
      </section>}
      <div className="prob-readonly"><h3>{displaySaved.title}</h3><h4>{t('摘要','Summary')}</h4><p>{displaySaved.summary}</p>
        <h4>{t('已確認需要同範圍','Confirmed needs and scope')}</h4><p data-proposal-confirmed>{displaySaved.scope}</p>
        <h4>{t('建議假設同界線','Suggested assumptions and boundaries')}</h4><p>{displaySaved.assumptions}</p>
        <h4>{t('未確認事項','Open questions')}</h4><p>{displaySaved.openQuestions}</p>
        <h4>{t('下一步','Next step')}</h4><p>{displaySaved.nextStep}</p></div>
      {displaySaved.approvedReferences&&<details className="prob-refs" data-proposal-refs><summary>{t('已批准品牌依據','Approved brand references')}</summary><p>{displaySaved.approvedReferences}</p></details>}
      {deal&&update?<section className="prob-follow">
        <h3>{t('提案後跟進','After the brief')}</h3>
        <label>{t('下次跟進日期','Next follow-up date')}<input data-proposal-date type="date" value={date} onChange={event=>setDate(event.target.value)}/></label>
        <button type="button" className="g-btn" data-proposal-schedule disabled={!validDate(date)} onClick={()=>{if(s.scheduleFollowup(deal.id,date))setScheduled(date)}}>
          {t('確認安排跟進日期','Confirm follow-up date')}
        </button>
        {scheduledDate&&<p role="status" data-proposal-scheduled>{t(`已安排跟進：${scheduledDate}`,`Follow-up scheduled: ${scheduledDate}`)}</p>}
        <label>{t('有依據嘅跟進文字','Grounded follow-up wording')}<textarea data-proposal-wording rows={7} readOnly value={wording}/></label>
        <button type="button" className="g-link" data-proposal-use-wording disabled={!!thread.compose.trim()} onClick={()=>{
          s.update({...thread,compose:wording});s.composer.current?.focus()
        }}>{t('放入輸入框','Put in composer')}</button>
      </section>:<p className="prob-guard">{t('商機已更新或結束，暂时未能安排跟進。','The opportunity changed or closed, so follow-up scheduling is unavailable.')}</p>}
    </>:<>
      {saved&&updating&&<div className="prob-saved" data-proposal-updating-note>{t(`正在編輯 v${saved.version+1}；原本 v${saved.version} 會保留。`,`Editing v${saved.version+1}; the original v${saved.version} stays intact.`)}</div>}
      {editable}
      {initial.approvedReferences&&<details className="prob-refs" data-proposal-refs><summary>{t('已批准品牌依據','Approved brand references')}</summary><p>{initial.approvedReferences}</p></details>}
      {savedError&&<p role="alert">{t('未能儲存，請檢查所有欄位都有內容。','Could not save. Check that every field has content.')}</p>}
      <div className="g-flex">
      <button type="button" className="g-primary" data-proposal-save onClick={save}>
        <FileText size={15} aria-hidden/>{saved&&updating?t(`確認儲存為 v${saved.version+1}`,`Save as v${saved.version+1}`):t('確認儲存私人摘要','Save private brief')}
      </button>
      {saved&&updating&&<button type="button" className="g-btn" data-proposal-cancel-update onClick={()=>{
        setTitle(saved.title);setSummary(saved.summary);setScope(saved.scope);setAssumptions(saved.assumptions)
        setOpenQuestions(saved.openQuestions);setNextStep(saved.nextStep);setUpdating(false);setSavedError(false)
      }}>{t('取消更新','Cancel update')}</button>}
      </div>
    </>}
  </section>
}
