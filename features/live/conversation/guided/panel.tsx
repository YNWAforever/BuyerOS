'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Activity, ArrowLeft, BarChart3, Bell, BookOpen, BriefcaseBusiness, Building2, CalendarDays, Files, ListChecks, MessageSquare, Pencil, Users, Settings2, ArrowUpRight, Check, ChevronRight, FileText, Mail, Plus, Search, X } from 'lucide-react'
import type { Channel } from './model'
import { channelLabel, channelOptions, defaultBuyerQuestion, isRelationshipPlaybook } from './playbook-pack'
import { knowledgeCoverage, knowledgeLanguageLabel, knowledgeRoleLabels, knowledgeRoles } from './knowledge'
import type { KnowledgeEntry, KnowledgeRole, Lang } from './model'
import type { Studio, Panel } from './use-studio'
import type { AuditEvent, AuthConfig, BrandInsights, DeliveryDryRun, DocumentHit, DocumentJob, InvitationDelivery, InvitationListItem, KnowledgeImpact, NotificationItem, OutreachPackage, PilotFeedbackItem, PilotFeedbackSummary, PilotFeedbackTask, RecoveryResult, ReviewDigest, ReviewQueueItem, SessionItem, ThreadCollaboration, WorkspaceInvitation, WorkspaceMember } from '../../../studio-pilot/contracts'
import { BrandSettings } from './settings'
import { downloadJson, WorkspaceAdmin } from '../../../studio-pilot/admin'
import { NotificationSettings, ReviewDiff } from '../../../studio-pilot/review-tools'
import type { ReviewAnchor, TenantOnboarding, ThreadComment } from '../../../studio-pilot/contracts'
import './team-review.css'
import { PilotError, pilotRequest, type Endpoint } from '../../../studio-pilot/sync'
import { DraftEditor } from './draft-editor'
import { BuyerMemories } from './relationship-card'
import { IncomingMessage } from './buyer-reply-card'
import { canResumeDraft, updateWorkingDraft } from './route'
import { Rail } from './workspace'
import { FollowupCockpit } from './followup-cockpit'
import { MailboxCompanion } from './mailbox-companion'
import { BrandOnboarding } from './onboarding'
import { BrandPortfolioStudio, BrandSwitcher } from './brand-studio'
import { RecallPanel } from './recall-panel'
import { scopedDeals, stages as stageLabels } from './opportunities'
import { migrationPreview, playbookImpact } from './playbook-draft'
import { outcomeLearning } from './outcome-learning'
import { outcomeReasonLabels } from './followup'
import { KnowledgeLifecyclePanel } from './knowledge-lifecycle-panel'
import { currentSources, renewalDate, type ConversationSuggestion } from './knowledge-lifecycle'
import { KnowledgeReviewInbox } from './knowledge-review-inbox'
import { learningEvidenceSummary, learningProposalTitle } from './learning-proposals'
import { evidenceNotice, inspectEvidence } from './evidence-safety'
import { ActionInbox } from './action-inbox'
import { ApprovalTracePanel } from './approval-trace'
import { KnowledgeReusePanel } from './knowledge-reuse'
import { topics as topicLabels } from './relationship'
import { PilotDashboard } from './pilot-dashboard'
import { PilotSessionPanel } from './pilot-session-panel'

function deviceLabel(agent:string){
  const browser=/Edg\//.test(agent)?'Microsoft Edge':/Chrome\//.test(agent)?'Chrome':/Firefox\//.test(agent)?'Firefox':/Safari\//.test(agent)?'Safari':'Browser'
  const system=/Windows/.test(agent)?'Windows':/Mac OS|Macintosh/.test(agent)?'macOS':/Android/.test(agent)?'Android':/iPhone|iPad/.test(agent)?'iOS':/Linux/.test(agent)?'Linux':''
  return system?`${browser} · ${system}`:browser
}

