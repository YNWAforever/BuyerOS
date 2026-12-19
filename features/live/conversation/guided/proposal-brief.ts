import type { Buyer, Lang } from './model'
import type { Room, Thread } from './session'
import type { PilotPlan } from '../../../studio-pilot/contracts'
import { isSampleBuyer } from './model'
import { cleanInput, mentionBuyers, type SalesAdviceScope } from './sales-recommendation'
import { activeEvents, currentUpdate, gaps, questionFor, resolvePlaybook, scopedDeals, stageLabelFor, strategy } from './opportunities'
import { latestFollowup, singaporeDate } from './followup'
import { findNote } from './relationship'
import { message } from './route'

export const LOCAL_PROPOSAL_BRIEF_PLAN_ID='local-proposal-brief-v1'
export const LOCAL_PROPOSAL_BRIEF_DECISION='local_proposal_brief'
const MARK='pb1:'
export type ProposalBriefRecord={
  id:string; brandId:string; buyerId:string; buyerVersion:number; dealId?:string
  title:string; summary:string; scope:string; assumptions:string; openQuestions:string
  nextStep:string; approvedReferences:string; createdBy:string; date:string; version:number
}
export type ProposalBriefResult=
  | {kind:'brief'; target:'quote'|'proposal'; buyer:{id:string;name:string;version:number}; dealId:string; dealName:string; draft:Omit<ProposalBriefRecord,'id'|'createdBy'|'date'|'version'>}
  | {kind:'clarify'; text:string}
type Scope={room:Room; buyers:Buyer[]; lang:Lang; today?:string; actorId:string; temporary?:boolean; role?:string; context?:{buyerId?:string;version?:number;dealId?:string}}

function words(lang:Lang,en:string,zh:string){return lang==='zh'?zh:en}
function parseAsk(input:string):{target:'quote'|'proposal'; name?:string}|undefined{
  const text=cleanInput(input).replace(/[?!.。！]+$/,'').trim()
  if(!text||text.length>240)return
  const en=/^(?:prepare|draft|create|make|write)\s+(?:me\s+)?(?:a\s+)?(?:short\s+)?(proposal|quote)\s+(?:brief|summary)(?:\s+for\s+(.+))?$/i.exec(text)
  if(en)return {target:en[1].toLowerCase()==='quote'?'quote':'proposal',...(en[2]?{name:en[2].trim()}: {})}
  const zh=/^(?:幫我|請)?\s*(?:準備|整理|撰寫|起草)(?:一份)?\s*(.*?)\s*(提案摘要|提案概要|報價摘要)$/.exec(text)
  if(zh)return {target:zh[2]==='報價摘要'?'quote':'proposal',...(zh[1]?{name:zh[1].trim()}: {})}
  return
}

