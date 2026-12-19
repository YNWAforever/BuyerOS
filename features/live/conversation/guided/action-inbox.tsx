'use client'

import {useEffect,useState} from 'react'
import {ArrowRight,Check,Clock3,RefreshCw} from 'lucide-react'
import type {LearningProposal,NotificationItem,ReviewMetrics,ReviewQueueItem,ThreadCollaboration} from '../../../studio-pilot/contracts'
import type {Studio} from './use-studio'
import {pendingMailbox} from './inbox'
import {buildKnowledgeReviewQueue,type KnowledgeReviewItem} from './knowledge-review'
import {KnowledgeReviewRow} from './knowledge-review-inbox'
import {
  actionInboxCounts,actionKindLabel,buildActionInbox,filterActionInbox,formatDuration,reviewerWorkload,
  ruleTuningSuggestions,
  type ActionEntry,type ActionKind,
} from './action-inbox-model'
import {ApprovalTracePanel} from './approval-trace'
import './action-inbox.css'

const reviewStatusLabels:Record<ThreadCollaboration['reviewState'],{en:string;zh:string}> = {
  draft:{en:'Draft',zh:'草稿'},in_review:{en:'In review',zh:'審閱中'},
  changes_requested:{en:'Changes requested',zh:'要求修改'},approved:{en:'Approved',zh:'已批准'},
}
const tuningRuleLabels:Record<string,{en:string;zh:string}> = {
  banned_phrase:{en:'Banned phrase',zh:'禁用字眼'},unconfirmed_claim:{en:'Unconfirmed claim',zh:'未確認聲明'},
  numeric_conflict:{en:'Numeric conflict',zh:'數值差異'},expired_source:{en:'Expired source',zh:'來源過期'},
  stale_source:{en:'Changed source',zh:'來源已變更'},source_missing:{en:'Missing source',zh:'來源已移除'},
}
function tuningRuleLabel(code:string,lang:'en'|'zh'){return tuningRuleLabels[code]?.[lang]??code}

function Empty({s}:{s:Studio}) {
  return <div className="ai-empty">
    <Check size={20}/><b>{s.t('暫時未有跟進項目','Nothing needs action')}</b>
    <span>{s.t('所有審閱、知識、回覆同今日跟進都已處理。','Reviews, knowledge, replies and today’s follow-ups are clear.')}</span>
  </div>
}

function ActionRow({s,entry,onError}:{s:Studio;entry:ActionEntry;onError:(message:string)=>void}) {
  const {t,lang}=s
  if (entry.kind === 'review' && entry.review) {
    const item=entry.review
    return <article className="ai-item" data-action-kind="review" data-action-status={entry.status}
      data-review-state={item.reviewState} data-thread-id={item.threadId}>
      <header>
        <span className="kri-kind">{actionKindLabel('review',lang)}</span>
        <b>{item.title}</b>
        <span className="kri-status" data-status={item.stalled?'assigned':entry.status}>
          {item.stalled?t('停滯','Stalled'):reviewStatusLabels[item.reviewState][lang]}
        </span>
      </header>
      <p>{[item.brandName,item.assignedActorName??t('未分派','Unassigned'),
        item.approvalValid?t('批准有效','Approval valid'):null].filter(Boolean).join(' · ')}</p>
      <div className="ai-actions">
        <button type="button" className="g-primary" onClick={()=>{
          if(!s.openReview(item.brandId,item.threadId))onError(t('請重新載入最新對話。','Reload to open the latest conversation.'))
        }}>{t('開啟審閱','Open review')}<ArrowRight size={14}/></button>
      </div>
      <ApprovalTracePanel s={s} threadId={item.threadId}/>
    </article>
  }
  if (entry.kind === 'followup' && entry.task) {
    const item=entry.task
    return <article className="ai-item" data-action-kind="followup" data-action-status={entry.status}
      data-deal-id={item.dealId??''}>
      <header>
        <span className="kri-kind">{actionKindLabel('followup',lang)}</span>
        <b>{item.buyerName}</b>
        <span className="kri-status" data-status="assigned"><Clock3 size={12}/>{t('今日跟進','Due now')}</span>
      </header>
      <p><strong>{item.dealName}</strong> · {item.action}</p>
      {item.evidence&&<small>{item.evidence}</small>}
      <div className="ai-actions">
        {item.dealId&&<button type="button" className="g-btn" onClick={()=>s.openFollowup(item.dealId!)}>
          {t('喺對話準備','Prepare in chat')}<ArrowRight size={14}/></button>}
        {item.dealId&&<button type="button" className="g-link" onClick={()=>s.snoozeFollowup(item.dealId!)}>
          {t('明日','Tomorrow')}</button>}
        {item.dealId&&<button type="button" className="g-link" onClick={()=>s.completeFollowup(item.dealId!)}>
          <Check size={14}/>{t('完成','Complete')}</button>}
      </div>
    </article>
  }
  if (entry.kind === 'reply') {
    const task=entry.task
    const mailbox=entry.mailbox
    const threadId=task?.threadId??mailbox?.threadId
    const hasThread=Boolean(threadId&&s.room.threads.some(item=>item.id===threadId))
    const title=task?.buyerName??mailbox?.senderName??mailbox?.sender??t('買家','Buyer')
    const evidence=task?.evidence??mailbox?.subject??''
    return <article className="ai-item" data-action-kind="reply" data-action-status={entry.status}
      data-thread-id={threadId??''}>
      <header>
        <span className="kri-kind">{actionKindLabel('reply',lang)}</span>
        <b>{title}</b>
        <span className="kri-status" data-status="open">{t('待核對','Needs review')}</span>
      </header>
      <p>{evidence}</p>
      <div className="ai-actions">
        <button type="button" className="g-primary" disabled={!threadId&&!mailbox} onClick={()=>{
          if(hasThread&&threadId)s.openReplyThread(threadId)
          else if(mailbox)void s.reviewMailbox(mailbox.id)
        }}>{t('核對回覆','Review reply')}<ArrowRight size={14}/></button>
      </div>
    </article>
  }
  return null
}

