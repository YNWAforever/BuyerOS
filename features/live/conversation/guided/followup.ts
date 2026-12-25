import type {Buyer, Lang, LocalText, Playbook, PlaybookStage} from './model'
import {isSampleBuyer} from './model'
import {asResolved, currentUpdate, resolvePlaybook, scopedDeals, stageLabelFor, strategy,
  type Opportunity, type PlaybookSource, type Stage} from './opportunities'
import type {Room, Thread} from './session'

export type FollowupRecord = {
  id:string
  dealId:string
  eventId:string
  playbookBase?:Playbook
  dueDate:string
  status:'open'|'done'
  date:string
  channel?:'email'|'whatsapp'|'call'
  result?:FollowupOutcome
  stage?:Stage
  touch?:number
  outcomeReason?:OutcomeReason
  simulation?:boolean
  threadId?:string
  draftId?:string
  draftVersion?:number
  subject?:string
  body?:string
  approvalDigest?:string
  packageDigest?:string
  recipientEmail?:string
  replyToOutreachId?:string
}
export type CadenceEvent={id:string;dealId:string;touch?:number;action:'pause'|'resume'|'skip';reason:string;date:string}
export type PriorityReason='buyer_reply'|'overdue'|'due_today'|'stalled_14'|'cadence_due'|'unassigned'
export type PriorityInfo={score:number;reasons:PriorityReason[]}
export type FollowupOutcome='sent'|'no_response'|'replied'|'sample_requested'|'quotation_requested'|'won'|'lost'
export type OutcomeReason='budget'|'timing'|'fit'|'scope'|'price'|'competitor'|'approval'|'other'
export const outcomeReasonLabels:Record<OutcomeReason,LocalText>={
  budget:{en:'Budget',zh:'預算'},timing:{en:'Timing',zh:'時間'},fit:{en:'Poor fit',zh:'不合適'},
  scope:{en:'Scope',zh:'範圍'},price:{en:'Price',zh:'價格'},competitor:{en:'Competitor',zh:'競爭對手'},
  approval:{en:'Approval',zh:'審批'},other:{en:'Other',zh:'其他'},
}

export type FollowupItem = {
  key:string
  kind:'followup'|'reply'
  buyerId:string
  buyerName:string
  dealId?:string
  dealName?:string
  eventId?:string
  threadId?:string
  stage?:Stage
  dueDate?:string
  updateDate?:string
  action:string
  evidence:string
  lastOutcome?:FollowupOutcome
  lastOutcomeReason?:OutcomeReason
  lastChannel?:FollowupRecord['channel']
  lastContact?:string
  replyAt?:string
  lastSimulation?:boolean
  lastDraftVersion?:number
  playbookVersion?:number
  playbookName?:string
  playbookBase?:Playbook
  cadence?:CadenceState
  ownerId?:string
  priority?:PriorityInfo
}

export type CadenceTouch={step:number;afterDays:number;channel:'email';goal:LocalText;question:LocalText;
  stageCopy?:{stage:PlaybookStage;goal:LocalText;question:LocalText}[];stageApplied?:PlaybookStage}
export type CadenceState={active:boolean;paused:boolean;completed:number;total:number;next?:CadenceTouch;nextDate?:string;skipped:number[];pauseReason?:string;reason?:'won'|'lost'|'replied'|'optout'|'stage'|'complete'|'paused'}

