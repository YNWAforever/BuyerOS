import type { Brand, Brief, Buyer, Lang, LocalText } from './model'
import { brandSignature, primaryProduct } from './model'
import type { Room, Thread } from './session'
import { newDraft } from './draft-model'
import { glossaryLookup } from './glossary'
import { activateDraft, message } from './route'

const words=(en:string,zh:string):LocalText=>({en,zh})
export const topics={
  small:words('Small packs','細包裝'),
  samples:words('Samples','樣辦'),
  tasting:words('Tasting','試食'),
  packaging:words('Packaging','包裝規格'),
  price:words('Pricing','報價'),
  distribution:words('Distribution','分銷安排'),
  scope:words('Scope and deliverables','範圍及交付'),
  outcome:words('Priority outcomes','優先成果'),
  budget:words('Budget and fees','預算及費用'),
}
export type Topic=keyof typeof topics
export type MeetingReview={kind:'capture'|'choose'|'recall'|'policy';topics:Topic[];timing:string;draft:boolean;allowMemory:boolean}
export type BuyerNote={brandId:string;buyerId:string;buyerVersion:number;topics:Topic[];detail:string;action:string;timing:string;done:boolean;date:string}
export type Copy={subject:string;body:string}
const nextSteps:Record<Topic,LocalText>={
  small:words('Confirm the preferred pack size','確認細包裝嘅容量'),
  samples:words('Check sample availability and delivery options','核對樣辦供應同交收方式'),
  tasting:words('Check varieties and possible tasting dates','確認試食品種同可行日期'),
  packaging:words('Ask for the packaging specification','確認包裝規格'),
  price:words('Confirm quantities before discussing pricing','報價前先確認數量'),
  distribution:words('Confirm the preferred supply route','確認入貨渠道'),
  scope:words('Confirm the priority scope and deliverables','確認優先範圍同交付'),
  outcome:words('Clarify the outcomes that matter most','了解最重視嘅成果'),
  budget:words('Confirm the budget range and commercial priorities','確認預算範圍同商業安排'),
}
export function actionFor(keys:Topic[],lang:Lang){
  return keys.length?nextSteps[keys[0]][lang]:words('Confirm the next step with the buyer','同買家確認下一步')[lang]
}

export function captureNote(brand:Brand,buyerId:string,buyerVersion:number,text:string,review:MeetingReview,lang:Lang):BuyerNote{
  // Keep the original chat intact. Omit standalone drafting instructions from the private note.
  const instruction=/^(?:please\s+)?(?:draft|prepare|write)\b|^(?:請|幫我|麻煩)?(?:寫|草擬|擬)(?:封|一封)/i
  const detail=text.split(/(?<=[。！？.!?\n])\s*/).filter(part=>!instruction.test(part))
    .join(' ').trim()||text
  return {brandId:brand.id,buyerId,buyerVersion,topics:review.topics,detail,done:false,date:new Date().toISOString(),
    action:actionFor(review.topics,lang),timing:review.timing}
}
export function matchesBuyer(note:BuyerNote|undefined,brand:Brand,buyer?:Buyer):note is BuyerNote{
  return !!note&&!!buyer&&buyer.eligibility==='accepted'&&!buyer.unclassified&&buyer.version===note.buyerVersion&&
    note.buyerId===buyer.id&&note.brandId===brand.id
}
export function findNote(room:Room,buyer?:Buyer){
  return room.enabled?room.buyerNotes?.find(n=>matchesBuyer(n,room.brand,buyer)):undefined
}