function Metric({label,value,hint,metric}:{label:string;value:string|number;hint?:string;metric:string}) {
  return <div className="ai-metric" data-review-metric={metric}>
    <small>{label}</small><b>{value}</b>{hint&&<span>{hint}</span>}
  </div>
}

export function ActionInbox({s}:{s:Studio}) {
  const {t,lang}=s
  const [threadReviews,setThreadReviews]=useState<ReviewQueueItem[]>()
  const [metrics,setMetrics]=useState<ReviewMetrics>()
  const [notifications,setNotifications]=useState<NotificationItem[]>([])
  const [learning,setLearning]=useState<LearningProposal[]>([])
  const [error,setError]=useState('')
  const [refresh,setRefresh]=useState(0)
  const [filters,setFilters]=useState<{kind:'all'|ActionKind;status:'active'|'closed'|'all';mine:boolean}>({
    kind:'all',status:'active',mine:false,
  })
  const decisionCount=s.room.reviewDecisions?.length??0
  const knowledge=buildKnowledgeReviewQueue(s.room,s.brand,s.archive?.rooms??[s.room],learning)
  const all=buildActionInbox({
    room:s.room,brand:s.brand,cockpit:s.cockpit,knowledge,
    threadReviews:threadReviews??[],mailboxPending:pendingMailbox(s.room),actorId:s.actorId,
  })
  const counts=actionInboxCounts(all)
  const visible=filterActionInbox(all,filters,s.actorId)
  const workload=reviewerWorkload(all)
  const secondSignature=all.filter(entry=>entry.status==='active'&&entry.review?.approvalPending).length
  const tuning=metrics?ruleTuningSuggestions(metrics.rules,knowledge):[]
  const ownerName=(id:string|null)=>id===null?t('未分派','Unassigned'):id===s.actorId?t('你','You'):
    s.members?.find(member=>member.actorId===id)?.name??id
  const tuningTitle=(kind:'claims'|'sources'|'rules')=>kind==='claims'?t('重複出現嘅聲明或禁用字眼','Repeated claim or banned wording'):
    kind==='sources'?t('過期或無法使用嘅來源','Outdated or unavailable sources'):
    t('需要覆寫或重改嘅規則','Rules needing overrides or re-edits')
  const tuningAction=(kind:'claims'|'sources'|'rules')=>kind==='claims'?t('開啟品牌檔案','Open brand profile'):
    kind==='sources'?t('開啟資料來源','Open sources'):t('檢視聲明及 Playbook','Review claims & playbook')
  useEffect(()=>{
    if(!s.pilot?.insights||s.isTemp){setLearning([]);return}
    let active=true
    void s.pilot.insights(s.brand.id).then(result=>{if(active)setLearning(result.learningProposals??[])}).catch(()=>{})
    return ()=>{active=false}
  },[s.pilot?.insights,s.brand.id,s.isTemp,s.pilot?.status,s.room.reviewDecisions?.length,
    s.room.knowledgeEntries?.length,s.room.threads?.length,s.room.opportunities?.length,s.room.followups?.length])
  useEffect(()=>{
    if(!s.pilot?.collaboration||!s.workspaceId){setThreadReviews([]);setMetrics(undefined);setNotifications([]);return}
    let active=true
    setError('')
    void s.pilot.collaboration.reviewQueue(false).then(next=>{if(active)setThreadReviews(next)})
      .catch(()=>{if(active)setError(t('未能載入審閱隊列。','Could not load the review queue.'))})
    void s.pilot.collaboration.notifications(false).then(next=>{if(active)setNotifications(next)}).catch(()=>{})
    if(s.workspaceRole==='owner')void s.pilot.collaboration.reviewMetrics().then(next=>{if(active)setMetrics(next)}).catch(()=>{})
    return ()=>{active=false}
  },[s.pilot?.collaboration,s.workspaceId,s.workspaceRole,s.actorId,refresh,s.pilot?.status,decisionCount])
  async function markRead(){
    if(!s.pilot?.collaboration)return
    try{
      await s.pilot.collaboration.markNotificationsRead()
      setNotifications(current=>current.map(item=>({...item,readAt:item.readAt??new Date().toISOString()})))
      await s.refreshNotifications()
    }catch{setError(t('未能更新通知狀態。','Could not update notifications.'))}
  }
  const unread=notifications.filter(item=>!item.readAt).length
  const notificationLabel:Record<NotificationItem['kind'],string>={
    assignment:t('新分派','Assigned for review'),review:t('審閱更新','Review updated'),
    comment:t('新留言','New comment'),mention:t('有人提及你','Mentioned you'),
    approval_revoked:t('已撤回批准','Approval revoked'),digest:t('今日待審閱','Today’s reviews'),
  }
  const kinds:ActionKind[]=['reply','review','knowledge','followup']
  return <div className="ai-inbox" data-action-inbox data-active-count={counts.active}>
    <header className="ai-head">
      <div><h3>{t('工作收件匣','Action inbox')}</h3>
        <p className="g-muted">{t('對話審閱、知識、買家回覆同今日跟進，集中喺同一個隊列。','Thread reviews, knowledge, buyer replies and today’s follow-ups in one queue.')}</p></div>
      <button type="button" className="g-link" onClick={()=>setRefresh(value=>value+1)}>
        <RefreshCw size={14}/>{t('重新整理','Refresh')}</button>
    </header>
    {error&&<p role="alert" className="g-plan-error">{error}</p>}
    {s.workspaceRole==='owner'&&metrics&&<section className="ai-friction" data-review-metrics
      data-policy={metrics.policy} aria-label={t('審閱摩擦摘要','Review friction summary')}>
      <header>
        <h4>{t('審閱摩擦摘要','Review friction summary')}</h4>
        <small>{t('只顯示事件總數，唔會儲存草稿或來源內容。','Aggregate event counts only; no draft or source text.')}</small>
      </header>
      <div className="ai-metric-grid">
        <Metric metric="approvals" label={t('已批准','Approved')} value={metrics.approvals}/>
        <Metric metric="medianApproval" label={t('批准時間中位數','Median approval time')}
          value={formatDuration(metrics.medianApprovalSeconds,lang)}
          hint={metrics.approvalSamples?t(`${metrics.approvalSamples} 次可計時審閱`,`${metrics.approvalSamples} timed cycle${metrics.approvalSamples===1?'':'s'}`):t('未夠可計時資料','No timed cycles yet')}/>
        <Metric metric="editsAfterAcknowledgement" label={t('確認後修改','Edited after acknowledgement')} value={metrics.editsAfterAcknowledgement}/>
        <Metric metric="abandonedReviews" label={t('中途中止審閱','Abandoned reviews')} value={metrics.abandonedReviews}
          hint={t('批准前被修改或重設','Changed or reset before approval')}/>
        <Metric metric="reopenedAnswers" label={t('重開答案','Reopened answers')} value={metrics.reopenedAnswers}/>
        <Metric metric="stalledReviews" label={t('停滯超過兩日','Stalled over 2 days')} value={metrics.stalledReviews}/>
      </div>
    </section>}
    {s.workspaceId&&workload.length>0&&<section className="ai-workload" data-reviewer-workload
      aria-label={t('審閱者工作量','Reviewer workload')}>
      <header>
        <h4>{t('審閱者工作量','Reviewer workload')}</h4>
        {secondSignature>0&&<span className="ai-alert" data-second-signature-pending={secondSignature}>
          {secondSignature} {t('項等候第二位簽核','awaiting second signature')}</span>}
      </header>
      <div className="ai-workload-list">{workload.slice(0,8).map(row=>
        <div key={row.ownerId??'unassigned'} data-workload-owner={row.ownerId??'unassigned'}>
          <b>{ownerName(row.ownerId)}</b>
          <span>{[
            row.reviews?t(`審閱 ${row.reviews}`,`${row.reviews} review${row.reviews===1?'':'s'}`):null,
            row.knowledge?t(`知識 ${row.knowledge}`,`${row.knowledge} knowledge`):null,
            row.followups?t(`跟進 ${row.followups}`,`${row.followups} follow-up${row.followups===1?'':'s'}`):null,
            row.replies?t(`回覆 ${row.replies}`,`${row.replies} repl${row.replies===1?'y':'ies'}`):null,
          ].filter(Boolean).join(' · ')}</span>
          {row.secondSignature>0&&<em>{t(`${row.secondSignature} 項等第二位簽核`,`${row.secondSignature} awaiting second signature`)}</em>}
        </div>)}</div>
    </section>}
    {s.workspaceRole==='owner'&&metrics&&<section className="ai-tuning" data-rule-tuning
      aria-label={t('規則及知識調整建議','Rule and knowledge tuning')}>
      <header>
        <h4>{t('規則及知識調整建議','Rule & knowledge tuning')}</h4>
        <small>{t('只屬建議；任何改動需由擁有人處理。','Suggestions only; any change needs owner action.')}</small>
      </header>
      {metrics.rules.length>0&&<div className="ai-rule-counts">{metrics.rules.slice(0,6).map(rule=>
        <span key={rule.code} data-tune-rule={rule.code}>
          <b>{tuningRuleLabel(rule.code,lang)}</b>
          {' · '}{rule.acknowledgements} {t('次覆寫','overrides')} · {rule.invalidations} {t('次失效','re-edits')}
        </span>)}</div>}
      {tuning.length>0?<ul className="ai-tuning-list">{tuning.map(item=>
        <li key={item.id} data-tuning-kind={item.kind}>
          <span><b>{tuningTitle(item.kind)}</b> · {item.count}{
            item.terms.length?' · '+item.terms.map(term=>item.kind==='rules'?tuningRuleLabel(term,lang):term).join(' · '):''}</span>
          <button type="button" className="g-link" onClick={()=>s.setPanel(item.target)}>{tuningAction(item.kind)}</button>
        </li>)}</ul>:<p className="g-muted">{t('目前未見重複摩擦或知識缺口。','No repeated friction or knowledge gaps detected yet.')}</p>}
      <button type="button" className="g-link" data-open-knowledge-reuse
        onClick={()=>s.setPanel('knowledgeReuse')}>{t('重用其他品牌嘅已批准答案','Reuse approved answers from other brands')}<ArrowRight size={14}/></button>
    </section>}
    <div className="ai-filters">
      <div role="group" aria-label={t('狀態','Status')}>
        {(['active','closed','all'] as const).map(value=><button type="button" key={value}
          aria-pressed={filters.status===value} onClick={()=>setFilters(current=>({...current,status:value}))}>
          {value==='active'?t('待處理','Active'):value==='closed'?t('已結束','Closed'):t('全部','All')}
          {' · '}{value==='active'?counts.active:value==='closed'?counts.closed:counts.total}
        </button>)}
      </div>
      <label>{t('類別','Type')}<select aria-label={t('類別','Type')} value={filters.kind}
        onChange={event=>setFilters(current=>({...current,kind:event.target.value as typeof filters.kind}))}>
        <option value="all">{t('全部','All')} · {counts.total}</option>
        {kinds.map(kind=><option key={kind} value={kind}>{actionKindLabel(kind,lang)} · {counts.byKind[kind]}</option>)}
      </select></label>
      {s.workspaceId&&<label className="g-check"><input type="checkbox" checked={filters.mine}
        onChange={event=>setFilters(current=>({...current,mine:event.target.checked}))}/>
        {t('只睇分派畀我','Assigned to me')}</label>}
    </div>
    {!threadReviews&&s.workspaceId&&<p role="status">{t('正在載入…','Loading…')}</p>}
    {visible.length?<div className="ai-list">{visible.map(entry=>
      entry.kind==='knowledge'&&entry.knowledge
        ? <KnowledgeReviewRow key={entry.id} s={s} item={entry.knowledge as KnowledgeReviewItem}/>
        : <ActionRow key={entry.id} s={s} entry={entry} onError={setError}/>
    )}</div>:<Empty s={s}/>}
    {notifications.length>0&&<details className="ai-notifications" data-inbox-notifications={notifications.length}>
      <summary>{t('通知','Notifications')} · {unread} {t('未讀','unread')}</summary>
      {unread>0&&<button type="button" className="g-link" onClick={()=>void markRead()}>{t('全部標記已讀','Mark all read')}</button>}
      <ul>{notifications.slice(0,20).map(item=><li key={item.id} data-unread={!item.readAt}>
        <small>{item.createdBy??t('系統','System')} · {new Date(item.createdAt).toLocaleString()}</small>
        <button type="button" className="g-link" onClick={()=>{
          if(!item.threadId||!s.openReview(item.brandId,item.threadId))setError(t('請重新載入最新對話。','Reload to open the latest conversation.'))
        }}>{notificationLabel[item.kind]}{(item.threadId&&threadReviews?.find(entry=>entry.threadId===item.threadId)?.title)?' · '+threadReviews.find(entry=>entry.threadId===item.threadId)!.title:''}</button>
      </li>)}</ul>
    </details>}
  </div>
}
