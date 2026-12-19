import type { Buyer, Lang, LocalText } from './model'
import type { Room } from './session'
import { asResolved, commitDeal, currentUpdate, stagesFor, type Opportunity, type PlaybookSource, type Update } from './opportunities'
import { markReplyOutcome } from './followup'
import { findNote, type BuyerNote, type Copy, type Topic } from './relationship'

const label=(en:string,zh:string):LocalText=>({en,zh})
export const signals={
  positive:label('Positive sample feedback','樣辦反應正面'),
  negative:label('Sample concerns','樣辦有待改善'),
  oversize:label('Concern about large packs','顧慮包裝太大'),
  sizes:label('Requested pack sizes','查詢包裝容量'),
  pricing:label('Indicative pricing requested','查詢參考報價'),
  expensive:label('Price objection','價格太高'),
  moq:label('Minimum order concern','最低訂購量問題'),
  samples:label('Sample request','要求樣辦'),
  interest:label('Interest in following up','有興趣跟進'),
  scope:label('Scope or requirements mentioned','提及範圍或要求'),
  timeline:label('Timeline mentioned','提及時間表'),
  budget:label('Budget or fees discussed','提及預算或費用'),
  proposal:label('Proposal requested','要求提案或計劃書'),
  meeting:label('Meeting or call requested','要求會議或通話'),
}
export type Signal=keyof typeof signals
export type Lane='product'|'pack'|'engagement'
export type ReplyApproval={sourceId:string;buyerId:string;outbound?:boolean;signals:Signal[];language:Lang;tone:'warm'|'direct'|'formal'
  preferences:boolean;concise:boolean;strategy?:'direct'|'followup'|'short';links:{dealId:string;lastEventId:string;lane?:Lane}[]}
export type ReplyReview={sourceId:string;signals:Signal[];sizes:string[];evidence:Partial<Record<Signal,string>>
  productId?:string;packId?:string;engagementId?:string;unresolved:boolean;hold?:'conflict'|'empty'|'optout';approval?:ReplyApproval;draft?:Copy;blocked:boolean}
