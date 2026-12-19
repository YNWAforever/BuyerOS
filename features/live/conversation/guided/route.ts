import type { Brief, Buyer, Channel, Draft, Lang, ProjectData } from './model'
import { isSampleBuyer } from './model'
import type { Line, Room, Thread } from './session'
import { projectBuyers, revise } from './session'
import { eligibleBuyers, parseGoal } from './guide'
import { detectMemory } from './brand'
import { newDraft } from './draft-model'

function marketToken(value:string) {
  const key=value.trim().toLowerCase().replaceAll('.','')
  if(/^(uk|britain|great britain|united kingdom|gb|英國|大不列顛)$/.test(key))return 'uk'
  if(/^(singapore|新加坡|sg)$/.test(key))return 'sg'
  if(/^(hong kong|香港|hk)$/.test(key))return 'hk'
  return key
}
export function marketKeys(value:string) {
  return [...new Set(value.trim().split(/\s*(?:,|、|\/|&|\+)\s*|\s+(?:and|or|及|與|和)\s+/i)
    .map(marketToken).filter(Boolean))].sort()
}
export function marketKey(value:string) {
  return marketKeys(value).join('+')
}
export function usableBuyers(room:Room,projects:ProjectData[],brief:Brief) {
  // Register observations describe this market only. Never silently retarget them.
  const project=projects.find(p=>p.brand.id===room.brand.id)
  const markets=new Set(marketKeys(brief.market))
  const stored=marketKey(brief.market)===marketKey(project?.brand.market??'')?project?.buyers??[]:[]
  const manual=room.manual.filter(b=>!isSampleBuyer(b)&&marketKeys(b.region.en).some(key=>markets.has(key)))
  return [...manual,...stored.filter(b=>!isSampleBuyer(b))]
}
export function message(thread:Thread,line:Line):Thread {
  return {...thread,title:thread.title||line.text.slice(0,72),log:[...thread.log,line]}
}
export function chooseChannel(thread:Thread,buyers:Buyer[],channel?:Channel):Thread {
  const next=revise(thread,{channel})
  const eligible=eligibleBuyers(buyers,channel)
  return {...next,selected:eligible.slice(0,next.brief.count).map(b=>b.id),
    activeId:undefined,stage:eligible.length?'shortlist':'unavailable',chains:false}
}

function keyFor(draft:Draft){
  return draft.buyerId+(draft.kind==='objection'?':price':draft.kind==='followup'?':followup':'')
}
function retainEdit(room:Room,pending:Record<string,Draft>,next:Draft){
  const previous=pending[keyFor(next)]
  if(!previous||(previous.id===next.id&&previous.body===next.body&&previous.subject===next.subject))return
  const saved=room.drafts.some(item=>item.id===previous.id&&item.body===previous.body&&
    item.subject===previous.subject&&item.brandName===previous.brandName&&
    JSON.stringify(item.brief)===JSON.stringify(previous.brief))
  if(!saved)pending['edit:'+crypto.randomUUID()]=previous
}
function stash(room:Room,thread:Thread){
  const pending={...thread.pending}
  const draft=thread.working
  if(draft){
    const key=keyFor(draft)
    // Applying a suggestion gives the revision a new ID. Keep the previous
    // copy recoverable when leaving this buyer, without saving each keystroke.
    if(pending[key]?.id!==draft.id)retainEdit(room,pending,draft)
    pending[key]=draft
  }
  return pending
}
export function recallDraft(room:Room,draft:Room['drafts'][number],current?:Thread):Thread|undefined {
  const owner=room.threads.find(item=>item.id===draft.threadId)
  const original=current??owner
  if(!owner||!original||draft.brandId!==room.brand.id||!room.threads.some(t=>t.id===original.id))return
  return activateDraft(room,original,draft)
}

export function canResumeDraft(room:Room,current:Thread,key:string){
  const draft=current.pending?.[key]
  if(!draft||draft.brandId!==room.brand.id)return false
  // Hide only the active draft's cache. The same buyer may also have
  // a separate introduction, follow-up or objection reply.
  return key.startsWith('edit:')||(key===keyFor(draft)&&(!current.working||key!==keyFor(current.working)))
}

export function updateWorkingDraft(thread:Thread, draft:Draft):Thread {
  const current=thread.working
  if(!current||current.id===draft.id||draft.translationOf!==current.id)return {...thread,working:draft}
  // Keep the source immediately accessible, including after a reload. Do not
  // wait for a buyer switch to promote the working snapshot into history.
  const pending={...thread.pending}
  const key=keyFor(current)
  if(pending[key]?.id===current.id)delete pending[key]
  pending['edit:'+crypto.randomUUID()]=current
  return {...thread,working:draft,pending}
}

export function restoreEdit(room:Room,current:Thread,key:string):Thread|undefined {
  const draft=current.pending?.[key]
  if(!draft||!canResumeDraft(room,current,key))return
  const pending={...current.pending}
  delete pending[key]
  const next=activateDraft(room,{...current,pending},draft)
  // Reopening an existing version is not a request to rewrite it using
  // the previous recipient's language or length.
  return {...next,brief:{...next.brief,language:draft.brief.language,concise:draft.brief.concise},
    intention:draft.kind==='followup'?'followup':'email'}
}

export function activateDraft(room:Room,original:Thread,draft:Draft):Thread{
  const pending=stash(room,original)
  retainEdit(room,pending,draft)
  delete pending[keyFor(draft)]
  return {...original,pending,stage:'draft',activeId:draft.buyerId,blockedBy:undefined,
    working:draft,objection:draft.kind==='objection'}
}
export function prepareDraft(thread:Thread,room:Room,buyer:Buyer,objection=false,followup=false):Thread {
  const next=revise(thread,{email:true})
  const pending=stash(room,next)
  const key=buyer.id+(objection?':price':followup?':followup':'')
  const working=pending[key]??newDraft(room.brand,buyer,next.brief,objection?'objection':followup?'followup':'intro')
  return {...next,stage:'draft',working,activeId:buyer.id,objection,pending,
    selected:next.selected.includes(buyer.id)?next.selected:[buyer.id]}
}