function BriefForm({s}:{s:Studio}){
  const {thread,t}=s
  const [draft,setDraft]=useState(thread.brief)
  const group=isRelationshipPlaybook(s.brand)
  return <form className="g-form" onSubmit={e=>{e.preventDefault();s.editBrief(draft)}}>
    <label>{t('產品','Product')}<input maxLength={120} value={draft.product} onChange={e=>setDraft({...draft,product:e.target.value})}/></label>
    <label>{t('目標市場','Market')}<input maxLength={60} value={draft.market} onChange={e=>setDraft({...draft,market:e.target.value})}/></label>
    <label>{t('買家數目','Buyer count')}<input type="number" required min="1" max={Math.max(24,s.all.length)} value={draft.count||''}
      onChange={e=>setDraft({...draft,count:Number(e.target.value)})}/></label>
    <label>{group?t('買家組別','Buyer group'):t('渠道','Channel')}<select value={draft.channel??''} onChange={e=>setDraft({...draft,channel:(e.target.value||undefined) as Channel|undefined})}>
      <option value="">{group?t('所有買家','All buyers'):t('所有渠道','All channels')}</option>
      {channelOptions(s.brand,s.lang).map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
    </select></label>
    <label>{t('電郵語言','Email language')}<select value={draft.language} onChange={e=>setDraft({...draft,language:e.target.value==='zh'?'zh':'en'})}>
      <option value="en">English</option><option value="zh">廣東話</option>
    </select></label>
    <label>{t('電郵篇幅','Email length')}<select value={draft.concise?'short':'standard'} onChange={e=>setDraft({...draft,concise:e.target.value==='short'})}>
      <option value="standard">{t('一般','Standard')}</option><option value="short">{t('精簡','Short')}</option>
    </select></label>
    <p className="g-muted">{t('修改只限今次對話。之前儲存嘅草稿會保留。','Changes apply only to this chat. Saved drafts remain available.')}</p>
    <button className="g-primary">{t('確認修改','Apply changes')}</button>
    {thread.previous.length>0&&<details><summary>{t('修改記錄','Brief history')} · {thread.previous.length}</summary>
      {thread.previous.toReversed().map(b=><button type="button" className="g-result" key={b.revision} onClick={()=>setDraft(b)}>
        v{b.revision} · {[b.product,b.market,b.channel&&channelLabel(b.channel,s.brand,s.lang),b.count,b.language.toUpperCase()].filter(Boolean).join(' · ')}
      </button>)}</details>}
  </form>
}

function AddBuyer({s}:{s:Studio}){
  const {t,thread}=s
  const [error,setError]=useState(false)
  const group=isRelationshipPlaybook(s.brand)
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const data=new FormData(e.currentTarget)
    const field=(key:string)=>String(data.get(key)??'').trim()
    const name=field('name'),market=field('market')
    if(!name||!market||s.all.some(b=>b.name.toLowerCase()===name.toLowerCase())){setError(true);return}
    const signal=field('signal')
    s.addBuyer({name,channel:field('channel') as Channel,id:crypto.randomUUID(),region:{en:market,zh:market},
      date:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Singapore'}).format(new Date()),
      signal:{zh:signal||'人手新增，資料待核實。',en:signal||'Manually added, details unverified.'},
      question:defaultBuyerQuestion(s.brand)})
  }
  return <form className="g-form" onSubmit={submit}>
    <p>{t('只會加到本機嘅','Add a local record for ')} {s.brand.name}</p>
    <label>{t('公司名稱','Company name')}<input name="name" required maxLength={100}/></label>
    <label>{t('市場','Market')}<input name="market" required maxLength={80} defaultValue={thread.brief.market}/></label>
    <label>{group?t('買家組別','Buyer group'):t('渠道','Channel')}<select name="channel" defaultValue={thread.brief.channel??'w'}>
      {channelOptions(s.brand,s.lang).map(option=><option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
    <label>{t('觀察（選填）','Observation (optional)')}<textarea name="signal" rows={3} maxLength={320}/></label>
    {error&&<p role="alert">{t('請填寫市場同未有紀錄嘅公司名稱。','Enter a market and a new company name.')}</p>}
    <button className="g-primary">{t('加入買家名單','Add to buyers')}</button>
  </form>
}

function Register({s}:{s:Studio}){
  const {t,lang,all,thread}=s
  const [query,setQuery]=useState('')
  const [channel,setChannel]=useState('')
  const records=all.filter(b=>(!channel||channel===b.channel)&&
    (b.name+' '+b.region[lang]).toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    <div className="g-search"><Search size={16}/><input aria-label={t('搜尋買家','Search buyers')} placeholder={t('公司或地區','Company or location')} value={query} onChange={e=>setQuery(e.target.value)}/></div>
    <div className="g-flex">
      {['',...channelOptions(s.brand,lang).map(option=>option.id)].map(k=><button className="g-btn" aria-pressed={channel===k} key={k} onClick={()=>setChannel(k)}>
        {k?channelLabel(k as Channel,s.brand,lang):t('全部','All')}</button>)}
    </div>
    <div className="g-row"><small>{records.length} {t('間公司','companies')}</small>
      {!s.isTemp&&s.canWrite&&<button className="g-link" onClick={()=>s.setPanel('add')}><Plus size={16}/>{t('新增買家','Add a buyer')}</button>}
    </div>
    {records.map(b=><div className="g-company" key={b.id}>
      <button onClick={()=>s.showEvidence(b.id)}><b>{b.name}</b><small>{b.region[lang]} · {channelLabel(b.channel,s.brand,lang)}</small></button>
      {!s.canWrite&&thread.intention!=='meeting'?<button className="g-btn" onClick={()=>s.showEvidence(b.id)}>{t('依據','Evidence')}</button>:
      <button className="g-btn" onClick={()=>s.pick(b,thread.stage==='recipient'?thread.intention:'email',thread.stage==='recipient'&&thread.objection)}>
        {thread.stage==='recipient'&&thread.intention==='meeting'?t('準備會議','Meeting'):t('寫信','Draft')}</button>}
    </div>)}
    {!records.length&&<p className="g-muted">{t('未有符合條件嘅公司。','No matching records.')}</p>}
  </>
}

function KnowledgeEditImpact({s,entryId}:{s:Studio;entryId:string}){
  const {t}=s
  const [impact,setImpact]=useState<KnowledgeImpact>()
  useEffect(()=>{
    let active=true
    setImpact(undefined)
    if(!s.pilot?.knowledgeImpact)return
    void s.pilot.knowledgeImpact(s.brand.id,entryId)
      .then(result=>{if(active)setImpact(result)})
      .catch(()=>{})
    return ()=>{active=false}
  },[entryId,s.brand.id,s.pilot?.knowledgeImpact])
  if(!impact)return null
  const threads=impact.citations.threadCount
  const certificates=impact.citations.certificateCount
  const copies=impact.downstream?.copyCount??impact.reuseCopies.length
  const brands=impact.downstream?.brandCount??new Set(impact.reuseCopies.map(copy=>copy.brandId)).size
  if(threads===0&&certificates===0&&copies===0)return null
  return <div className="g-inform" role="status" data-edit-impact>
    <p>{t(`儲存修改會令答案返回草稿；${threads} 個現有對話引用會保留歷史，但會標記為過時。`,
      `Saving this edit returns the answer to draft; ${threads} existing chat citation${threads===1?' stays':'s stay'} historical and become stale.`)}</p>
    {(certificates>0||copies>0)&&<small>
      {t(`另有 ${certificates} 張批准證書及 ${copies} 個跨品牌下游副本（${brands} 個品牌）；下游副本唔會自動改動。`,
        `${certificates} approval certificate${certificates===1?'':'s'} and ${copies} downstream cop${copies===1?'y':'ies'} across ${brands} brand${brands===1?'':'s'} are not changed automatically.`)}
    </small>}
  </div>
}

function KnowledgeLibrary({s}:{s:Studio}){
  const {t,lang,room,canWrite,isTemp}=s
  const entries=room.knowledgeEntries??[]
  const [editing,setEditing]=useState<string|null>()
  const [role,setRole]=useState<KnowledgeRole>('objection')
  const [language,setLanguage]=useState<''|Lang>('')
  const [title,setTitle]=useState('')
  const [body,setBody]=useState('')
  const [owner,setOwner]=useState('')
  const [reviewBy,setReviewBy]=useState('')
  const [sensitive,setSensitive]=useState(false)
  const [suggestedFrom,setSuggestedFrom]=useState('')
  if(isTemp)return null
  const editingEntry=editing&&editing!=='new'?entries.find(entry=>entry.id===editing):undefined
  const separate=room.brand.approvalPolicy==='separate_reviewer'
  const labels:{[key in KnowledgeEntry['status']]:string}={draft:t('草稿','Draft'),in_review:t('待審閱','In review'),
    approved:t('已批准','Approved'),expired:t('已過期','Expired')}
  function reset(){setEditing(null);setTitle('');setBody('');setOwner('');setReviewBy('');setSensitive(false);setRole('objection');setLanguage('');setSuggestedFrom('')}
  function start(entry?:KnowledgeEntry){
    if(!entry){reset();setEditing('new');return}
    setEditing(entry.id);setRole(entry.role);setTitle(entry.title);setBody(entry.body);setOwner(entry.owner??'');
    setReviewBy(entry.reviewBy??'');setSensitive(entry.sensitive);setSuggestedFrom(entry.suggestedFrom??'');
    setLanguage(entry.language??'')
  }
  function startSuggestion(candidate:ConversationSuggestion){
    reset();setEditing('new');setRole(candidate.role);setTitle(candidate.question.slice(0,200));
    setReviewBy(renewalDate(new Date().toISOString().slice(0,10)));setSuggestedFrom(candidate.threadId);
    setLanguage(lang)
  }
  function save(status:'draft'|'in_review'){
    if(!canWrite||!title.trim()||!body.trim())return
    const existing=editing&&editing!=='new'?entries.find(entry=>entry.id===editing):undefined
    s.saveKnowledgeEntry({id:existing?.id??'knowledge-'+crypto.randomUUID(),role,title:title.trim(),body:body.trim(),
      ...(language?{language}:{}),
      ...(existing?.variantGroupId?{variantGroupId:existing.variantGroupId}:{}),
      ...(existing?.variantGroupVersion!==undefined?{variantGroupVersion:existing.variantGroupVersion}:{}),
      ...(owner.trim()?{owner:owner.trim()}: {}),...(reviewBy?{reviewBy}: {}),sensitive,
      status:suggestedFrom?'in_review':status,
      ...(suggestedFrom?{suggestedFrom}:{}),
      version:existing?.version??1,authorId:existing?.authorId??s.actorId})
    reset()
  }
  function transition(entry:KnowledgeEntry,status:KnowledgeEntry['status']){
    if(!canWrite)return
    const reopening=status==='draft'||status==='in_review'
    const {retiredAt,retiredBy,supersededByKnowledgeId,...active}=entry
    const base=reopening?active:entry
    s.saveKnowledgeEntry({...base,status,
      approvedBy:status==='approved'?s.actorId:undefined,approvedAt:status==='approved'?new Date().toISOString():undefined})
  }
  return <section className="bos-doc-section bos-knowledge-library">
    <h4>{t('已批准答案庫','Approved answer library')} · {entries.length}</h4>
    <p className="g-muted">{t('已批准而未過期嘅答案會同已選文件一齊檢索，引用會顯示答案標題。','Approved, unexpired answers are searched with selected documents and cited by title.')}</p>
    <KnowledgeLifecyclePanel s={s} onSuggest={startSuggestion}/>
    <div className="g-flex" data-knowledge-reuse-entry>
      <button type="button" className="g-link" onClick={()=>s.setPanel('knowledgeReuse')}>
        {t('重用其他品牌嘅已批准答案','Reuse approved answers from other brands')}</button>
    </div>
    {entries.length>0&&<ul className="bos-doc-hits">{entries.map(entry=><li key={entry.id} data-status={entry.status}
      data-language={entry.language??''}>
      <small><b>{entry.title}</b> · {knowledgeRoleLabels[entry.role][lang]}
        {entry.language?` · ${knowledgeLanguageLabel(entry.language,lang)}`:''} · {entry.retiredAt&&entry.status==='expired'
        ?(entry.supersededByKnowledgeId?t('已停用／取代','Retired / superseded'):t('已停用','Retired'))
        :labels[entry.status]} · v{entry.version}</small>
      <p>{entry.body}</p>
      {entry.variantGroupId&&<small data-variant-group>{t('語言組','Language group')} · {entries
        .filter(item=>item.variantGroupId===entry.variantGroupId&&item.status!=='expired')
        .map(item=>`${knowledgeLanguageLabel(item.language,lang)} v${item.variantGroupVersion??1} (${labels[item.status]})`)
        .join(' · ')}</small>}
      {entry.sourceKnowledgeId&&<small data-knowledge-source>{t('來源','Source')} · {entry.sourceBrandName??entry.sourceBrandId} · v{entry.sourceKnowledgeVersion??1}</small>}
      {entry.owner&&<small>{t('負責人','Owner')} · {entry.owner}{entry.reviewBy?' · '+t('覆核','Review by')+' '+entry.reviewBy:''}</small>}
      {entry.suggestedFrom&&<small>{t('由對話建議 · 需人工審閱','Suggested from chat · requires human review')}</small>}
      {entry.status==='approved'&&entry.reviewBy&&entry.reviewBy<new Date().toISOString().slice(0,10)&&<small role="status">{t('覆核日期已過，檢索會排除此答案。','Review date passed; retrieval excludes this answer.')}</small>}
      {canWrite&&<span className="bos-doc-actions">
        {entry.status==='draft'&&<button type="button" className="g-link" onClick={()=>transition(entry,'in_review')}>{t('提交審閱','Submit for review')}</button>}
        {entry.status==='in_review'&&<button type="button" className="g-link" disabled={separate&&entry.sensitive&&entry.authorId===s.actorId}
          onClick={()=>transition(entry,'approved')}>{t('批准','Approve')}</button>}
        {entry.status==='in_review'&&separate&&entry.sensitive&&entry.authorId===s.actorId&&
          <small role="status">{t('敏感聲明需要另一位同事批准。','A different teammate must approve this sensitive claim.')}</small>}
        {entry.status==='approved'&&<button type="button" className="g-link" data-knowledge-retire-link
          onClick={()=>s.setPanel('knowledgeReuse')}>{t('檢視影響及停用','Review impact & retire')}</button>}
        {(entry.status==='expired'||entry.status==='draft')&&<button type="button" className="g-link" onClick={()=>transition(entry,'draft')}>{t('重開草稿','Reopen draft')}</button>}
        {entry.status!=='expired'&&!entries.some(item=>item.id!==entry.id&&entry.variantGroupId
          &&item.variantGroupId===entry.variantGroupId
          &&item.language===(entry.language==='zh'?'en':'zh')&&item.status!=='expired')&&
          <button type="button" className="g-link" data-add-variant
            onClick={()=>s.createKnowledgeVariant(entry.id,entry.language==='zh'?'en':'zh')}>
            {entry.language==='zh'?t('新增英文版本','Add English variant'):t('新增中文版本','Add Chinese variant')}</button>}
        {entry.status!=='in_review'&&<button type="button" className="g-link" onClick={()=>start(entry)}>{t('編輯','Edit')}</button>}
      </span>}
    </li>)}</ul>}
    {!editing&&canWrite&&<button type="button" className="g-btn" onClick={()=>start()}>{t('新增知識答案','Add knowledge answer')}</button>}
    {editing&&<form className="g-form bos-knowledge-form" onSubmit={event=>{event.preventDefault();save('draft')}}>
      <label>{t('類別','Role')}<select value={role} onChange={event=>setRole(event.target.value as KnowledgeRole)}>
        {knowledgeRoles.map(item=><option key={item} value={item}>{knowledgeRoleLabels[item][lang]}</option>)}</select></label>
      <label>{t('語言','Language')}<select data-knowledge-language value={language}
        disabled={Boolean(editingEntry?.variantGroupId)}
        onChange={event=>setLanguage(event.target.value as ''|Lang)}>
        <option value="">{t('通用（不限語言）','Any language (legacy)')}</option>
        <option value="en">{knowledgeLanguageLabel('en',lang)}</option>
        <option value="zh">{knowledgeLanguageLabel('zh',lang)}</option>
      </select></label>
      <label>{t('標題','Title')}<input value={title} maxLength={200} onChange={event=>setTitle(event.target.value)}/></label>
      <label>{t('答案內容','Answer body')}<textarea rows={4} maxLength={4000} value={body} onChange={event=>setBody(event.target.value)}/></label>
      <label>{t('負責人','Owner')}<input value={owner} maxLength={120} onChange={event=>setOwner(event.target.value)}/></label>
      <label>{t('下次覆核日期','Next review date')}<input type="date" value={reviewBy} onChange={event=>setReviewBy(event.target.value)}/></label>
      <label className="g-check"><input type="checkbox" checked={sensitive} onChange={event=>setSensitive(event.target.checked)}/>{t('敏感聲明，需要另一位同事批准','Sensitive claim; requires a different reviewer')}</label>
      {suggestedFrom&&<small className="g-muted">{t('由對話建議建立，儲存後只會進入待審閱，唔會自動批准。','Created from a conversation suggestion; saving enters In review and never auto-approves.')}</small>}
      {editingEntry?.variantGroupId&&<small className="g-muted">{t('語言組身份不可更改；內容修改會建立獨立待審閱版本。','Language group identity is fixed; content changes create a separate review version.')}</small>}
      {editingEntry?.status==='approved'&&<KnowledgeEditImpact s={s} entryId={editingEntry.id}/>}
      <div className="g-flex">{!suggestedFrom&&<button type="button" className="g-btn" disabled={!title.trim()||!body.trim()} onClick={()=>save('draft')}>{t('儲存草稿','Save draft')}</button>}
        <button type="button" className="g-btn" disabled={!title.trim()||!body.trim()} onClick={()=>save('in_review')}>{suggestedFrom?t('提交待審閱建議','Submit review suggestion'):t('提交審閱','Submit for review')}</button>
        <button type="button" className="g-link" onClick={reset}>{t('取消','Cancel')}</button></div>
    </form>}
  </section>
}

function BrandDocuments({s}:{s:Studio}){
  const {t,lang,room,thread,source,setPanel}=s
  const docs=room.documents??[]
  const selected=(thread.sourceIds??[]).filter(id=>docs.some(doc=>doc.id===id))
  const coverage=knowledgeCoverage(docs,s.brand.playbook)
  const [url,setUrl]=useState('')
  const [query,setQuery]=useState('')
  const [hits,setHits]=useState<DocumentHit[]>([])
  const [searching,setSearching]=useState(false)
  const [searched,setSearched]=useState(false)
  async function search(event:React.FormEvent){
    event.preventDefault()
    if(!query.trim())return
    setSearching(true)
    try{setHits(await s.searchDocuments(query));setSearched(true)}
    finally{setSearching(false)}
  }
  return <>
    <h3>{s.brand.name}</h3>
    <p className="g-muted">{t('呢次對話會使用已選品牌文件作檢索；只會引用所選文件。','This chat searches the selected brand documents; citations only use the selected files.')}</p>
    {s.isTemp&&<p className="g-muted">{t('無痕對話唔會使用品牌文件。','Temporary chats do not use brand documents.')}</p>}
    {docs.length>0&&<section className="bos-doc-section bos-chat-sources" data-chat-sources>
      <h4>{selected.length
        ? t(`今次對話已選文件 · ${selected.length} / ${docs.length}`,
            `Selected for this chat · ${selected.length} / ${docs.length}`)
        : t('今次對話已選文件','Selected for this chat')}</h4>
      <ul className="bos-chat-source-list">{docs.map(doc=><li key={doc.id} data-selected={selected.includes(doc.id)}>
        <label className="g-check">
          <input type="checkbox" checked={selected.includes(doc.id)} disabled={s.isTemp}
            onChange={()=>s.toggleDocument(doc.id)}/>
          <span><b>{doc.name}</b><small>
            {selected.includes(doc.id) ? t('已包含在今次對話','Included in this chat') : t('未選','Not selected')}
            {' · '}{doc.sourceType.toUpperCase()} · v{doc.version}
          </small></span>
        </label>
      </li>)}</ul>
      <small>{t('只有呢度已選嘅文件會用嚟回答同引用。',
        'Only files selected here are searched and cited in this chat.')}</small>
    </section>}
    {source&&<section className="bos-doc-section">
      <h4>{t('核准試點文件','Approved pilot file')}</h4>
      <label className="g-check">
        <input type="checkbox" checked={thread.source&&!selected.length} onChange={e=>s.setSource(e.target.checked)}/>
        <span><b>{source.name}</b><small>{t('QA 節錄 · 僅供預覽','QA passage · preview only')}</small></span>
      </label>
      <button className="g-link" type="button" onClick={s.showSourcePassage}>{t('閱讀原文','Read passage')}</button>
    </section>}
    <section className="bos-doc-section">
      <h4>{t('品牌文件','Brand documents')} · {docs.length}</h4>
      {docs.length>0&&<div className="bos-knowledge-map">
        <small>{t('知識覆蓋','Knowledge coverage')}</small>
        <div className="g-flex">{knowledgeRoles.filter(role=>coverage.roles[role]>0||coverage.recommended.includes(role)).map(role=>
          <span className="gr-chip" key={role} data-covered={coverage.roles[role]>0}>{knowledgeRoleLabels[role][lang]} · {coverage.roles[role]}</span>)}</div>
        {coverage.missing.length>0&&<small>{t('建議補充：','Suggested next: ')}{coverage.missing.map(role=>knowledgeRoleLabels[role][lang]).join(' · ')}</small>}
      </div>}
      {docs.length?<ul className="bos-doc-list">{docs.map(doc=><li key={doc.id}>
        <label className="g-check">
          <input type="checkbox" checked={selected.includes(doc.id)} disabled={s.isTemp} onChange={()=>s.toggleDocument(doc.id)}/>
          <span><b>{doc.name}</b><small>{doc.sourceType.toUpperCase()} · v{doc.version} · {doc.chunks.length} {t('段落','passages')} · {doc.characters} {t('字','chars')}</small>
            <small className="bos-doc-role">{t('知識角色','Knowledge role')} · {knowledgeRoleLabels[doc.role??'general'][lang]}</small></span>
        </label>
        {s.canWrite&&!s.isTemp&&<span className="bos-doc-actions">
          <select aria-label={t('文件知識角色','Document knowledge role')} value={doc.role??'general'}
            disabled={s.documentBusy} onChange={event=>s.setDocumentRole(doc.id,event.target.value as KnowledgeRole)}>
            {knowledgeRoles.map(role=><option key={role} value={role}>{knowledgeRoleLabels[role][lang]}</option>)}
          </select>
          <label className="g-link bos-doc-replace">{t('更新','Update')}
            <input type="file" accept=".pdf,.docx,.md,.markdown,.txt,.csv" disabled={s.documentBusy}
              onChange={async event=>{
                const input=event.currentTarget
                const file=input.files?.[0]
                if(!file)return
                try{await s.replaceDocument(doc.id,file)}catch{}
                input.value=''
              }}/>
          </label>
          <button type="button" className="g-link" onClick={()=>s.removeDocument(doc.id)}>{t('移除','Remove')}</button>
        </span>}
        {s.canWrite&&!s.isTemp&&<div className="bos-doc-meta">
          <label>{t('文件負責人','Document owner')}<input value={doc.owner??''} maxLength={120}
            aria-label={t('文件負責人','Document owner')} onChange={event=>s.updateDocumentMetadata(doc.id,{owner:event.target.value})}/></label>
          <label>{t('下次覆核日期','Next review date')}<input type="date" value={doc.reviewBy??''}
            aria-label={t('下次覆核日期','Next review date')} onChange={event=>s.updateDocumentMetadata(doc.id,{reviewBy:event.target.value||undefined})}/></label>
        </div>}
      </li>)}</ul>:<p className="g-muted">{t('呢個品牌未有文件。','This brand has no documents.')}</p>}
      <label className="g-link bos-doc-upload">{t('上載 PDF / DOCX / MD / TXT','Upload PDF / DOCX / MD / TXT')}
        <input type="file" accept=".pdf,.docx,.md,.markdown,.txt,.csv" disabled={s.documentBusy}
          onChange={async event=>{
            const input=event.currentTarget
            const file=input.files?.[0]
            if(!file)return
            try{await s.uploadDocument(file)}catch{}
            input.value=''
          }}/>
      </label>
      <form className="g-flex" onSubmit={async event=>{
        event.preventDefault()
        if(!url.trim())return
        try{await s.uploadDocumentUrl(url);setUrl('')}catch{}
      }}>
        <input aria-label={t('加入 https 網址','Add an https URL')} type="url" placeholder="https://…" value={url}
          disabled={s.documentBusy} onChange={event=>setUrl(event.target.value)}/>
        <button className="g-btn" disabled={s.documentBusy||!url.trim()}>{t('加入網頁','Add page')}</button>
      </form>
      {s.documentBusy&&<p role="status">{t('正在讀取文件…','Reading document…')}</p>}
      {s.documentError&&<p role="alert" className="g-plan-error">{s.documentError}</p>}
    </section>
    {docs.length>0&&<section className="bos-doc-section">
      <h4>{t('喺文件搵資料','Search documents')}</h4>
      <form className="g-flex" onSubmit={search}>
        <input aria-label={t('搜尋已選文件','Search selected documents')} value={query} placeholder={t('例如：服務範圍、交付、時間','e.g. scope, deliverables, timeline')}
          onChange={event=>setQuery(event.target.value)}/>
        <button className="g-btn" disabled={searching||!query.trim()}>{searching?t('搜尋中…','Searching…'):t('搜尋','Search')}</button>
      </form>
      <small>{selected.length?t('範圍：已選嘅 '+selected.length+' 份文件','Scope: '+selected.length+' selected documents'):
        t('未揀文件時會搜尋全部品牌文件','No selection: searches all brand documents')}</small>
      {searched&&!searching&&!hits.length&&<p className="g-muted">{t('未搵到相關段落。','No matching passages found.')}</p>}
      {hits.length>0&&<ol className="bos-doc-hits">{hits.map(hit=><li key={hit.docId+'-'+hit.chunkId+'-'+hit.score}>
        <small>[{hit.docName}{hit.heading?' · '+hit.heading:''}] · {hit.chunkId} · {t('相關度','score')} {hit.score}</small>
        <p>{hit.text}</p>
      </li>)}</ol>}
    </section>}
    <KnowledgeLibrary s={s}/>
    <button className="g-primary" onClick={s.finishSources}>{t('完成','Done')}</button>
  </>
}

function WorkspacePanel({s}:{s:Studio}){
  const {t}=s
  const [members,setMembers]=useState<WorkspaceMember[]>(s.members??[])
  const [audit,setAudit]=useState<AuditEvent[]>([])
  const [jobs,setJobs]=useState<DocumentJob[]>([])
  const [invitations,setInvitations]=useState<InvitationListItem[]>([])
  const [auth,setAuth]=useState<AuthConfig>()
  const [sessions,setSessions]=useState<SessionItem[]>([])
  const [adminRevision,setAdminRevision]=useState(0)
  const [name,setName]=useState('')
  const [recipient,setRecipient]=useState('')
  const [recovery,setRecovery]=useState('')
  const [recoveryNote,setRecoveryNote]=useState('')
  const [auditAction,setAuditAction]=useState('')
  const [auditActor,setAuditActor]=useState('')
  const [auditFrom,setAuditFrom]=useState('')
  const [auditTo,setAuditTo]=useState('')
  const [transfer,setTransfer]=useState<WorkspaceMember>()
  const [milestones,setMilestones]=useState<TenantOnboarding>()
  const [identity,setIdentity]=useState<{linkEnabled:boolean;verified:boolean;recovery:boolean}>()
  const [role,setRole]=useState<'editor'|'viewer'>('editor')
  const [invite,setInvite]=useState<WorkspaceInvitation>()
  const [feedbackTask,setFeedbackTask]=useState<PilotFeedbackTask>('overall')
  const [feedbackConfidence,setFeedbackConfidence]=useState(4)
  const [feedbackNote,setFeedbackNote]=useState('')
  const [feedbackStatus,setFeedbackStatus]=useState('')
  const [feedbackItems,setFeedbackItems]=useState<PilotFeedbackItem[]>([])
  const [feedbackSummary,setFeedbackSummary]=useState<PilotFeedbackSummary>()
  const [joinToken,setJoinToken]=useState('')
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const owner=s.workspaceRole==='owner'&&!!s.workspaceId
  useEffect(()=>{
    if(!s.pilot?.workspaces)return
    let active=true
    if(owner)void s.pilot.onboarding().then(summary=>{if(active)setMilestones(summary)}).catch(()=>{})
    void pilotRequest<NonNullable<typeof identity>>('identity').then(info=>{if(active)setIdentity(info)}).catch(()=>{})
    void pilotRequest<AuthConfig>('auth/config').then(config=>{if(active)setAuth(config)}).catch(()=>{})
    void pilotRequest<{items:SessionItem[]}>('identity/sessions').then(result=>{if(active)setSessions(result.items)}).catch(()=>{})
    void Promise.all([
      s.pilot.workspaces.members(),
      s.pilot.workspaces.jobs(),
      owner?s.pilot.workspaces.invitations():Promise.resolve([]),
      owner?s.pilot.workspaces.audit():Promise.resolve([]),
    ]).then(([nextMembers,nextJobs,nextInvitations,nextAudit])=>{
      if(!active)return
      setMembers(nextMembers);setJobs(nextJobs);setInvitations(nextInvitations);setAudit(nextAudit)
    }).catch(()=>{if(active)setMessage(t('未能載入工作區資料。','Could not load workspace details.'))})
    return ()=>{active=false}
  },[s.workspaceId,owner])
  useEffect(()=>{
    if(!s.workspaceId||!s.pilot?.workspaces)return
    let active=true
    void s.pilot.workspaces.pilotFeedback().then(items=>{if(active)setFeedbackItems(items)}).catch(()=>{})
    if(owner)void s.pilot.workspaces.pilotFeedbackSummary().then(summary=>{if(active)setFeedbackSummary(summary)}).catch(()=>{})
    return ()=>{active=false}
  },[s.workspaceId,owner,s.pilot])
  async function submitPilotFeedback(event:FormEvent){
    event.preventDefault()
    if(!s.pilot?.workspaces||busy)return
    setBusy(true);setFeedbackStatus('')
    try{
      const saved=await s.pilot.workspaces.submitPilotFeedback({task:feedbackTask,confidence:feedbackConfidence,
        ...(feedbackNote.trim()?{friction:feedbackNote.trim()}: {})})
      setFeedbackItems(current=>[saved,...current]);setFeedbackNote('');setFeedbackStatus('saved')
      if(owner)setFeedbackSummary(await s.pilot.workspaces.pilotFeedbackSummary())
    }catch{setFeedbackStatus('failed')}
    finally{setBusy(false)}
  }
  const feedbackLabels:{[key in PilotFeedbackTask]:string}={setup:t('品牌設定','Brand setup'),review:t('審閱批准','Review and approval'),
    knowledge:t('知識答案','Knowledge answers'),operations:t('每日跟進','Daily operations'),
    handoff:t('交接與乾跑','Handoff and dry run'),overall:t('整體體驗','Overall experience')}
  async function run(action:()=>Promise<unknown>,reload=false){
    if(busy)return
    setBusy(true);setMessage('')
    try{await action();if(reload)window.location.reload()}
    catch(error){
      const reason=error instanceof PilotError?error.message:''
      setMessage(reason==='narrow_audit_filter'?t('紀錄多於 5,000 項，請縮窄日期範圍。','Over 5,000 events. Narrow the date range.'):
        reason==='invalid_audit_filter'?t('請核對篩選日期。','Check the date range.'):
        reason==='seat_limit'?t('工作區已滿，請先停用一位成員。','All seats are taken. Disable a member before adding another.'):
        reason==='invitation_unavailable'?t('請核對邀請碼、帳戶同有效期。','Check the invite code, recipient account and expiry.'):
        reason==='account_unavailable'?t('請輸入已登記嘅別名。','Enter an existing account alias.'):
        reason==='confirmation_failed'?t('請核對通行密語。','Check your passphrase.'):
        reason==='invitation_accepted'?t('受邀者已接受邀請，無法撤銷。','The recipient already accepted this invitation.'):
        t('操作未能完成，請再試。','That action could not be completed. Try again.'))
    }
    finally{setBusy(false)}
  }
  function memberPatch(member:WorkspaceMember,patch:Partial<Pick<WorkspaceMember,'role'|'active'>>){
    void run(async()=>{
      const updated=await s.pilot!.workspaces.updateMember(member.actorId,{
        role:patch.role??member.role,active:patch.active??member.active,version:member.version,
      })
      setMembers(current=>current.map(item=>item.actorId===updated.actorId?updated:item))
      setAdminRevision(value=>value+1)
    })
  }
  async function revokeInvite(id:string){
    await run(async()=>{
      await s.pilot!.workspaces.revokeInvitation(id)
      setInvitations(await s.pilot!.workspaces.invitations())
    })
  }
  async function applyAudit(download=false){
    await run(async()=>{
      const filters={
        action:auditAction||undefined,actorName:auditActor.trim()||undefined,
        dateFrom:auditFrom||undefined,dateTo:auditTo||undefined,
      }
      const items=await s.pilot!.workspaces.audit({...filters,export:download})
      setAudit(items)
      if(download)downloadJson({workspaceId:s.workspaceId,filters,timezone:'UTC',items},'studio-audit.json')
    })
  }
  async function revokeSession(id:string){
    await run(async()=>{
      const result=await pilotRequest<{revoked:boolean;current:boolean}>(
        `identity/sessions/${encodeURIComponent(id)}` as Endpoint,{},undefined,'DELETE')
      if(result.current){window.location.reload();return}
      setSessions((await pilotRequest<{items:SessionItem[]}>('identity/sessions')).items)
    })
  }
  async function revokeOtherSessions(){
    await run(async()=>{
      await pilotRequest<{revoked:number}>('identity/sessions/revoke-others',{})
      setSessions((await pilotRequest<{items:SessionItem[]}>('identity/sessions')).items)
    })
  }
  function deliveryText(delivery?:InvitationDelivery|null){
    if(!delivery)return t('未建立電郵通知','No email notification')
    if(delivery.status==='sent')return t('已發送電郵','Email sent')
    if(delivery.status==='captured')return t('本機擷取（未對外發送）','Captured locally (not sent)')
    if(delivery.status==='failed')return t('電郵發送失敗','Email failed')
    return t('等候發送電郵','Email queued')
  }
  const invitationStatus={pending:t('待接受','Pending'),accepted:t('已接受','Accepted'),
    revoked:t('已撤銷','Revoked'),expired:t('已過期','Expired')}
  return <>
    <h3>{s.workspaceName??t('個人工作區','Personal workspace')}</h3>
    <p className="g-muted">{s.workspaceId?t('團隊工作區 · 權限：','Shared workspace · Role: ')+s.workspaceRole:t('私人資料只屬於你。建立團隊工作區後，可以邀請同事同查閱操作紀錄。','Private data belongs only to you. Create a team workspace to invite teammates and keep an audit trail.')}</p>
    {message&&<p role="alert" className="g-plan-error">{message}</p>}
    <section className="bos-doc-section">
      <h4>{t('工作區','Workspaces')}</h4>
      <div className="bos-workspace-list">{(s.workspaces??[]).map(item=><button key={item.id??'personal'}
        className="g-result" disabled={busy||item.current} aria-pressed={item.current}
        onClick={()=>void run(()=>s.pilot!.workspaces.switch(item.id),true)}>
        <Building2 size={17}/><span><b>{item.name}</b><small>{item.role}</small></span>{item.current&&<Check size={17}/>}
      </button>)}</div>
      <form className="g-flex" onSubmit={event=>{
        event.preventDefault()
        if(!name.trim())return
        void run(()=>s.pilot!.workspaces.create(name.trim()),true)
      }}>
        <input aria-label={t('新工作區名稱','New workspace name')} value={name} maxLength={80}
          placeholder={t('例如：香港銷售團隊','e.g. Hong Kong sales team')} onChange={event=>setName(event.target.value)}/>
        <button className="g-btn" disabled={busy||name.trim().length<2}>{t('建立工作區','Create workspace')}</button>
      </form>
    </section>
    {s.workspaceId&&<section className="bos-doc-section">
      <h4>{t('成員','Members')} · {members.length}</h4>
      <ul className="bos-doc-list">{members.map(member=><li key={member.actorId}>
        <span className="bos-member-info"><b>{member.name}</b>
          <small>{member.active?member.role:t('已停用','Inactive')}</small></span>
        {owner&&<span className="bos-doc-actions">
          <select aria-label={t('成員角色','Member role')} value={member.role} disabled={busy}
            onChange={event=>memberPatch(member,{role:event.target.value as WorkspaceMember['role']})}>
            <option value="owner">owner</option><option value="editor">editor</option><option value="viewer">viewer</option>
          </select>
          <button className="g-link" disabled={busy} onClick={()=>memberPatch(member,{active:!member.active})}>
            {member.active?t('停用','Disable'):t('啟用','Enable')}
          </button>
          {member.active&&member.role==='editor'&&<button className="g-link" disabled={busy}
            onClick={()=>setTransfer(member)}>{t('轉移擁有權','Transfer ownership')}</button>}
        </span>}
      </li>)}</ul>
      {owner&&transfer&&<div className="bos-transfer" role="group">
        <p>{t(`將擁有權轉移畀 ${transfer.name}？你會變成編輯，你發出而未獲接受嘅邀請亦會撤銷。`,
          `Transfer ownership to ${transfer.name}? You’ll become an editor and your pending invitations will be revoked.`)}</p>
        <button type="button" className="g-btn" disabled={busy} onClick={()=>setTransfer(undefined)}>{t('取消','Cancel')}</button>
        <button type="button" className="g-primary" disabled={busy} onClick={()=>void run(
          ()=>s.pilot!.workspaces.transfer(s.workspaceId!,transfer),true)}>{t('確認轉移','Confirm transfer')}</button>
      </div>}
      {owner&&<form className="g-flex" onSubmit={event=>{
        event.preventDefault()
        if(!recipient.trim())return
        setInvite(undefined)
        void run(async()=>{
          setInvite(await s.pilot!.workspaces.invite(recipient.trim(),role))
          setInvitations(await s.pilot!.workspaces.invitations())
        })
      }}>
        <input aria-label={t('受邀帳戶','Invite account')} type="text" value={recipient} maxLength={320}
          placeholder={auth?.hosted?t('已驗證電郵','Verified email'):t('已登記別名或電郵','Existing alias or email')}
          onChange={event=>{setRecipient(event.target.value);setInvite(undefined)}}/>
        <select aria-label={t('邀請角色','Invite role')} value={role} onChange={event=>setRole(event.target.value as 'editor'|'viewer')}>
          <option value="editor">editor</option><option value="viewer">viewer</option>
        </select>
        <button className="g-btn" disabled={busy||!recipient.trim()}>{t('建立邀請碼','Create invite code')}</button>
      </form>}
      {invite&&<div className="g-inform">
        <span>{deliveryText(invite.delivery)} · {t('只限受邀帳戶使用一次，7 日後失效。','Only the invited account can use this code, once within 7 days.')}</span>
        <input readOnly aria-label={t('邀請碼','Invite code')} value={invite.token} onFocus={event=>event.currentTarget.select()}/>
      </div>}
      {owner&&<div>
        <h4>{t('邀請紀錄','Invitations')} · {invitations.length}</h4>
        {invitations.length?<ul className="bos-doc-hits">{invitations.map(item=><li key={item.id}>
          <small>{item.role} · {invitationStatus[item.status]} · {deliveryText(item.delivery)} · {new Date(item.expiresAt).toLocaleDateString()}</small>
          <p>{item.email??item.recipientName??t('未指定對象','No recipient')}</p>
          {item.status==='pending'&&<button type="button" className="g-link" disabled={busy} onClick={()=>void revokeInvite(item.id)}>
            {t('撤銷邀請','Revoke invite')}
          </button>}
        </li>)}</ul>:<p className="g-muted">{t('未有邀請。','No invitations yet.')}</p>}
      </div>}
    </section>}
    <section className="bos-doc-section">
      <h4>{t('使用邀請碼加入','Join with invite code')}</h4>
      <form className="g-flex" onSubmit={event=>{
        event.preventDefault()
        if(!joinToken.trim())return
        void run(()=>s.pilot!.workspaces.accept(joinToken.trim()),true)
      }}>
        <input aria-label={t('邀請碼','Invite code')} value={joinToken} maxLength={160}
          onChange={event=>setJoinToken(event.target.value)}/>
        <button className="g-btn" disabled={busy||joinToken.trim().length<16}>{t('加入工作區','Join workspace')}</button>
      </form>
    </section>
    {owner&&s.canWrite&&<WorkspaceAdmin key={adminRevision} lang={s.lang} name={s.workspaceName??''}
      workspaceId={s.workspaceId!} onDeleted={()=>window.location.reload()}/>}
    {!auth?.hosted&&<details className="bos-doc-section" onToggle={event=>{if(!event.currentTarget.open){setRecovery('');setRecoveryNote('')}}}>
      <summary>{t('帳戶復原','Account recovery')}</summary>
      <p>{t('新復原碼會取代舊碼。請另存喺安全位置。','A new code replaces your old one. Store it somewhere safe.')}</p>
      <form className="g-flex" onSubmit={event=>{
        event.preventDefault()
        const form=event.currentTarget
        const passphrase=String(new FormData(form).get('passphrase'))
        form.reset()
        setRecovery('')
        setRecoveryNote('')
        void run(async()=>{
          const result=await pilotRequest<RecoveryResult>('identity/recovery',{passphrase})
          setRecovery(result.code??'')
          setRecoveryNote(!result.delivery?t('未有已驗證電郵，請自行儲存復原碼。','No verified email. Save the recovery code yourself.'):
            result.delivery.status==='sent'?t('復原碼已發送到你的已驗證電郵。','The recovery code was sent to your verified email.'):
            result.delivery.status==='captured'?t('本機已擷取復原通知（未對外發送）。','The recovery notice was captured locally (not sent).'):
            t('復原通知正在等候發送。','The recovery notice is queued.'))
        })
      }}>
        <input name="passphrase" aria-label={t('目前通行密語','Current passphrase')} placeholder={t('目前通行密語','Current passphrase')}
          type="password" required minLength={8} maxLength={128} autoComplete="current-password"/>
        <button className="g-btn" disabled={busy}>{t('產生復原碼','Generate recovery code')}</button>
      </form>
      {recovery&&<input readOnly aria-label={t('一次性復原碼','One-time recovery code')} value={recovery} onFocus={event=>event.currentTarget.select()}/>}
      {recoveryNote&&<p role="status" className="g-muted">{recoveryNote}</p>}
    </details>}
    <details className="bos-doc-section">
      <summary>{t('登入裝置','Active devices')} · {sessions.length}</summary>
      <p>{t('檢視登入此帳戶的裝置，並登出其他裝置。','Review devices signed in to this account and sign out other devices.')}</p>
      {sessions.length?<ul className="bos-doc-hits">{sessions.map(item=><li key={item.id}>
        <small>{item.current?t('此裝置','This device'):deviceLabel(item.userAgent)} · {new Date(item.lastSeenAt).toLocaleString()}</small>
        <p>{item.current?t('目前使用中','Currently in use'):t('可登出此裝置','Can be signed out')}</p>
        {!item.current&&<button type="button" className="g-link" disabled={busy} onClick={()=>void revokeSession(item.id)}>
          {t('登出此裝置','Sign out device')}
        </button>}
      </li>)}</ul>:<p className="g-muted">{t('未有其他登入紀錄。','No active sessions.')}</p>}
      {sessions.some(item=>!item.current)&&<button type="button" className="g-btn" disabled={busy} onClick={()=>void revokeOtherSessions()}>
        {t('登出其他裝置','Sign out other devices')}
      </button>}
    </details>
    {(s.workspaceId||jobs.length>0)&&<section className="bos-doc-section">
      <h4>{t('文件工作','Document jobs')} · {jobs.length}</h4>
      {jobs.length?<ul className="bos-doc-hits">{jobs.slice(0,8).map(job=><li key={job.id}>
        <small>{job.kind} · {job.status} · {new Date(job.createdAt).toLocaleString()}</small>
        {owner&&job.deadLetter&&<button type="button" className="g-link" disabled={busy} onClick={()=>void run(async()=>{
          const status=await pilotRequest<{workspaceId:string;revision:number}>('admin')
          if(status.workspaceId!==s.workspaceId)throw new PilotError(409,'conflict')
          await pilotRequest('admin/retry',{workspaceId:status.workspaceId,revision:status.revision,jobId:job.id})
          setJobs(await s.pilot!.workspaces.jobs())
          setAdminRevision(value=>value+1)
        })}>{t('重新排隊','Retry job')}</button>}
      </li>)}</ul>:<p className="g-muted">{t('未有文件工作紀錄。','No document jobs yet.')}</p>}
    </section>}
    {s.workspaceId&&s.pilot&&<section className="bos-doc-section">
      <h4>{t('試用意見','Pilot feedback')}</h4>
      <p className="g-muted">{t('只記錄任務信心同介面意見，請勿輸入買家名稱、電郵或訊息原文。','Record task confidence and interface feedback only. Do not include buyer names, emails or message text.')}</p>
      <form className="g-form" onSubmit={event=>void submitPilotFeedback(event)}>
        <label>{t('任務','Task')}<select aria-label={t('意見任務','Feedback task')} value={feedbackTask}
          onChange={event=>setFeedbackTask(event.target.value as PilotFeedbackTask)}>
          {(Object.keys(feedbackLabels) as PilotFeedbackTask[]).map(key=><option key={key} value={key}>{feedbackLabels[key]}</option>)}
        </select></label>
        <label>{t('信心程度（1 低，5 高）','Confidence (1 low, 5 high)')}
          <select aria-label={t('信心程度','Confidence')} value={feedbackConfidence} onChange={event=>setFeedbackConfidence(Number(event.target.value))}>
            {[1,2,3,4,5].map(value=><option key={value} value={value}>{value}</option>)}
          </select></label>
        <label>{t('遇到咩困難（可選）','What was difficult? (optional)')}
          <textarea aria-label={t('困難或建議','Friction or suggestion')} rows={2} maxLength={1000} value={feedbackNote}
            onChange={event=>setFeedbackNote(event.target.value)}/></label>
        <button className="g-btn" disabled={busy}>{t('儲存試用意見','Save pilot feedback')}</button>
      </form>
      {feedbackStatus==='saved'&&<p role="status">{t('已儲存試用意見，謝謝。','Pilot feedback saved. Thank you.')}</p>}
      {feedbackStatus==='failed'&&<p role="alert" className="g-plan-error">{t('未能儲存意見，請再試。','Could not save feedback. Try again.')}</p>}
      {feedbackItems.length>0&&<small>{t('你已提交 ','You have submitted ')}{feedbackItems.length}{t(' 項意見',' feedback entries')}</small>}
      {owner&&feedbackSummary&&feedbackSummary.tasks.length>0&&<details>
        <summary>{t('團隊意見摘要','Team feedback summary')}</summary>
        <ul className="bos-health-list">{feedbackSummary.tasks.map(item=><li key={item.task} data-done={item.averageConfidence>=4}>
          <span>{feedbackLabels[item.task]} · {item.responses} {t('個回應','responses')}</span>
          <small>{t('平均信心','Average confidence')} {item.averageConfidence}/5</small></li>)}</ul>
        {feedbackSummary.comments.length>0&&<ul className="bos-doc-hits">{feedbackSummary.comments.slice(0,20).map(item=><li key={item.id}>
          <small>{item.actorName} · {feedbackLabels[item.task]} · {item.confidence}/5</small><p>{item.friction}</p></li>)}</ul>}
        <button type="button" className="g-link" onClick={()=>downloadJson({
          format:'studio-pilot-feedback-v1',exportedAt:new Date().toISOString(),workspace:s.workspaceName,
          ...feedbackSummary,
        },'studio-pilot-feedback.json')}>{t('匯出意見 JSON','Export feedback JSON')}</button>
      </details>}
    </section>}
    {s.workspaceId&&s.pilot&&auth&&<NotificationSettings key={s.workspaceId} t={t}
      collaboration={s.pilot.collaboration} mailMode={auth.mailMode}/>}
    {owner&&milestones&&<details className="bos-doc-section">
      <summary>{t('團隊進度','Team milestones')}</summary>
      <ul className="bos-team-progress">{[
        ['teammate_joined',t('同事已加入','Teammate joined')],['first_review',t('首次審閱','First review')],
        ['first_approval',t('首次批准','First approval')],['first_handoff',t('首次交接','First handoff')],
      ].map(([key,label])=><li key={key}><span>{label}</span><small>{milestones.events[key]?
        new Date(milestones.events[key]).toLocaleString():t('待完成','Pending')}</small></li>)}</ul>
    </details>}
    {owner&&<section className="bos-doc-section">
      <form className="g-flex" onSubmit={event=>{event.preventDefault();void applyAudit()}}>
        <select aria-label={t('動作類型','Action type')} value={auditAction} onChange={event=>setAuditAction(event.target.value)}>
          <option value="">{t('全部動作','All actions')}</option>
          <option value="invitation">{t('邀請','Invitations')}</option>
          <option value="member">{t('成員','Members')}</option>
          <option value="document">{t('文件','Documents')}</option>
          <option value="thread">{t('審閱及留言','Reviews & comments')}</option>
          <option value="thread.approved">{t('批准','Approvals')}</option>
          <option value="thread.approval_revoked">{t('撤回批准','Approval revocations')}</option>
          <option value="brand.approval_policy">{t('審批規則','Approval rules')}</option>
          <option value="notifications">{t('通知','Notifications')}</option>
          <option value="job">{t('文件工作','Jobs')}</option>
          <option value="workspace">{t('工作區','Workspace')}</option>
        </select>
        <input aria-label={t('操作者姓名','Actor name')} value={auditActor} maxLength={80}
          placeholder={t('操作者姓名','Actor name')} onChange={event=>setAuditActor(event.target.value)}/>
        <input aria-label={t('開始日期','From date')} type="date" value={auditFrom}
          onChange={event=>setAuditFrom(event.target.value)}/>
        <input aria-label={t('結束日期','To date')} type="date" value={auditTo}
          onChange={event=>setAuditTo(event.target.value)}/>
        <button className="g-btn" disabled={busy}>{t('篩選','Filter')}</button>
      </form>
      <div className="g-flex">
        <h4>{t('操作紀錄','Audit log')} · {Math.min(audit.length,100)} · UTC</h4>
        <button type="button" className="g-link" disabled={busy} onClick={()=>void applyAudit(true)}>
          {t('匯出已篩選紀錄','Export filtered audit')}</button>
      </div>
      {audit.length?<ul className="bos-doc-hits">{audit.slice(0,100).map(event=><li key={event.id}>
        <small>{event.action} · {event.actor??t('系統','System')} · {new Date(event.createdAt).toLocaleString(undefined,{timeZone:'UTC'})}</small>
        {event.target&&<p>{event.target}</p>}
        {!!Object.keys(event.metadata).length&&<details><summary>{t('詳情','Details')}</summary>
          <pre className="bos-audit-detail">{JSON.stringify(event.metadata,null,2)}</pre></details>}
      </li>)}</ul>:<p className="g-muted">{t('未有操作紀錄。','No audit events yet.')}</p>}
    </section>}
  </>
}

function SuggestedEdit({item,s,review}:{item:ThreadComment;s:Studio;review:ThreadCollaboration}){
  const [wording,setWording]=useState(item.suggestion??'')
  const [editing,setEditing]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const {t,thread}=s
  const {anchor}=item
  const draft=thread.working
  if(!anchor||anchor.field==='passage'||!item.suggestion)return null
  const field=anchor.field
  const original=draft?.[field]??''
  const parts=original.split(anchor.text)
  const changed=parts.join(wording)
  const valid=parts.length===2&&changed!==original&&!!changed.trim()&&changed.length<=(field==='subject'?500:8000)
  async function apply(){
    if(!draft||!valid||busy||!s.pilot)return
    setBusy(true)
    try{
      const latest=await s.pilot.collaboration.get(thread.id)
      if(latest.subjectHash!==review.subjectHash||latest.version!==review.version||
        !latest.comments.some(comment=>comment.id===item.id&&!comment.outdated&&!comment.resolved))throw new Error()
      s.update(updateWorkingDraft(thread,{...draft,[field]:changed,needsReview:true,confirmedHash:undefined}))
      s.notify(t('已套用建議，請重新審閱。','Suggestion applied. Review the new wording.'))
    }catch{setError(t('草稿或留言已更改，請重新載入。','The draft or comment changed. Reload to review it.'))}
    finally{setBusy(false)}
  }
  return <div className="bos-suggestion">
    <small>{t('建議改為','Suggested wording')}</small>
    {!editing&&<p>{item.suggestion}</p>}
    {s.canWrite&&!item.outdated&&!item.resolved&&draft&&(!editing?
      <button type="button" className="g-link" onClick={()=>setEditing(true)}>{t('檢視建議','Review suggestion')}</button>:
      <><textarea rows={3} aria-label={t('修改建議','Edit suggestion')} value={wording} onChange={event=>setWording(event.target.value)}/>
        <button type="button" className="g-btn" disabled={busy||!valid} onClick={()=>void apply()}>{t('套用到草稿','Apply to draft')}</button>
        <button type="button" className="g-link" disabled={busy} onClick={()=>setEditing(false)}>{t('取消','Cancel')}</button>
        {error&&<p role="alert">{error}</p>}</>)}
  </div>
}

function guardrailRemediation(issue:{code:string;remediation?:string},lang:'en'|'zh'){
  const code=issue.code
  if(lang==='zh'){
    if(code==='banned_phrase')return '改寫草稿，移除禁用字眼'
    if(code==='unconfirmed_claim')return '移除聲明，或先更新已批准聲明'
    if(code==='numeric_conflict')return '統一數值，或核對引用來源'
    if(code==='expired_source')return '到資料來源續期，或由擁有人確認'
    if(code==='stale_source')return '重新提問使用最新版本；呢項不可覆寫'
    if(code==='source_missing')return '重新選擇或上載來源；呢項不可覆寫'
    return '核對草稿、品牌聲明同來源'
  }
  if(code==='banned_phrase')return 'Rewrite the draft to remove this phrase'
  if(code==='unconfirmed_claim')return 'Remove the claim or update the approved statement first'
  if(code==='numeric_conflict')return 'Use one value or check the cited sources'
  if(code==='expired_source')return 'Renew the source review or ask the owner to acknowledge'
  if(code==='stale_source')return 'Ask again to use the current version; this cannot be overridden'
  if(code==='source_missing')return 'Select or upload the source again; this cannot be overridden'
  return 'Check the draft, brand claims and sources'
}

function guardrailReason(reason:string|null|undefined,lang:'en'|'zh'){
  if(lang==='zh')return ({content_changed:'草稿或來源已修改',owner_access_changed:'擁有人權限已更改',
    review_reset:'審閱狀態已重設',reviewer_access:'審閱者權限已更改',binding_mismatch:'批准綁定已失效'}[reason??'']??'版本已失效')
  return ({content_changed:'draft or source changed',owner_access_changed:'owner authority changed',
    review_reset:'review reset',reviewer_access:'reviewer authority changed',
    binding_mismatch:'approval binding changed'}[reason??'']??'version changed')
}

function guardrailChange(change:string,lang:'en'|'zh'){
  if(lang==='zh')return ({draft:'草稿字句',source:'來源依據',context:'對話或依據',removed:'對話已移除'}[change]??'其他變更')
  return ({draft:'draft wording',source:'source evidence',context:'chat context',removed:'removed chat'}[change]??'other change')
}

function ThreadReviewPanel({s}:{s:Studio}){
  const {t}=s
  const [data,setData]=useState<ThreadCollaboration>()
  const [assignee,setAssignee]=useState('')
  const [review,setReview]=useState<ThreadCollaboration['reviewState']>('draft')
  const [refresh,setRefresh]=useState(0)
  const [comment,setComment]=useState('')
  const [anchor,setAnchor]=useState<ReviewAnchor>()
  const [suggestion,setSuggestion]=useState('')
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [ackReason,setAckReason]=useState('')
  const [ackChecked,setAckChecked]=useState(false)
  const [ackError,setAckError]=useState('')
  const [outreach,setOutreach]=useState<OutreachPackage>()
  const [outreachDeal,setOutreachDeal]=useState('')
  const [recorded,setRecorded]=useState(false)
  const [delivery,setDelivery]=useState<DeliveryDryRun>()
  const canEdit=s.canWrite
  const reviewers=(s.members??[]).filter(member=>member.active&&member.role!=='viewer')
  const draft=s.thread.working
  const passages=s.documents.filter(doc=>s.thread.sourceIds?.includes(doc.id)).flatMap(doc=>doc.chunks.map(chunk=>({
    label:`${doc.name} · ${chunk.heading||chunk.id} · v${doc.version}`,
    anchor:{field:'passage' as const,docId:doc.id,docVersion:doc.version,chunkId:chunk.id,text:chunk.text},
  })))
  const authorBlocked=data?.approvalPolicy==='separate_reviewer'&&data.subjectKind==='draft'&&
    (data.currentUserIsAuthor||!data.draftAuthorId)
  const canApprove=data?.reviewable&&!authorBlocked&&!data.alreadySigned&&!data.approvalValid
  const advisoryWarnings=data?.warnings.filter(warning=>!data.guardrails?.issues.some(
    issue=>issue.code===warning.code&&issue.message===warning.message))??[]
  const nextAction=!data?'':data.approvalValid?'approved':data.guardrails?.requiresAcknowledgement?
    (s.workspaceRole==='owner'&&canEdit?'owner_ack_or_correct':'awaiting_owner_acknowledgement'):
    !data.reviewable?'correct_evidence':authorBlocked?'different_reviewer_required':
    data.alreadySigned?'awaiting_second_signature':canApprove?'choose_approved':'review_controls'
  const outreachBuyer=draft?(s.active?.id===draft.buyerId?s.active:s.all.find(buyer=>buyer.id===draft.buyerId)):undefined
  const outreachDeals=outreachBuyer?scopedDeals(s.room,outreachBuyer):[]
  const activeOutreach=outreach&&data?.approvalValid&&outreach.package.subjectHash===data.subjectHash?outreach:undefined
  function warningText(warning:{code:string;message:string}){
    if(s.lang==='en')return warning.message
    if(warning.code==='banned_phrase')return warning.message.replace('Banned phrase: ','禁用字眼 · ')
    if(warning.code==='unconfirmed_claim')return warning.message.replace('Unconfirmed claim: ','未獲確認嘅聲明 · ')
    if(warning.code==='numeric_conflict')return warning.message.replace('Numeric conflict: ','數值差異 · ')
    if(warning.code==='expired_source')return warning.message.replace('Expired source: ','來源已過期 · ').replace('Expired knowledge: ','知識答案已過期 · ')
    if(warning.code==='glossary_conflict')return warning.message.replace('Conflicting glossary mapping for ','術語譯名有衝突 · ')
    return '資料來源已變更或無法使用，請重新核對。'
  }
  useEffect(()=>{
    setAckReason('');setAckChecked(false);setAckError('')
  },[data?.subjectHash,data?.guardrails?.ruleVersion,data?.guardrails?.blockingIssueIds.join(',')])
  useEffect(()=>{
    if(!s.pilot?.collaboration||!s.workspaceId)return
    setData(undefined);setMessage('')
    if(s.pilot.status!=='saved')return
    let active=true
    void s.pilot.collaboration.get(s.thread.id).then(next=>{
      if(!active)return
      setData(next);setAssignee(next.assignedActorId??'');setReview(next.reviewState)
    }).catch(()=>{if(active)setMessage(t('未能載入對話協作資料。','Could not load thread review.'))})
    return ()=>{active=false}
  },[s.thread.id,s.workspaceId,s.pilot?.status,refresh])
  if(!s.workspaceId)return <p>{t('個人工作區唔支援共享對話。建立團隊工作區後，可以分派審閱同留言。','Personal workspace does not include shared thread review. Create a team workspace to assign reviewers and comment.')}</p>
  async function saveReview(){
    if(!data||busy)return
    setBusy(true);setMessage('')
    try{
      const next=await s.pilot!.collaboration.update(s.thread.id,{
        assignedActorId:assignee||null,reviewState:review,version:data.version,subjectHash:data.subjectHash,
      })
      setData(next);setAssignee(next.assignedActorId??'');setReview(next.reviewState)
    }catch{
      const reloaded=await s.pilot!.collaboration.get(s.thread.id).catch(()=>undefined)
      if(reloaded){setData(reloaded);setAssignee(reloaded.assignedActorId??'');setReview(reloaded.reviewState)}
      if(!reloaded)setData(undefined)
      setMessage(t('審閱或草稿已更改。請重新載入並核對內容。','The draft or review changed. Reload and check the latest wording.'))
    }
    finally{setBusy(false)}
  }
  async function prepareOutreach(){
    if(!data||busy)return
    setBusy(true);setMessage('');setRecorded(false)
    setDelivery(undefined)
    try{
      const result=await s.pilot!.collaboration.outreachPackage(s.thread.id,data)
      setOutreach(result)
      const first=outreachDeals[0]
      setOutreachDeal(first?.id??'')
    }catch{setMessage(t('草稿或批准已更改，請重新核對目前版本。','The draft or approval changed. Check the latest version.'))}
    finally{setBusy(false)}
  }
  async function acknowledgeGuardrails(){
    if(!data||busy||s.workspaceRole!=='owner'||!data.guardrails.requiresAcknowledgement)return
    if(!ackChecked||ackReason.trim().length<3){setAckError(t('請填寫原因並確認已核對。','Enter a reason and confirm you reviewed the issues.'));return}
    setBusy(true);setAckError('')
    try{
      const next=await s.pilot!.collaboration.acknowledgeGuardrails(s.thread.id,{
        version:data.version,subjectHash:data.subjectHash,ruleVersion:data.guardrails.ruleVersion,
        issueIds:data.guardrails.blockingIssueIds,reason:ackReason.trim(),
      })
      setData(next);setAckReason('');setAckChecked(false)
    }catch{
      const reloaded=await s.pilot!.collaboration.get(s.thread.id).catch(()=>undefined)
      setData(reloaded);setAckReason('');setAckChecked(false)
      if(reloaded){setAssignee(reloaded.assignedActorId??'');setReview(reloaded.reviewState)}
      setMessage(t('草稿或檢查結果已更改，請重新核對目前版本。','The draft or checks changed. Review the latest version.'))
    }finally{setBusy(false)}
  }
  async function runDryRunDelivery(){
    if(!data||!activeOutreach||busy)return
    setBusy(true);setMessage('')
    try{setDelivery(await s.pilot!.collaboration.dryRunDelivery(s.thread.id,data))}
    catch{setMessage(t('批准版本已更改，未能執行乾跑送達檢查。','The approved version changed. Could not run the dry-run delivery check.'))}
    finally{setBusy(false)}
  }
  async function postComment(){
    const body=comment.trim()
    if(!data||!body||busy)return
    setBusy(true);setMessage('')
    try{
      const created=await s.pilot!.collaboration.comment(s.thread.id,body,data.subjectHash,anchor,suggestion||undefined)
      setData({...data,comments:[...data.comments,created]});setComment('');setAnchor(undefined);setSuggestion('')
    }catch{setMessage(t('請核對版本，並選擇只出現一次嘅原文。','Check the version and choose a passage that occurs exactly once.'))}
    finally{setBusy(false)}
  }
  async function toggleComment(commentId:string,resolved:boolean){
    if(!data||busy)return
    setBusy(true);setMessage('')
    try{
      const updated=await s.pilot!.collaboration.resolveComment(s.thread.id,commentId,resolved)
      setData({...data,comments:data.comments.map(item=>item.id===commentId?updated:item)})
    }catch{setMessage(t('未能更新留言狀態。','Could not update the comment.'))}
    finally{setBusy(false)}
  }
  const subjectLabel=data?(data.subjectKind==='draft'
    ?data.subjectVersion?t('草稿 v'+data.subjectVersion,'Draft v'+data.subjectVersion):t('工作草稿','Working draft')
    :t('目前對話','Current thread')):''
  return <>
    <div className="g-flex">
      <h3>{s.thread.title||s.t('目前對話','Current chat')}</h3>
      <button type="button" className="g-link" disabled={busy} onClick={()=>setRefresh(value=>value+1)}>
        {t('重新載入審閱','Refresh review')}</button>
    </div>
    {s.thread.working&&<details open><summary>{s.thread.working.subject}</summary>
      <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{s.thread.working.body}</p></details>}
    {message&&<p role="alert" className="g-plan-error">{message}</p>}
    {!data&&!message&&<p role="status">{t('正在載入…','Loading…')}</p>}
    {data&&<>
      {draft&&data.previousApproval&&<ReviewDiff t={t} previous={data.previousApproval} current={draft}/>}
      <section className="bos-doc-section">
        <h4>{t('分派及審閱','Assignment and review')}</h4>
        <div className="bos-approval-note" data-approved={data.approvalValid} data-next-action={nextAction}>
          <b>{data.approvalValid?t('已批准目前版本','Current version approved'):data.approvalPending?
            t('等候第二位審閱者批准','Waiting for a second reviewer'):t('目前版本未獲批准','Current version not approved')}</b>
          <small>{subjectLabel}{data.approvedByName&&data.approvalValid?' · '+data.approvedByName:''}</small>
          {data.draftAuthorName&&<small>{t('作者','Author')} · {data.draftAuthorName}</small>}
          <small>{t('已簽核','Approvals')} {data.approvalSignatures.length}/{data.requireSecondApproval?2:1}
            {data.approvalSignatures.map(person=>' · '+person.actorName).join('')}</small>
          {data.approvalPolicy==='separate_reviewer'&&draft&&<small>{data.draftAuthorId?
            t('作者不可批准自己嘅草稿。','The author cannot approve this draft.'):
            t('未有作者紀錄。請修改草稿再送審。','No author recorded. Edit the draft before submitting it.')}</small>}
          <small>{data.approvalValid?t('任何草稿或來源修改都會自動撤回批准。','Any draft or source edit automatically revokes approval.'):
            t('批准只綁定目前草稿／對話版本；修改後要重新批准。','Approval is bound to this exact draft/thread version and must be renewed after edits.')}</small>
          <small data-next-step>{nextAction==='owner_ack_or_correct'
            ?t('下一步：修正問題，或由擁有人明確確認目前版本，再批准。','Next: correct the issues or have an owner acknowledge this version, then approve.')
            :nextAction==='awaiting_owner_acknowledgement'?t('下一步：請工作區擁有人核對並確認目前版本。','Next: ask a workspace owner to review and acknowledge this version.')
            :nextAction==='correct_evidence'?t('下一步：修正買家、草稿或來源；呢項不可覆寫。','Next: correct the buyer, draft or sources; this cannot be overridden.')
            :nextAction==='different_reviewer_required'?t('下一步：由另一位有權限嘅同事批准。','Next: another authorised teammate must approve.')
            :nextAction==='awaiting_second_signature'?t('下一步：等候第二位審閱者簽核。','Next: wait for the second reviewer to sign.')
            :nextAction==='choose_approved'?t('下一步：選擇「已批准」並儲存審閱設定。','Next: select Approved and save review.')
            :data.approvalValid?t('呢個版本已完成批准。','This version is approved.'):''}</small>
        </div>
        {advisoryWarnings.length>0&&<ul className="bos-wording-alerts" role="status">
          {advisoryWarnings.map(item=><li key={item.code+item.message}>{warningText(item)}</li>)}</ul>}
        {data.guardrails?.issues?.length>0&&<div className="bos-claim-guardrails" data-claim-guardrails
          data-issues={data.guardrails.issues.length} data-acknowledged={data.guardrails.acknowledged}>
          <h4>{t('聲明及來源檢查','Claim and source checks')} · {data.guardrails.ruleVersion}</h4>
          <ul>{data.guardrails.issues.map(issue=><li key={issue.id} data-guardrail-code={issue.code}
            data-remediation={issue.remediation??''} data-category={issue.category??'acknowledgeable'}>
            <span>{warningText({code:issue.code,message:issue.message})}</span>
            <small>{guardrailRemediation(issue,s.lang)}</small>
            {canEdit&&['edit_draft','verify_claim','reconcile_numbers'].includes(issue.remediation??'')&&draft&&
              <button type="button" className="g-link" onClick={()=>s.setPanel('editor')}>
                {t('返回草稿修正','Fix in draft')}</button>}
            {canEdit&&issue.remediation==='renew_source'&&<button type="button" className="g-link"
              onClick={()=>s.setPanel(issue.sourceId?.startsWith('knowledge:')?'knowledgeReviews':'sources')}>
              {t('處理來源覆核','Review source date')}</button>}
            {canEdit&&['select_source','refresh_answer'].includes(issue.remediation??'')&&
              <button type="button" className="g-link" onClick={()=>s.setPanel('sources')}>
                {t('開啟資料來源','Open sources')}</button>}
          </li>)}</ul>
          {data.guardrails.acknowledged&&data.guardrails.acknowledgement?<p role="status" data-owner-override>
            {t('擁有人已確認目前版本（只屬覆寫確認，唔等於批准）','Owner acknowledged this version (override only, not approval)')} · {data.guardrails.acknowledgement.acknowledgedByName??''}
            {data.guardrails.acknowledgement.acknowledgedAt?' · '+new Date(data.guardrails.acknowledgement.acknowledgedAt).toLocaleString():''}
            {' · '}{data.guardrails.acknowledgement.reason}
          </p>:data.guardrails.requiresAcknowledgement?<>
            {canEdit&&s.workspaceRole==='owner'?<div className="bos-claim-ack" data-claim-ack>
              <label>{t('擁有人確認原因','Owner acknowledgement reason')}
                <input aria-label={t('擁有人確認原因','Owner acknowledgement reason')} value={ackReason}
                  maxLength={500} onChange={event=>{setAckReason(event.target.value);setAckError('')}}/>
              </label>
              <label className="g-check"><input type="checkbox" checked={ackChecked}
                onChange={event=>{setAckChecked(event.target.checked);setAckError('')}}/>
                {t('我已經核對此版本嘅聲明、數值同來源提示。','I reviewed these claim, numeric and source issues for this exact version.')}
              </label>
              {ackError&&<p role="alert">{ackError}</p>}
              <button type="button" className="g-btn" disabled={busy||!ackChecked||ackReason.trim().length<3}
                onClick={()=>void acknowledgeGuardrails()}>{t('確認此版本嘅提示','Acknowledge issues')}</button>
            </div>:<p role="status">{t('需要工作區擁有人明確確認先可以批准。','A workspace owner must explicitly acknowledge these issues before approval.')}</p>}
          </>:null}
          {data.guardrails.history?.length>0&&<details className="bos-guardrail-history" data-guardrail-history={data.guardrails.history.length}>
            <summary>{t('確認及失效紀錄','Acknowledgement history')} · {data.guardrails.history.length}</summary>
            <ol>{data.guardrails.history.map((item,index)=><li key={`${item.at}-${index}`} data-history-kind={item.kind}>
              <b>{item.kind==='acknowledged'?t('擁有人確認','Owner acknowledged'):t('確認已失效','Acknowledgement invalidated')}</b>
              {' · '}{item.actor??t('系統','System')}
              {item.at?' · '+new Date(item.at).toLocaleString():''}
              {item.kind==='acknowledged'?(item.current?' · '+t('適用於目前版本','current for this version'):
                ' · '+t('不再適用；請重新核對','superseded; review the current version')):
                ' · '+guardrailReason(item.reason,s.lang)+
                (item.changes?.length?' · '+item.changes.map(change=>guardrailChange(change,s.lang)).join(', '):'')}
            </li>)}</ol>
          </details>}
        </div>}
        <ApprovalTracePanel s={s} threadId={s.thread.id}/>
        {data.certificate&&<button type="button" className="g-link" onClick={()=>
          downloadJson(data.certificate,`approval-${data.certificate!.sha256.slice(0,12)}.json`)}>
          {t('下載審批紀錄','Download approval certificate')} · {data.certificate.sha256.slice(0,12)}</button>}
        <label>{t('負責同事','Assignee')}
          <select value={assignee} disabled={!canEdit||busy} onChange={event=>setAssignee(event.target.value)}>
            <option value="">{t('未分派','Unassigned')}</option>
            {data.assignedActorId&&!reviewers.some(member=>member.actorId===data.assignedActorId)&&
              <option value={data.assignedActorId} disabled>{data.assignedActorName??t('先前負責同事','Previous assignee')}</option>}
            {reviewers.map(member=>
              <option key={member.actorId} value={member.actorId}>{member.name}</option>)}
          </select>
        </label>
        <label>{t('審閱狀態','Review state')}
          <select value={review} disabled={!canEdit||busy} onChange={event=>setReview(event.target.value as ThreadCollaboration['reviewState'])}>
            <option value="draft">{t('草稿','Draft')}</option>
            <option value="in_review">{t('審閱中','In review')}</option>
            <option value="changes_requested">{t('要求修改','Changes requested')}</option>
            <option value="approved" disabled={!canApprove}>{t('已批准','Approved')}</option>
          </select>
        </label>
        {!data.reviewable&&!data.guardrails?.requiresAcknowledgement&&<p role="status">{t('請先核對買家、草稿同來源。','Check the buyer, wording and sources before approval.')}</p>}
        {canEdit&&<button className="g-primary" disabled={busy||review==='approved'&&!canApprove} onClick={()=>void saveReview()}>{t('儲存審閱設定','Save review')}</button>}
        {data.approvalValid&&draft&&<div className="bos-outreach-sim">
          <h4>{t('已批准外聯（模擬）','Approved outreach (simulation)')}</h4>
          {!activeOutreach&&<><p>{t('建立伺服器核對嘅發送包裹。只會記錄喺模擬，唔會寄出電郵。','Prepare a server-checked send package. It is recorded in simulation only; no email is sent.')}</p>
            <button type="button" className="g-btn" disabled={busy||!canEdit} onClick={()=>void prepareOutreach()}>
              {t('準備發送包裹','Prepare send package')}</button></>}
          {activeOutreach&&<>
            <p className="bos-sim-badge">{t('模擬模式 · 未寄出','Simulation · not sent')}</p>
            <dl>
              <dt>{t('收件人','Recipient')}</dt><dd>{activeOutreach.package.recipientName}{activeOutreach.package.recipientEmail?' · '+activeOutreach.package.recipientEmail:''}</dd>
              <dt>{t('批准版本','Approved version')}</dt><dd>v{activeOutreach.package.draft.version} · {activeOutreach.package.approvalDigest.slice(0,12)}</dd>
              <dt>{t('包裹摘要','Package digest')}</dt><dd>{activeOutreach.digest.slice(0,12)}</dd>
            </dl>
            <strong>{activeOutreach.package.draft.subject}</strong>
            <blockquote className="bos-review-quote">{activeOutreach.package.draft.body}</blockquote>
            {activeOutreach.package.sources.length>0&&<small>{t('來源','Sources')} · {activeOutreach.package.sources.map(item=>`${item.name} v${item.version}`).join(' · ')}</small>}
            <button type="button" className="g-btn" disabled={busy||s.pilot?.status!=='saved'} onClick={()=>void runDryRunDelivery()}>
              {t('執行送達閘道乾跑','Run dry-run delivery gateway')}</button>
            {delivery&&<div className="bos-delivery-dry" data-status={delivery.status}>
              <strong>{delivery.status==='dry_run_accepted'?t('乾跑本地接受 · 未有寄出','Dry-run accepted locally · nothing sent'):
                delivery.status==='suppressed'?t('已抑制 · 買家要求停止聯絡','Suppressed · buyer opted out'):
                delivery.status==='blocked'?t('已阻止 · 未有確認收件人','Blocked · no confirmed recipient'):t('乾跑失敗','Dry run failed')}</strong>
              <small>{t('提供者','Provider')}: {delivery.provider} · {t('嘗試','Attempts')}: {delivery.attempts} · {t('金鑰','Key')}: {delivery.idempotencyKey.slice(0,16)}</small>
              {delivery.reason&&<small>{delivery.reason}{delivery.error?' · '+delivery.error:''}</small>}
              {delivery.providerRef&&<small>{t('乾跑參考','Dry-run ref')}: {delivery.providerRef}</small>}
            </div>}
            {outreachDeals.length>0?<label>{t('記錄到商機','Record against opportunity')}
              <select value={outreachDeal} disabled={busy||recorded} onChange={event=>setOutreachDeal(event.target.value)}>
                {outreachDeals.map(deal=><option key={deal.id} value={deal.id}>{deal.name}</option>)}
              </select></label>:<p>{t('未有可用商機。請先喺對話建立或更新商機。','No active opportunity. Create or update one in the conversation first.')}</p>}
            {outreachDeals.length>0&&<button type="button" className="g-primary" disabled={busy||recorded||!outreachDeal||s.pilot?.status!=='saved'}
              onClick={()=>{s.recordSimulatedOutreach(outreachDeal,activeOutreach);setRecorded(true)}}>
              {recorded?t('已喺模擬記錄','Recorded in simulation'):t('記錄為已發送（模擬）','Record as sent in simulation')}</button>}
            {recorded&&<p role="status">{t('已建立模擬外聯紀錄及三日後跟進。未有寄出。','Simulation outreach and a three-day follow-up are recorded. Nothing was sent.')}</p>}
          </>}
        </div>}
      </section>
      <section className="bos-doc-section">
        <h4>{t('留言','Comments')} · {data.comments.length}</h4>
        {data.comments.length?<ul className="bos-doc-hits">{data.comments.map(item=><li key={item.id} data-resolved={item.resolved}>
          <small>{item.actorName} · {new Date(item.createdAt).toLocaleString()}{item.resolved?' · '+t('已解決','Resolved'):''}
            {item.outdated?' · '+t('較早版本','Earlier version'):''}{item.subjectVersion?' · v'+item.subjectVersion:''}</small>
          {item.anchor&&<blockquote className="bos-review-quote"><small>{item.anchor.field==='passage'?
            `${s.documents.find(doc=>item.anchor?.field==='passage'&&doc.id===item.anchor.docId)?.name??t('文件','Document')} · ${item.anchor.chunkId} · v${item.anchor.docVersion}`:
            item.anchor.field==='subject'?t('主旨','Subject'):t('內文','Body')}</small>{item.anchor.text}</blockquote>}
          <p>{item.body}</p>
          <SuggestedEdit item={item} s={s} review={data}/>
          {canEdit&&<button type="button" className="g-link" disabled={busy} onClick={()=>void toggleComment(item.id,!item.resolved)}>
            {item.resolved?t('重新開啟','Reopen'):t('標記已解決','Resolve')}
          </button>}
        </li>)}</ul>:<p className="g-muted">{t('未有留言。','No comments yet.')}</p>}
        {canEdit?<form className="bos-comment-form" onSubmit={event=>{event.preventDefault();void postComment()}}>
          {(draft||passages.length>0)&&<label>{t('留言位置','Attach comment to')}
            <select value={anchor?.field==='passage'?String(passages.findIndex(entry=>entry.anchor.docId===anchor.docId&&entry.anchor.chunkId===anchor.chunkId)):anchor?.field??''}
              onChange={event=>{
                const field=event.target.value
                setSuggestion('')
                setAnchor(!field?undefined:field==='subject'||field==='body'?{field,text:draft?.[field]??''}:passages[Number(field)]?.anchor)
              }}>
              <option value="">{t('整段對話','Whole conversation')}</option>
              {draft&&<option value="subject">{t('主旨','Subject')}</option>}
              {draft&&<option value="body">{t('內文','Body')}</option>}
              {passages.map((entry,index)=><option key={index} value={String(index)}>{entry.label}</option>)}
            </select>
          </label>}
          {anchor&&(anchor.field==='passage'?<blockquote className="bos-review-quote">{anchor.text}</blockquote>:<>
            <label>{t('原文（只保留要修改嘅部分）','Original text (keep only the passage to change)')}
              <textarea rows={3} required maxLength={8000} value={anchor.text} onChange={event=>setAnchor({...anchor,text:event.target.value})}/></label>
            <label>{t('建議字句（可選）','Suggested wording (optional)')}
              <textarea rows={2} maxLength={anchor.field==='subject'?500:8000} value={suggestion} onChange={event=>setSuggestion(event.target.value)}/></label>
          </>)}
          <textarea aria-label={t('留言','Comment')} rows={3} maxLength={2000} value={comment}
            placeholder={t('用 @同事名 提及團隊成員','Use @name to mention a teammate')}
            onChange={event=>setComment(event.target.value)}/>
          <button className="g-btn" disabled={busy||!comment.trim()}>{t('張貼留言','Post comment')}</button>
        </form>:<p className="g-muted">{t('檢視者只可以閱讀。','Viewers can read only.')}</p>}
      </section>
      <section className="bos-doc-section">
        <h4>{t('活動紀錄','Activity')}</h4>
        {data.activity.length?<ul className="bos-doc-hits">{data.activity.slice(0,10).map(item=><li key={item.id}>
          <small>{new Date(item.createdAt).toLocaleString()} · {item.actor??t('系統','System')}</small>
          <p>{item.action}{typeof item.metadata.name==='string'?' · '+item.metadata.name:''}</p>
        </li>)}</ul>:<p className="g-muted">{t('未有活動紀錄。','No activity yet.')}</p>}
      </section>
    </>}
  </>
}

function ReviewCenterPanel({s}:{s:Studio}){
  const {t}=s
  const [mine,setMine]=useState(false)
  const [items,setItems]=useState<ReviewQueueItem[]>()
  const [digest,setDigest]=useState<ReviewDigest>()
  const [notifications,setNotifications]=useState<NotificationItem[]>([])
  const [message,setMessage]=useState('')
  const labels:Record<ThreadCollaboration['reviewState'],string>={
    draft:t('草稿','Draft'),in_review:t('審閱中','In review'),
    changes_requested:t('要求修改','Changes requested'),approved:t('已批准','Approved'),
  }
  useEffect(()=>{
    if(!s.pilot?.collaboration||!s.workspaceId)return
    let active=true
    void s.pilot.collaboration.reviewQueue(mine).then(next=>{if(active)setItems(next)})
      .catch(()=>{if(active)setMessage(t('未能載入審閱隊列。','Could not load the review queue.'))})
    return ()=>{active=false}
  },[mine,s.workspaceId])
  useEffect(()=>{
    if(!s.pilot?.collaboration||!s.workspaceId)return
    let active=true
    void Promise.all([s.pilot.collaboration.reviewDigest(),s.pilot.collaboration.notifications(false)])
      .then(([nextDigest,nextNotifications])=>{
        if(!active)return
        setDigest(nextDigest);setNotifications(nextNotifications)
      }).catch(()=>{if(active)setMessage(t('未能載入審閱通知。','Could not load review notifications.'))})
    return ()=>{active=false}
  },[s.workspaceId])
  if(!s.workspaceId)return <p>{t('個人工作區唔支援共享審閱隊列。','Personal workspace does not include a shared review queue.')}</p>
  async function markRead(){
    try{
      await s.pilot!.collaboration.markNotificationsRead()
      setNotifications(current=>current.map(item=>({...item,readAt:item.readAt??new Date().toISOString()})))
      setDigest(current=>current?{...current,unread:0}:current)
      await s.refreshNotifications()
    }catch{setMessage(t('未能更新通知狀態。','Could not update notifications.'))}
  }
  const unread=notifications.filter(item=>!item.readAt).length
  function openReview(brandId:string|null,threadId:string|null){
    if(!threadId){setMine(true);return}
    if(!s.openReview(brandId,threadId))setMessage(t('請重新載入最新對話。','Reload to open the latest conversation.'))
  }
  const notificationLabel={
    assignment:t('新分派','Assigned for review'),review:t('審閱更新','Review updated'),comment:t('新留言','New comment'),
    mention:t('有人提及你','Mentioned you'),approval_revoked:t('已撤回批准','Approval revoked'),digest:t('今日待審閱','Today’s reviews'),
  }
  return <>
    <h3>{t('審閱工作','Review queue')}</h3>
    <p className="g-muted">{t('分派、待審閱同停滯咗嘅共享對話。','Assigned, pending and stalled shared conversations.')}</p>
    {message&&<p role="alert" className="g-plan-error">{message}</p>}
    {digest&&<div className="bos-metrics">
      <div className="bos-metric"><small>{t('分派畀我','Assigned to me')}</small><b>{digest.assigned}</b></div>
      <div className="bos-metric"><small>{t('審閱中','In review')}</small><b>{digest.inReview}</b></div>
      <div className="bos-metric"><small>{t('要求修改','Changes requested')}</small><b>{digest.changesRequested}</b></div>
      <div className="bos-metric"><small>{t('停滯超過兩日','Stalled over 2 days')}</small><b>{digest.stalled}</b></div>
      <div className="bos-metric"><small>{t('未讀通知','Unread')}</small><b>{digest.unread}</b></div>
    </div>}
    <section className="bos-doc-section">
      <h4>{t('隊列','Queue')}</h4>
      <div className="g-flex">
        <button className="g-btn" aria-pressed={mine} onClick={()=>setMine(true)}>{t('分派畀我','Assigned to me')}</button>
        <button className="g-btn" aria-pressed={!mine} onClick={()=>setMine(false)}>{t('全部審閱','All reviews')}</button>
      </div>
      {!items&&!message&&<p role="status">{t('正在載入…','Loading…')}</p>}
      {items&&!items.length&&<p className="g-muted">{t('呢個隊列暫時未有對話。','No conversations in this queue yet.')}</p>}
      {items&&items.length>0&&<ul className="bos-review-list">{items.map(item=><li key={item.threadId} data-state={item.reviewState} data-stalled={item.stalled}>
        <button className="g-result" onClick={()=>openReview(item.brandId,item.threadId)}>
          <span>
            <b>{item.title}</b>
            <small>{[item.brandName,labels[item.reviewState],item.assignedActorName??t('未分派','Unassigned'),
              item.stalled?t('停滯','Stalled'):null,item.approvalValid?t('已批准目前版本','Approval valid'):null].filter(Boolean).join(' · ')}</small>
          </span>
          <ChevronRight size={16}/>
        </button>
      </li>)}</ul>}
    </section>
    <section className="bos-doc-section">
      <div className="bos-pref-row">
        <h4>{t('通知','Notifications')} · {unread}</h4>
        {unread>0&&<button className="g-link" onClick={()=>void markRead()}>{t('全部標記已讀','Mark all read')}</button>}
      </div>
      {notifications.length?<ul className="bos-doc-hits">{notifications.slice(0,20).map(item=><li key={item.id} data-unread={!item.readAt}>
        <small>{item.createdBy??t('系統','System')} · {new Date(item.createdAt).toLocaleString()}</small>
        <button className="g-link" onClick={()=>openReview(item.brandId,item.threadId)}>
          {notificationLabel[item.kind]} {items?.find(entry=>entry.threadId===item.threadId)?.title}
        </button>
      </li>)}</ul>:<p className="g-muted">{t('未有通知。','No notifications yet.')}</p>}
    </section>
  </>
}

function InsightsPanel({s}:{s:Studio}){
  const {t,lang}=s
  const zh=lang==='zh'
  const [data,setData]=useState<BrandInsights>()
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!s.pilot?.insights)return
    let active=true
    void s.pilot.insights(s.brand.id).then(result=>{if(active)setData(result)})
      .catch(()=>{if(active)setError(t('未能載入品牌健康資料。','Could not load brand health.'))})
    return ()=>{active=false}
  },[s.brand.id,s.pilot?.status,s.room.reviewDecisions?.length,s.room.knowledgeEntries?.length,
    s.room.threads?.length,s.room.opportunities?.length,s.room.followups?.length])
  const stepLabels:Record<string,string>={
    profile:zh?'品牌檔案':'Brand profile',products:zh?'產品目錄':'Products',
    criteria:zh?'理想買家條件':'Buyer criteria',voice:zh?'語氣及批准聲明':'Voice and approved claims',
    glossary:zh?'品牌術語':'Brand glossary',documents:zh?'品牌文件':'Brand documents',buyers:zh?'買家紀錄':'Buyer records',
  }
  const stepAction=(key:string):Panel=>key==='documents'?'sources':key==='buyers'?(s.canWrite?'add':'buyers'):'profile'
  const metric=(label:string,value:string|number)=><div className="bos-metric"><small>{label}</small><b>{value}</b></div>
  const nextStep=data?.steps.find(step=>!step.done)
  const learning=data?.metrics.outcomeLearning
  const effect=data?.knowledgeEffectiveness
  const stageName=(key:string)=>stageLabels[key as keyof typeof stageLabels]?.[lang]??key
  const reasonName=(key:string)=>outcomeReasonLabels[key as keyof typeof outcomeReasonLabels]?.[lang]??key
  const recText=(item:{kind:'stage'|'touch'|'reason';key:string;sample:number;responses:number;rate:number;direction:'strength'|'gap'})=>{
    const label=item.kind==='stage'?stageName(item.key):item.kind==='touch'?(zh?`第 ${item.key} 步`:`Step ${item.key}`):reasonName(item.key)
    const metric=`${item.responses}/${item.sample} (${item.rate}%)`
    if(item.kind==='reason')return item.direction==='gap'
      ?(zh?`${label} · 出現於結果 ${metric} · 可考慮下一版加入更清晰嘅資格問題。`:`${label} · observed in outcomes ${metric} · consider a clearer qualification question in the next revision.`)
      :(zh?`${label} · ${metric} · 可考慮保留作下一版參考。`:`${label} · ${metric} · consider keeping this wording for the next revision.`)
    return item.direction==='gap'
      ?(zh?`${label} · ${metric} · 可考慮針對性改善下一版。`:`${label} · ${metric} · consider a targeted improvement in the next revision.`)
      :(zh?`${label} · ${metric} · 可考慮作下一版參考（唔代表因果）。`:`${label} · ${metric} · consider as a next-revision reference (not causation).`)
  }
  return <>
    <h3>{s.brand.name} · {zh?'品牌健康及成效':'Brand health and impact'}</h3>
    {error&&<p role="alert" className="g-plan-error">{error}</p>}
    {!data&&!error&&<p role="status">{t('正在計算品牌健康…','Calculating brand health…')}</p>}
    {data&&<>
      <div className="bos-score"><b>{data.score}%</b><span>{zh?'設定完成度':'Setup readiness'}</span></div>
      {nextStep?<button className="g-primary" onClick={()=>s.setPanel(stepAction(nextStep.key))}>
        {zh?'下一步：':'Next step: '}{stepLabels[nextStep.key]}
      </button>:<button className="g-primary" onClick={()=>s.setPanel('sources')}>
        {zh?'開始問品牌文件':'Ask a brand document'}
      </button>}
      <section className="bos-doc-section">
        <h4>{zh?'上手指引':'Onboarding guide'}</h4>
        <ol className="bos-health-list">{data.steps.map(step=><li key={step.key} data-done={step.done}>
          <span>{step.done?'✓':'○'} {stepLabels[step.key]}</span>
          {!step.done&&<button className="g-link" onClick={()=>s.setPanel(stepAction(step.key))}>{zh?'處理':'Fix'}</button>}
        </li>)}</ol>
      </section>
      <section className="bos-doc-section">
        <h4>{zh?'知識健康':'Knowledge health'}</h4>
        <ul className="bos-doc-hits">
          <li><small>{zh?'文件':'Documents'}</small><p>{data.documents.total} {zh?'份':'files'} · {data.documents.revisioned} {zh?'個新版本':'updated versions'}</p></li>
          {data.documents.uncited.length>0&&<li><small>{zh?'未引用文件':'Never cited'}</small><p>{data.documents.uncited.join(' · ')}</p></li>}
          {data.documents.pendingSourceQuestions>0&&<li><small>{zh?'等待選檔':'Waiting for file selection'}</small><p>{data.documents.pendingSourceQuestions}</p></li>}
          {data.documents.conflicts>0&&<li><small>{zh?'來源差異':'Source conflicts'}</small><p>{data.documents.conflicts}</p></li>}
          {data.documents.dueReview.length>0&&<li><small>{zh?'文件需要覆核':'Documents due for review'}</small><p>{data.documents.dueReview.map(item=>`${item.name}${item.owner?' · '+item.owner:''} · ${item.reviewBy}`).join(' · ')}</p></li>}
          {data.documents.total===0&&<li><small>{zh?'文件':'Documents'}</small><p>{zh?'尚未加入品牌文件。':'No brand documents yet.'}</p></li>}
        </ul>
      </section>
      {data.documents.lifecycle && <section className="bos-doc-section" data-insights-lifecycle
        data-alerts={data.documents.lifecycle.counts.totalAlerts}>
        <h4>{zh?'知識生命週期及聲明防護':'Knowledge lifecycle & claim guardrails'}</h4>
        {data.documents.lifecycle.counts.totalAlerts?<ul className="bos-health-list">
          {data.documents.lifecycle.counts.staleDocuments+data.documents.lifecycle.counts.staleKnowledge>0&&
            <li data-done={false}><span>{zh?'覆核已過期':'Review overdue'} · {data.documents.lifecycle.counts.staleDocuments+data.documents.lifecycle.counts.staleKnowledge}</span>
              <small>{[...data.documents.lifecycle.staleDocuments.map(item=>item.name),...data.documents.lifecycle.staleKnowledge.map(item=>item.title)].slice(0,3).join(' · ')}</small></li>}
          {data.documents.lifecycle.counts.dueSoonDocuments+data.documents.lifecycle.counts.dueSoonKnowledge>0&&
            <li data-done={false}><span>{zh?'14 日內需覆核':'Review due within 14 days'} · {data.documents.lifecycle.counts.dueSoonDocuments+data.documents.lifecycle.counts.dueSoonKnowledge}</span></li>}
          {data.documents.lifecycle.counts.pendingReview>0&&<li data-done={false}>
            <span>{zh?'待審閱知識':'Knowledge awaiting review'} · {data.documents.lifecycle.counts.pendingReview}</span></li>}
          {data.documents.lifecycle.counts.sourceChanges>0&&<li data-done={false}>
            <span>{zh?'對話引用來源已更新':'Sources changed after chat citations'} · {data.documents.lifecycle.counts.sourceChanges}</span>
            <small>{data.documents.lifecycle.sourceChanges.slice(0,3).map(item=>item.docName).join(' · ')}</small></li>}
          {data.documents.lifecycle.counts.claimConflicts>0&&<li data-done={false}>
            <span>{zh?'聲明防護':'Claim guardrails'} · {data.documents.lifecycle.counts.claimConflicts}</span>
            <small>{data.documents.lifecycle.claimConflicts.slice(0,3).map(item=>item.term).join(' · ')}</small></li>}
          {data.documents.lifecycle.counts.numericConflicts>0&&<li data-done={false}>
            <span>{zh?'數值差異':'Numeric conflicts'} · {data.documents.lifecycle.counts.numericConflicts}</span>
            <small>{data.documents.lifecycle.numericConflicts.slice(0,2).map(item=>`${item.unit}: ${item.values.join(' / ')}`).join(' · ')}</small></li>}
        </ul>:<p className="g-muted">{zh?'未見生命週期、來源或聲明衝突提示。':'No lifecycle, source-change or claim conflicts detected.'}</p>}
        <div className="g-flex">
          <button type="button" className="g-link" onClick={()=>s.setPanel('sources')}>{zh?'核對知識來源':'Review knowledge'}</button>
          <button type="button" className="g-link" onClick={()=>s.setPanel('knowledgeReviews')}>{zh?'開啟審閱收件匣':'Open review inbox'}</button>
          <button type="button" className="g-link" onClick={()=>s.setPanel('profile')}>{zh?'核對品牌聲明':'Review brand claims'}</button>
        </div>
      </section>}
      <section className="bos-doc-section">
        <h4>{zh?'知識地圖':'Knowledge map'}</h4>
        <ul className="bos-health-list">{data.documents.recommendedRoles.map(role=>{
          const count=data.documents.roles[role]??0
          const uncited=data.documents.uncitedByRole[role]??0
          const label=knowledgeRoleLabels[role as KnowledgeRole]?.[lang]??role
          return <li key={role} data-done={count>0}>
            <span>{count>0?'✓':'○'} {label}</span>
            <small>{count?`${count} ${zh?'份文件':'files'}`+(uncited?` · ${uncited} ${zh?'未引用':'uncited'}`:''):(zh?'尚未有這類文件':'No document yet')}</small>
          </li>
        })}</ul>
        {data.documents.recommendedRoles.some(role=>!data.documents.roles[role])&&
          <button className="g-link" onClick={()=>s.setPanel('sources')}>{zh?'補充品牌知識':'Add brand knowledge'}</button>}
      </section>
      <section className="bos-doc-section">
        <h4>{zh?'知識待補清單':'Knowledge backlog'}</h4>
        {data.documents.knowledgeGaps.length?<ul className="bos-health-list">{data.documents.knowledgeGaps.map(item=>
          <li key={item.role} data-done={false}>
            <span>{knowledgeRoleLabels[item.role as KnowledgeRole]?.[lang]??item.role} · {item.count}</span>
            <small>{item.state==='missing_role'?(zh?'未有這類文件':'No document with this role'):
              item.state==='uncited_role'?(zh?'有文件但未被答案引用':'Document exists but is not cited yet'):
              (zh?'已有相關文件，但問題仍未有答案':'Related files exist, but the question is still unsupported')}</small>
          </li>)}</ul>:<p className="g-muted">{zh?'暫未有未有答案嘅問題。':'No unanswered document questions yet.'}</p>}
        {data.documents.knowledgeGaps.length>0&&<button className="g-link" onClick={()=>s.setPanel('sources')}>
          {zh?'整理品牌知識':'Review brand knowledge'}</button>}
      </section>
      <section className="bos-doc-section">
        <h4>{zh?'工作成效':'Workspace impact'}</h4>
        <div className="bos-metrics">
          {metric(zh?'對話':'Threads',data.metrics.threads)}
          {metric(zh?'草稿版本':'Draft versions',data.metrics.drafts)}
          {metric(zh?'已存名單':'Saved shortlists',data.metrics.shortlists)}
          {metric(zh?'已記錄外聯嘅商機':'Opportunities with outreach',data.metrics.outreachLogged)}
          {metric(zh?'有買家回應嘅商機':'Opportunities with a response',data.metrics.buyerReplies)}
          {metric(zh?'商機回應率':'Opportunity response rate',data.metrics.outreachLogged?data.metrics.replyRate+'%':'—')}
          {metric(zh?'會議紀錄':'Meetings captured',data.metrics.meetings)}
          {metric(zh?'來源引用':'Source citations',data.metrics.citations)}
          {metric(zh?'模擬外聯':'Simulated outreach',data.metrics.simulatedOutreach)}
          {metric(zh?'已連結模擬外聯嘅回覆':'Replies linked to simulation',data.metrics.attributedSimulationReplies)}
          {metric(zh?'商機':'Opportunities',data.metrics.opportunities)}
          {metric(zh?'已成交':'Won',data.metrics.won)}
        </div>
      </section>
      <section className="bos-doc-section">
        <h4>{zh?'試用記分卡':'Pilot scorecard'}</h4>
        <div className="bos-metrics">
          {metric(zh?'設定完成':'Setup complete',data.scorecard.setupCompletion+'%')}
          {metric(zh?'首次有依據答案':'First sourced value',data.scorecard.firstValueEvidence?(zh?'已達成':'Reached'):(zh?'未達成':'Not yet'))}
          {metric(zh?'可審閱草稿':'Drafts to review',data.scorecard.readyDrafts)}
          {metric(zh?'知識缺口':'Knowledge gaps',data.scorecard.knowledgeGaps)}
          {metric(zh?'模擬回覆率':'Simulated reply rate',data.scorecard.simulatedOutreach?data.scorecard.replyRate+'%':'—')}
          {metric(zh?'逾期覆核文件':'Overdue reviews',data.scorecard.overdueDocuments)}
        </div>
      </section>
      <section className="bos-doc-section">
        <h4>{zh?'成效學習':'Outcome learning'}</h4>
        {data.metrics.outcomeLearning.topics.filter(item=>item.eligible).length?<ul className="bos-health-list">
          {data.metrics.outcomeLearning.topics.filter(item=>item.eligible).map(item=><li key={item.topic} data-done={item.replies>0}>
            <span>{topicLabels[item.topic as keyof typeof topicLabels]?.[lang]??item.topic} · {item.replies}/{item.sample}</span>
            <small>{zh?`有回覆嘅商機 ${item.replies}／${item.sample} · ${item.replyRate}%`:`${item.replies} of ${item.sample} opportunities had a response · ${item.replyRate}%`}</small>
          </li>)}</ul>:<p className="g-muted">{zh?'每個主題需要至少 3 個已記錄外聯嘅商機，先顯示成效關聯。':'Each topic needs at least 3 opportunities with recorded outreach before showing associations.'}</p>}
        <small>{zh?'只顯示關聯，唔代表因果；樣本可能受買家同市場影響。':'Associations only, not causation. Results can reflect buyer and market mix.'}</small>
      </section>
      {effect&&<section className="bos-doc-section" data-knowledge-effectiveness
        data-association-only="true" data-evidence-basis={effect.evidenceBasis}>
        <h4>{zh?'已批准答案成效（只顯示關聯）':'Approved answer effectiveness (association only)'}</h4>
        <div className="bos-metrics" data-ke-summary>
          {metric(zh?'已批准答案':'Active answers',effect.coverage.activeAnswers)}
          {metric(zh?'有引用答案':'Cited answers',effect.coverage.citedAnswers)}
          {metric(zh?'未引用答案':'Unused answers',effect.coverage.unusedAnswers)}
          {metric(zh?'知識引用':'Knowledge citations',effect.coverage.totalCitations)}
          {metric(zh?'達樣本門檻':'Outcome-eligible answers',effect.coverage.outcomeEligibleAnswers)}
          {metric(zh?'有批准憑證':'Certified answers',effect.coverage.approvalCertifiedAnswers)}
          {metric(zh?'批准連結外聯':'Approval-linked outreach',effect.coverage.approvalLinkedOutreach)}
        </div>
        <p className="g-muted" data-ke-disclaimer>
          {zh?`引用次數只代表使用量。結果關聯只計算由不可變批准憑證列出呢個已批准答案、再記錄嘅模擬外聯，唔代表因果；至少需要 ${effect.minimumSample} 個批准連結商機同已批准外聯。`
            :`Citation counts are usage only. Outcome associations count only simulated outreach recorded from an immutable approval certificate that lists this approved answer, and still do not prove causation. Requires at least ${effect.minimumSample} approval-linked opportunities with approval-bound outreach.`}
        </p>
        <div data-ke-usage>
          <h5>{zh?'常用已批准答案':'Most-cited approved answers'}</h5>
          {effect.frequentlyCited.length?<ul className="bos-health-list">{effect.frequentlyCited.map(row=>
            <li key={row.knowledgeId} data-ke-answer={row.knowledgeId} data-outcome-eligible={row.outcomeEligible}>
              <span><b>{row.title}</b>{row.language?' · '+knowledgeLanguageLabel(row.language as Lang,lang):''}
                {' · '}{row.threadCount} {zh?'個對話':'threads'} · {row.citationCount} {zh?'次引用':'citations'}</span>
              <small>{row.outcomeEligible
                ?`${row.approvalCertificateCount} ${zh?'張批准憑證':'approval certs'} · ${row.linkedOpportunities} ${zh?'個連結商機':'linked opportunities'} · ${row.outreach} ${zh?'次批准外聯':'approval-bound outreach'} · ${row.responses} ${zh?'個回應':'responses'} · ${row.won} ${zh?'成交':'won'} · ${row.lost} ${zh?'流失':'lost'} · ${row.meetings} ${zh?'個會議紀錄':'meetings'}`
                :t(`結果關聯需要最少 3 個批准連結商機及 3 次批准外聯（目前 ${row.linkedOpportunities}／${row.outreach}；${row.approvalCertificateCount} 張批准憑證）。`,
                  `Outcome association hidden until 3 approval-linked opportunities and 3 approval-bound outreach (currently ${row.linkedOpportunities} / ${row.outreach}; ${row.approvalCertificateCount} approval certs).`)}</small>
            </li>)}</ul>:<p className="g-muted">{zh?'未有已批准答案被對話引用。':'No approved answers have been cited in chats yet.'}</p>}
        </div>
        <div data-ke-unused>
          <h5>{zh?'未引用已批准答案':'Approved answers not yet cited'}</h5>
          {effect.unused.length?<small>{effect.unused.map(item=>`${item.title}${item.language?' · '+knowledgeLanguageLabel(item.language as Lang,lang):''}`).join(' · ')}</small>
            :<p className="g-muted">{zh?'所有現行已批准答案都有被引用。':'Every current approved answer has been cited.'}</p>}
        </div>
        <div data-ke-unsupported>
          <h5>{zh?'未有答案嘅重複類別':'Recurring unanswered categories'}</h5>
          {effect.unansweredCategories.length?<ul className="bos-health-list">{effect.unansweredCategories.map(item=>
            <li key={`${item.kind}:${item.role}:${item.language??''}`} data-unanswered-category
              data-kind={item.kind} data-role={item.role} data-language={item.language??''} data-eligible={item.eligible}>
              <span>{knowledgeRoleLabels[item.role as KnowledgeRole]?.[lang]??item.role}{
                item.language?' · '+knowledgeLanguageLabel(item.language as Lang,lang):''} · {item.count} {zh?'次':'time(s)'}</span>
              <small>{item.kind==='language_unavailable'?(zh?'此語言未有已批准版本':'No approved answer in this language')
                :(zh?'未有已批准文件答案':'No approved document answer')} · {item.eligible?(zh?'重複出現':'recurring'):(zh?'需最少 2 次':'needs 2 mentions')}</small>
            </li>)}</ul>:<p className="g-muted">{zh?'暫未見無答案類別。':'No unanswered categories captured yet.'}</p>}
        </div>
        <div data-ke-reply-gaps>
          <h5>{zh?'買家回覆未覆蓋嘅主題':'Buyer reply themes without approved knowledge'}</h5>
          {effect.buyerReplyGaps.length?<ul className="bos-health-list">{effect.buyerReplyGaps.map(item=>
            <li key={item.signal} data-reply-gap={item.signal} data-eligible={item.eligible}>
              <span>{item.signal} · {item.count} {zh?'次':'reply signal(s)'}</span>
              <small>{zh?'建議知識類別':'Suggested knowledge role'} · {knowledgeRoleLabels[item.role as KnowledgeRole]?.[lang]??item.role}
                {item.eligible?'':' · '+t('需最少 2 次先作趨勢','needs 2 mentions for a trend')}</small>
            </li>)}</ul>:<p className="g-muted">{zh?'買家回覆訊號已有對應已批准知識類別。':'Buyer reply signals already map to approved knowledge roles.'}</p>}
        </div>
        <div data-ke-gaps>
          <h5>{zh?'知識缺口候選':'Candidate knowledge gaps'}</h5>
          {effect.knowledgeGaps.length?<ul className="bos-health-list">{effect.knowledgeGaps.map(item=>
            <li key={`${item.source}:${item.topic}`} data-knowledge-gap={item.source}>
              <span>{item.source==='buyer_reply_signal'?item.topic
                :(knowledgeRoleLabels[item.role as KnowledgeRole]?.[lang]??item.role)}
                {item.language?' · '+knowledgeLanguageLabel(item.language as Lang,lang):''} · {item.count}</span>
              <small>{item.source==='buyer_reply_signal'?(zh?'來自買家回覆訊號':'From buyer reply signals')
                :item.source==='language_unavailable'?(zh?'來自語言版本缺口':'From missing language variant')
                :(zh?'來自未有答案類別':'From unanswered categories')}{' · '}{
                knowledgeRoleLabels[item.role as KnowledgeRole]?.[lang]??item.role}</small>
            </li>)}</ul>:<p className="g-muted">{zh?'暫未見達到重複門檻嘅知識缺口。':'No knowledge gaps have reached the recurring threshold yet.'}</p>}
        </div>
        <div className="g-flex">
          <button type="button" className="g-link" onClick={()=>s.setPanel('sources')}>
            {zh?'管理已批准答案':'Review approved answers'}</button>
          <button type="button" className="g-link" onClick={()=>s.setPanel('knowledgeReviews')}>
            {zh?'開啟審閱收件匣':'Open review inbox'}</button>
        </div>
      </section>}
      {data.learningProposals && data.learningProposals.length > 0 && <section className="bos-doc-section"
        data-learning-proposals={data.learningProposals.length}>
        <h4>{zh?'學習建議':'Learning proposals'}</h4>
        <ul className="bos-health-list">{data.learningProposals.slice(0,6).map(proposal =>
          <li key={proposal.key} data-learning-proposal-summary={proposal.evidence.source}>
            <span>{learningProposalTitle(proposal, lang)}</span>
            <small>{learningEvidenceSummary(proposal, lang)}</small>
          </li>)}</ul>
        <button type="button" className="g-link" onClick={()=>s.setPanel('knowledgeReviews')}>
          {zh?'喺審閱收件匣處理':'Review in inbox'}
        </button>
      </section>}
      {data.playbookImpact && <section className="bos-doc-section" aria-label={zh?'Playbook 版本成效':'Playbook version impact'}>
        <h4>{zh?'Playbook 版本成效':'Playbook version impact'}</h4>
        {data.playbookImpact.versions.length ? <ul className="bos-health-list">
          {data.playbookImpact.versions.map(item => {
            const label = item.version === null ? (zh?'內建流程':'Built-in playbook')
              : `v${item.version}${item.name ? ' · ' + item.name : ''}`
            return <li key={item.version === null ? 'builtin' : item.version} data-impact-version={item.version === null ? 'builtin' : item.version}
              data-done={item.eligible}>
              <span>{label}{item.active ? (zh?' · 使用中':' · Active') : ''}</span>
              <small>{zh
                ? `${item.opportunities} 個商機 · ${item.outreach} 次外聯 · ${item.responses} 個回覆`
                  + (item.eligible ? ` · 回覆率 ${item.replyRate}%` : ' · 至少需要 3 個商機及 3 次外聯')
                : `${item.opportunities} opportunities · ${item.outreach} outreach · ${item.responses} responses`
                  + (item.eligible ? ` · ${item.replyRate}% response` : ' · needs 3 opportunities with outreach')}
              </small>
            </li>
          })}
        </ul> : <p className="g-muted">{zh?'未有足夠商機比較 Playbook 版本。':'No opportunities to compare playbook versions yet.'}</p>}
        <small>{zh?'只顯示關聯，唔代表因果；版本成效可能受買家同市場組合影響。'
          : 'Associations only, not causation; version results may reflect buyer and market mix.'}</small>
      </section>}
      {learning && <section className="bos-doc-section" aria-label={zh?'階段及步驟成效':'Stage and step outcomes'} data-learning-section>
        <h4>{zh?'階段及步驟成效':'Reply outcomes by stage and step'}</h4>
        <div className="bos-doc-hits">
          <div><small>{zh?'按銷售階段':'By sales stage'}</small>
            {(learning.stages??[]).filter(item=>item.outreach>0).length
              ? <ul className="bos-health-list">{learning.stages.filter(item=>item.outreach>0).map(item=>
                <li key={item.stage} data-learning-stage={item.stage} data-done={item.eligible}>
                  <span>{stageName(item.stage)} · {item.responses}/{item.outreach} ({item.replyRate}%)</span>
                  <small>{item.eligible?(zh?`${item.responses} 個回應／${item.outreach} 次外聯`:`${item.responses} responses / ${item.outreach} outreach`):(zh?'至少需要 3 次外聯':'needs 3 outreach')}</small>
                </li>)}</ul>
              : <p className="g-muted">{zh?'未有外聯紀錄。':'No outreach records yet.'}</p>}
          </div>
          <div><small>{zh?'按跟進步驟':'By sequence step'}</small>
            {(learning.touches??[]).filter(item=>item.outreach>0).length
              ? <ul className="bos-health-list">{learning.touches.filter(item=>item.outreach>0).map(item=>
                <li key={item.touch} data-learning-touch={item.touch} data-done={item.eligible}>
                  <span>{zh?`第 ${item.touch} 步`:`Step ${item.touch}`} · {item.responses}/{item.outreach} ({item.replyRate}%)</span>
                  <small>{item.eligible?(zh?`${item.responses} 個回應／${item.outreach} 次外聯`:`${item.responses} responses / ${item.outreach} outreach`):(zh?'至少需要 3 次外聯':'needs 3 outreach')}</small>
                </li>)}</ul>
              : <p className="g-muted">{zh?'未有步驟外聯紀錄。':'No step outreach records yet.'}</p>}
          </div>
        </div>
        <details>
          <summary>{zh?'各版本步驟成效':'Step performance by pinned playbook version'}</summary>
          {(learning.versions??[]).filter(item=>item.touches.some(touch=>touch.eligible)).length
            ? learning.versions.filter(item=>item.touches.some(touch=>touch.eligible)).map(item=>
              <p key={item.version===null?'builtin':item.version} data-learning-version={item.version??''}>
                <b>{item.version===null?(zh?'內建流程':'Built-in'):`v${item.version}`}</b>{' · '}
                {item.touches.filter(touch=>touch.eligible).map(touch=>
                  `${zh?`第 ${touch.touch} 步`:`Step ${touch.touch}`}: ${touch.responses}/${touch.outreach} (${touch.replyRate}%)`).join(' · ')}
              </p>)
            : <p className="g-muted">{zh?'每個版本每個步驟需要至少 3 次外聯，先顯示步驟成效。'
              : 'Each pinned version needs at least 3 outreach records per step before step performance appears.'}</p>}
        </details>
      </section>}
      {learning && <section className="bos-doc-section" aria-label={zh?'成交及流失原因':'Win/loss reasons'} data-learning-reasons>
        <h4>{zh?'成交及流失原因':'Win / loss reasons'}</h4>
        {(learning.reasons??[]).length?<ul className="bos-health-list">{learning.reasons.map(item=>
          <li key={item.reason} data-learning-reason={item.reason} data-done={item.eligible}>
            <span>{reasonName(item.reason)} · {item.total} {zh?'個結果':'outcomes'}</span>
            <small>{zh?`成交 ${item.won} · 流失 ${item.lost} · 回覆 ${item.replied}`:`won ${item.won} · lost ${item.lost} · replied ${item.replied}`} · {item.eligible?(zh?'樣本足夠':'sample met'):(zh?'至少需要 3 個結果':'needs 3 outcomes')}</small>
          </li>)}</ul>:<p className="g-muted">{zh?'尚未記錄成交／流失原因。':'No win/loss reasons recorded yet.'}</p>}
      </section>}
      {learning && <section className="bos-doc-section" aria-label={zh?'Playbook 改善建議':'Playbook recommendations'} data-learning-recommendations>
        <h4>{zh?'Playbook 改善建議':'Playbook recommendations'}</h4>
        {learning.blockedBySample?<p className="g-muted">{zh?'需要至少 3 個樣本先顯示建議。':'At least 3 samples are needed before suggestions appear.'}</p>
          :<ul className="bos-health-list">{learning.recommendations.map((item,index)=>
            <li key={`${item.kind}:${item.key}:${item.direction}:${index}`} data-learning-kind={item.kind} data-learning-direction={item.direction}>
              <span>{recText(item)}</span><small>{item.sample} {zh?'個樣本':'samples'}</small>
            </li>)}</ul>}
        <button type="button" className="g-link" onClick={()=>s.setPanel('profile')}>
          {zh?'開啟 Playbook Studio 檢視草稿':'Open Playbook Studio to review the draft'}
        </button>
        <small>{zh?'只作建議，唔會自動改 Playbook；任何改動仍需擁有人審閱及發佈。'
          : 'Advisory only; the playbook is not changed automatically. An owner must review and publish any revision.'}</small>
      </section>}
    </>}
  </>
}

