'use client';
import {useCallback,useEffect,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components} from '@/services/generated/buyeros-api';
import {buyerOperationContext} from '@/services/live/buyers';
import {describeLiveError,LiveCancelled} from '@/services/live/client';
import {createOperationClient} from '@/services/live/operations';
import {safeLeadUrl} from './lead-workflow/copy';
import {LeadLink} from './lead-workflow/link';

type Translate=(text:string)=>string;
type Plan=components['schemas']['MarketPlanView'];
type Pagination={offset:number;limit:number;total:number};
type Reader<T>=(api:ReturnType<typeof createOperationClient>, path:{workspace_id:string;project_id:string;plan_id:string},
  query:{offset:number;limit:number},ctx:ReturnType<typeof buyerOperationContext>)=>Promise<T>;
const readQualification:Reader<components['schemas']['PlanQualificationPage']>=(api,path,query,ctx)=>
  api.requestOperation('listMarketPlanQualification',{path,query},ctx);
const readOutcomes:Reader<components['schemas']['PlanOutcomePage']>=(api,path,query,ctx)=>
  api.requestOperation('listMarketPlanOutcomes',{path,query},ctx);
const sourceStatus={available:'Available',deleted:'Source unavailable',expired:'Source expired',access_blocked:'Source access unavailable',
  stale:'Source needs refresh',changed:'Cited source version changed',unverified:'Cited source version unverified'} as const;

function usePlanPage<T extends Pagination>(planId:string,read:Reader<T>){
  const {client,session}=useWorkspaceSession();
  const [offset,setOffset]=useState(0),[revision,setRevision]=useState(0);
  const [page,setPage]=useState<T|null>(null),[error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController(),ctx=buyerOperationContext(session);
    void read(createOperationClient(client),{workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId},
      {offset,limit:10},{...ctx,signal:AbortSignal.any([controller.signal,ctx.signal])}).then(result=>{
      if(controller.signal.aborted||!ctx.isCurrent())return;
      if(offset>0&&offset>=result.total){setOffset(Math.max(0,Math.floor((result.total-1)/result.limit)*result.limit));return;}
      setPage(result);
    }).catch(cause=>{
      if(!controller.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));
    });
    return()=>controller.abort();
  },[client,session,planId,offset,revision,read]);
  function reload(next=offset){setPage(null);setError('');setOffset(next);setRevision(value=>value+1);}
  return {page,error,reload};
}

function paging(page:Pagination,reload:(offset:number)=>void,t:Translate){
  const {offset,limit,total}=page;
  return total>limit&&<div className="inline">
    <button type="button" disabled={offset===0} onClick={()=>reload(Math.max(0,offset-limit))}>{t('Previous page')}</button>
    <span>{offset+1}–{Math.min(offset+limit,total)} / {total}</span>
    <button type="button" disabled={offset+limit>=total} onClick={()=>reload(offset+limit)}>{t('Next page')}</button>
  </div>;
}

function ReadFailure({error,retry,t}:{error:string;retry:()=>void;t:Translate}){
  return <div role="alert"><p>{t(error)}</p><button type="button" onClick={retry}>{t('Retry')}</button></div>;
}

export function MarketPlanProgress({plan,locale,t}:{plan:Plan;locale:string;t:Translate}){
  const [section,setSection]=useState<'qualification'|'outcomes'>('qualification');
  return <section className="panel" aria-label={t('Plan progress')}>
    <h2>{t('Plan progress')}</h2>
    <div className="inline">
      <button type="button" aria-pressed={section==='qualification'} onClick={()=>setSection('qualification')}>{t('Qualification')}</button>
      <button type="button" aria-pressed={section==='outcomes'} onClick={()=>setSection('outcomes')}>{t('Project outcomes')}</button>
    </div>
    {section==='qualification'?<Qualification plan={plan} locale={locale} t={t}/>:<ProjectOutcomes planId={plan.id} locale={locale} t={t}/>}
  </section>;
}

