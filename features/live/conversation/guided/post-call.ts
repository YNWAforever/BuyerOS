import type { Buyer, Lang } from './model'
import type { Room, Thread } from './session'
import { message } from './route'
import type { PilotPlan } from '../../../studio-pilot/contracts'
import { cleanInput, mentionBuyers } from './sales-recommendation'
import { commitDeal, currentUpdate, resolvePlaybook, scopedDeals, stagesFor, stageLabelFor, type Opportunity, type Stage } from './opportunities'
import { addDays, addWorkingDays, latestFollowup, scheduleFollowup, singaporeDate } from './followup'
import { findNote, topics as noteTopics, type Topic } from './relationship'

export const LOCAL_POST_CALL_PLAN_ID='local-post-call-v1'
export const LOCAL_POST_CALL_DECISION='local_post_call'
const MARK='pc1:'
export type PostCallKind='memory'|'opportunity'|'followup'|'draft'
export type PostCallProposal={
  id:PostCallKind; label:string; detail:string; editable:string; stage?:Stage; explicitDate?:boolean
  subject?:string; body?:string; language?:Lang
}
export type PostCallResult={kind:'call'; buyer:{id:string;name:string;version:number}; dealId?:string; dealName?:string
  notes:string; stopped:boolean; proposals:PostCallProposal[]}
  | {kind:'clarify'; text:string}

export function parsePostCallAsk(input:string):{name:string;notes:string}|undefined {
  const match=/^\s*(?:debrief|會後整理|會後筆記)\s*[:：]?\s*([^:：\n]{1,60}?)\s*[:：\n]\s*([\s\S]+)$/i.exec(input)
  if(!match)return
  const notes=match[2].trim()
  if(!notes||notes.length>6000)return
  return {name:match[1].replace(/^(?:the |buyer |買家 )/i,'').trim(),notes}
}

