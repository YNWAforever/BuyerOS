'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Brand, BrandDocument, Brief, Buyer, Channel, DocumentCitation, Draft, KnowledgeEntry, KnowledgeRole, Lang, Memory,
  LearningEvidence, PlaybookConfig, PlaybookProposal, PlaybookTemplate, ProjectData, ReviewDecision } from './model'
import { DEMO_BUYER_ID, brandPlaybook, isSampleBuyer } from './model'
import { channelLabel } from './playbook-pack'
import { chooseChannel, handleRequest, message, prepareDraft, recallDraft, restoreEdit, usableBuyers } from './route'
import { eligibleBuyers } from './guide'
import { historyFor } from './history'
import { locateBoundThread } from './pilot-session'
import { editedFollowup } from './draft-model'
import { linkedArchive, setChatAddress } from './thread-link'
import { applyTurn, openPrepared } from './assistant'
import type { ReplyApproval } from './buyer-reply'
import { adoptFollowup, matchesBuyer, type BuyerNote, type Copy } from './relationship'
import type { AiModel, LearningProposal, OutreachPackage, PilotAdapter, PilotFeedbackTask, PreparedEmail, StudioCommand, StudioMode, WorkspaceMember, WorkspaceSummary } from '../../../studio-pilot/contracts'
import { chatDefaults, continueSource, resolvePilot, updateSteps } from './pilot-flow'
import { upsertPreference } from './preferences'
import { archiveFor, isDemoBrand, isPlaceholderBrandName, loadArchive, localizePlaceholderBrand, newRoom, prefill, projectBuyers, record, remember, revise, saveDraft, scopeKey, start, type Archive, type OnboardingState, type Room, type Thread } from './session'
import {buildCockpit,completeFollowup as finishFollowup,logOutreach as recordOutreach,recordSimulatedOutreach as saveSimulationOutreach,
  pauseCadence as pauseDealCadence,resumeCadence as resumeDealCadence,skipCadence as skipDealCadence,
  scheduleFollowup as setFollowupDate,singaporeDate,snoozeFollowup as postponeFollowup,
  type FollowupOutcome,type OutcomeReason} from './followup'
import {assignOpportunityOwner,currentUpdate,gaps,gapsFor,migrateDealsPlaybook,updateDealFromBrief,type Stage} from './opportunities'
import {nextPlaybookVersion,playbookDraftFromBrand,playbookDraftFromTemplate,publishablePlaybookDraft,templateFromDraft} from './playbook-draft'
import {confirmBuyerEmail,confirmReply,dismissMailboxItem,importMailbox} from './inbox'
import {brandKitFromRoom,parseBrandKit,roomFromKit} from './brand-kit'
import type {RecallResult} from './recall'
import {renewalDate} from './knowledge-lifecycle'
import {preserveKnowledgeProvenance} from './knowledge'
import {summarizeArchiveChange} from './change-summary'
import { buildLocalSalesTurn, resolveSalesAdvice } from './sales-recommendation'
import { briefContext, buildLocalBuyerBriefTurn, resolveBuyerBrief } from './buyer-brief'
import { buildPostCallTurn, resolvePostCall } from './post-call'
import { buildLocalProposalBriefTurn, resolveProposalBrief } from './proposal-brief'
import {pilotPath, type PilotPathStep} from './pilot-path'
import {
  appendPilotEvent, loadPilotEvents, pilotEventsStorageKey, readStorage, serializePilotEvents, writeStorage,
  type PilotEvent, type PilotEventCode, type PilotEventName, type PilotEventOutcome,
} from './pilot-events'

export type StudioProps = {
  projects:ProjectData[]; actor:string; workspace:string; user:string; photo?:string; pilot?:PilotAdapter; models?:AiModel[]
  workspaceId?:string|null; workspaceName?:string; workspaceRole?:'owner'|'editor'|'viewer'
  workspaces?:WorkspaceSummary[]; members?:WorkspaceMember[]
}
export type Panel = 'menu' | 'brands' | 'profile' | 'sources' | 'passage' | 'buyers'
  | 'buyerReply' | 'today' | 'mailbox' | 'team' | 'collaboration' | 'insights' | 'reviews'
  | 'evidence' | 'drafts' | 'editor' | 'brief' | 'about' | 'memory' | 'add' | 'onboarding' | 'search' | 'knowledgeReviews'
  | 'knowledgeReuse' | 'pilot' | 'pilotSession'
export type Studio = ReturnType<typeof useStudio>

function restore(key:string,projects:ProjectData[]){
  try{return loadArchive(window.localStorage.getItem(key),projects)}
  catch{return loadArchive(null,projects)}
}
function withoutLearnedContext(room:Room):Room{
  return {...newRoom(room.brand),manual:room.manual,enabled:false}
}

