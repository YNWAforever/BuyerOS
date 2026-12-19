'use client'

import { useState } from 'react'
import { ArrowRight, BookOpen, Check, Mail, NotebookPen, Pencil, Trash2 } from 'lucide-react'
import type { Buyer, Lang } from './model'
import type { Studio } from './use-studio'
import { actionFor, findNote, followupCopy, matchesBuyer, previewKey, stagePreview, topics, type BuyerNote, type Copy, type Topic } from './relationship'
import './relationship.css'

function Forget({s,buyer}:{s:Studio;buyer:Buyer}){
  const [confirm,setConfirm]=useState(false)
  const {t}=s
  return confirm?<div className="gr-confirm">
    <p>{t('移除記憶後，原本嘅對話同草稿會保留。','Original chats and drafts will remain.')}</p>
    <button className="g-btn" onClick={()=>s.forgetBuyer(buyer.id)}>{t('確認移除','Confirm removal')}</button>
    <button className="g-link" onClick={()=>setConfirm(false)}>{t('取消','Cancel')}</button>
  </div>:<button className="g-link" onClick={()=>setConfirm(true)}><Trash2 size={14}/>{t('移除買家記憶','Forget buyer memory')}</button>
}

export function BuyerMemories({s}:{s:Studio}){
  const {room,t}=s
  if(!s.pilot||s.isTemp||!room.enabled||!s.canWrite||!room.buyerNotes?.length)return null
  return <div className="gr-memories"><h3>{t('買家記憶','Buyer memory')}</h3>
    {room.buyerNotes.map(note=>{
      const buyer=s.all.find(b=>matchesBuyer(note,s.brand,b))
      return buyer&&<details key={buyer.id}><summary>{buyer.name} · {note.done?t('已完成','Done'):note.action}</summary>
        <p>{note.detail}</p><small>{note.timing}</small>
        <div className="g-flex">
          <button className="g-link" onClick={()=>s.suggest(t('上次同 '+buyer.name+' 傾過啲咩？','What did '+buyer.name+' ask for last time?'))}>
            <Pencil size={14}/>{t('喺對話檢視及修改','Review in chat')}</button>
          <Forget s={s} buyer={buyer}/>
        </div>
      </details>
    })}
  </div>
}

export function OpenActions({s}:{s:Studio}){
  if(!s.pilot||!s.canWrite||s.isTemp||!s.room.enabled)return null
  const open=s.room.buyerNotes?.filter(n=>!n.done&&n.action&&s.all.some(b=>matchesBuyer(n,s.brand,b))).slice(0,3)
  if(!open?.length)return null
  return <section className="gr-open"><h2>{s.t('待跟進','Open follow-ups')}</h2>
    {open.map(n=>{
      const buyer=s.all.find(b=>b.id===n.buyerId)!
      return <button key={buyer.id} onClick={()=>s.suggest(s.t('上次同 '+buyer.name+' 傾過啲咩？','What did '+buyer.name+' ask for last time?'))}>
        <span><b>{buyer.name}</b> · {n.action}</span><small>{n.timing}</small><ArrowRight size={16}/>
      </button>
    })}
  </section>
}

function Policy({s}:{s:Studio}){
  const [dismissed,setDismissed]=useState(false)
  const {brand,t}=s
  return <section className="gr-card"><header><BookOpen size={19}/><h2>{brand.name}</h2></header>
    <p>{t('會後跟進先了解買家需要，唔主動講價錢。','Ask about requirements before discussing prices in meeting follow-ups.')}</p>
    {brand.needsFirst?<p role="status">{t('已套用到呢個品牌，可喺「我的品牌」修改。','Active for this brand. Edit it in My brand.')}</p>:
      dismissed||!s.room.enabled?<small>{t('未有儲存品牌規則。','No brand rule saved.')}</small>:
      <div className="g-flex"><button className="g-primary" onClick={()=>s.editBrand({...brand,needsFirst:true})}>
        {t('為 '+brand.name+' 記住','Remember for '+brand.name)}</button>
        <button className="g-link" onClick={()=>setDismissed(true)}>{t('略過','Skip')}</button>
      </div>}
  </section>
}

