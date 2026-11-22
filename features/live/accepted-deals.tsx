'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components} from '@/services/generated/buyeros-api';
import {ActionIntent} from '@/services/live/action-intent';
import {buyerOperationContext} from '@/services/live/buyers';
import {describeLiveError,LiveCancelled,LiveError} from '@/services/live/client';
import {createOperationClient} from '@/services/live/operations';
import {safeLeadUrl} from './lead-workflow/copy';
import {LeadLink} from './lead-workflow/link';

type Deal=components['schemas']['DealProposalView'];
type DealPage=components['schemas']['DealProposalPage'];
type Accounts=components['schemas']['PlanAccountPage'];
type Opportunities=components['schemas']['OpportunityPage'];
type Translate=(text:string)=>string;
const statuses={pending:'Awaiting handoff review',accepted:'Accepted handoff',withdrawn:'Withdrawn handoff',
  superseded:'Superseded handoff',rejected:'Rejected handoff'} as const;

function paging(page:{offset:number;limit:number;total:number},onPage:(offset:number)=>void,t:Translate){
  return page.total>page.limit&&<div className="inline">
    <button type="button" disabled={page.offset===0} onClick={()=>onPage(Math.max(0,page.offset-page.limit))}>{t('Previous page')}</button>
    <span>{page.offset+1}–{Math.min(page.offset+page.limit,page.total)} / {page.total}</span>
    <button type="button" disabled={page.offset+page.limit>=page.total} onClick={()=>onPage(page.offset+page.limit)}>{t('Next page')}</button>
  </div>;
}

export function AcceptedDeals({planId,handoffId,canPropose,target,locale,t}:{
  planId:string;handoffId:string|null;canPropose:boolean;target?:number;locale:string;t:Translate;
}){
  const {client,session}=useWorkspaceSession(),scope=session.current();
  const [page,setPage]=useState<DealPage|null>(null),[error,setError]=useState('');
  const [offset,setOffset]=useState(0),[revision,setRevision]=useState(0);
  const [editor,setEditor]=useState<{proposal?:Deal;review?:Deal}|null>(null);
  const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});
  const query=new URLSearchParams({workspace:scope.workspace!,project:scope.project!});
  useEffect(()=>{
    const own=new AbortController(),ctx=buyerOperationContext(session);
    void createOperationClient(client).requestOperation('listPlanAcceptedDeals',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId},query:{offset,limit:10,proposal_id:handoffId??undefined},
    },{...ctx,signal:AbortSignal.any([ctx.signal,own.signal])}).then(data=>{
      if(!own.signal.aborted&&ctx.isCurrent())setPage(data);
    }).catch(cause=>{if(!own.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,planId,handoffId,offset,revision]);
  function reload(next=offset){setError('');setPage(null);setOffset(next);setRevision(value=>value+1);}
  function done(){setEditor(null);reload(0);}
  return <section className="panel" aria-label={t('Accepted deals')}>
    <div className="inline spread"><h2>{t('Accepted deals')}</h2>
      {handoffId?<LeadLink href={`/app/market-plans?${query}&plan=${planId}`}>{t('All handoffs')}</LeadLink>:
        canPropose&&editor===null&&<button type="button" onClick={()=>setEditor({})}>{t('Propose accepted handoff')}</button>}
    </div>
    {page&&<p aria-live="polite">{page.deals_accepted.toLocaleString(locale)}{target!==undefined&&` / ${target.toLocaleString(locale)}`}</p>}
    {editor?.review?<DealEditor key={editor.review.id} planId={planId} review={editor.review} t={t} onCancel={()=>setEditor(null)} onSaved={done}/>:
      editor&&<DealEditor key={editor.proposal?.id??'new'} planId={planId} prior={editor.proposal} t={t} onCancel={()=>setEditor(null)} onSaved={done}/>}
    {error?<div role="alert"><p>{t(error)}</p><button type="button" onClick={()=>reload()}>{t('Retry')}</button></div>:
      !page?<p role="status">{t('Loading accepted deals…')}</p>:<>
        {!page.items.length&&<p>{t(handoffId?'This handoff is unavailable in the selected plan.':'No handoff proposals yet.')}</p>}
        {page.items.map(deal=>{
          const url=safeLeadUrl(deal.source_reference);
          return <article className="activity" key={deal.id}>
            <div><h3>{deal.opportunity_name}</h3>
              <p>{t(statuses[deal.status])} · {t('Opportunity revision')} {deal.opportunity_version}</p>
              <p>{deal.accepting_person} · <time dateTime={deal.occurred_at}>{date.format(new Date(deal.occurred_at))}</time></p>
              <p>{deal.reason}</p>
              <p>{t('Source reference')} · {url?<a href={url} target="_blank" rel="noopener noreferrer">{url}</a>:deal.source_reference}</p>
              {deal.reviewed_at&&<p><time dateTime={deal.reviewed_at}>{date.format(new Date(deal.reviewed_at))}</time> · {deal.review_reason}</p>}
              <LeadLink href={`/app/accounts?${query}&account=${deal.account_id}&opportunity=${deal.opportunity_id}`}>{t('Open opportunity')}</LeadLink>
            </div>
            {!handoffId&&editor===null&&deal.can_review&&<button type="button" onClick={()=>setEditor({review:deal})}>{t('Review handoff')}</button>}
            {!handoffId&&editor===null&&canPropose&&deal.status==='accepted'&&<button type="button" onClick={()=>setEditor({proposal:deal})}>{t('Propose correction')}</button>}
          </article>;
        })}
        {editor===null&&paging(page,reload,t)}
      </>}
  </section>;
}

