'use client';
import {useEffect,useRef,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components} from '@/services/generated/buyeros-api';
import {ActionIntent} from '@/services/live/action-intent';
import {buyerOperationContext} from '@/services/live/buyers';
import {describeLiveError,LiveCancelled,LiveError} from '@/services/live/client';
import {createOperationClient} from '@/services/live/operations';
import {LeadLink} from './lead-workflow/link';

type AccountItem=components['schemas']['PlanAccountItem'];
type AccountPage=components['schemas']['PlanAccountPage'];
type Membership=components['schemas']['PlanAccountMembership'];
type Mode='linked'|'available';

export function MarketPlanAccounts({planId,canEdit,t,onChanged}:{planId:string;canEdit:boolean;t:(text:string)=>string;onChanged:()=>void}){
  const {client,session}=useWorkspaceSession(),scope=session.current();
  const [mode,setMode]=useState<Mode>('linked'),[search,setSearch]=useState(''),[query,setQuery]=useState('');
  const state=canEdit?mode:'linked';
  const [offset,setOffset]=useState(0),[revision,setRevision]=useState(0);
  const pageKey=JSON.stringify([planId,state,query,offset,revision]);
  const [result,setResult]=useState<{key:string;page:AccountPage}|null>(null),[failure,setFailure]=useState<{key:string;message:string}|null>(null);
  const page=result?.key===pageKey?result.page:null,loadError=failure?.key===pageKey?failure.message:'';
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [retry,setRetry]=useState<{item:AccountItem;active:boolean}|null>(null);
  const sending=useRef(false),intent=useRef(new ActionIntent<Membership>()),heading=useRef<HTMLHeadingElement>(null);
  const searchParams=new URLSearchParams({workspace:scope.workspace!,project:scope.project!});
  useEffect(()=>{
    const own=new AbortController(),ctx=buyerOperationContext(session);
    const options={...ctx,signal:AbortSignal.any([ctx.signal,own.signal])};
    void createOperationClient(client).requestOperation('listMarketPlanAccounts',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId},
      query:{state,q:query,offset,limit:20},
    },options).then(result=>{
      if(own.signal.aborted||!ctx.isCurrent())return;
      if(offset>0&&offset>=result.total){setOffset(Math.max(0,Math.floor((result.total-1)/result.limit)*result.limit));return;}
      setResult({key:pageKey,page:result});
    }).catch(cause=>{
      if(!own.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setFailure({key:pageKey,message:describeLiveError(cause)});
    });
    return()=>own.abort();
  },[client,session,planId,state,query,offset,pageKey]);
  function reload(next=offset){setOffset(next);setRevision(value=>value+1);}
  function switchMode(next:Mode){
    if(state===next)return;
    setMode(next);setSearch('');setQuery('');setError('');setNotice('');reload(0);
  }
  async function changeAccount(item:AccountItem,active:boolean){
    if(!canEdit||sending.current)return;
    const ctx=buyerOperationContext(session);
    const path={workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId,account_id:item.account.id};
    const body={active,expected_version:item.version};
    sending.current=true;setBusy(true);setError('');setNotice('');
    try{
      await intent.current.run(JSON.stringify([ctx.identity,path,body]),key=>createOperationClient(client).requestOperation(
        'setMarketPlanAccount',{path,body,header:{'Idempotency-Key':key}},ctx));
      if(ctx.isCurrent()){
        setRetry(null);setNotice(active?'Account added to this plan.':'Account removed from this plan.');
        reload();onChanged();heading.current?.focus();
      }
    }catch(cause){
      if(ctx.isCurrent()&&!(cause instanceof LiveCancelled)){
        setError(describeLiveError(cause));
        setRetry(!(cause instanceof LiveError)||cause.status===0||cause.status>=500?{item,active}:null);
        if(cause instanceof LiveError&&cause.status===412){reload();onChanged();heading.current?.focus();}
      }
    }finally{sending.current=false;if(ctx.isCurrent())setBusy(false);}
  }
  const disabled=busy||!!retry;
  return <section className="panel" aria-label={t('Plan accounts')}>
    <h2 ref={heading} tabIndex={-1}>{t('Plan accounts')}</h2>
    {canEdit&&<div className="inline">
      <button type="button" disabled={disabled} aria-pressed={state==='linked'} onClick={()=>switchMode('linked')}>{t('Linked accounts')}</button>
      <button type="button" disabled={disabled} aria-pressed={state==='available'} onClick={()=>switchMode('available')}>{t('Add accounts')}</button>
    </div>}
    <form className="inline" onSubmit={event=>{event.preventDefault();setQuery(search.trim());setNotice('');setError('');reload(0);}}>
      <label>{t('Find accounts')}<input value={search} disabled={disabled} maxLength={200} onChange={event=>setSearch(event.target.value)}/></label>
      <button type="submit" disabled={disabled}>{t('Search')}</button>
    </form>
    {notice&&<p role="status">{t(notice)}</p>}
    {error&&<p role="alert">{t(error)}</p>}
    {retry&&<div className="inline">
      <p>{t('Retry to confirm the original change.')}</p>
      <button type="button" disabled={busy||!canEdit} onClick={()=>void changeAccount(retry.item,retry.active)}>{t('Retry account change')}</button>
    </div>}
    {loadError?<div role="alert"><p>{t(loadError)}</p><button type="button" disabled={disabled} onClick={()=>reload()}>{t('Retry')}</button></div>:
      !page?<p role="status">{t('Loading accounts…')}</p>:<>
        {!page.items.length&&<p>{t(query?'No accounts match your search.':state==='linked'?'No accounts are linked to this plan.':'No other reviewed accounts are available in this project.')}</p>}
        {page.items.map(item=>{
          const account=item.account;
          return <article className="activity" key={account.id}>
            <div><h3>{account.display_name}</h3>
              {(account.legal_name!==account.display_name||account.domain)&&
                <p>{[account.legal_name!==account.display_name?account.legal_name:null,account.domain].filter(Boolean).join(' · ')}</p>}
            </div>
            <div className="inline">
              <LeadLink href={`/app/accounts?${searchParams}&account=${account.id}`}>{t('Open account')}</LeadLink>
              {canEdit&&<button type="button" disabled={disabled} onClick={()=>void changeAccount(item,state==='available')}>
                {t(state==='available'?'Add to plan':'Remove from plan')}
              </button>}
            </div>
          </article>;
        })}
        {page.total>page.limit&&<div className="inline">
          <button type="button" disabled={disabled||offset===0} onClick={()=>reload(Math.max(0,offset-page.limit))}>{t('Previous page')}</button>
          <span>{offset+1}–{Math.min(offset+page.limit,page.total)} / {page.total}</span>
          <button type="button" disabled={disabled||offset+page.limit>=page.total} onClick={()=>reload(offset+page.limit)}>{t('Next page')}</button>
        </div>}
      </>}
  </section>;
}
