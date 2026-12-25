import { isSampleBuyer, type Buyer, type Lang } from './model'
import type { BuyerBriefMode, Line, Room, Thread } from './session'
import { cleanInput, isLocalSalesPlan, looksLikeActionRequest, mentionBuyers, type SalesAdviceScope } from './sales-recommendation'
import { message } from './route'
import { findNote, topics } from './relationship'
import { activeEvents, currentUpdate, gaps, questionFor, resolvePlaybook, scopedDeals, stageLabelFor, type Gap, type Opportunity } from './opportunities'
import { defaultBuyerQuestion, defaultMeetingQuestions } from './playbook-pack'
import { latestFollowup, latestOutcome, singaporeDate } from './followup'
import { buyerMomentum, dealMomentum, outcomeText, type Momentum } from './buyer-momentum'

type BriefAsk = { mode:BuyerBriefMode; buyerIds:string[]; query?:string; version?:number }
type ReadyAsk = BriefAsk & { target:'quote'|'proposal' }
type BriefContext = { buyerId?:string; version?:number; brief?:BuyerBriefMode }
type Scope = { room:Room; buyers:Buyer[]; lang:Lang; today?:string; scope?:SalesAdviceScope; temporary?:boolean }
type BriefDeal = { id:string; name:string; stage:string; due?:string; gaps:string[]; momentum:Momentum }
type HistoryItem = { at:string; text:string }
export type BuyerNextStep = {
  action:string; reason:string; question?:string; dealId?:string; dealName?:string
  kind:'stop'|'review'|'wait'|'ask'|'prepare'
}
export type BuyerCallPrep = {
  goal:string; confirmed:string[]; unknown:string[]; concerns:string[]; questions:string[]
}
export type BuyerReadiness = {
  target:'quote'|'proposal'; verdict:'stopped'|'not_ready'|'ready_to_prepare'
  summary:string; deals:{name:string; stage:string; met:string[]; missing:{label:string; question:string}[]}[]
}
export type BuyerNudge = {kind:'stop'|'wait'|'review'|'now'; reason:string; text?:string; sendOn?:string}
export type BuyerBrief = {
  kind:'brief'; mode:BuyerBriefMode; buyer:{id:string; name:string; version:number}
  momentum:Momentum; deals:BriefDeal[]; missing:string[]; history:HistoryItem[]
  memory?:{detail:string; topics:string[]; timing:string}
  latestDraft?:{subject:string; date:string; opportunity?:string}
  next?:BuyerNextStep
  prep?:BuyerCallPrep
  ready?:BuyerReadiness
  nudge?:BuyerNudge
}
type Clarification = {kind:'clarify'; mode:BuyerBriefMode; text:string}
type BriefResult = BuyerBrief | Clarification

