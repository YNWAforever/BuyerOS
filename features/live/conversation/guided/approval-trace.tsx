'use client'

import {useState} from 'react'
import {History, ShieldCheck} from 'lucide-react'
import type {ApprovalTrace,ApprovalTraceEvent,OpportunityApprovalTrace} from '../../../studio-pilot/contracts'
import type {Studio} from './use-studio'
import {outcomeReasonLabels} from './followup'
import {stages as stageLabels} from './opportunities'
import './approval-trace.css'

const ruleLabels:{[key:string]:{en:string;zh:string}} = {
  banned_phrase:{en:'Banned phrase',zh:'禁用字眼'},
  unconfirmed_claim:{en:'Unconfirmed claim',zh:'未確認聲明'},
  numeric_conflict:{en:'Numeric conflict',zh:'數值差異'},
  expired_source:{en:'Expired source',zh:'來源過期'},
  stale_source:{en:'Changed source',zh:'來源已變更'},
  source_missing:{en:'Missing source',zh:'來源已移除'},
}
const resultLabels:{[key:string]:{en:string;zh:string}} = {
  sent:{en:'Sent',zh:'已發出'},no_response:{en:'No response',zh:'未有回覆'},
  replied:{en:'Replied',zh:'有回覆'},sample_requested:{en:'Sample requested',zh:'要求樣辦'},
  quotation_requested:{en:'Quotation requested',zh:'要求報價'},won:{en:'Won',zh:'已成交'},lost:{en:'Lost',zh:'未能成交'},
}
const stateLabels:{[key:string]:{en:string;zh:string}} = {
  in_review:{en:'In review',zh:'審閱中'},changes_requested:{en:'Changes requested',zh:'要求修改'},
  approved:{en:'Approved',zh:'已批准'},draft:{en:'Draft',zh:'草稿'},
}
const changeLabels:{[key:string]:{en:string;zh:string}} = {
  draft:{en:'draft wording',zh:'草稿字句'},source:{en:'source evidence',zh:'來源依據'},
  context:{en:'chat context',zh:'對話或依據'},removed:{en:'removed chat',zh:'對話已移除'},
}

function when(value:string|null|undefined,lang:'en'|'zh'){
  if(!value)return ''
  const date=new Date(value.length===10?value+'T00:00:00Z':value)
  return Number.isNaN(date.getTime())?value:date.toLocaleString(lang==='zh'?'zh-HK':'en-GB',
    {day:'numeric',month:'short',hour:value.length>10?'2-digit':undefined,minute:value.length>10?'2-digit':undefined})
}

function ruleLabel(code:string,lang:'en'|'zh'){
  return ruleLabels[code]?.[lang]??code
}

function stageLabel(stage:string|null|undefined,lang:'en'|'zh'){
  if(!stage)return ''
  return stageLabels[stage as keyof typeof stageLabels]?.[lang]??stage
}

