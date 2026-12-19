'use client'

import {useEffect,useRef,useState} from 'react'
import {Check,ChevronRight,Inbox,LockKeyhole,Mail,Sparkles} from 'lucide-react'
import type {Studio} from './use-studio'
import type {Buyer,Lang} from './model'
import {currentUpdate,gaps,gapsFor,opportunityDraft,resolvePlaybook,scopedDeals,stageLabelFor,stagesFor,type Opportunity,type Stage} from './opportunities'
import {findNote,topics,type Copy} from './relationship'
import {eligibleOutreach} from './inbox'
import {describe,laneFor,proposeReplyUpdate,saveReplyDraft,saveReplyUpdate,
  type Lane,type ReplyApproval,type ReplyReview,type Signal} from './buyer-reply'
import { ReplyActionBoard } from './reply-action-board'
import { replyCreateEventId, replyLoopLinks, skippedReplySignals } from './reply-action'
import './buyer-reply.css'

function GmailReview({s,buyer}:{s:Studio;buyer:Buyer}){
  const {t,room,mailboxReply,lang}=s
  const [choice,setChoice]=useState('')
  const item=room.mailboxItems?.find(entry=>entry.id===mailboxReply?.itemId)
  if(!item)return null
  const choices=eligibleOutreach(room,buyer,item)
  const picked=choices.find(entry=>entry.attempt.id===choice)
  const format=(value:string)=>new Intl.DateTimeFormat(lang==='zh'?'zh-HK':'en-GB',
    {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Singapore'}).format(new Date(value))
  return <section className="gm-review">
    <strong>{item.subject}</strong><span>{item.sender} · {format(item.receivedAt)}</span>
    {item.state==='recorded'?<p role="status">{t('已記錄回覆，跟進日期不變。','Reply recorded. Follow-up date unchanged.')}</p>:
      choices.length>0?<><label>{t('呢封回覆係跟進邊次電郵？','Which email did the buyer reply to?')}
        <select value={choice} onChange={event=>setChoice(event.target.value)}>
          <option value="">{t('揀選商機同外聯時間','Select an opportunity and email')}</option>
          {choices.map(({deal,attempt})=><option key={attempt.id} value={attempt.id}>{deal.name} · {format(attempt.date)}</option>)}
        </select>
      </label>
      <button type="button" className="g-btn" disabled={!picked||s.pilot?.status!=='saved'}
        onClick={()=>picked&&s.recordMailboxReply(picked.deal.id,picked.attempt.id)}>
        <Check size={15}/>{t('確認回覆紀錄','Confirm reply outcome')}</button></>:
      <small>{t('未有符合嘅外聯電郵。仍可私人分析。','No eligible earlier email. You can still review this message privately.')}</small>}
  </section>
}

export function IncomingMessage({s,unresolved=false}:{s:Studio;unresolved?:boolean}){
  const {t,thread}=s
  const buyers=s.all.filter(b=>b.eligibility==='accepted'&&b.version&&!b.unclassified)
  const [id,setId]=useState(unresolved?'':s.mailboxReply?.buyerId??s.active?.id??'')
  const [text,setText]=useState(()=>{
    if(s.mailboxReply)return s.mailboxReply.text
    if(!unresolved)return ''
    const raw=thread.log.findLast(l=>l.by==='user')?.text??''
    return raw.trim()
  })
  const buyer=buyers.find(b=>b.id===id)
  const prefix='Buyer reply from '+buyer?.name+':\n'
  if(!s.canWrite||s.isTemp||!s.pilot)return null
  return <form className="gr-card gb-inbox" onSubmit={e=>{
    e.preventDefault()
    if(buyer&&text.trim()&&text.length+prefix.length<=4000)void s.send(prefix+text.trim(),undefined,true,undefined,!!s.mailboxReply)
  }}>
    {unresolved&&<strong>{t('請確認寄件買家，避免將回覆放錯商機。','Choose the sender before reviewing this reply.')}</strong>}
    <label>{t('寄件買家','Sender')}
      <select required disabled={!!s.mailboxReply} value={id} onChange={e=>setId(e.target.value)}>
        <option value="">{t('請揀買家','Select a buyer')}</option>
        {buyers.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
    <label>{t('收到嘅訊息','Incoming message')}<textarea value={text} rows={5} maxLength={4000-prefix.length}
      onChange={e=>setText(e.target.value)} placeholder={t('貼上買家嘅電郵或 WhatsApp 訊息…','Paste a buyer email or WhatsApp message…')}/></label>
    {s.mailboxReply&&buyer&&<GmailReview s={s} buyer={buyer}/>}
    {text.length+prefix.length>4000&&<small role="alert">{t('請縮短訊息再分析。','Shorten the message before analysis.')}</small>}
    <small><LockKeyhole size={13}/> {s.mailboxReply?t('按「私人分析」後，以上文字會儲存喺呢個私人對話，只喺本機分析。',
      'Analyze privately saves the text above in this chat and uses local rules only.'):
      t('只用測試資料。原文會留喺私人對話，先喺本機分析。','Use sample data. The text stays in this private chat for local review.')}</small>
    <button className="g-primary" type="submit" disabled={!buyer||!text.trim()||text.length+prefix.length>4000}>
      <Inbox size={16}/>{t('私人分析','Analyze privately')}</button>
  </form>
}

type LinkedProps={s:Studio;buyer:Buyer;reply:ReplyReview;selected:Signal[]}
function UpdateChoice({s,buyer,reply,selected,lane,deal}:{lane:Lane;deal:Opportunity}&LinkedProps){
  const {t,lang}=s
  const playbook=resolvePlaybook(s.room,deal)
  const [change,setChange]=useState(()=>proposeReplyUpdate(deal,lane,reply,selected,lang,playbook))
  const [error,setError]=useState(false)
  const product=lane==='product'
  const pack=lane==='pack'
  const saved=deal.events.find(e=>e.id===reply.sourceId)
  if(saved)return <p role="status" className="gb-saved"><Check size={15}/>{product?t('產品更新已儲存','Product update saved'):
    pack?t('包裝更新已儲存','Packaging update saved'):t('商機更新已儲存','Opportunity update saved')}</p>
  return <>
    <label>{product?t('產品更新','Product update'):pack?t('包裝更新','Packaging update'):t('商機更新','Opportunity update')}
      <textarea maxLength={2000} rows={2} value={change.note} onChange={e=>setChange({...change,note:e.target.value})}/></label>
    <div className="gb-pair">
      <label>{product?t('產品階段','Product stage'):pack?t('包裝階段','Packaging stage'):t('銷售階段','Sales stage')}
        <select value={change.stage} onChange={e=>setChange({...change,stage:e.target.value as Stage})}>
          {stagesFor(playbook).filter(k=>!['lost','won'].includes(k)).map(k=><option key={k} value={k}>{stageLabelFor(k,lang,playbook)}</option>)}
        </select>
      </label>
      <label>{product?t('產品下一步','Product action'):pack?t('包裝下一步','Packaging action'):t('下一步','Next action')}
        <input value={change.action} maxLength={240} onChange={e=>setChange({...change,action:e.target.value})}/></label>
    </div>
    {lane==='engagement'&&<fieldset className="gb-gaps"><legend>{t('仍未確認嘅資料','Still missing')}</legend>
      <div className="g-flex">{gapsFor(playbook).map(gap=><label key={gap} className="gb-check">
        <input type="checkbox" checked={change.gaps.includes(gap)} onChange={e=>setChange({...change,
          gaps:e.target.checked?(change.gaps.includes(gap)?change.gaps:[...change.gaps,gap]):change.gaps.filter(item=>item!==gap)})}/>
        {gaps[gap][lang]}</label>)}</div>
    </fieldset>}
    <details open={lane==='engagement'}><summary>{t('核對要求同跟進時間','Review requirements and timing')}</summary>
      <label>{t('要求','Requirements')}<textarea rows={2} maxLength={1500} value={change.requirements}
        onChange={e=>setChange({...change,requirements:e.target.value})}/></label>
      <label>{t('時間','When')}<input value={change.timing} maxLength={240} onChange={e=>setChange({...change,timing:e.target.value})}/></label>
    </details>
    <button className="g-btn" disabled={!change.note.trim()} onClick={()=>{
      try{
        const room=saveReplyUpdate(s.room,buyer,deal,reply.sourceId,change)
        s.update(s.thread,room)
      }catch{setError(true)}
    }}><Check size={15}/>{product?t('確認產品更新','Confirm product update'):pack?t('確認包裝更新','Confirm packaging update'):t('確認商機更新','Confirm opportunity update')}</button>
    {error&&<small role="alert">{t('商機已變更，請重新核對。','The opportunity changed. Review it again.')}</small>}
  </>
}

function ReplyDraft({s,buyer,reply,deals}:{s:Studio;buyer:Buyer;reply:ReplyReview;deals:Opportunity[]}){
  const {t}=s
  const anchor=useRef<HTMLElement>(null)
  useEffect(()=>{anchor.current?.scrollIntoView({block:'start'})},[])
  const [copy,setCopy]=useState<Copy>(()=>reply.approval?.outbound&&deals.length===1?
    {...reply.draft!,subject:opportunityDraft(s.room,buyer,deals[0],reply.approval.language).subject}:reply.draft!)
  const [destination,setDestination]=useState(deals.length===1?deals[0].id:'')
  const deal=deals.find(d=>d.id===destination)
  const [failed,setFailed]=useState(false)
  const saved=deal?.events.some(e=>e.kind==='draft'&&e.subject===copy.subject&&e.body===copy.body)
  return <section className="gb-write gb-outgoing" ref={anchor}>
    <header><Mail size={18}/><h3>{t('回信 · 未寄出','Reply · Unsent')}</h3></header>
    <small>{s.thread.plan?.assistant?.mode==='live'?'MiMo-V2.6-Flash · OpenCode Go':t('本機預覽','Local preview')}</small>
    <label>{t('回信主旨','Reply subject')}<input maxLength={500} value={copy.subject} onChange={e=>setCopy({...copy,subject:e.target.value})}/></label>
    <label>{t('回信內文','Reply body')}<textarea rows={10} maxLength={8000} value={copy.body} onChange={e=>setCopy({...copy,body:e.target.value})}/></label>
    {deals.length>0?<><label>{t('儲存到商機','Save under')}
      <select value={destination} onChange={e=>setDestination(e.target.value)}>
        <option value="">{t('只揀一個商機','Choose one opportunity')}</option>
        {deals.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
      </select></label>
      <small>{t('離開前請儲存修改。唔會寄出電郵。','Save edits before leaving. This does not send email.')}</small>
      <button className="g-primary" disabled={!deal||saved||!copy.subject.trim()||!copy.body.trim()} onClick={()=>{
        if(!deal||!reply.approval)return
        try{s.update(s.thread,saveReplyDraft(s.room,buyer,deal,copy,reply.approval.language))}catch{setFailed(true)}
      }}>{saved?t('已儲存私人草稿','Private draft saved'):t('儲存回信草稿','Save reply draft')}</button>
      {failed&&<small role="alert">{t('請重新核對商機。','Please review the opportunity again.')}</small>}
    </>:<small>{t('未有可儲存草稿嘅商機，請先建立商機。','Create an active opportunity to save a version.')}</small>}
  </section>
}

function Review({s,buyer,reply}:{s:Studio;buyer:Buyer;reply:ReplyReview}){
  const {t,lang,room,thread}=s
  const options=useRef<HTMLElement>(null)
  const deals=scopedDeals(room,buyer).filter(d=>{
    const u=currentUpdate(d)
    return u&&!['won','lost'].includes(u.stage)
  })
  const saved=findNote(room,buyer)
  const stored=replyLoopLinks(thread.changes,reply.sourceId)
  const skipped=skippedReplySignals(thread.changes,room,buyer,reply,lang)
  const skippedKey=skipped.join(',')
  const [selected,setSelected]=useState<Signal[]>((reply.approval?.signals??reply.signals).filter(k=>!skipped.includes(k)))
  const [links,setLinks]=useState({
    product:stored.product??reply.productId??'',pack:stored.pack??reply.packId??'',engagement:stored.engagement??reply.engagementId??'',
  })
  useEffect(()=>{
    const latest=replyLoopLinks(s.thread.changes,reply.sourceId)
    setLinks(current=>{
      let changed=false
      const next={...current}
      for(const lane of ['product','pack','engagement'] as const){
        const id=latest[lane]
        if(id&&current[lane]!==id){next[lane]=id;changed=true}
      }
      return changed?next:current
    })
  },[s.thread.changes,reply.sourceId])
  useEffect(()=>{
    if(!skipped.length)return
    setSelected(current=>current.some(signal=>skipped.includes(signal))?current.filter(signal=>!skipped.includes(signal)):current)
  },[skippedKey])
  const [language,setLanguage]=useState<Lang>(reply.approval?.language??thread.brief.language)
  const brandTone=room.brand.tone||''
  const initialTone=reply.approval?.tone??(/direct|直接/i.test(brandTone)?'direct':/formal|正式/i.test(brandTone)?'formal':'warm')
  const [tone,setTone]=useState<ReplyApproval['tone']>(initialTone)
  const [concise,setConcise]=useState(reply.approval?.concise??!!thread.brief.concise)
  const [preferences,setPreferences]=useState(reply.approval?.preferences??false)
  const [strategy,setStrategy]=useState<ReplyApproval['strategy']>(reply.approval?.strategy)
  const playbook=resolvePlaybook(room,deals[0])
  const lanes=(['product','pack','engagement'] as const).filter(k=>selected.some(x=>laneFor(x,playbook)===k))
  const chosen=deals.filter(d=>lanes.some(k=>links[k]===d.id))
  const conflict=lanes.includes('product')&&lanes.includes('pack')&&!!links.product&&links.product===links.pack
  const live=s.mode==='live'
  if(reply.approval?.outbound){
    const bound=deals.filter(d=>d.id===reply.approval?.links[0]?.dealId)
    return <section className="gr-card gb-review"><header><Inbox size={18}/><h2>{buyer.name} · {bound[0]?.name}</h2></header>
      {reply.draft&&bound.length===1?<ReplyDraft s={s} buyer={buyer} reply={reply} deals={bound}/>:
        <p role="alert">{t('回信未通過核對或商機已更新。未有儲存草稿。','No validated draft is available. Check the opportunity and try again.')}</p>}
      <button className="g-link" onClick={()=>s.openOpportunities(buyer.name)}>{t('查看商機','View opportunities')}</button>
    </section>
  }
  const approval:ReplyApproval={sourceId:reply.sourceId,buyerId:buyer.id,signals:selected,language,tone,concise,
    preferences:preferences&&!!saved,...(strategy?{strategy}:{}),links:chosen.map(d=>{
      const lane=lanes.find(k=>links[k]===d.id)
      return {dealId:d.id,lastEventId:d.events.at(-1)!.id,...(lane?{lane}:{})}
    })}
  const guided=room.enabled&&!reply.hold
  return <>
    {guided&&<ReplyActionBoard s={s} buyer={buyer} reply={reply} chosen={chosen}
      onPrepare={()=>{options.current?.scrollIntoView({block:'start'});options.current?.focus({preventScroll:true})}}/>}
    <section className="gr-card gb-review" aria-label={t('買家回覆分析','Buyer reply review')}>
    {!guided&&<header><Inbox size={19}/><h2>{buyer.name}</h2><span>{t('回覆分析','Reply review')}</span></header>}
    {reply.hold?<p className="gb-warning" role="alert">{reply.hold==='optout'?
      t('買家要求停止聯絡。已暫停今次回信及更新。','This buyer asked to stop contact. Drafting and updates are blocked for this reply.'):
      reply.hold==='conflict'?t('回覆有矛盾，請先核實，未有更新或草擬回信。','Conflicting requests. Check with the buyer before updating or drafting.'):
      t('未能辨認足夠資料。請提供具體要求、範圍、時間或報價相關嘅回覆。','No supported signals found. Check the message for clear requirements, scope, timing or pricing details.')}</p>:<>
      {deals.length>0&&lanes.map(k=>{
        const product=k==='product',pack=k==='pack',deal=deals.find(d=>d.id===links[k])
        return <section key={k} className="gb-lane">
          <label>{product?t('產品商機','Product opportunity'):pack?t('包裝商機','Packaging opportunity'):t('商機','Opportunity')}
            <select value={deal?.id??''} onChange={e=>setLinks({...links,[k]:e.target.value})}>
              <option value="">{t('未配對 · 只草擬回信','Unassigned · Draft only')}</option>
              {deals.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          {deal&&!conflict&&!deal.events.some(event=>event.id===replyCreateEventId(reply.sourceId,k))
            &&<UpdateChoice key={deal.id+selected.filter(x=>laneFor(x,playbook)===k).join()} {...{s,buyer,deal,lane:k,reply,selected}}/>}
        </section>
      })}
      {conflict&&<p className="gb-warning" role="alert">{t('請分開揀產品同包裝商機，或者留空其中一項。','Select different opportunities or leave one unassigned.')}</p>}
      <section className="gb-write" ref={options} tabIndex={-1}>
        <h3>{t('準備回信','Prepare a reply')}</h3>
        <div className="gb-strategies" data-reply-strategies>
          {([
            ['direct',t('直接回答','Direct answer'),t('只用已勾選嘅買家要求，唔加已確認偏好。','Uses only the checked buyer requests. Confirmed preferences stay out.')],
            ['followup',t('回答並追問一條','Answer and ask one question'),t('回答已核對要求，再加一條商機缺口問題。','Answers the checked request, then adds one open-gap question.')],
            ['short',t('精簡版','Short version'),t('用較短寫法，仍然只根據已核對資料。','Uses shorter wording and only the checked details.')],
          ] as const).map(([id,label,detail])=><button type="button" key={id} className="g-btn" data-reply-strategy={id}
            aria-pressed={strategy===id} onClick={()=>{setStrategy(id);setConcise(id==='short');if(id==='direct')setPreferences(false)}}>
            <b>{label}</b><small>{detail}</small>
            <small data-reply-uses>{t('會用到','Uses')}: {[...selected.map(key=>describe(key,reply,lang)),...chosen.map(deal=>deal.name),
              ...(id!=='direct'&&preferences&&saved?saved.topics.map(key=>topics[key][lang]):[])].join(' · ')||t('未揀依據','No details selected')}</small>
          </button>)}
        </div>
        <div className="gb-context" data-reply-context>
          <strong>{[buyer.name,...chosen.map(deal=>deal.name)].join(' · ')}</strong>
          <span>{[language==='en'?'English':'廣東話',
            tone==='direct'?t('直接','Direct'):tone==='formal'?t('正式','Formal'):t('親切','Warm'),
            concise?t('精簡','Short'):'',preferences&&saved?t('包括已確認偏好','Includes confirmed preferences'):''].filter(Boolean).join(' · ')}</span>
          <span>{selected.length?selected.map(key=>describe(key,reply,lang)).join(' · '):t('請揀選回信依據。','Choose details to include.')}</span>
        </div>
        <details className="gb-more" data-reply-more>
          <summary>{t('更多選項','More options')} · {t('回信依據、語言及語氣','Details, language and tone')}</summary>
          <fieldset className="gb-signals"><legend>{t('核對買家訊息','Check buyer signals')}</legend>
            {reply.signals.map(k=><label key={k}>
              <input type="checkbox" data-reply-signal={k} checked={selected.includes(k)} disabled={skipped.includes(k)} onChange={()=>{
                if(!skipped.includes(k))setSelected(selected.includes(k)?selected.filter(x=>x!==k):[...selected,k])
              }}/>
              <span><b>{describe(k,reply,lang)}</b><small>{reply.evidence[k]}</small></span>
            </label>)}
          </fieldset>
        <div className="gb-pair">
          <label>{t('回信語言','Reply language')}<select value={language} onChange={e=>setLanguage(e.target.value as Lang)}>
            <option value="en">English</option><option value="zh">廣東話</option></select></label>
          <label>{t('語氣','Tone')}<select value={tone} onChange={e=>setTone(e.target.value as ReplyApproval['tone'])}>
            <option value="warm">{t('親切','Warm')}</option><option value="direct">{t('直接','Direct')}</option>
            <option value="formal">{t('正式','Formal')}</option></select></label>
        </div>
        <label className="gb-check"><input type="checkbox" checked={concise} onChange={e=>setConcise(e.target.checked)}/>{t('精簡回覆','Keep it short')}</label>
        {!!saved?.topics.length&&<label className="gb-check"><input type="checkbox" checked={preferences} onChange={e=>setPreferences(e.target.checked)}/>
          {t('加入已確認偏好','Include confirmed preferences')} · {saved.topics.map(k=>topics[k][lang]).join(' · ')}</label>}
        </details>
        {selected.some(k=>['pricing','oversize','moq','expensive','sizes'].includes(k))&&<div className="gb-tip">
          <strong>{t('報價前先確認','Before quoting')}</strong>
          <p>{t('核對包裝供應、起訂量同每款預計訂購量。未有確認價格或交貨期。','Check availability, minimum order and volume by size. No price or delivery date is confirmed.')}</p>
        </div>}
        <small>{live?t('只會將勾選嘅訊號、包裝容量、配對階段、寫作選項同獲准嘅偏好類別交畀 MiMo。原文同私人筆記留喺本機。',
          'MiMo receives checked signal categories, pack sizes, linked stages, writing choices and any opted-in preference categories. The message and private notes stay local.'):
          t('本機預覽，唔會使用模型。','Local preview. No model calls.')}</small>
        <button className="g-primary" disabled={conflict||!selected.length} onClick={()=>
          void s.send(t('用已核對資料草擬回信','Draft from reviewed details'),undefined,true,approval)}>
          <Sparkles size={15}/>{live?t('確認並用 Go 草擬','Approve and draft with Go'):t('準備私人回信','Prepare private reply')}</button>
      </section>
      {reply.blocked&&<p className="gb-warning" role="alert">{t('回信未通過核對，未有儲存，請檢查內容。','The response failed validation. No draft was saved. Check the selected details.')}</p>}
      {reply.draft&&<ReplyDraft key={thread.plan!.id} s={s} buyer={buyer} reply={reply}
        deals={reply.approval?.links.length?deals.filter(d=>reply.approval!.links.some(link=>link.dealId===d.id)):deals}/>}
      {room.enabled&&<button className="g-link" onClick={()=>s.openOpportunities(buyer.name)}>{t('查看商機','View opportunities')}<ChevronRight size={14}/></button>}
    </>}
    <button className="g-link" onClick={()=>s.setPanel('buyerReply')}>{t('分析另一封回覆','Analyze another reply')}</button>
    </section>
  </>
}

export function BuyerReplyCard({s}:{s:Studio}){
  const reply=s.thread.plan?.assistant?.reply
  if(!reply||s.isTemp||!s.canWrite)return null
  if(!s.active||reply.unresolved||s.thread.plan?.assistant?.buyerId!==s.active.id)return <IncomingMessage s={s} unresolved/>
  return <Review s={s} buyer={s.active} reply={reply}/>
}
