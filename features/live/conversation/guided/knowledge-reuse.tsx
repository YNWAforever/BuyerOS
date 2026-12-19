'use client'

import {useState} from 'react'
import {ArrowRight,Check,Search,ShieldAlert} from 'lucide-react'
import type {KnowledgeDownstreamCopy,KnowledgeDriftCode,KnowledgeImpact} from '../../../studio-pilot/contracts'
import type {KnowledgeEntry,Lang} from './model'
import type {Studio} from './use-studio'
import {knowledgeLanguageLabel,knowledgeRoleLabels} from './knowledge'
import {
  knowledgeReuseConflicts,renewalDate,type KnowledgeReuseConflict,
} from './knowledge-lifecycle'
import {knowledgeReuseDrift,rankKnowledgeSuccessors} from './knowledge-reuse-model'
import {singaporeDate} from './followup'
import './knowledge-reuse.css'

type Selected={brandId:string;knowledgeId:string;kind:'source'|'target'}

const statusLabels:Record<KnowledgeEntry['status'],{en:string;zh:string}>={
  draft:{en:'Draft',zh:'草稿'},in_review:{en:'In review',zh:'待審閱'},
  approved:{en:'Approved',zh:'已批准'},expired:{en:'Expired',zh:'已過期'},
}
const conflictLabels:Record<KnowledgeReuseConflict['code'],{en:string;zh:string}>={
  banned_phrase:{en:'Banned phrase',zh:'禁用字眼'},
  unconfirmed_claim:{en:'Unconfirmed claim',zh:'未確認聲明'},
  excluded_topic:{en:'Matches an exclusion',zh:'命中排除範圍'},
}
const driftLabels:Record<KnowledgeDriftCode,{en:string;zh:string}>={
  current:{en:'Current',zh:'目前'},
  source_updated:{en:'Update available',zh:'有更新'},
  source_pending:{en:'Source revision pending',zh:'來源修訂待批'},
  source_retired:{en:'Source retired',zh:'來源已停用'},
  source_changed:{en:'Source changed',zh:'來源已變'},
  target_retired:{en:'Target retired',zh:'目標副本已停用'},
}
const roleLabel=(role:KnowledgeEntry['role'],lang:'en'|'zh')=>knowledgeRoleLabels[role]?.[lang]??role

function entryStatus(entry:KnowledgeEntry,lang:'en'|'zh'){
  return entry.retiredAt&&entry.status==='expired'
    ?(entry.supersededByKnowledgeId?{en:'Retired / superseded',zh:'已停用／取代'}
      :{en:'Retired',zh:'已停用'})[lang]
    :statusLabels[entry.status][lang]
}
function shortBody(text:string,limit=190){
  const clean=text.replace(/\s+/g,' ').trim()
  return clean.length<=limit?clean:clean.slice(0,limit-1)+'…'
}