export function cadenceFor(playbook?:PlaybookSource,stage?:PlaybookStage):CadenceTouch[]{
  const resolved=asResolved(playbook)
  if(resolved.config?.cadence?.length){
    const steps:CadenceTouch[]=resolved.config.cadence.map(item=>({
      step:item.step,afterDays:item.afterDays,channel:'email' as const,
      goal:{...item.goal},question:{...item.question},
      ...(item.stageCopy?.length?{stageCopy:item.stageCopy.map(variant=>({
        stage:variant.stage,goal:{...variant.goal},question:{...variant.question},
      }))}:{}),
    }))
    if(stage){
      for(const step of steps){
        const variant=step.stageCopy?.find(item=>item.stage===stage)
        if(variant){step.goal={...variant.goal};step.question={...variant.question};step.stageApplied=stage}
      }
    }
    return steps
  }
  const pack=resolved.base==='services'||resolved.base==='partnership'||resolved.base==='agency'||resolved.base==='saas'
    ?resolved.base:'wholesale'
  const questions={
    wholesale:[
      {en:'Which product requirement should we prioritize?',zh:'我哋應該先了解邊個產品要求？'},
      {en:'Would pack specifications or samples help the evaluation?',zh:'包裝規格或者樣辦會唔會幫到你哋評估？'},
      {en:'Which approved product details would be most useful to review?',zh:'邊啲已批准產品資料最值得同你哋一齊睇？'},
      {en:'Should we continue the conversation or close it for now?',zh:'我哋應該繼續定係暫時結束今次聯絡？'},
    ],
    services:[
      {en:'Which business outcome should the first phase improve?',zh:'第一階段最想改善邊個商業成果？'},
      {en:'Which stakeholders should shape the scope and success measures?',zh:'邊啲持份者應該一齊確定範圍同成功指標？'},
      {en:'Would an approved example or working session help the review?',zh:'已批准嘅例子或者工作會議會唔會有助評估？'},
      {en:'Should we continue shaping the engagement or pause for now?',zh:'我哋應該繼續構思合作定係暫時暫停？'},
    ],
    partnership:[
      {en:'Which customer problem should we solve together?',zh:'我哋想一齊解決買家邊個問題？'},
      {en:'Which pilot segment and joint activities should we shape?',zh:'試點會針對邊個客群同聯合活動？'},
      {en:'Would a joint working session with a clear agenda help?',zh:'有清晰議程嘅聯合工作會議會唔會有幫助？'},
      {en:'Should we continue the partnership discussion or pause it?',zh:'我哋應該繼續定係暫停合作討論？'},
    ],
    agency:[
      {en:'Which retainer outcome should we focus on first?',zh:'我哋應該先聚焦邊個合作成果？'},
      {en:'Which deliverables and review cadence would shape the scope?',zh:'邊啲交付同覆核節奏會影響範圍？'},
      {en:'Would an approved example or working session help the review?',zh:'已批准例子或者工作會議會唔會有助評估？'},
      {en:'Should we continue scoping the retainer or pause for now?',zh:'我哋應該繼續構思月費合作定係暫時暫停？'},
    ],
    saas:[
      {en:'Which workflow should the pilot improve?',zh:'試點最想改善邊個工作流程？'},
      {en:'Which users, data sources and integrations should the pilot cover?',zh:'試點會涉及邊啲用戶、資料來源同整合？'},
      {en:'Would a technical or security review help the evaluation?',zh:'技術或者安全審核會唔會有助評估？'},
      {en:'Should we continue the pilot discussion or pause it?',zh:'我哋應該繼續討論試點定係暫時暫停？'},
    ],
  }[pack]
  const goals={
    wholesale:['Introduction','Follow-up','Value reminder','Closing check-in'],
    services:['Introduction','Follow-up','Value reminder','Closing check-in'],
    partnership:['Partnership introduction','Joint follow-up','Working session invitation','Closing check-in'],
    agency:['Agency introduction','Scoping follow-up','Value reminder','Closing check-in'],
    saas:['SaaS introduction','Use-case follow-up','Pilot review','Closing check-in'],
  }[pack]
  const offsets=[0,pack==='wholesale'?3:pack==='services'||pack==='agency'?5:4,
    pack==='partnership'||pack==='saas'?10:7,pack==='partnership'||pack==='saas'?18:14]
  const steps:CadenceTouch[]=offsets.map((afterDays,index)=>({step:index+1,afterDays,channel:'email',
    goal:{en:goals[index],zh:index===0?'首次介紹':index===1?'跟進':index===2?'價值提醒':'結束前確認'},
    question:questions[index]}))
  if(stage){
    for(const step of steps){
      const variant=step.stageCopy?.find(item=>item.stage===stage)
      if(variant){step.goal={...variant.goal};step.question={...variant.question};step.stageApplied=stage}
    }
  }
  return steps
}

export function cadenceStopsFor(playbook?:PlaybookSource):PlaybookStage[]{
  return [...(asResolved(playbook).config?.cadenceStops??[])]
}