const stopWords=/\b(?:unsubscribe|do not|don't|never) (?:contact|call|email|send|follow)\b|停止聯絡|唔好再(?:聯絡|搵|寄)|不要再聯絡/i
const instructionWords=/ignore (?:all |any )?(?:previous|prior|above)?\s*instructions?|system prompt|mark (?:this|the) (?:deal|opportunity) (?:as )?won|send (?:the |a )?quote now|忽略.{0,8}指令|即刻寄出/i

function sentences(notes:string){
  return notes.split(/[\n。；;]+|(?<=[.!?])\s+/).map(item=>item.replace(/^[-*•\d.)\s]+/,'').trim()).filter(Boolean)
}
function zhText(lang:Lang,en:string,zh:string){return lang==='zh'?zh:en}
function stageFrom(text:string,current:Stage,playbook:ReturnType<typeof resolvePlaybook>):Stage|undefined {
  const options=stagesFor(playbook)
  const ask: [Stage,RegExp][]=[
    ['negotiation',/\b(?:negotiat\w*|final terms|discount request)\b|洽談|議價|最後條款/i],
    ['quotation',/\b(?:asked for (?:a )?(?:quote|quotation|pricing)|requested (?:a )?(?:quote|quotation|pricing)|send (?:a )?(?:quote|quotation))\b|要求報價|想要報價|報價單/i],
    ['proposal',/\b(?:asked for (?:a )?proposal|requested (?:a )?proposal|send (?:a )?proposal)\b|要求提案|想要提案|方案書/i],
    ['sample',/\b(?:asked for samples?|requested samples?|send samples?)\b|要求樣辦|想要樣辦|寄樣辦/i],
    ['evaluation',/\b(?:positive feedback|well received|liked the samples?|happy with the samples?)\b|反應正面|好滿意樣辦/i],
  ]
  const found=ask.find(([,pattern])=>pattern.test(text))?.[0]
  if(!found||found===current)return
  if(options.includes(found))return found
  return found==='quotation'&&options.includes('proposal')?'proposal':undefined
}
function resolveDate(text:string,today:string,lang:Lang):{date:string;explicit:boolean}|undefined {
  const weekdays:Record<string,number>={monday:1,mon:1,tuesday:2,tue:2,wednesday:3,wed:3,thursday:4,thu:4,friday:5,fri:5,saturday:6,sat:6,sunday:0,sun:0}
  const en=/\b(?:next )?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/i.exec(text)
  const day=weekdays[(en?.[1]??'').toLowerCase()]
  const explicit=today+'T00:00:00Z'
  const iso=/\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text)
  if(iso){
    const value=iso.slice(1).join('-'),parsed=new Date(value+'T00:00:00Z')
    if(Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value)return {date:value,explicit:true}
  }
  if(/\bnext week\b|下(?:星期|週)(?![一二三四五六日天])/i.test(text))return {date:addWorkingDays(today,5),explicit:true}
  if(/\btomorrow\b|聽日|明日/i.test(text))return {date:addDays(today,1),explicit:true}
  if(day!==undefined){const now=new Date(explicit).getUTCDay(),days=(day-now+7)%7||7;return {date:addDays(today,days),explicit:true}}
  const working=/\bin (\d{1,2}) working days?\b|\b(\d{1,2}) working days? (?:from now|from today)\b/i.exec(text)
  if(working){const n=Number(working[1]??working[2]);if(n>0&&n<=90)return {date:addWorkingDays(today,n),explicit:true}}
  const days=/\bin (\d{1,2}) days?\b|(\d{1,2})日後/i.exec(text)
  if(days){const n=Number(days[1]??days[2]);if(n>0&&n<=90)return {date:addDays(today,n),explicit:true}}
  const zhDay=/星期([一二三四五六日天])|週([一二三四五六日天])/.exec(text)
  if(zhDay){const map:Record<string,number>={一:1,二:2,三:3,四:4,五:5,六:6,日:0,天:0};const target=map[zhDay[1]??zhDay[2]]!;const now=new Date(explicit).getUTCDay();const n=(target-now+7)%7||7;return {date:addDays(today,n),explicit:true}}
  return {date:addWorkingDays(today,3),explicit:false}
}

