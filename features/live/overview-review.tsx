'use client';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useRouter,useSearchParams} from 'next/navigation';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {ActionIntent} from '@/services/live/action-intent';
import {explicitSelection} from '@/services/live/buyer-selection';
import {createBuyerSnapshot,loadBuyerPage,readBuyerQuery,submitBuyerReview,type BuyerSnapshot,type ReviewResult} from '@/services/live/buyers';
import {LiveCancelled,LiveError,describeLiveError} from '@/services/live/client';
import type {LiveBuyerPage} from '@/services/live/mapping';
import {LiveBuyerDetail} from './buyer-detail';
import {LiveWorkQueue} from './overview';
import type {WorkQueueItem} from '@/services/live/work-queue';
import {LeadLink} from './lead-workflow/link';
import {readReviewKind,reviewBuyerId,reviewKindForQueue,reviewPageSize,reviewPathFor,type ReviewKind} from './review-location';
import {isAsyncJob} from './bulk-actions';
import './overview-review.css';

type Props={locale:'en'|'zh-HK';canEdit:boolean;canQuote:boolean;canReview:boolean;ownMembershipId:string|null;
  t:(text:string)=>string;onNavigate:(path:string)=>void};
const panelKinds:ReadonlySet<WorkQueueItem['kind']>=new Set(['awaiting_review','unassigned','unknown_fit']);
const headings:Record<ReviewKind,string>={awaiting_review:'Awaiting review',unassigned:'Unassigned prospects',unknown_fit:'Unknown fit'};
// Each list reuses the exact filter its work queue card already names.
const queryFor:Record<ReviewKind,string>={awaiting_review:'review=awaiting_review',unassigned:'queue=unassigned',unknown_fit:'queue=unknown'};

export function OverviewReviewQueue(props:Props){
  const {session}=useWorkspaceSession(),scope=session.current(),params=useSearchParams();
  const [countRevision,setCountRevision]=useState(0);
  const requested=readReviewKind(params);
  const kind=requested&&params.get('workspace')===scope.workspace&&params.get('project')===scope.project?requested:undefined;
  const shown=useRef<ReviewKind|undefined>(undefined),root=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(kind)shown.current=kind;
    if(!kind&&shown.current)root.current?.querySelector<HTMLButtonElement>(`[data-work-queue-kind="${shown.current}"] button`)?.focus();
  },[kind]);
  return <div ref={root} className="overview-review-queue">
    {kind&&<ReviewList key={`${scope.workspace}:${scope.project}:${kind}`} {...props} kind={kind} onReviewed={()=>setCountRevision(n=>n+1)}/>}
    <LiveWorkQueue key={countRevision} t={props.t} onNavigate={props.onNavigate} openKinds={panelKinds}
      onOpen={queueKind=>{const next=reviewKindForQueue(queueKind);if(next)props.onNavigate(reviewPathFor(next,scope,0));}}/>
  </div>;
}

