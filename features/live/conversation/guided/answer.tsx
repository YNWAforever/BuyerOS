'use client'
import { RelationshipCard } from './relationship-card'
import { OpportunityCard } from './opportunity-card'
import { BuyerReplyCard } from './buyer-reply-card'

import { ArrowRight, BookOpen, Check, ChevronRight, FileText, Mail, Pencil, Plus, Undo2 } from 'lucide-react'
import type { Channel } from './model'
import { channelLabel, defaultMeetingQuestions, isRelationshipPlaybook } from './playbook-pack'
import { MemoryPrompt } from './settings'
import { Shortlist } from './shortlist'
import { citationLabel, documentAnswer } from './history'
import { PilotSteps, Restricted, SourceSummary } from './pilot-view'
import { AssistantResults, AfterShortlist } from './assistant-cards'
import { SalesAdvice } from './sales-advice'
import { isLocalSalesPlan } from './sales-recommendation'
import { currentBuyerBrief } from './buyer-brief'
import { BuyerBriefCard } from './buyer-brief-card'
import { isLocalPostCallPlan } from './post-call'
import { PostCallCard } from './post-call-card'
import { isLocalProposalBriefPlan } from './proposal-brief'
import { ProposalBriefCard } from './proposal-brief-card'
import type { Studio } from './use-studio'
import { evidenceNotice, inspectEvidence } from './evidence-safety'
import './evidence-safety.css'

function Steps({s}:{s:Studio}){
  const {thread,t,lang}=s
  const {brief,stage}=thread
  const steps=[t('比較渠道','Channel'),t('揀買家','Shortlist'),...(brief.email?[t('擬電郵','Email')]:[])]
  const focus=stage==='draft'?2:stage==='shortlist'?1:0
  const previous=thread.previous.at(-1)
  return <>
    {!(s.pilot&&thread.plan)&&<div className="g-steps">{steps.map((label,i)=><span className={focus===i?'current':''} key={label}>
      {i>0&&<ChevronRight size={14}/>}{i<focus&&<Check size={14}/>}{label}
    </span>)}</div>}
    <div className="g-flex">
      <button className="g-tag" onClick={()=>s.setPanel('brief')} aria-label={t('修改要求','Edit brief')}>
        {[brief.product,brief.market,brief.channel&&channelLabel(brief.channel,s.brand,lang),stage!=='draft'&&t(brief.count+' 間',brief.count+' buyers')].filter(Boolean).join(' · ')}
        <Pencil size={14}/>
      </button>
      {previous&&<button className="g-icon" aria-label={t('還原上次修改','Undo last edit')} onClick={()=>s.editBrief(previous)}><Undo2 size={16}/></button>}
    </div>
  </>
}

function Channels({s}:{s:Studio}){
  const {t,pool,lang}=s
  const options:Channel[]=['w','f','r']
  const examples=options.map(id=>pool.filter(item=>item.channel===id&&!item.unclassified))
  const preferred=examples.findIndex(items=>items.length>0)
  const relationship=isRelationshipPlaybook(s.brand)
  return <>
    <h2>{relationship?t('想先睇邊類買家？','Which buyer group should we look at first?'):t('想先睇邊個渠道？','Which channel should we look at first?')}</h2>
    <p>{s.source&&!relationship&&examples[0].some(b=>b.id==='B01')?
      t('建議先睇批發商。Longdan 嘅目錄列過 10kg 泰國香米，值得先了解佢哋點入貨。','Start with wholesalers. Longdan listed 10 kg Thai rice, so it’s worth checking who handles sourcing.'):
      t('可以揀一個渠道，或者比較成份名單。','Choose one channel or compare across the full list.')}</p>
    {s.pilot&&!relationship&&examples[0].some(item=>item.id==='B01')&&<button className="g-link" onClick={()=>s.showEvidence('B01')}><BookOpen size={15}/>[2] Longdan · 2026-09-18</button>}
    <div className="g-choices">{options.map((id,i)=>examples[i].length>0&&
      <button key={id} onClick={()=>s.choose(id)}>
        <span><b>{channelLabel(id,s.brand,lang)}</b> · {examples[i].length}{i===preferred&&<em>{t('建議','Suggested')}</em>}
        <small>{examples[i].slice(0,3).map(b=>b.name).join(' · ')}</small></span>
        <ChevronRight size={17}/>
      </button>)}
    </div>
    <button className="g-link" onClick={()=>s.choose()}>{relationship?t('比較全部買家','Compare all buyers'):t('比較全部渠道','Compare all channels')}<ArrowRight size={15}/></button>
  </>
}