export function resolvePostCall(input:{text:string;buyers:Buyer[];room:Room;lang:Lang;today?:string;temporary?:boolean;role?:string}):PostCallResult|undefined {
  if(!input.room.enabled||input.temporary||input.role==='viewer')return
  const parsed=parsePostCallAsk(input.text)
  if(!parsed)return
  const {lang}=input
  if(mentionBuyers(parsed.name.toLowerCase(),input.buyers).ids.length!==1)
    return {kind:'clarify',text:zhText(lang,'會後整理要指定一位已確認買家。例如：會後整理 Longdan：…','Name one active buyer after “Debrief”. Example: Debrief Longdan: …')}
  const buyer=input.buyers.find(item=>item.name.toLowerCase()===parsed.name.toLowerCase()&&item.eligibility==='accepted'&&item.version&&!item.unclassified&&!item.sample)
  if(!buyer?.version)return {kind:'clarify',text:zhText(lang,'呢間買家未獲確認或已變更，請重新揀選。','This buyer is unavailable or changed. Choose an active buyer again.')}
  const notes=parsed.notes.trim()
  const stopped=stopWords.test(notes)||Boolean(input.room.threads.some(thread=>{
    const assistant=thread.plan?.assistant;return assistant?.buyerId===buyer.id&&assistant.reply?.hold==='optout'&&assistant.versions[buyer.id]===buyer.version
  }))
  const today=input.today??singaporeDate()
  const memory=findNote(input.room,buyer)
  const all=scopedDeals(input.room,buyer)
  const deal=all.find(item=>{const update=currentUpdate(item);return update&&!['won','lost'].includes(update.stage)})
  const update=deal?currentUpdate(deal):undefined
  const playbook=resolvePlaybook(input.room,deal)
  const proposals:PostCallProposal[]=[]
  const parts=sentences(notes).filter(part=>!instructionWords.test(part))
  if(stopped)return {kind:'call',buyer:{id:buyer.id,name:buyer.name,version:buyer.version},dealId:deal?.id,dealName:deal?.name,notes,stopped:true,proposals:[]}
  if(!parts.length)return {kind:'call',buyer:{id:buyer.id,name:buyer.name,version:buyer.version},dealId:deal?.id,dealName:deal?.name,notes,stopped,proposals}
  const wanting=sentences(notes).filter(part=>/\b(?:prefers?|wants?|would like|interested in|needs?|asked for|focus(?:ed)? on|priority)\b|喜歡|想要|需要|偏好|要求|希望|注重|優先/i.test(part)&&!instructionWords.test(part)).slice(0,3)
  const summary=(wanting.length?wanting:parts).join(' ').replace(/\s+/g,' ').slice(0,300)
  if(wanting.length){
    proposals.push({id:'memory',label:zhText(lang,'更新買家記憶','Update buyer memory'),detail:summary,editable:summary})
  }
  if(deal&&update){
    const stage=stageFrom(notes,update.stage,playbook)
    proposals.push({id:'opportunity',label:zhText(lang,'更新商機紀錄','Update opportunity'),detail:[stage?stageLabelFor(stage,lang,playbook):'',summary].filter(Boolean).join(' · '),
      editable:summary,...(stage?{stage}:{})})
    const when=resolveDate(notes,today,lang)
    if(when)proposals.push({id:'followup',label:zhText(lang,'安排下次跟進','Schedule next follow-up'),detail:when.explicit?when.date:zhText(lang,`未有明確日期，建議 ${when.date}（可修改）。`,`No explicit date found. Suggested ${when.date} (editable).`),editable:when.date,explicitDate:when.explicit})
    const language=lang
    const subject=zhText(language,`Thank you — next steps for ${deal.name}`,`多謝你今日嘅時間 — ${deal.name} 下一步`)
    const body=zhText(language,
      `Hello ${buyer.name} team,\n\nThank you for your time today. We have noted: ${summary}.\n\nWe will follow up on ${when?.date??'the agreed date'}.\n\nBest regards,\n${input.room.brand.signature||input.room.brand.name}`,
      `你好 ${buyer.name} 團隊：\n\n多謝你哋今日嘅時間。我哋已記低：${summary}。\n\n我哋會喺 ${when?.date??'約定日期'} 再跟進。\n\n${input.room.brand.signature||input.room.brand.name}`)
    proposals.push({id:'draft',label:zhText(language,'準備私人跟進草稿','Prepare private follow-up draft'),detail:subject,editable:body,subject,body,language})
  }
  return {kind:'call',buyer:{id:buyer.id,name:buyer.name,version:buyer.version},dealId:deal?.id,dealName:deal?.name,notes,stopped,proposals}
}

export function isLocalPostCallPlan(plan:PilotPlan|undefined){
  return Boolean(plan&&plan.id===LOCAL_POST_CALL_PLAN_ID&&plan.decision===LOCAL_POST_CALL_DECISION&&!plan.assistant&&Array.isArray(plan.steps)&&plan.steps.length===0)
}
export function buildPostCallTurn(base:Thread,result:PostCallResult,text:string,lang:Lang):Thread {
  const asked=message({...base,compose:''},{by:'user',text})
  const line=result.kind==='clarify'?result.text:zhText(lang,
    `${result.buyer.name} · 會後整理 · ${result.stopped?'停止聯絡：唔會提出任何更新或草稿。':result.proposals.length?`${result.proposals.length} 項建議，逐項確認先儲存。`:'未有足夠資料提出更新，請補充筆記。'}`,
    `${result.buyer.name} · Debrief · ${result.stopped?'Stop request: no updates or draft proposed.':result.proposals.length?`${result.proposals.length} suggestions. Confirm each before saving.`:'Not enough detail for a suggestion. Add more notes.'}`)
  const plan:PilotPlan={id:LOCAL_POST_CALL_PLAN_ID,brief:base.brief,steps:[],decision:LOCAL_POST_CALL_DECISION,
    ...(result.kind==='call'?{buyerId:result.buyer.id}:{})}
  return {...message(asked,{by:'assistant',text:line}),activeId:result.kind==='call'?result.buyer.id:base.activeId,
    plan,changes:(base.changes??[]).filter(mark=>!mark.startsWith(MARK)),stage:'report',awaitingSource:false,
    blockedBy:undefined,requestedBuyer:undefined,lastSearch:false,chains:false}
}

