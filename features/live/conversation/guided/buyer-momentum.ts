import type { Buyer, Lang, Playbook } from './model'
import type { Room } from './session'
import type { Opportunity } from './opportunities'
import { singaporeDate, type FollowupRecord } from './followup'
import { outcomeLabel } from './playbook-pack'
import { signals } from './buyer-reply'
import { replyLoopLinks, skippedReplySignals } from './reply-action'

const labels={
  opted_out:{en:'Contact stopped',zh:'已停止聯絡'},
  waiting_on_us:{en:'Reply needs review',zh:'等我哋處理回覆'},
  overdue:{en:'Follow-up overdue',zh:'跟進已逾期'},
  due:{en:'Follow-up due today',zh:'今日要跟進'},
  stalled:{en:'No recent progress',zh:'商機停滯'},
  draft:{en:'Private draft ready',zh:'已準備私人草稿'},
  discovery:{en:'Details needed',zh:'尚欠資料'},
  waiting_on_buyer:{en:'Waiting on the buyer',zh:'等待買家回覆'},
  scheduled:{en:'Follow-up scheduled',zh:'已安排跟進'},
  no_opportunity:{en:'No active opportunity',zh:'未有活躍商機'},
}
type Code=keyof typeof labels
export type Momentum={code:Code; label:string; reason:string; action:string; dealId?:string}
type Outcome=FollowupRecord&{replyAt?:string}

function result(code:Code,lang:Lang,reason:string,action:string):Momentum{
  return {code,label:labels[code][lang],reason,action}
}

export function outcomeText(outcome:Outcome,lang:Lang,base?:Playbook){
  const zh=lang==='zh'
  if(outcome.replyAt)return zh?'已記錄收件箱回覆':'Inbox reply recorded'
  if(outcome.simulation&&outcome.result==='sent')return zh?'模擬跟進，未寄出':'Simulated outreach, no email sent'
  const prefix=outcome.simulation?(zh?'模擬':'Simulation'):(zh?'手動記錄':'Logged outcome')
  return `${prefix} · ${outcomeLabel(outcome.result!,outcome.playbookBase??base,lang)}`
}

function elapsedDays(today:string,date:string){
  const parsed=new Date(date)
  if(!Number.isFinite(parsed.getTime()))return 0
  const day=date.includes('T')?singaporeDate(parsed):date
  return Math.floor((Date.parse(today)-Date.parse(day))/86400000)
}

export function dealMomentum(input:{
  today:string; lang:Lang; due?:string; updated:string; draft?:string; outcome?:Outcome; stage:string; base?:Playbook
}):Momentum{
  const {today,lang,due,updated,draft,outcome,stage,base}=input
  const zh=lang==='zh'
  const recorded=outcome?outcomeText(outcome,lang,base):''
  const last=outcome?.replyAt??outcome?.date
  const draftAfter=draft&&(!last||draft>=last)
  if(outcome&&['replied','sample_requested','quotation_requested'].includes(outcome.result??'')&&!draftAfter){
    return result('waiting_on_us',lang,`${recorded} · ${last!.slice(0,10)}`,
      zh?'先核對買家要求，再決定點回覆。':'Check the buyer’s request before preparing a reply.')
  }
  if(due&&due<=today){
    const days=elapsedDays(today,due)
    return result(days?'overdue':'due',lang,days
      ?(zh?`原定 ${due} 跟進，已逾期 ${days} 日。`:`Due ${due}, ${days} day${days===1?'':'s'} overdue.`)
      :(zh?`跟進日期係今日（${today}）。`:`The recorded follow-up date is today (${today}).`),
    zh?'核對上次進展，再決定跟進或改期。':'Review progress, then decide whether to follow up or reschedule.')
  }
  const days=elapsedDays(today,draftAfter?draft:last??updated)
  if(!due&&days>=14)return result('stalled',lang,
    zh?`已 ${days} 日未有新進展，亦未安排跟進。`:`No recorded progress for ${days} days and no follow-up date.`,
    zh?'先確認商機係咪仍然有效。':'Check whether the opportunity is still active.')
  if(outcome&&!draftAfter&&['sent','no_response'].includes(outcome.result??'')){
    return result('waiting_on_buyer',lang,`${recorded} · ${outcome.date.slice(0,10)}`,due
      ?(zh?`等到 ${due} 再檢視。`:`Review again on ${due}.`)
      :(zh?'確認下次檢視日期。':'Choose a date to review again.'))
  }
  if(due)return result('scheduled',lang,zh?`下次跟進定於 ${due}。`:`Next follow-up on ${due}.`,
    zh?'到期前核對需要準備嘅資料。':'Check what you need before that date.')
  if(draftAfter)return result('draft',lang,
    zh?`已於 ${draft.slice(0,10)} 儲存草稿，未有後續聯絡紀錄。`:`Draft saved on ${draft.slice(0,10)}. No later outreach recorded.`,
    zh?'核對草稿，再確認下次跟進日期。':'Review the draft and confirm a follow-up date.')
  return result('discovery',lang,zh?`目前階段為「${stage}」，未安排下次跟進。`:`At ${stage} with no scheduled follow-up.`,
    zh?'核對尚欠資料，再確認下一步。':'Check outstanding questions before agreeing on a next step.')
}