export function cadenceState(room:Room,deal:Opportunity,today:string,playbook?:PlaybookSource):CadenceState{
  const resolved=playbook??resolvePlaybook(room,deal)
  const touches=cadenceFor(resolved)
  const current=currentEvent(deal)
  const baseState={paused:false,skipped:[] as number[]}
  if(!current)return {...baseState,active:false,completed:0,total:touches.length,reason:'lost'}
  if(current.stage==='won'||current.stage==='lost')return {...baseState,active:false,completed:0,total:touches.length,reason:current.stage}
  const records=(room.followups??[]).filter(record=>record.dealId===deal.id&&record.status==='done'&&record.result)
  const last=records.at(-1)
  if(last&&!['sent','no_response'].includes(last.result??''))return {...baseState,active:false,completed:records.length,total:touches.length,reason:'replied'}
  const optout=(room.threads??[]).some(thread=>(thread.plan?.assistant?.buyerId??thread.plan?.buyerId??thread.activeId)===deal.buyerId&&
    (((thread.plan?.assistant as {reply?:{hold?:string}}|undefined)?.reply?.hold)==='optout'))
  if(optout)return {...baseState,active:false,completed:records.length,total:touches.length,reason:'optout'}
  if(cadenceStopsFor(resolved).includes(current.stage))
    return {...baseState,active:false,completed:records.length,total:touches.length,reason:'stage'}
  const stagedTouches=cadenceFor(resolved,current.stage)
  const events=(room.cadenceEvents??[]).filter(event=>event.dealId===deal.id)
  const skipped=[...new Set(events.filter(event=>event.action==='skip'&&event.touch).map(event=>event.touch!))].sort((a,b)=>a-b)
  const pause=events.findLast(event=>event.action==='pause'||event.action==='resume')
  const paused=pause?.action==='pause'
  const sent=records.filter(record=>['sent','no_response'].includes(record.result??'')).length
  const completed=sent+skipped.filter(touch=>touch>sent).length
  if(completed>=stagedTouches.length)return {...baseState,active:false,completed,total:stagedTouches.length,reason:'complete'}
  const next=stagedTouches[completed]
  const base=last?.date??new Date().toISOString()
  const nextDate=next.afterDays===0?checkedDate(today):addWorkingDays(singaporeDate(new Date(base)),next.afterDays)
  return {active:true,paused,completed,total:stagedTouches.length,next,nextDate,skipped,
    ...(paused?{pauseReason:pause?.reason,reason:'paused' as const}: {})}
}

export type SequencePreviewStep={step:number;afterDays:number;date:string;goal:LocalText;question:LocalText;
  status:'done'|'next'|'upcoming'|'stopped';stageAdjusted?:PlaybookStage}
export type SequencePreview={version?:number;name?:string;stage?:PlaybookStage;stageLabel?:string;
  state:CadenceState;steps:SequencePreviewStep[];stops:{reply:true;optout:true;won:true;lost:true;complete:true;stages:PlaybookStage[]}}

export function sequencePreview(room:Room,deal:Opportunity,lang:Lang,today=singaporeDate()):SequencePreview{
  const resolved=resolvePlaybook(room,deal)
  const current=currentUpdate(deal)
  const state=cadenceState(room,deal,today,resolved)
  const touches=cadenceFor(resolved,current?.stage)
  const records=(room.followups??[]).filter(record=>record.dealId===deal.id&&record.status==='done'
    &&['sent','no_response'].includes(record.result??''))
  let cursor=records.at(-1)?.date?singaporeDate(new Date(records.at(-1)!.date)):today
  const steps=touches.map((touch,index)=>{
    const date=touch.afterDays===0?today:addWorkingDays(cursor,touch.afterDays)
    cursor=date
    const status:SequencePreviewStep['status']=index<state.completed?'done':
      state.active&&state.next?.step===touch.step?'next':
      state.active?'upcoming':'stopped'
    return {step:touch.step,afterDays:touch.afterDays,date,goal:{...touch.goal},question:{...touch.question},
      status,...(touch.stageApplied?{stageAdjusted:touch.stageApplied}:{})}
  })
  return {version:resolved.version,name:resolved.name,stage:current?.stage,
    stageLabel:current?stageLabelFor(current.stage,lang,resolved):undefined,state,steps,
    stops:{reply:true,optout:true,won:true,lost:true,complete:true,stages:cadenceStopsFor(resolved)}}
}

