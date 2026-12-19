import type {Buyer,Lang,LocalText,Playbook,PlaybookConfig,PlaybookTemplates} from './model'
import {brandPlaybook,brandSignature} from './model'
import type {Room} from './session'
import type {Topic} from './relationship'
import {topics} from './relationship'
import {glossaryLookup} from './glossary'
import {isRelationshipPlaybook,relationshipStageBand} from './playbook-pack'

const words=(en:string,zh:string):LocalText=>({en,zh})
export const stages={
  identified:words('Identified','已識別'), contacted:words('Contacted','已聯絡'),
  interested:words('Interested','有興趣'), discovery:words('Discovery','需求了解'),
  meeting:words('Meeting completed','已開會'),
  sample:words('Sample requested','要求樣辦'), evaluation:words('Sample evaluation','樣辦評估中'),
  proposal:words('Proposal requested','方案提案'), quotation:words('Quotation requested','要求報價'),
  negotiation:words('Negotiation','洽談中'),
  won:words('Won','已成交'), lost:words('Lost','未能成交')
}
export type Stage=keyof typeof stages
export const stageOrder=Object.keys(stages) as Stage[]
export const gaps={
  needs:words('Buying criteria','採購要求'),scope:words('Scope and deliverables','範圍及交付'),
  format:words('Pack size','包裝規格'),
  feedback:words('Sample feedback','試食意見'),volume:words('Order volume','訂購量'),
  approver:words('Decision maker','決策人'),timing:words('Decision date','決定日期'),
  budget:words('Budget','預算'),decision:words('Decision process','決策流程'),terms:words('Open terms','待議條款')
}
export type Gap=keyof typeof gaps
export const gapOrder=Object.keys(gaps) as Gap[]
export type ResolvedPlaybook={base:Playbook;version?:number;name?:string;summary?:string;config?:PlaybookConfig}
export type PlaybookSource=Playbook|PlaybookConfig|ResolvedPlaybook|undefined
type EventBase={id:string;date:string}
export type Update={stage:Stage;note:string;requirements:string;questions:string;action:string;timing:string;gaps:Gap[];topics:Topic[]}
export type UpdateEvent=EventBase&Update&{kind:'update'}
export type DraftEvent=EventBase&{kind:'draft';subject:string;body:string;language:Lang}
export type DealEvent=UpdateEvent|DraftEvent|(EventBase&{kind:'undo';target:string})
export type Opportunity={id:string;buyerId:string;buyerVersion:number;brandId:string;ownerId?:string;playbookVersion?:number;name:string;events:DealEvent[]}
export type OpportunityReview={
  intent:'open'|'new'|'update'|'advice'|'draft'|'choose';dealId?:string;lastEventId?:string
  title?:string;evidence?:string;stage?:Stage;priority?:Gap;topics:Topic[];timing:string
}
export function assignOpportunityOwner(room:Room,deal:Opportunity,ownerId:string|null){
  if(!room.enabled||!room.opportunities?.some(item=>item.id===deal.id)||deal.brandId!==room.brand.id)throw Error('Opportunity unavailable')
  return {...room,opportunities:room.opportunities.map(item=>item.id===deal.id?{...item,...(ownerId?{ownerId}:{ownerId:undefined})}:item)}
}
export function asResolved(playbook?:PlaybookSource):ResolvedPlaybook{
  if(!playbook)return {base:'wholesale'}
  if(typeof playbook==='string')return {base:playbook}
  if('publishedBy' in playbook)return {base:playbook.base,version:playbook.version,name:playbook.name,summary:playbook.summary,config:playbook}
  return playbook
}
export function playbookConfigOf(playbook?:PlaybookSource):PlaybookConfig|undefined{
  return asResolved(playbook).config
}
export function resolvePlaybook(room:Pick<Room,'brand'|'playbookHistory'>,deal?:Pick<Opportunity,'playbookVersion'>):ResolvedPlaybook{
  const base=brandPlaybook(room.brand)
  if(deal){
    if(deal.playbookVersion!==undefined){
      const found=(room.playbookHistory??[]).find(item=>item.version===deal.playbookVersion)
      if(found)return {base:found.base,version:found.version,name:found.name,summary:found.summary,config:found}
    }
    return {base}
  }
  const active=room.brand.playbookConfig
  if(active)return {base:active.base,version:active.version,name:active.name,summary:active.summary,config:active}
  return {base}
}
export function renderPlaybookTemplate(template:string,opportunity:string){
  return template.replaceAll('{opportunity}',opportunity)
}
export const defaultPlaybookTemplates=():PlaybookTemplates=>({
  followup:{
    subject:{en:'Following up on {opportunity}',zh:'跟進{opportunity}'},
    opening:{en:'I’m following up about {opportunity}.',zh:'想跟進一下{opportunity}嘅安排。'},
  },
  objection:{
    subject:{en:'Following up on your feedback',zh:'跟進你哋嘅意見'},
    opening:{en:'Thank you for sharing your feedback.',zh:'多謝你哋分享意見。'},
  },
})
export function activeEvents(deal:Opportunity){
  const result:(UpdateEvent|DraftEvent)[]=[]
  for(const event of deal.events){
    if(event.kind==='undo'){
      if(result.at(-1)?.id===event.target)result.pop()
    }else result.push(event)
  }
  return result
}
export function currentUpdate(deal?:Opportunity){
  return deal&&activeEvents(deal).findLast((item):item is UpdateEvent=>item.kind==='update')
}
export function scopedDeals(room:Room,buyer?:Buyer){
  if(!room.enabled||!buyer||buyer.eligibility!=='accepted'||buyer.unclassified||!buyer.version)return []
  return (room.opportunities??[]).filter(d=>d.brandId===room.brand.id&&d.buyerId===buyer.id&&d.buyerVersion===buyer.version)
}
const canonical=(s:string)=>s.trim().replace(/\s+/g,' ').toLowerCase()