function Qualification({plan,locale,t}:{plan:Plan;locale:string;t:Translate}){
  const {page,error,reload}=usePlanPage(plan.id,readQualification);
  const [expanded,setExpanded]=useState<string|null>(null);
  const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium'});
  if(error)return <ReadFailure error={error} retry={()=>reload()} t={t}/>;
  if(!page)return <p role="status">{t('Loading qualification…')}</p>;
  const measures={accounts_assessed:'Accounts assessed',deals_accepted:'Deals accepted',paid_trials:'Paid trials'} as const;
  return <>
    <dl className="grid two-col">
      <div><dt>{t('Accounts assessed')}</dt><dd>{page.accounts_assessed.toLocaleString(locale)} / {page.total.toLocaleString(locale)}</dd></div>
      {plan.target_measure!=='accounts_assessed'&&<div><dt>{t(measures[plan.target_measure])}</dt>
        <dd>{t(plan.target_measure==='deals_accepted'?'Requires accepted sales handoffs':'Requires payment evidence')}</dd></div>}
    </dl>
    <p>{t('The assessment count includes accepted or rejected reviews of the latest assessment for this plan’s profile.')}</p>
    {!page.items.length&&<p>{t('No participating accounts to assess.')}</p>}
    {page.items.map(({account,assessment_id,verdict,assessed_at,review_state,reviewed_at})=><article className="activity" key={account.id}>
      <div>
        <h3>{account.display_name}</h3>
        {(account.legal_name!==account.display_name||account.domain)&&<p>{[account.legal_name!==account.display_name?account.legal_name:null,account.domain].filter(Boolean).join(' · ')}</p>}
        <p>{verdict?t(verdict):t('No assessment for this profile.')}{assessed_at&&<> · <time dateTime={assessed_at}>{date.format(new Date(assessed_at))}</time></>}</p>
        {assessment_id&&<p>{review_state?t(review_state):t('Awaiting review')}{reviewed_at&&<> · <time dateTime={reviewed_at}>{date.format(new Date(reviewed_at))}</time></>}</p>}
        {assessment_id&&<button type="button" aria-expanded={expanded===account.id} onClick={()=>setExpanded(value=>value===account.id?null:account.id)}>{t('Cited evidence')}</button>}
        {assessment_id&&expanded===account.id&&<AssessmentEvidence key={assessment_id} planId={plan.id} accountId={account.id} assessmentId={assessment_id} t={t}/>}
      </div>
    </article>)}
    {paging(page,offset=>{setExpanded(null);reload(offset);},t)}
  </>;
}

function AssessmentEvidence({planId,accountId,assessmentId,t}:{planId:string;accountId:string;assessmentId:string;t:Translate}){
  const read=useCallback<Reader<components['schemas']['PlanEvidencePage']>>((api,path,query,ctx)=>
    api.requestOperation('listMarketPlanEvidence',{path:{...path,account_id:accountId},query:{...query,assessment_id:assessmentId}},ctx),[accountId,assessmentId]);
  const {page,error,reload}=usePlanPage(planId,read);
  if(error)return <ReadFailure error={error} retry={()=>reload()} t={t}/>;
  if(!page)return <p role="status">{t('Loading cited evidence…')}</p>;
  if(!page.items.length)return <p>{t('This assessment has no cited evidence.')}</p>;
  return <>
    <ul>{page.items.map((item,index)=>{
      const url=item.status==='available'&&item.source_url?safeLeadUrl(item.source_url):null;
      return <li key={item.id??index}>
        <p>{item.relationship?t(item.relationship):t(sourceStatus[item.status])}{item.cited_version&&<> · v{item.cited_version}</>}</p>
        {item.kind==='inference'&&<p>{t('Inference')}</p>}
        {item.excerpt&&<p>{item.excerpt}</p>}
        {url&&<a href={url} target="_blank" rel="noopener noreferrer">{t('Open source')}</a>}
      </li>;
    })}</ul>
    {paging(page,reload,t)}
  </>;
}

function ProjectOutcomes({planId,locale,t}:{planId:string;locale:string;t:Translate}){
  const {session}=useWorkspaceSession(),scope=session.current();
  const {page,error,reload}=usePlanPage(planId,readOutcomes);
  const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});
  if(error)return <ReadFailure error={error} retry={()=>reload()} t={t}/>;
  if(!page)return <p role="status">{t('Loading outcomes…')}</p>;
  return <>
    <p>{t('Staff-entered project outcomes for participating accounts.')}</p>
    {!page.items.length&&<p>{t('No project outcomes for these accounts.')}</p>}
    {page.items.map(row=><article className="activity" key={row.id}>
      <div>
        <h3>{row.account.display_name} · {t(row.stage)}</h3>
        {(row.account.legal_name!==row.account.display_name||row.account.domain)&&<p>{[row.account.legal_name!==row.account.display_name?row.account.legal_name:null,row.account.domain].filter(Boolean).join(' · ')}</p>}
        <p><time dateTime={row.occurred_at}>{date.format(new Date(row.occurred_at))}</time> · {row.actor_display_name||t('Staff member (name unavailable)')}{row.supersedes_id&&<> · {t('Corrected outcome')}</>}</p>
        {row.notes&&<p>{row.notes}</p>}
        {row.provenance_reference&&<p>{t('Source reference')} · {row.provenance_reference}</p>}
      </div>
      <LeadLink href={`/app/discover?${new URLSearchParams({workspace:scope.workspace!,project:scope.project!,buyer:row.account.buyer_id})}`}>{t('Open prospect')}</LeadLink>
    </article>)}
    {paging(page,reload,t)}
  </>;
}