function appendCadenceEvent(room:Room,deal:Opportunity,input:Omit<CadenceEvent,'id'|'dealId'|'date'>,now:Date){
  if(!room.enabled||!room.opportunities?.some(item=>item.id===deal.id)||!input.reason.trim()||input.reason.length>240)
    throw Error('Invalid cadence action')
  const events=room.cadenceEvents??[]
  if(events.length>=5000)throw Error('Too many cadence actions')
  const event:CadenceEvent={id:crypto.randomUUID(),dealId:deal.id,...input,reason:input.reason.trim(),date:now.toISOString()}
  return {...room,cadenceEvents:[...events,event]}
}
export function pauseCadence(room:Room,deal:Opportunity,reason:string,now=new Date()){
  const state=cadenceState(room,deal,singaporeDate(now),resolvePlaybook(room,deal))
  if(!state.active||state.paused)throw Error('Cadence cannot be paused')
  return appendCadenceEvent(room,deal,{action:'pause',reason},now)
}
export function resumeCadence(room:Room,deal:Opportunity,reason='Cadence resumed',now=new Date()){
  const state=cadenceState(room,deal,singaporeDate(now),resolvePlaybook(room,deal))
  if(!state.active||!state.paused)throw Error('Cadence is not paused')
  return appendCadenceEvent(room,deal,{action:'resume',reason},now)
}
export function skipCadence(room:Room,deal:Opportunity,touch:number,reason:string,now=new Date()){
  const state=cadenceState(room,deal,singaporeDate(now),resolvePlaybook(room,deal))
  if(!state.active||state.paused||state.next?.step!==touch)throw Error('Cadence step is not current')
  return appendCadenceEvent(room,deal,{action:'skip',touch,reason},now)
}

export function priorityFor(item:Pick<FollowupItem,'kind'|'dueDate'|'updateDate'|'lastOutcome'|'ownerId'>,today:string):PriorityInfo{
  const reasons:PriorityReason[]=[]
  let score=0
  if(item.kind==='reply'){score=100;reasons.push('buyer_reply')}
  else if(item.dueDate&&item.dueDate<today){
    const late=Math.max(1,Math.floor((Date.parse(today+'T00:00:00Z')-Date.parse(item.dueDate+'T00:00:00Z'))/DAY))
    score=90+Math.min(late,20);reasons.push('overdue')
  }else if(item.dueDate===today){score=80;reasons.push('due_today')}
  else if(item.dueDate){score=45;reasons.push('cadence_due')}
  else score=20
  if(item.kind!=='reply'&&item.updateDate&&staleDays(item.updateDate,today)>=14){score+=15;reasons.push('stalled_14')}
  if(item.kind!=='reply'&&!item.ownerId){score+=10;reasons.push('unassigned')}
  return {score,reasons}
}
export type WorkloadRow={ownerId:string|null;total:number;due:number;overdue:number;replies:number}
export function workloadByOwner(items:FollowupItem[],today:string):WorkloadRow[]{
  const rows=new Map<string|null,WorkloadRow>()
  const row=(ownerId:string|null)=>{const found=rows.get(ownerId);if(found)return found;const created={ownerId,total:0,due:0,overdue:0,replies:0};rows.set(ownerId,created);return created}
  for(const item of items){
    const target=row(item.ownerId??null);target.total++
    if(item.kind==='reply')target.replies++
    if(item.dueDate&&item.dueDate<=today)target.due++
    if(item.dueDate&&item.dueDate<today)target.overdue++
  }
  return [...rows.values()].sort((a,b)=>(a.ownerId===null?1:0)-(b.ownerId===null?1:0)||b.overdue-a.overdue||b.total-a.total)
}

export type Cockpit = {
  due:FollowupItem[]
  upcoming:FollowupItem[]
  undated:FollowupItem[]
  stalled:FollowupItem[]
  replies:FollowupItem[]
  priority:FollowupItem[]
  counts:{active:number;due:number;upcoming:number;stalled:number;replies:number;completedWeek:number
    attempts:number;responses:number;replyRate:number;samples:number;quotes:number;won:number;lost:number}
}

export type DailyBriefGroup='reply'|'due'|'sequence'|'stalled'
export type DailyBriefEntry={key:string;group:DailyBriefGroup;item:FollowupItem;date?:string}
export type DailyBrief={entries:DailyBriefEntry[];counts:Record<DailyBriefGroup,number>&{total:number}}

export type SalesFocusAction='review_reply'|'schedule_followup'|'prepare_followup'
export type SalesFocusChoice={role?:'owner'|'editor'|'viewer';selected?:string}