function resolve(input:Scope,ask:{target:'quote'|'proposal';name?:string}):ProposalBriefResult{
  const {lang,room}=input
  const clarify=(text:string):ProposalBriefResult=>({kind:'clarify',text})
  let buyer:Buyer|undefined;let version=input.context?.version
  if(ask.name){
    const {ids,remaining}=mentionBuyers(ask.name.toLowerCase(),input.buyers)
    if(ids.length>1)return clarify(words(lang,'More than one buyer matches. Use the full buyer name.','提到多過一間買家，請用完整買家名稱。'))
    if(ids.length!==1||remaining.replace(/["“”'「」]/g,'').trim())return clarify(words(lang,
      `I couldn’t match “${ask.name}” in this brand. Check the buyer name.`,`喺呢個品牌搵唔到「${ask.name}」，請核對買家名稱。`))
    buyer=input.buyers.find(item=>item.id===ids[0])
    version=undefined
  }else if(input.context?.buyerId){
    buyer=input.buyers.find(item=>item.id===input.context?.buyerId)
  }else return clarify(words(lang,'Which buyer is this brief for? Include their name.','呢份摘要係畀邊間買家？請連買家名稱一齊寫。'))
  if(!buyer||isSampleBuyer(buyer)||buyer.eligibility!=='accepted'||buyer.unclassified||!buyer.version||
    (version!==undefined&&version!==buyer.version))return clarify(words(lang,'This buyer changed or is unavailable. Choose an active buyer again.','買家資料已變更或未獲確認，請重新揀選。'))
  const activeDeals=scopedDeals(room,buyer).filter(item=>{const update=currentUpdate(item);return update&&!['won','lost'].includes(update.stage)})
  const deal=input.context?.dealId?activeDeals.find(item=>item.id===input.context?.dealId):activeDeals[0]
  const update=deal?currentUpdate(deal):undefined
  if(!deal||!update)return clarify(words(lang,'No active opportunity is recorded for this buyer. Create or link one before preparing a brief.','呢間買家未有活躍商機，請先建立或連結商機再準備摘要。'))
  const playbook=resolvePlaybook(room,deal)
  const memory=findNote(room,buyer)
  const stage=stageLabelFor(update.stage,lang,playbook)
  const scopeLines:string[]=[]
  const push=(line:string)=>{const clean=line.trim();if(clean&&!scopeLines.includes(clean))scopeLines.push(clean.slice(0,500))}
  if(memory?.detail)for(const line of memory.detail.split(/\r?\n/))push(line)
  if(memory?.timing)push(words(lang,`Preferred timing: ${memory.timing}`,`買家時間安排：${memory.timing}`))
  if(update.requirements.trim())for(const line of update.requirements.split(/\r?\n/))push(line)
  if(update.timing.trim())push(words(lang,`Recorded timing: ${update.timing}`,`已記錄時間：${update.timing}`))
  const scope=scopeLines.length?scopeLines.join('\n'):words(lang,
    `No buyer requirements or preferences are confirmed yet. Current recorded stage: ${stage}.`,
    `暫時未有已確認嘅買家要求或偏好。現時記錄階段：${stage}。`)
  const openLines=update.gaps.map(key=>`${gaps[key][lang]} — ${questionFor(playbook,key)[lang]}`)
  if(update.questions.trim())openLines.push(words(lang,`Recorded questions: ${update.questions.trim()}`,`已記錄問題：${update.questions.trim()}`))
  const openQuestions=openLines.length?openLines.join('\n'):words(lang,
    'No open questions are recorded. Confirm the remaining details before sharing anything with the buyer.',
    '商機暫時未有列明未確認事項。同買家分享前，請先確認餘下細節。')
  const assumptions=[
    words(lang,'Scope is limited to the confirmed points in this brief. Anything not recorded is excluded until confirmed.',
      '範圍只限於本摘要列明嘅已確認事項；未記錄嘅內容一律當作未包括，直至另行確認。'),
    words(lang,'No price, stock, delivery date, discount, certification, guarantee or commercial commitment is confirmed unless explicitly recorded.',
      '除非有明確記錄，否則價錢、存貨、交期、折扣、認證、保證或任何商業承諾均未確認。'),
    ...(room.brand.exclusions?.trim()?[words(lang,`Respect the brand exclusions: ${room.brand.exclusions.trim().slice(0,500)}`,`須遵守品牌排除事項：${room.brand.exclusions.trim().slice(0,500)}`)]:[]),
  ].join('\n')
  const nextStep=update.action.trim().slice(0,240)||strategy(update,lang,undefined,playbook).action
  const approvedReferences=(room.brand.approvedClaims??'').trim().slice(0,1500)
  const summary=words(lang,
    `For ${buyer.name}, the recorded position on ${deal.name} is ${stage}. This summary lists only confirmed notes and open questions for internal review. It is not a sent message, quotation or commercial commitment.`,
    `畀 ${buyer.name} 嘅 ${deal.name} 目前記錄階段係「${stage}」。本摘要只整理已確認紀錄同未確認問題，供內部核對；唔係已寄出訊息、報價或商業承諾。`)
  return {kind:'brief',target:ask.target,buyer:{id:buyer.id,name:buyer.name,version:buyer.version},dealId:deal.id,dealName:deal.name,
    draft:{brandId:room.brand.id,buyerId:buyer.id,buyerVersion:buyer.version,dealId:deal.id,
      title:words(lang,`${ask.target==='quote'?'Quote brief':'Proposal brief'} · ${deal.name}`,`${ask.target==='quote'?'報價摘要':'提案摘要'} · ${deal.name}`),
      summary,scope,assumptions,openQuestions,nextStep,approvedReferences}}
}

export function resolveProposalBrief(input:Scope&{text:string}):ProposalBriefResult|undefined{
  if(!input.room.enabled||input.temporary||input.role==='viewer')return
  const ask=parseAsk(input.text)
  return ask?resolve(input,ask):undefined
}
export function isLocalProposalBriefPlan(plan:PilotPlan|undefined){
  return Boolean(plan&&plan.id===LOCAL_PROPOSAL_BRIEF_PLAN_ID&&plan.decision===LOCAL_PROPOSAL_BRIEF_DECISION&&!plan.assistant&&Array.isArray(plan.steps)&&plan.steps.length===0)
}
export function markProposalBrief(changes:string[]|undefined,id:string){
  return [...(changes??[]).filter(mark=>!mark.startsWith(MARK)),MARK+id]
}
export function savedProposalBriefId(changes:string[]|undefined){
  return changes?.find(mark=>mark.startsWith(MARK))?.slice(MARK.length)
}
export function nextProposalBriefVersion(room:Room,buyerId:string,dealId:string){
  return (room.proposalBriefs??[]).filter(item=>item.buyerId===buyerId&&item.dealId===dealId).length+1
}
export function buildProposalRecord(draft:Omit<ProposalBriefRecord,'id'|'createdBy'|'date'|'version'>,actorId:string,version:number,now=new Date()):ProposalBriefRecord{
  return {...draft,id:'pb-'+crypto.randomUUID(),createdBy:actorId,date:now.toISOString(),version}
}
export function buildLocalProposalBriefTurn(base:Thread,result:ProposalBriefResult,text:string,lang:Lang):Thread{
  const asked=message({...base,compose:''},{by:'user',text})
  const line=result.kind==='clarify'?result.text:words(lang,
    `${result.buyer.name} · ${result.target==='quote'?'報價摘要':'提案摘要'}草稿 · 未儲存、未寄出。`,
    `${result.buyer.name} · ${result.target==='quote'?'Quote brief':'Proposal brief'} preview · Not saved or sent.`)
  const plan:PilotPlan={id:LOCAL_PROPOSAL_BRIEF_PLAN_ID,brief:base.brief,steps:[],decision:LOCAL_PROPOSAL_BRIEF_DECISION,
    ...(result.kind==='brief'?{buyerId:result.buyer.id}:{})}
  return {...message(asked,{by:'assistant',text:line}),stage:'report',activeId:result.kind==='brief'?result.buyer.id:base.activeId,
    plan,awaitingSource:false,blockedBy:undefined,requestedBuyer:undefined,lastSearch:false,chains:false}
}
export function proposalFollowUpWording(record:ProposalBriefRecord,buyerName:string,lang:Lang,date?:string){
  const first=record.scope.split(/\r?\n/).filter(Boolean).slice(0,2).join(lang==='zh'?'；':' / ').slice(0,260).replace(/[.。]+$/,'')
  const when=date||undefined
  return lang==='zh'
    ?`你好 ${buyerName} 團隊，\n\n想跟進我哋整理嘅${record.title.split(' · ')[0]}。我哋記錄咗：${first}。\n\n下一步：${record.nextStep}${when?`\n\n我哋會喺 ${when} 再同你哋跟進。`:''}\n\n如有任何更新，歡迎直接回覆。`
    :`Hello ${buyerName} team,\n\nI’m following up on our ${record.title.split(' · ')[0].toLowerCase()}. We have noted: ${first}.\n\nNext step: ${record.nextStep}${when?`\n\nWe will follow up again on ${when}.`:''}\n\nIf anything has changed, just reply here.`
}

export type ProposalChangeItem={id:string;kind:'scope'|'open'|'next'|'summary'|'refs'|'assumption';label:string;after:string;before?:string}
export type ProposalChangePreview={
  hasChanges:boolean;items:ProposalChangeItem[]
  proposed:Pick<ProposalBriefRecord,'summary'|'scope'|'assumptions'|'openQuestions'|'nextStep'|'approvedReferences'>
}

export function proposalChanges(room:Room,buyer:Buyer,saved:ProposalBriefRecord,lang:Lang):ProposalChangePreview{
  const fresh=resolveProposalBrief({text:`Prepare a proposal brief for ${buyer.name}`,buyers:[buyer],room,lang,today:singaporeDate(),
    actorId:saved.createdBy,context:{buyerId:buyer.id,dealId:saved.dealId}})
  if(!fresh||fresh.kind!=='brief')return {hasChanges:false,items:[],proposed:{summary:saved.summary,scope:saved.scope,
    assumptions:saved.assumptions,openQuestions:saved.openQuestions,nextStep:saved.nextStep,approvedReferences:saved.approvedReferences}}
  const savedDeal=(room.opportunities??[]).find(item=>item.id===saved.dealId)
  const updates=(savedDeal?activeEvents(savedDeal):[])
    .filter((event):event is Extract<typeof event,{kind:'update'}>=>event.kind==='update'&&event.date>saved.date)
  const memory=findNote(room,buyer)
  const newMemory=memory&&memory.date>saved.date?memory.detail.split(/\r?\n/).filter(line=>line.trim()&&!saved.scope.includes(line.trim())):[]
  const scopeAdditions=[...newMemory,
    ...updates.flatMap(event=>event.requirements.split(/\r?\n/)).filter(line=>line.trim()&&!saved.scope.includes(line.trim())),
    ...updates.flatMap(event=>event.timing.trim()?[words(lang,`Recorded timing: ${event.timing}`,`已記錄時間：${event.timing}`)]:[])
      .filter(line=>!saved.scope.includes(line))]
  const scope=[saved.scope,...scopeAdditions].join('\n')
  const freshOpen=fresh.draft.openQuestions.split(/\r?\n/).filter(Boolean)
  const savedOpen=saved.openQuestions.split(/\r?\n/).filter(Boolean)
  const keepSaved=savedOpen.filter(line=>!line.includes('—')||freshOpen.includes(line))
  const openQuestions=[...new Set([...keepSaved,...freshOpen.filter(line=>!saved.openQuestions.includes(line))])].join('\n')
  const freshAssumptions=fresh.draft.assumptions.split(/\r?\n/).filter(Boolean)
  const assumptionAdds=freshAssumptions.filter(line=>!saved.assumptions.includes(line))
  const assumptions=[saved.assumptions,...assumptionAdds].join('\n')
  const refsChanged=fresh.draft.approvedReferences!==saved.approvedReferences
  const summary=updates.length?fresh.draft.summary:saved.summary
  const nextStep=updates.length?fresh.draft.nextStep:saved.nextStep
  const items:ProposalChangeItem[]=[]
  if(scopeAdditions.length)items.push({id:'scope',kind:'scope',label:words(lang,'New confirmed details to add','新增已確認資料'),after:scopeAdditions.join('\n')})
  if(openQuestions!==saved.openQuestions){
    const added=freshOpen.filter(line=>!saved.openQuestions.includes(line))
    if(added.length)items.push({id:'open',kind:'open',label:words(lang,'New open questions','新增未確認問題'),after:added.join('\n')})
    else items.push({id:'open',kind:'open',label:words(lang,'Resolved questions to remove','已確認可移除嘅問題'),after:openQuestions})
  }
  if(assumptionAdds.some(line=>!line.startsWith(words(lang,'Scope is limited','範圍只限於'))&&!line.startsWith('No price, stock')&&!line.startsWith('除非有明確記錄')))
    items.push({id:'assumptions',kind:'assumption',label:words(lang,'Updated boundaries','更新咗界線'),after:assumptionAdds.join('\n')})
  if(refsChanged)items.push({id:'refs',kind:'refs',label:words(lang,'Updated approved brand references','更新咗已批准品牌依據'),before:saved.approvedReferences,after:fresh.draft.approvedReferences})
  if(summary!==saved.summary)items.push({id:'summary',kind:'summary',label:words(lang,'Summary reflects a newer stage','摘要已反映較新階段'),before:saved.summary,after:summary})
  if(nextStep!==saved.nextStep)items.push({id:'next',kind:'next',label:words(lang,'Newer next step','較新嘅下一步'),before:saved.nextStep,after:nextStep})
  return {hasChanges:items.length>0,items,proposed:{summary,scope,assumptions,openQuestions,nextStep,approvedReferences:fresh.draft.approvedReferences}}
}

export type ProposalFollowupStatus='needs_date'|'due'|'overdue'|'waiting'
export type ProposalFollowupItem={
  brief:ProposalBriefRecord;buyerId:string;buyerName:string;dealName:string;status:ProposalFollowupStatus
  dueDate?:string;daysLate?:number;wording?:string
}

export function proposalFollowupItems(room:Room,buyers:Buyer[],lang:Lang,today=singaporeDate(),actorId?:string,role?:string):ProposalFollowupItem[]{
  if(!room.enabled)return []
  const optedOut=(buyer:Buyer)=>room.threads.some(thread=>{
    const assistant=thread.plan?.assistant;const reply=assistant?.reply
    return reply?.hold==='optout'&&assistant?.buyerId===buyer.id&&assistant.versions[buyer.id]===buyer.version
  })
  const latest=new Map<string,ProposalBriefRecord>()
  for(const brief of room.proposalBriefs??[]){
    const key=`${brief.buyerId}:${brief.dealId??''}`
    const old=latest.get(key)
    if(!old||old.version<brief.version||(old.version===brief.version&&old.date<brief.date))latest.set(key,brief)
  }
  const items:ProposalFollowupItem[]=[]
  for(const brief of latest.values()){
    if(role==='editor'&&actorId&&brief.createdBy!==actorId)continue
    const buyer=buyers.find(item=>item.id===brief.buyerId&&item.version===brief.buyerVersion&&item.eligibility==='accepted'&&!item.unclassified&&!isSampleBuyer(item))
    if(!buyer||optedOut(buyer))continue
    const deal=scopedDeals(room,buyer).find(item=>item.id===brief.dealId)
    const update=deal?currentUpdate(deal):undefined
    if(!deal||!update||['won','lost'].includes(update.stage))continue
    const follow=latestFollowup(room,deal.id,update.id)
    const dueDate=follow?.status==='open'?follow.dueDate:undefined
    let status:ProposalFollowupStatus='needs_date';let daysLate:number|undefined
    if(dueDate){
      if(dueDate>today)status='waiting'
      else{
        daysLate=Math.max(0,Math.floor((Date.parse(today+'T00:00:00Z')-Date.parse(dueDate+'T00:00:00Z'))/86400000))
        status=daysLate?'overdue':'due'
      }
    }
    items.push({brief,buyerId:buyer.id,buyerName:buyer.name,dealName:deal.name,status,
      ...(dueDate?{dueDate}:{}),...(daysLate!==undefined?{daysLate}:{}),
      wording:proposalFollowUpWording(brief,buyer.name,lang,dueDate)})
  }
  const rank:Record<ProposalFollowupStatus,number>={overdue:0,due:1,needs_date:2,waiting:3}
  return items.sort((a,b)=>rank[a.status]-rank[b.status]||(a.dueDate??'').localeCompare(b.dueDate??'')||a.buyerName.localeCompare(b.buyerName))
}
