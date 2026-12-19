import type { Action, PilotPlan } from '../../../studio-pilot/contracts'
import type { Buyer, Draft, Lang, Memory, ProjectData } from './model'
import { classifyPreference, canonicalPreference } from './preferences'
import { chooseChannel, handleRequest, marketKey, prepareDraft, usableBuyers } from './route'
import { revise, start, type Room, type Thread } from './session'
import { eligibleBuyers } from './guide'
import { isLocalSalesPlan } from './sales-recommendation'
import { isLocalPostCallPlan } from './post-call'
import { isLocalProposalBriefPlan } from './proposal-brief'

export function chatDefaults(room:Room, personal:Memory[]=[]){
  const t=start(room)
  if(!room.enabled)return t
  const preferences=[...room.memories,...personal].map(m=>classifyPreference(m.text))
  const language=preferences.find(p=>p?.key==='language')
  const length=preferences.find(p=>p?.key==='length')
  if(language?.key==='language')t.brief.language=language.value
  if(length?.key==='length')t.brief.concise=length.value==='short'
  return t
}

export function protectedDraft(thread:Thread,room:Room,buyer:Buyer,canWrite:boolean,kind:NonNullable<Draft['kind']>):Thread {
  if(!canWrite||buyer.eligibility!=='accepted'||buyer.unclassified){
    return {...thread,stage:'blocked',requestedBuyer:buyer.id,blockedBy:canWrite?'eligibility':'access'}
  }
  const next=prepareDraft(thread,room,buyer,kind==='objection',kind==='followup')
  const working=next.working!
  if((working.buyerVersion&&working.buyerVersion!==buyer.version)||
     (working.sourceVersion&&working.sourceVersion!==thread.citationVersion)){
    return {...thread,stage:'blocked',requestedBuyer:buyer.id,blockedBy:'stale'}
  }
  return {...next,requestedBuyer:undefined,blockedBy:undefined,working:{...working,buyerVersion:buyer.version,
    sourceVersion:working.sourceVersion??(thread.source?thread.citationVersion:undefined)}}
}

export function updateSteps(t:Thread):Thread{
  if(!t.plan||t.plan.assistant||isLocalSalesPlan(t.plan)||isLocalPostCallPlan(t.plan)||isLocalProposalBriefPlan(t.plan))return t
  const done=new Set<string>()
  const steps=t.plan.steps.map(step=>{
    const state=(status:typeof step.status,reason?:string)=>{
      if(status==='done')done.add(step.id)
      return {...step,status,reason}
    }
    if(step.action==='document')return t.source?state('done'):state('choice','select_source')
    if(step.action==='research'||step.status==='blocked')return step
    if(step.requires.some(id=>!done.has(id)))return state('choice','awaiting_previous_step')
    if(step.action==='compare')return state(t.selected.length?'done':'choice')
    if(['draft','objection','followup'].includes(step.action)){
      if(t.blockedBy)return state('blocked',t.blockedBy)
      if(t.stage==='draft'&&t.working)return state('done')
      return state('choice','select_buyer')
    }
    return state(t.stage==='clarify'?'choice':'done')
  })
  return {...t,plan:{...t.plan,steps,brief:t.brief,decision:steps.find(s=>s.status==='choice')?.action??t.stage}}
}

export function continueSource(t:Thread,room:Room,projects:ProjectData[]):Thread{
  const project=projects.find(p=>p.brand.id===room.brand.id)
  if((t.sourceIds?.length??0)>0&&!t.source)return {...t,stage:'document',awaitingSource:false}
  if(!project?.source||!t.source)return {...t,source:false,stage:'document',awaitingSource:true}
  const confirmed={...t,awaitingSource:false,citationVersion:project.source.version}
  if(!t.plan?.steps.some(step=>step.action==='compare'))return updateSteps({...confirmed,stage:'document'})
  const pool=usableBuyers(room,projects,t.brief)
  return updateSteps(t.brief.channel?chooseChannel(confirmed,pool,t.brief.channel):
    {...confirmed,stage:pool.length?'choose':'unavailable'})
}

function kindFor(action:Action|undefined):NonNullable<Draft['kind']>{
  return action==='followup'||action==='objection'?action:'intro'
}

/** Combine validated operations with the existing one-turn UI. The client cannot admit
 * a provider job. Scope and eligibility are also checked by the API on every save. */