function NoteForm({s,buyer,initial}:{s:Studio;buyer:Buyer;initial:BuyerNote}){
  const {t,lang,room,thread,brand}=s
  const review=thread.plan!.assistant!.review!
  const saved=findNote(room,buyer)
  const [note,setNote]=useState(initial)
  const [chatOnly,setChatOnly]=useState(false)
  const staged=thread.pending?.[previewKey(thread)]
  const recovered=staged?.buyerId===buyer.id&&staged.brandId===brand.id&&staged.buyerVersion===buyer.version?staged:undefined
  const [drafting,setDrafting]=useState(review.draft||!!recovered)
  const [language,setLanguage]=useState<Lang>(recovered?.brief.language??thread.brief.language)
  const manual=recovered?{subject:recovered.subject,body:recovered.body}:undefined
  function setManual(value:Copy|undefined){s.update(stagePreview(room,thread,buyer,note,value,language))}
  const [changed,setChanged]=useState(false)
  const maySave=room.enabled&&review.allowMemory
  const proposal=followupCopy(brand,buyer,note,{...thread.brief,language})
  const copy=manual??proposal
  const upToDate=!!saved&&JSON.stringify(saved)===JSON.stringify(note)
  function toggle(key:Topic){
    const next=note.topics.includes(key)?note.topics.filter(x=>x!==key):[...note.topics,key]
    edit({topics:next,action:note.action===actionFor(note.topics,lang)?actionFor(next,lang):note.action})
    if(manual)setChanged(true)
  }
  function edit(patch:Partial<BuyerNote>){
    const next={...note,...patch}
    setNote(next)
    s.update({...thread,meeting:next})
  }
  return <section className="gr-card" aria-label={t('會後跟進','Meeting follow-up')}>
    <header><NotebookPen size={20}/><h2>{buyer.name}</h2>
      <span>{note.done?t('已完成','Done'):t('待跟進','Open')}</span></header>
    <p className="gr-meta">{brand.name} · {t('私人筆記','Private note')} · {new Date(note.date).toLocaleDateString(lang==='zh'?'zh-HK':'en-GB')}</p>
    <p className="gr-summary">{!note.topics.length?t('揀選重點後，我可以幫你準備跟進信。','Choose topics to shape the follow-up.'):
      t('建議先處理「'+topics[note.topics[0]].zh+'」。','I’d start with '+topics[note.topics[0]].en.toLowerCase()+'.')}
      {drafting&&t(' 下方有電郵預覽。',' The email preview is below.')}</p>
    <label>{t('買家筆記','Buyer note')}
      <textarea rows={3} maxLength={4000} value={note.detail} onChange={e=>edit({detail:e.target.value})}/></label>
    <fieldset><legend>{t('揀跟進重點','Choose follow-up topics')}</legend>
      <div className="g-flex">{(Object.keys(topics) as Topic[]).map(k=>
        <button key={k} className="gr-chip" aria-pressed={note.topics.includes(k)} onClick={()=>toggle(k)}>
          {note.topics.includes(k)&&<Check size={13}/>}{topics[k][lang]}</button>)}</div>
    </fieldset>
    <div className="gr-action">
      <label>{t('下一步','Next action')}<input maxLength={240} value={note.action} onChange={e=>edit({action:e.target.value})}/></label>
      <label>{t('幾時','When')}<input maxLength={240} placeholder={t('未定','Not set')} value={note.timing} onChange={e=>edit({timing:e.target.value})}/></label>
    </div>
    <small>{t('時間只供參考，未有安排提醒或寄信。','Timing is a note. No reminder or email is scheduled.')}</small>
    {saved&&!upToDate&&<details><summary>{t('對照之前嘅記憶','Compare saved memory')}</summary>
      <p>{saved.detail}</p><p>{saved.action} · {saved.timing}</p>
      <small>{t('更新會取代呢間買家嘅記憶，原對話保留。','Updating replaces this buyer’s memory. Earlier chats remain.')}</small></details>}
    <div className="g-flex">
      {maySave&&!chatOnly&&<button className="g-btn" disabled={upToDate||!note.detail.trim()} onClick={()=>s.keepMeeting(note,true)}>
        {upToDate&&<Check size={15}/>}{saved?t('更新買家記憶','Update buyer memory'):t('為 '+buyer.name+' 記住','Remember for '+buyer.name)}
      </button>}
      {upToDate&&maySave?<><button className="g-link" onClick={()=>{
        const next={...note,done:!note.done}
        setNote(next);s.keepMeeting(next,true)
      }}>{note.done?t('重新跟進','Reopen action'):t('標記完成','Mark done')}</button>
        <Forget s={s} buyer={buyer}/></>:chatOnly||!maySave?
        <small>{t('只限今次對話，未更新買家記憶。','This chat only. Buyer memory unchanged.')}</small>:
        <button className="g-link" onClick={()=>{s.keepMeeting(note,false);setChatOnly(true)}}>{t('只限今次對話','This chat only')}</button>}
    </div>
    {upToDate&&<p className="gr-meta" role="status">{t('已記住，其他對話都可以用。','Remembered for future chats with this buyer.')}</p>}
    {room.enabled&&<button className="g-link" onClick={()=>s.openOpportunities(buyer.name)}>
      {t('查看 '+buyer.name+' 嘅商機','View opportunities for '+buyer.name)}<ArrowRight size={15}/></button>}
    <button className="g-btn" onClick={()=>s.setPanel('buyerReply')}><Mail size={15}/>{t('分析買家回覆','Analyze buyer reply')}</button>
    {!drafting?<div className="g-flex">
      <button className="g-primary" onClick={()=>setDrafting(true)}><Mail size={16}/>{t('預覽跟進信','Preview follow-up')}</button>
      <button className="g-link" onClick={()=>s.showEvidence(buyer.id)}>{t('買家依據','Buyer evidence')}</button>
    </div>:<section className="gr-preview">
      <header><Mail size={18}/><h3>{t('跟進信 · 未寄出','Follow-up · Unsent')}</h3>
        <select aria-label={t('電郵語言','Email language')} value={language} disabled={!!manual}
          onChange={e=>setLanguage(e.target.value as Lang)}><option value="en">English</option><option value="zh">廣東話</option></select>
      </header>
      <small>{t('根據所選重點在本機草擬，私人筆記唔會自動加入電郵。','Prepared locally from selected topics. Private notes stay out of the email.')}</small>
      {brand.needsFirst&&<small>{t('品牌規則 · 先了解需要','Brand rule · Ask about needs first')}</small>}
      {(brand.packaging||brand.terminology||brand.exclusions)&&<details><summary>{t('品牌參考','Brand reference')}</summary>
        {[brand.packaging,brand.terminology,brand.exclusions].filter(Boolean).map((text,i)=><p key={i}>{text}</p>)}</details>}
      <label>{t('電郵主旨','Email subject')}<input value={copy.subject} maxLength={500} onChange={e=>setManual({...copy,subject:e.target.value})}/></label>
      <label>{t('電郵預覽','Email preview')}<textarea rows={9} maxLength={8000} value={copy.body} onChange={e=>setManual({...copy,body:e.target.value})}/></label>
      {manual&&<div className="g-flex">
        {changed&&<small role="status">{t('重點已變更，保留咗你嘅手動修改。','Topics changed. Your manual edits are intact.')}</small>}
        <button className="g-link" onClick={()=>{setManual(undefined);setChanged(false)}}>{t('用所選重點重新草擬','Replace edits with selected topics')}</button>
      </div>}
      <div className="g-flex">
        <button className="g-primary" disabled={!copy.subject.trim()||!copy.body.trim()} onClick={()=>s.useFollowup(note,copy,language)}>
          <Check size={16}/>{t('採用呢個草稿','Use this draft')}</button>
        <button className="g-link" onClick={()=>setDrafting(false)}>{t('收起預覽','Hide preview')}</button>
      </div>
    </section>}
  </section>
}