function eventText(s:Studio,event:ApprovalTraceEvent){
  const {t,lang}=s
  switch(event.kind){
    case 'review_state':
      return `${stateLabels[event.state??'']?.[lang]??event.state??t('審閱','Review')}${
        event.pendingSecondApproval?' · '+t('等候第二位簽核','awaiting second signature'):''}`
    case 'owner_acknowledgement':
      return `${t('擁有人覆寫確認','Owner override acknowledged')} · ${
        (event.issueCodes??[]).map(code=>ruleLabel(code,lang)).join(' · ')||String(event.issueCount??'')}`
    case 'acknowledgement_invalidated':
      return `${t('覆寫失效','Override invalidated')} · ${
        event.reason==='owner_access_changed'?t('擁有人權限已更改','owner authority changed'):
        event.reason==='content_changed'?t('內容已更改','content changed'):event.reason??''}${
        event.changes?.length?' · '+event.changes.map(change=>changeLabels[change]?.[lang]??change).join(', '):''}`
    case 'approval_revoked':
      return `${t('批准已撤回','Approval revoked')} · ${event.reason??''}`
    case 'approval':
      return `${t('已批准','Approved')} · ${t('審閱版本','Review version')} ${event.reviewVersion??''} · ${event.digest?.slice(0,12)??''}`
    case 'simulated_outreach':
      return `${t('已記錄模擬外聯（未寄出）','Simulated outreach recorded (not sent)')} · ${
        event.dealName??''}${event.touch?' · '+t('第 '+event.touch+' 次','step '+event.touch):''}`
    case 'buyer_reply':
      return `${t('收到買家回覆','Buyer reply captured')} · ${event.senderName??''}${event.subject?' · '+event.subject:''}`
    case 'outcome':
      return `${t('已記錄結果','Outcome logged')} · ${resultLabels[event.result??'']?.[lang]??event.result??''}${
        event.stage?' · '+stageLabel(event.stage,lang):''}${
        event.outcomeReason?' · '+outcomeReasonLabels[event.outcomeReason as keyof typeof outcomeReasonLabels]?.[lang]:''}`
    case 'meeting':
      return `${t('會議紀錄','Meeting captured')}${event.topics?.length?' · '+event.topics.join(' · '):''}`
    case 'opportunity_stage':
      return `${t('商機階段','Opportunity stage')} · ${event.dealName??''} · ${stageLabel(event.stage,lang)}`
  }
}

function TraceBody({s,trace}:{s:Studio;trace:ApprovalTrace}){
  const {t,lang}=s
  const approval=trace.approval
  if(!approval)return <p className="g-muted" data-trace-empty>{t('未有已記錄嘅批准版本。','No approval recorded yet.')}</p>
  return <div className="bos-trace-body" data-trace-approval data-trace-digest={approval.digest}>
    <header>
      <strong>{trace.threadTitle||t('已批准草稿','Approved draft')} · v{approval.subjectVersion??'?'}</strong>
      <span className="bos-trace-pill" data-trace-current={approval.currentlyValid}>
        {approval.currentlyValid?t('目前有效','Currently valid'):t('歷史紀錄','Historical record')}
      </span>
    </header>
    <dl className="bos-trace-meta">
      <div><dt>{t('批准人','Approved by')}</dt><dd>{approval.approvedByName??t('未知','Unknown')}</dd></div>
      <div><dt>{t('批准時間','Approved at')}</dt><dd>{when(approval.approvedAt,lang)}</dd></div>
      <div><dt>{t('簽核','Signatures')}</dt><dd>{approval.signatures.length}/{approval.requireSecondApproval?2:1} · {
        approval.signatures.map(item=>item.actorName).join(' · ')}</dd></div>
      <div><dt>{t('政策','Policy')}</dt><dd>{approval.approvalPolicy==='separate_reviewer'?t('另一位審閱者','Separate reviewer'):t('作者可批准','Author allowed')}</dd></div>
      <div><dt>{t('批准摘要','Approval digest')}</dt><dd><code>{approval.digest.slice(0,16)}</code></dd></div>
      <div><dt>{t('來源版本','Source versions')}</dt><dd>{approval.sources.length?approval.sources.map(source=>
        `${source.name} v${source.version??1}${source.available?'':' ('+t('已移除','removed')+')'}`).join(' · '):t('未有文件來源','No file source')}</dd></div>
    </dl>
    {(approval.guardrailRuleVersion||approval.issueCodes.length>0||approval.acknowledgement)&&
      <div className="bos-trace-rule" data-trace-rule>
        <small><ShieldCheck size={14}/>{t('檢查及覆寫','Checks and overrides')} · {approval.guardrailRuleVersion??t('舊有版本','Legacy')}</small>
        {approval.issueCodes.length>0&&<span>{approval.issueCodes.map(code=>ruleLabel(code,lang)).join(' · ')}</span>}
        {approval.acknowledgement&&<span data-trace-override>
          {t('擁有人覆寫確認','Owner override acknowledged')} · {approval.acknowledgement.acknowledgedByName??''}
          {approval.acknowledgement.reason?' · '+approval.acknowledgement.reason:''}
        </span>}
      </div>}
    <div className="bos-trace-counts">
      <span data-trace-summary="simulatedOutreach">{t('模擬外聯','Simulated outreach')} · {trace.summary.simulatedOutreach}</span>
      <span data-trace-summary="buyerReplies">{t('買家回覆','Buyer replies')} · {trace.summary.buyerReplies}</span>
      <span data-trace-summary="outcomesLogged">{t('已記結果','Outcomes logged')} · {trace.summary.outcomesLogged}</span>
      <span data-trace-summary="meetingsCaptured">{t('會議紀錄','Meetings captured')} · {trace.summary.meetingsCaptured}</span>
    </div>
    {trace.summary.deals.length>0&&<div className="bos-trace-deals">
      {trace.summary.deals.map(deal=><span key={deal.dealId}>
        <b>{deal.dealName}</b> · {stageLabel(deal.stage,lang)||t('未有階段','No stage')} · {deal.simulatedOutreach} {t('次模擬外聯','simulated sends')}
      </span>)}
    </div>}
    <ol className="bos-trace-events">{trace.events.map((event,index)=>
      <li key={`${event.kind}-${event.at}-${index}`} data-trace-event={event.kind}
        data-trace-event-at={event.at??''}>
        <span>{eventText(s,event)}</span>
        <small>{[event.actor,when(event.at,lang)].filter(Boolean).join(' · ')}</small>
      </li>)}</ol>
    <small className="bos-trace-note">{t('只顯示關聯，唔代表因果；最少需要 3 個樣本先作趨勢參考。','Associations only, not causation; use a minimum sample of 3 before reading a trend.')}</small>
  </div>
}