function ReviewList({kind,locale,canEdit,canQuote,canReview,ownMembershipId,t,onNavigate,onReviewed}:Props&{kind:ReviewKind;onReviewed:()=>void}){
  const {client,session}=useWorkspaceSession(),scope=session.current(),identity=session.identity();
  const params=useSearchParams(),router=useRouter();
  const queryKey=queryFor[kind];
  const requestedBuyer=params.get('buyer');
  // A crafted or stale bookmark must not trigger a full snapshot scan for a row
  // that can never match the canonical record id; canonicalize it once instead.
  const buyerId=reviewBuyerId(requestedBuyer),staleBuyer=Boolean(requestedBuyer)&&!buyerId;
  const requested=readBuyerQuery(params.toString()).offset;
  const offset=Math.floor(requested/reviewPageSize)*reviewPageSize;
  const positionValue=params.get('position')??'';
  const position=/^\d{1,3}$/.test(positionValue)?Number(positionValue):offset;
  const [reload,setReload]=useState(0),[snapshot,setSnapshot]=useState<BuyerSnapshot>(),[page,setPage]=useState<LiveBuyerPage>();
  const [error,setError]=useState('');
  const heading=useRef<HTMLHeadingElement>(null),rows=useRef<HTMLUListElement>(null),lastRow=useRef<string|null>(null);
  const intent=useRef(new ActionIntent<ReviewResult>());
  const activePage=page&&page.offset===offset&&page.snapshotId===snapshot?.id?page:undefined;
  const index=activePage?.items.findIndex(row=>row.id===buyerId)??-1;
  const buyer=activePage?.items[index];
  const {workspace,project}=scope;
  function refresh(){setError('');setSnapshot(undefined);setPage(undefined);setReload(n=>n+1);}
  useEffect(()=>{
    let active=true;
    void createBuyerSnapshot(client,session,readBuyerQuery(queryKey)).then(value=>{
      if(active&&session.isCurrent(identity))setSnapshot(value);
    }).catch(cause=>{if(active&&session.isCurrent(identity)&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return()=>{active=false;};
  },[client,session,identity,reload,queryKey]);
  useEffect(()=>{
    if(!snapshot)return;
    const finalOffset=Math.floor(Math.max(0,snapshot.total-1)/reviewPageSize)*reviewPageSize;
    if(offset>finalOffset||offset!==requested||staleBuyer){router.replace(reviewPathFor(kind,{workspace,project},Math.min(offset,finalOffset),buyerId,position),{scroll:false});}
  },[snapshot,offset,requested,workspace,project,router,buyerId,position,staleBuyer,kind]);
  useEffect(()=>{
    if(!snapshot||offset>=Math.max(1,snapshot.total))return;
    let active=true;
    void loadBuyerPage(client,session,snapshot.id,{...readBuyerQuery(queryKey),offset}).then(value=>{
      if(active&&session.isCurrent(identity))setPage(value);
    }).catch(cause=>{if(active&&session.isCurrent(identity)&&!(cause instanceof LiveCancelled))setError(cause instanceof LiveError&&[404,410].includes(cause.status)?'Snapshot expired. Refresh results.':describeLiveError(cause));});
    return()=>{active=false;};
  },[client,session,identity,snapshot,offset,queryKey]);
  // A bookmarked buyer can move between pages as other records settle. Locate it by ID
  // in this same snapshot before choosing a replacement row.
  useEffect(()=>{
    if(!activePage||!snapshot||!buyerId||buyer||error)return;
    let active=true;
    void (async()=>{
      for(let start=0;start<snapshot.total;start+=24){
        if(start>=offset&&Math.min(start+24,snapshot.total)<=offset+activePage.items.length)continue;
        if(!active||!session.isCurrent(identity))return;
        const batch=await loadBuyerPage(client,session,snapshot.id,{...readBuyerQuery(queryKey),size:24,offset:start});
        const found=batch.items.findIndex(item=>item.id===buyerId);
        if(found<0)continue;
        const at=start+found;
        if(active&&session.isCurrent(identity))router.replace(reviewPathFor(kind,{workspace,project},at-at%reviewPageSize,buyerId,at),{scroll:false});
        return;
      }
      if(active&&session.isCurrent(identity))router.replace(reviewPathFor(kind,{workspace,project},offset,null,position),{scroll:false});
    })().catch(cause=>{if(active&&session.isCurrent(identity)&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return()=>{active=false;};
  },[activePage,snapshot,buyerId,buyer,error,offset,position,workspace,project,router,client,session,identity,kind,queryKey]);
  useLayoutEffect(()=>{
    if(buyerId){lastRow.current=buyerId;return;}
    if(!activePage)return;
    const previous=activePage.items.findIndex(row=>row.id===lastRow.current);
    const fallback=Math.max(0,Math.min(position-offset,activePage.items.length-1));
    const row=rows.current?.querySelectorAll<HTMLButtonElement>('button')[previous>=0?previous:fallback];
    (row??heading.current)?.focus();lastRow.current=null;
  },[activePage,buyerId,position,offset]);
  function select(at:number){
    const target=activePage?.items[at];
    if(!target)return;
    if(!buyerId)window.history.replaceState(window.history.state,'',reviewPathFor(kind,scope,offset,null,offset+at));
    router.push(reviewPathFor(kind,scope,offset,target.id,offset+at),{scroll:false});
  }
  const results=new URLSearchParams({workspace:workspace!,project:project!});
  if(kind==='awaiting_review')results.set('review','awaiting_review');else results.set('queue',kind==='unassigned'?'unassigned':'unknown');
  results.set('offset',String(offset));
  const resultsHref=`/app/results?${results}`;
  return <section className="panel overview-review" aria-label={t(headings[kind])}>
    <header className="inline spread"><h2 ref={heading} tabIndex={-1}>{t(headings[kind])}</h2>
      <LeadLink href={resultsHref}>{t('Open full Results')}</LeadLink></header>
    {error?<p role="alert">{t(error)} <button onClick={refresh}>{t('Retry')}</button></p>:!activePage?<p role="status">{t('Loading snapshot...')}</p>:<div className="review-columns">
      <div><ul className="review-rows" ref={rows}>{activePage.items.map((row,i)=><li key={row.id}>
        <button type="button" aria-current={row.id===buyerId?'true':undefined} onClick={()=>{if(row.id!==buyerId)void session.transition(async()=>select(i));}}>
          <strong>{row.name}</strong><span>{row.domain??t('Unknown')}</span></button></li>)}</ul>
        {activePage.total>0&&<nav className="inline review-pagination" aria-label={t('Buyer pages')}>
          <button disabled={!offset} onClick={()=>onNavigate(reviewPathFor(kind,scope,offset-reviewPageSize))}>{t('Previous page')}</button>
          <span>{offset+1}–{Math.min(offset+reviewPageSize,activePage.total)} / {activePage.total}</span>
          <button disabled={offset+reviewPageSize>=activePage.total} onClick={()=>onNavigate(reviewPathFor(kind,scope,offset+reviewPageSize))}>{t('Next page')}</button>
        </nav>}
        {activePage.total===0&&<p role="status">{t('No buyers in this queue.')}</p>}</div>
      {buyer&&<LiveBuyerDetail key={buyer.id} {...{buyer,locale,canReview,canQuote,canEdit,ownMembershipId}} contextualStudio reviewPosition={offset+index} reviewKind={kind}
        onChanged={updated=>{
          // An assigned owner no longer belongs to the unassigned list.
          if(kind==='unassigned'&&updated.ownerMembershipId){
            router.replace(reviewPathFor(kind,scope,offset,null,offset+index),{scroll:false});refresh();onReviewed();return;
          }
          setPage(current=>current&&{...current,items:current.items.map(item=>item.id===updated.id?updated:item)});
        }} onClose={()=>router.replace(reviewPathFor(kind,scope,offset,null,offset+index),{scroll:false})}
        onPrevious={index>0?()=>select(index-1):undefined} onNext={index+1<activePage.items.length?()=>select(index+1):undefined}
        onReviewAndNext={async(version,status,reason)=>{
          if(!canReview)return false;
          const result=await submitBuyerReview(client,session,intent.current,explicitSelection([{id:buyer.id,version}]),status,reason);
          if(!session.isCurrent(identity))return false;
          if(isAsyncJob(result)){onNavigate(`${resultsHref}&bulk_job=${encodeURIComponent(result.id)}`);return false;}
          if(result.updated!==1)return false;
          router.replace(reviewPathFor(kind,scope,offset,null,offset+index),{scroll:false});refresh();onReviewed();return true;
        }}/>}</div>}
  </section>;
}
