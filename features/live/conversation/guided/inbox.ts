import type {Buyer} from './model'
import {currentUpdate, scopedDeals} from './opportunities'
import type {Room} from './session'

export type BuyerContact = {
  buyerId:string
  buyerVersion:number
  email:string
  date:string
}

export type MailboxItem = {
  id:string
  threadId:string
  messageId?:string
  sender:string
  senderName:string
  subject:string
  receivedAt:string
  buyerId?:string
  state:'review'|'dismissed'|'recorded'
  outreachId?:string
}

export type MailboxSyncItem = Pick<MailboxItem,'threadId'|'messageId'|'sender'|'senderName'|'subject'|'receivedAt'>

const EMAIL=/^[^@\s]{1,128}@[^@\s]{1,190}$/

export function confirmBuyerEmail(room:Room,buyer:Buyer,value:string,now=new Date()){
  const email=value.trim().toLowerCase()
  if(!room.enabled||buyer.eligibility!=='accepted'||buyer.unclassified||!buyer.version||!EMAIL.test(email))
    throw Error('Invalid buyer email')
  if((room.buyerContacts??[]).some(item=>item.buyerId!==buyer.id&&item.email.toLowerCase()===email))
    throw Error('Email already assigned')
  const contact:BuyerContact={buyerId:buyer.id,buyerVersion:buyer.version,email,date:now.toISOString()}
  const mailboxItems=(room.mailboxItems??[]).map(item=>item.sender.toLowerCase()===email&&!item.buyerId
    ?{...item,buyerId:buyer.id}:item)
    .map(item=>item.state!=='recorded'&&item.buyerId===buyer.id&&item.sender.toLowerCase()!==email?{...item,buyerId:undefined}:item)
  return {...room,buyerContacts:[contact,...(room.buyerContacts??[]).filter(item=>item.buyerId!==buyer.id)],
    mailboxItems}
}

export function importMailbox(room:Room,rows:MailboxSyncItem[]){
  if(!room.enabled)throw Error('Mailbox unavailable')
  const contacts=new Map((room.buyerContacts??[]).map(item=>[item.email.toLowerCase(),item]))
  const previous=room.mailboxItems??[]
  const seen=new Set(previous.map(item=>item.threadId+'/'+(item.messageId??'')))
  const added:MailboxItem[]=[]
  for(const row of rows){
    const key=row.threadId+'/'+(row.messageId??'')
    if(seen.has(key))continue
    const sender=row.sender.trim().toLowerCase()
    if(!EMAIL.test(sender)||typeof row.subject!=='string'||typeof row.receivedAt!=='string')continue
    seen.add(key)
    added.push({id:crypto.randomUUID(),threadId:row.threadId,messageId:row.messageId,sender,senderName:row.senderName.slice(0,160),
      subject:row.subject.slice(0,500),receivedAt:row.receivedAt,state:'review',
      buyerId:contacts.get(sender)?.buyerId})
  }
  if(previous.length+added.length>500)throw Error('Inbox limit reached')
  return {...room,mailboxItems:[...added,...previous]}
}

export function dismissMailboxItem(room:Room,threadId:string){
  return {...room,mailboxItems:(room.mailboxItems??[]).map(item=>item.threadId===threadId&&item.state==='review'
    ?{...item,state:'dismissed' as const}:item)}
}

export function pendingMailbox(room:Room){
  const latest=new Map<string,MailboxItem>()
  for(const item of room.mailboxItems??[]){
    const previous=latest.get(item.threadId)
    if(!previous||previous.receivedAt<item.receivedAt)latest.set(item.threadId,item)
  }
  return [...latest.values()].filter(item=>item.state==='review')
}

export function mailboxThreadForBuyer(room:Room,buyer:Buyer){
  const contact=(room.buyerContacts??[]).find(item=>item.buyerId===buyer.id&&item.buyerVersion===buyer.version)
  return contact?pendingMailbox(room).filter(item=>item.buyerId===buyer.id&&item.sender===contact.email)
    .sort((a,b)=>b.receivedAt.localeCompare(a.receivedAt))[0]:undefined
}

export function eligibleOutreach(room:Room,buyer:Buyer,item:MailboxItem){
  if(!item.messageId||item.buyerId!==buyer.id||!pendingMailbox(room).some(entry=>entry.id===item.id)||
    !room.buyerContacts?.some(contact=>contact.buyerId===buyer.id&&contact.buyerVersion===buyer.version&&
      contact.email===item.sender))return []
  return scopedDeals(room,buyer).flatMap(deal=>{
    const update=currentUpdate(deal)
    const attempt=room.followups?.findLast(record=>record.dealId===deal.id&&record.result)
    if(!update||['won','lost'].includes(update.stage)||!attempt||attempt.eventId!==update.id||
      attempt.channel!=='email'||!['sent','no_response'].includes(attempt.result??'')||
      !(Date.parse(attempt.date)<Date.parse(item.receivedAt))||
      room.mailboxItems?.some(entry=>entry.outreachId===attempt.id))return []
    return [{deal,attempt}]
  })
}

export function confirmReply(room:Room,buyer:Buyer,itemId:string,dealId:string,outreachId:string):Room{
  const item=room.mailboxItems?.find(entry=>entry.id===itemId)
  if(!item||!eligibleOutreach(room,buyer,item).some(choice=>choice.deal.id===dealId&&choice.attempt.id===outreachId))
    throw Error('Review the latest email and opportunity')
  return {...room,mailboxItems:room.mailboxItems?.map(entry=>entry.id===itemId?
    {...entry,state:'recorded',outreachId}:entry)}
}

