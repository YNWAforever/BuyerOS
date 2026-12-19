'use client'

import { BookOpen, Check, Languages, ListChecks, Mail, Pause, Play, Sparkles, Users } from 'lucide-react'
import type { Studio } from './use-studio'
import { isRelationshipPlaybook } from './playbook-pack'
import './assistant-cards.css'

export function AssistantMode({s}:{s:Studio}){
  const {t,mode,isTemp}=s
  if(!s.pilot)return null
  if(s.liveAvailable)return <select className="g-tool ga-mode ga-select" aria-label={t('回覆模式','Response mode')}
    title={t('即時只用 Go 額度，付費後備關閉；離線選項不會呼叫模型。','Live uses Go allowance only with paid fallback off; offline options make no model calls.')}
    value={mode} data-local={mode==='rules'} data-live={mode==='live'}
    onChange={e=>{
      const value=e.target.value
      if(value==='live'||value==='simulation'||value==='rules')s.setMode(value)
    }}>
    <option value="live">{t('即時 · Go','Live · Go')}</option>
    <option value="simulation">{t('離線模擬 · 無模型用量','Simulation · no model')}</option>
    <option value="rules">{t('本機規則 · 無模型用量','Local rules · no model')}</option>
  </select>
  const local=isTemp||mode==='rules'
  return <button className="g-tool ga-mode" data-local={local} type="button" disabled={isTemp}
    title={local?t('只用本機規則','Local rules only'):t('離線模擬 · 無 AI 用量','Offline simulation · No model usage')}
    onClick={()=>s.setMode(local?'simulation':'rules')}>
    {local?<ListChecks/>:<Sparkles/>}{local?t('本機規則','Local rules'):t('AI 模擬','Simulation')}
  </button>
}

function Agenda({s}:{s:Studio}){
  const a=s.thread.plan?.assistant
  const buyer=s.all.find(item=>item.id===a?.buyerId)
  if(!a?.questions.length||!buyer)return null
  const {t}=s
  const en=a.meetingLanguage==='en'
  return <section className="ga-agenda" aria-label={t('會議問題','Meeting questions')}>
    <header><ListChecks size={20}/><h2>{buyer.name} · {isRelationshipPlaybook(s.brand)?t('首次會議','First meeting'):t('首次採購會議','First buyer meeting')}</h2></header>
    <ol lang={en?'en':'zh-HK'}>{a.questions.map((question,i)=>
      <li key={i}><span aria-hidden>{i+1}</span>{question}</li>)}</ol>
    <footer>
      <button className="g-link" onClick={()=>s.showEvidence(buyer.id)}><BookOpen size={15}/>{t('買家依據','Buyer evidence')} · {buyer.date}</button>
      <button className="g-link" onClick={()=>s.suggest(en?t('會議問題改用廣東話。','Translate the meeting questions to Cantonese.'):
        t('會議問題改做英文。','Translate the meeting questions to English.'))}>
        <Languages size={15}/>{en?'廣東話':'English'}
      </button>
    </footer>
  </section>
}

