import type { PilotPlan, PreparedEmail, StudioCommand } from '../../../studio-pilot/contracts'
import type { Lang, Memory, ProjectData } from './model'
import { type Room, type Thread, projectBuyers, revise } from './session'
import { message } from './route'
import { detectMemory } from './brand'
import { canonicalPreference, preferenceText } from './preferences'
import { protectedDraft } from './pilot-flow'
import { captureNote } from './relationship'

export function openPrepared(thread:Thread,room:Room,projects:ProjectData[],email:PreparedEmail,canWrite:boolean):Thread{
  const buyer=projectBuyers(room,projects).find(row=>row.id===email.buyerId)
  if(!buyer||buyer.version!==thread.plan?.assistant?.versions[email.buyerId]){
    return {...thread,stage:'blocked',blockedBy:'stale',requestedBuyer:email.buyerId}
  }
  const next=protectedDraft(thread,room,buyer,canWrite,email.kind)
  if(next.stage!=='draft'||!next.working)return next
  const draft=next.working
  const existing=[thread.working,...Object.values(thread.pending??{})].find(item=>item?.id===draft.id)
  // The result is a proposal. Opening another tab or re-asking must never
  // overwrite the seller's own working copy.
  if(existing)return next
  const generated={subject:email.subject,body:email.body}
  return {...next,working:{...draft,...generated,generated,needsReview:true,confirmedHash:undefined}}
}

function suggestion(room:Room,lang:Lang,text:string,short:boolean):Memory|undefined{
  if(!room.enabled)return
  const item=short?{text:preferenceText.short[lang]}:detectMemory(text,lang)
  if(!item)return
  const candidate=canonicalPreference({...item,id:crypto.randomUUID(),date:new Date().toISOString()},lang)
  if(candidate&&!room.memories.some(m=>m.text===candidate.text))return candidate
}

/** Display verified work. Never infer success from the UI stage or from model text. */
export function applyTurn(thread:Thread,room:Room,projects:ProjectData[],lang:Lang,text:string,plan:PilotPlan,
  canWrite:boolean,command?:StudioCommand):Thread{
  const result=plan.assistant
  if(!result)throw new Error('Missing assistant result')
  const {revision,...fields}=plan.brief
  const revised=revise(thread,{...fields,channel:fields.channel})
  const next=command?.kind==='source'?revised:message(revised,{by:'user',text})
  const drafting=result.steps.find(s=>['draft','objection','followup'].includes(s.action)&&!['paused','cancelled','blocked'].includes(s.status))
  const withSource=thread.source||(command?.kind==='source'&&!(thread.sourceIds?.length??0))
  const blockedBy=result.blockedBy
  const proposed=command?undefined:suggestion(room,lang,text,result.rememberShort)
  const documentStep=result.steps.find(step=>step.action==='document')
  const awaitingSource=result.view==='document'&&documentStep?.status==='choice'&&documentStep.reason==='select_source'
  // Resuming the email is independent of accepting or dismissing a pending preference.
  const keepPending=room.enabled&&(command?.kind==='resume'||result.resume)
  let output:Thread={
    ...next,plan,brief:{...plan.brief,revision},stage:result.view,selected:result.order,source:withSource,
    citationVersion:result.sourceVersion,activeId:plan.buyerId,requestedBuyer:blockedBy?plan.buyerId:undefined,
    lastDealEvent:undefined,compose:command?thread.compose:'',awaitingSource,blockedBy,
    lastSearch:result.steps.some(s=>s.action==='research'),chains:result.view==='gap',
    intention:drafting?.action==='followup'?'followup':!drafting&&result.steps.some(s=>s.action==='meeting')?'meeting':'email',
    objection:drafting?.action==='objection',proposal:proposed??(keepPending?thread.proposal:undefined),
  }
  if(thread.meeting||thread.previousMeetings?.length){
    const notes=[...(thread.meeting?[thread.meeting]:[]),...(thread.previousMeetings??[])]
    output.meeting=notes.find(n=>n.buyerId===output.activeId)
    output.previousMeetings=notes.filter(n=>n.buyerId!==output.activeId)
  }
  if(result.review?.kind==='capture'&&plan.buyerId){
    output.meeting=captureNote(room.brand,plan.buyerId,result.versions[plan.buyerId],text,result.review,lang)
  }
  if(result.view==='draft'){
    if(result.emails.length){
      for(const email of result.emails.slice().reverse()){
        output=openPrepared(output,room,projects,email,canWrite)
        if(output.stage==='blocked')break
      }
    }else if(output.working){
      output={...output,activeId:output.working.buyerId}
    }else output={...output,stage:'recipient'}
  }
  return output
}
