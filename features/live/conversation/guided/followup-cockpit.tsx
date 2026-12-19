'use client'

import {useState} from 'react'
import {ArrowRight, CalendarDays, Check, Clock3, Mail, MessageSquare} from 'lucide-react'
import type {Studio} from './use-studio'
import {outcomeReasonLabels,singaporeDate,workloadByOwner,type FollowupItem,type FollowupOutcome,
  type OutcomeReason,type PriorityReason} from './followup'
import {resolvePlaybook} from './opportunities'
import {FOLLOWUP_OUTCOMES,conversionMetrics,outcomeLabel} from './playbook-pack'
import {pendingMailbox} from './inbox'
import {SequencePreview} from './sequence-preview'
import {SalesFocus} from './sales-focus'
import {proposalFollowupItems} from './proposal-brief'
import './followup-cockpit.css'

function displayDate(value:string,lang:'en'|'zh'){
  if(!value)return ''
  return new Intl.DateTimeFormat(lang==='zh'?'zh-HK':'en-GB',{day:'numeric',month:'short',timeZone:'UTC'})
    .format(new Date(value+'T00:00:00Z'))
}

function Task({s,item,today,due=false}:{s:Studio;item:FollowupItem;today:string;due?:boolean}){
  const {t,lang}=s
  const [date,setDate]=useState(item.dueDate??today)
  const [outreach,setOutreach]=useState(false)
  const [channel,setChannel]=useState<'email'|'whatsapp'|'call'>('email')
  const [result,setResult]=useState<FollowupOutcome>('no_response')
  const [outcomeReason,setOutcomeReason]=useState<OutcomeReason|''>('')
  const [cadence,setCadence]=useState(3)
  const [control,setControl]=useState<'pause'|'skip'>()
  const [reason,setReason]=useState('')
  const owners=(s.members??[]).filter(member=>member.active&&member.role!=='viewer')
  const name=item.buyerName+' · '+(item.dealName??t('買家回覆','Buyer reply'))
  const deal=item.dealId?(s.room.opportunities??[]).find(value=>value.id===item.dealId):undefined
  const playbook=resolvePlaybook(s.room,deal)
  const outcome=(value:FollowupOutcome,historical?:'wholesale'|'services'|'partnership'|'agency'|'saas')=>
    outcomeLabel(value,historical??playbook,lang)
  if(item.kind==='reply'){
    return <article className="gf-task gf-reply">
      <header><span className="gf-kind"><Mail size={14}/>{t('回覆待核對','Reply needs review')}</span>
        <b>{item.buyerName}</b></header>
      <p>{item.evidence}</p>
      <div className="gf-actions">
        <button className="g-primary" aria-label={t('核對 '+item.buyerName+' 嘅回覆','Review reply from '+item.buyerName)}
          onClick={()=>item.threadId&&s.openReplyThread(item.threadId)}><MessageSquare size={15}/>{t('核對回覆','Review reply')}</button>
      </div>
    </article>
  }
  const late=due&&item.dueDate?Math.max(0,Math.floor((Date.parse(today+'T00:00:00Z')-
    Date.parse(item.dueDate+'T00:00:00Z'))/86_400_000)):0
  return <article className="gf-task" data-sales-task={item.dealId??''} tabIndex={-1}>
    <header><span className="gf-kind"><CalendarDays size={14}/>{due?(late?t('逾期 '+late+' 日','Overdue '+late+'d'):
      t('今日到期','Due today')):item.dueDate?t('已安排','Scheduled'):t('待安排','Needs a date')}</span><b>{item.buyerName}</b></header>
    <h3>{item.dealName}</h3>
    {item.playbookVersion&&<span className="gf-last">{item.playbookName??t('Playbook','Playbook')} · v{item.playbookVersion}</span>}
    {s.workspaceId&&owners.length>0&&<label className="gf-owner">{t('負責人','Owner')}
      <select aria-label={t('商機負責人 '+name,'Opportunity owner '+name)} value={item.ownerId??''}
        onChange={event=>s.setOpportunityOwner(item.dealId!,event.target.value||null)}>
        <option value="">{t('未分派','Unassigned')}</option>
        {item.ownerId&&!owners.some(member=>member.actorId===item.ownerId)&&<option value={item.ownerId} disabled>{t('先前負責同事','Previous owner')}</option>}
        {owners.map(member=><option key={member.actorId} value={member.actorId}>{member.name}</option>)}
      </select></label>}
    <p>{item.action}</p>
    <small>{item.evidence}</small>
    {item.lastOutcome&&<span className="gf-last">{t('上次聯絡','Last outreach')} · {item.lastChannel??t('其他','Other')} · {
      outcome(item.lastOutcome,item.playbookBase)}{item.lastOutcomeReason?' · '+outcomeReasonLabels[item.lastOutcomeReason][lang]:''}{
      item.lastContact?' · '+displayDate(singaporeDate(new Date(item.lastContact)),lang):''}</span>}
    {item.lastSimulation&&<span className="gf-last">{t('模擬模式','Simulation')} · {t('已批准草稿','Approved draft')} v{item.lastDraftVersion??0} · {t('未由 BuyerOS 寄出','Not sent by BuyerOS')}</span>}
    {item.cadence?.active&&item.cadence.next&&<span className="gf-last">
      {item.cadence.paused?t('節奏已暫停','Cadence paused'):t('節奏步驟','Cadence step')+' '+item.cadence.next.step+'/'+item.cadence.total}
      {!item.cadence.paused&&' · '+item.cadence.next.goal[lang]+' · '+item.cadence.next.question[lang]}
      {item.cadence.paused&&item.cadence.pauseReason&&' · '+item.cadence.pauseReason}</span>}
    {item.cadence&&!item.cadence.active&&item.cadence.reason&&<span className="gf-last">
      {item.cadence.reason==='complete'?t('節奏已完成','Cadence complete'):
        item.cadence.reason==='replied'?t('買家已有回覆，節奏已停止','Buyer replied; cadence stopped'):
        item.cadence.reason==='optout'?t('買家要求停止聯絡，節奏已停止','Buyer opted out; cadence stopped'):
        item.cadence.reason==='stage'?t('商機已到指定階段，節奏已停止','Stage stop reached; cadence stopped'):
        item.cadence.reason==='won'?t('商機已成交，節奏已停止','Opportunity won; cadence stopped'):
        t('商機已結束，節奏已停止','Opportunity closed; cadence stopped')}</span>}
    {item.replyAt&&<span className="gf-when"><Mail size={13}/>{t('已確認 Gmail 回覆','Confirmed Gmail reply')} · {
      displayDate(singaporeDate(new Date(item.replyAt)),lang)}</span>}
    {item.dealId&&(()=>{const deal=s.room.opportunities?.find(value=>value.id===item.dealId)
      return deal?<SequencePreview s={s} deal={deal} compact/>:null})()}
    {item.dueDate&&<span className="gf-when"><Clock3 size={13}/>{displayDate(item.dueDate,lang)}</span>}
    <div className="gf-actions">
      <label className="gf-date"><span className="g-sr">{t('安排 '+name,'Schedule '+name)}</span>
        <input type="date" aria-label={t('安排 '+name,'Schedule '+name)} value={date}
          onChange={e=>setDate(e.target.value)}/></label>
      <button className="g-btn" aria-label={t('確認日期 '+name,'Confirm date for '+name)} onClick={()=>s.scheduleFollowup(item.dealId!,date)}>
        {t('安排','Schedule')}</button>
      {item.cadence?.active&&!item.cadence.paused&&item.cadence.nextDate&&<button className="g-link" aria-label={t('使用節奏日期 '+name,'Use cadence date '+name)}
        onClick={()=>setDate(item.cadence!.nextDate!)}>{t('使用節奏日期','Use cadence date')} · {displayDate(item.cadence.nextDate,lang)}</button>}
      {item.cadence?.active&&!item.cadence.paused&&<button className="g-link" aria-label={t('暫停節奏 '+name,'Pause cadence '+name)}
        onClick={()=>{setControl('pause');setReason(t('暫時暫停','Paused temporarily'))}}>{t('暫停節奏','Pause cadence')}</button>}
      {item.cadence?.active&&item.cadence.paused&&<button className="g-link" aria-label={t('恢復節奏 '+name,'Resume cadence '+name)}
        onClick={()=>s.controlCadence(item.dealId!,'resume')}>{t('恢復節奏','Resume cadence')}</button>}
      {item.cadence?.active&&!item.cadence.paused&&item.cadence.next&&<button className="g-link" aria-label={t('略過今次聯絡 '+name,'Skip this touch '+name)}
        onClick={()=>{setControl('skip');setReason(t('略過今次聯絡','Skip this touch'))}}>{t('略過今次聯絡','Skip this touch')}</button>}
      <button className="g-link" aria-label={t('順延 '+name,'Snooze '+name)} onClick={()=>s.snoozeFollowup(item.dealId!)}>
        {t('明日','Tomorrow')}</button>
      <button className="g-link" aria-label={t('完成 '+name,'Complete '+name)} onClick={()=>s.completeFollowup(item.dealId!)}>
        <Check size={14}/>{t('完成','Complete')}</button>
      <button className="g-link" aria-label={t('記錄外聯 '+name,'Log outreach '+name)} onClick={()=>setOutreach(value=>!value)}>
        <Mail size={14}/>{t('記錄外聯','Log outreach')}</button>
      <button className="g-link" aria-label={t('在對話準備 '+name,'Prepare in chat '+name)} onClick={()=>s.openFollowup(item.dealId!)}>
        {t('喺對話準備','Prepare in chat')}<ArrowRight size={14}/></button>
    </div>
    {control&&<div className="gf-outreach">
      <label>{control==='pause'?t('暫停原因','Pause reason'):t('略過原因','Skip reason')}
        <input value={reason} maxLength={120} onChange={event=>setReason(event.target.value)}/></label>
      <button className="g-primary" disabled={!reason.trim()} onClick={()=>{
        s.controlCadence(item.dealId!,control,item.cadence?.next?.step,reason);setControl(undefined)
      }}>{t('儲存','Save')}</button>
      <button className="g-link" onClick={()=>setControl(undefined)}>{t('取消','Cancel')}</button>
    </div>}
    {outreach&&<div className="gf-outreach">
      <label>{t('渠道','Channel')}<select value={channel} aria-label={t('外聯渠道 '+name,'Outreach channel '+name)}
        onChange={e=>setChannel(e.target.value as typeof channel)}>
        <option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="call">{t('電話','Call')}</option>
      </select></label>
      <label>{t('結果','Outcome')}<select value={result} aria-label={t('外聯結果 '+name,'Outreach outcome '+name)}
        onChange={e=>{setResult(e.target.value as FollowupOutcome);setOutcomeReason('')}}>
        {FOLLOWUP_OUTCOMES.map(key=><option key={key} value={key}>{outcome(key)}</option>)}
      </select></label>
      {result!=='sent'&&result!=='no_response'&&<label>{t('原因（可選）','Reason (optional)')}
        <select value={outcomeReason} aria-label={t('結果原因 '+name,'Outcome reason '+name)}
          onChange={e=>setOutcomeReason(e.target.value as OutcomeReason|'')}>
          <option value="">{t('未指定','Not set')}</option>
          {(Object.keys(outcomeReasonLabels) as OutcomeReason[]).map(key=>
            <option key={key} value={key}>{outcomeReasonLabels[key][lang]}</option>)}
        </select></label>}
      <label>{t('下次跟進','Next follow-up')}<select value={cadence} aria-label={t('下次跟進 '+name,'Next follow-up '+name)}
        disabled={result==='won'||result==='lost'} onChange={e=>setCadence(Number(e.target.value))}>
        <option value={2}>{t('2 個工作日','2 working days')}</option>
        <option value={3}>{t('3 個工作日','3 working days')}</option>
        <option value={5}>{t('5 個工作日','5 working days')}</option>
      </select></label>
      <button className="g-primary" aria-label={t('儲存外聯 '+name,'Save outreach '+name)}
        onClick={()=>{s.logOutreach(item.dealId!,channel,result,cadence,outcomeReason||undefined);setOutreach(false);setOutcomeReason('')}}>
        {t('儲存記錄','Save outreach')}</button>
    </div>}
  </article>
}