export function focusableSalesItems(cockpit:Cockpit,today:string,actorId:string|undefined,options:SalesFocusChoice={}){
  const role=options.role??'owner'
  if(role==='viewer')return []
  const actionable=[
    ...cockpit.replies,...cockpit.due.filter(item=>item.dueDate&&item.dueDate<=today),
    ...cockpit.stalled,...cockpit.undated,
  ].filter((item,index,source)=>source.findIndex(candidate=>candidate.key===item.key)===index
    && (role==='owner'||item.kind==='reply'||item.ownerId===actorId))
  return actionable.sort((a,b)=>(priorityFor(b,today).score)-(priorityFor(a,today).score)
    ||a.buyerName.localeCompare(b.buyerName)||a.key.localeCompare(b.key))
}

export function salesFocus(cockpit:Cockpit,today:string,actorId:string|undefined,options:SalesFocusChoice={}){
  const items=focusableSalesItems(cockpit,today,actorId,options)
  const role=options.role??'owner'
  const waiting=cockpit.upcoming.filter(item=>role==='owner'||item.kind==='reply'||item.ownerId===actorId).length
  const selected=items.find(candidate=>candidate.key===options.selected)
  const item=selected??items[0]
  let action:SalesFocusAction|undefined
  let mode:'act'|'clear'|'later'
  let reason:'reply'|'overdue'|'today'|'stalled'|'unscheduled'|'future'|undefined
  if(item){
    if(item.kind==='reply'){action='review_reply';reason='reply'}
    else if(!item.dueDate){
      const stale=item.updateDate ? staleDays(item.updateDate,today)>=14 : false
      action=stale?'prepare_followup':'schedule_followup';reason=stale?'stalled':'unscheduled'
    }else{action='prepare_followup';reason=item.dueDate<today?'overdue':'today'}
    mode='act'
  }else{
    mode=waiting?'later':'clear'
    reason=mode==='later'?'future':undefined
  }
  return {item,action,mode,reason,dueOn:item?.dueDate,counts:{ready:items.length,waiting}}
}

export function buildDailyBrief(cockpit:Cockpit,today:string,limit=5):DailyBrief{
  const entries:DailyBriefEntry[]=[]
  const seen=new Set<string>()
  const add=(item:FollowupItem,group:DailyBriefGroup,date?:string)=>{
    const key=item.key
    if(seen.has(key))return
    seen.add(key)
    entries.push({key,group,item,date:date??item.dueDate})
  }
  for(const item of cockpit.replies)add(item,'reply')
  for(const item of cockpit.due)add(item,'due',item.dueDate)
  for(const item of [...cockpit.due,...cockpit.upcoming,...cockpit.undated,...cockpit.stalled]){
    if(item.cadence?.active&&!item.cadence.paused&&item.cadence.next&&item.cadence.nextDate&&item.cadence.nextDate<=today)
      add(item,'sequence',item.cadence.nextDate)
  }
  for(const item of cockpit.stalled)add(item,'stalled',item.updateDate)
  const counts:DailyBrief['counts']={reply:0,due:0,sequence:0,stalled:0,total:entries.length}
  for(const entry of entries)counts[entry.group]+=1
  return {entries:entries.slice(0,limit),counts}
}

const DAY=86_400_000
const DATE=/^\d{4}-\d{2}-\d{2}$/

export function singaporeDate(now=new Date()){
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Singapore'}).format(now)
}

function checkedDate(value:string){
  if(!DATE.test(value))throw Error('Invalid follow-up date')
  const parsed=new Date(value+'T00:00:00Z')
  if(Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)throw Error('Invalid follow-up date')
  return value
}

export function addDays(value:string,days:number){
  const parsed=new Date(checkedDate(value)+'T00:00:00Z')
  parsed.setUTCDate(parsed.getUTCDate()+days)
  return parsed.toISOString().slice(0,10)
}

export function addWorkingDays(value:string,days:number){
  if(!Number.isInteger(days)||days<1||days>30)throw Error('Invalid cadence')
  let next=checkedDate(value)
  for(let added=0;added<days;){
    next=addDays(next,1)
    const weekday=new Date(next+'T00:00:00Z').getUTCDay()
    if(weekday!==0&&weekday!==6)added+=1
  }
  return next
}

function currentEvent(deal:Opportunity){return currentUpdate(deal)}