export function AssistantResults({s}:{s:Studio}){
  const {t,thread,selected}=s
  const a=thread.plan?.assistant
  if(!a)return null
  const emailBuyer=s.all.find(b=>b.id===a.emailBuyerId)
  const buyer=s.all.find(b=>b.id===a.buyerId)
  const paused=a.emailState==='paused'
  const batchReady=a.batch&&a.emailState==='waiting'&&thread.stage==='shortlist'&&s.canWrite
  const sameOrder=a.order.join(',')===thread.selected.join(',')
  const documentCitations=a.document?.citations??(a.document?.citation?[a.document.citation]:[])
  const localDocument=documentCitations.length>0&&!a.emails.length&&!a.questions.length&&!a.reply&&!a.opportunity&&a.mode!=='live'
  return <>
    <div className="ga-origin" data-mode={a.mode}>
      {localDocument?<BookOpen size={14}/>:a.mode==='live'||a.mode==='simulation'?<Sparkles size={14}/>:<ListChecks size={14}/>}
      {localDocument?t('由已選文件回答 · 未呼叫模型','Answered from selected files · No provider call'):
        a.mode==='live'?'Live · MiMo-V2.6-Flash · OpenCode Go':
        a.mode==='simulation'?t('模擬回覆 · 無模型用量','Simulated response · No model usage'):
        a.mode==='fallback'?t('未能驗證結果，改用本機規則','Result could not be verified · Local fallback'):t('本機規則','Local rules')}
    </div>
    {(paused||a.emailState==='cancelled')&&<div className="ga-hold" role="status">
      <Pause size={16}/><span>{paused?t('電郵已暫停','Email paused'):t('已取消起草電郵','Email cancelled')}
      {emailBuyer&&' · '+emailBuyer.name}
      {thread.working&&t(' · 已保留修改',' · Edits preserved')}</span>
      {paused&&<button className="g-btn" onClick={()=>s.send(t('繼續封信','Resume the email'),{kind:'resume'})}>
        <Play size={13}/>{t('繼續電郵','Resume email')}</button>}
    </div>}
    {a.blockedBy&&a.questions.length>0&&<p className="g-inform">{t('電郵未能起草。仍然可以準備會議。','The email is blocked. Meeting preparation can continue.')}</p>}
    {a.blockedBy&&thread.stage==='shortlist'&&<p className="g-inform">{t('可以比較現有名單，起草電郵需要額外權限。','You can compare buyers. Drafting requires additional access.')}</p>}
    {thread.stage==='draft'&&s.active&&<div className="ga-lead">
      <span>{a.emails.length>0&&a.gentle?t('已準備語氣自然嘅電郵畀 ','A gentle introduction for '):
        t('私人草稿 · ','Private draft · ')}<b>{s.active.name}</b></span>
      {a.questions.length>0&&<button className="g-link" onClick={()=>{
        if(s.panel==='editor')s.work.current?.scrollIntoView({block:'start'})
        else s.setPanel('editor')
      }}><Mail size={15}/>{t('查看電郵','View email')}</button>}
    </div>}
    <Agenda s={s}/>
    {a.questions.length>0&&!paused&&thread.stage==='meeting'&&buyer&&s.canWrite&&a.emailState==='none'&&
      <button className="g-btn" onClick={()=>s.pick(buyer,'followup')}><Mail size={15}/>{t('擬跟進信','Draft a follow-up')}</button>}
    {batchReady&&<section className="ga-batch">
      <h2><Users size={17}/> {t('確認收件公司','Confirm companies')}</h2>
      <p>{selected.map(b=>b.name).join(' · ')}</p>
      <small>{t('只會為已審核買家起草私人電郵，唔會寄出。','Only accepted buyers get private drafts. Nothing will be sent.')}</small>
      {sameOrder&&selected.length<=12?<button className="g-primary" onClick={()=>s.send(
        t('確認所選公司','Confirm selected companies'),{kind:'batch',ids:a.order})}>
        {t('確認並起草','Confirm and prepare drafts')}</button>:
        <p>{t('名單有變或超過 12 間，請重新提出要求。','The list changed or exceeds 12 buyers. Ask for a new shortlist.')}</p>}
    </section>}
    {a.remaining.length>0&&<p className="g-inform">{t('需要審核','Review required')} · {a.remaining.map(id=>s.all.find(b=>b.id===id)?.name).join(', ')}</p>}
    {a.emails.length>1&&<div role="group" className="g-flex" aria-label={t('已準備嘅電郵','Prepared drafts')}>
      {a.emails.map(e=><button key={e.buyerId+e.kind} className="g-btn" type="button" onClick={()=>s.showPrepared(e)}
        aria-pressed={thread.working?.buyerId===e.buyerId&&thread.working?.kind===e.kind}>
        {thread.working?.buyerId===e.buyerId&&thread.working?.kind===e.kind&&<Check size={14}/>}
        {s.all.find(b=>b.id===e.buyerId)?.name} · {e.kind==='intro'?t('開發信','Intro'):e.kind==='followup'?t('跟進','Follow-up'):t('回應','Reply')}
      </button>)}
    </div>}
  </>
}

export function AfterShortlist({s}:{s:Studio}){
  const {thread,selected,t}=s
  const result=thread.plan?.assistant
  if(!result||result.batch||!s.canWrite||!selected.length||result.emailState!=='waiting')return null
  const next=selected[0]
  const which=next.name
  return <div className="ga-next">
    <b>{t('想先寫畀邊間？','Which company should we approach first?')}</b>
    <button type="button" className="g-btn" onClick={()=>s.suggest(t(which+'先。唔好太 hard sell。順便幫我諗三條開會可以問嘅問題。',
      which+' first. Keep it gentle and prepare three meeting questions too.'))}>
      <Sparkles size={15}/>{t('為 '+next.name+' 擬信同準備會議問題','Draft email and meeting questions for '+next.name)}
    </button>
  </div>
}