export function buyerMomentum(input:{
  room:Room; buyer:Buyer; lang:Lang; deals:{id:string; name:string; due?:string; momentum:Momentum}[]
  visible:Opportunity[]; restricted:boolean
}):Momentum{
  const {room,buyer,lang,deals,visible,restricted}=input
  const zh=lang==='zh'
  const priority=Object.keys(labels)
  const first=[...deals].sort((left,right)=>priority.indexOf(left.momentum.code)-priority.indexOf(right.momentum.code)
    ||(left.due??'').localeCompare(right.due??''))[0]
  const reviews=room.threads.flatMap(thread=>{
    const assistant=thread.plan?.assistant
    const reply=assistant?.reply
    if(!reply||reply.unresolved||reply.approval?.outbound||assistant.versions[buyer.id]!==buyer.version||
      (assistant.buyerId??thread.plan?.buyerId)!==buyer.id||
      (thread.plan?.buyerId&&thread.plan.buyerId!==buyer.id))return []
    return [{reply,changes:thread.changes}]
  })
  if(reviews.some(({reply})=>reply.hold==='optout'))return result('opted_out',lang,
    zh?'買家要求停止聯絡。':'The buyer asked to stop contact.',
    zh?'保留紀錄，唔好起草或安排外聯。':'Keep the record. Do not draft or schedule outreach.')
  const review=reviews[0]
  if(review){
    const {reply,changes}=review
    const linked=[reply.productId,reply.packId,reply.engagementId,...Object.values(replyLoopLinks(changes,reply.sourceId)),
      ...(reply.approval?.links.map(link=>link.dealId)??[])].filter(Boolean)
    const inScope=linked.length?linked.every(id=>visible.some(deal=>deal.id===id)&&deals.some(deal=>deal.id===id)):!restricted
    if(inScope&&(reply.hold||reply.blocked))return result('waiting_on_us',lang,
      zh?'呢封回覆未通過核對。':'The buyer reply still needs validation.',
      zh?'核對原文，釐清要求後再處理。':'Check the message and clarify the request first.')
    if(inScope&&!reply.draft){
      const skipped=skippedReplySignals(changes,room,buyer,reply,lang)
      const pending=(reply.approval?.signals??reply.signals).filter(key=>!skipped.includes(key))
      if(pending.length)return result('waiting_on_us',lang,
        [zh?'待核對嘅回覆內容':'Reply to review',...pending.slice(0,3).map(key=>signals[key][lang])].join(' · '),
        zh?'先核對買家要求，再準備私人回信。':'Check the buyer’s request before preparing a private reply.')
    }
    if(inScope&&reply.draft&&(!first||first.momentum.code==='discovery'))return result('draft',lang,
      zh?'已有私人回信預覽，未代表已寄出。':'A private reply preview is available. It does not establish delivery.',
      zh?'核對回信同商機，再決定是否儲存。':'Review the wording and opportunity before saving.')
  }
  if(first)return {...first.momentum,dealId:first.id,reason:`${first.name} · ${first.momentum.reason}`}
  return result('no_opportunity',lang,
    restricted?(zh?'你未有獲分派嘅活躍商機。':'No active opportunity assigned to you.'):
      (zh?'暫時未有活躍商機紀錄。':'There is no active opportunity on record.'),
    restricted?(zh?'請向商機負責人查詢。':'Check with the opportunity owner.'):
      (zh?'先了解買家需要，再決定係咪開商機。':'Confirm the buyer’s needs before opening an opportunity.'))
}