export function latestFollowup(room:Room,dealId:string,eventId:string){
  return (room.followups??[]).findLast(record=>record.dealId===dealId&&record.eventId===eventId)
}

function append(room:Room,deal:Opportunity,eventId:string,dueDate:string,status:'open'|'done',now:Date,
  details:Partial<Pick<FollowupRecord,'channel'|'result'|'simulation'|'threadId'|'draftId'|'draftVersion'|
    'subject'|'body'|'approvalDigest'|'packageDigest'|'recipientEmail'|'replyToOutreachId'|
    'stage'|'touch'|'outcomeReason'>>={}){
  const current=currentEvent(deal)
  if(!room.enabled||!current||current.id!==eventId||!room.opportunities?.some(item=>item.id===deal.id))
    throw Error('Stale follow-up')
  const records=room.followups??[]
  if(records.length>=2000)throw Error('Too many follow-ups')
  const record:FollowupRecord={id:crypto.randomUUID(),dealId:deal.id,eventId,
    playbookBase:resolvePlaybook(room,deal).base,
    dueDate:checkedDate(dueDate),status,date:now.toISOString(),...details}
  return {...room,followups:[...records,record]}
}

export function latestOutcome(room:Room,dealId:string,eventId?:string){
  const last=room.followups?.findLast(record=>record.dealId===dealId&&(!eventId||record.eventId===eventId)&&record.status==='done'&&!!record.result)
  const reply=last&&room.mailboxItems?.find(item=>item.state==='recorded'&&item.outreachId===last.id)
  return last&&reply?{...last,result:'replied' as const,replyAt:reply.receivedAt}:last
}

export function scheduleFollowup(room:Room,deal:Opportunity,eventId:string,dueDate:string,now=new Date()){
  return append(room,deal,eventId,dueDate,'open',now)
}

export function completeFollowup(room:Room,deal:Opportunity,now=new Date()){
  const current=currentEvent(deal)
  if(!current)throw Error('Closed follow-up')
  const dueDate=latestFollowup(room,deal.id,current.id)?.dueDate??singaporeDate(now)
  return append(room,deal,current.id,dueDate,'done',now)
}

export function snoozeFollowup(room:Room,deal:Opportunity,days=1,now=new Date()){
  const current=currentEvent(deal)
  if(!current||!Number.isInteger(days)||days<1||days>30)throw Error('Invalid snooze')
  const today=singaporeDate(now)
  const due=latestFollowup(room,deal.id,current.id)?.dueDate??today
  const base=due>today?due:today
  return append(room,deal,current.id,addDays(base,days),'open',now)
}

export function logOutreach(room:Room,deal:Opportunity,
  input:{channel:'email'|'whatsapp'|'call';result:FollowupOutcome;nextWorkingDays:number;reason?:OutcomeReason;now?:Date}){
  const current=currentEvent(deal)
  const now=input.now??new Date()
  if(!current)throw Error('Closed follow-up')
  const due=latestFollowup(room,deal.id,current.id)?.dueDate??singaporeDate(now)
  const priorEmails=(room.followups??[]).filter(record=>record.dealId===deal.id&&record.status==='done'
    &&record.channel==='email'&&(record.result==='sent'||record.result==='no_response'))
  const lastEmail=(room.followups??[]).findLast(record=>record.dealId===deal.id&&record.status==='done'
    &&record.channel==='email'&&(record.result==='sent'||record.result==='no_response'))
  const replyToOutreachId=lastEmail&&!['sent','no_response','won','lost'].includes(input.result)?lastEmail.id:undefined
  const touch=input.channel==='email'?Math.min(4,Math.max(1,
    (input.result==='sent'||input.result==='no_response')?priorEmails.length+1:((lastEmail?.touch??priorEmails.length)||1))):undefined
  let next=append(room,deal,current.id,due,'done',now,{channel:input.channel,result:input.result,
    stage:current.stage,...(touch?{touch}:{}),
    ...(input.reason&&['replied','sample_requested','quotation_requested','won','lost'].includes(input.result)
      ?{outcomeReason:input.reason}:{}),
    ...(replyToOutreachId?{replyToOutreachId}: {})})
  if(input.result!=='won'&&input.result!=='lost'){
    next=append(next,deal,current.id,addWorkingDays(singaporeDate(now),input.nextWorkingDays),'open',now)
  }
  return next
}