export function ApprovalTracePanel({s,threadId,dealId}:{s:Studio;threadId?:string;dealId?:string}){
  const {t}=s
  const [open,setOpen]=useState(false)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [trace,setTrace]=useState<ApprovalTrace>()
  const [dealTrace,setDealTrace]=useState<OpportunityApprovalTrace>()
  const available=Boolean(s.pilot?.collaboration&&s.workspaceId&&(threadId||dealId))
  if(!available)return null
  async function toggle(){
    if(open){setOpen(false);return}
    setOpen(true)
    if(trace||dealTrace||loading)return
    setLoading(true);setError('')
    try{
      if(dealId)setDealTrace(await s.pilot!.collaboration.opportunityApprovalTrace(dealId))
      else if(threadId)setTrace(await s.pilot!.collaboration.approvalTrace(threadId))
    }catch{setError(t('未能載入批准與成果紀錄。','Could not load the approval and outcome trace.'))}
    finally{setLoading(false)}
  }
  return <div className="bos-trace" data-approval-trace data-trace-scope={dealId?'opportunity':'thread'}>
    <button type="button" className="g-link bos-trace-toggle" data-trace-trigger aria-expanded={open}
      onClick={()=>void toggle()}><History size={15}/>{open?t('收起批准與成果紀錄','Hide approval & outcome trace'):
        t('查看批准與成果紀錄','View approval & outcome trace')}</button>
    {open&&<div className="bos-trace-panel">
      {loading&&<p role="status" className="g-muted">{t('正在載入…','Loading…')}</p>}
      {error&&<p role="alert" className="g-plan-error">{error}</p>}
      {!loading&&!error&&trace&&<TraceBody s={s} trace={trace}/>}
      {!loading&&!error&&dealTrace&&(dealTrace.traces.length
        ?dealTrace.traces.map(trace=><TraceBody key={trace.threadId+trace.approval?.digest} s={s} trace={trace}/>)
        :<p className="g-muted" data-trace-empty>{t('呢個商機仲未有已批准草稿嘅模擬外聯紀錄。','No simulated outreach from an approved draft is linked to this opportunity yet.')}</p>)}
    </div>}
  </div>
}