function WorkContents({s}:{s:Studio}){
  const {thread,room,t,brand,evidence,lang,source,panel,setPanel}=s
  const draft=thread.working
  const buyer=draft?(s.active?.id===draft.buyerId?s.active:s.all.find(b=>b.id===draft.buyerId)):undefined
  const candidate=draft&&thread.plan?.assistant?.emails.find(e=>e.buyerId===draft.buyerId&&e.kind===draft.kind&&
    (!e.translationOf||(e.translationOf===draft.id&&draft.brief.language!==thread.brief.language)))
  const translationSource=candidate?.translationOf
    ?Object.values(thread.pending??{}).find(item=>item.id===candidate.translationOf)
    :undefined
  switch(panel){
    case 'onboarding':return <BrandOnboarding s={s}/>
    case 'pilot':return <PilotDashboard s={s}/>
    case 'pilotSession':return <PilotSessionPanel key={s.pilotLogScope} s={s}/>
    case 'search':return <RecallPanel s={s}/>
    case 'knowledgeReviews':return <KnowledgeReviewInbox s={s}/>
    case 'knowledgeReuse':return <KnowledgeReusePanel s={s}/>
    case 'brands':return <>
      <BrandSwitcher s={s}/>
      {!s.isTemp&&<button className="g-link" onClick={()=>setPanel('profile')}>{t('管理或建立品牌','Manage or create a brand')}<ChevronRight size={15}/></button>}
    </>
    case 'memory':
    case 'profile':return s.isTemp?<><h3>{brand.name}</h3><p>{[brand.product,brand.market,brand.positioning,brand.criteria].filter(Boolean).join(' · ')}</p>
      <p>{t('無痕對話唔會讀取或儲存記憶。','Memory is disabled for temporary chats.')}</p>
      <button className="g-btn" onClick={s.privacy}>{t('結束無痕對話','End temporary chat')}</button></>:
      <><BrandPortfolioStudio s={s}/><BuyerMemories s={s}/><BrandSettings key={brand.id} lang={lang} brand={brand} memories={room.memories} enabled={room.enabled}
        personal={s.personal} onPersonal={s.setPersonal} pilot={!!s.pilot}
        documents={room.documents??[]} onOpenDocuments={()=>setPanel('sources')}
        models={s.models??[]} spendingDisabled={Boolean(s.workspaceId)} teamRole={s.workspaceId?s.workspaceRole:undefined}
        playbookHistory={room.playbookHistory??[]} canWrite={s.canWrite} actorId={s.actorId} onSavePlaybook={s.editPlaybook}
        playbookProposal={room.playbookProposal} playbookLibrary={s.archive.playbookLibrary??[]}
        playbookSeed={s.playbookSeed} playbookImpact={playbookImpact(room)} learning={outcomeLearning(room)} migration={migrationPreview(room,lang)}
        onSubmitProposal={s.submitPlaybookProposal} onApproveProposal={s.approvePlaybookProposal}
        onRejectProposal={s.rejectPlaybookProposal} onWithdrawProposal={s.withdrawPlaybookProposal}
        onMigrateDeals={s.migratePlaybookDeals} onSaveTemplate={s.savePlaybookTemplate}
        onDeleteTemplate={s.deletePlaybookTemplate} onImportTemplates={s.importPlaybookTemplates}
        onCreateBrandFromTemplate={s.createBrandFromTemplate}
        onOpenBuyers={()=>setPanel(s.canWrite?'add':'buyers')} onOpenReply={()=>setPanel('buyerReply')}
        onSave={s.editBrand} onMemories={s.setMemories} onEnabled={s.enable} onCreate={s.createBrand}/>
      <button className="g-link" onClick={()=>s.suggest(t('以後先睇批發商','Remember to look at wholesalers first'))}>
        {t('試吓用對話記住偏好','Try a memory request in chat')}<ChevronRight size={15}/></button></>
    case 'sources':return <BrandDocuments s={s}/>
    case 'team':return <WorkspacePanel s={s}/>
    case 'collaboration':return <ThreadReviewPanel key={`${s.workspaceId}-${thread.id}`} s={s}/>
    case 'insights':return <InsightsPanel s={s}/>
    case 'reviews':return <ActionInbox s={s}/>
    case 'passage':return s.passageCitation?<>
      <h3>[1] {s.passageCitation.docName}</h3>
      <p className="g-muted">v{s.passageCitation.docVersion??1} · {[s.passageCitation.heading,s.passageCitation.chunkId,s.passageCitation.sourceType.toUpperCase()].filter(Boolean).join(' · ')}</p>
      {(()=>{const citation=s.passageCitation!
        const current=currentSources(s.room).get(citation.docId)
        const retired=Boolean(citation.docId.startsWith('knowledge:')&&s.room.knowledgeEntries?.some(entry=>
          Boolean(entry.retiredAt)&&`knowledge:${entry.id}`===citation.docId))
        return current&&current.version!==(citation.docVersion??1)
          ?<p className="g-inform" role="status" data-citation-status="updated">{t(`目前來源係 v${current.version}，請再問一次以使用新版本。`,`The current source is v${current.version}. Ask again to use the updated version.`)}</p>
          :!current?<p className="g-inform" role="status" data-citation-status={retired?'retired':'missing'}>
            {retired?t('呢個答案已停用，以下保留當時引用嘅歷史節錄。','This answer is retired; the historical excerpt cited at the time is shown below.')
              :t('呢個品牌已經無法使用此來源，以下保留歷史引用。','This source is no longer available for this brand; the historical citation is shown below.')}
          </p>:null})()}
      {s.passageCitation.contextBefore&&<p className="bos-passage-context">{s.passageCitation.contextBefore}</p>}
      {(()=>{const evidence=inspectEvidence(s.passageCitation!.excerpt,s.passageCitation!)
        const notice=evidenceNotice(lang)
        return <>
          <p className="bos-evidence-label"><BookOpen size={14}/>{notice.quoted}</p>
          <blockquote className="bos-passage-match" data-instruction-like={evidence.instructionLike}><mark>{s.passageCitation!.excerpt}</mark></blockquote>
          {evidence.instructionLike&&<div className="bos-evidence-warning" role="status" data-instruction-warning>
            <strong>{notice.warning}</strong><small>{notice.detail}</small>
          </div>}
        </>
      })()}
      {s.passageCitation.contextAfter&&<p className="bos-passage-context">{s.passageCitation.contextAfter}</p>}
      <p className="g-muted">{s.passageCitation.docId.startsWith('knowledge:')
        ?(s.room.knowledgeEntries?.some(entry=>Boolean(entry.retiredAt)&&
          `knowledge:${entry.id}`===s.passageCitation!.docId)
          ?t('呢段係已停用答案嘅歷史引用。','This historical excerpt is from a retired answer.')
          :t('引用自品牌嘅已批准答案庫。','From the brand’s approved answer library.'))
        :t('引用自已選品牌文件，唔代表買家已確認需求。','This passage comes from a selected brand document. Buyer demand is unconfirmed.')}</p>
      {s.passageCitation.url&&/^https:\/\//i.test(s.passageCitation.url)&&<a className="g-link" href={s.passageCitation.url} target="_blank" rel="noreferrer">{t('開啟原文','Open source')}<ArrowUpRight size={15}/></a>}
      <button className="g-btn" onClick={()=>setPanel('sources')}>{t('管理文件','Manage files')}</button>
    </>:source&&<>
      <h3>[1] {source.name}</h3>
      <p className="g-muted">{t('本機副本','Local copy')} · {source.date}</p>
      <blockquote>{source.excerpt}</blockquote>
      <p className="g-muted">{t('呢份文件唔代表買家已確認需求。','This document does not establish buyer demand.')}</p>
      <button className="g-btn" onClick={()=>setPanel('sources')}>{t('管理資料來源','Manage sources')}</button>
    </>
    case 'brief':return <BriefForm key={thread.brief.revision} s={s}/>
    case 'buyers':return <Register s={s}/>
    case 'add':return <AddBuyer s={s}/>
    case 'buyerReply':return <IncomingMessage s={s}/>
    case 'today':return <FollowupCockpit s={s}/>
    case 'mailbox':return <MailboxCompanion s={s}/>
    case 'evidence':return evidence&&<>
      <h2>{evidence.name}</h2>
      <p className="g-muted">{evidence.region[lang]} · {channelLabel(evidence.channel,s.brand,lang)}</p>
      <h3>{t('觀察紀錄','Observation')} · {evidence.date}</h3>
      <blockquote>{evidence.signal[lang]}</blockquote>
      <p>{evidence.url?t('買家研究名單','Candidate register')+' · '+evidence.id:t('用戶填寫，未經核實','User supplied, unverified')}</p>
      {evidence.url&&/^https:\/\//i.test(evidence.url)&&<a className="g-link" href={evidence.url} target="_blank" rel="noreferrer">{t('原始網頁','Visit original page')}<ArrowUpRight size={15}/></a>}
      <h3>{t('要再確認','Still to check')}</h3><p>{evidence.question[lang]}</p>
      <div className="g-flex">
        {buyer?.id===evidence.id?<button className="g-btn" onClick={()=>thread.stage==='draft'?setPanel('editor'):s.resumeDraft()}><ArrowLeft size={15}/>{t('返回草稿','Return to draft')}</button>:
          <button className="g-primary" onClick={()=>s.pick(evidence)}>{t('起草開發信','Draft email')}</button>}
        <button className="g-btn" onClick={()=>s.pick(evidence,'meeting')}>{t('準備會議','Prepare a meeting')}</button>
      </div>
    </>
    case 'editor':return draft&&buyer?<>{s.canWrite&&Object.entries(thread.pending??{}).map(([key,edit])=>{
      if(!canResumeDraft(room,thread,key))return null
      const other=s.all.find(item=>item.id===edit.buyerId)
      if(!other)return null
      const earlier=key.startsWith('edit:')
      const prepared=thread.plan?.assistant?.emails
      if(!earlier&&prepared&&prepared.length>1&&prepared.some(e=>e.buyerId===other.id&&e.kind===edit.kind))return null
      const label=earlier?t('繼續之前嘅修改','Resume earlier edits'):t('繼續草稿','Resume draft')
      const kind=edit.kind==='followup'?t('跟進信','Follow-up'):edit.kind==='objection'?t('回應','Reply'):t('開發信','Intro')
      return <button key={key} type="button" className="g-recover" disabled={s.planning} onClick={()=>s.resumeEdit(key)}>
        <ArrowLeft size={15}/>
        <span><b>{label} · {other.name} · {kind} · {edit.brief.concise?t('精簡','Short'):t('一般','Standard')}</b>
        <small>{edit.subject}</small></span>
      </button>
    })}
      <DraftEditor lang={lang} key={draft.id} buyer={buyer} draft={draft} brand={brand}
      approved={s.brand}
      candidate={candidate} translationSource={translationSource}
      pilot={s.pilot} stale={!!s.pilot&&(buyer.eligibility!=='accepted'||buyer.version!==draft.buyerVersion||!!draft.sourceVersion&&draft.sourceVersion!==source?.version)}
      brief={thread.brief} versions={room.drafts.filter(d=>d.buyerId===buyer.id)} temporary={s.isTemp}
      threadId={thread.id} approvalRequired={Boolean(s.workspaceId)} onReview={()=>s.setPanel('collaboration')}
      onChange={d=>s.update(updateWorkingDraft(thread,d))} onSave={s.storeDraft} onEvidence={()=>s.showEvidence(buyer.id)}/></>:null
    case 'drafts':return <>
      <h3>{t('買家名單','Shortlists')}</h3>
      {room.saved.map(item=><button className="g-result" key={item.threadId} onClick={()=>s.openList(item)}><FileText size={16}/>
        <span>{item.ids.map(id=>s.all.find(b=>b.id===id)?.name).join(' · ')}</span><ChevronRight size={16}/></button>)}
      {!room.saved.length&&<p className="g-muted">{t('未有已儲存嘅名單。','No saved shortlists.')}</p>}
      <h3>{t('電郵草稿','Email drafts')}</h3>
      {room.drafts.map(d=><button key={d.id} className="g-result" onClick={()=>s.openDraft(d)}><Mail size={16}/>
        <span><b>{s.all.find(b=>b.id===d.buyerId)?.name} · v{d.version}</b><small>{d.subject}</small></span><ChevronRight size={16}/></button>)}
      {!room.drafts.length&&<p className="g-muted">{t('未有草稿。','No saved drafts.')}</p>}
    </>
    case 'about':return <>
      <h2>BuyerOS Studio</h2>
      {s.liveAvailable&&<p>{t('選用 MiMo 時，你輸入嘅要求、待辦工作同相關寫作選項會經 OpenCode Go 處理。要求翻譯時，亦會傳送目前跟進信中手動修改嘅主旨或段落。只限測試資料。無痕對話只用本機規則。',
        'MiMo uses your instruction, pending tasks and relevant writing choices through OpenCode Go. A translation request also includes the edited subject or paragraphs from your active follow-up. Use sample data only. Temporary chats stay local.')}</p>}
      {s.pilot&&!s.liveAvailable&&<p>{t('AI 模擬會喺本機驗證多步要求同回覆，無連接 OpenCode Go 或 MiMo。按訊息框嘅「AI 模擬」可轉用本機規則。',
        'Simulation validates local planner and writing responses. No request goes to OpenCode Go or MiMo. Select Simulation in the composer to try local rules instead.')}</p>}
      {s.pilot&&<p className="g-inform">{t('呢個獨立試用環境會將私人工作同確認咗嘅偏好同步到你嘅測試帳戶。買家審核狀態為模擬資料。','Private work and confirmed preferences sync to your isolated test account. Buyer approvals are simulated.')}</p>}
      {!s.liveAvailable&&<p>{t('呢個預覽用本機規則理解要求，配合已儲存資料同電郵範本。唔會呼叫 AI、進行網上研究、扣款或寄出電郵。',
        'This review uses local rules, saved records and email templates. AI calls, online research, charges and delivery are off.')}</p>}
      {!s.pilot&&<p>{t('品牌、記憶、對話同草稿只儲存喺呢個瀏覽器。同一個瀏覽器設定檔嘅其他使用者都可以讀到。請用測試資料。',
        'Brands, memory, chats and drafts stay in this browser. Anyone using the same browser profile can read them. Please use test data.')}</p>}
      {s.tenantClean?<p>{t('你嘅品牌同文件只會用喺呢個工作區。示範沙盒使用虛構資料，唔會混入你嘅品牌。',
        'Your brands and documents stay in this workspace. The demo sandbox uses sample data and never mixes into your brands.')}</p>:<>
        <p>{t('買家資料來自 2026 年 9 月 18 日嘅研究名單，未經重新核實。TC-01 係 QA 文件節錄。',
          'The candidate register is dated 18 September 2026 and has not been reverified. TC-01 uses a QA excerpt.')}</p>
        <a className="g-link" href="https://unsplash.com/photos/pmivipxAlZU" target="_blank" rel="noreferrer">Jamie Trinh · Unsplash <ArrowUpRight size={15}/></a>
      </>}
    </>
  }
}

// Only the small-screen navigation is modal. Work stays inside the transcript.
export function MobileMenu({s,user}:{s:Studio;user:string}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const dialog=ref.current
    if(!dialog)return
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog className="g-panel" ref={ref} aria-labelledby="g-menu-title" onCancel={s.close}
    onClick={e=>{if(e.target===ref.current)s.close()}}>
    <div className="g-panel-inner">
      <header><h2 id="g-menu-title">{s.t('選單','Menu')}</h2>
        <button className="g-icon" aria-label={s.t('關閉','Close')} onClick={s.close}><X/></button></header>
      <Rail s={s} user={user}/>
    </div>
  </dialog>
}

export function InlineWork({s}:{s:Studio}){
  const {t,panel,work}=s
  if(!panel||panel==='menu')return null
  const label:Record<Panel,string>={
    onboarding:t('品牌起步','Brand setup'),
    pilot:t('試用總覽','Pilot overview'),
    pilotSession:t('試用任務','Pilot session'),
    search:t('搜尋工作區','Search workspace'),
    knowledgeReviews:t('知識審閱收件匣','Knowledge review inbox'),
    knowledgeReuse:t('重用品牌知識','Reuse brand knowledge'),
    buyerReply:t('分析買家回覆','Analyze buyer reply'),
    today:t('跟進工作台','Follow-up cockpit'),
    mailbox:t('Gmail 收件箱','Gmail inbox'),
    menu:t('選單','Menu'),brands:t('切換品牌','Switch brand'),profile:t('設定 · 我的品牌','Settings · My brand'),
    memory:t('設定 · 我的品牌','Settings · My brand'),sources:t('資料來源','Sources'),passage:t('文件原文','Source passage'),
    team:t('團隊與工作區','Team & workspace'),
    collaboration:t('審閱與留言','Review & comments'),insights:t('品牌健康','Brand health'),
    reviews:t('工作收件匣','Action inbox'),
    brief:t('修改要求','Edit brief'),buyers:t('買家名單','Buyers'),evidence:t('買家依據','Buyer evidence'),
    editor:t('電郵草稿','Email draft'),drafts:t('已儲存','Saved work'),add:t('新增買家','Add a buyer'),about:t('關於預覽','About this preview'),
  }

  const Icon=panel==='pilot'?Activity:panel==='pilotSession'?ListChecks:panel==='search'?Search:panel==='knowledgeReviews'||panel==='knowledgeReuse'?BookOpen:panel==='editor'?Mail:panel==='brief'?Pencil:panel==='buyers'||panel==='add'?Users:
    panel==='evidence'||panel==='passage'?BookOpen:panel==='sources'||panel==='drafts'?Files:
    panel==='mailbox'?Mail:panel==='today'?CalendarDays:panel==='team'?Building2:
      panel==='collaboration'?MessageSquare:panel==='reviews'?Bell:panel==='insights'?BarChart3:
      panel==='brands'?BriefcaseBusiness:Settings2
  const dismiss=t('關閉','Close')
  return <section ref={work} className="g-inline-work" data-work={panel} aria-labelledby="g-work-title"
      tabIndex={-1} onKeyDown={e=>{
        if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();s.close()}
      }}>
    <header>
      <Icon size={17} aria-hidden/><h2 id="g-work-title">{label[panel]}</h2>
      {panel==='editor'&&<small>{t('未寄出','Unsent')}</small>}
      <button className="g-icon" aria-label={dismiss} title={dismiss} onClick={s.close}><X size={16}/></button>
    </header>
    <div className="g-pane" key={panel}><WorkContents s={s}/></div>
  </section>
}