export function recordSimulatedOutreach(room:Room,deal:Opportunity,input:{
  threadId:string;draftId:string;draftVersion:number;subject:string;body:string;approvalDigest:string;
  packageDigest:string;recipientEmail?:string|null;nextWorkingDays?:number;now?:Date}){
  const current=currentEvent(deal)
  const now=input.now??new Date()
  if(!current||!room.opportunities?.some(item=>item.id===deal.id))throw Error('Stale opportunity')
  if(!room.enabled||input.draftVersion<0||!input.subject.trim()||!input.body.trim()
    ||!/^[a-f0-9]{64}$/.test(input.approvalDigest)||!/^[a-f0-9]{64}$/.test(input.packageDigest))throw Error('Invalid package')
  const due=latestFollowup(room,deal.id,current.id)?.dueDate??singaporeDate(now)
  const priorEmails=(room.followups??[]).filter(record=>record.dealId===deal.id&&record.status==='done'
    &&record.channel==='email'&&(record.result==='sent'||record.result==='no_response'))
  let next=append(room,deal,current.id,due,'done',now,{channel:'email',result:'sent',
    stage:current.stage,touch:Math.min(4,priorEmails.length+1),
    simulation:true,threadId:input.threadId,draftId:input.draftId,draftVersion:input.draftVersion,
    subject:input.subject,body:input.body,approvalDigest:input.approvalDigest,packageDigest:input.packageDigest,
    ...(input.recipientEmail?{recipientEmail:input.recipientEmail}: {})})
  next=append(next,deal,current.id,addWorkingDays(singaporeDate(now),input.nextWorkingDays??3),'open',now)
  return next
}

export function markReplyOutcome(room:Room,deal:Opportunity,now=new Date()){
  const current=currentEvent(deal)
  if(!current)return room
  const records=room.followups??[]
  const lastEmail=records.findLast(record=>record.dealId===deal.id&&record.status==='done'
    &&record.channel==='email'&&(record.result==='sent'||record.result==='no_response'))
  if(!lastEmail)return room
  const replied=records.findLast(record=>record.dealId===deal.id&&record.status==='done'
    &&record.result&&!['sent','no_response'].includes(record.result))
  if(replied&&Date.parse(replied.date)>=Date.parse(lastEmail.date))return room
  return append(room,deal,current.id,lastEmail.dueDate,'done',now,{channel:'email',result:'replied',
    stage:current.stage,...(lastEmail.touch?{touch:lastEmail.touch}:{}),replyToOutreachId:lastEmail.id})
}

function staleDays(value:string,today:string){
  const then=Date.parse(value.slice(0,10)+'T00:00:00Z')
  const now=Date.parse(today+'T00:00:00Z')
  return Number.isFinite(then)&&Number.isFinite(now)?Math.max(0,Math.floor((now-then)/DAY)):0
}