export function commitDeal(room:Room,buyer:Buyer,previous:Opportunity|null,name:string,event:DealEvent):Room{
  const existing=scopedDeals(room,buyer)
  const prior=previous&&existing.find(d=>d.id===previous.id)
  if(!room.enabled||!buyer.version||buyer.unclassified||buyer.eligibility!=='accepted'||!canonical(name)||name.length>100||
    (previous&&(!prior||prior.name!==name||prior.events.at(-1)?.id!==previous.events.at(-1)?.id))||
    (!previous&&existing.some(d=>canonical(d.name)===canonical(name)))||
    (event.kind==='update'&&!event.note.trim())||
    (event.kind==='draft'&&(!currentUpdate(prior??undefined)||!event.body.trim()||!event.subject.trim()))||
    (event.kind==='undo'&&(!prior||activeEvents(prior).at(-1)?.id!==event.target)))throw Error('Invalid opportunity change')
  const next:Opportunity=prior?{...prior,events:[...prior.events,event]}:{
    brandId:room.brand.id,buyerId:buyer.id,buyerVersion:buyer.version,id:crypto.randomUUID(),name:name.trim(),
    ...(room.brand.playbookConfig?{playbookVersion:room.brand.playbookConfig.version}:{}),events:[event]}
  return {...room,opportunities:[next,...(room.opportunities??[]).filter(d=>d.id!==next.id)]}
}

