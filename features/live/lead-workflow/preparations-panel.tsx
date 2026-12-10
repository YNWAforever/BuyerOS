'use client';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import {reviewOrigin,reviewReturnPath} from '../review-location';
import {LeadLink} from './link';
import {PreparationCompanyPicker} from './company-picker';
import {DraftDirtyDialog,type DirtyDecision} from '../draft-dirty-guard';
import type {components} from '@/services/generated/buyeros-api';
import {useWorkspaceSession,useSessionSnapshot} from '@/features/providers/workspace-session';
import {LiveCancelled,describeLiveError} from '@/services/live/client';
import {loadLeadCase,listLeadReviews,type LeadCaseView,type LeadReviewRecord} from '@/services/live/lead-workflow';
import {loadDraftContext} from '@/services/live/drafts';
import {getLeadPreparation,loadLeadPreparations,listLeadPreparationRevisions,preparationPath,readPreparationLink,type LeadPreparation,type LeadPreparationInput,type LeadPreparationOrigin,type LeadPreparationRevision} from '@/services/live/lead-preparations';
import type {LeadIntentReceipt} from '@/services/live/lead-intents';
import {liveZh} from '../locale';
import {createOperationClient} from '@/services/live/operations';
import {leadContext} from '@/services/live/lead-context';
import {useLeadOperation,LeadRecovery} from './operation';
import {leadText,safeLeadUrl,leadTime,type LeadLocale} from './copy';

