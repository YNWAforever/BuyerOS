'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components} from '@/services/generated/buyeros-api';
import {ActionIntent} from '@/services/live/action-intent';
import {buyerOperationContext} from '@/services/live/buyers';
import {describeLiveError,LiveCancelled,LiveError} from '@/services/live/client';
import {createOperationClient} from '@/services/live/operations';
import {LeadLink} from './lead-workflow/link';
import {useOwnerDirectory} from './lead-workflow/owner-directory';
import {MarketPlanAccounts} from './market-plan-accounts';
import {MarketPlanProgress} from './market-plan-progress';
import {AcceptedDeals} from './accepted-deals';
import {PaidTrials} from './paid-trials';

type Plan=components['schemas']['MarketPlanView'];
type PlanPage=components['schemas']['MarketPlanPage'];
type Basis=components['schemas']['MarketPlanBasis'];
type Input=components['schemas']['MarketPlanInput'];
type Translate=(text:string)=>string;
const routes={direct:'Direct sales',distributor:'Distributor',partner:'Partner',marketplace:'Marketplace',other:'Other'} as const;
const measures={accounts_assessed:'Accounts assessed',deals_accepted:'Deals accepted',paid_trials:'Paid trials'} as const;

function country(code:string,locale:string){
  return new Intl.DisplayNames([locale],{type:'region',fallback:'code'}).of(code)??code;
}