export function updateDealFromBrief(room:Room,buyer:Buyer,deal:Opportunity,stage:Stage,note:string,lang:Lang):Room{
  const clean=note.trim()
  if(!clean)throw Error('Missing update note')
  const prior=currentUpdate(deal)
  const resolved=resolvePlaybook(room,deal)
  const gaps=prior?.stage===stage?prior.gaps:defaultGapsFor(resolved,stage)
  const state:Update={stage,note:clean,requirements:prior?.requirements??'',questions:prior?.questions??'',
    action:'',timing:prior?.timing??'',gaps:[...gaps],topics:[...(prior?.topics??[])]}
  state.action=strategy(state,lang,undefined,resolved).action
  return commitDeal(room,buyer,deal,deal.name,{
    ...state,kind:'update',id:crypto.randomUUID(),date:new Date().toISOString(),
  })
}
export function migrateDealPlaybook(room:Room,deal:Opportunity){
  const active=room.brand.playbookConfig
  if(!room.enabled||!active||!room.opportunities?.some(item=>item.id===deal.id)||deal.brandId!==room.brand.id)
    throw Error('Playbook unavailable')
  if(deal.playbookVersion===active.version)return room
  return {...room,opportunities:room.opportunities.map(item=>item.id===deal.id?{...item,playbookVersion:active.version}:item)}
}
export function migrateDealsPlaybook(room:Room,ids:string[]){
  const active=room.brand.playbookConfig
  if(!room.enabled||!active||!ids.length)throw Error('Playbook unavailable')
  const wanted=new Set(ids)
  const found=(room.opportunities??[]).filter(item=>wanted.has(item.id)&&item.brandId===room.brand.id)
  if(found.length!==wanted.size)throw Error('Playbook unavailable')
  return {...room,opportunities:(room.opportunities??[]).map(item=>
    wanted.has(item.id)&&item.brandId===room.brand.id?{...item,playbookVersion:active.version}:item)}
}