const questions: [BuyerBriefMode, RegExp][] = [
  ['next', /^(?:what should i ask|what question should i ask|next question)(?:\s+(?:(?:for|about|with)\s+)?(.+))?$/i],
  ['next', /^(.*?)(?:下一步點問|應該問咩|建議問題)$/],
  ['prep', /^(?:prepare (?:me )?(?:for )?(?:a )?(?:call|meeting|conversation)|call prep|meeting prep)(?: (?:with|for) (.+))?$/i],
  ['prep', /^(?:幫我)?準備同\s*(.+?)\s*(?:傾|開會|通話)$/],
  ['prep', /^(.*?)(?:通話準備|開會準備|會談準備)$/],
  ['why', /^(?:why(?: is that| so| now)?|點解(?:呢|會咁|咁樣)?|為何)$/i],
  ['missing', /^(?:what(?:'s| is) (?:still )?missing|what (?:else )?do we (?:still )?need|what (?:don't|do not) we know(?: yet)?|what (?:remains|is still) (?:unknown|unconfirmed)|what are the gaps)(?: (?:for|about|with|on) (.+))?$/i],
  ['missing', /^(.*?)(?:仲[差爭欠](?:啲)?咩|有咩未確認|仲有咩未清楚|仲有咩未知|欠咩資料)$/],
  ['history', /^(?:what happened(?: before| last time)?|(?:show(?: me)? |what(?:'s| is) )?(?:the )?(?:history|timeline)|what did we discuss(?: last time)?)(?: (?:with|for|on|about|of) (.+))?$/i],
  ['history', /^what did (.+) (?:say|ask for)(?: last time)?$/i],
  ['history', /^(?:我哋)?(?:之前|上次)同\s*(.+?)\s*(?:傾|講)(?:過|咗)?(?:啲)?咩$/],
  ['history', /^(.*?)(?:之前講過(?:啲)?咩|之前發生咩事|上次講(?:過|咗)?咩|時間線|對話紀錄|跟進紀錄)$/],
  ['status', /^(?:where are we(?: at| now)?|(?:what(?:'s| is) |show(?: me)? )?(?:the )?(?:latest|latest update|(?:current |latest )?(?:status|progress)|buyer brief|(?:latest |last |saved )+draft|confirmed (?:memory|preferences)|active opportunities)|what(?:'s| is) (?:pending|happening|new))(?: (?:of|for|with|on|about) (.+))?$/i],
  ['status', /^(?:what do we (?:know|remember) about|what do you remember about|catch me up on|update me on|brief me on|give me (?:a )?(?:buyer )?brief (?:on|for)|how are things with|how's it going with) (.+)$/i],
  ['status', /^how (?:is|are) (.+?) doing$/i],
  ['status', /^(?:(?:what(?:'s| is)|show(?: me)?) (?:the )?)?(.+?)(?:'s)? (?:(?:latest|current) (?:status|draft|update)|status|progress|buyer brief|confirmed preferences|active opportunities)$/i],
  ['status', /^(.*?)(?:跟到(?:邊度|邊|點)|跟成點|(?:而家|依家|目前)(?:點樣|點|咩情況|咩狀態|進展)|最新(?:進展|情況|狀態|消息|草稿)|咩情況|咩狀態|有咩新消息|情況點|進展如何|買家簡報|有咩商機|有咩偏好|已確認偏好|買家記憶)$/],
]

export function parseBuyerBriefAsk(input:string,buyers:Buyer[],context:BriefContext={}):BriefAsk|undefined {
  const text=cleanInput(input).replace(/[?!.。！]+$/,'').trim()
  if(!text||text.length>240||/[\r\n]/.test(input))return
  const lower=text.toLowerCase()
  const planned=planAsk(text,buyers,context)
  if(planned)return planned
  if(looksLikeActionRequest(lower)&&!/^update me on /.test(lower))return
  if(/\b(?:documents?|files?|sources?|pdf|reports?|replied|wrote|said|reply|email|write|draft a|send|schedule|reschedule|prepare|translate|compare|then|and (?:create|set|mark|draft|update|edit|save))\b|文件|資料來源|佢話|回覆|回信|電郵|寫信|翻譯|比較|排期|安排|跟住|然後|[?。！？]/i.test(lower))return
  if(context.brief&&!context.buyerId){
    const {ids,remaining}=mentionBuyers(lower,buyers)
    if(ids.length&&!remaining.trim())return {mode:context.brief,buyerIds:ids}
  }
  const patterns=context.brief ? [...questions,
    ['status', /^(?:what about|how about) (.+)$/i] as [BuyerBriefMode,RegExp],
    ['status', /^(?:咁)?(.+?)呢$/] as [BuyerBriefMode,RegExp]] : questions
  for(const [mode,pattern] of patterns){
    const match=pattern.exec(text)
    if(!match)continue
    const query=(match[1]??'').replace(/^(?:(?:the )?(?:buyer|client|customer) |關於|睇下|睇吓|買家|客戶)\s*/i,'')
      .replace(/(?:嘅|的|目前|[,，])\s*$/,'').trim()
    if(!query||/^(?:them|they|this buyer|this client|呢個買家|佢哋|佢|我哋)$/i.test(query)){
      if(!context.buyerId&&!context.brief&&!query)return
      return {mode,buyerIds:context.buyerId?[context.buyerId]:[],version:context.version}
    }
    const {ids,remaining}=mentionBuyers(query.toLowerCase(),buyers)
    if(ids.length>1)return {mode,buyerIds:ids}
    if(ids.length===1&&!remaining.replace(/["“”'「」]/g,'').trim())return {mode,buyerIds:ids}
    if(/^(?:the |my |our )?(?:team|project|workspace|all buyers|pipeline|today|all|all opportunities|this week|the brief|the proposal|今日|全部|所有買家)$/i.test(query))return
    return {mode,buyerIds:[],query}
  }
}

export function currentBuyerBrief(thread?:Thread){
  const line=thread?.log.at(-1)
  return thread?.stage==='report'&&line?.by==='assistant'&&line.buyerBrief&&!line.buyerBrief.closed ? line : undefined
}

export function briefContext(thread:Thread):BriefContext {
  const line=currentBuyerBrief(thread)
  if(line)return {buyerId:line.buyerId,version:line.buyerBrief?.version,brief:line.buyerBrief?.mode}
  const buyerId=thread.activeId
  if(!buyerId||thread.blockedBy||thread.stage==='clarify'||isLocalSalesPlan(thread.plan)||thread.plan?.assistant?.reply?.unresolved)return {}
  return {buyerId,version:thread.plan?.assistant?.versions[buyerId]??
    (thread.working?.buyerId===buyerId?thread.working.buyerVersion:undefined)}
}

function available(scope:Scope){
  return scope.room.enabled&&!scope.temporary&&scope.scope?.role!=='viewer'
}

function planAsk(text:string,buyers:Buyer[],context:BriefContext):BriefAsk|undefined {
  const ready=readyAsk(text,buyers,context)
  if(ready)return ready
  const nudge=nudgeAsk(text,buyers,context)
  if(nudge)return nudge
  for(const [mode,pattern] of questions){
    if(mode!=='next'&&mode!=='prep')continue
    const match=pattern.exec(text)
    if(!match)continue
    const query=(match[1]??'').replace(/^(?:(?:the )?(?:buyer|client|customer) |關於|買家|客戶)\s*/i,'')
      .replace(/(?:嘅|的|[,，])\s*$/,'').trim()
    if(!query||/^(?:them|they|this buyer|this client|呢個買家|佢哋|佢)$/i.test(query)){
      if(!context.buyerId&&!context.brief)return {mode,buyerIds:[]}
      return {mode,buyerIds:context.buyerId?[context.buyerId]:[],version:context.version}
    }
    const {ids,remaining}=mentionBuyers(query.toLowerCase(),buyers)
    if(ids.length>1)return {mode,buyerIds:ids}
    if(ids.length===1&&!remaining.replace(/["“”'「」]/g,'').trim())return {mode,buyerIds:ids}
    return {mode,buyerIds:[],query}
  }
}

function nudgeAsk(text:string,buyers:Buyer[],context:BriefContext):BriefAsk|undefined {
  const patterns=[
    /^(?:should i (?:nudge|chase)|nudge suggestion|follow[- ]?up wording)(?:\s+(?:(?:for|with)\s+)?(.+))?$/i,
    /^(?:when should i )?(?:nudge|chase)(?:\s+(?:(?:for|with)\s+)?(.+))?$/i,
    /^(.*?)(?:幾時開口跟進|點樣開口跟進|跟進建議|應該幾時跟進)$/,
  ]
  for(const pattern of patterns){
    const match=pattern.exec(text)
    if(!match)continue
    const query=(match[1]??'').replace(/^(?:(?:the )?(?:buyer|client) |關於|買家)\s*/i,'').replace(/(?:嘅|的)\s*$/,'').trim()
    if(!query||/^(?:them|they|this buyer|呢個買家|佢)$/i.test(query)){
      if(!context.buyerId&&!context.brief)return
      return {mode:'nudge',buyerIds:context.buyerId?[context.buyerId]:[],version:context.version}
    }
    const {ids,remaining}=mentionBuyers(query.toLowerCase(),buyers)
    if(ids.length>1)return {mode:'nudge',buyerIds:ids}
    if(ids.length===1&&!remaining.replace(/["“”'「」]/g,'').trim())return {mode:'nudge',buyerIds:ids}
    return {mode:'nudge',buyerIds:[],query}
  }
}

function readyAsk(text:string,buyers:Buyer[],context:BriefContext):ReadyAsk|undefined {
  const patterns=[
    /^(?:is|are)\s+(.+?)\s+ready for (?:a |an )?(quote|quotation|proposal)$/i,
    /^ready for (?:a |an )?(quote|quotation|proposal)(?: (?:for|with) (.+))?$/i,
    /^(.*?)(?:係咪適合|適唔適合|可唔可以)(?:發|出)?(報價|提案|方案)$/,
    /^(?:係咪適合|適唔適合)(報價|提案)(?:畀|俾)?\s*(.*)$/,
  ]
  for(const pattern of patterns){
    const match=pattern.exec(text)
    if(!match)continue
    const target:'quote'|'proposal'=/quote|quotation|報價/i.test(match[0])?'quote':'proposal'
    const named=match[1]&&!/^(quote|quotation|proposal|報價|提案|方案)$/i.test(match[1])?match[1]:(match[2]??'')
    const query=named.replace(/^(?:(?:the )?(?:buyer|client) |買家)\s*/i,'').trim()
    if(!query||/^(?:them|they|this buyer|呢個買家|佢)$/i.test(query)){
      if(!context.buyerId&&!context.brief)return {mode:'ready',buyerIds:[],target}
      return {mode:'ready',buyerIds:context.buyerId?[context.buyerId]:[],version:context.version,target}
    }
    const {ids,remaining}=mentionBuyers(query.toLowerCase(),buyers)
    if(ids.length>1)return {mode:'ready',buyerIds:ids,target}
    if(ids.length===1&&!remaining.replace(/["“”'「」]/g,'').trim())return {mode:'ready',buyerIds:ids,target}
    return {mode:'ready',buyerIds:[],query,target}
  }
}

function gapQuestions(room:Room,deal:Opportunity,lang:Lang){
  const update=currentUpdate(deal)
  const playbook=resolvePlaybook(room,deal)
  return (update?.gaps??[]).map(gap=>questionFor(playbook,gap as Gap)[lang])
}

function planFor(room:Room,buyer:Buyer,lang:Lang,deals:BriefDeal[],momentum:Momentum,memory:ReturnType<typeof findNote>,today:string){
  const zh=lang==='zh'
  const focus=deals.find(deal=>deal.id===momentum.dealId)??deals[0]
  const record=(room.opportunities??[]).find(deal=>deal.id===focus?.id)
  const asked=record?gapQuestions(room,record,lang):[]
  const fallback=defaultBuyerQuestion(room.brand)[lang]
  const question=momentum.code==='opted_out'||momentum.code==='waiting_on_us'||momentum.code==='waiting_on_buyer'
    ?undefined:asked[0]??(deals.length?undefined:fallback)
  const kind:BuyerNextStep['kind']=momentum.code==='opted_out'?'stop'
    :momentum.code==='waiting_on_us'?'review'
    :momentum.code==='waiting_on_buyer'||momentum.code==='scheduled'?'wait'
    :question?'ask':'prepare'
  const next:BuyerNextStep={kind,action:momentum.action,reason:momentum.reason,
    ...(question?{question}:{}),...(focus?{dealId:focus.id,dealName:focus.name}:{})}
  const confirmed=[
    ...(memory?[memory.detail||memory.topics.map(key=>topics[key][lang]).join(zh?'、':', '),memory.timing].filter(Boolean):[]),
    ...deals.map(deal=>[deal.name,deal.stage,deal.due].filter(Boolean).join(' · ')),
  ]
  const unknown=deals.flatMap(deal=>deal.gaps)
  if(!deals.length&&!memory)unknown.push(zh?'未有已確認嘅買家需要。':'No confirmed buyer needs on record.')
  const concerns=[momentum.reason]
  const questionsOut:string[]=[]
  if(momentum.code!=='opted_out'){
    for(const deal of deals){
      const item=(room.opportunities??[]).find(row=>row.id===deal.id)
      if(!item)continue
      for(const text of gapQuestions(room,item,lang)){
        if(!questionsOut.includes(text))questionsOut.push(text)
        if(questionsOut.length===3)break
      }
      if(questionsOut.length===3)break
    }
    if(!questionsOut.length){
      for(const item of defaultMeetingQuestions(room.brand))questionsOut.push(item[lang])
      if(!questionsOut.length)questionsOut.push(fallback)
    }
  }
  const prep:BuyerCallPrep={
    goal:momentum.code==='opted_out'
      ?(zh?'唔好安排通話或外聯。':'Do not arrange a call or outreach.')
      :momentum.action,
    confirmed,unknown:unknown.slice(0,6),concerns,questions:questionsOut.slice(0,3),
  }
  const topic=memory?.topics.slice(0,2).map(key=>topics[key][lang]).join(zh?'、':', ')
  const waitOn=deals.find(deal=>deal.due)?.due
  let nudge:BuyerNudge
  if(momentum.code==='opted_out')nudge={kind:'stop',reason:zh?'買家要求停止聯絡，唔好再追。':'The buyer asked to stop contact. Do not chase.'}
  else if(momentum.code==='waiting_on_buyer'&&waitOn&&waitOn>today)nudge={kind:'wait',sendOn:waitOn,
    reason:zh?`下次已排跟進係 ${waitOn}，未到日期唔好催。`:`The next follow-up is scheduled for ${waitOn}. Do not chase before then.`}
  else if(['waiting_on_us'].includes(momentum.code)||momentum.code==='draft')nudge={kind:'review',reason:momentum.action}
  else if(['due','overdue','stalled','waiting_on_buyer'].includes(momentum.code))nudge={kind:'now',reason:momentum.reason,
    text:zh?`你好 ${buyer.name} 團隊，想跟進一下${topic?'之前提到嘅'+topic:'之前嘅討論'}。有冇咩資料想我哋補充，幫你哋推進下一步？`
      :`Hello ${buyer.name} team, I wanted to check in${topic?` on ${topic}`:' after our last conversation'}. Is there anything you need from us to move this forward?`}
  else nudge={kind:'wait',reason:momentum.action}
  return {next,prep,nudge}
}

function assembleBuyerBrief(input:Scope,buyer:Buyer,mode:BuyerBriefMode):BuyerBrief {
  const {room,lang,scope}=input
  const today=input.today??singaporeDate()
  const zh=lang==='zh'
  const memory=findNote(room,buyer)
  const all=scopedDeals(room,buyer)
  const visible=all.filter(deal=>scope?.role!=='editor'||Boolean(scope.actorId&&deal.ownerId===scope.actorId))
  const deals:BriefDeal[]=[]
  const history:HistoryItem[]=[]
  const drafts:NonNullable<BuyerBrief['latestDraft']>[]=[]
  if(memory)history.push({at:memory.date,text:[zh?'已確認買家記憶':'Buyer memory confirmed',...memory.topics.map(key=>topics[key][lang])].join(' · ')})
  for(const deal of visible){
    const playbook=resolvePlaybook(room,deal)
    const events=activeEvents(deal)
    for(const event of events){
      if(event.kind==='update'){
        history.push({at:event.date,text:[deal.name,stageLabelFor(event.stage,lang,playbook),
          ...(event.topics??[]).map(key=>topics[key][lang])].join(' · ')})
      }else drafts.push({subject:event.subject,date:event.date,opportunity:deal.name})
    }
    const update=currentUpdate(deal)
    if(!update)continue
    const validEvents=new Set(events.filter(event=>event.kind==='update').map(event=>event.id))
    for(const record of room.followups??[]){
      if(record.dealId!==deal.id||!validEvents.has(record.eventId)||record.status!=='done'||!record.result)continue
      history.push({at:record.date,text:`${deal.name} · ${outcomeText(record,lang,playbook.base)}`})
    }
    const outcome=latestOutcome(room,deal.id,update.id)
    if(['won','lost'].includes(update.stage)||['won','lost'].includes(latestOutcome(room,deal.id)?.result??''))continue
    const latest=latestFollowup(room,deal.id,update.id)
    const due=latest?.status==='open'?latest.dueDate:undefined
    const stage=stageLabelFor(update.stage,lang,playbook)
    const missing=update.gaps.map(key=>gaps[key][lang])
    if(due)history.push({at:latest!.date,text:`${deal.name} · ${zh?'安排跟進':'Follow-up scheduled'} · ${due}`})
    if(!due&&!update.timing.trim())missing.push(zh?'下一次跟進日期':'Next follow-up date')
    const draft=events.findLast(event=>event.kind==='draft'&&event.date>=update.date)
    deals.push({id:deal.id,name:deal.name,stage,due,gaps:missing,
      momentum:dealMomentum({today,lang,due,outcome,updated:update.date,draft:draft?.date,stage,base:playbook.base})})
  }
  for(const draft of room.drafts){
    if(draft.brandId!==room.brand.id||draft.buyerId!==buyer.id||draft.buyerVersion!==buyer.version)continue
    drafts.push({subject:draft.subject,date:draft.date})
  }
  for(const draft of drafts)history.push({at:draft.date,text:[draft.opportunity,zh?'儲存私人草稿':'Private draft saved',draft.subject].filter(Boolean).join(' · ')})
  const missing=deals.flatMap(deal=>deal.gaps.length?[`${deal.name} · ${deal.gaps.join(zh?'、':', ')}`]:[])
  if(!deals.length&&!memory)missing.push(zh?'未有已確認嘅買家需要或活躍商機。':'No confirmed buyer needs or active opportunity on record.')
  if(!deals.length&&memory)missing.push(zh?'未有活躍商機。':'No active opportunity on record.')
  const momentum=buyerMomentum({room,buyer,lang,deals,visible,restricted:visible.length<all.length})
  const plan=planFor(room,buyer,lang,deals,momentum,memory,today)
  return {
    kind:'brief',mode,buyer:{id:buyer.id,name:buyer.name,version:buyer.version!},momentum,deals,missing,
    history:history.sort((left,right)=>right.at.localeCompare(left.at)).slice(0,6),
    latestDraft:drafts.sort((left,right)=>right.date.localeCompare(left.date))[0],
    next:plan.next,prep:plan.prep,nudge:plan.nudge,
    ...(memory?{memory:{detail:memory.detail,timing:memory.timing,topics:memory.topics.map(key=>topics[key][lang])}}:{}),
  }
}

function resolveBriefBuyer(input:Scope,ask:BriefAsk,version?:number):BriefResult {
  const zh=input.lang==='zh'
  const clarify=(text:string):Clarification=>({kind:'clarify',mode:ask.mode,text})
  if(ask.buyerIds.length>1)return clarify(zh?'提到多過一間買家。想先睇邊一間？':'More than one buyer matches. Which one should we review first?')
  if(!ask.buyerIds.length)return clarify(ask.query
    ?(zh?`喺呢個品牌搵唔到「${ask.query}」，請用完整買家名稱。`:`I couldn’t match “${ask.query}” in this brand. Try the full buyer name.`)
    :(zh?'想了解邊間買家？請輸入買家名稱。':'Which buyer do you mean? Include their name.'))
  const buyer=input.buyers.find(candidate=>candidate.id===ask.buyerIds[0])
  if(!buyer||isSampleBuyer(buyer)||buyer.eligibility!=='accepted'||buyer.unclassified||!buyer.version||
    (version!==undefined&&version!==buyer.version))return clarify(zh?'買家資料已變更或未獲確認，請重新揀選。':'This buyer changed or is unavailable. Choose an active buyer again.')
  const brief=assembleBuyerBrief(input,buyer,ask.mode)
  if(ask.mode!=='ready')return brief
  return {...brief,ready:readiness(input,buyer,brief,(ask as ReadyAsk).target??'quote')}
}

function readiness(input:Scope,buyer:Buyer,brief:BuyerBrief,target:'quote'|'proposal'):BuyerReadiness {
  const zh=input.lang==='zh'
  if(brief.momentum.code==='opted_out')return {
    target,verdict:'stopped',deals:[],
    summary:zh?'買家要求停止聯絡，唔好準備報價或提案。':'The buyer asked to stop contact. Do not prepare a quote or proposal.',
  }
  const deals=brief.deals.map(deal=>{
    const record=(input.room.opportunities??[]).find(item=>item.id===deal.id)
    const playbook=record?resolvePlaybook(input.room,record):resolvePlaybook(input.room)
    const update=record?currentUpdate(record):undefined
    const missing=(update?.gaps??[]).map(gap=>({label:gaps[gap][input.lang],question:questionFor(playbook,gap)[input.lang]}))
    const met=[deal.stage,...(brief.memory?[brief.memory.detail||brief.memory.topics.join(zh?'、':', ')]:[]),
      ...(update?.timing.trim()?[update.timing]:[])].filter(Boolean)
    const early=target==='quote'?!['quotation','negotiation'].includes(update?.stage??'')
      :!['proposal','quotation','negotiation'].includes(update?.stage??'')
    if(early)missing.unshift({
      label:zh?'階段仍未去到呢一步':'Stage is earlier than this step',
      question:zh?'而家最想先確認邊一項？':'Which detail should we confirm before this step?',
    })
    return {name:deal.name,stage:deal.stage,met,missing}
  })
  const open=!deals.length||deals.some(deal=>deal.missing.length)
  return {
    target,deals,verdict:open?'not_ready':'ready_to_prepare',
    summary:open?(zh?'仲未適合準備。先補齊下面未確認嘅資料。':'Not ready to prepare yet. Confirm the missing details first.')
      :(zh?'紀錄顯示可以開始準備，但價錢、存貨同交期仍未確認，亦唔會寄出。':'Records support preparing this step. Price, stock and delivery are still unconfirmed, and nothing is sent.'),
  }
}

export function resolveBuyerBrief(input:Scope&{text:string;context?:BriefContext}):BriefResult|undefined {
  if(!available(input))return
  const ask=parseBuyerBriefAsk(input.text,input.buyers,input.context)
  if(!ask)return
  return resolveBriefBuyer(input,ask,ask.version)
}

export function readBuyerBrief(input:Scope,line:Line):BriefResult|undefined {
  if(!available(input)||!line.buyerBrief||line.by!=='assistant')return
  const {mode,version}=line.buyerBrief
  if(!line.buyerId||!version)return {kind:'clarify',mode,text:line.text}
  return resolveBriefBuyer(input,{mode,buyerIds:[line.buyerId]},version)
}

export function buildLocalBuyerBriefTurn(base:Thread,result:BriefResult,text:string,lang:Lang):Thread {
  const asked=message({...base,compose:''},{by:'user',text})
  const zh=lang==='zh'
  const line:Line=result.kind==='clarify'?{by:'assistant',text:result.text,buyerBrief:{mode:result.mode}}:{
    by:'assistant',buyerId:result.buyer.id,buyerBrief:{mode:result.mode,version:result.buyer.version},
    text:[result.buyer.name,result.mode==='history'?(zh?'最近紀錄':'Recent activity'):
      result.mode==='missing'?(zh?'待確認資料':'Open questions'):result.momentum.label,
      result.mode==='next'?(result.next?.question??result.next?.action??''):
      result.mode==='prep'?(result.prep?.goal??''):
      result.mode==='missing'?result.missing.slice(0,2).join(' · ')|| (zh?'未有列明缺漏':'No gaps listed'):
        result.mode==='history'?result.history[0]?.at.slice(0,10)??(zh?'未有紀錄':'No activity'):result.momentum.reason].join(' · '),
  }
  return {...message(asked,line),stage:'report',activeId:line.buyerId,
    plan:base.plan?.assistant?.reply?base.plan:undefined,awaitingSource:false,
    blockedBy:undefined,requestedBuyer:undefined,lastSearch:false,chains:false}
}