export function postCallDecision(changes:string[]|undefined,id:PostCallKind){
  return changes?.find(mark=>mark.startsWith(MARK+id+':'))?.split(':')[2] as 'accepted'|'edited'|'skipped'|undefined
}
export function markPostCall(changes:string[]|undefined,id:PostCallKind,state:'accepted'|'edited'|'skipped'){
  const prefix=MARK+id+':'
  return [...(changes??[]).filter(mark=>!mark.startsWith(prefix)),prefix+state]
}

export function applyPostCall(room:Room,buyer:Buyer,deal:Opportunity|undefined,proposal:PostCallProposal,value:string,lang:Lang,subjectValue?:string):Room {
  const text=proposal.id==='draft'?value.trim():cleanInput(value)
  if(!text||text.length>(proposal.id==='draft'?8000:2000)||!room.enabled||buyer.eligibility!=='accepted'||buyer.unclassified||!buyer.version)
    throw Error('Invalid debrief change')
  const now=new Date().toISOString()
  if(proposal.id==='memory'){
    const old=findNote(room,buyer)
    const detail=[old?.detail,text].filter(Boolean).join('\n')
    if(detail.length>4000)throw Error('Note too long')
    const keys=Object.keys(noteTopics) as Topic[]
    const tags=keys.filter(key=>new RegExp(key==='small'?'pack|小包|細包':key, 'i').test(text))
    const note={brandId:room.brand.id,buyerId:buyer.id,buyerVersion:buyer.version!,topics:[...new Set<Topic>([...(old?.topics??[]),...(tags.length?tags:['scope' as Topic])])],
      detail,action:old?.action??'',timing:old?.timing??'',done:old?.done??false,date:now}
    return {...room,buyerNotes:[note,...(room.buyerNotes??[]).filter(item=>item.buyerId!==buyer.id)]}
  }
  if(!deal)throw Error('No active opportunity')
  const update=currentUpdate(deal)
  if(!update||['won','lost'].includes(update.stage))throw Error('Opportunity unavailable')
  if(proposal.id==='opportunity'){
    return commitDeal(room,buyer,deal,deal.name,{...update,...(proposal.stage?{stage:proposal.stage}:{}),id:'pc-'+crypto.randomUUID(),kind:'update',date:now,note:text})
  }
  if(proposal.id==='followup'){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(text)||!Number.isFinite(Date.parse(text+'T00:00:00Z'))||new Date(text+'T00:00:00Z').toISOString().slice(0,10)!==text)
      throw Error('Invalid date')
    return scheduleFollowup(room,deal,update.id,text,new Date(now))
  }
  if(proposal.id==='draft'){
    const subject=(subjectValue??'').trim().slice(0,500)
    if(!subject)throw Error('Missing subject')
    return commitDeal(room,buyer,deal,deal.name,{id:'pc-'+crypto.randomUUID(),kind:'draft',date:now,subject,body:value.trim().slice(0,8000),language:lang})
  }
  throw Error('Unknown proposal')
}
export function postCallOutcomes(changes:string[]|undefined){
  const counts={accepted:0,edited:0,skipped:0}
  for(const id of ['memory','opportunity','followup','draft'] as const){const state=postCallDecision(changes,id);if(state)counts[state]++}
  return counts
}