const actions=['preparation.create','preparation.revise','preparation.review','preparation.archive','preparation.request_review'] as const;
export function LeadPreparationsPanel({locale,canEdit,canReview,canStartCampaign=false,reviewQueue=false}:{locale:LeadLocale;canEdit:boolean;canReview:boolean;canStartCampaign?:boolean;reviewQueue?:boolean}){
  const {session}=useWorkspaceSession(),snapshot=useSessionSnapshot();
  const locationSearch=useSearchParams().toString();
  const [link,setLink]=useState<ReturnType<typeof readPreparationLink>|null>(null);
  const buyer=link?.buyer??'';
  const origin=reviewQueue?reviewOrigin(new URLSearchParams(locationSearch),snapshot.scope,buyer):undefined;
  const t=(value:string)=>leadText(locale,value);
  useEffect(()=>{
    const frame=requestAnimationFrame(()=>setLink(readPreparationLink(window.location.search)));
    return()=>cancelAnimationFrame(frame);
  },[snapshot.identity,locationSearch]);
  function chooseBuyer(id:string){void session.transition(async()=>{
    const url=new URL(window.location.href);
    for(const key of ['buyer','discussion','discussion_version','preparation','revision','return_buyer','return_position'])url.searchParams.delete(key);
    if(id)url.searchParams.set('buyer',id);
    setLink(readPreparationLink(url.search));
    window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);
  });}
  return <section id="outreach-preparations" className="panel" aria-label={t('Lead preparations')}>
    <h2>{t('Lead preparations')}</h2>
    {origin&&<LeadLink href={reviewReturnPath(snapshot.scope,origin)}>{preparationText(locale,'Back to review queue')}</LeadLink>}
    <p>{t('Sending: disabled')}</p>
    <p>{t('Unsubmitted preparation edits are not retained after session expiry. Save your preparation before your session ends.')}</p>
    <p>{t('Content review is separate from formal sending approval.')}</p>
    <PreparationCompanyPicker buyerId={buyer} onSelect={chooseBuyer} locale={locale}/>
    {buyer&&link?.revision&&link.preparation?<PinnedPreparation key={`${snapshot.identity}:${link.preparation}:${link.revision}`}
      buyerId={buyer} preparationId={link.preparation} revisionId={link.revision} locale={locale} canStartCampaign={canStartCampaign}/>:
      buyer&&<PreparationEditor key={`${snapshot.identity}:${buyer}:${link?.discussion??link?.preparation??''}`} buyerId={buyer}
        origin={link?.origin??null} discussionId={link?.discussion??null} initialId={link?.preparation??null}
        locale={locale} canEdit={canEdit} canReview={canReview} canStartCampaign={canStartCampaign}/>}
  </section>;
}
function PreparationEditor({buyerId,locale,canEdit,canReview,canStartCampaign,origin,discussionId,initialId}:{
  buyerId:string;locale:LeadLocale;canEdit:boolean;canReview:boolean;canStartCampaign:boolean;origin:LeadPreparationOrigin|null;discussionId:string|null;initialId:string|null;
}){
  const {client,session}=useWorkspaceSession();
  const [rows,setRows]=useState<LeadPreparation[]>([]),[selected,setSelected]=useState(''),[data,setData]=useState<LeadPreparation|null>(null);
  const [context,setContext]=useState<Awaited<ReturnType<typeof loadDraftContext>>|null>(null),[lead,setLead]=useState<LeadCaseView|null>(null);
  const [docs,setDocs]=useState<components['schemas']['OfferDocument'][]>([]);
  const [facts,setFacts]=useState<string[]>([]),[subject,setSubject]=useState(''),[body,setBody]=useState('');
  const [creating,setCreating]=useState(false);
  const selectionEpoch=useRef(0),mounted=useRef(false);
  const browseId=useRef(initialId);
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const [language,setLanguage]=useState<'en'|'zh-HK'>(locale),[reason,setReason]=useState(''),[confirm,setConfirm]=useState(false),[error,setError]=useState('');
  const [history,setHistory]=useState<components['schemas']['LeadPreparationRevisionView'][]>([]),[historyTotal,setHistoryTotal]=useState(0);
  const [offset,setOffset]=useState(0),[total,setTotal]=useState(0);
  const [targetReviews,setTargetReviews]=useState<LeadReviewRecord[]>([]),[targetReview,setTargetReview]=useState('');
  const [loadingSources,setLoadingSources]=useState(false);
  const [choosing,setChoosing]=useState(false),choice=useRef<((decision:DirtyDecision)=>void)|null>(null);
  const dirtyNow=useRef(false),unloadPending=useRef(false);
  const confirmed=useRef<LeadPreparation|null>(null);
  const guardHandler=useRef<(proceed:()=>Promise<void>)=>Promise<boolean>>(async()=>false);
  useEffect(()=>session.registerTransitionGuard(proceed=>guardHandler.current(proceed),()=>dirtyNow.current),[session]);
  useEffect(()=>session.subscribeBeforeClear(()=>{if(dirtyNow.current)session.markPreparationEditsCleared();}),[session]);
  useEffect(()=>()=>choice.current?.('cancel'),[]);
  function decide(value:DirtyDecision){const resolve=choice.current;choice.current=null;setChoosing(false);resolve?.(value);}
  const t=(value:string)=>preparationText(locale,value);
  function show(row:LeadPreparation|null){
    selectionEpoch.current++;dirtyNow.current=false;confirmed.current=row;browseId.current=row?.id??null;
    setCreating(false);setReason('');setData(row);setSelected(row?.id??'');setSubject(row?.content?.subject??'');setBody(row?.content?.body??'');
    setLanguage(row?.content?.language??locale);setConfirm(false);setHistory([]);setHistoryTotal(0);
    setFacts((row?.content?.product_fact_refs??[]).map(fact=>fact.id));
    if(row)setTargetReview(row.content?.lead_review_id??'none');
    else setTargetReview(value=>value||'none');
  }
  const refresh=useCallback(async()=>{
    const identity=session.identity(),ctx=leadContext(session);
    setLoadingSources(true);
    try{
    const reviews:LeadReviewRecord[]=[];
    const readTargets=async()=>{
      for(let start=0;;){
        const page=await listLeadReviews(client,session,buyerId,start,100,undefined,'draft_preparation');
        reviews.push(...page.items);
        if(reviews.length>=page.total)break;
        if(!page.items.length)throw new Error('Incomplete purchasing review history');
        start=reviews.length;
      }
    };
    const [page,current,product,documents]=await Promise.all([
      loadLeadPreparations(client,session,buyerId,offset,20,undefined,discussionId??undefined),loadLeadCase(client,session,buyerId),
      loadDraftContext(client,session,buyerId),createOperationClient(client).requestOperation('listOfferDocuments',{
        path:{workspace_id:ctx.workspace,project_id:ctx.project},query:{offset:0,limit:100},
      },ctx),readTargets(),
    ]);
    if(!mounted.current||!session.isCurrent(identity))return;
    setRows(page.items);setTotal(page.total);setLead(current);setContext(product);setDocs(documents.items);setTargetReviews(reviews);setError('');
    if(!page.items.length)setTargetReview(value=>value||(reviews.some(row=>!row.redacted&&row.id===current.reviews.at(-1)?.id)?current.reviews.at(-1)!.id:'none'));
    return page.items;
    }finally{if(session.isCurrent(identity))setLoadingSources(false);}
  },[client,session,buyerId,offset,discussionId]);
  async function findPreparation(id:string,values:LeadPreparation[],version?:number){
    const identity=session.identity();
    const row=values.find(item=>item.id===id)??await getLeadPreparation(client,session,id);
    const scope=session.current();
    if(!mounted.current||!session.isCurrent(identity))throw new LiveCancelled('scope changed');
    if(row.id!==id||row.buyer_id!==buyerId||row.workspace_id!==scope.workspace||row.project_id!==scope.project||
        version!==undefined&&row.version<version)throw new Error('Preparation readback did not match the original target.');
    return row;
  }
  async function readback(receipt?:LeadIntentReceipt){
    if(receipt&&receipt.resource_type!=='lead_preparation')throw new Error('Preparation readback did not match the original target.');
    const targetId=receipt?.resource_id??browseId.current;
    const values=await refresh();if(!values)throw new LiveCancelled('scope changed');
    const row=targetId?await findPreparation(targetId,values,receipt?.resource_version):values[0]??null;
    show(row);
    if(receipt&&row&&discussionId){
      const url=new URL(window.location.href),link=readPreparationLink(url.search);
      if(url.pathname==='/app/outreach'&&link.buyer===buyerId&&link.discussion===discussionId){
        url.searchParams.set('preparation',row.id);
        window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);
      }
    }
  }
  const operation=useLeadOperation(buyerId,actions,readback,locale);
  useEffect(()=>{
    let active=true;
    void Promise.resolve().then(refresh).then(async values=>{
      if(!active||!values)return;
      const id=browseId.current;
      const row=id?await findPreparation(id,values):values[0]??null;
      if(active)show(row);
    }).catch(cause=>{if(active&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return()=>{active=false;};
  // Preserve the exact target across list pages and never apply a late page after unmount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[refresh]);
  const approved=context?.icp?.offer_facts.filter(fact=>fact.approved)??[];
  const blocked=loadingSources||operation.busy||operation.historyBlocked||operation.unknown||operation.pending.length>0;
  const currentTargets=new Map<string,LeadReviewRecord>();
  for(const row of targetReviews){
    const key=`${row.person_id}:${row.contact_id??''}`;
    if(!currentTargets.has(key))currentTargets.set(key,row);
  }
  const choices=[...currentTargets.values()].filter(row=>!row.redacted);
  const storedReview=targetReviews.find(row=>row.id===data?.content?.lead_review_id);
  if(storedReview&&!storedReview.redacted&&!choices.some(row=>row.id===storedReview.id))choices.unshift(storedReview);
  const chosen=targetReviews.find(row=>row.id===targetReview&&!row.redacted);
  const dirty=Boolean(data?.content&&(subject!==data.content.subject||body!==data.content.body||
    language!==data.content.language||JSON.stringify(facts)!==JSON.stringify((data.content.product_fact_refs??[]).map(f=>f.id))||
    targetReview!==(data.content.lead_review_id??'none')))||creating&&Boolean(subject.trim()||body.trim());
  const caveat=docs.some(doc=>doc.status!=='ready'||doc.extraction_metadata?.classification==='image_only'||
    (doc.extraction_metadata?.text_slide_count!==undefined&&doc.extraction_metadata?.slide_count!==undefined&&doc.extraction_metadata.text_slide_count<doc.extraction_metadata.slide_count));
  function input(empty=false):LeadPreparationInput{
    const review=chosen,icp=context?.icp;
    return {person_id:review?.person_id??null,contact_id:review?.contact_id??null,
      subject:empty?'':subject,body:empty?'':body,language,
      product_fact_refs:icp&&context?approved.filter(fact=>empty||facts.includes(fact.id)).map(fact=>({
        id:fact.id,icp_version_id:icp.id,icp_content_hash:icp.content_hash,offer_revision:context.project.offer_revision,
      })):[],observation_ids:review?.observation_ids??[],lead_review_id:review?.id??null,
      company_source_check_ids:lead?.source_check_ids.slice(0,10)??[],previous_revision_id:data?.revision_id??null};
  }
  async function create(){
    return operation.run({action:'preparation.create',buyer_id:buyerId,payload:{...input(!creating),previous_revision_id:null,
      ...(origin?{origin_discussion:origin}:{})}},'Preparation saved.');
  }
  async function save(){
    if(!canEdit)return false;
    if(creating)return subject.trim()&&body.trim()?create():false;
    if(!data)return false;
    return operation.run({action:'preparation.revise',buyer_id:buyerId,target_id:data.id,expected_version:data.version,payload:input()},'Preparation saved.');
  }
  async function change(action:'preparation.review'|'preparation.request_review'|'preparation.archive',targetId=data?.id){
    // A guarded Save may have confirmed a newer revision after this action
    // was queued. Use the canonical readback, never the initiating render.
    const current=confirmed.current;if(!current||current.id!==targetId){setError(t('Preparation readback did not match the original target.'));return;}
    const target={buyer_id:buyerId,target_id:current.id,expected_version:current.version};
    if(action==='preparation.review')await operation.run({...target,action,payload:{
      revision_id:current.revision_id,context_hash:current.context_hash,reason,confirmation:confirm,
    }},'Content review saved.');
    else await operation.run({...target,action,payload:{reason}},'Preparation state saved.');
  }
  async function changePage(next:number){
    await session.transition(async()=>{browseId.current=null;setOffset(next);});
  }
  async function loadHistory(){
    if(!data)return;const identity=session.identity(),epoch=selectionEpoch.current;
    try{
      const page=await listLeadPreparationRevisions(client,session,data.id,history.length);
      if(session.isCurrent(identity)&&epoch===selectionEpoch.current){setHistory(values=>[...values,...page.items]);setHistoryTotal(page.total);}
    }catch(cause){if(session.isCurrent(identity)&&epoch===selectionEpoch.current&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));}
  }
  useLayoutEffect(()=>{dirtyNow.current=dirty;unloadPending.current=operation.unknown||operation.pending.length>0;});
  useLayoutEffect(()=>{guardHandler.current=async proceed=>{
    // Confirmed clean content may leave during an auxiliary history read.
    // Unknown writes keep their durable intent and offer Discard/Cancel only.
    if(operation.busy&&dirtyNow.current&&!operation.unknown)return false;
    const identity=session.identity();
    if(dirtyNow.current){
      setChoosing(true);
      const decision=await new Promise<DirtyDecision>(resolve=>{choice.current=resolve;});
      if(!session.isCurrent(identity)||decision==='cancel')return false;
      if(decision==='save'&&(blocked||!await save()))return false;
      if(decision==='discard')show(data);
      // Let the confirmed/discarded fields render before a full-page logout.
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    }
    if(!session.isCurrent(identity))return false;
    await proceed();return true;
  };});
  useEffect(()=>{
    const warn=(event:BeforeUnloadEvent)=>{if(dirtyNow.current||unloadPending.current){event.preventDefault();event.returnValue='';}};
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[]);
  const scope=session.current();
  const attachment=(id:string)=>`/app/discover/edit?${new URLSearchParams({workspace:scope.workspace!,project:scope.project!,document:id})}`;
  return <>
    {choosing&&<DraftDirtyDialog decide={decide} canSave={canEdit&&!blocked} t={t} kind="preparation" notice={operation.unknown||operation.pending.length?t('Leaving does not cancel or undo the original operation. Recover it before editing again.'):undefined}/>}
    <p>{t('Unsaved preparation text stays in this tab only. Session expiry clears it; save a confirmed revision before signing out.')}</p>
    {error&&<p role="alert">{t(error)}</p>}
    {!context&&<p role="status">{t('Loading preparation sources…')}</p>}
    {caveat&&<p role="alert">{t('Product extraction is incomplete; verify the original attachment.')}</p>}
    {context&&approved.length===0&&<p>{t('approved_product_fact_required')}</p>}
    {canEdit&&!creating&&(!discussionId||origin)&&<button disabled={blocked||!context} onClick={()=>void session.transition(async()=>{
      if(!origin){await create();return;}
      show(null);setFacts([]);setCreating(true);
    })}>{t(origin?'Draft a preparation from this discussion':'Create cited preparation')}</button>}
    {creating&&<h3>{t('New outreach preparation')}{lead?.company_name?` · ${lead.company_name}`:''}</h3>}
    {(rows.length>0||data)&&<label>{t('Saved preparation')}<select aria-label={t('Saved preparation')} value={selected} disabled={blocked} onChange={e=>{const row=rows.find(row=>row.id===e.target.value)??null;void session.transition(async()=>show(row));}}>
      {data&&!rows.some(row=>row.id===data.id)&&<option value={data.id}>{data.content?.subject||data.id} · {data.revision_number}</option>}
      {rows.map(row=><option key={row.id} value={row.id}>{row.content?.subject||row.id} · {row.revision_number}</option>)}
    </select></label>}
    {total>20&&<div className="inline"><button disabled={offset===0||blocked} onClick={()=>void changePage(offset-20)}>{t('Previous page')}</button>
      <span>{offset+1}–{Math.min(offset+rows.length,total)} / {total}</span><button disabled={offset+rows.length>=total||blocked} onClick={()=>void changePage(offset+20)}>{t('Next page')}</button></div>}
    {data&&<>
      <PreparationLinks preparation={data} locale={locale}/>
      {canStartCampaign&&!blocked&&!dirty&&<StartCampaign preparation={data} locale={locale}/>}
      <p>{t('Preparation state')}: {t(data.state)}</p><p>{t('Revision')}: {data.revision_number} · {data.content_hash}</p>
      <p>{t('Source context')}: {data.context_hash}</p>
      {data.blockers.map(item=><p key={item}>{t(item)}</p>)}
      {data.reviewed_at&&<p>{t('Content reviewed at')}: {leadTime(data.reviewed_at,locale)} · {data.reviewed_by_user_id}</p>}
      {data.review_reason&&<p>{t('Content review reason')}: {data.review_reason}</p>}
      {data.state_reason&&<p>{t('Saved state change reason')}: {data.state_reason}</p>}
    </>}
    {(creating||data&&!data.redacted)&&<>
        <label>{t('Preparation purchasing review')}<select aria-label={t('Preparation purchasing review')} value={targetReview}
          disabled={!canEdit||blocked||data?.state==='archived'} onChange={e=>{dirtyNow.current=true;setTargetReview(e.target.value);setConfirm(false);}}>
          <option value="none">{t('No purchasing person selected')}</option>
          {choices.map(row=>{
            const person=lead?.observations?.find(item=>item.person_id===row.person_id&&item.person)?.person;
            const channel=lead?.observations?.find(item=>item.contact_id===row.contact_id&&item.channel)?.channel;
            return <option key={row.id} value={row.id}>{String(person?.full_name??row.person_id)} · {String(channel?.value??t('No direct channel'))} · {t('Revision')} {row.case_version}</option>;
          })}
        </select></label>
        <label>{t('Preparation subject')}<input aria-label={t('Preparation subject')} readOnly={!canEdit} disabled={blocked||data?.state==='archived'} maxLength={300} value={subject} onChange={e=>{dirtyNow.current=true;setSubject(e.target.value);setConfirm(false);}}/></label>
        <label>{t('Preparation body')}<textarea aria-label={t('Preparation body')} readOnly={!canEdit} disabled={blocked||data?.state==='archived'} rows={8} maxLength={12000} value={body} onChange={e=>{dirtyNow.current=true;setBody(e.target.value);setConfirm(false);}}/></label>
        <label>{t('Preparation language')}<select aria-label={t('Preparation language')} disabled={!canEdit||blocked||data?.state==='archived'} value={language} onChange={e=>{dirtyNow.current=true;setLanguage(e.target.value as typeof language);setConfirm(false);}}><option value="en">English</option><option value="zh-HK">繁體中文</option></select></label>
        <fieldset disabled={!canEdit||blocked||data?.state==='archived'}><legend>{t('Approved product facts')}</legend>
          {approved.map(fact=>{
             const source=docs.find(doc=>doc.id===fact.source_document_id);
             return <div key={fact.id}>
               <label><input type="checkbox" checked={facts.includes(fact.id)} onChange={e=>{dirtyNow.current=true;setFacts(values=>e.target.checked?[...values,fact.id]:values.filter(id=>id!==fact.id));setConfirm(false);}}/>{fact.value}</label>
               {creating&&source&&<p><LeadLink href={attachment(source.id)}>{source.filename}</LeadLink>
                 {' · '}{t('Revision')} {source.version}{' · '}<time dateTime={source.updated_at}>{leadTime(source.updated_at,locale)}</time></p>}
             </div>;
           })}
        </fieldset>
        {canEdit&&data?.state!=='archived'&&<button disabled={blocked||creating&&(!subject.trim()||!body.trim())} onClick={()=>void save()}>{t(creating?'Save to outreach preparations':'Save preparation revision')}</button>}
    </>}
    {data&&<>
      {data.redacted?<p role="alert">{t('Source evidence is unavailable or expired.')}</p>:<>
        <div aria-label={t('Cited product facts')}>{data.facts.map((fact,index)=><article key={index}>
          <p>{String(fact.value??'')}</p>{typeof fact.source_document_id==='string'&&<LeadLink href={attachment(fact.source_document_id)}>{String(fact.source_filename??t('Original attachment'))}</LeadLink>}
          {Boolean(fact.excerpt)&&<blockquote>{String(fact.excerpt)}</blockquote>}
          <p>{t('Page')}: {fact.source_page?String(fact.source_page):t('Unknown; see original attachment')}</p>
        </article>)}</div>
        <ul>{data.source_references.map((source,index)=><li key={index}>{typeof source.url==='string'&&safeLeadUrl(source.url)?<a href={safeLeadUrl(source.url)!} target="_blank" rel="noopener noreferrer">{String(source.title)}</a>:String(source.title??'')}
          {Boolean(source.excerpt)&&<blockquote>{String(source.excerpt)}</blockquote>}</li>)}</ul>
      </>}
      {(canEdit||canReview)&&data.state!=='archived'&&<>
        <label>{t('Content review reason')}<textarea aria-label={t('Content review reason')} maxLength={4000} disabled={blocked} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        {canReview&&<><label><input type="checkbox" disabled={blocked} checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>{t('I reviewed this exact preparation content.')}</label>
          <button disabled={blocked||!confirm||reason.trim().length<3||data.blockers.length>0||dirty} onClick={()=>void change('preparation.review')}>{t('Mark content reviewed')}</button></>}
        {canEdit&&<><button disabled={blocked||dirty||reason.trim().length<3||data.blockers.length>0} onClick={()=>void change('preparation.request_review')}>{t('Request content review')}</button>
          <button disabled={blocked||reason.trim().length<3} onClick={()=>void session.transition(async()=>{await change('preparation.archive');})}>{t('Archive preparation')}</button></>}
      </>}
      <button disabled={blocked||history.length>0&&history.length>=historyTotal} onClick={()=>void loadHistory()}>{t('Load revision history')}</button>
      {history.map(row=><article key={row.id}><b>{t('Historical revision')} {row.revision_number}</b><p>{row.content_hash}</p><p>{row.content?.subject??t('Source no longer available.')}</p><p>{row.content?.body}</p></article>)}
    </>}
    <button disabled={blocked} onClick={()=>void session.transition(async()=>{await readback();}).catch(cause=>setError(describeLiveError(cause)))}>{t('Refresh preparations')}</button>
    <LeadRecovery operation={operation} locale={locale}/>
  </>;
}

function preparationText(locale:LeadLocale,value:string){return (locale==='zh-HK'?liveZh[value]:undefined)??leadText(locale,value);}
function DiscussionOriginLink({origin,locale,buyerId}:{origin:LeadPreparationOrigin;locale:LeadLocale;buyerId:string}){
  const {session}=useWorkspaceSession();
  const {workspace,project}=session.current();
  const review=reviewOrigin(useSearchParams(),{workspace,project},buyerId);
  if(!workspace||!project)return null;
  const scope=new URLSearchParams({workspace,project,...review});
  return <p><LeadLink href={`/app/discussions/s/${origin.discussion_id}?${scope}`}>{preparationText(locale,'Open originating discussion')}</LeadLink>
    {' '}{preparationText(locale,'Discussion revision')} {origin.discussion_version}</p>;
}
function PreparationLinks({preparation,locale}:{preparation:LeadPreparation;locale:LeadLocale}){
  const origin=preparation.content?.origin_discussion;
  const review=reviewOrigin(useSearchParams(),{workspace:preparation.workspace_id,project:preparation.project_id},preparation.buyer_id);
  return <>{origin&&<DiscussionOriginLink buyerId={preparation.buyer_id} origin={origin} locale={locale}/>}
    <LeadLink href={preparationPath(preparation.buyer_id,{...review,workspace:preparation.workspace_id,project:preparation.project_id,
      preparation:preparation.id,revision:preparation.revision_id})}>
      {preparationText(locale,'Open this preparation revision')}</LeadLink></>;
}
function StartCampaign({preparation,locale}:{preparation:LeadPreparation;locale:LeadLocale}){
  const review=reviewOrigin(useSearchParams(),{workspace:preparation.workspace_id,project:preparation.project_id},preparation.buyer_id);
  if(preparation.state!=='reviewed'||!preparation.context_current||!preparation.content||preparation.redacted)return null;
  const params=new URLSearchParams({workspace:preparation.workspace_id,project:preparation.project_id,buyer:preparation.buyer_id,
    source_preparation:preparation.id,source_revision:preparation.revision_id,...review});
  return <p><LeadLink href={`/app/outreach?${params}#email-campaigns`}>{locale==='zh-HK'?'建立推廣活動草稿':'Start campaign draft'}</LeadLink></p>;
}
function PinnedPreparation({buyerId,preparationId,revisionId,locale,canStartCampaign}:{buyerId:string;preparationId:string;revisionId:string;locale:LeadLocale;canStartCampaign:boolean}){
  const {client,session}=useWorkspaceSession();
  const review=reviewOrigin(useSearchParams(),session.current(),buyerId);
  const [result,setResult]=useState<LeadPreparationRevision|null>();
  const [current,setCurrent]=useState<LeadPreparation|null>(null);
  const t=(value:string)=>preparationText(locale,value);
  useEffect(()=>{
    const own=new AbortController(),identity=session.identity();
    void getLeadPreparation(client,session,preparationId,own.signal).then(async root=>{
      if(root.buyer_id!==buyerId||root.id!==preparationId||!session.isCurrent(identity))return null;
      const page=await listLeadPreparationRevisions(client,session,preparationId,0,1,own.signal,revisionId);
      if(!own.signal.aborted&&session.isCurrent(identity)&&root.revision_id===revisionId)setCurrent(root);
      return page.items.find(item=>item.id===revisionId&&item.preparation_id===preparationId)??null;
    }).then(row=>{if(!own.signal.aborted&&session.isCurrent(identity))setResult(row);})
      .catch(()=>{if(!own.signal.aborted&&session.isCurrent(identity))setResult(null);});
    return()=>own.abort();
  },[client,session,buyerId,preparationId,revisionId]);
  if(result===undefined)return <p role="status">{t('Loading preparation revision')}</p>;
  if(!result)return <p role="alert">{t('Preparation revision unavailable')}</p>;
  return <article>
    <h3>{t('Preparation revision')} {result.revision_number}</h3>
    {result.content?<><h4>{result.content.subject}</h4><p style={{whiteSpace:'pre-wrap'}}>{result.content.body}</p></>:
      <p role="alert">{t('Source evidence is unavailable or expired.')}</p>}
    {canStartCampaign&&current&&result.content&&<StartCampaign preparation={current} locale={locale}/>}
    {result.content?.origin_discussion&&<DiscussionOriginLink buyerId={buyerId} origin={result.content.origin_discussion} locale={locale}/>}
    <LeadLink href={preparationPath(buyerId,{...review,workspace:session.current().workspace??undefined,
      project:session.current().project??undefined,preparation:preparationId})}>{t('Open current preparation')}</LeadLink>
  </article>;
}