export function useStudio({projects:seedProjects,actor,workspace,user,pilot,models,workspaceId,workspaceName,workspaceRole,workspaces,members}:StudioProps) {
  const key=scopeKey(actor,workspace)
  const assignedPilotCode=pilot ? /^pilot-[a-z0-9]{4,12}-(p0[1-5]|lead)$/i.exec(user)?.[1].toUpperCase() : undefined
  const [demoProjects,setDemoProjects]=useState<ProjectData[]>([])
  const projects=useMemo(()=>demoProjects.length
    ?[...seedProjects,...demoProjects.filter(item=>!seedProjects.some(seed=>seed.brand.id===item.brand.id))]
    :seedProjects,[seedProjects,demoProjects])
  const [localArchive,setArchive]=useState(()=>linkedArchive(pilot?.initial??restore(key,projects),
    typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('c')))
  const archive=useMemo(()=>pilot?.stamped?.(localArchive)??localArchive,[localArchive,pilot?.stamped,pilot?.status])
  const [preference,setPreference]=useState<StudioMode>(pilot?.live?'live':'simulation')
  const [simple,setSimpleState]=useState(true)
  useEffect(()=>{
    try{
      const stored=window.localStorage.getItem(key+':view-mode')
      if(stored==='detailed'||stored==='simple')setSimpleState(stored==='simple')
    }catch{}
  },[key])
  function setSimple(value:boolean){
    setSimpleState(value)
    try{window.localStorage.setItem(key+':view-mode',value?'simple':'detailed')}catch{}
  }
  const [offlineMode,setOfflineMode]=useState<'rules'|'simulation'>('simulation')
  const [expired,setExpired]=useState(false)
  const expiry=pilot?.live?.expiresAt
  useEffect(()=>{
    if(!expiry)return
    const timer=setTimeout(()=>setExpired(true),Math.max(0,Date.parse(expiry)-Date.now()))
    return ()=>clearTimeout(timer)
  },[expiry])
  const attempt=useRef<{input:string;id:string}|undefined>(undefined)
  const [planning,setPlanning]=useState(false)
  const [requestError,setRequestError]=useState<boolean|'privacy'>(false)
  const [mailboxReply,setMailboxReply]=useState<{buyerId:string;text:string;subject:string;itemId:string}>()
  const mailboxRequest=useRef(0)
  const [documentBusy,setDocumentBusy]=useState(false)
  const [documentError,setDocumentError]=useState('')
  const [unreadNotifications,setUnreadNotifications]=useState(0)
  const lock=useRef(false)
  const canWrite=pilot?.canWrite??true
  const personal=archive.personal??[]
  const [temporary,setTemporary]=useState<Thread>()
  const [playbookSeeds,setPlaybookSeeds]=useState<Record<string,PlaybookConfig>>({})
  const [panel,setWork]=useState<Panel|undefined>(()=>{
    const room=archive.rooms.find(r=>r.brand.id===archive.current)
    if(pilot&&typeof window!=='undefined'&&window.location.hash==='#reviews')return workspaceId?'reviews':'team'
    if(pilot&&canWrite&&room?.enabled&&room.brand.id==='golden'&&typeof window!=='undefined'&&
      new URLSearchParams(window.location.search).has('mailbox'))return 'mailbox'
    return room?.threads.some(t=>t.id===room.active&&t.stage==='draft'&&t.working)?'editor':undefined
  })
  const work=useRef<HTMLElement>(null)
  const trigger=useRef<HTMLElement|null>(null)
  function setPanel(value?:Panel){
    mailboxRequest.current++
    if(value!=='buyerReply')setMailboxReply(undefined)
    if(value&&value!=='menu'&&!panel&&document.activeElement instanceof HTMLElement){
      trigger.current=document.activeElement
    }
    setWork(value)
  }
  const [evidenceId,setEvidence]=useState<string>()
  const [passageCitation,setPassageCitation]=useState<DocumentCitation>()
  const [recallResult,setRecallResult]=useState<RecallResult>()
  const [notice,setNotice]=useState('')
  const [undo,setUndo]=useState<{label:string;apply:(r:Room)=>Room;personal?:Memory[]}>()
  const [lastChange,setLastChange]=useState<{items:string[]}>()
  const [pilotEvents,setPilotEvents]=useState<PilotEvent[]>(()=>
    loadPilotEvents(readStorage(typeof window!=='undefined'?window.localStorage:undefined,pilotEventsStorageKey(key))))
  const activity=useRef({scope:key,events:pilotEvents})
  const [failed,setFailed]=useState(false)
  const composer=useRef<HTMLTextAreaElement>(null)
  const tail=useRef<HTMLDivElement>(null)
  const {lang}=archive
  const t=(zh:string,en:string)=>lang==='zh'?zh:en
  const original=archive.rooms.find(r=>r.brand.id===archive.current)!
  const room=temporary?withoutLearnedContext(original):original
  const project=projects.find(p=>p.brand.id===room.brand.id)
  const source=project?.source
  const freshChat=(r:Room)=>pilot?chatDefaults(r,personal):start(r)
  const thread=temporary??room.threads.find(item=>item.id===room.active)??room.fresh??freshChat(room)
  const home=thread.stage==='home'
  const projectAll=projectBuyers(room,projects)
  const all=projectAll.filter(b=>!isSampleBuyer(b))
  const sampleBuyer=projectAll.find(b=>isSampleBuyer(b)&&(b.id===thread.activeId||b.id===thread.working?.buyerId))
  const pool=usableBuyers(room,projects,thread.brief)
  const available=eligibleBuyers(pool,thread.brief.channel)
  const active=all.find(b=>b.id===thread.activeId)??sampleBuyer
  const cockpit=buildCockpit(room,all,room.threads,singaporeDate(),lang)
  const evidence=all.find(b=>b.id===evidenceId)
  const brand=room.brand
  const onboarding=archive.onboarding
  const tenantClean=onboarding?.mode==='clean'
  const demoActive=Boolean(tenantClean&&isDemoBrand(brand.id))
  const hasSourcedAnswer=archive.rooms.filter(item=>!isDemoBrand(item.brand.id))
    .some(item=>item.threads.some(threadItem=>threadItem.log.some(line=>Boolean(line.citations?.length))||
      Boolean(threadItem.plan?.assistant?.document?.supported&&
        (threadItem.plan.assistant.document.citations?.length||threadItem.plan.assistant.document.citation))))
  const selected=thread.selected.map(id=>available.find(b=>b.id===id)).filter(b=>b!==undefined)
  const prior=()=>historyFor(thread,lang,all,source,brand)
  const saved=room.saved.some(item=>item.threadId===thread.id&&item.ids.join()===thread.selected.join()&&item.brief.revision===thread.brief.revision)
  const isTemp=Boolean(temporary)
  const liveAvailable=Boolean(pilot?.live&&brand.id===pilot.live.brandId&&pilot.canWrite&&!expired&&!isTemp)
  const mode:StudioMode=isTemp?'rules':liveAvailable?preference:offlineMode
  const path=pilotPath(room,onboarding,all)
  const liveEditDraft=mode==='live'&&thread.stage==='draft'&&editedFollowup(thread.working)
    ?thread.working?.id:undefined
  function setMode(value:StudioMode){
    if(liveAvailable)setPreference(value)
    else if(value!=='live')setOfflineMode(value)
    setRequestError(false)
    trackEvent('mode.changed',{mode:value})
  }
  useLayoutEffect(()=>{
    setChatAddress(isTemp||home?undefined:thread.id)
    const url=new URL(window.location.href)
    if(url.searchParams.has('mailbox')){
      url.searchParams.delete('mailbox')
      window.history.replaceState(window.history.state,'',url.href)
    }
  },[isTemp,home,thread.id])
  useLayoutEffect(()=>{
    const el=composer.current
    if(!el)return
    el.style.height='auto'
    el.style.height=Math.min(150,el.scrollHeight)+'px'
  },[thread.compose,home])
  function notify(value:string){setNotice(value)}
  function trackEvent(name:PilotEventName,details:{
    outcome?:PilotEventOutcome;mode?:'live'|'simulation'|'rules'|'fallback';stage?:string
    step?:PilotPathStep;task?:PilotFeedbackTask;confidence?:number;durationMs?:number;count?:number;code?:PilotEventCode
  }={}){
    if(!pilot||temporary)return
    const storage=typeof window!=='undefined'?window.localStorage:undefined
    if(activity.current.scope!==key)return
    const current=activity.current.events
    if(name==='path.step'&&current.some(event=>event.name===name&&event.step===details.step))return
    const events=appendPilotEvent(current,{name,...details})
    activity.current={scope:key,events}
    setPilotEvents(events)
    writeStorage(storage,pilotEventsStorageKey(key),serializePilotEvents(events))
  }
  function resetPilotActivity(){
    activity.current={scope:key,events:[]}
    setPilotEvents([])
  }
  function clearPilotEvents(){
    const storage=typeof window!=='undefined'?window.localStorage:undefined
    resetPilotActivity()
    writeStorage(storage,pilotEventsStorageKey(key),'[]')
  }
  useEffect(()=>{
    if(activity.current.scope===key)return
    const storage=typeof window!=='undefined'?window.localStorage:undefined
    const events=loadPilotEvents(readStorage(storage,pilotEventsStorageKey(key)))
    activity.current={scope:key,events}
    setPilotEvents(events)
  },[key])
  const openedSession=useRef<string|undefined>(undefined)
  useEffect(()=>{
    if(!pilot||temporary||openedSession.current===key)return
    openedSession.current=key
    trackEvent('session.opened',{mode})
  },[key])
  const trackedSteps=useRef<Set<string>>(new Set())
  useEffect(()=>{
    if(!pilot||temporary||demoActive)return
    for(const step of path.steps){
      if(!step.done)continue
      const token=`${brand.id}:${step.id}`
      if(trackedSteps.current.has(token))continue
      trackedSteps.current.add(token)
      trackEvent('path.step',{step:step.id,outcome:'ok'})
    }
  },[path.done,brand.id,pilot,temporary])
  const lastSyncStatus=useRef(pilot?.status)
  useEffect(()=>{
    const previous=lastSyncStatus.current
    lastSyncStatus.current=pilot?.status
    if(pilot?.status==='conflict'&&previous!=='conflict'){
      trackEvent('sync.blocked',{outcome:'blocked',code:'conflict'})
    }
  },[pilot?.status])
  useEffect(()=>{
    if(!notice)return
    const id=setTimeout(()=>setNotice(''),2900)
    return ()=>clearTimeout(id)
  },[notice])
  useEffect(()=>{
    if(!undo)return
    const id=setTimeout(()=>setUndo(undefined),10000)
    return ()=>clearTimeout(id)
  },[undo])
  async function refreshNotifications(){
    if(!pilot||!workspaceId){setUnreadNotifications(0);return}
    try{setUnreadNotifications((await pilot.collaboration.notifications(true)).length)}catch{}
  }
  useEffect(()=>{
    if(!pilot||!workspaceId)return
    let active=true
    const load=()=>void pilot.collaboration.notifications(true)
      .then(items=>{if(active)setUnreadNotifications(items.length)}).catch(()=>{})
    load()
    const timer=setInterval(load,30000)
    return ()=>{active=false;clearInterval(timer)}
  },[workspaceId])
  // Scroll only on opening work or adding a turn, never on keystrokes or sync.
  useLayoutEffect(()=>{
    if(panel&&panel!=='menu'){
      const anchor=panel==='editor'&&tail.current?tail.current:work.current
      anchor?.scrollIntoView({block:'start'})
      work.current?.focus({preventScroll:true})
    }
  },[panel,evidenceId,thread.id,thread.log.length])
  useLayoutEffect(()=>{
    if(!home&&!work.current)tail.current?.scrollIntoView({block:'start'})
  },[home,thread.id,thread.log.length,thread.stage])

  function write(value:Archive,options?:{skipChange?:boolean}){
    mailboxRequest.current++
    const previous=archive
    setArchive(value)
    if(pilot)pilot.change(value)
    else{
      try{window.localStorage.setItem(key,JSON.stringify(value));setFailed(false)}
      catch{setFailed(true);trackEvent('storage.failed',{outcome:'error',code:'storage'})}
    }
    if(options?.skipChange||temporary)return
    const summary=summarizeArchiveChange(previous,value,value.current,t)
    if(summary.items.length){
      setUndo(undefined)
      setLastChange({items:summary.items})
    }else if(previous.current!==value.current){
      setLastChange(undefined)
    }
  }
  function saveRoom(next:Room,options?:{skipChange?:boolean}){
    if(isTemp)return
    write({...archive,rooms:archive.rooms.map(r=>r.brand.id===next.brand.id?next:r)},options)
  }
  function update(next:Thread,from=room){
    const value=pilot?updateSteps(next):next
    if(isTemp)setTemporary(value)
    else saveRoom(record(from,value))
  }
  function close(){
    mailboxRequest.current++
    setMailboxReply(undefined)
    const previous=trigger.current
    trigger.current=null
    setWork(undefined)
    if(panel&&panel!=='menu')requestAnimationFrame(()=>{
      if(previous?.isConnected&&previous!==document.body){
        previous.focus({preventScroll:true})
        previous.scrollIntoView({block:'nearest'})
      }else{
        tail.current?.scrollIntoView({block:'nearest'})
        composer.current?.focus({preventScroll:true})
      }
    })
  }
  function clearTransient(){
    mailboxRequest.current++
    trigger.current=null;setWork(undefined);setEvidence(undefined);setPassageCitation(undefined)
    setRecallResult(undefined)
    setNotice('');setUndo(undefined);setLastChange(undefined);setTemporary(undefined)
    setMailboxReply(undefined)
    setRequestError(false)
  }
  function setLang(){
    const next=lang==='en'?'zh':'en'
    setLastChange(undefined)
    write({...archive,lang:next,rooms:archive.rooms.map(r=>localizePlaceholderBrand(r,next))},{skipChange:true})
  }
  function changeBrand(id:string){
    clearTransient()
    write({...archive,current:id})
  }
  async function openDemo(){
    if(isTemp||!pilot||!canWrite)return
    try{
      const demo=(await pilot.loadDemo()).filter(item=>isDemoBrand(item.brand.id))
      if(!demo.length)throw Error('empty_demo')
      setDemoProjects(demo)
      const base=archiveFor(demo,lang).rooms
      const existing=new Set(archive.rooms.map(item=>item.brand.id))
      const rooms=[...archive.rooms,...base.filter(item=>!existing.has(item.brand.id))]
      clearTransient()
      write({...archive,current:rooms.some(item=>item.brand.id==='golden')?'golden':rooms[0].brand.id,rooms,
        onboarding:{...(archive.onboarding??{}),mode:'clean',demoOpen:true}})
      notify(t('已開啟示範沙盒','Demo sandbox opened'))
    }catch{notify(t('未能載入示範沙盒','Could not open demo sandbox'))}
  }
  function exitDemo(){
    const real=archive.rooms.find(item=>!isDemoBrand(item.brand.id))
    if(!real)return
    clearTransient()
    write({...archive,current:real.brand.id,
      onboarding:{...(archive.onboarding??{}),mode:'clean',demoOpen:false}})
  }
  function createBrand(brand:Brand){
    if(isTemp)return
    clearTransient()
    write({...archive,current:brand.id,rooms:[...archive.rooms,newRoom(brand)]})
    notify(t('已建立私人品牌','Private brand created'))
  }
  function editBrand(profile:Brand){
    const old=brand
    const apply=(value:Brand,r:Room)=>({...r,brand:value,fresh:r.fresh?{...freshChat({...r,brand:value}),compose:r.fresh.compose}:undefined})
    saveRoom(apply(profile,room))
    trackEvent('profile.updated',{outcome:'ok'})
    close()
    setUndo({label:t('品牌檔案已更新','Brand profile updated'),apply:r=>apply(old,r)})
  }
  function editPlaybook(nextBrand:Brand, history:PlaybookConfig[]){
    if(isTemp)return
    const apply=(value:Brand,nextHistory:PlaybookConfig[],r:Room)=>({...r,brand:value,playbookHistory:nextHistory,playbookProposal:undefined,
      fresh:r.fresh?{...freshChat({...r,brand:value}),compose:r.fresh.compose,source:r.fresh.source}:undefined})
    saveRoom(apply(nextBrand,history,room))
    trackEvent('profile.updated',{outcome:'ok'})
    setPlaybookSeeds(current=>{
      if(!(nextBrand.id in current))return current
      const next={...current};delete next[nextBrand.id];return next
    })
    setUndo(undefined)
    notify(t('Playbook 已更新','Playbook updated'))
  }
  function submitPlaybookProposal(config:PlaybookConfig,note=''){
    if(isTemp||!canWrite)return
    const proposal:PlaybookProposal={
      id:room.playbookProposal?.id??crypto.randomUUID(),
      baseVersion:brand.playbookConfig?.version??null,
      config,
      authorId:actor,
      authorName:user,
      createdAt:new Date().toISOString(),
      note:note.trim()||undefined,
    }
    saveRoom({...room,playbookProposal:proposal})
    notify(t('已儲存 Playbook 提案','Playbook proposal saved'))
  }
  function approvePlaybookProposal(config?:PlaybookConfig){
    if(isTemp||!canWrite||!room.playbookProposal)return
    const proposal=room.playbookProposal
    if(proposal.baseVersion!==(brand.playbookConfig?.version??null)){
      notify(t('提案已過時，請重新提交。','Proposal is stale; resubmit it.'))
      return
    }
    const version=nextPlaybookVersion(brand,room.playbookHistory??[])
    const nextConfig=publishablePlaybookDraft(config??proposal.config,version,actor,new Date().toISOString())
    editPlaybook({...brand,playbook:nextConfig.base,playbookConfig:nextConfig},[...(room.playbookHistory??[]),nextConfig])
    notify(t('已批准並發佈 Playbook 提案','Playbook proposal approved and published'))
  }
  function rejectPlaybookProposal(){
    if(isTemp||!canWrite||!room.playbookProposal)return
    saveRoom({...room,playbookProposal:undefined})
    notify(t('已拒絕 Playbook 提案','Playbook proposal rejected'))
  }
  function withdrawPlaybookProposal(){
    if(isTemp||!canWrite||!room.playbookProposal)return
    saveRoom({...room,playbookProposal:undefined})
    notify(t('已撤回 Playbook 提案','Playbook proposal withdrawn'))
  }
  function migratePlaybookDeals(ids:string[]){
    if(isTemp||!canWrite||!ids.length)return
    try{
      saveRoom(migrateDealsPlaybook(room,ids))
      notify(t('已套用最新 Playbook','Playbook version updated'))
    }catch{notify(t('未能更新 Playbook 版本。','Could not update the playbook version.'))}
  }
  function savePlaybookTemplate(draft:PlaybookConfig,name:string,summary:string){
    if(isTemp||!canWrite)return
    const library=archive.playbookLibrary??[]
    const taken=new Set(library.map(item=>item.name.trim().toLowerCase()))
    const baseName=(name||draft.name||t('自訂 Playbook','Custom playbook')).trim().slice(0,220)
    let unique=baseName;let suffix=2
    while(taken.has(unique.toLowerCase())){unique=`${baseName} (${suffix++})`.slice(0,240)}
    const created=templateFromDraft(draft,unique,summary||draft.summary,crypto.randomUUID(),actor,new Date().toISOString())
    write({...archive,playbookLibrary:[...library,created]})
    notify(t('已儲存至 Playbook 資料庫','Saved to the playbook library'))
  }
  function deletePlaybookTemplate(id:string){
    if(isTemp||!canWrite)return
    const library=archive.playbookLibrary??[]
    if(!library.some(item=>item.id===id))return
    write({...archive,playbookLibrary:library.filter(item=>item.id!==id)})
    notify(t('已從 Playbook 資料庫移除','Removed from the playbook library'))
  }
  function importPlaybookTemplates(items:Omit<PlaybookTemplate,'id'|'createdBy'|'createdAt'>[]){
    if(isTemp||!canWrite||!items.length)return
    const library=archive.playbookLibrary??[]
    const taken=new Set(library.map(item=>item.name.trim().toLowerCase()))
    const added=items.map(item=>{
      const baseName=item.name.trim().slice(0,220)
      let unique=baseName;let suffix=2
      while(taken.has(unique.toLowerCase())){unique=`${baseName} (${suffix++})`.slice(0,240)}
      taken.add(unique.toLowerCase())
      return {...item,name:unique,id:crypto.randomUUID(),createdBy:actor||'session',createdAt:new Date().toISOString()}
    })
    write({...archive,playbookLibrary:[...library,...added]})
    notify(t('已匯入 Playbook 範本','Playbook templates imported'))
  }
  function createBrandFromTemplate(template:PlaybookTemplate){
    if(isTemp||!canWrite)return
    clearTransient()
    const id='brand-'+crypto.getRandomValues(new Uint32Array(4)).join('-')
    const name=template.name.trim().slice(0,100)||t('新品牌','New brand')
    const profile:Brand={
      id,name,project:name+(lang==='zh'?' · 市場開拓':' · Market development'),product:'',market:'',
      positioning:'',criteria:'',tone:'',exclusions:'',glossary:'',playbook:template.base,
      signature:name,defaultLanguage:lang,bannedPhrases:'',approvedClaims:'',
      aiModel:'mimo-v2.6-flash',aiBudgetUsd:0,
    }
    setPlaybookSeeds(current=>({...current,[id]:playbookDraftFromTemplate(template,lang)}))
    write({...archive,current:id,rooms:[...archive.rooms,newRoom(profile)]})
    notify(t('已從範本建立品牌草稿','New brand draft created from template'))
  }
  function createBrandDraft(profile:Brand,seed?:PlaybookConfig){
    if(isTemp||!canWrite)return
    clearTransient()
    const id=profile.id||('brand-'+crypto.getRandomValues(new Uint32Array(4)).join('-'))
    const nextBrand={...profile,id,playbook:seed?.base??profile.playbook??'wholesale',aiBudgetUsd:0}
    if(seed)setPlaybookSeeds(current=>({...current,[id]:{...seed,version:1,publishedBy:'session',publishedAt:''}}))
    write({...archive,current:id,rooms:[...archive.rooms,newRoom(nextBrand)]})
    notify(t('已建立品牌草稿','Brand draft created'))
    return id
  }
  async function exportBrandKit(brandId=brand.id,includeKnowledge=false){
    if(pilot)return pilot.brandKits.exportBrand(brandId,includeKnowledge)
    const target=archive.rooms.find(item=>item.brand.id===brandId)
    if(!target)throw Error('brand_not_found')
    return brandKitFromRoom(target,includeKnowledge)
  }
  async function importBrandKit(raw:unknown){
    if(isTemp||!canWrite)throw Error('brand_kit_access')
    const kit=parseBrandKit(raw)
    if(pilot){
      const result=await pilot.brandKits.importKit(kit)
      setArchive(result.archive)
      setPlaybookSeeds({})
      setEvidence(undefined);setPassageCitation(undefined);setRecallResult(undefined)
      setTemporary(undefined);setRequestError(false)
      notify(t('已匯入品牌套件','Brand kit imported'))
      return result.archive.current
    }
    const created=roomFromKit(kit,actor,workspaceRole,lang)
    write({...archive,current:created.brand.id,rooms:[...archive.rooms,created]})
    notify(t('已匯入品牌套件','Brand kit imported'))
    return created.brand.id
  }
  function saveOnboardingProfile(profile:Brand, patch:Partial<OnboardingState>={}){
    if(isTemp)return
    const nextBrand={...profile,id:brand.id}
    const placeholder=isPlaceholderBrandName(nextBrand.name)
    const safePatch=placeholder&&patch.profileConfirmed?{...patch,profileConfirmed:false}:patch
    const nextRoom={...room,brand:nextBrand,
      fresh:room.fresh?{...freshChat({...room,brand:nextBrand}),compose:room.fresh.compose}:undefined}
    write({...archive,rooms:archive.rooms.map(item=>item.brand.id===brand.id?nextRoom:item),
      onboarding:{...(archive.onboarding??{mode:'clean'}),...safePatch}})
    void pilot?.onboarding?.().catch(()=>{})
    notify(t('已儲存品牌檔案','Brand profile saved'))
  }
  function recordOnboarding(){
    if(pilot&&tenantClean)void pilot.onboarding().catch(()=>{})
  }
  // Each undo is a targeted revision of the latest room, never an old archive snapshot.
  function undoLast(){
    if(undo?.personal)setPersonal(undo.personal)
    else if(undo)saveRoom(undo.apply(room),{skipChange:true})
    else return
    setUndo(undefined)
    setLastChange(undefined)
    trackEvent('change.undone',{outcome:'ok'})
  }
  function setMemories(memories:Memory[],next=thread){
    const before=room.memories
    const fresh=room.fresh?{...freshChat({...room,memories}),compose:room.fresh.compose,source:room.fresh.source}:undefined
    const changed={...room,memories,fresh}
    if(next.proposal)update({...next,proposal:undefined},changed)
    else saveRoom(changed)
    setUndo({label:t('品牌記憶已更新','Brand memory updated'),apply:r=>({...r,memories:before,
      fresh:r.fresh?{...freshChat({...r,memories:before}),compose:r.fresh.compose}:undefined})})
  }
  function setPersonal(items:Memory[]){
    if(isTemp||!pilot)return
    write({...archive,personal:items,rooms:archive.rooms.map(r=>({
      ...r,fresh:r.fresh?{...chatDefaults(r,items),compose:r.fresh.compose,source:r.fresh.source}:undefined,
      threads:r.threads.map(item=>item.id===thread.id?{...item,proposal:undefined}:item)
    }))})
    setUndo({label:t('個人偏好已更新','Personal preferences updated'),personal,apply:r=>r})
  }
  function accept(memory:Memory){
    if(pilot&&memory.scope==='workspace')setPersonal(upsertPreference(personal,memory))
    else setMemories(pilot?upsertPreference(room.memories,memory):remember(room,memory).memories)
  }
  function enable(enabled:boolean){
    const changed={...room,enabled}
    saveRoom({...changed,fresh:room.fresh?{...freshChat(changed),compose:room.fresh.compose,source:room.fresh.source}:undefined,
      threads:enabled?room.threads:room.threads.map(x=>({...x,proposal:undefined}))})
  }
  function newChat(){
    clearTransient()
    write({...archive,rooms:archive.rooms.map(r=>r.brand.id===original.brand.id?{...r,active:undefined}:r)})
  }
  function privacy(){
    if(isTemp){clearTransient();return}
    clearTransient()
    const temp=start(withoutLearnedContext(original))
    setTemporary({...temp,compose:home?thread.compose:'',source:home&&thread.source})
    if(!pilot&&home&&thread.compose)saveRoom({...room,fresh:undefined})
  }
  function openThread(id:string){
    const opened=original.threads.find(t=>t.id===id)
    if(!opened)return
    clearTransient()
    if(opened.stage==='draft'&&opened.working)setWork('editor')
    write({...archive,rooms:archive.rooms.map(r=>r.brand.id===original.brand.id?{...r,active:id}:r)})
  }
  function openRecallThread(brandId:string,threadId:string){
    const target=archive.rooms.find(entry=>entry.brand.id===brandId)
    const opened=target?.threads.find(item=>item.id===threadId)
    if(!target||!opened)return
    clearTransient()
    write({...archive,current:brandId,rooms:archive.rooms.map(entry=>entry.brand.id===brandId
      ?{...entry,active:threadId}:entry)})
    if(opened.stage==='draft'&&opened.working&&canWrite)setPanel('editor')
  }
  function resumeBoundThread(brandId:string,threadId:string){
    const where=locateBoundThread(archive.rooms.map(entry=>({
      brandId:entry.brand.id,threadIds:entry.threads.map(item=>item.id),freshId:entry.fresh?.id,
    })),brandId,threadId)
    if(where==='missing')return false
    clearTransient()
    write({...archive,current:brandId,rooms:archive.rooms.map(entry=>entry.brand.id===brandId
      ?{...entry,active:where==='thread'?threadId:undefined}:entry)})
    return true
  }
  function openRecall(result:RecallResult){
    if(!archive.rooms.some(entry=>entry.brand.id===result.brandId))return
    if(result.kind==='buyer'&&result.buyerId){
      changeBrand(result.brandId)
      showEvidence(result.buyerId)
      return
    }
    if(result.kind==='document'&&result.citation){
      changeBrand(result.brandId)
      showCitation(result.citation)
      return
    }
    if(result.kind==='thread'&&result.threadId){
      openRecallThread(result.brandId,result.threadId)
      return
    }
    changeBrand(result.brandId)
    setRecallResult(result)
    setWork('search')
  }
  function clearRecall(){setRecallResult(undefined)}
  function openReview(brandId:string|null,id:string){
    const target=archive.rooms.find(entry=>entry.brand.id===brandId&&entry.threads.some(item=>item.id===id))
    if(!target||!workspaceId||!pilot||planning)return false
    clearTransient()
    write({...archive,current:target.brand.id,rooms:archive.rooms.map(entry=>entry===target?{...entry,active:id}:entry)})
    setPanel('collaboration')
    return true
  }
  function saveFollowup(next:Room,label:string,event?:PilotEventName){
    saveRoom(next)
    notify(label)
    if(event)trackEvent(event,{outcome:'ok'})
  }
  function scheduleFollowup(dealId:string,dueDate:string){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    const update=deal?currentUpdate(deal):undefined
    if(!deal||!update)return false
    try{
      saveFollowup(setFollowupDate(room,deal,update.id,dueDate),t('已安排跟進','Follow-up scheduled'),'followup.scheduled')
      return true
    }catch{notify(t('未能安排跟進，請重新載入。','Could not schedule the follow-up. Reload and try again.'));return false}
  }
  function completeFollowup(dealId:string){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    if(!deal)return
    try{
      saveFollowup(finishFollowup(room,deal),t('跟進已完成','Follow-up completed'),'followup.completed')
    }catch{notify(t('未能完成跟進，請重新載入。','Could not complete the follow-up. Reload and try again.'))}
  }
  function snoozeFollowup(dealId:string){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    if(!deal)return
    try{
      saveFollowup(postponeFollowup(room,deal,1),t('已順延一日','Follow-up moved to tomorrow'),'followup.scheduled')
    }catch{notify(t('未能順延跟進，請重新載入。','Could not snooze the follow-up. Reload and try again.'))}
  }
  function logOutreach(dealId:string,channel:'email'|'whatsapp'|'call',result:FollowupOutcome,nextWorkingDays:number,reason?:OutcomeReason){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    if(!deal)return
    try{
      saveFollowup(recordOutreach(room,deal,{channel,result,nextWorkingDays,reason}),
        t('已記錄跟進結果','Outreach logged'),'followup.logged')
    }catch{notify(t('未能記錄跟進，請重新載入。','Could not log outreach. Reload and try again.'))}
  }
  function updateOpportunityFromBrief(dealId:string,stage:Stage,note:string){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    const buyer=deal&&all.find(item=>item.id===deal.buyerId)
    if(!deal||!buyer||!canWrite||isTemp||!note.trim())return false
    try{
      saveRoom(updateDealFromBrief(room,buyer,deal,stage,note,lang))
      trackEvent('opportunity.updated',{outcome:'ok',stage})
      notify(t('已更新商機','Opportunity updated'))
      return true
    }catch{notify(t('未能更新商機，請重新載入。','Could not update the opportunity. Reload and try again.'));return false}
  }
  function openFollowup(dealId:string){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    const buyer=deal&&all.find(item=>item.id===deal.buyerId)
    if(!deal||!buyer)return
    const existing=room.threads.find(item=>item.activeId===buyer.id&&
      item.plan?.assistant?.opportunity?.dealId===deal.id)
    if(existing)openThread(existing.id)
    else suggest(t('為 '+buyer.name+' 嘅商機「'+deal.name+'」準備跟進信。',
      'Prepare a follow-up for '+buyer.name+' opportunity: '+deal.name))
  }
  function openReplyThread(id:string){
    const opened=original.threads.find(item=>item.id===id)
    if(!opened)return
    clearTransient()
    setPanel('buyerReply')
    write({...archive,rooms:archive.rooms.map(r=>r.brand.id===original.brand.id?{...r,active:id}:r)})
  }
  async function mailboxStatus(){
    if(!pilot?.mailbox)throw Error('Mailbox unavailable')
    return pilot.mailbox.status()
  }
  async function startMailbox(){
    if(!pilot?.mailbox||!canWrite||isTemp||!room.enabled)throw Error('Mailbox unavailable')
    const request=++mailboxRequest.current
    if(!await pilot.checkAccess()||request!==mailboxRequest.current)throw Error('Workspace changed')
    const result=await pilot.mailbox.start(home?undefined:thread.id)
    if(request!==mailboxRequest.current)throw Error('Workspace changed')
    const url=new URL(result.authUrl)
    if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth'||
       url.searchParams.get('scope')!=='https://www.googleapis.com/auth/gmail.readonly'||
       new URL(url.searchParams.get('redirect_uri')??'').origin!==window.location.origin)throw Error('Unexpected OAuth client')
    return url.href
  }
  async function syncMailbox(){
    if(!pilot?.mailbox||!canWrite||isTemp||!room.enabled)throw Error('Mailbox unavailable')
    const request=++mailboxRequest.current
    if(!await pilot.checkAccess()||request!==mailboxRequest.current)throw Error('Workspace changed')
    const result=await pilot.mailbox.sync(brand.id)
    if(request!==mailboxRequest.current)throw Error('Workspace changed')
    saveRoom(importMailbox(room,result.items))
    return result.items.length
  }
  async function disconnectMailbox(revokeProject=false){
    if(!pilot?.mailbox||!canWrite)throw Error('Mailbox unavailable')
    mailboxRequest.current++
    setMailboxReply(undefined)
    return pilot.mailbox.disconnect(revokeProject)
  }
  function confirmMailboxEmail(itemId:string,buyerId:string){
    const item=(room.mailboxItems??[]).find(value=>value.id===itemId)
    const buyer=all.find(value=>value.id===buyerId)
    if(!item||!buyer)return
    try{saveRoom(confirmBuyerEmail(room,buyer,item.sender));notify(t('已確認買家電郵','Buyer email confirmed'))}
    catch{notify(t('未能確認買家電郵。','Could not confirm the buyer email.'))}
  }
  function dismissMailbox(itemId:string){
    const item=(room.mailboxItems??[]).find(value=>value.id===itemId)
    if(item)saveRoom(dismissMailboxItem(room,item.threadId))
  }
  function recordMailboxReply(dealId:string,outreachId:string){
    const buyer=all.find(entry=>entry.id===mailboxReply?.buyerId)
    if(!canWrite||isTemp||!pilot||!buyer||!mailboxReply||pilot.status!=='saved')return
    try{
      saveRoom(confirmReply(room,buyer,mailboxReply.itemId,dealId,outreachId))
      notify(t('已記錄買家回覆','Buyer reply recorded'))
    }catch{notify(t('請重新核對外聯紀錄。','Check the latest outreach before recording this reply.'))}
  }
  async function reviewMailbox(itemId:string){
    const item=(room.mailboxItems??[]).find(value=>value.id===itemId)
    if(!item?.buyerId||!pilot?.mailbox||!canWrite||isTemp||!room.enabled||item.state!=='review')return
    const request=++mailboxRequest.current
    try{
      if(!await pilot.checkAccess()||request!==mailboxRequest.current)return
      const message=await pilot.mailbox.thread(brand.id,item.id)
      if(request!==mailboxRequest.current)return
      if(!item.messageId||message.messageId!==item.messageId||message.threadId!==item.threadId||
          message.sender!==item.sender||message.subject!==item.subject)throw Error('Reply changed')
      setMailboxReply({buyerId:item.buyerId,text:message.text,subject:message.subject,itemId:item.id})
      setPanel('buyerReply')
    }catch{notify(t('未能開啟 Gmail 訊息。','Could not open the Gmail message.'))}
  }
  function suggest(value:string,options:string[]=[]){
    close()
    update({...thread,compose:prefill(thread.compose,value,options)})
    requestAnimationFrame(()=>composer.current?.focus())
  }
  function prepareDocumentQuestion(docId:string, question:string){
    if(isTemp)return
    const doc=(room.documents??[]).find(item=>item.id===docId)
    if(!doc||!question.trim())return
    const sourceIds=(thread.sourceIds??[]).includes(docId)?thread.sourceIds:[...(thread.sourceIds??[]),docId]
    const next={...thread,source:false,sourceIds,compose:prefill(thread.compose,question,[])}
    close()
    update(next)
    requestAnimationFrame(()=>composer.current?.focus())
  }
  function openOpportunities(buyer?:string,deal?:string){
    const label=deal?t(buyer+' 嘅商機「'+deal+'」下一步點跟進？','Recommend the next action for '+buyer+' opportunity: '+deal):
      buyer?t('查看 '+buyer+' 嘅商機','Show opportunities for '+buyer):t('睇商機','Show opportunities')
    void send(label,undefined,true)
  }
  async function send(value=thread.compose,command?:StudioCommand,keepComposer=false,replyApproval?:ReplyApproval,localOnly=false){
    const text=value.trim()
    if(!text||lock.current)return
    const startedAt=typeof performance!=='undefined'?performance.now():Date.now()
    const elapsed=()=>Math.max(0,Math.round((typeof performance!=='undefined'?performance.now():Date.now())-startedAt))
    if(pilot&&canWrite&&room.enabled&&!isTemp&&!command&&!replyApproval&&!localOnly&&!keepComposer){
      const postCall=resolvePostCall({text,buyers:all,room,lang,temporary:isTemp,role:workspaceRole})
      const proposal=postCall?undefined:resolveProposalBrief({text,buyers:all,room,lang,temporary:isTemp,role:workspaceRole,actorId:actor,context:{buyerId:thread.activeId}})
      const brief=postCall||proposal?undefined:resolveBuyerBrief({text,buyers:all,room,lang,context:briefContext(thread),
        scope:{role:workspaceRole??'owner',actorId:actor}})
      const advice=brief||postCall||proposal?undefined:resolveSalesAdvice({
        text,buyers:all,cockpit,today:singaporeDate(),role:workspaceRole??'owner',actorId:actor,
      })
      if(postCall||proposal||brief||advice){
        lock.current=true
        try{
          const next=postCall?buildPostCallTurn(prior(),postCall,text,lang):proposal?buildLocalProposalBriefTurn(prior(),proposal,text,lang):brief?buildLocalBuyerBriefTurn(prior(),brief,text,lang):buildLocalSalesTurn(prior(),advice!,text,lang)
          update(next)
          setMailboxReply(undefined)
          setRequestError(false)
          setWork(undefined)
          trackEvent('chat.sent',{mode:'rules',stage:next.stage,outcome:'ok',durationMs:elapsed()})
          if(tenantClean)recordOnboarding()
          requestAnimationFrame(()=>composer.current?.focus({preventScroll:true}))
        }finally{lock.current=false}
        return
      }
    }
    let next:Thread
    if(pilot){
      lock.current=true
      setPlanning(true)
      setRequestError(false)
      try{
        const brandDocs=(thread.sourceIds??[]).length>0
        const request={brandId:brand.id,threadId:thread.id,lang,text,brief:thread.brief,
          selected:thread.selected,source:thread.source||(command?.kind==='source'&&!brandDocs),activeId:thread.activeId,
          temporary:isTemp,mode:localOnly?'rules' as const:mode,command,replyApproval,translateEditsFor:command||replyApproval||localOnly?undefined:liveEditDraft}
        const input=JSON.stringify(request)
        if(attempt.current?.input!==input)attempt.current={input,id:crypto.randomUUID()}
        const plan=await pilot.plan({...request,clientMessageId:attempt.current.id})
        const base=command?.kind==='source'?thread:prior()
        next=plan.assistant?applyTurn(base,room,projects,lang,text,plan,canWrite,command):
          resolvePilot(base,room,projects,lang,text,plan,canWrite)
        attempt.current=undefined
      }catch(error){
        const privacy=error instanceof Error&&error.message==='go_privacy_unavailable'
        setRequestError(privacy?'privacy':true)
        trackEvent('chat.sent',{mode:localOnly?'rules':mode,stage:thread.stage,outcome:privacy?'blocked':'error',
          code:privacy?'privacy':'sync',durationMs:elapsed()})
        return
      }finally{lock.current=false;setPlanning(false)}
    }else next=handleRequest(prior(),room,projects,lang,text)
    setMailboxReply(undefined)
    update(keepComposer?{...next,compose:thread.compose}:next)
    if(pilot)trackEvent('chat.sent',{mode:localOnly?'rules':mode,stage:next.stage,outcome:'ok',durationMs:elapsed()})
    if(tenantClean)recordOnboarding()
    if(next.stage==='draft')setPanel('editor')
    else if(next.stage==='list')setPanel('drafts')
    else {setWork(undefined);requestAnimationFrame(()=>composer.current?.focus({preventScroll:true}))}
  }
  function setSource(checked:boolean){
    const next={...thread,source:checked,sourceIds:checked?[]:thread.sourceIds}
    if(checked&&pilot)next.citationVersion=source?.version
    if(!checked&&next.plan?.assistant?.document&&!next.plan.assistant.document.citation)next.plan=undefined
    update(next)
  }
  function finishSources(){
    const hasSelected=(thread.sourceIds??[]).some(id=>(room.documents??[]).some(doc=>doc.id===id))
    if(pilot&&thread.awaitingSource&&(thread.source||hasSelected)){confirmSource();return}
    close()
  }
  function confirmSource(){
    const hasSelected=(thread.sourceIds??[]).some(id=>(room.documents??[]).some(doc=>doc.id===id))
    if(!source&&!hasSelected)return
    trackEvent('source.confirmed',{outcome:'ok'})
    if(pilot&&thread.plan?.assistant){
      void send(thread.log.findLast(line=>line.by==='user')?.text??'TC-01',{kind:'source'})
      return
    }
    if(!source)return
    update(continueSource({...thread,source:true},room,projects))
    close()
  }
  function backToList(){
    update({...message(prior(),{by:'user',text:t('返回名單','Back to shortlist')}),stage:'shortlist'})
    setWork(undefined)
  }
  function resumeDraft(){
    if(!thread.working)return
    update({...message(prior(),{by:'user',text:t('繼續草稿','Continue draft')}),stage:'draft',
      activeId:thread.working.buyerId,objection:thread.working.kind==='objection',blockedBy:undefined})
    setPanel('editor')
  }
  function choose(channel?:Channel){
    const label=channel?channelLabel(channel,brand,lang):t('所有渠道','All channels')
    if(pilot){void send(label,{kind:'channel',channel});return}
    const next=chooseChannel(message(prior(),{by:'user',text:label}),pool,channel)
    update(next)
    setWork(undefined)
  }
  function showEvidence(id:string){setEvidence(id);setPanel('evidence')}
  function showCitation(citation:DocumentCitation){setEvidence(undefined);setPassageCitation(citation);setPanel('passage')}
  function showSourcePassage(){setPassageCitation(undefined);setPanel('passage')}
  function pick(buyer:Buyer,intention:'email'|'meeting'|'followup'='email',objection=false){
    setNotice('')
    if(pilot){
      const kind=intention==='meeting'?'meeting':objection?'objection':intention==='followup'?'followup':'draft'
      const instruction=kind==='meeting'?t('準備同 '+buyer.name+' 嘅會議','Prepare a meeting with '+buyer.name):
        kind==='followup'?t('跟進 '+buyer.name,'Follow up with '+buyer.name):
        kind==='objection'?t('回應 '+buyer.name+' 嘅價格疑問','Reply to the price objection from '+buyer.name):
        t('為 '+buyer.name+' 起草電郵','Draft an email for '+buyer.name)
      void send(instruction,{kind,buyerId:buyer.id})
      return
    }
    const next=message(prior(),{by:'user',text:intention==='meeting'?
      t('準備同 '+buyer.name+' 嘅會議','Prepare a meeting with '+buyer.name):
      t('為 '+buyer.name+' 起草電郵','Draft an email for '+buyer.name)})
    if(intention==='meeting'){
      update({...next,stage:'meeting',activeId:buyer.id})
      setWork(undefined)
    }else{
      const draft=prepareDraft(next,room,buyer,objection)
      update(draft)
      setPanel(draft.stage==='draft'?'editor':undefined)
    }
  }
  function setOpportunityOwner(dealId:string,ownerId:string|null){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    if(!deal||!canWrite||isTemp||!pilot)return
    if(ownerId&&!members?.some(member=>member.actorId===ownerId&&member.active))return
    try{
      saveRoom(assignOpportunityOwner(room,deal,ownerId))
      const owner=members?.find(member=>member.actorId===ownerId)?.name
      notify(owner?t('商機已分配畀 '+owner,'Opportunity assigned to '+owner):t('商機已設為未分派','Opportunity is unassigned'))
    }catch{notify(t('未能更新商機負責人。','Could not update the opportunity owner.'))}
  }
  function controlCadence(dealId:string,action:'pause'|'resume'|'skip',touch?:number,reason=''){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    if(!deal||!canWrite||isTemp)return
    try{
      const next=action==='pause'?pauseDealCadence(room,deal,reason||t('暫時暫停','Paused temporarily')):
        action==='resume'?resumeDealCadence(room,deal):skipDealCadence(room,deal,touch??0,reason||t('略過今次聯絡','Skip this touch'))
      saveRoom(next)
      notify(t('已更新節奏','Cadence updated'))
    }catch{notify(t('未能更新節奏，請重新載入。','Could not update cadence. Reload and try again.'))}
  }
  function recordSimulatedOutreach(dealId:string,result:OutreachPackage){
    const deal=room.opportunities?.find(item=>item.id===dealId)
    if(!deal||!canWrite||isTemp||!room.enabled||!result.package.simulation||result.package.sent)return
    try{
      const pkg=result.package
      const next=saveSimulationOutreach(room,deal,{threadId:pkg.threadId,draftId:pkg.draft.id,
        draftVersion:pkg.draft.version,subject:pkg.draft.subject,body:pkg.draft.body,
        approvalDigest:pkg.approvalDigest,packageDigest:result.digest,recipientEmail:pkg.recipientEmail,
        now:new Date()})
      saveRoom(next)
      notify(t('已記錄模擬外聯，未有寄出電郵','Simulation outreach recorded. No email was sent.'))
    }catch{notify(t('未能記錄模擬外聯，請重新核對批准版本。','Could not record the simulation outreach. Check the approved version.'))}
  }
  function editBrief(value:Brief){
    const {product,market,count,channel,language,email,concise}=value
    const revised=revise(thread,{product,market,count,channel,language,email,concise})
    const next=home||revised===thread?revised:message({...revised,plan:undefined,log:prior().log},{
      by:'user',text:[t('修改要求','Updated brief'),product,market,channel&&channelLabel(channel,brand,lang),t(count+' 間',count+' buyers'),
        email&&(language==='zh'?t('中文電郵','Chinese email'):t('英文電郵','English email'))].filter(Boolean).join(' · ')})
    const list=usableBuyers(room,projects,next.brief)
    const keepEditor=thread.stage==='draft'&&thread.working&&market===thread.brief.market&&channel===thread.brief.channel
    if(keepEditor){
      update({...next,activeId:thread.working?.buyerId})
      setPanel('editor')
    }else{
      const matching=eligibleBuyers(list,channel)
      const ranking=[...new Set([...next.selected,...matching.map(b=>b.id)])]
      update({...next,selected:ranking.slice(0,count),stage:matching.length?(channel||thread.stage==='shortlist'?'shortlist':'choose'):'unavailable'})
      setWork(undefined)
    }
  }
  function saveList(){
    if(!canWrite)return
    if(isTemp){notify(t('無痕對話唔會儲存名單','Temporary chats cannot save lists'));return}
    const item={threadId:thread.id,ids:thread.selected,brief:thread.brief}
    const previous=room.saved.find(entry=>entry.threadId===item.threadId)
    saveRoom({...room,saved:[item,...room.saved.filter(s=>s.threadId!==thread.id)]})
    setUndo({label:t('已儲存買家名單','Shortlist saved'),apply:current=>({
      ...current,saved:current.saved.flatMap(entry=>entry.threadId!==item.threadId?[entry]:previous?[previous]:[]),
    })})
    trackEvent('shortlist.saved',{outcome:'ok',count:thread.selected.length})
  }
  function openList(item:Room['saved'][number]){
    const base=home?room.threads.find(c=>c.id===item.threadId):message(prior(),{
      by:'user',text:t('使用已儲存嘅名單','Use the saved shortlist')})
    if(!base)return
    const {product,market,count,channel,language,email,concise}=item.brief
    const next=revise(base,{product,market,count,channel,language,email,concise})
    update({...next,plan:undefined,stage:'shortlist',selected:item.ids,activeId:undefined})
    setWork(undefined)
  }
  function storeDraft(d:Draft){
    if(!canWrite)return
    if(isTemp){notify(t('無痕對話唔會儲存草稿','Temporary chats cannot save drafts'));return}
    const demo=projectAll.some(b=>isSampleBuyer(b)&&b.id===d.buyerId)
    if(demo){
      saveRoom({...room,threads:room.threads.map(item=>item.id===thread.id
        ?{...item,working:{...d,version:0}}:item)})
      notify(t('示範草稿只保留起步對話，唔會加入已儲存工作。','Demo draft stays in the onboarding thread, not Saved work.'))
      return
    }
    const changed=saveDraft(room,d,thread.id)
    if(changed!==room){
      update({...thread,working:changed.drafts[0]},changed)
      trackEvent('draft.saved',{outcome:'ok',stage:'draft'})
    }
    if(changed===room)notify(t('已是最新版本','Already saved'))
  }
  function confirmSampleReply(subject:string,body:string){
    if(!pilot||!canWrite||isTemp||!subject.trim()||!body.trim())return
    const sampleId=DEMO_BUYER_ID
    const market=brand.market||t('目標市場','Target market')
    const sampleBuyer:Buyer={id:sampleId,name:t('示例買家','Demo buyer'),channel:'w',sample:true,
      region:{en:market,zh:market},
      signal:{en:'Sample buyer for onboarding practice only. Not a real lead.',zh:'只作起步示範嘅模擬買家，不是真實買家。'},
      question:{en:'What would help you evaluate this offering?',zh:'有咩資料可以幫你評估呢個方案？'},
      date:new Date().toISOString().slice(0,10),eligibility:'accepted',version:1}
    const manual=room.manual.some(item=>item.id===sampleId)
      ?room.manual.map(item=>item.id===sampleId?sampleBuyer:item):[...room.manual,sampleBuyer]
    const nextRoom={...room,manual,enabled:true}
    const base=start(nextRoom)
    const brief={...base.brief,product:brand.product||brand.name,market:brand.market,
      language:brand.defaultLanguage??lang,email:true,count:1}
    const draft:Draft={id:crypto.randomUUID(),date:new Date().toISOString(),version:0,
      brandId:brand.id,brandName:brand.name,buyerId:sampleId,brief,
      subject:subject.trim(),body:body.trim(),kind:'intro',buyerVersion:1}
    const title=t('起步示範 · 回覆示例買家','Getting started · Sample reply')
    const draftThread:Thread={...base,id:crypto.randomUUID(),title,stage:'draft',activeId:sampleId,
      selected:[sampleId],brief,working:draft,
      log:[{by:'user',text:t('用品牌檔案草擬回覆示例買家。','Draft a sample reply to the sample buyer from our brand profile.')}]}
    const roomWithThread={...nextRoom,threads:[draftThread,...nextRoom.threads],
      active:draftThread.id,fresh:undefined}
    const finalRoom=roomWithThread
    clearTransient()
    write({...archive,current:brand.id,
      rooms:archive.rooms.map(item=>item.brand.id===brand.id?finalRoom:item),
      onboarding:{...(archive.onboarding??{mode:'clean'}),sampleReplyDone:true}})
    recordOnboarding()
    setPanel('editor')
    notify(t('示例回覆已儲存','Sample reply saved'))
  }
  function openDraft(d:Room['drafts'][number]){
    const base=home?room.threads.find(t=>t.id===d.threadId):prior()
    if(!base)return
    const next=recallDraft(room,d,base)
    if(!next)return
    update(message({...next,plan:undefined},{by:'user',text:t('開啟草稿','Open draft')+' · '+all.find(b=>b.id===d.buyerId)?.name+' · v'+d.version}))
    setPanel('editor')
  }
  function keepMeeting(note:BuyerNote,rememberForBuyer:boolean){
    if(!canWrite||isTemp||!matchesBuyer(note,brand,active))return
    const next={...thread,meeting:note}
    if(!rememberForBuyer){update(next);return}
    if(!room.enabled||!thread.plan?.assistant?.review?.allowMemory)return
    update(next,{...room,buyerNotes:[note,...(room.buyerNotes??[]).filter(n=>n.buyerId!==note.buyerId)]})
    notify(t('已記住買家資料','Buyer memory saved'))
  }
  function forgetBuyer(id:string){
    if(!room.enabled||!canWrite||isTemp)return
    const next={...room,buyerNotes:room.buyerNotes?.filter(n=>n.buyerId!==id)}
    if(thread.meeting?.buyerId===id&&thread.plan?.assistant?.review?.kind==='recall'){
      update({...thread,meeting:undefined},next)
    }else saveRoom(next)
    notify(t('已移除買家記憶，原對話保留','Buyer memory removed. Original chats kept.'))
  }
  function useFollowup(note:BuyerNote,copy:Copy,language:Lang){
    if(!active||!canWrite||isTemp)return
    const next=adoptFollowup(room,thread,active,note,copy,language)
    if(!next)return
    update(next)
    setPanel('editor')
  }
  function addBuyer(b:Buyer){
    if(isTemp||!canWrite)return
    const custom=!projects.some(item=>item.brand.id===brand.id)
    saveRoom({...room,manual:[pilot?(custom?{...b,eligibility:'accepted' as const,version:1}:
      {...b,eligibility:'pending' as const}):b,...room.manual]})
    trackEvent('buyer.added',{outcome:'ok',count:1})
    setPanel('buyers')
  }
  function addDocument(document:BrandDocument){
    saveRoom({...room,documents:[document,...(room.documents??[])]})
    trackEvent('document.added',{outcome:'ok'})
    recordOnboarding()
  }
  async function awaitDocumentJob(id:string):Promise<BrandDocument>{
    if(!pilot)throw Error('Documents unavailable')
    for(let attempt=0;attempt<120;attempt++){
      const job=await pilot.documents.job(id)
      if(job.status==='completed'&&job.result)return job.result
      if(job.status==='failed')throw Error(job.error??'document_failed')
      await new Promise(resolve=>setTimeout(resolve,350))
    }
    throw Error('document_timeout')
  }
  async function uploadDocument(file:File){
    if(!pilot||isTemp||!canWrite||!room.enabled)throw Error(t('未能上載文件','Cannot upload this document'))
    setDocumentBusy(true);setDocumentError('')
    try{
      const job=await pilot.documents.enqueueFile(brand.id,file)
      const document=await awaitDocumentJob(job.id)
      addDocument(document);notify(t('已加入品牌文件','Brand document added'));return document
    }
    catch(error){
      setDocumentError(t('未能讀取文件。請檢查格式（PDF、DOCX、MD、TXT）。','Could not read the document. Check the format (PDF, DOCX, MD, TXT).'))
      trackEvent('document.failed',{outcome:'error',code:error instanceof Error&&/timeout/i.test(error.message)?'timeout':'document_failed'})
      throw error
    }
    finally{setDocumentBusy(false)}
  }
  async function uploadDocumentUrl(url:string){
    if(!pilot||isTemp||!canWrite||!room.enabled)throw Error(t('未能加入網頁','Cannot add this page'))
    setDocumentBusy(true);setDocumentError('')
    try{const document=await pilot.documents.extractUrl(brand.id,url);addDocument(document);notify(t('已加入品牌網頁','Brand page added'));return document}
    catch(error){
      setDocumentError(t('未能讀取網頁。只支援公開 https 頁面。','Could not read this page. Only public https pages are supported.'))
      trackEvent('document.failed',{outcome:'error',code:error instanceof Error&&/timeout/i.test(error.message)?'timeout':'document_failed'})
      throw error
    }
    finally{setDocumentBusy(false)}
  }
  async function replaceDocument(id:string,file:File){
    if(!pilot||isTemp||!canWrite||!room.enabled)throw Error(t('未能更新文件','Cannot replace this document'))
    setDocumentBusy(true);setDocumentError('')
    try{
      const job=await pilot.documents.enqueueFile(brand.id,file,id)
      const replacement=await awaitDocumentJob(job.id)
      applyDocumentReplacement(id,replacement)
      notify(t('已更新文件版本','Brand document version updated'))
      return replacement
    }catch(error){
      setDocumentError(t('未能讀取文件。請檢查格式（PDF、DOCX、MD、TXT）。','Could not read the document. Check the format (PDF, DOCX, MD, TXT).'))
      trackEvent('document.failed',{outcome:'error',code:error instanceof Error&&/timeout/i.test(error.message)?'timeout':'document_failed'})
      throw error
    }
    finally{setDocumentBusy(false)}
  }
  async function replaceDocumentUrl(id:string,url:string){
    if(!pilot||isTemp||!canWrite||!room.enabled)throw Error(t('未能更新網頁','Cannot replace this page'))
    setDocumentBusy(true);setDocumentError('')
    try{
      const replacement=await pilot.documents.replaceUrl(brand.id,id,url)
      applyDocumentReplacement(id,replacement)
      notify(t('已更新網頁版本','Brand page version updated'))
      return replacement
    }catch(error){
      setDocumentError(t('未能讀取網頁。只支援公開 https 頁面。','Could not read this page. Only public https pages are supported.'))
      trackEvent('document.failed',{outcome:'error',code:error instanceof Error&&/timeout/i.test(error.message)?'timeout':'document_failed'})
      throw error
    }
    finally{setDocumentBusy(false)}
  }
  function applyDocumentReplacement(id:string,replacement:BrandDocument){
    const documents=(room.documents??[]).map(doc=>doc.id===id?replacement:doc)
    const answer=thread.plan?.assistant?.document
    const citations=answer?.citations??(answer?.citation?[answer.citation]:[])
    if(citations.some(citation=>citation.docId===id)){
      update({...thread,plan:undefined,stage:'blocked',blockedBy:'stale'},{...room,documents})
    }else saveRoom({...room,documents})
  }
  function toggleDocument(id:string){
    if(isTemp){notify(t('無痕對話唔會使用品牌文件','Temporary chats do not use brand documents'));return}
    const docs=room.documents??[]
    if(!docs.some(doc=>doc.id===id))return
    const currentIds=(thread.sourceIds??[]).filter(item=>docs.some(doc=>doc.id===item))
    if(!currentIds.includes(id)&&currentIds.length>=20){notify(t('每次最多可選 20 份文件','Select up to 20 documents'));return}
    const sourceIds=currentIds.includes(id)?currentIds.filter(item=>item!==id):[...currentIds,id]
    update({...thread,source:false,sourceIds})
  }
  function removeDocument(id:string){
    if(!canWrite||isTemp)return
    const nextRoom={...room,documents:(room.documents??[]).filter(item=>item.id!==id)}
    if(thread.sourceIds?.includes(id)){
      const sourceIds=thread.sourceIds.filter(item=>item!==id)
      update({...thread,sourceIds,awaitingSource:false},nextRoom)
    }else saveRoom(nextRoom)
    notify(t('已移除品牌文件','Brand document removed'))
  }
  async function searchDocuments(query:string){
    if(!pilot||isTemp||!query.trim())return []
    const docs=room.documents??[]
    const selected=(thread.sourceIds??[]).filter(id=>docs.some(doc=>doc.id===id))
    return pilot.documents.search(brand.id,query,selected.length?selected:undefined)
  }
  function reviewDecision(input:{itemKey?:string;kind:ReviewDecision['kind'];action:ReviewDecision['action'];
    targetId?:string;targetVersion?:number
    learningEvidence?:LearningEvidence
    assignedActorId?:string|null;reason?:string}):ReviewDecision|undefined{
    if(!input.itemKey)return undefined
    return {
      id:'review-'+crypto.randomUUID(),itemKey:input.itemKey,kind:input.kind,action:input.action,
      ...(input.targetId?{targetId:input.targetId,targetVersion:input.targetVersion}:{}),
      ...(input.learningEvidence?{learningEvidence:input.learningEvidence}:{}),
      ...(input.assignedActorId?{assignedActorId:input.assignedActorId}:{}),
      ...(input.reason?.trim()?{reason:input.reason.trim().slice(0,240)}:{}),
      date:new Date().toISOString(),actorId:actor,
    }
  }
  function updateDocumentMetadata(id:string,patch:Partial<Pick<BrandDocument,'role'|'owner'|'reviewBy'>>,
    decision?:{itemKey?:string;kind:ReviewDecision['kind'];action:ReviewDecision['action'];reason?:string}){
    if(!canWrite||isTemp)return
    const document=room.documents?.find(doc=>doc.id===id)
    if(!document)return
    const recorded=decision?reviewDecision({...decision,targetId:id,targetVersion:document.version}):undefined
    saveRoom({...room,documents:(room.documents??[]).map(doc=>doc.id===id?{...doc,...patch}:doc),
      ...(recorded?{reviewDecisions:[...(room.reviewDecisions??[]),recorded]}: {})})
  }
  function setDocumentRole(id:string,role:KnowledgeRole){updateDocumentMetadata(id,{role})}
  function saveKnowledgeEntry(entry:KnowledgeEntry,decision?:{itemKey?:string;kind:ReviewDecision['kind'];
    action:ReviewDecision['action'];reason?:string;learningEvidence?:LearningEvidence},options?:{allowSourceChange?:boolean}){
    if(!canWrite||isTemp||!room.enabled)return false
    const existing=room.knowledgeEntries?.find(item=>item.id===entry.id)
    const edited=!existing||existing.title!==entry.title||existing.body!==entry.body||
      existing.role!==entry.role||existing.sensitive!==entry.sensitive||existing.suggestedFrom!==entry.suggestedFrom
    const contentEdited=!existing||existing.title!==entry.title||existing.body!==entry.body||
      existing.role!==entry.role||existing.sensitive!==entry.sensitive
    let variantGroupVersion=entry.variantGroupVersion
    if(existing?.variantGroupId&&contentEdited&&existing.status==='approved'){
      const groupEntries=(room.knowledgeEntries??[]).filter(item=>item.variantGroupId===existing.variantGroupId)
      const maxVersion=Math.max(existing.variantGroupVersion??1,
        ...groupEntries.map(item=>item.variantGroupVersion??1))
      const explicit=entry.variantGroupVersion
      const catchingUp=typeof explicit==='number'&&explicit>(existing.variantGroupVersion??1)
        &&explicit<=maxVersion
      variantGroupVersion=catchingUp?explicit:maxVersion+1
    }
    const candidate={...entry,
      ...(existing?.variantGroupId&&!entry.variantGroupId?{variantGroupId:existing.variantGroupId}:{}),
      ...(existing?.language&&!entry.language?{language:existing.language}:{}),
      ...(variantGroupVersion!==undefined?{variantGroupVersion}:{}),
      authorId:edited||options?.allowSourceChange?actor:existing.authorId,
      version:(existing?.version??0)+1}
    const stored=options?.allowSourceChange?candidate:preserveKnowledgeProvenance(existing,candidate)
    const recorded=decision?reviewDecision({...decision,targetId:entry.id,targetVersion:stored.version}):undefined
    saveRoom({...room,knowledgeEntries:existing
      ?(room.knowledgeEntries??[]).map(item=>item.id===entry.id?stored:item)
      :[...(room.knowledgeEntries??[]),stored],
      ...(recorded?{reviewDecisions:[...(room.reviewDecisions??[]),recorded]}: {})})
    trackEvent('knowledge.updated',{outcome:'ok'})
    notify(t('已更新品牌知識','Brand knowledge updated'))
    return true
  }
  function recordKnowledgeReviewDecision(input:{itemKey:string;kind:ReviewDecision['kind'];action:ReviewDecision['action'];
    assignedActorId?:string|null;reason?:string;targetId?:string;targetVersion?:number;
    learningEvidence?:LearningEvidence}){
    if(!canWrite||isTemp||!room.enabled)return false
    const decision=reviewDecision(input)
    if(!decision)return false
    saveRoom({...room,reviewDecisions:[...(room.reviewDecisions??[]),decision]})
    return true
  }
  function prepareLearningProposal(learning: LearningProposal):boolean{
    if(!canWrite||isTemp||!room.enabled)return false
    if(workspaceRole&&workspaceRole!=='owner'){
      notify(t('只有工作區擁有人可以處理學習建議。','Only a workspace owner can act on learning proposals.'))
      return false
    }
    const evidence=learning.evidence
    if(evidence.source==='outcome_stage'){
      const gap=evidence.gap
      if(room.playbookProposal||!gap||!gapsFor(brandPlaybook(brand)).includes(gap)){
        notify(t('已有待審閱 Playbook 提案，或呢個資格問題已不適用。','A Playbook proposal is already waiting, or this qualification gap no longer applies.'))
        return false
      }
      if((evidence.playbookVersion??null)!==(brand.playbookConfig?.version??null)){
        notify(t('Playbook 版本已更新，請重新載入建議。','The Playbook version changed; reload the proposal.'))
        return false
      }
      const draft=playbookDraftFromBrand(brand,lang)
      const nextQuestion={
        en:`${gaps[gap].en}: what specific evidence or confirmation is needed before moving this opportunity forward?`,
        zh:`${gaps[gap].zh}：推進呢個商機之前，需要咩具體證據或確認？`,
      }
      const version=nextPlaybookVersion(brand,room.playbookHistory??[])
      const config=publishablePlaybookDraft(
        {...draft,gapQuestions:{...draft.gapQuestions,[gap]:nextQuestion}},
        version,actor,new Date().toISOString(),
      )
      const proposal:PlaybookProposal={
        id:'playbook-proposal-'+crypto.randomUUID(),
        baseVersion:brand.playbookConfig?.version??null,
        config,
        authorId:actor,
        authorName:user,
        createdAt:new Date().toISOString(),
        note:t('由學習建議準備的資格問題修訂','Qualification question revision prepared from a learning proposal'),
      }
      const decision=reviewDecision({itemKey:learning.key,kind:'learning',action:'resolved',
        targetId:proposal.id,targetVersion:version,learningEvidence:evidence})
      if(!decision)return false
      saveRoom({...room,playbookProposal:proposal,
        reviewDecisions:[...(room.reviewDecisions??[]),decision]})
      notify(t('已準備未發佈 Playbook 修訂；擁有人仍需審閱及發佈。','Unpublished Playbook revision prepared; an owner must still review and publish it.'))
      return true
    }
    if(evidence.sourceId){
      const entries=room.knowledgeEntries??[]
      const source=entries.find(entry=>entry.id===evidence.sourceId)
      const language=evidence.language
      if(!source||!language||source.status!=='approved'||source.retiredAt||source.language===language){
        notify(t('來源答案已更改，未能準備語言草稿。','The source answer changed; could not prepare the language draft.'))
        return false
      }
      const groupId=source.variantGroupId??'knowledge-group-'+crypto.randomUUID()
      const groupEntries=source.variantGroupId
        ?entries.filter(entry=>entry.variantGroupId===source.variantGroupId&&entry.status!=='expired')
        :[]
      if(groupEntries.some(entry=>entry.language===language)){
        notify(t('目標語言版本已存在。','A variant in that language already exists.'))
        return false
      }
      const groupVersion=Math.max(1,source.variantGroupVersion??1,
        ...groupEntries.map(entry=>entry.variantGroupVersion??1))
      const linkedSource=source.variantGroupId?source:{
        ...source,language:source.language??(language==='zh'?'en':'zh'),
        variantGroupId:groupId,variantGroupVersion:groupVersion,
      }
      const variant:KnowledgeEntry={
        id:'knowledge-'+crypto.randomUUID(),role:source.role,language,
        title:source.title,body:source.body,...(source.owner?{owner:source.owner}:{}),
        reviewBy:renewalDate(singaporeDate()),sensitive:source.sensitive,status:'in_review',
        version:1,authorId:actor,variantGroupId:groupId,variantGroupVersion:groupVersion,
      }
      const decision=reviewDecision({itemKey:learning.key,kind:'learning',action:'resolved',
        targetId:variant.id,targetVersion:variant.version,learningEvidence:evidence})
      if(!decision)return false
      saveRoom({...room,
        knowledgeEntries:entries.map(entry=>entry.id===source.id?linkedSource:entry).concat(variant),
        reviewDecisions:[...(room.reviewDecisions??[]),decision]})
      notify(t('已建立未發佈語言草稿，仍需品牌批准。','Unpublished language draft created; brand approval is still required.'))
      return true
    }
    notify(t('請填寫答案內容，再送交品牌審閱。','Enter the answer content before sending it for brand review.'))
    return false
  }
  function promoteKnowledgeEntry(sourceBrandId:string,knowledgeId:string){
    if(!canWrite||isTemp||!room.enabled)return
    const sourceRoom=archive.rooms.find(item=>item.brand.id===sourceBrandId)
    const source=sourceRoom?.knowledgeEntries?.find(item=>item.id===knowledgeId)
    if(!sourceRoom||!source||source.status!=='approved'||source.retiredAt
      ||(source.reviewBy&&source.reviewBy<singaporeDate()))return
    const duplicate=(room.knowledgeEntries??[]).find(item=>item.status!=='expired'&&(
      (item.sourceBrandId===sourceRoom.brand.id&&item.sourceKnowledgeId===source.id)
      ||(source.variantGroupId&&item.variantGroupId===source.variantGroupId
        &&item.language===source.language)))
    if(duplicate){
      notify(source.variantGroupId&&duplicate.sourceKnowledgeId!==source.id
        ?t('目標品牌已有相同語言版本。','The target brand already has a variant in this language.')
        :duplicate.sourceKnowledgeVersion!==source.version
          ?t('已有較舊副本，請喺重用面板更新。','An older target copy exists; update it from the reuse panel.')
          :t('呢個來源版本已經喺品牌知識庫。','This source version is already in the brand library.'))
      return
    }
    const entry:KnowledgeEntry={
      id:'knowledge-'+crypto.randomUUID(),role:source.role,title:source.title,body:source.body,
      ...(source.language?{language:source.language}:{}),
      ...(source.variantGroupId?{variantGroupId:source.variantGroupId}:{}),
      ...(source.variantGroupVersion!==undefined?{variantGroupVersion:source.variantGroupVersion}:{}),
      reviewBy:renewalDate(singaporeDate()),sensitive:source.sensitive,
      status:'draft',version:1,authorId:actor,sourceBrandId:sourceRoom.brand.id,
      sourceBrandName:sourceRoom.brand.name,sourceKnowledgeId:source.id,
      sourceKnowledgeVersion:source.version,importedAt:new Date().toISOString(),
    }
    saveRoom({...room,knowledgeEntries:[...(room.knowledgeEntries??[]),entry]})
    notify(t('已建立待目標品牌審閱嘅匯入草稿','Imported draft created for target-brand review'))
    return entry.id
  }
  function updateKnowledgeFromSource(entryId:string,itemKey:string){
    if(!canWrite||isTemp||!room.enabled)return false
    const entry=room.knowledgeEntries?.find(item=>item.id===entryId)
    if(!entry||entry.status!=='approved'||!entry.sourceBrandId||!entry.sourceKnowledgeId)return false
    const sourceRoom=archive.rooms.find(item=>item.brand.id===entry.sourceBrandId)
    const source=sourceRoom?.knowledgeEntries?.find(item=>item.id===entry.sourceKnowledgeId)
    const today=singaporeDate()
    const sourceExpired=Boolean(source?.reviewBy&&source.reviewBy<today)
    if(!sourceRoom||!source||source.status!=='approved'||source.retiredAt||sourceExpired
      ||source.version<=(entry.sourceKnowledgeVersion??0))return false
    const now=new Date().toISOString()
    const history=[
      ...(entry.sourceHistory??[]),
      {
        sourceBrandId:entry.sourceBrandId,
        sourceBrandName:entry.sourceBrandName??sourceRoom.brand.name,
        sourceKnowledgeId:entry.sourceKnowledgeId,
        sourceKnowledgeVersion:entry.sourceKnowledgeVersion??1,
        importedAt:entry.importedAt??now,
        targetVersion:entry.version,
        ...(entry.approvedBy?{approvedBy:entry.approvedBy}:{}),
        ...(entry.approvedAt?{approvedAt:entry.approvedAt}:{}),
        replacedAt:now,
      },
    ]
    const groupId=source.variantGroupId??entry.variantGroupId
    const groupEntries=groupId
      ?(room.knowledgeEntries??[]).filter(item=>item.variantGroupId===groupId):[]
    const nextGroupVersion=groupId?Math.max(1,
      ...groupEntries.map(item=>item.variantGroupVersion??1),
      source.variantGroupVersion??1)+1:undefined
    const next:KnowledgeEntry={
      ...entry,role:source.role,title:source.title,body:source.body,sensitive:source.sensitive,
      ...(source.language?{language:source.language}:{}),
      ...(source.variantGroupId?{variantGroupId:source.variantGroupId}:{}),
      ...(nextGroupVersion!==undefined?{variantGroupVersion:nextGroupVersion}:{}),
      sourceBrandId:sourceRoom.brand.id,sourceBrandName:sourceRoom.brand.name,
      sourceKnowledgeId:source.id,sourceKnowledgeVersion:source.version,importedAt:now,
      sourceHistory:history,status:'draft',reviewBy:renewalDate(today),
      approvedBy:undefined,approvedAt:undefined,retiredAt:undefined,retiredBy:undefined,
      supersededByKnowledgeId:undefined,
    }
    const ok=saveKnowledgeEntry(next,{
      itemKey,kind:'knowledge',action:'edited',
      reason:t(`由來源 v${source.version} 建立更新草稿`,`Updated draft created from source v${source.version}`),
    },{allowSourceChange:true})
    if(ok)notify(t('已由最新來源建立更新草稿，仍需目標品牌批准。','Updated draft created from the latest source; target-brand approval is still required.'))
    return ok
  }
  function createKnowledgeVariant(entryId:string,language:Lang){
    if(!canWrite||isTemp||!room.enabled)return
    const existing=room.knowledgeEntries?.find(item=>item.id===entryId)
    if(!existing||existing.status==='expired')return
    const existingLanguage=existing.language??(language==='zh'?'en':'zh')
    if(existingLanguage===language)return
    const groupEntries=(room.knowledgeEntries??[]).filter(item=>item.status!=='expired'
      &&item.variantGroupId&&item.variantGroupId===existing.variantGroupId)
    if(existing.variantGroupId&&groupEntries.some(item=>item.language===language)){
      notify(t('目標品牌已有相同語言版本。','The target brand already has a variant in this language.'))
      return
    }
    const groupId=existing.variantGroupId??'knowledge-group-'+crypto.randomUUID()
    const maxVersion=Math.max(1,existing.variantGroupVersion??1,
      ...groupEntries.map(item=>item.variantGroupVersion??1))
    const linkedExisting=existing.variantGroupId?existing:{
      ...existing,language:existingLanguage,variantGroupId:groupId,
      variantGroupVersion:maxVersion,
    }
    const variant:KnowledgeEntry={
      id:'knowledge-'+crypto.randomUUID(),role:existing.role,title:existing.title,body:existing.body,
      reviewBy:renewalDate(singaporeDate()),sensitive:existing.sensitive,status:'draft',version:1,
      authorId:actor,language,variantGroupId:groupId,variantGroupVersion:maxVersion,
    }
    saveRoom({...room,knowledgeEntries:(room.knowledgeEntries??[])
      .map(item=>item.id===existing.id?linkedExisting:item).concat(variant)})
    notify(t('已建立語言版本草稿，修改後仍需品牌批准。','Language variant draft created; edit it and keep brand approval required.'))
    return variant.id
  }
  function retireKnowledgeEntry(entryId:string,supersededByKnowledgeId?:string){
    if(!canWrite||isTemp||!room.enabled)return false
    const entry=room.knowledgeEntries?.find(item=>item.id===entryId)
    if(!entry||entry.status!=='approved')return false
    const now=new Date().toISOString()
    return saveKnowledgeEntry({...entry,status:'expired',retiredAt:now,retiredBy:actor,
      ...(supersededByKnowledgeId?{supersededByKnowledgeId}:{})},{
      itemKey:`retired:${entry.id}:${entry.version}`,kind:'knowledge',action:'retired',
      reason:t('已停用或取代','Retired or superseded'),
    })
  }
  function resumeEdit(id:string){
    if(!canWrite||planning)return
    const recovered=restoreEdit(room,thread,id)
    if(!recovered)return
    update(recovered)
    setPanel('editor')
  }
  function showPrepared(email:PreparedEmail){
    if(!thread.plan?.assistant?.emails.includes(email))return
    const next=openPrepared(thread,room,projects,email,canWrite)
    update(next)
    setPanel(next.stage==='draft'?'editor':undefined)
  }
  const canUndoChange=Boolean(undo)&&canWrite&&!isTemp&&!planning&&(!pilot||pilot.status==='saved')
  return {lang,t,room,archive,project,brand,thread,home,all,sampleBuyer,pool,available,selected,active,source,
    path,pilotEvents,trackEvent,clearPilotEvents,resetPilotActivity,lastChange,canUndoChange,pilotLogScope:key,assignedPilotCode,
    onboarding,tenantClean,demoActive,hasSourcedAnswer,openDemo,exitDemo,saveOnboardingProfile,
    prepareDocumentQuestion,confirmSampleReply,
    mode,setMode,simple,setSimple,showPrepared,liveAvailable,liveEditDraft,cockpit,workspace,workspaceId,workspaceName,workspaceRole,workspaces,members,
    unreadNotifications,refreshNotifications,
    pilot,models,canWrite,planning,requestError,personal,setPersonal,setSource,finishSources,confirmSource,
    evidence,passageCitation,showCitation,showSourcePassage,panel,setPanel,close,failed,isTemp,saved,notice,undo,undoLast,composer,tail,
    projects,recallResult,clearRecall,openRecall,openRecallThread,resumeBoundThread,
    update,changeBrand,setLang,createBrand,editBrand,editPlaybook,setMemories,enable,accept,openThread,openReview,
    playbookSeed:playbookSeeds[brand.id],submitPlaybookProposal,approvePlaybookProposal,rejectPlaybookProposal,
    withdrawPlaybookProposal,migratePlaybookDeals,savePlaybookTemplate,deletePlaybookTemplate,importPlaybookTemplates,
    createBrandFromTemplate,
    createBrandDraft,exportBrandKit,importBrandKit,
    newChat,privacy,suggest,send,choose,showEvidence,pick,editBrief,saveList,openList,openDraft,openOpportunities,
    scheduleFollowup,completeFollowup,snoozeFollowup,logOutreach,updateOpportunityFromBrief,recordSimulatedOutreach,openFollowup,openReplyThread,
    setOpportunityOwner,controlCadence,
    mailboxStatus,startMailbox,syncMailbox,disconnectMailbox,confirmMailboxEmail,dismissMailbox,reviewMailbox,
    mailboxReply,recordMailboxReply,
    documents:room.documents??[],documentBusy,documentError,uploadDocument,uploadDocumentUrl,
    replaceDocument,replaceDocumentUrl,
    actorId:actor,toggleDocument,removeDocument,searchDocuments,setDocumentRole,updateDocumentMetadata,saveKnowledgeEntry,
    recordKnowledgeReviewDecision,prepareLearningProposal,promoteKnowledgeEntry,updateKnowledgeFromSource,createKnowledgeVariant,retireKnowledgeEntry,
    storeDraft,addBuyer,keepMeeting,forgetBuyer,useFollowup,notify,work,backToList,resumeDraft,resumeEdit}
}