export const defaultGaps:Record<Stage,Gap[]>={
  identified:['needs','approver'],contacted:['needs','timing'],interested:['needs','format','volume'],
  discovery:['scope','budget','decision'],
  meeting:['needs','approver','timing'],sample:['format','timing'],evaluation:['feedback','volume','approver'],
  proposal:['scope','timing','budget','decision'],
  quotation:['volume','format','timing'],negotiation:['terms','approver','timing'],won:[],lost:[]
}
const serviceGaps:Record<Stage,Gap[]>={
  identified:['needs','approver'],contacted:['needs','timing'],
  interested:['needs','scope','decision'],discovery:['scope','budget','decision'],
  meeting:['needs','scope','approver'],sample:['scope','timing'],
  evaluation:['scope','decision','timing'],proposal:['scope','timing','budget','decision'],
  quotation:['scope','budget','timing'],negotiation:['terms','approver','timing'],won:[],lost:[]
}
const partnerGaps:Record<Stage,Gap[]>={
  identified:['needs','approver'],contacted:['needs','timing'],
  interested:['needs','scope','decision'],discovery:['scope','approver','decision'],
  meeting:['scope','approver','timing'],sample:['scope','timing'],
  evaluation:['scope','decision','timing'],proposal:['scope','timing','decision'],
  quotation:['scope','terms','timing'],negotiation:['terms','approver','timing'],won:[],lost:[]
}
export function defaultGapsFor(playbook:PlaybookSource,stage:Stage):Gap[]{
  const resolved=asResolved(playbook)
  const configured=resolved.config?.stageGaps?.[stage]
  if(configured!==undefined)return configured.filter((gap):gap is Gap=>gap in gaps)
  const pack=resolved.base==='services'||resolved.base==='agency'?serviceGaps
    :resolved.base==='partnership'||resolved.base==='saas'?partnerGaps:defaultGaps
  return [...pack[stage]]
}
export function gapsFor(playbook:PlaybookSource):Gap[]{
  const resolved=asResolved(playbook)
  if(resolved.base!=='wholesale')return ['needs','scope','approver','timing','budget','decision','terms']
  return gapOrder
}
const nextAction:Record<Gap,LocalText>={
  needs:words('Ask what matters most in their buying decision','了解最重要嘅採購條件'),
  scope:words('Confirm the scope and priority outcome','確認工作範圍同優先成果'),
  format:words('Confirm the pack size before preparing samples','準備樣辦前確認包裝規格'),
  feedback:words('Ask for feedback on the samples','了解買家對樣辦嘅意見'),
  volume:words('Confirm the expected order volume','確認預計訂購量'),
  approver:words('Find out who signs off the order','確認邊位負責批核訂單'),
  timing:words('Ask when the team will decide','確認買家幾時會有決定'),
  budget:words('Clarify the budget and commercial priorities','了解預算同商業安排'),
  decision:words('Map the decision process and stakeholders','了解決策流程同相關同事'),
  terms:words('Clarify which terms are still open','確認仲有咩條款要傾')
}
const reason:Record<Gap,LocalText>={
  needs:words('Buying criteria help narrow the proposal.','了解採購條件先可以揀啱方案。'),
  scope:words('Agreeing the scope keeps the proposal focused.','清晰嘅範圍可以令提案更聚焦。'),
  format:words('Pack specifications affect the sample and quotation.','包裝規格會影響樣辦同報價。'),
  feedback:words('Feedback tells you what to adjust before discussing an order.','了解試食意見先知道落單前要調整啲咩。'),
  volume:words('Volume is needed for a meaningful quotation.','報價要有訂購量先有參考價值。'),
  approver:words('Knowing who approves helps direct the next conversation.','搵到負責人先可以直接跟進。'),
  timing:words('A decision date helps time the next follow-up.','了解決定日期，方便安排下次跟進。'),
  budget:words('A budget range helps shape the right proposal.','了解預算範圍先可以設計合適方案。'),
  decision:words('Understanding sign-off avoids delays.','了解審批流程可以減少延誤。'),
  terms:words('Unresolved terms can hold up a decision.','未傾好嘅條款可能影響決定。')
}
const serviceAction:Partial<Record<Gap,LocalText>>={
  needs:words('Clarify the business outcome and success measures','確認商業成果同成功指標'),
  scope:words('Confirm the first-phase outcomes, stakeholders and boundaries','確認第一階段成果、持份者同界線'),
  approver:words('Identify the executive sponsor and day-to-day owner','確認高層贊助人同日常負責人'),
  decision:words('Agree the evaluation and sign-off path','確認評估同批核流程')
}
const partnerAction:Partial<Record<Gap,LocalText>>={
  needs:words('Confirm the joint value proposition and partner motion','確認共同價值同合作模式'),
  scope:words('Agree the pilot segment, joint activities and success measures','同意試點客群、聯合行動同成功指標'),
  approver:words('Identify the owner and sponsor on both sides','確認雙方負責人同贊助人'),
  decision:words('Align commercial, legal and operational approvals','對齊商業、法律同營運批核')
}
const agencyAction:Partial<Record<Gap,LocalText>>={
  needs:words('Confirm the retainer outcome and success measures','確認月費合作成果同成功指標'),
  scope:words('Agree deliverables, review cycles and boundaries','同意交付、覆核週期同範圍界線'),
  approver:words('Identify the sponsor and day-to-day approver','確認贊助人同日常批核人'),
  decision:words('Agree the onboarding and sign-off path','確認開始合作同批核流程')
}
const saasAction:Partial<Record<Gap,LocalText>>={
  needs:words('Confirm the pilot use case and success measures','確認試點使用情景同成功指標'),
  scope:words('Agree the teams, seats and integrations for the pilot','同意試點團隊、席數同整合'),
  approver:words('Identify the evaluation owner and contract signer','確認評估負責人同合約批核人'),
  decision:words('Map the security, procurement and legal review path','了解安全、採購同法律審核流程')
}
const serviceQuestion:Partial<Record<Gap,LocalText>>={
  needs:words('Which business outcome matters most for this engagement?','今次合作最想改善邊個商業成果？'),
  scope:words('What should the first phase include, and what is out of scope?','第一階段包括啲咩，又有啲咩唔包括？'),
  approver:words('Who will sponsor the work and who will own it day to day?','邊位贊助今次合作，邊位負責日常跟進？'),
  decision:words('What has to happen before your team can approve the proposal?','你哋團隊批核方案前需要完成啲咩？')
}
const partnerQuestion:Partial<Record<Gap,LocalText>>={
  needs:words('What customer problem should we solve together?','我哋想一齊解決買家邊個問題？'),
  scope:words('Which customer segment and joint activities should the pilot cover?','試點會針對邊個客群同聯合活動？'),
  approver:words('Who owns the partnership on each side?','雙方分別由邊位負責呢個合作？'),
  decision:words('Which commercial, legal or operational approvals are needed?','需要邊啲商業、法律或營運批核？')
}
const agencyQuestion:Partial<Record<Gap,LocalText>>={
  needs:words('Which retainer outcome matters most for this client?','今次月費合作最想達成邊個成果？'),
  scope:words('Which deliverables and review cycles should the retainer cover?','月費合作包括邊啲交付同覆核週期？'),
  approver:words('Who will sponsor the retainer and approve scope changes?','邊位贊助月費合作同批核範圍變更？'),
  decision:words('What must the client approve before starting the engagement?','開始合作前客戶需要批核啲咩？')
}
const saasQuestion:Partial<Record<Gap,LocalText>>={
  needs:words('Which use case should the pilot validate?','試點最想驗證邊個使用情景？'),
  scope:words('Which teams, seats and integrations should the pilot cover?','試點包括邊啲團隊、席數同整合？'),
  approver:words('Who owns the evaluation and who signs the contract?','邊位負責評估，邊位批核合約？'),
  decision:words('What security, procurement or legal reviews are required?','需要邊啲安全、採購或法律審核？')
}
export function questionFor(playbook:PlaybookSource,gap:Gap):LocalText{
  const resolved=asResolved(playbook)
  const override=resolved.base==='services'?serviceQuestion
    :resolved.base==='partnership'?partnerQuestion
      :resolved.base==='agency'?agencyQuestion
        :resolved.base==='saas'?saasQuestion:{}
  return resolved.config?.gapQuestions?.[gap]??override[gap]??question[gap]
}
export function defaultActionFor(playbook:PlaybookSource,gap:Gap):LocalText{
  const resolved=asResolved(playbook)
  const override=resolved.base==='services'?serviceAction
    :resolved.base==='partnership'?partnerAction
      :resolved.base==='agency'?agencyAction
        :resolved.base==='saas'?saasAction:{}
  return resolved.config?.gapActions?.[gap]??override[gap]??nextAction[gap]
}
export function stagesFor(playbook?:PlaybookSource):Stage[]{
  const resolved=asResolved(playbook)
  if(resolved.config?.visibleStages?.length){
    const visible=new Set(resolved.config.visibleStages)
    return stageOrder.filter(stage=>visible.has(stage))
  }
  if(resolved.base==='partnership'||resolved.base==='saas')
    return ['identified','contacted','discovery','evaluation','proposal','negotiation','won','lost']
  return resolved.base==='services'||resolved.base==='agency'
    ?['identified','contacted','discovery','proposal','negotiation','won','lost']
    :['identified','contacted','interested','meeting','sample','evaluation','quotation','negotiation','won','lost']
}
export function stageLabelFor(stage:Stage,lang:Lang,playbook?:PlaybookSource){
  const custom=asResolved(playbook).config?.stageLabels?.[stage]
  return custom?.[lang]?.trim()||stages[stage][lang]
}
export function strategy(update:Update,lang:Lang,choice?:Gap,playbook?:PlaybookSource){
  const stage=update.stage
  const closed=stage==='won'||stage==='lost'
  const priority=closed?undefined:choice&&update.gaps.includes(choice)?choice:update.gaps[0]
  const relationshipBand=isRelationshipPlaybook(playbook)?relationshipStageBand(stage,lang):undefined
  const band=closed?stages[stage]:relationshipBand?words(relationshipBand,relationshipBand):
    stage==='negotiation'?words('Negotiation','洽談中'):
    ['sample','evaluation','quotation','proposal','discovery'].includes(stage)?words('Active evaluation','積極評估'):
    ['interested','meeting'].includes(stage)?words('Early interest','初步興趣'):words('Early contact','初步聯絡')
  const next=stage==='won'?words('Confirm the handover','確認交接安排'):stage==='lost'?
    words('Record the reason for the decision','記錄未能成交嘅原因'):words('Agree the next milestone','確認下一個里程碑')
  const action=priority?defaultActionFor(playbook,priority)[lang]:next[lang]
  return {assessment:band[lang],priority,action,
    reason:priority?reason[priority][lang]:words('Based on the recorded stage.','根據已記錄嘅階段。')[lang]}
}

