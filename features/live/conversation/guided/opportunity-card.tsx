'use client'

import {useState} from 'react'
import {ArrowRight, Check, ChevronRight, History, Mail, Pencil, Plus, Sparkles, Undo2} from 'lucide-react'
import type {Studio} from './use-studio'
import type {Buyer,Lang} from './model'
import {findNote,topics,type Copy} from './relationship'
import {isRelationshipPlaybook,topicsFor} from './playbook-pack'
import {activeEvents,commitDeal,currentUpdate,defaultGapsFor,gapsFor,gaps,migrateDealPlaybook,opportunityDraft,previewName,proposeUpdate,resolvePlaybook,scopedDeals,stageLabelFor,stagesFor,strategy,
  type DealEvent,type DraftEvent,type Gap,type Opportunity,type OpportunityReview,type Stage,type Update} from './opportunities'
import {message} from './route'
import {SequencePreview} from './sequence-preview'
import {ApprovalTracePanel} from './approval-trace'
import './opportunities.css'

const blank:OpportunityReview={intent:'open',topics:[],timing:''}
type Mode='view'|'new'|'edit'|'draft'|'undo'
type Save=(name:string,event:DealEvent)=>void
function displayDate(date:string,lang:Lang){
  return new Date(date).toLocaleString(lang==='zh'?'zh-HK':'en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
}
function toggle<K>(list:K[],key:K){return list.includes(key)?list.filter(item=>item!==key):[...list,key]}

function UpdateForm({s,buyer,deal,review,save,cancel}:{s:Studio;buyer:Buyer;deal?:Opportunity;review:OpportunityReview;save:Save;cancel:()=>void}){
  const {t,lang,thread}=s
  const prior=currentUpdate(deal)
  const [name,setName]=useState(deal?.name??review.title??'')
  const playbook=resolvePlaybook(s.room,deal)
  const [state,setState]=useState<Update>(()=>proposeUpdate(review.evidence??'',review,lang,prior,playbook))
  const [custom,setCustom]=useState(false)
  function patch(change:Partial<Update>){setState({...state,...change})}
  function stageChange(stage:Stage){
    const next={...state,stage,gaps:defaultGapsFor(playbook,stage)}
    if(!custom)next.action=strategy(next,lang,undefined,playbook).action
    setState(next)
  }
  function changeGap(key:Gap){
    const next={...state,gaps:toggle(state.gaps,key)}
    if(!custom)next.action=strategy(next,lang,undefined,playbook).action
    setState(next)
  }
  const shared=findNote(s.room,buyer)
  const modelPick=review.priority&&state.gaps.includes(review.priority)&&
    state.stage===(review.stage??prior?.stage)?review.priority:undefined
  const suggestion=strategy(state,lang,modelPick,playbook)
  const live=modelPick&&thread.plan?.assistant?.mode==='live'
  return <form className="gd-form" onSubmit={e=>{
    e.preventDefault()
    if(!name.trim()||!state.note.trim())return
    save(name,{...state,kind:'update',id:crypto.randomUUID(),date:new Date().toISOString()})
  }}>
    <h3>{deal?t('核對進度更新','Review update'):t('新增商機','New opportunity')}</h3>
    {deal?<strong>{deal.name}</strong>:<label>{t('商機名稱','Opportunity name')}
      <input value={name} onChange={e=>setName(e.target.value)} maxLength={100} required placeholder={t('例如：泰國香米','e.g. Thai jasmine rice')}/></label>}
    <label>{t('銷售階段','Sales stage')}
      <select value={state.stage} onChange={e=>stageChange(e.target.value as Stage)}>
        {stagesFor(playbook).map(key=><option key={key} value={key}>{stageLabelFor(key,lang,playbook)}</option>)}
      </select>
    </label>
    {prior&&prior.stage!==state.stage&&<p className="gd-alert">{stageLabelFor(prior.stage,lang,playbook)} → {stageLabelFor(state.stage,lang,playbook)}</p>}
    <label>{t('互動紀錄','Interaction note')}<textarea required rows={3} maxLength={2000}
      placeholder={t('買家確認咗咩？','What did the buyer say or confirm?')} value={state.note} onChange={e=>patch({note:e.target.value})}/></label>
    <fieldset><legend>{t('呢個商機嘅重點','Topics for this opportunity')}</legend>
      <div className="g-flex">{topicsFor(playbook).map(k=><button type="button" key={k}
        className="gr-chip" aria-pressed={state.topics.includes(k)} onClick={()=>patch({topics:toggle(state.topics,k)})}>
        {state.topics.includes(k)&&<Check size={13}/>}{topics[k][lang]}</button>)}</div>
      {!!shared?.topics.length&&<button type="button" className="g-link" onClick={()=>patch({topics:[...new Set([...state.topics,...shared.topics])]})}>
        <Plus size={14}/>{t('加入買家偏好','Add buyer preferences')} · {shared.topics.map(k=>topics[k][lang]).join(' · ')}</button>}
    </fieldset>
    <label>{t('買家要求','Requirements')}<textarea rows={2} maxLength={1500} value={state.requirements}
      placeholder={isRelationshipPlaybook(playbook)
        ?t('例如：第一階段範圍、交付成果','e.g. first-phase scope, deliverables')
        :t('例如：細包裝、試食安排','Pack size, product or evaluation criteria')} onChange={e=>patch({requirements:e.target.value})}/></label>
    <label>{t('待確認問題','Open questions')}<textarea rows={2} maxLength={1000} value={state.questions}
      placeholder={t('仲欠咩資料？','What still needs confirmation?')} onChange={e=>patch({questions:e.target.value})}/></label>
    <fieldset><legend>{t('仍未確認嘅資料','Information still missing')}</legend>
      <div className="g-flex">{gapsFor(playbook).map(k=><button type="button" key={k} className="gr-chip"
        aria-pressed={state.gaps.includes(k)} onClick={()=>changeGap(k)}>{state.gaps.includes(k)&&<Check size={13}/>}{gaps[k][lang]}</button>)}</div>
    </fieldset>
    <div className="gd-strategy">
      <small><Sparkles size={15}/>{live?'MiMo-V2.6-Flash · OpenCode Go':
        modelPick&&thread.plan?.assistant?.mode==='fallback'?t('本機後備建議','Local fallback'):t('根據所選階段建議','Based on the proposed stage')}</small>
      <strong>{suggestion.assessment} · {suggestion.action}</strong>
      <p>{suggestion.reason}</p>
      {state.action!==suggestion.action&&<button className="g-link" type="button"
        onClick={()=>{setCustom(false);patch({action:suggestion.action})}}>{t('採用建議','Use suggestion')}</button>}
    </div>
    <div className="gr-action">
      <label>{t('下一步','Next action')}<input value={state.action} maxLength={240} onChange={e=>{setCustom(true);patch({action:e.target.value})}}/></label>
      <label>{t('幾時跟進','Follow up when')}<input value={state.timing} maxLength={240} placeholder={t('未定','Not set')} onChange={e=>patch({timing:e.target.value})}/></label>
    </div>
    <small>{t('確認後會加入私人紀錄，唔會寄信或設定提醒。','Confirmation adds a private timeline entry. No email or reminder will be sent.')}</small>
    <div className="g-flex">
      <button type="submit" className="g-primary" disabled={!state.note.trim()||!name.trim()}><Check size={16}/>
        {deal?t('確認更新','Confirm update'):t('確認商機','Confirm opportunity')}</button>
      <button className="g-link" type="button" onClick={cancel}>{t('取消','Cancel')}</button>
    </div>
  </form>
}

function DraftForm({s,buyer,deal,saved,priority,save,cancel}:{s:Studio;buyer:Buyer;deal:Opportunity;saved?:DraftEvent;priority?:Gap;save:Save;cancel:()=>void}){
  const {t}=s
  const [language,setLanguage]=useState(saved?.language??s.thread.brief.language)
  const [manual,setManual]=useState<Copy|undefined>(saved&&{body:saved.body,subject:saved.subject})
  const [englishName,setEnglishName]=useState('')
  const [include,setInclude]=useState(false)
  const [tone,setTone]=useState<'warm'|'direct'|'formal'>('warm')
  const memory=findNote(s.room,buyer)
  const recent=currentUpdate(deal)
  const label=previewName(deal.name,language,'',s.room.brand.glossary)
  const copy=manual??opportunityDraft(s.room,buyer,deal,language,priority,englishName)
  return <div className="gd-form">
    <header><h3>{label||t('跟進信','Follow-up')} · {t('未寄出','Unsent')}</h3>
      <select value={language} aria-label={t('草稿語言','Draft language')} disabled={!!manual} onChange={e=>setLanguage(e.target.value as Lang)}>
        <option value="en">English</option><option value="zh">廣東話</option>
      </select></header>
    <small>{t('只用商機名稱同待確認事項草擬。儲存後先會保留呢個版本。','Drafted locally from the opportunity name and selected questions. Save to keep this version.')}</small>
    {!manual&&recent&&!['won','lost'].includes(recent.stage)&&<div className="gd-strategy">
      <label>{t('跟進語氣','Follow-up tone')}
        <select value={tone} onChange={e=>setTone(e.target.value as typeof tone)}>
          <option value="warm">{t('親切','Warm')}</option><option value="formal">{t('正式','Formal')}</option>
          <option value="direct">{t('直接','Direct')}</option>
        </select>
      </label>
      {!!memory?.topics.length&&<label className="gb-check"><input type="checkbox" checked={include}
        onChange={e=>setInclude(e.target.checked)}/>{t('加入買家偏好','Include buyer preferences')} · {memory.topics.map(k=>topics[k][s.lang]).join(' · ')}</label>}
      <small>{s.mode==='live'?t('只向 Go 提供階段、重點、待確認事項、寫作選項同勾選嘅偏好類別。','Share only stage, topics, question type, writing options and opted-in preference categories with Go.'):
        t('本機預覽，唔會使用模型。','Local preview. No model calls.')}</small>
      <button className="g-btn" onClick={()=>void s.send(t('根據商機草擬跟進信','Draft from opportunity'),undefined,true,{
        sourceId:s.thread.plan!.id,buyerId:buyer.id,outbound:true,signals:[],language,tone,concise:!!s.thread.brief.concise,
        preferences:include&&!!memory,links:[{dealId:deal.id,lastEventId:deal.events.at(-1)!.id}]
      })}><Sparkles size={15}/>{s.mode==='live'?t('確認並用 Go 草擬','Approve and draft with Go'):t('根據商機草擬','Draft from opportunity')}</button>
    </div>}
    {!label&&!manual&&<div>
      <label>{t('呢封電郵用嘅英文名稱','English name for this email')}
        <input value={englishName} maxLength={100} aria-describedby="gd-name-help" placeholder="your requirements"
          onChange={e=>setEnglishName(e.target.value)}/>
      </label>
      <small id="gd-name-help">{t('未有對應譯名。填寫後會更新主旨同內文，商機名稱會保留。','No matching translation. This updates the subject and opening only. The opportunity keeps its name.')}</small>
      {englishName.trim()&&!previewName(deal.name,language,englishName,s.room.brand.glossary)&&<small role="alert">{t('請輸入英文名稱。','Enter the name in English.')}</small>}
    </div>}
    <label>{t('電郵主旨','Opportunity subject')}<input value={copy.subject} maxLength={500} onChange={e=>setManual({...copy,subject:e.target.value})}/></label>
    <label>{t('商機電郵','Opportunity email')}<textarea rows={9} value={copy.body} maxLength={8000} onChange={e=>setManual({...copy,body:e.target.value})}/></label>
    <div className="g-flex"><button className="g-primary" disabled={!copy.subject.trim()||!copy.body.trim()||
      (saved?.subject===copy.subject&&saved.body===copy.body)} onClick={()=>save(deal.name,{...copy,language,
        id:crypto.randomUUID(),date:new Date().toISOString(),kind:'draft'})}>{t('儲存私人草稿','Save private draft')}</button>
      <button className="g-link" onClick={cancel}>{t('取消','Cancel')}</button></div>
  </div>
}

function Timeline({s,items}:{s:Studio;items:Opportunity[]}){
  const {t,lang}=s
  const rows=items.flatMap(deal=>deal.events.map(event=>({deal,event}))).sort((a,b)=>b.event.date.localeCompare(a.event.date))
  return <details className="gd-history">
    <summary><History size={16}/>{items.length>1?t('全部商機紀錄','Buyer timeline'):t('商機紀錄','Opportunity history')} · {rows.length}</summary>
    <ol>{rows.map(({deal,event})=><li key={deal.id+event.id}>
      <small>{displayDate(event.date,lang)} · {deal.name}</small>
      {event.kind==='update'?<><b>{stageLabelFor(event.stage,lang,resolvePlaybook(s.room,deal))}</b><p>{event.note}</p>
        <small>{[event.action,event.timing].filter(Boolean).join(' · ')}</small></>:
        event.kind==='undo'?<b>{t('已撤銷上次修改','Previous change undone')}</b>:
        <details><summary>{t('私人草稿','Private draft')} · {event.subject}</summary><p>{event.body}</p></details>}
    </li>)}</ol>
  </details>
}

export function OpportunityCard({s}:{s:Studio}){
  const {thread,room,active,t,lang}=s
  const plan=thread.plan!
  const review=plan.assistant!.opportunity!
  const deals=scopedDeals(room,active)
  const consumed=deals.find(d=>d.events.some(e=>e.id===thread.lastDealEvent))
  const initial=consumed??deals.find(d=>d.id===review.dealId)
  const stale=!!review.lastEventId&&initial?.events.at(-1)?.id!==review.lastEventId
  const intent=consumed||stale?'open':review.intent
  const [selected,select]=useState(initial?.id)
  const [mode,setMode]=useState<Mode>(intent==='new'||(intent==='update'&&!deals.length)?'new':
    initial&&intent==='update'?'edit':initial&&intent==='draft'?'draft':'view')
  const [savedDraft,setSavedDraft]=useState<DraftEvent>()
  const [error,setError]=useState(false)
  const [dismissed,dismiss]=useState(false)
  const deal=deals.find(d=>d.id===selected)
  const last=currentUpdate(deal)
  const shared=findNote(room,active)
  const events=deal?activeEvents(deal):[]
  const latest=events.at(-1)
  const draft=events.findLast((e):e is DraftEvent=>e.kind==='draft')
  const applicable=!consumed&&!dismissed&&!stale&&(!review.dealId||review.dealId===selected)
  const proposal=applicable?review:blank
  const priority=proposal.priority
  if(!s.canWrite||s.isTemp||!room.enabled)return <p>{t('請開啟記憶並使用有編輯權限嘅一般對話。','Use a writable standard chat with memory on.')}</p>
  const title=t('商機','Opportunities')
  if(!active||review.intent==='choose'||active.eligibility!=='accepted'||active.unclassified){
    return <section className="gr-card gd-card" aria-label={title}>
      <h2>{t('想跟進邊間買家？','Choose one buyer')}</h2>
      <p>{t('每次只會更新一間已核實嘅買家。','Select one eligible buyer to see their opportunities.')}</p>
      <div className="g-flex">{s.available.filter(b=>b.eligibility==='accepted'&&!b.unclassified).map(b=>
        <button className="g-btn" key={b.id} onClick={()=>s.openOpportunities(b.name)}>{b.name}</button>)}</div>
    </section>
  }
  function cancel(){setMode('view');dismiss(true);setError(false);setSavedDraft(undefined)}
  function choose(d:Opportunity){
    select(d.id);setError(false);setSavedDraft(undefined)
    setMode(applicable&&!review.dealId&&intent==='update'?'edit':
      applicable&&!review.dealId&&intent==='draft'&&!['won','lost'].includes(currentUpdate(d)?.stage??'lost')?'draft':'view')
  }
  function save(name:string,event:DealEvent){
    if(!active)return
    try{
      const next=commitDeal(room,active,mode==='new'?null:deal??null,name,event)
      const current=next.opportunities![0]
      const label=event.kind==='update'?stageLabelFor(event.stage,lang,resolvePlaybook(next,current)):event.kind==='draft'?t('私人草稿','Private draft'):t('已撤銷','Undone')
      s.update(message({...thread,lastDealEvent:event.id},{by:'assistant',buyerId:active.id,text:active.name+' · '+current.name+' · '+label}),next)
      select(current.id);cancel()
      s.notify(t('已更新私人紀錄','Private history updated'))
    }catch{setError(true)}
  }
  const dealPlaybook=deal?resolvePlaybook(room,deal):resolvePlaybook(room)
  const activeVersion=room.brand.playbookConfig?.version
  const insight=last&&deal?strategy(last,lang,priority,dealPlaybook):undefined
  const canMigrate=!!deal&&!!activeVersion&&deal.playbookVersion!==activeVersion&&s.canWrite
  const closed=last?.stage==='won'||last?.stage==='lost'
  return <section aria-label={title} className="gr-card gd-card">
    <header><h2>{active.name}</h2><span>{title} · {deals.length}</span></header>
      <small>{room.brand.name} · {t('私人工作區','Private workspace')}{dealPlaybook.version?` · ${dealPlaybook.name??'Playbook'} v${dealPlaybook.version}`:` · ${t('內建跟進模式','Built-in playbook')}`}</small>
    {!!shared?.topics.length&&<div className="gd-shared">{t('買家偏好','Buyer preferences')} · {shared.topics.map(k=>topics[k][lang]).join(' · ')}</div>}
    {mode==='view'&&<>
      <button className="g-btn" onClick={()=>s.setPanel('buyerReply')}><Mail size={15}/>{t('分析買家回覆','Analyze buyer reply')}</button>
      {!deal&&<p>{deals.length?t('請揀商機，未有更新任何紀錄。','Choose an opportunity. No record has been changed.'):
        t('呢間買家未有商機。','No opportunities yet for this buyer.')}</p>}
      <div className="gd-list">{deals.map(d=><button key={d.id} aria-pressed={d.id===selected} onClick={()=>choose(d)}>
        <span>{d.name} · {stageLabelFor(currentUpdate(d)?.stage??'identified',lang,resolvePlaybook(room,d))}{!currentUpdate(d)&&t('（已撤銷）',' (undone)')}</span>
        <ChevronRight size={15}/></button>)}
        <button className="g-link" onClick={()=>{dismiss(true);setMode('new')}}><Plus size={16}/>{t('新增商機','New opportunity')}</button>
      </div>
      {deal&&last&&insight&&<div className="gd-board">
        <header><h3>{deal.name}</h3><span>{insight.assessment}</span></header>
        <p className="gd-evidence">{last.note}</p>
        <small>{t('依據 · 你確認嘅紀錄','Evidence · Your confirmed update')} · {displayDate(last.date,lang)}</small>
        {!!last.topics.length&&<p>{last.topics.map(k=>topics[k][lang]).join(' · ')}</p>}
        <div className="gd-strategy">
          <small><Sparkles size={15}/>{priority&&plan.assistant?.mode==='live'?'MiMo · OpenCode Go':
            priority&&plan.assistant?.mode==='fallback'?t('本機後備建議','Local fallback'):t('根據銷售階段建議','Stage-based suggestion')}</small>
          <strong>{insight.action}</strong><p>{insight.reason}</p>
          {last.action&&last.action!==insight.action&&<p>{t('已記錄下一步','Recorded action')} · {last.action}</p>}
          {last.timing&&<small>{t('跟進時間','Follow up')} · {last.timing}</small>}
        </div>
        {last.requirements&&<div><b>{t('要求','Requirements')}</b><p>{last.requirements}</p></div>}
        {last.questions&&<div><b>{t('待確認','Open questions')}</b><p>{last.questions}</p></div>}
        {!!last.gaps.length&&<div><b>{t('未確認資料','Still missing')}</b><p>{last.gaps.map(k=>gaps[k][lang]).join(' · ')}</p></div>}
        <SequencePreview s={s} deal={deal}/>
        <ApprovalTracePanel s={s} dealId={deal.id}/>
        {canMigrate&&<div className="gd-migration">
          <small>{t('此商機繼續使用原本嘅 Playbook 版本。','This opportunity keeps its original playbook version.')}</small>
          <button className="g-link" onClick={()=>{
            try{s.update(s.thread,migrateDealPlaybook(room,deal));s.notify(t('已套用最新 Playbook','Moved to the active playbook'))}
            catch{s.notify(t('未能更新 Playbook 版本。','Could not update the playbook version.'))}
          }}>{t('套用最新 v'+(activeVersion??''),'Use current playbook v'+(activeVersion??''))}</button>
        </div>}
        <div className="g-flex">
          <button className="g-primary" onClick={()=>{dismiss(true);setMode('edit')}}><Pencil size={15}/>{t('更新進度','Add update')}</button>
          {!closed&&<button className="g-btn" onClick={()=>{setSavedDraft(undefined);setMode('draft')}}><Mail size={15}/>{t('準備跟進信','Prepare follow-up')}</button>}
          {!closed&&<button className="g-link" onClick={()=>s.openOpportunities(active.name,deal.name)}>{t('建議下一步','Recommend next action')}<ArrowRight size={14}/></button>}
          {draft&&<button className="g-link" onClick={()=>{setSavedDraft(draft);setMode('draft')}}>{t('查看最新草稿','View latest draft')}</button>}
        </div>
      </div>}
      {deal&&!last&&<button className="g-btn" onClick={()=>{dismiss(true);setMode('edit')}}>{t('重新開啟商機','Reopen opportunity')}</button>}
      {deal&&latest&&<button className="g-link" onClick={()=>setMode('undo')}><Undo2 size={15}/>{t('撤銷上次修改','Undo last change')}</button>}
      {deals.length>0&&<Timeline s={s} items={deals}/>}
    </>}
    {mode==='undo'&&deal&&latest&&<div className="gd-form">
      <h3>{t('撤銷上次修改？','Undo last change?')} · {deal.name}</h3>
      <p>{latest.kind==='draft'?latest.subject:latest.note}</p>
      <small>{t('歷史紀錄會保留。','The timeline keeps a record of this change.')}</small>
      <div className="g-flex"><button className="g-primary" onClick={()=>save(deal.name,{id:crypto.randomUUID(),
        kind:'undo',date:new Date().toISOString(),target:latest.id})}>{t('確認撤銷','Confirm undo')}</button>
        <button className="g-link" onClick={cancel}>{t('取消','Cancel')}</button></div>
    </div>}
    {(mode==='new'||mode==='edit')&&<UpdateForm s={s} buyer={active} deal={mode==='new'?undefined:deal}
      review={proposal} save={save} cancel={cancel}/>}
    {mode==='draft'&&deal&&last&&<DraftForm s={s} buyer={active} deal={deal} saved={savedDraft} priority={priority}
      save={save} cancel={cancel}/>}
    {error&&<p role="alert">{t('名稱可能重複或資料已更新，請核對後再試。','Check for a duplicate name or a stale revision.')}</p>}
  </section>
}