function DocumentReply({s}:{s:Studio}){
  const {t,source,thread,setPanel,documents,lang}=s
  const selectedDocs=documents.filter(doc=>(thread.sourceIds??[]).includes(doc.id))
  const answer=thread.plan?.assistant?.document
  const citations=answer?.citations??(answer?.citation?[answer.citation]:[])
  const evidence=inspectEvidence(citations[0]?.excerpt??answer?.title, citations[0])
  const notice=evidenceNotice(lang)
  if(s.pilot&&answer?.supported&&citations.length)return <div className="bos-evidence-answer" data-evidence-answer data-instruction-like={evidence.instructionLike}>
    <div className="bos-evidence-quote">
      <p className="bos-evidence-label"><BookOpen size={14}/>{notice.quoted}</p>
      <h2>{answer.title}</h2>
    </div>
    <p>{answer.detail}</p>
    {evidence.instructionLike&&<div className="bos-evidence-warning" role="status" data-instruction-warning>
      <strong>{notice.warning}</strong>
      <small>{notice.detail}</small>
    </div>}
    {answer.conflict&&<p className="g-inform" role="alert">{t('所選文件出現不同數值，請逐段核對。','The selected files contain different values; review each passage.')}</p>}
    <div className="g-flex">{citations.map((citation,index)=><button key={citation.docId+citation.chunkId} className="g-tag" onClick={()=>s.showCitation(citation)}><BookOpen size={15}/> [{index+1}] {citationLabel(citation)}</button>)}</div>
    <p className="g-muted">{t('引用自已選品牌文件；未確認買家需求。','Quoted from the selected brand source; buyer demand is unconfirmed.')}</p>
    <div className="g-flex"><button className="g-btn" onClick={()=>setPanel('sources')}>{t('管理文件','Manage files')}</button></div>
  </div>
  if(s.pilot&&answer&&selectedDocs.length)return <>
    <h2>{answer.title}</h2>
    <p>{answer.detail}</p>
    <button className="g-btn" onClick={()=>setPanel('sources')}>{t('揀另一份文件','Choose another file')}</button>
  </>
  if(s.pilot&&selectedDocs.length&&thread.awaitingSource)return <>
    <h2>{t('用已選文件回答？','Answer from the selected files?')}</h2>
    <p>{selectedDocs.map(doc=>doc.name).join(' · ')}</p>
    <div className="g-flex">
      <button className="g-primary" onClick={s.confirmSource}>{t('用呢啲文件回答','Answer with these files')}<ArrowRight size={15}/></button>
      <button className="g-btn" onClick={()=>setPanel('sources')}>{t('管理文件','Manage files')}</button>
    </div>
  </>
  if(s.pilot&&source&&thread.awaitingSource)return <><h2>{t('用呢份文件核對試點渠道？','Use this document to check the pilot channels?')}</h2>
    <button className="g-result" onClick={s.showSourcePassage}><FileText size={19}/><span><b>{source.name}</b><small>{source.date} · {t('查看節錄','View excerpt')}</small></span><ChevronRight size={16}/></button>
    <div className="g-flex"><button className="g-primary" onClick={s.confirmSource}>{t('使用 TC-01','Use TC-01')}<ArrowRight size={15}/></button>
    <button className="g-btn" onClick={()=>setPanel('sources')}>{t('選擇文件','Select document')}</button></div></>
  if(s.pilot&&documents.length>0)return <>
    <h2>{selectedDocs.length?t('已選文件，可以問問題。','Selected files are ready for your question.'):t('揀一份品牌文件，我就可以引用相關段落。','Choose a brand file to see its supporting passage.')}</h2>
    {selectedDocs.length>0&&<p>{selectedDocs.map(doc=>doc.name).join(' · ')}</p>}
    <button className="g-btn" onClick={()=>setPanel('sources')}>{t('選擇文件','Select files')}</button>
  </>
  if(!thread.source||!source)return <>
    <p>{source?t('揀一份文件，我就可以引用相關段落。','Choose a document to see its supporting passage.'):
      t('呢個品牌未有可用文件。','There is no document for this brand yet.')}</p>
    <button className="g-btn" onClick={()=>setPanel(source?'sources':'profile')}>{source?t('選擇文件','Select document'):t('查看品牌','View brand')}</button>
  </>
  const question=thread.log.at(-1)?.text??''
  const legacy=answer??documentAnswer(source,question,s.lang)
  return <>
    <h2>{legacy.title}</h2>
    <p>{legacy.detail}</p>
    <button className="g-tag" onClick={s.showSourcePassage}><BookOpen size={15}/> [1] {source.name}</button>
    <p className="g-muted">{t('本機 QA 節錄 · 公司資料另外來自買家名單。','Local QA excerpt · Company observations come from the separate buyer register.')}</p>
    <button className="g-btn" onClick={()=>s.send(t('揀三間英國買家，再寫英文信','Shortlist three UK buyers and draft an email'))}>
      {t('用現有名單揀買家','Shortlist from saved records')}<ArrowRight size={16}/>
    </button>
  </>
}