export function LiveMarketPlans({planId,handoffId,canEdit,ownMembershipId,locale,t,onNavigate}:{
  planId:string|null;handoffId:string|null;canEdit:boolean;ownMembershipId:string|null;locale:string;t:Translate;onNavigate:(path:string)=>void;
}){
  const {client,session}=useWorkspaceSession(),{workspace,project}=session.current();
  const [data,setData]=useState<PlanPage|null>(null),[error,setError]=useState('');
  const [offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0);
  const [editor,setEditor]=useState<'create'|'edit'|null>(null),[progressRevision,setProgressRevision]=useState(0);
  const search=new URLSearchParams({workspace:workspace!,project:project!});
  const href=`/app/market-plans?${search}`;
  const profileHref=`/app/discover/edit?${search}`;
  useEffect(()=>{
    const own=new AbortController(),ctx=buyerOperationContext(session);
    const options={...ctx,signal:AbortSignal.any([ctx.signal,own.signal])};
    void createOperationClient(client).requestOperation('listCommercialMarketPlans',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!},query:{plan_id:planId??undefined,offset,limit:20},
    },options).then(result=>{if(!own.signal.aborted&&ctx.isCurrent())setData(result);})
      .catch(cause=>{if(!own.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,planId,offset,refresh]);
  function reload(next=offset){setData(null);setError('');setOffset(next);setRefresh(value=>value+1);}
  function done(plan:Plan){
    setEditor(null);
    if(plan.id===planId)reload();
    else onNavigate(`${href}&plan=${plan.id}`);
  }
  const plan=planId?data?.items[0]:undefined;
  const basis=data?.reviewed_basis;
  const directory=useOwnerDirectory(ownMembershipId,canEdit&&!!(plan||editor));
  return <>
    {planId&&<div className="inline"><LeadLink href={href}>{t('All market plans')}</LeadLink></div>}
    {error?<div role="alert"><p>{t(error)}</p><button type="button" onClick={()=>reload()}>{t('Retry')}</button></div>:
      !data?<p role="status">{t('Loading market plans…')}</p>:editor?
        <MarketPlanForm current={editor==='edit'?plan:undefined} basis={basis??null} directory={directory}
          ownMembershipId={ownMembershipId} locale={locale} t={t} onCancel={()=>setEditor(null)} onSaved={done}
          onRefresh={()=>{setEditor(null);reload();}}/>:plan?<>
        <section className="panel" aria-label={t('Market plan')}>
          <div className="inline spread"><h2>{plan.name}</h2>{canEdit&&<button type="button" onClick={()=>setEditor('edit')}>{t('Edit market plan')}</button>}</div>
          <p>{country(plan.market,locale)} · {plan.segment} · {t(routes[plan.route_to_market])}</p>
          <p>{plan.target_count.toLocaleString(locale)} {t(measures[plan.target_measure])}</p>
          <p>{t('Next review')} {plan.next_review_on}</p>
          <p>{t('Plan owner')} · {directory.membershipName(plan.owner_membership_id)??t('Owner assigned')}</p>
          {plan.price_assumptions&&<div><h3>{t('Price assumptions')} · {plan.currency}</h3><p>{plan.price_assumptions}</p></div>}
          {plan.decision_notes&&<div><h3>{t('Decision notes')}</h3><p>{plan.decision_notes}</p></div>}
          <div><h3>{t('Offer revision')} {plan.offer_revision}</h3><p>{plan.offer_snapshot}</p></div>
          <LeadLink href={`/app/overview?${search}&review=1&profile=${plan.profile_id}`}>{t('Reviewed profile')} v{plan.profile_number}</LeadLink>
          {(!basis||basis.profile_id!==plan.profile_id)&&<p role="status">{t('This plan keeps its original reviewed offer.')}</p>}
        </section>
        {!handoffId&&<>
          <MarketPlanAccounts key={plan.id} planId={plan.id} canEdit={canEdit} t={t} onChanged={()=>setProgressRevision(value=>value+1)}/>
          <MarketPlanProgress key={`progress:${plan.id}:${progressRevision}`} plan={plan} locale={locale} t={t}/>
          {plan.target_measure==='paid_trials'&&<PaidTrials key={`trials:${plan.id}:${progressRevision}`} planId={plan.id}
            target={plan.target_count} locale={locale} t={t}/>}
        </>}
        <AcceptedDeals key={`deals:${plan.id}:${progressRevision}`} planId={plan.id} handoffId={handoffId} canPropose={canEdit} locale={locale} t={t}
          target={plan.target_measure==='deals_accepted'?plan.target_count:undefined}/>
        </>:planId?
        <p role="status">{t('This market plan is unavailable in the selected project.')}</p>:
        <section className="panel" aria-label={t('Market plans')}>
          <div className="inline spread">
            {!data.items.length&&<p>{t('No market plans yet.')}</p>}
            {canEdit&&!!basis?.markets.length&&<button type="button" onClick={()=>setEditor('create')}>{t('New market plan')}</button>}
          </div>
          {canEdit&&!basis?.markets.length&&<p>{t('Approve a profile for a project market to create a plan.')} <LeadLink href={profileHref}>{t('Offer & ideal customer profile')}</LeadLink></p>}
          {data.items.map(item=><article className="activity" key={item.id}>
            <div><h2>{item.name}</h2><p>{country(item.market,locale)} · {item.segment} · {t(routes[item.route_to_market])}</p></div>
            <LeadLink href={`${href}&plan=${item.id}`}>{t('Open market plan')}</LeadLink>
          </article>)}
          {data.total>data.limit&&<div className="inline">
            <button type="button" disabled={offset===0} onClick={()=>reload(Math.max(0,offset-data.limit))}>{t('Previous page')}</button>
            <span>{offset+1}–{Math.min(offset+data.limit,data.total)} / {data.total}</span>
            <button type="button" disabled={offset+data.limit>=data.total} onClick={()=>reload(offset+data.limit)}>{t('Next page')}</button>
          </div>}
        </section>}
  </>;
}

function MarketPlanForm({current,basis,ownMembershipId,directory,locale,t,onSaved,onCancel,onRefresh}:{
  current?:Plan;basis:Basis|null;ownMembershipId:string|null;directory:ReturnType<typeof useOwnerDirectory>;
  locale:string;t:Translate;onSaved:(plan:Plan)=>void;onCancel:()=>void;onRefresh:()=>void;
}){
  const {client,session}=useWorkspaceSession();
  const [input,setInput]=useState<Input>(()=>({
    name:current?.name??'',segment:current?.segment??'',route_to_market:current?.route_to_market??'direct',
    owner_membership_id:current?.owner_membership_id??ownMembershipId??'',currency:current?.currency??'',
    price_assumptions:current?.price_assumptions??'',decision_notes:current?.decision_notes??'',
    target_measure:current?.target_measure??'accounts_assessed',target_count:current?.target_count??1,
    next_review_on:current?.next_review_on??'',
  }));
  const [market,setMarket]=useState(current?.market??basis?.markets[0]??'');
  const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[stale,setStale]=useState(false),[error,setError]=useState('');
  const first=useRef<HTMLInputElement>(null),sending=useRef(false),intent=useRef(new ActionIntent<Plan>());
  useEffect(()=>{first.current?.focus();},[]);
  function change<K extends keyof Input>(key:K,value:Input[K]){setInput(previous=>({...previous,[key]:value}));}
  const pinned=current??basis;
  if(!pinned)return null;
  const disabled=busy||unknown;
  const owners=new Map(directory.items.map(row=>[row.membership_id,row.display_name]));
  if(input.owner_membership_id&&!owners.has(input.owner_membership_id)){
    owners.set(input.owner_membership_id,directory.membershipName(input.owner_membership_id)??t(current?'Current owner':'Plan owner'));
  }
  const ready=!!(market&&input.owner_membership_id&&input.name.trim()&&input.segment.trim()&&input.next_review_on
    &&/^[A-Z]{3}$/.test(input.currency)&&Number.isInteger(input.target_count)&&input.target_count>=1&&input.target_count<=1000000);
  async function submit(event:FormEvent){
    event.preventDefault();
    if(!pinned||!ready||stale||sending.current)return;
    const ctx=buyerOperationContext(session),api=createOperationClient(client);
    const path={workspace_id:ctx.workspace,project_id:ctx.project!};
    const body={...input,name:input.name.trim(),segment:input.segment.trim(),
      price_assumptions:input.price_assumptions.trim(),decision_notes:input.decision_notes.trim()};
    const creation={...body,market,profile_id:pinned.profile_id,profile_hash:pinned.profile_hash,offer_revision:pinned.offer_revision};
    sending.current=true;setBusy(true);setError('');
    try{
      const plan=await intent.current.run(JSON.stringify([ctx.identity,current?.id,current?.version,current?body:creation]),key=>current
        ? api.requestOperation('updateCommercialMarketPlan',{path:{...path,plan_id:current.id},body,
          header:{'Idempotency-Key':key,'If-Match':`"${current.version}"`}},ctx)
        : api.requestOperation('createCommercialMarketPlan',{path,body:creation,header:{'Idempotency-Key':key}},ctx));
      if(ctx.isCurrent())onSaved(plan);
    }catch(cause){
      if(ctx.isCurrent()&&!(cause instanceof LiveCancelled)){
        setStale(cause instanceof LiveError&&cause.status===412);
        setUnknown(!(cause instanceof LiveError)||cause.status===0||cause.status>=500);
        setError(describeLiveError(cause));
      }
    }finally{sending.current=false;if(ctx.isCurrent())setBusy(false);}
  }
  const title=t(current?'Edit market plan':'New market plan');
  return <form className="panel" aria-label={title} onSubmit={event=>void submit(event)}>
    <h2>{title}</h2>
    <p>{t('Reviewed profile')} v{pinned.profile_number} · {t('Offer revision')} {pinned.offer_revision}</p>
    <p>{pinned.offer_snapshot}</p>
    <fieldset disabled={disabled}>
      <div className="grid two-col">
        <label>{t('Plan name')}<input ref={first} required maxLength={200} value={input.name} onChange={e=>change('name',e.target.value)}/></label>
        <label>{t('Market')}<select aria-label={t('Market')} value={market} disabled={!!current} onChange={e=>setMarket(e.target.value)}>
          {(current?[current.market]:basis?.markets??[]).map(code=><option key={code} value={code}>{country(code,locale)}</option>)}
        </select></label>
        <label>{t('Target segment')}<input required maxLength={400} value={input.segment} onChange={e=>change('segment',e.target.value)}/></label>
        <label>{t('Route to market')}<select aria-label={t('Route to market')} value={input.route_to_market} onChange={e=>change('route_to_market',e.target.value as Input['route_to_market'])}>
          {Object.entries(routes).map(([key,label])=><option value={key} key={key}>{t(label)}</option>)}
        </select></label>
        <label>{t('Search owners')}<input value={directory.search} onChange={e=>directory.setSearch(e.target.value)}/></label>
        <label>{t('Plan owner')}<select aria-label={t('Plan owner')} required value={input.owner_membership_id} onChange={e=>change('owner_membership_id',e.target.value)}>
          <option value="">{t('Choose an owner')}</option>{[...owners].map(([id,name])=><option value={id} key={id}>{name}</option>)}
        </select></label>
        <label>{t('Target measure')}<select aria-label={t('Target measure')} value={input.target_measure} onChange={e=>change('target_measure',e.target.value as Input['target_measure'])}>
          {Object.entries(measures).map(([key,label])=><option value={key} key={key}>{t(label)}</option>)}
        </select></label>
        <label>{t('Target count')}<input type="number" required min={1} max={1000000} value={input.target_count||''} onChange={e=>change('target_count',Number(e.target.value))}/></label>
        <label>{t('Currency code')}<input required maxLength={3} pattern="[A-Z]{3}" value={input.currency} onChange={e=>change('currency',e.target.value.toUpperCase())}/></label>
        <label>{t('Next review')}<input type="date" required value={input.next_review_on} onChange={e=>change('next_review_on',e.target.value)}/></label>
      </div>
      {directory.loading&&<p role="status">{t('Loading owners…')}</p>}
      {directory.error&&<p role="alert">{t(directory.error)} <button type="button" onClick={directory.retry}>{t('Retry')}</button></p>}
      {directory.offset+20<directory.total&&<button type="button" onClick={directory.more}>{t('More owners')}</button>}
      <label>{t('Price assumptions')}<textarea maxLength={2000} value={input.price_assumptions} onChange={e=>change('price_assumptions',e.target.value)}/></label>
      <label>{t('Decision notes')}<textarea maxLength={2000} value={input.decision_notes} onChange={e=>change('decision_notes',e.target.value)}/></label>
    </fieldset>
    {unknown&&<p role="status">{t('Save again to confirm the original request.')}</p>}
    {error&&<p role="alert">{t(error)}</p>}
    <div className="inline">
      <button type="submit" disabled={busy||!ready||stale}>{t(busy?'Saving…':'Save market plan')}</button>
      {stale&&<button type="button" onClick={onRefresh}>{t('Reload market plans')}</button>}
      <button type="button" disabled={disabled} onClick={onCancel}>{t('Cancel')}</button>
    </div>
  </form>;
}