function DealEditor({planId,prior,review,t,onCancel,onSaved}:{planId:string;prior?:Deal;review?:Deal;t:Translate;onCancel:()=>void;onSaved:()=>void}){
  const {client,session}=useWorkspaceSession();
  const [accounts,setAccounts]=useState<Accounts|null>(null),[accountOffset,setAccountOffset]=useState(0);
  const [opportunities,setOpportunities]=useState<Opportunities|null>(null),[opportunityOffset,setOpportunityOffset]=useState(0);
  const [account,setAccount]=useState(prior?.account_id??''),[opportunity,setOpportunity]=useState('');
  const [accepting,setAccepting]=useState(prior?.accepting_person??''),[source,setSource]=useState(prior?.source_reference??'');
  const [time,setTime]=useState(''),[reason,setReason]=useState('');
  const [approved,setApproved]=useState(true),[action,setAction]=useState<'accept'|'withdraw'>('accept');
  const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState('');
  const [readError,setReadError]=useState(''),[revision,setRevision]=useState(0);
  const sending=useRef(false),intent=useRef(new ActionIntent<Deal>());
  useEffect(()=>{
    if(prior||review)return;
    const own=new AbortController(),ctx=buyerOperationContext(session);
    void createOperationClient(client).requestOperation('listMarketPlanAccounts',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId},query:{offset:accountOffset,limit:20},
    },{...ctx,signal:AbortSignal.any([ctx.signal,own.signal])}).then(data=>{
      if(!own.signal.aborted&&ctx.isCurrent())setAccounts(data);
    }).catch(cause=>{if(!own.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setReadError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,planId,prior,review,accountOffset,revision]);
  useEffect(()=>{
    if(!account||review)return;
    const own=new AbortController(),ctx=buyerOperationContext(session);
    void createOperationClient(client).requestOperation('listCommercialOpportunities',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!,account_id:account},query:{offset:opportunityOffset,limit:20},
    },{...ctx,signal:AbortSignal.any([ctx.signal,own.signal])}).then(data=>{
      if(!own.signal.aborted&&ctx.isCurrent())setOpportunities(data);
    }).catch(cause=>{if(!own.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setReadError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,account,review,opportunityOffset,revision]);
  const row=opportunities?.items.find(item=>item.id===(prior?.opportunity_id??opportunity));
  const dateMs=time?Date.parse(time):NaN;
  const ready=reason.trim().length>=3&&(!!review||!!row&&accepting.trim().length>0&&source.trim().length>=3&&Number.isFinite(dateMs));
  async function submit(event:FormEvent){
    event.preventDefault();
    if(!ready||sending.current)return;
    const ctx=buyerOperationContext(session),api=createOperationClient(client);
    const path={workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId};
    sending.current=true;setBusy(true);setError('');
    try{
      if(review){
        const body={approved,reason:reason.trim()};
        await intent.current.run(JSON.stringify([ctx.identity,path,review.id,body]),key=>api.requestOperation('reviewPlanAcceptedDeal',{
          path:{...path,proposal_id:review.id},body,header:{'Idempotency-Key':key},
        },ctx));
      }else if(row){
        const body={account_id:account,opportunity_id:row.id,opportunity_version:row.version,supersedes_id:prior?.id,
          action,accepting_person:accepting.trim(),occurred_at:new Date(dateMs).toISOString(),source_reference:source.trim(),reason:reason.trim()};
        await intent.current.run(JSON.stringify([ctx.identity,path,body]),key=>api.requestOperation('proposePlanAcceptedDeal',{
          path,body,header:{'Idempotency-Key':key},
        },ctx));
      }
      if(ctx.isCurrent())onSaved();
    }catch(cause){
      if(ctx.isCurrent()&&!(cause instanceof LiveCancelled)){
        setUncertain(!(cause instanceof LiveError)||cause.status===0||cause.status>=500);
        setError(describeLiveError(cause));
      }
    }finally{sending.current=false;if(ctx.isCurrent())setBusy(false);}
  }
  const title=t(review?'Review handoff':prior?'Propose correction':'Propose accepted handoff'),disabled=busy||uncertain;
  return <form className="panel" aria-label={title} onSubmit={event=>void submit(event)}>
    <h3>{title}</h3>
    <fieldset disabled={disabled}>
      {review?<>
        <p>{review.opportunity_name} · {t('Opportunity revision')} {review.opportunity_version}</p>
        <p>{t(review.action==='withdraw'?'Withdraw handoff':'Accept handoff')}</p>
        <label>{t('Decision')}<select aria-label={t('Decision')} value={String(approved)} onChange={event=>setApproved(event.target.value==='true')}>
          <option value="true">{t('Approve')}</option><option value="false">{t('Reject')}</option>
        </select></label>
      </>:<>
        {!prior&&<>
          <label>{t('Commercial account')}<select aria-label={t('Commercial account')} required value={account} onChange={event=>{
            setAccount(event.target.value);setOpportunity('');setOpportunities(null);setOpportunityOffset(0);
          }}><option value="">{t('Choose an account')}</option>{accounts?.items.map(({account})=><option key={account.id} value={account.id}>
            {[account.display_name,account.legal_name!==account.display_name?account.legal_name:null,account.domain].filter(Boolean).join(' · ')}
          </option>)}</select></label>
          {accounts&&paging(accounts,next=>{setAccount('');setOpportunity('');setAccounts(null);setOpportunities(null);setAccountOffset(next);},t)}
          {accounts?.total===0&&<p>{t('Link an account to this plan first.')}</p>}
        </>}
        {account&&<>
          {prior?<p>{prior.opportunity_name}{row&&` · ${t('Opportunity revision')} ${row.version}`}</p>:
            <label>{t('Opportunity')}<select aria-label={t('Opportunity')} required value={opportunity} onChange={event=>setOpportunity(event.target.value)}>
              <option value="">{t('Choose an opportunity')}</option>{opportunities?.items.map(item=><option key={item.id} value={item.id}>
                {item.name} · v{item.version}
              </option>)}</select></label>}
          {opportunities&&paging(opportunities,next=>{setOpportunity('');setOpportunities(null);setOpportunityOffset(next);},t)}
          {opportunities?.total===0&&<p>{t('Create an opportunity for this account first.')}</p>}
        </>}
        {prior&&<label>{t('Correction')}<select aria-label={t('Correction')} value={action} onChange={event=>setAction(event.target.value as typeof action)}>
          <option value="accept">{t('Correct handoff')}</option><option value="withdraw">{t('Withdraw handoff')}</option>
        </select></label>}
        <label>{t('Accepting person')}<input required maxLength={200} value={accepting} onChange={event=>setAccepting(event.target.value)}/></label>
        <label>{t('Handoff time in your time zone')}<input required type="datetime-local" value={time} onChange={event=>setTime(event.target.value)}/></label>
        <label>{t('Source reference')}<input required minLength={3} maxLength={1000} value={source} onChange={event=>setSource(event.target.value)}/></label>
      </>}
      {readError&&<div role="alert"><p>{t(readError)}</p><button type="button" onClick={()=>{setReadError('');setRevision(value=>value+1);}}>{t('Retry')}</button></div>}
      <label>{t('Reason')}<textarea required minLength={3} maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)}/></label>
    </fieldset>
    {error&&<p role="alert">{t(error)}</p>}
    {uncertain&&<p role="status">{t('Save again to confirm the original request.')}</p>}
    <div className="inline"><button type="submit" disabled={!ready||busy}>{t('Save handoff')}</button>
      <button type="button" disabled={disabled} onClick={onCancel}>{t('Cancel')}</button></div>
  </form>;
}