const questions:Record<Topic,LocalText>={
  small:words('Which smaller pack sizes would suit your customers best?','邊款細包裝最適合你哋嘅客人？'),
  samples:words('Which samples would you like to review, and how would you prefer to receive them?','你哋想睇邊啲樣辦？想用咩方式收辦？'),
  tasting:words('Which varieties would you like to taste, and when would suit your team?','你哋想試食邊幾款？幾時方便安排試食？'),
  packaging:words('Which packaging formats should we consider?','你哋想睇邊啲包裝規格？'),
  price:words('What quantities should we consider for a pricing discussion?','傾報價之前，想了解你哋預計嘅採購量。'),
  distribution:words('Would you prefer to work directly or through a distributor?','你哋想直接入貨，定係經分銷商入貨？'),
  scope:words('Which outcomes and deliverables should we prioritise for the first phase?','第一階段你哋想優先處理邊啲成果同交付？'),
  outcome:words('Which outcome matters most to your team?','你哋團隊最重視邊個成果？'),
  budget:words('What budget range should we plan around?','我哋應該按咩預算範圍去準備？'),
}
const needs=words('Which requirements matter most to your team?','你哋最重視邊啲要求？')

// Seller-only notes, timing and free-form profile fields never become buyer-facing claims.
export function followupCopy(brand:Brand,buyer:Buyer,note:BuyerNote,brief:Brief):Copy{
  const lang=brief.language,zh=lang==='zh'
  const product=brief.product||primaryProduct(brand.product)
  const item=glossaryLookup(product,lang,brand.glossary)??(zh&&/^thai rice$/i.test(product)?'泰國米':product)
  const lines=note.topics.map(k=>brand.needsFirst&&k==='price'?needs[lang]:questions[k][lang])
  if(!lines.length)lines.push(needs[lang])
  const lead=zh?'想跟進一下'+item+'嘅安排。':'I’m following up about '+item+'.'
  const subject=zh?item+' · '+(note.topics.length?note.topics.slice(0,2).map(k=>brand.needsFirst&&k==='price'?'採購需要':topics[k].zh).join('同'):'跟進安排'):
    item+' · '+(note.topics.length?note.topics.slice(0,2).map(k=>brand.needsFirst&&k==='price'?'Requirements':topics[k].en).join(' and '):'Next steps')
  return {subject:subject.slice(0,500),body:[zh?buyer.name+' 團隊，你哋好！':'Hello '+buyer.name+' team,',
    ...(brief.concise?[]:[lead]),...lines,(zh?'唔該晒！':'Best regards,')+'\n'+brandSignature(brand)].join('\n\n')}
}

export function previewKey(thread:Thread){return 'edit:'+thread.plan?.id}

export function stagePreview(room:Room,thread:Thread,buyer:Buyer,note:BuyerNote,copy:Copy|undefined,language:Lang){
  if(!thread.plan?.assistant?.review||thread.activeId!==buyer.id||!matchesBuyer(note,room.brand,buyer))return thread
  const pending={...thread.pending}
  const key=previewKey(thread)
  if(copy){
    const brief={...thread.brief,email:true,language}
    const base=pending[key]??newDraft(room.brand,buyer,brief,'followup')
    pending[key]={...base,...copy,brief,buyerVersion:buyer.version,needsReview:true,confirmedHash:undefined}
  }else delete pending[key]
  return {...thread,meeting:note,pending}
}

export function adoptFollowup(room:Room,thread:Thread,buyer:Buyer,note:BuyerNote,copy:Copy,language=thread.brief.language){
  if(!matchesBuyer(note,room.brand,buyer)||thread.activeId!==buyer.id||!copy.subject.trim()||!copy.body.trim())return
  const brief={...thread.brief,email:true,language}
  const draft={...newDraft(room.brand,buyer,brief,'followup'),...copy,buyerVersion:buyer.version,
    needsReview:true,confirmedHash:undefined}
  const pending={...thread.pending}
  if(thread.plan?.assistant?.review)delete pending[previewKey(thread)]
  const next=activateDraft(room,{...thread,pending,brief,meeting:note,plan:undefined,intention:'followup'},draft)
  return message(next,{by:'assistant',text:buyer.name+' · '+copy.subject,buyerId:buyer.id})
}