export function proposeUpdate(note:string,review:OpportunityReview,lang:Lang,prior?:Update,playbook?:PlaybookSource):Update{
  const stage=review.stage??prior?.stage??'identified'
  const next:Update={stage,note:note.slice(0,2000),requirements:prior?.requirements??'',questions:prior?.questions??'',
    topics:[...new Set([...(prior?.topics??[]),...review.topics])],timing:review.timing||prior?.timing||'',
    action:'',gaps:prior?.stage===stage?[...prior.gaps]:defaultGapsFor(playbook,stage)}
  next.action=prior?.stage===stage&&prior.action?prior.action:strategy(next,lang,review.priority,playbook).action
  const additions=review.topics.filter(k=>!prior?.topics.includes(k)).map(k=>topics[k][lang])
  const combined=[next.requirements,additions.join(' · ')].filter(Boolean).join('\n')
  if(combined.length<=1500)next.requirements=combined
  return next
}

const question:Record<Gap,LocalText>={
  needs:words('Which requirements should we prioritize?','你哋最重視邊啲採購條件？'),
  scope:words('Which outcomes matter most for the first phase?','第一階段你最重視邊啲成果？'),
  format:words('Which pack sizes would you prefer?','你哋想要邊啲包裝規格？'),
  feedback:words('Could you share your feedback on the samples?','方便分享試食樣辦後嘅意見嗎？'),
  volume:words('What order volume are you considering?','你哋預計訂購量大概係幾多？'),
  approver:words('Who else should we include in the review?','仲有邊位同事會一齊評估？'),
  timing:words('When would be a good time to follow up?','幾時方便再跟進？'),
  budget:words('What budget range should we plan around?','你哋嘅預算範圍大概係點？'),
  decision:words('Who needs to review the proposal before a decision?','邊位需要審閱提案先可以決定？'),
  terms:words('Which terms would you like to discuss further?','你哋想再傾邊啲條款？')
}
// Translate complete trade labels only. Partial matches can drop a product qualifier or SKU.
const englishTradeNames=new Map([
  ['泰國米','Thai rice'],['泰國香米','Thai jasmine rice'],['泰國茉莉香米','Thai jasmine rice'],
  ['零售包裝','retail packs'],['零售細包裝','smaller retail packs'],['零售小包裝','smaller retail packs'],
  ['細包裝','smaller packs'],['小包裝','smaller packs'],['自家品牌米','private-label rice'],
])
export function previewName(name:string,lang:Lang,englishName='',glossary=''){
  const mapped=glossaryLookup(name,lang,glossary)
  if(mapped)return mapped
  if(lang==='zh'||!/\p{Script=Han}/u.test(name))return name
  const key=name.normalize('NFKC').replace(/\s+/g,'').replaceAll('国','國').replaceAll('细','細').replaceAll('装','裝')
  const supplied=englishName.trim()
  return englishTradeNames.get(key)??(/[\p{Script=Han}\r\n]/u.test(supplied)?'':supplied)
}