export function handleRequest(thread:Thread,room:Room,projects:ProjectData[],lang:Lang,text:string):Thread {
  const buyers=projectBuyers(room,projects).filter(buyer=>!isSampleBuyer(buyer))
  const goal=parseGoal(text,buyers)
  const proposal=room.enabled?detectMemory(text,lang):undefined
  const fields:Partial<Brief>={}
  if(/短啲|簡短|精簡|簡潔|\b(short|shorter|concise|brief email)\b/i.test(text))fields.concise=true
  if(/(?:標準|一般|正常)(?:嘅|的)?(?:篇幅|長度)|詳細|長啲|\b(?:(?:standard|normal|regular)[ \u2010\u2011-]length|longer|more details?|detailed)\b/i.test(text))fields.concise=false
  for(const key of ['channel','product','market','count','language','email'] as const){
    if(goal[key]!==undefined)Object.assign(fields,{[key]:goal[key]})
  }
  if(goal.count)fields.count=Math.min(goal.count,Math.max(buyers.length,24))
  if(goal.intent==='objection')fields.email=true
  if(goal.market&&marketKey(goal.market)===marketKey(thread.brief.market))fields.market=thread.brief.market
  if(goal.product&&/^(泰國米|Thai rice)$/i.test(goal.product))fields.product='Thai rice'
  const next=revise(message({...thread,compose:''},{by:'user',text}),fields)
  next.proposal=proposal&&!room.memories.some(m=>m.text===proposal.text)?
    {...proposal,date:new Date().toISOString(),id:crypto.randomUUID()}:undefined
  next.lastSearch=goal.research
  next.chains=goal.chains
  const pool=usableBuyers(room,projects,next.brief)
  const hasSource=Boolean(projects.find(p=>p.brand.id===room.brand.id)?.source)
  const named=pool.filter(b=>text.toLowerCase().includes(b.name.toLowerCase()))
  const explicit=pool.find(b=>b.id===goal.buyerId)??(named.length===1?named[0]:undefined)
  const candidate=explicit??pool.find(b=>b.id===next.activeId)
  const selected=next.selected.length===1?pool.find(b=>b.id===next.selected[0]):undefined
  // Only inherit a buyer for an unambiguous follow-up. An unknown or out-of-market
  // addressee must never silently turn into the company from a previous draft.
  const different=/另一間|另一家|其他公司|(?:畀|俾|給|致)\s*(?!佢哋|佢|對方)\S|\b(?:to|for|with)\s+(?!(?:them|him|her|this (?:buyer|company)|the same (?:buyer|company))\b)\S/i.test(text)
  const target=explicit??(goal.buyerId||named.length>1||different?undefined:candidate??selected)
  if(/(?:send (?:it|this|the email|an email)|寄出|發送|傳送|幫我寄)/i.test(text)){
    return {...next,stage:'blocked'}
  }
  if(/(?:last (?:week|time)|上次|上星期|上週).*(?:buyers?|list|companies|間|買家|名單)|saved (?:list|shortlist)|儲存嘅名單/i.test(text))return {...next,stage:'list'}
  if(goal.intent==='unknown'&&/(?:品牌資料|品牌介紹|brand (?:profile|details))/i.test(text))return {...next,stage:'profile'}
  if(goal.intent==='document'||(next.source&&goal.intent==='unknown'&&!proposal&&!goal.buyerId&&fields.concise===undefined)){
    return {...next,stage:'document',source:hasSource&&(next.source||/\btc[- ]?01\b/i.test(text))}
  }
  if(goal.intent==='report')return {...next,stage:'report'}
  if(goal.chains)return {...next,stage:'gap'}
  if(goal.intent==='meeting'){
    return {...next,stage:target?'meeting':'recipient',intention:'meeting',activeId:target?.id}
  }
  if(goal.intent==='objection'||goal.intent==='email'||(thread.stage==='recipient'&&goal.buyerId)){
    if(target){
      if(thread.stage==='recipient'&&thread.intention==='meeting')return {...next,stage:'meeting',activeId:target.id}
      return prepareDraft(next,room,target,goal.intent==='objection'||(thread.stage==='recipient'&&!!thread.objection))
    }
    if(!goal.count||different)return {...next,stage:'recipient',activeId:undefined,intention:'email',objection:goal.intent==='objection'}
  }
  if(named.length>=2||((goal.intent==='compare'||goal.intent==='list')&&candidate&&goal.buyerId)){
    const chosen=named.length?named:[candidate!]
    return {...revise(next,{channel:undefined,count:chosen.length}),stage:'shortlist',
      selected:chosen.map(b=>b.id),activeId:chosen.length===1?chosen[0].id:undefined}
  }
  if(next.working&&thread.stage==='draft'&&!goal.channel&&!goal.count&&!goal.market&&
    (goal.product||goal.language||next.proposal||fields.concise!==undefined)){
    return {...next,stage:'draft',activeId:next.working.buyerId}
  }
  if(goal.intent==='unknown'&&!goal.channel&&!goal.count&&!goal.product&&!goal.market){
    if(goal.buyerId&&target)return {...next,stage:'shortlist',selected:[target.id],activeId:target.id}
    return {...next,stage:'clarify'}
  }
  if(!pool.length)return {...next,stage:'unavailable'}
  if(next.brief.channel)return chooseChannel(next,pool,next.brief.channel)
  return {...next,stage:'choose'}
}