const relationshipBases=new Set(['services','partnership','agency','saas'])
const serviceSignals:Signal[]=['interest','scope','timeline','budget','proposal','meeting']
const servicePriority:Signal[]=['proposal','scope','timeline','budget','meeting','interest']
const engagementActions:Partial<Record<Signal,LocalText>>={
  proposal:label('Prepare the first-phase proposal and confirm decision steps','準備第一階段提案同確認決策步驟'),
  scope:label('Confirm the first-phase outcomes and boundaries','確認第一階段成果同界線'),
  timeline:label('Confirm the start date and decision timeline','確認開始日期同決策時間表'),
  budget:label('Clarify the budget range and commercial priorities','確認預算範圍同商業安排'),
  meeting:label('Arrange the next working session','安排下一次工作會議'),
  interest:label('Arrange a discovery call to clarify priorities','安排發掘會議了解優先事項'),
}
const serviceEvidenceLabels:Record<string,LocalText>={
  interest:label('Interest','興趣'),
  scope:label('Scope','範圍'),
  timeline:label('Timeline','時間表'),
  budget:label('Budget','預算'),
  proposal:label('Proposal','提案'),
  meeting:label('Meeting','會議'),
}
export function laneFor(k:Signal,playbook?:PlaybookSource):Lane|undefined{
  if(relationshipBases.has(asResolved(playbook).base))return serviceSignals.includes(k)?'engagement':undefined
  if(['positive','negative','samples'].includes(k))return 'product'
  if(['oversize','sizes','pricing','expensive','moq'].includes(k))return 'pack'
  return undefined
}
export function describe(k:Signal,reply:ReplyReview,lang:Lang){
  return signals[k][lang]+(k==='sizes'?' · '+reply.sizes.join(' / '):'')
}
export function proposeReplyUpdate(deal:Opportunity,lane:Lane,reply:ReplyReview,selection:Signal[],lang:Lang,playbook?:PlaybookSource):Update{
  const prior=currentUpdate(deal)
  const resolved=asResolved(playbook)
  const keys=selection.filter(k=>reply.signals.includes(k)&&laneFor(k,resolved)===lane)
  if(!prior||!keys.length||['won','lost'].includes(prior.stage))throw Error('Check active opportunity')
  const allowed=new Set(stagesFor(resolved).filter(stage=>!['won','lost'].includes(stage)))
  const note=keys.map(k=>describe(k,reply,lang)).join(' · ')
  const topics=new Set<Topic>(prior.topics)
  const gaps=new Set(prior.gaps)
  let stage=prior.stage, action=prior.action
  if(lane==='product'){
    topics.add('samples')
    if(keys.includes('positive')||keys.includes('negative')){
      gaps.delete('feedback')
      if(['identified','contacted','interested','meeting','sample'].includes(stage)&&allowed.has('evaluation'))stage='evaluation'
      action=(keys.includes('negative')?label('Ask which sample attributes need improvement','了解樣辦要改善嘅地方'):
        label('Confirm the next step after the evaluation','確認試食後嘅下一步'))[lang]
    }else{
      if(['identified','contacted','interested','meeting'].includes(stage)&&allowed.has('sample'))stage='sample'
      action=label('Check availability before arranging samples','安排樣辦前先核對供應')[lang]
    }
  }else if(lane==='pack'){
    if(keys.includes('oversize'))topics.add('small')
    if(keys.includes('sizes')){topics.add('packaging');gaps.delete('format')}
    if(keys.includes('pricing')||keys.includes('expensive'))topics.add('price')
    if(keys.includes('pricing')&&stage!=='negotiation'&&allowed.has('quotation'))stage='quotation'
    gaps.add('volume')
    action=(keys.includes('sizes')?label('Check pack availability and confirm volume by size','核對包裝供應同每款預計訂購量'):
      label('Clarify the preferred format and order volume','確認合適包裝同訂購量'))[lang]
  }else{
    const focus=servicePriority.find(k=>keys.includes(k))??'scope'
    if(focus==='proposal'&&['identified','contacted','interested','discovery'].includes(stage)&&allowed.has('proposal'))
      stage='proposal'
    else if(['scope','timeline','budget'].includes(focus)&&['identified','contacted','interested'].includes(stage)&&allowed.has('discovery'))
      stage='discovery'
    if(keys.some(k=>k==='scope'||k==='proposal'))topics.add('scope')
    if(keys.includes('budget'))topics.add('budget')
    action=(engagementActions[focus]??engagementActions.scope)![lang]
  }
  let detail=''
  if(lane==='engagement'){
    const lines=servicePriority.filter(k=>keys.includes(k)).map(k=>
      `${serviceEvidenceLabels[k][lang]}: ${reply.evidence[k]??describe(k,reply,lang)}`)
    const remaining=Math.max(0,1500-prior.requirements.length-(prior.requirements?1:0))
    detail=lines.join('\n').slice(0,remaining)
  }
  const addition=lane==='pack'?note:detail
  const requirements=[prior.requirements,addition].filter(Boolean).join('\n')
  return {stage,action,note,requirements,
    timing:prior.timing,questions:prior.questions,topics:[...topics],gaps:[...gaps]}
}
export function saveReplyUpdate(room:Room,buyer:Buyer,deal:Opportunity,sourceId:string,change:Update){
  if(deal.events.some(e=>e.id===sourceId))throw Error('Already recorded')
  return commitDeal(markReplyOutcome(room,deal),buyer,deal,deal.name,
    {...change,id:sourceId,kind:'update',date:new Date().toISOString()})
}
export function mergePreference(room:Room,buyer:Buyer,text:string):Room{
  if(!room.enabled||!buyer.version||buyer.eligibility!=='accepted'||buyer.unclassified||!text.trim())throw Error('Not eligible')
  const old=findNote(room,buyer)
  const detail=[old?.detail,text.trim()].filter(Boolean).join('\n')
  if(detail.length>4000)throw Error('Note too long')
  const note:BuyerNote={brandId:room.brand.id,buyerId:buyer.id,buyerVersion:buyer.version,
    topics:[...new Set<Topic>([...(old?.topics??[]),'small'])],detail,action:old?.action??'',
    timing:old?.timing??'',done:old?.done??false,date:new Date().toISOString()}
  return {...room,buyerNotes:[note,...(room.buyerNotes??[]).filter(n=>n.buyerId!==buyer.id)]}
}
export function saveReplyDraft(room:Room,buyer:Buyer,deal:Opportunity,copy:Copy,language:Lang){
  const current=currentUpdate(deal)
  if(!current||['won','lost'].includes(current.stage))throw Error('Check opportunity')
  return commitDeal(markReplyOutcome(room,deal),buyer,deal,deal.name,
    {...copy,id:crypto.randomUUID(),kind:'draft',language,date:new Date().toISOString()})
}