export function resolvePilot(thread:Thread,room:Room,projects:ProjectData[],lang:Lang,text:string,
  plan:PilotPlan,canWrite:boolean):Thread{
  const local=handleRequest(thread,room,projects,lang,text)
  const {product,market,count,channel,language,email,concise}=plan.brief
  const briefChange=revise(thread,{market,product,count,channel,language,email,concise})
  const proposal=local.proposal&&canonicalPreference(local.proposal,lang)
  const actions=plan.steps.map(s=>s.action)
  const has=(action:Action)=>actions.includes(action)
  const write=actions.find(a=>['draft','objection','followup'].includes(a))
  const base:Thread={...briefChange,log:local.log,title:local.title,compose:'',plan,proposal,
    requestedBuyer:undefined,blockedBy:undefined,awaitingSource:false,lastSearch:has('research')}
  const pool=usableBuyers(room,projects,base.brief)
  const target=pool.find(b=>b.id===plan.buyerId)
  const ready=(t:Thread)=>updateSteps(t)
  if(local.stage==='blocked')return ready({...base,stage:'blocked'})
  if(local.stage==='list'||local.stage==='profile')return ready({...base,stage:local.stage})
  if(local.stage==='gap')return ready({...base,stage:'gap'})
  if(has('document')){
    if(!thread.source&&!(thread.sourceIds?.length??0))return ready({...base,source:false,stage:'document',awaitingSource:true})
    if(!thread.source)return ready({...base,source:false,stage:'document',awaitingSource:false})
    return continueSource(base,room,projects)
  }
  if(has('report'))return ready({...base,stage:'report'})
  if(thread.stage==='draft'&&thread.working&&product!==thread.brief.product&&market===thread.brief.market
    &&count===thread.brief.count&&channel===thread.brief.channel&&!target){
    return ready({...base,stage:'draft',activeId:thread.working.buyerId,selected:thread.selected})
  }
  if(has('meeting')){
    return ready({...base,intention:'meeting',stage:target?'meeting':'recipient',activeId:target?.id})
  }
  if(/另一間|另外嗰間|\bthe other (?:one|company|buyer)\b/i.test(text)&&!write){
    const rest=pool.filter(b=>thread.selected.includes(b.id)&&b.id!==thread.activeId)
    if(rest.length===1)return ready({...base,stage:'shortlist',activeId:rest[0].id,
      selected:[rest[0].id,...thread.selected.filter(id=>id!==rest[0].id)]})
    return ready({...base,stage:'recipient',activeId:undefined})
  }
  if(has('compare')){
    const named=pool.filter(b=>text.toLowerCase().includes(b.name.toLowerCase()))
    if(named.length>=2)return ready({...revise(base,{count:named.length,channel:undefined}),
      selected:named.map(item=>item.id),activeId:undefined,stage:'shortlist'})
    if(target&&!write&&named.length===1)return ready({...revise(base,{count:1,channel:target.channel}),
      selected:[target.id],activeId:target.id,stage:'shortlist'})
    if(!pool.length)return ready({...base,stage:'unavailable'})
    if(!base.brief.channel&&(!thread.selected.length||thread.brief.channel))return ready({...base,stage:'choose'})
    const list=eligibleBuyers(pool,base.brief.channel)
    const reuse=thread.brief.channel===base.brief.channel&&marketKey(thread.brief.market)===marketKey(market)&&thread.brief.product===product
    const ordered=reuse?thread.selected.filter(id=>list.some(b=>b.id===id)):[]
    const selected=[...new Set([...ordered,...list.map(b=>b.id)])].slice(0,count)
    return ready({...base,selected,activeId:undefined,stage:selected.length?'shortlist':'unavailable'})
  }
  if(write||thread.stage==='recipient'&&target){
    if(!canWrite)return ready({...base,stage:'blocked',blockedBy:'access'})
    if(!target)return ready({...base,stage:'recipient',intention:write==='followup'?'followup':'email',
      objection:write==='objection',activeId:undefined})
    if(!write&&thread.intention==='meeting')return ready({...base,stage:'meeting',activeId:target.id})
    if(plan.steps.some(s=>s.action===write&&s.status==='blocked')){
      return ready({...base,stage:'blocked',requestedBuyer:target.id,blockedBy:'eligibility'})
    }
    const purpose=write??(thread.objection?'objection':thread.intention==='followup'?'followup':'draft')
    return ready(protectedDraft(base,room,target,canWrite,kindFor(purpose)))
  }
  if(thread.stage==='draft'&&thread.working&&(local.stage==='draft'||proposal||base.brief.revision!==thread.brief.revision)){
    return ready({...base,stage:'draft',activeId:thread.working.buyerId})
  }
  if(local.stage==='document'&&(thread.source||(thread.sourceIds?.length??0)>0))return ready({...base,stage:'document'})
  if(has('research'))return ready({...base,stage:pool.length?'choose':'unavailable'})
  if(target)return ready({...base,stage:'shortlist',selected:[target.id],activeId:target.id})
  return ready({...base,stage:'clarify'})
}