export function KnowledgeReusePanel({s}:{s:Studio}){
  const {t,lang}=s
  const today=singaporeDate()
  const [query,setQuery]=useState('')
  const [selected,setSelected]=useState<Selected>()
  const [impacts,setImpacts]=useState<Record<string,KnowledgeImpact>>({})
  const [loadingKey,setLoadingKey]=useState('')
  const [error,setError]=useState('')
  const [conflictAck,setConflictAck]=useState<Record<string,boolean>>({})
  const [retireAck,setRetireAck]=useState<Record<string,boolean>>({})
  const [successor,setSuccessor]=useState<Record<string,string>>({})
  const [message,setMessage]=useState('')
  const canEdit=Boolean(s.canWrite&&!s.isTemp&&s.room.enabled)
  const syncing=Boolean(s.pilot&&s.pilot.status!=='saved')
  const currentEntries=s.room.knowledgeEntries??[]
  const sourceRooms=s.archive.rooms.filter(room=>room.brand.id!==s.brand.id)
  const keyOf=(brandId:string,knowledgeId:string)=>`${brandId}:${knowledgeId}`
  const impactFor=(brandId:string,knowledgeId:string)=>impacts[keyOf(brandId,knowledgeId)]
  const isOpen=(kind:'source'|'target',brandId:string,knowledgeId:string)=>
    selected?.kind===kind&&selected.brandId===brandId&&selected.knowledgeId===knowledgeId

  const candidates=sourceRooms.flatMap(room=>(room.knowledgeEntries??[])
    .filter(entry=>entry.status==='approved'&&(!entry.reviewBy||entry.reviewBy>=today))
    .map(entry=>({
      room,entry,conflicts:knowledgeReuseConflicts(entry.title,entry.body,s.brand),
      copies:currentEntries.filter(copy=>copy.sourceBrandId===room.brand.id
        &&copy.sourceKnowledgeId===entry.id).sort((a,b)=>b.version-a.version),
    })))
    .filter(item=>{
      const needle=query.trim().toLowerCase()
      return !needle||`${item.room.brand.name} ${item.entry.title} ${item.entry.body}`.toLowerCase().includes(needle)
    })
    .sort((left,right)=>left.room.brand.name.localeCompare(right.room.brand.name)
      ||left.entry.title.localeCompare(right.entry.title))

  const managed=currentEntries.filter(entry=>entry.sourceKnowledgeId||entry.status==='approved'||entry.retiredAt)
  const sourceEntryFor=(entry:KnowledgeEntry)=>entry.sourceBrandId
    ?s.archive.rooms.find(room=>room.brand.id===entry.sourceBrandId)?.knowledgeEntries?.find(item=>item.id===entry.sourceKnowledgeId)
    :undefined
  const sourceBrandFor=(entry:KnowledgeEntry)=>entry.sourceBrandId
    ?s.archive.rooms.find(room=>room.brand.id===entry.sourceBrandId)?.brand.name??entry.sourceBrandName
    :entry.sourceBrandName

  async function loadImpact(brandId:string,knowledgeId:string){
    const key=keyOf(brandId,knowledgeId)
    if(impacts[key]||loadingKey===key)return
    setLoadingKey(key);setError('')
    try{
      if(!s.pilot?.knowledgeImpact)throw Error('impact_unavailable')
      const result=await s.pilot.knowledgeImpact(brandId,knowledgeId)
      setImpacts(current=>({...current,[key]:result}))
    }catch{setError(t('未能載入影響範圍，請重新連線。','Could not load impact. Check the connection and try again.'))}
    finally{setLoadingKey('')}
  }
  function toggle(kind:'source'|'target',brandId:string,knowledgeId:string){
    if(isOpen(kind,brandId,knowledgeId)){setSelected(undefined);return}
    setSelected({brandId,knowledgeId,kind})
    setMessage('')
    void loadImpact(brandId,knowledgeId)
  }
  function promote(sourceBrandId:string,source:KnowledgeEntry){
    if(!canEdit||syncing)return
    const id=s.promoteKnowledgeEntry(sourceBrandId,source.id)
    if(id){
      setMessage(t('已建立待審閱匯入草稿，未批准前唔會用嚟回答。','Imported draft created. It will not answer questions before target-brand approval.'))
      setRetireAck({})
      const sourceKey=keyOf(sourceBrandId,source.id)
      setImpacts(current=>{
        const previous=current[sourceKey]
        if(!previous)return current
        const draftCopy:KnowledgeDownstreamCopy={
          brandId:s.brand.id,brandName:s.brand.name,knowledgeId:id,title:source.title,
          status:'draft',version:1,sourceBrandName:s.brand.name,
          sourceKnowledgeVersion:source.version,drift:'current',
          citations:{threads:[],threadCount:0,approvalCertificates:[],certificateCount:0,
            legacyCertificateCount:0},
          alreadyStale:0,willBecomeStale:0,
        }
        const downstreamCopies=[...(previous.downstream?.copies??[])
          .filter(copy=>copy.knowledgeId!==id),draftCopy]
        return {...current,[sourceKey]:{
          ...previous,
          reuseCopies:[...previous.reuseCopies.filter(copy=>copy.knowledgeId!==id),{
            brandId:s.brand.id,brandName:s.brand.name,knowledgeId:id,title:source.title,
            status:'draft',version:1,sourceKnowledgeVersion:source.version,drift:'current',
            citationCount:0,certificateCount:0,
          }],
          ...(previous.downstream?{downstream:{
            ...previous.downstream,
            brandCount:new Set(downstreamCopies.map(copy=>copy.brandId)).size,
            copyCount:downstreamCopies.length,copies:downstreamCopies,
          }}:{}),
        }}
      })
    }
  }
  function retire(entry:KnowledgeEntry){
    if(!canEdit||syncing||!retireAck[entry.id])return
    const replacement=successor[entry.id]||undefined
    if(s.retireKnowledgeEntry(entry.id,replacement)){
      const key=keyOf(s.brand.id,entry.id)
      const sourceKey=entry.sourceBrandId&&entry.sourceKnowledgeId
        ?keyOf(entry.sourceBrandId,entry.sourceKnowledgeId):''
      setImpacts(current=>{
        const next={...current}
        const previous=current[key]
        if(previous)next[key]={
          ...previous,status:'expired',
          alreadyStale:previous.alreadyStale+previous.willBecomeStale,willBecomeStale:0,
          citations:{...previous.citations,threads:previous.citations.threads.map(item=>({...item,stale:true}))},
        }
        if(sourceKey&&current[sourceKey])next[sourceKey]={
          ...current[sourceKey],
          reuseCopies:current[sourceKey].reuseCopies.map(copy=>copy.knowledgeId===entry.id
            ?{...copy,status:'expired',version:entry.version+1}:copy),
        }
        return next
      })
      setRetireAck(current=>({...current,[entry.id]:false}))
      setSuccessor(current=>({...current,[entry.id]:''}))
      setMessage(replacement
        ?t('答案已停用並由所選版本取代；現有對話引用保留作歷史，但會標記為過時。','Answer retired and superseded by the selected version. Existing chat citations remain as history and are marked stale.')
        :t('答案已停用；現有對話引用保留作歷史，但會標記為過時。','Answer retired. Existing chat citations remain as history and are marked stale.'))
    }
  }
  function Impact({brandId,knowledgeId}:{brandId:string;knowledgeId:string}){
    const key=keyOf(brandId,knowledgeId)
    const impact=impacts[key]
    if(loadingKey===key)return <p role="status" className="g-muted">{t('正在計算影響範圍…','Loading impact…')}</p>
    if(!impact)return error?<p role="alert" className="g-plan-error">{error}</p>:null
    return <section className="kr-impact" data-knowledge-impact={knowledgeId}>
      <div className="kr-impact-grid">
        <div data-impact-threads><small>{t('引用對話','Conversations citing')}</small><b>{impact.citations.threadCount}</b></div>
        <div data-impact-certs><small>{t('批准證書','Approval certificates')}</small><b>{impact.citations.certificateCount}</b></div>
        <div data-impact-opps><small>{t('已連結商機','Linked opportunities')}</small><b>{impact.opportunities.length}</b></div>
        <div data-impact-stale><small>{t('會變過時／已過時','Will become stale / already stale')}</small><b>{impact.willBecomeStale} / {impact.alreadyStale}</b></div>
      </div>
      {impact.citations.threads.length>0&&<ul className="kr-impact-list" data-impact-list>{impact.citations.threads.map(thread=>
        <li key={thread.threadId} data-impact-thread-id={thread.threadId}>
          <b>{thread.title}</b> · v{thread.citedVersions.join(', ')} · {thread.stale?t('已過時','stale'):t('目前','current')}
        </li>)}</ul>}
      {impact.citations.approvalCertificates.length>0&&<details className="kr-impact-details">
        <summary>{t('依賴此答案嘅批准證書','Approval certificates depending on this answer')} · {impact.citations.certificateCount}</summary>
        <ul>{impact.citations.approvalCertificates.map(cert=><li key={cert.digest}>
          {cert.title} · {cert.digest.slice(0,12)} · {cert.approvedByName??''}
        </li>)}</ul>
      </details>}
      {(impact.citations.legacyCertificateCount??0)>0&&<p className="g-muted" data-legacy-certificates>
        {t(`${impact.citations.legacyCertificateCount} 張舊批准證書未有知識來源綁定，未計入已確認依賴。`,
          `${impact.citations.legacyCertificateCount} older approval certificate${impact.citations.legacyCertificateCount===1?'':'s'} without knowledge-source binding ${impact.citations.legacyCertificateCount===1?'is':'are'} not counted as confirmed dependencies.`)}
      </p>}
      {impact.opportunities.length>0&&<div className="kr-impact-opps">
        <small>{t('相關商機','Linked opportunities')}</small>
        {impact.opportunities.map(deal=><span key={deal.dealId}>{deal.dealName} · {deal.stage??t('未有階段','No stage')}</span>)}
      </div>}
      {impact.downstream&&impact.downstream.copyCount>0?<div className="kr-downstream" data-impact-downstream>
        <small>{t('跨品牌下游副本','Downstream copies in other brands')} · {impact.downstream.brandCount} {t('個品牌','brand(s)')} / {impact.downstream.copyCount} {t('個副本','copy(ies)')}</small>
        <p data-downstream-summary>{impact.downstream.threadCount} {t('個引用對話','citing thread(s)')} · {impact.downstream.certificateCount} {t('張已確認批准證書','confirmed certificate(s)')}
          {impact.downstream.legacyCertificateCount>0&&` · ${impact.downstream.legacyCertificateCount} ${t('張舊證書未確認','legacy unverified')}`}</p>
        <ul className="kr-downstream-list">{impact.downstream.copies.map(copy=>
          <li key={`${copy.brandId}:${copy.knowledgeId}`} data-downstream-copy data-drift={copy.drift}>
            <b>{copy.brandName}</b> · {copy.title}
            {copy.language?` · ${knowledgeLanguageLabel(copy.language as Lang,lang)}`:''}
            {' · '}v{copy.version} · {driftLabels[copy.drift]?.[lang]??copy.drift}
            <small>{copy.citations.threadCount} {t('個對話','thread(s)')} · {copy.citations.certificateCount} {t('張證書','certificate(s)')} · {t('來源','source')} v{copy.sourceKnowledgeVersion??1}</small>
            {copy.citations.threads.length>0&&<span data-downstream-threads>{copy.citations.threads.map(thread=>thread.title).join(' · ')}</span>}
          </li>)}
        </ul>
        <small>{t('下游副本由目標品牌獨立批准；來源變更唔會自動覆寫或停用佢哋。','Downstream copies are independently approved by their target brands; source changes never overwrite or retire them automatically.')}</small>
      </div>:impact.reuseCopies.length>0&&<div className="kr-impact-copies">
        <small>{t('其他品牌嘅重用副本','Reuse copies in other brands')}</small>
        {impact.reuseCopies.map(copy=><span key={`${copy.brandId}:${copy.knowledgeId}`}>
          {copy.brandName} · {copy.status} · v{copy.version}
        </span>)}
      </div>}
      {impact.willBecomeStale>0&&<p className="kr-impact-warning">
        {t(`${impact.willBecomeStale} 個對話引用喺修改或停用後會變成過時；引用歷史會保留。`,
          `${impact.willBecomeStale} chat citation${impact.willBecomeStale===1?'':'s'} will become stale if this answer changes or is retired; citation history is preserved.`)}
      </p>}
    </section>
  }
  function Compare({source,target}:{source?:KnowledgeEntry;target?:KnowledgeEntry}){
    if(!source&&!target)return null
    const importedVersion=target?.sourceKnowledgeVersion
    const sourceDiffers=Boolean(source&&importedVersion&&source.version!==importedVersion)
    const drift=target?knowledgeReuseDrift(target,source,today):undefined
    const driftText=drift&&source&&target
      ?drift.code==='source_updated'
        ?t(`來源已更新至 v${source.version}；目標副本保留 v${target.version}，要由目標品牌明確更新及重新批准。`,
          `Source v${source.version} is newer than target copy v${target.version}; the target must explicitly update and re-approve it.`)
        :drift.code==='source_retired'
          ?t(`來源答案已停用；${s.brand.name} 嘅副本仍然獨立保留，唔會自動變更。`,
            `The source answer is retired; ${s.brand.name}'s copy remains independent and is not changed automatically.`)
          :drift.code==='source_pending'
            ?t(`來源修訂 v${source.version} 尚未批准；暫時未能套用到目標副本。`,
              `Source revision v${source.version} is not approved yet; it cannot be applied to the target copy.`)
            :drift.code==='target_retired'
              ?t('呢個目標副本已停用。','This target copy is retired.')
              :t('來源版本同目標副本唔一致；請核對後再決定。',
                'The source version differs from this target copy; review before deciding.')
      :undefined
    return <div className="kr-compare" data-version-compare>
      <div>
        <small>{sourceDiffers?t('來源目前版本','Current source version'):t('來源批准版本','Source approved version')}</small>
        {source?<>
          <b>{source.title} · v{source.version}</b>
          {driftText?<p className="g-inform" role="status" data-compare-drift={drift?.code}
            {...(sourceDiffers?{'data-source-version-mismatch':''}:{})}>{driftText}</p>
            :sourceDiffers?<p className="g-inform" role="status" data-source-version-mismatch>
              {t(`匯入版本為 v${importedVersion}；來源現為 v${source.version}。`,
                `Imported from v${importedVersion}; the current source is now v${source.version}.`)}
            </p>:null}
          <p>{source.body}</p>
        </>:<p className="g-muted">{t('來源版本目前無法讀取。','The source version is not currently readable.')}</p>}
      </div>
      <div>
        <small>{t('目標品牌版本','Target-brand version')}</small>
        {target?<>
          <b>{target.title} · v{target.version} · {entryStatus(target,lang)}</b>
          <p>{target.body}</p>
        </>:<p className="g-muted">{t('尚未匯入。','Not imported yet.')}</p>}
      </div>
    </div>
  }
  function Conflicts({items}:{items:KnowledgeReuseConflict[]}){
    if(!items.length)return <p className="kr-no-conflict" data-no-conflicts><Check size={14}/>{t('未見目標品牌聲明衝突','No target-brand claim conflicts found')}</p>
    return <div className="kr-conflicts" role="status" data-reuse-conflicts={items.length}>
      <b><ShieldAlert size={15}/>{t('目標品牌檢查提示','Target-brand conflict checks')}</b>
      <ul>{items.map(item=><li key={item.code+item.term} data-reuse-conflict={item.code}>
        {conflictLabels[item.code][lang]} · {item.term}
      </li>)}</ul>
      <small>{t('匯入只會建立草稿；目標品牌審閱者仍需明確批准。','Import creates a draft only; a target-brand reviewer must still approve it.')}</small>
    </div>
  }

  return <div className="kr-panel" data-knowledge-reuse>
    <header className="kr-header">
      <div><h3>{t('重用已批准品牌答案','Reuse approved brand answers')}</h3>
        <p className="g-muted">{t('由可存取品牌揀答案，匯入為目前品牌嘅待審閱草稿。','Choose an answer from an accessible brand and import it as a draft for the current brand’s review.')}</p></div>
      <span className="kr-target">{t('目標品牌','Target brand')} · {s.brand.name}</span>
    </header>
    {message&&<p role="status" className="kr-success" data-reuse-message>{message}</p>}
    {error&&!loadingKey&&<p role="alert" className="g-plan-error">{error}</p>}
    {managed.length>0&&<section className="kr-promoted">
      <h4>{t('此品牌嘅答案：重用、影響及停用','Answers in this brand · reuse, impact & retirement')} · {managed.length}</h4>
      <div className="kr-list">{managed.map(entry=>{
        const open=isOpen('target',s.brand.id,entry.id)
        const source=sourceEntryFor(entry)
        const drift=knowledgeReuseDrift(entry,source,today)
        const conflicts=knowledgeReuseConflicts(entry.title,entry.body,s.brand)
        const successors=currentEntries.filter(item=>item.id!==entry.id&&item.status==='approved'
          &&!item.retiredAt&&(!item.reviewBy||item.reviewBy>=today))
        const rankedSuccessors=rankKnowledgeSuccessors(entry,successors)
        const suggestedSuccessor=rankedSuccessors.find(item=>item.score>0)
        const chosenSuccessor=successor[entry.id]??''
        return <article key={entry.id} className="kr-card" data-promoted-knowledge={entry.id}
          data-status={entry.status} data-update-available={drift?.updateAvailable?'true':'false'}>
          <header>
            <span className="kr-source-brand">{entry.sourceKnowledgeId
              ? `${sourceBrandFor(entry)??t('未知來源','Unknown source')} → ${s.brand.name}`
              : s.brand.name}</span>
            <span className="kr-badges">
              {drift&&<span className="kr-drift" data-reuse-drift={drift.code}>{driftLabels[drift.code][lang]}</span>}
              <span className="kr-status" data-status={entry.status}>{entryStatus(entry,lang)}</span>
            </span>
          </header>
          <b>{entry.title}</b>
          <small>{entry.sourceKnowledgeId&&<>{t('來源版本','Source version')} v{entry.sourceKnowledgeVersion??1} · {t('目標版本','Target version')} </>}v{entry.version}
            {entry.language?' · '+knowledgeLanguageLabel(entry.language,lang):''}
            {entry.approvedBy?' · '+t('批准','approved')+' · '+entry.approvedBy:''}
            {entry.retiredAt?' · '+t('停用','retired')+' '+new Date(entry.retiredAt).toLocaleDateString(lang==='zh'?'zh-HK':'en-GB'):''}</small>
          {entry.sourceHistory?.length?<details className="kr-history" data-source-history>
            <summary>{t('來源／目標版本紀錄','Source / target version history')} · {entry.sourceHistory.length}</summary>
            <ol>{entry.sourceHistory.map((origin,index)=><li key={`${origin.sourceKnowledgeId}:${origin.targetVersion}:${index}`} data-source-history-item>
              {origin.sourceBrandName} v{origin.sourceKnowledgeVersion} → {s.brand.name} v{origin.targetVersion}
              {origin.approvedBy?' · '+t('已批准','approved'):''}
              {' · '}{new Date(origin.replacedAt).toLocaleDateString(lang==='zh'?'zh-HK':'en-GB')}
            </li>)}</ol>
          </details>:null}
          <p>{shortBody(entry.body)}</p>
          <div className="kr-actions">
            <button type="button" className="g-link" data-reuse-preview onClick={()=>toggle('target',s.brand.id,entry.id)}>
              {open?t('收起預覽及影響','Hide preview & impact'):t('預覽、比較及影響','Preview, compare & impact')}
            </button>
            {(entry.status==='draft'||entry.status==='in_review'||drift)&&canEdit&&
              <button type="button" className="g-primary" data-open-review-inbox onClick={()=>s.setPanel('knowledgeReviews')}>
                {t('開啟審核收件匣','Open review inbox')}<ArrowRight size={14}/></button>}
          </div>
          {open&&<div className="kr-expanded">
            <Impact brandId={s.brand.id} knowledgeId={entry.id}/>
            <Compare source={source} target={entry}/>
            <Conflicts items={conflicts}/>
            {entry.status==='approved'&&canEdit&&<div className="kr-retire" data-retire-controls>
              <p>{t('停用後，現有對話引用會保留作歷史，但新問題唔會再用呢個答案。','Retiring preserves existing chat citations as history, but new questions will no longer use this answer.')}</p>
              <label className="g-check"><input type="checkbox" checked={!!retireAck[entry.id]}
                onChange={event=>setRetireAck(current=>({...current,[entry.id]:event.target.checked}))}/>
                {t('我已核對影響範圍，確定停用或取代呢個答案。','I reviewed the impact and want to retire or supersede this answer.')}</label>
              <label>{t('由哪個答案取代？','Supersede with')}
                <select data-retire-successor aria-label={t('取代答案','Replacement answer')}
                  value={chosenSuccessor} onChange={event=>setSuccessor(current=>({...current,[entry.id]:event.target.value}))}>
                  <option value="">{t('只停用，不指定替代答案','Retire without a replacement')}</option>
                  {rankedSuccessors.map(({entry:item,score,matched})=><option key={item.id} value={item.id}>
                    {item.title} · v{item.version}{score>0&&matched.length?` · ${t('相近','match')} ${matched.slice(0,2).join(', ')}`:''}
                  </option>)}
                </select>
              </label>
              <small data-successor-suggestion>{suggestedSuccessor
                ?t(`建議選擇：${suggestedSuccessor.entry.title} v${suggestedSuccessor.entry.version}（${suggestedSuccessor.matched.slice(0,3).join('、')||t('同類別','same role')}）`,
                  `Suggested: ${suggestedSuccessor.entry.title} v${suggestedSuccessor.entry.version} (${suggestedSuccessor.matched.slice(0,3).join(', ')||'same role'})`)
                :t('未有明顯相近答案；可自行選擇或只停用。','No close match suggested; choose one yourself or retire without a replacement.')}</small>
              <button type="button" className="g-btn" data-retire-button disabled={!retireAck[entry.id]||syncing}
                onClick={()=>retire(entry)}>{chosenSuccessor?t('停用並取代答案','Retire and supersede answer'):t('停用答案','Retire answer')}</button>
            </div>}
          </div>}
        </article>
      })}</div>
    </section>}
    <div className="kr-search">
      <Search size={16}/><input aria-label={t('搜尋其他品牌答案','Search other brands')} value={query}
        placeholder={t('搜尋標題、內容或品牌','Search title, body or brand')} onChange={event=>setQuery(event.target.value)}/>
    </div>
    {candidates.length?<div className="kr-list">{candidates.map(({room,entry,conflicts,copies})=>{
      const open=isOpen('source',room.brand.id,entry.id)
      const activeCopy=copies.find(copy=>copy.status!=='expired')
      const sameVersion=activeCopy
      const latestCopy=activeCopy??copies[0]
      const ackKey=`${room.brand.id}:${entry.id}:${entry.version}`
      const canPromote=canEdit&&!sameVersion&&!syncing&&(conflicts.length===0||!!conflictAck[ackKey])
      return <article key={`${room.brand.id}:${entry.id}`} className="kr-card" data-reuse-candidate
        data-source-brand={room.brand.id} data-knowledge-id={entry.id}>
        <header>
          <span className="kr-source-brand">{room.brand.name} · v{entry.version} · {roleLabel(entry.role,lang)}</span>
          <span className="kr-status" data-status="approved">{t('已批准','Approved')}</span>
        </header>
        <b>{entry.title}</b>
        <small>{t('覆核日期','Review by')} {entry.reviewBy??t('未設定','Not set')}
          {entry.language?' · '+knowledgeLanguageLabel(entry.language,lang):''}
          {entry.variantGroupId?' · '+t('語言組','Language group'):''}
          {sameVersion?' · '+t('已匯入','Already imported')+' ('+entryStatus(sameVersion,lang)+')':''}</small>
        {activeCopy&&activeCopy.sourceKnowledgeVersion!==entry.version&&<small className="kr-conflict-badge" data-older-target-copy>
          {t('目標副本仍係 v'+(activeCopy.sourceKnowledgeVersion??1)+'；請由目標品牌更新。',
            'Target copy is still pinned to v'+(activeCopy.sourceKnowledgeVersion??1)+'; update it from the target brand.')}
        </small>}
        <p>{shortBody(entry.body)}</p>
        {conflicts.length>0&&<small className="kr-conflict-badge" data-conflict-count={conflicts.length}>
          <ShieldAlert size={13}/>{conflicts.length} {t('項目標品牌提示','target-brand check(s)')}</small>}
        <div className="kr-actions">
          <button type="button" className="g-link" data-reuse-preview onClick={()=>toggle('source',room.brand.id,entry.id)}>
            {open?t('收起預覽及影響','Hide preview & impact'):t('預覽、比較及影響','Preview, compare & impact')}
          </button>
          <button type="button" className="g-btn" data-promote-knowledge data-source-brand={room.brand.id}
            data-knowledge-id={entry.id} disabled={!canPromote} onClick={()=>promote(room.brand.id,entry)}>
            {sameVersion?t('已喺目標品牌','Already in target brand'):t('匯入為草稿','Promote as draft')}</button>
        </div>
        {open&&<div className="kr-expanded">
          <Impact brandId={room.brand.id} knowledgeId={entry.id}/>
          <Compare source={entry} target={latestCopy}/>
          <Conflicts items={conflicts}/>
          {conflicts.length>0&&<label className="g-check kr-ack"><input type="checkbox" checked={!!conflictAck[ackKey]}
            onChange={event=>setConflictAck(current=>({...current,[ackKey]:event.target.checked}))}/>
            {t('我已核對以上目標品牌提示，仍要建立待審閱草稿。','I reviewed these target-brand checks and still want to create a draft for review.')}</label>}
          {copies.length>0&&<small>{t('此來源已有副本','Existing copies')} · {copies.map(copy=>`v${copy.version} ${entryStatus(copy,lang)}`).join(' · ')}</small>}
        </div>}
      </article>
    })}</div>:<p className="g-muted" data-reuse-empty>{t('未有其他可存取品牌嘅已批准答案。','No approved answers from other accessible brands.')}</p>}
  </div>
}