export function RelationshipCard({s}:{s:Studio}){
  const {thread,active,room,t}=s
  const a=thread.plan?.assistant
  const review=a?.review
  if(!review||!s.canWrite||s.isTemp)return null
  if(review.kind==='policy')return <Policy s={s}/>
  const note=matchesBuyer(thread.meeting,room.brand,active)?thread.meeting:findNote(room,active)
  const origin=a.mode==='live'?'MiMo-V2.6-Flash · OpenCode Go':
    a.mode==='fallback'?t('未能驗證回覆 · 本機整理','Unverified response · Local fallback'):
    a.mode==='simulation'?t('模擬 · 無模型用量','Simulation · No model calls'):t('私人工作區','Private workspace')
  return <>
    <div className="ga-origin" data-mode={a.mode}>{origin}</div>
    {review.kind==='choose'||!active?<section className="gr-card">
      <h2>{t('今次想跟進邊間買家？','Which buyer is this for?')}</h2>
      <p>{t('請逐間輸入會議筆記，並用名單上嘅公司名。','Use one registered company name per note to keep buyers separate.')}</p>
      <div className="g-flex">{s.all.filter(b=>b.eligibility==='accepted').slice(0,4).map(b=>
        <button key={b.id} className="g-btn" onClick={()=>s.suggest(t('同 '+b.name+' 開完會，','Meeting notes for '+b.name+' — '))}>{b.name}</button>)}</div>
    </section>:note?<NoteForm s={s} buyer={active} initial={note}/>:<section className="gr-card">
      <h2>{room.enabled?t('未有 '+active.name+' 嘅買家記憶','No saved notes for '+active.name):t('記憶已暫停','Memory is off')}</h2>
      <button className="g-btn" onClick={()=>s.suggest(t('同 '+active.name+' 開完會，','Meeting notes for '+active.name+' — '))}>
        {t('加入會議筆記','Add meeting notes')}</button>
    </section>}
  </>
}