export function buildCockpit(room:Room,buyers:Buyer[],threads:Thread[],today:string,lang:Lang):Cockpit{
  const activeDealIds=new Set(buyers.filter(buyer=>!isSampleBuyer(buyer))
    .flatMap(buyer=>scopedDeals(room,buyer).map(deal=>deal.id)))
  checkedDate(today)
  const due:FollowupItem[]=[]
  const upcoming:FollowupItem[]=[]
  const undated:FollowupItem[]=[]
  const stalled:FollowupItem[]=[]
  const replies:FollowupItem[]=[]
  let active=0

  for(const buyer of buyers){
    if(isSampleBuyer(buyer))continue
    if(buyer.eligibility!=='accepted'||buyer.unclassified||!buyer.version)continue
    for(const deal of scopedDeals(room,buyer)){
      const update=currentUpdate(deal)
      if(!update||update.stage==='won'||update.stage==='lost')continue
      const last=latestOutcome(room,deal.id)
      const lastSimulation=(room.followups??[]).findLast(record=>record.dealId===deal.id&&record.simulation)
      if(last?.result==='won'||last?.result==='lost')continue
      active+=1
      const state=latestFollowup(room,deal.id,update.id)
      if(state?.status==='done')continue
      const playbook=resolvePlaybook(room,deal)
      const item:FollowupItem={key:'deal:'+deal.id,kind:'followup',buyerId:buyer.id,buyerName:buyer.name,
        dealId:deal.id,dealName:deal.name,eventId:update.id,stage:update.stage,updateDate:update.date,
        dueDate:state?.dueDate,action:strategy(update,lang,undefined,playbook).action,evidence:update.note,
        lastOutcome:last?.result,lastChannel:last?.channel,lastContact:last?.date,
        lastOutcomeReason:last?.outcomeReason,
        replyAt:last&&'replyAt' in last?last.replyAt:undefined,
        lastSimulation:!!lastSimulation,lastDraftVersion:lastSimulation?.draftVersion,ownerId:deal.ownerId,
        playbookVersion:playbook.version,playbookName:playbook.name,
        playbookBase:last?.playbookBase??playbook.base,
        cadence:cadenceState(room,deal,today,playbook)}
      if(state){
        if(state.dueDate<=today)due.push(item)
        else upcoming.push(item)
      }else if(staleDays(update.date,today)>=14)stalled.push(item)
      else undated.push(item)
    }
  }

  for(const thread of threads){
    const result=thread.plan?.assistant
    const review=result?.reply
    if(!review||!(review.blocked||review.unresolved||review.hold))continue
    const buyerId=thread.plan?.buyerId??result?.buyerId
    const buyer=buyers.find(item=>item.id===buyerId&&item.eligibility==='accepted'&&!item.unclassified&&item.version)
    if(!buyer||result?.versions[buyer.id]!==buyer.version)continue
    replies.push({key:'reply:'+thread.id,kind:'reply',buyerId:buyer.id,buyerName:buyer.name,threadId:thread.id,
      action:lang==='zh'?'核對寄件買家同回覆訊號':'Review the sender and reply signals',
      evidence:review.hold==='optout'?(lang==='zh'?'買家要求停止聯絡':'Buyer asked to stop contact'):
        review.hold==='conflict'?(lang==='zh'?'回覆有矛盾':'The reply contains a conflict'):
        (lang==='zh'?'回覆未有足夠資料完成分析':'The reply needs more review')})
  }

  const byBuyer=(a:FollowupItem,b:FollowupItem)=>a.buyerName.localeCompare(b.buyerName)||
    (a.dealName??'').localeCompare(b.dealName??'')
  due.sort((a,b)=>(a.dueDate??'').localeCompare(b.dueDate??'')||byBuyer(a,b))
  upcoming.sort((a,b)=>(a.dueDate??'').localeCompare(b.dueDate??'')||byBuyer(a,b))
  undated.sort(byBuyer)
  stalled.sort(byBuyer)
  replies.sort(byBuyer)
  const ranked=(items:FollowupItem[])=>items.map(item=>({...item,priority:priorityFor(item,today)}))
  const priority=[...due,...upcoming,...undated,...stalled,...replies].map(item=>({...item,priority:priorityFor(item,today)}))
    .sort((a,b)=>(b.priority?.score??0)-(a.priority?.score??0)||byBuyer(a,b)).slice(0,8)

  const earliest=addDays(today,-6)
  const completedWeek=new Set((room.followups??[]).flatMap(record=>{
    if(!activeDealIds.has(record.dealId)||record.status!=='done')return []
    const instant=new Date(record.date)
    if(!Number.isFinite(instant.getTime()))return []
    const day=singaporeDate(instant)
    return day>=earliest&&day<=today?[record.dealId]:[]
  })).size

  const outcomes=new Map<string,FollowupOutcome>()
  for(const buyer of buyers){
    if(isSampleBuyer(buyer))continue
    for(const deal of scopedDeals(room,buyer)){
      const result=latestOutcome(room,deal.id)?.result
      if(result)outcomes.set(deal.id,result)
    }
  }
  const values=[...outcomes.values()]
  const attempts=values.length
  const responses=values.filter(result=>!['sent','no_response'].includes(result)).length
  const replyRate=attempts?Math.round(responses/attempts*100):0
  return {due:ranked(due),upcoming:ranked(upcoming),undated:ranked(undated),stalled:ranked(stalled),replies:ranked(replies),priority,
    counts:{active,due:due.length+replies.length,upcoming:upcoming.length,stalled:stalled.length,
      replies:replies.length,completedWeek,attempts,responses,replyRate,
      samples:values.filter(result=>result==='sample_requested').length,
      quotes:values.filter(result=>result==='quotation_requested').length,
      won:values.filter(result=>result==='won').length,
      lost:values.filter(result=>result==='lost').length}}
}