// Only the reviewed opportunity name and structured questions enter this editable preview.
export function opportunityDraft(room:Room,buyer:Buyer,deal:Opportunity,lang:Lang,priority?:Gap,englishName=''){
  const update=currentUpdate(deal)
  if(!update||!scopedDeals(room,buyer).some(d=>d.id===deal.id))throw Error('Unavailable opportunity')
  const resolved=resolvePlaybook(room,deal)
  const recommended=strategy(update,lang,priority,resolved).priority
  const keys=[...new Set([...(recommended?[recommended]:[]),...update.gaps])].slice(0,2)
  const zh=lang==='zh'
  const name=previewName(deal.name,lang,englishName,room.brand.glossary)||'your requirements'
  const template=resolved.config?.templates?.followup
  const subject=template?.subject?.[lang]?renderPlaybookTemplate(template.subject[lang],name):(zh?'跟進'+name:'Following up on '+name)
  const lead=template?.opening?.[lang]?renderPlaybookTemplate(template.opening[lang],name):(zh?'想跟進一下'+name+'嘅安排。':'I’m following up about '+name+'.')
  return {subject,body:[zh?buyer.name+' 團隊，你哋好！':'Hello '+buyer.name+' team,',lead,
    ...(keys.length?keys:[('timing' as Gap)]).map(k=>questionFor(resolved,k)[lang]),
    (zh?'唔該晒！':'Best regards,')+'\n'+brandSignature(room.brand)].join('\n\n')}
}