function NextAction({s}:{s:Studio}){
  const {t,thread,room,brand,lang,pool,selected,active,setPanel}=s
  const {stage,brief}=thread
  const add=<button className="g-btn" onClick={()=>setPanel(s.isTemp||!s.canWrite?'buyers':'add')}><Plus size={16}/>{s.isTemp||!s.canWrite?t('查看買家','View buyers'):t('新增買家','Add a buyer')}</button>
  const profile=<button className="g-btn" onClick={()=>setPanel('profile')}>{t('查看我的品牌','View my brand')}</button>
  switch(stage){
    case 'choose':return <Channels s={s}/>
    case 'shortlist':return selected.length?<><h2>{t('建議先了解 '+selected[0].name+'。','Start with '+selected[0].name+'.')}</h2>
      <p>{selected[0].signal[lang]} {t('以下係建議跟進次序，未確認購買意向。','This is a suggested order for review. Buying interest is unconfirmed.')}</p>
      {selected.length<brief.count&&<p className="g-inform">{t('符合條件嘅只有 '+selected.length+' 間。','Only '+selected.length+' records match this request.')}</p>}
      <Shortlist lang={lang} buyers={s.available} selected={thread.selected} canWrite={s.canWrite} onSelect={ids=>s.update({...thread,selected:ids,activeId:undefined})}
        onEvidence={s.showEvidence} onDraft={id=>s.pick(s.available.find(item=>item.id===id)!,thread.intention==='followup'?'followup':'email',thread.objection)} onSave={s.saveList} saved={s.saved} activeId={thread.activeId} temporary={s.isTemp} playbook={s.brand}/>
    </>:<button className="g-btn" onClick={()=>s.choose()}>{t('查看可用買家','View available buyers')}</button>
    case 'document':return <DocumentReply s={s}/>
    case 'draft':return s.panel==='editor'?null:<>
      <button className="g-result" onClick={()=>setPanel('editor')}><Mail size={20}/><span><b>{thread.working?.subject}</b>
        <small>{t('編輯草稿 · 未寄出','Edit draft · Unsent')}</small></span><ChevronRight size={18}/></button>
      {!s.panel&&<DraftActions s={s}/>}
    </>
    case 'recipient':return <>
      <h2>{t('邊間公司？','Which company?')}</h2>
      {pool.length?<><div className="g-choices">{(selected.length?selected:pool).slice(0,4).map(item=>
        <button key={item.id} onClick={()=>s.pick(item,thread.intention,thread.objection)}><b>{item.name}</b><ChevronRight size={16}/></button>)}</div>
        <button className="g-link" onClick={()=>setPanel('buyers')}>{t('睇全部買家','All buyers')}</button></>:add}
    </>
    case 'meeting':return thread.plan?.assistant?null:active&&<>
      <h2>{active.name} · {isRelationshipPlaybook(s.brand)?t('首次會議','First meeting'):t('首次採購會議','First buyer meeting')}</h2>
      <ol><li>{active.question[lang]}</li>
        {defaultMeetingQuestions(s.brand).map((question,index)=><li key={index}>{question[lang]}</li>)}</ol>
      <div className="g-flex"><button className="g-btn" onClick={()=>s.showEvidence(active.id)}>{t('睇依據','Evidence')}</button>
        <button className="g-primary" onClick={()=>s.pick(active)}>{t('寫開發信','Draft an email')}</button></div>
    </>
    case 'gap':return <><h2>{t('名單未有確認嘅連鎖餐廳。','No restaurant chains are confirmed in this list.')}</h2>
      <p>{t('餐飲供應商向食肆供貨，未必直接經營餐廳。','Foodservice suppliers sell to restaurants. They may not operate any themselves.')}</p>
      {pool.some(b=>b.channel==='f')?<button className="g-primary" onClick={()=>s.choose('f')}>{t('改睇餐飲供應商','Show foodservice suppliers')}</button>:add}</>
    case 'report':return <><h2>{brand.name} · {t('工作進度','Progress')}</h2>
      <p>{t('現有買家 '+pool.length+' 間，已儲存 '+room.saved.length+' 份名單、'+room.drafts.length+' 個草稿版本。未有寄出電郵。',
        pool.length+' buyers, '+room.saved.length+' saved shortlists and '+room.drafts.length+' draft versions. No emails sent.')}</p>
      {!s.isTemp&&<button className="g-btn" onClick={()=>setPanel('drafts')}>{t('檢視工作','Review work')}</button>}</>
    case 'profile':return <><h2>{brand.name}</h2><p>{[brand.product,brand.market,brand.criteria,brand.positioning].filter(Boolean).join(' · ')}</p>{profile}</>
    case 'blocked':return thread.blockedBy?<Restricted s={s}/>:<><h2>{t('未有寄出電郵。','No email has been sent.')}</h2><p>{t('預覽版只供起草同複製電郵。','You can review and copy drafts in this preview.')}</p>
      {thread.working&&!s.panel&&<button className="g-btn" onClick={s.resumeDraft}>{t('檢視草稿','Review draft')}</button>}</>
    case 'unavailable':return <><h2>{t('呢個範圍未有合適買家。','No records match this brief.')}</h2>
      <p>{t('預覽版未有啟用網上研究。可以修改要求，或者手動加入一間公司。','Online research is off. Adjust the brief or add a company you know.')}</p>
      <div className="g-flex"><button className="g-btn" onClick={()=>setPanel('brief')}>{t('修改範圍','Change scope')}</button>{add}</div></>
    case 'list':return <button className="g-btn" onClick={()=>setPanel('drafts')}><FileText size={16}/>{t('揀已儲存嘅名單','Choose a saved shortlist')}</button>
    default:return thread.plan?.assistant&&['paused','cancelled'].includes(thread.plan.assistant.emailState)?null:<>
      {!thread.proposal&&<h2>{t('想先處理邊一項？','What would you like to do first?')}</h2>}
      <div className="g-flex">
        {[t('揀三間買家','Shortlist three buyers'),t('草擬英文電郵','Draft an English email'),t('準備會議','Prepare a meeting'),t('進度摘要','Progress report')].map(value=>
          <button className="g-btn" key={value} onClick={()=>s.suggest(value)}>{value}</button>)}
      </div>
    </>
  }
}