function Group({title,items,s,today,due=false}:{title:string;items:FollowupItem[];s:Studio;today:string;due?:boolean}){
  if(!items.length)return null
  return <section className="gf-group">
    <header><h3>{title}</h3><span>{items.length}</span></header>
    <div className="gf-list">{items.map(item=><Task key={item.key} s={s} item={item} today={today} due={due}/>)}</div>
  </section>
}

export function FollowupCockpit({s}:{s:Studio}){
  const {t,cockpit}=s
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Singapore'}).format(new Date())
  const metrics=conversionMetrics(resolvePlaybook(s.room),s.lang)
  const due=[...cockpit.replies,...cockpit.due]
  const empty=!due.length&&!cockpit.upcoming.length&&!cockpit.undated.length&&!cockpit.stalled.length
  const allItems=[...cockpit.replies,...cockpit.due,...cockpit.upcoming,...cockpit.undated,...cockpit.stalled]
  const workload=workloadByOwner(allItems,today)
  const ownerName=(ownerId:string|null)=>ownerId===null?t('未分派','Unassigned'):
    (s.members??[]).find(member=>member.actorId===ownerId)?.name??t('未知成員','Unknown member')
  const reasonText=(reason:PriorityReason)=>reason==='buyer_reply'?t('買家回覆待核對','Buyer reply needs review'):
    reason==='overdue'?t('已逾期','Overdue'):reason==='due_today'?t('今日到期','Due today'):
    reason==='stalled_14'?t('靜止 14 日','Quiet 14 days'):reason==='unassigned'?t('未分派','Unassigned'):
    t('節奏日期','Cadence date')
  const proposals=proposalFollowupItems(s.room,s.all,s.lang,today,s.actorId,s.workspaceRole)
  return <div className="gf-cockpit">
    <p className="g-muted">{t('今日、即將同未有安排嘅買家工作，全部留喺呢個對話。',
      'Today’s buyer work, upcoming dates and unscheduled opportunities stay inside this conversation.')}</p>
    {s.brand.id==='golden'&&<button className="g-inform" aria-label={t('Gmail 收件箱','Gmail inbox')} onClick={()=>s.setPanel('mailbox')}><Mail size={16}/>
      {t('Gmail 收件箱','Gmail inbox')}{pendingMailbox(s.room).length>0&&<b>{pendingMailbox(s.room).length} {t('待核對','to review')}</b>}<ArrowRight size={15}/></button>}
    <dl className="gf-summary" aria-label={t('跟進摘要','Follow-up summary')}>
      <div><dt>{t('待處理','To do')}</dt><dd>{cockpit.counts.due}</dd></div>
      <div><dt>{t('商機','Active')}</dt><dd>{cockpit.counts.active}</dd></div>
      <div><dt>{t('已安排','Upcoming')}</dt><dd>{cockpit.counts.upcoming}</dd></div>
      <div><dt>{t('7 日完成','Done 7d')}</dt><dd>{cockpit.counts.completedWeek}</dd></div>
    </dl>
    <SalesFocus s={s}/>
    {proposals.length>0&&<section className="gf-proposals" data-proposal-followups aria-label={t('提案摘要跟進','Proposal brief follow-ups')}>
      <header><h3>{t('提案摘要跟進','Proposal brief follow-ups')}</h3><span>{proposals.length}</span></header>
      <ul>{proposals.map(item=><li key={item.brief.id} data-proposal-followup={item.brief.id} data-proposal-followup-status={item.status}>
        <div><b>{item.buyerName} · {item.dealName}</b>
          <small>{item.brief.title} · v{item.brief.version}</small></div>
        <span className="gf-proof-status">
          {item.status==='needs_date'?t('已儲存摘要，未有跟進日期','Brief saved; no follow-up date'):
            item.status==='waiting'?t(`等待至 ${item.dueDate}，未到日期唔會催。`,`Waiting until ${item.dueDate}. No chase before then.`):
            item.status==='overdue'?t(`已逾期 ${item.daysLate} 日 · 準備跟進文字`,`${item.daysLate} days overdue · Prepare follow-up wording`):
            t('今日準備跟進文字','Due today · Prepare follow-up wording')}
        </span>
        {item.status==='needs_date'?<button type="button" className="g-link" data-proposal-followup-action="open"
          onClick={()=>void s.send(`Prepare a proposal brief for ${item.buyerName}`)}>
          {t('開啟摘要安排日期','Open brief to schedule')}<ArrowRight size={14} aria-hidden/></button>:
          item.status==='waiting'?null:<button type="button" className="g-link" data-proposal-followup-action="compose"
            onClick={()=>{s.update({...s.thread,compose:item.wording??''});s.setPanel(undefined);s.composer.current?.focus()}}>
            {t('準備跟進文字','Prepare follow-up wording')}<ArrowRight size={14} aria-hidden/></button>}
      </li>)}</ul>
    </section>}
    <section className="gf-conversion" aria-label={t('轉化訊號','Conversion signals')}>
      <header><h3>{t('轉化訊號','Conversion signals')}</h3>
        <span>{cockpit.counts.attempts?cockpit.counts.replyRate+'%':t('未有足夠記錄','Not enough data')}</span></header>
      <div data-metric="attempts"><b>{cockpit.counts.attempts}</b><small>{metrics.attempts}</small></div>
      <div data-metric="responses"><b>{cockpit.counts.responses}</b><small>{metrics.responses}</small></div>
      <div data-metric="samples"><b>{cockpit.counts.samples}</b><small>{metrics.samples}</small></div>
      <div data-metric="quotes"><b>{cockpit.counts.quotes}</b><small>{metrics.quotes}</small></div>
      <div data-metric="won"><b>{cockpit.counts.won}</b><small>{metrics.won}</small></div>
    </section>
    {s.workspaceId&&workload.length>0&&<section className="gf-workload" aria-label={t('團隊工作量','Team workload')}>
      <header><h3>{t('團隊工作量','Team workload')}</h3></header>
      <div className="gf-workload-rows">{workload.map(row=><div key={row.ownerId??'unassigned'}>
        <b>{ownerName(row.ownerId)}</b>
        <span>{t('工作','work')} {row.total} · {t('到期','due')} {row.due}{row.overdue?' · '+t('逾期','overdue')+' '+row.overdue:''}{row.replies?' · '+t('回覆','replies')+' '+row.replies:''}</span>
      </div>)}</div>
    </section>}
    {cockpit.priority.length>0&&<section className="gf-priority" aria-label={t('優先次序','Priority queue')}>
      <header><h3>{t('優先次序','Priority queue')}</h3></header>
      <ol>{cockpit.priority.map(item=><li key={'priority:'+item.key}>
        <button type="button" className="g-link" onClick={()=>item.kind==='reply'&&item.threadId?s.openReplyThread(item.threadId):item.dealId&&s.openFollowup(item.dealId)}>
          <b>{item.buyerName}{item.dealName?' · '+item.dealName:''}</b>
          <small>{item.kind==='reply'?t('回覆待核對','Reply needs review'):ownerName(item.ownerId??null)}
            {' · '}{(item.priority?.reasons??[]).map(reasonText).join(' · ')}</small>
        </button>
      </li>)}</ol>
    </section>}
    <div className="gf-worklist" data-sales-worklist tabIndex={-1}>
    {empty&&<div className="gf-empty">
      <CalendarDays size={22}/><strong>{t('暫時冇待處理跟進','Nothing needs follow-up yet')}</strong>
      <span>{t('確認商機更新後，再返嚟安排日期。','Confirm an opportunity update, then return to schedule it.')}</span>
    </div>}
    <Group title={t('而家要做','Due now')} items={due} s={s} today={today} due/>
    <Group title={t('跟住落嚟','Upcoming')} items={cockpit.upcoming} s={s} today={today}/>
    <Group title={t('需要安排日期','Needs a date')} items={cockpit.undated} s={s} today={today}/>
    <Group title={t('靜咗 14 日','Quiet for 14 days')} items={cockpit.stalled} s={s} today={today}/>
    </div>
  </div>
}