export function Answer({s}:{s:Studio}){
  const {thread,t}=s
  const brief=currentBuyerBrief(thread)
  if(isLocalPostCallPlan(thread.plan))return <PostCallCard s={s}/>
  if(isLocalProposalBriefPlan(thread.plan))return <ProposalBriefCard s={s}/>
  if(brief)return <BuyerBriefCard s={s} line={brief} key={thread.id+thread.log.length}/>
  if(isLocalSalesPlan(thread.plan))return <SalesAdvice s={s}/>
  if(s.pilot&&thread.stage==='report'&&thread.plan?.assistant?.reply){
    return <BuyerReplyCard key={thread.plan.assistant.reply.sourceId} s={s}/>
  }
  if(s.pilot&&thread.stage==='report'&&thread.plan?.assistant?.opportunity){
    return <OpportunityCard key={thread.plan.id} s={s}/>
  }
  if(s.pilot&&thread.stage==='report'&&thread.plan?.assistant?.review){
    return <RelationshipCard key={thread.plan.id} s={s}/>
  }
  return <>
    {!s.pilot&&thread.lastSearch&&<p className="g-inform">{t('研究功能已暫停。以下只用本機資料。','Research is disabled. Only local records are used.')}</p>}
    {s.pilot&&<PilotSteps s={s}/>}
    {s.pilot&&<SourceSummary s={s}/>}
    {s.pilot&&<AssistantResults s={s}/>}
    {thread.proposal&&s.room.enabled&&<MemoryPrompt key={thread.proposal.id} lang={s.lang} brand={s.brand} proposal={thread.proposal} pilot={!!s.pilot}
      onAccept={s.accept} onDismiss={()=>s.update({...thread,proposal:undefined})}/>}
    {['choose','draft','shortlist'].includes(thread.stage)&&<Steps s={s}/>}
    <NextAction s={s}/>
    {s.pilot&&thread.stage==='shortlist'&&<AfterShortlist s={s}/>}
  </>
}
export function DraftActions({s}:{s:Studio}){
  const {t,active,selected,setPanel}=s
  if(active&&!s.all.some(buyer=>buyer.id===active.id))return null
  return (
      <div className="g-flex g-followups">
        {active&&!s.thread.plan?.assistant?.questions.length&&<button className="g-btn" onClick={()=>s.pick(active,'meeting')}>{t('準備會議','Prepare meeting')}</button>}
        {s.thread.plan?.assistant?.emailState==='ready'&&<button className="g-btn" onClick={()=>s.send(t('暫停電郵','Pause email'),{kind:'pause'})}>{t('暫停電郵','Pause email')}</button>}
        <button className="g-btn" onClick={()=>setPanel('buyers')}>{t('揀另一間','Choose another buyer')}</button>
        {selected.length>1&&<button className="g-link" onClick={s.backToList}>{t('返回名單','Back to shortlist')}</button>}
      </div>
  )
}
