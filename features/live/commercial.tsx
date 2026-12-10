'use client';
import {useEffect,useRef,useState} from 'react';
import type {components} from '@/services/generated/buyeros-api';
import {ActionIntent} from '@/services/live/action-intent';
import {buyerOperationContext,readProjectBuyer} from '@/services/live/buyers';
import {LiveCancelled,LiveError,describeLiveError} from '@/services/live/client';
import {toBuyers,type LiveBuyer} from '@/services/live/mapping';
import {createOperationClient} from '@/services/live/operations';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {LeadLink} from './lead-workflow/link';
import {CrmMatch} from './crm-match';
import {CrmHandoff} from './crm-handoff';
import {useOwnerDirectory} from './lead-workflow/owner-directory';

type Account=components['schemas']['CommercialAccountView'];
type AccountPage=components['schemas']['CommercialAccountPage'];
type Opportunity=components['schemas']['OpportunityView'];
type OpportunityInput=components['schemas']['OpportunityInput'];
type OpportunityPage=components['schemas']['OpportunityPage'];
type Translate=(text:string)=>string;
const stages={discovery:'Discovery',qualified:'Qualified',proposal:'Proposal submitted',negotiation:'Negotiation',won:'Won',lost:'Lost'} as const;

function paging(offset:number,total:number,limit:number,onPage:(offset:number)=>void,t:Translate){
  return total>limit&&<div className="inline">
    <button type="button" disabled={offset===0} onClick={()=>onPage(Math.max(0,offset-limit))}>{t('Previous page')}</button>
    <span>{offset+1}–{Math.min(offset+limit,total)} / {total}</span>
    <button type="button" disabled={offset+limit>=total} onClick={()=>onPage(offset+limit)}>{t('Next page')}</button>
  </div>;
}

export function LiveCommercial({buyerId,accountId,opportunityId,locale,canLink,canEdit,ownMembershipId,crmMatching,t,onNavigate}:{
  buyerId:string|null;accountId:string|null;opportunityId:string|null;locale:string;canLink:boolean;canEdit:boolean;ownMembershipId:string|null;
  crmMatching:boolean;t:Translate;onNavigate:(path:string)=>void;
}){
  const {client,session}=useWorkspaceSession();
  const {workspace,project}=session.current();
  const [accounts,setAccounts]=useState<AccountPage|null>(null),[offset,setOffset]=useState(0),[revision,setRevision]=useState(0);
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    const ctx=buyerOperationContext(session),api=createOperationClient(client);
    void api.requestOperation('listCommercialAccounts',{path:{workspace_id:ctx.workspace,project_id:ctx.project!},
      query:{offset,limit:20,buyer_id:buyerId??undefined,account_id:accountId??undefined}},
      {...ctx,signal:AbortSignal.any([controller.signal,ctx.signal])})
      .then(value=>{if(!controller.signal.aborted)setAccounts(value);})
      .catch(cause=>{if(!controller.signal.aborted&&!(cause instanceof LiveCancelled))setFailure(describeLiveError(cause));});
    return()=>controller.abort();
  },[client,session,buyerId,accountId,offset,revision]);
  const selected=(buyerId||accountId)?accounts?.items[0]:undefined;
  const scope=new URLSearchParams({workspace:workspace!,project:project!});
  const back=`/app/accounts?${scope}`;
  const prospect=`/app/discover?${scope}${buyerId?`&buyer=${encodeURIComponent(buyerId)}`:''}`;
  function changePage(next:number){setAccounts(null);setFailure('');setOffset(next);setRevision(value=>value+1);}
  return <>
    {(buyerId||accountId)&&<div className="inline"><LeadLink href={back}>{t('All accounts')}</LeadLink></div>}
    {failure?<div role="alert"><p>{t(failure)}</p><button type="button" onClick={()=>changePage(offset)}>{t('Retry accounts')}</button></div>:
      !accounts?<p role="status">{t('Loading accounts…')}</p>:selected?<>
        <section className="panel" aria-label={t('Commercial account')}>
          <h2>{selected.display_name}</h2>
          <p>{selected.legal_name}{selected.domain&&` · ${selected.domain}`}</p>
          <LeadLink href={`/app/discover?${scope}&buyer=${selected.buyer_id}`}>{t('Open prospect')}</LeadLink>
        </section>
        {crmMatching&&<CrmMatch key={`crm-${selected.id}`} account={selected.id} canReview={canLink} locale={locale}/>}
         <Opportunities key={selected.id} account={selected} opportunityId={opportunityId} locale={locale}
          canEdit={canEdit} ownMembershipId={ownMembershipId} crmMatching={crmMatching} canReviewCrm={canLink} t={t}/>
      </>:buyerId?<ProspectLink buyerId={buyerId} canLink={canLink} prospect={prospect} t={t}
        onLinked={id=>onNavigate(`/app/accounts?${scope}&account=${id}`)}/>:accountId?
        <p role="status">{t('This account is unavailable in the selected project.')}</p>:
        <section className="panel" aria-label={t('Accounts')}>
          {!accounts.items.length&&<p>{t('No prospects have been linked to accounts in this project.')}</p>}
          {accounts.items.map(account=><article className="activity" key={account.id}>
            <div><h2>{account.display_name}</h2><p>{account.legal_name}{account.domain&&` · ${account.domain}`}</p></div>
            <LeadLink href={`/app/accounts?${scope}&account=${account.id}`}>{t('Open account')}</LeadLink>
          </article>)}
          {paging(accounts.offset,accounts.total,accounts.limit,changePage,t)}
          <LeadLink href={prospect}>{t('Prospect review')}</LeadLink>
        </section>}
  </>;
}

function ProspectLink({buyerId,canLink,prospect,t,onLinked}:{
  buyerId:string;canLink:boolean;prospect:string;t:Translate;onLinked:(id:string)=>void;
}){
  const {client,session}=useWorkspaceSession();
  const [buyer,setBuyer]=useState<LiveBuyer>(),[reason,setReason]=useState(''),[reading,setReading]=useState(true);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[retry,setRetry]=useState(0);
  const sending=useRef(false),intent=useRef(new ActionIntent<Account>());
  useEffect(()=>{
    const own=new AbortController();
    void readProjectBuyer(client,session,buyerId,own.signal).then(result=>{
      if(!own.signal.aborted)setBuyer(toBuyers({items:[result]})[0]);
    }).catch(cause=>{
      if(!own.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));
    }).finally(()=>{if(!own.signal.aborted)setReading(false);});
    return()=>own.abort();
  },[client,session,buyerId,retry]);
  async function submit(event:React.FormEvent){
    event.preventDefault();
    if(!buyer||!canLink||reason.trim().length<3||sending.current)return;
    const ctx=buyerOperationContext(session),body={buyer_id:buyer.id,reason:reason.trim()};
    const version=`"${buyer.version}"`;
    sending.current=true;setBusy(true);setError('');
    try{
      const account=await intent.current.run(JSON.stringify([ctx.identity,body,version]),key=>
        createOperationClient(client).requestOperation('linkCommercialProspect',{
          path:{workspace_id:ctx.workspace,project_id:ctx.project!},header:{'Idempotency-Key':key,'If-Match':version},body,
        },ctx));
      if(ctx.isCurrent()){setUnknown(false);onLinked(account.id);}
    }catch(cause){
      if(ctx.isCurrent()&&!(cause instanceof LiveCancelled)){
        setUnknown(!(cause instanceof LiveError)||cause.status===0||cause.status>=500);
        setError(describeLiveError(cause));
      }
    }finally{sending.current=false;if(ctx.isCurrent())setBusy(false);}
  }
  return <section className="panel" aria-label={t('Prospect account link')}>
    {reading?<p role="status">{t('Loading buyer dossier...')}</p>:buyer&&<>
      <h2>{buyer.name}</h2>{buyer.domain&&<p>{buyer.domain}</p>}
      {canLink?<form onSubmit={event=>void submit(event)}>
        <label>{t('Reason for linking')}<textarea required minLength={3} maxLength={1000} value={reason}
          disabled={busy||unknown} onChange={event=>setReason(event.target.value)}/></label>
        <button type="submit" disabled={busy||reading||reason.trim().length<3}>{t(busy?'Saving…':'Review and link prospect')}</button>
      </form>:<p>{t('A reviewer can link this prospect to its account.')}</p>}
    </>}
    {unknown&&<p role="status">{t('Save again to confirm the original request.')}</p>}
    {error&&<p role="alert">{t(error)}</p>}
    {!busy&&!unknown&&error&&<button type="button" onClick={()=>{setReading(true);setBuyer(undefined);setError('');setRetry(value=>value+1);}}>{t('Refresh prospect')}</button>}
    <LeadLink href={prospect}>{t('Open prospect')}</LeadLink>
  </section>;
}

function Opportunities({account,opportunityId,locale,canEdit,ownMembershipId,crmMatching,canReviewCrm,t}:{
  account:Account;opportunityId:string|null;locale:string;canEdit:boolean;ownMembershipId:string|null;crmMatching:boolean;canReviewCrm:boolean;t:Translate;
}){
  const {client,session}=useWorkspaceSession(),{workspace,project}=session.current();
  const scope=new URLSearchParams({workspace:workspace!,project:project!});
  const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});
  const [page,setPage]=useState<OpportunityPage|null>(null),[loadError,setLoadError]=useState('');
  const [offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0);
  const [edit,setEdit]=useState<Opportunity|'new'|null>(null);
  const directory=useOwnerDirectory(ownMembershipId,canEdit);
  useEffect(()=>{
    const controller=new AbortController();
    const ctx=buyerOperationContext(session);
    void createOperationClient(client).requestOperation('listCommercialOpportunities',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!,account_id:account.id},
      query:{offset,limit:20,opportunity_id:opportunityId??undefined,include_handoffs:true},
    },{...ctx,signal:AbortSignal.any([controller.signal,ctx.signal])})
      .then(data=>{if(!controller.signal.aborted)setPage(data);})
      .catch(cause=>{if(!controller.signal.aborted&&!(cause instanceof LiveCancelled))setLoadError(describeLiveError(cause));});
    return()=>controller.abort();
  },[client,session,account.id,opportunityId,offset,refresh]);
  function readPage(next:number){setPage(null);setLoadError('');setOffset(next);setRefresh(value=>value+1);}
  return <section className="panel" aria-label={t('Opportunities')}>
    <div className="inline spread"><h2>{t('Opportunities')}</h2>
      {opportunityId?<LeadLink href={`/app/accounts?${scope}&account=${account.id}`}>{t('All opportunities')}</LeadLink>:
        canEdit&&edit===null&&<button type="button" onClick={()=>setEdit('new')}>{t('New opportunity')}</button>}
    </div>
    {edit!==null&&canEdit&&<OpportunityForm key={edit==='new'?'new':edit.id} accountId={account.id}
      current={edit==='new'?undefined:edit} directory={directory} ownMembershipId={ownMembershipId} t={t}
      onCancel={()=>setEdit(null)} onSaved={()=>{setEdit(null);readPage(edit==='new'?0:offset);}}/>}
    {loadError?<div role="alert"><p>{t(loadError)}</p><button type="button" onClick={()=>readPage(offset)}>{t('Retry opportunities')}</button></div>:
      !page?<p role="status">{t('Loading opportunities…')}</p>:<>
        {!page.items.length&&<p>{t(opportunityId?'This opportunity is unavailable in the selected account.':'No opportunities yet.')}</p>}
        {page.items.map(row=>{
          const handoff=page.accepted_handoffs?.find(item=>item.opportunity_id===row.id);
          return <div key={row.id}><article className="activity">
            <div><h3>{row.name}</h3><p>{row.offer} · {row.currency} · {t(stages[row.stage])}</p>
              <p>{directory.membershipName(row.owner_membership_id)??t('Owner assigned')}{row.next_action&&` · ${row.next_action}`}</p>
              {handoff&&<div>
                <p>{t('Accepted handoff')} · {handoff.plan_name} · {t('Opportunity revision')} {handoff.opportunity_version}</p>
                <p>{handoff.accepting_person} · <time dateTime={handoff.occurred_at}>{date.format(new Date(handoff.occurred_at))}</time></p>
                <LeadLink href={`/app/market-plans?${scope}&plan=${handoff.plan_id}&handoff=${handoff.proposal_id}`}>{t('Open handoff review')}</LeadLink>
              </div>}
            </div>
            {canEdit&&edit===null&&<button type="button" onClick={()=>setEdit(row)}>{t('Edit opportunity')}</button>}
             </article>
             {crmMatching&&<CrmHandoff account={account.id} opportunity={row.id} canReview={canReviewCrm} locale={locale}/>}
          </div>;
        })}
        {edit===null&&paging(page.offset,page.total,page.limit,readPage,t)}
      </>}
  </section>;
}

function OpportunityForm({current,accountId,ownMembershipId,directory,t,onCancel,onSaved}:{
  current?:Opportunity;accountId:string;ownMembershipId:string|null;directory:ReturnType<typeof useOwnerDirectory>;
  t:Translate;onCancel:()=>void;onSaved:()=>void;
}){
  const {client,session}=useWorkspaceSession();
  const [input,setInput]=useState<OpportunityInput>(()=>current?{
    name:current.name,offer:current.offer,stage:current.stage,currency:current.currency,
    next_action:current.next_action,owner_membership_id:current.owner_membership_id,
  }:{name:'',offer:'',stage:'discovery',currency:'',next_action:'',owner_membership_id:ownMembershipId??''});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false);
  const sending=useRef(false),intent=useRef(new ActionIntent<Opportunity>());
  const name=useRef<HTMLInputElement>(null);
  useEffect(()=>{name.current?.focus();},[]);
  const owners=new Map(directory.items.map(row=>[row.membership_id,row.display_name]));
  if(input.owner_membership_id&&!owners.has(input.owner_membership_id)){
    owners.set(input.owner_membership_id,directory.membershipName(input.owner_membership_id)??t('Current owner'));
  }
  const disabled=busy||unknown;
  function text(field:'name'|'offer'|'currency'|'next_action',value:string){setInput(previous=>({...previous,[field]:value}));}
  async function submit(event:React.FormEvent){
    event.preventDefault();if(sending.current)return;
    const ctx=buyerOperationContext(session),api=createOperationClient(client);
    const path={workspace_id:ctx.workspace,project_id:ctx.project!,account_id:accountId};
    const body={...input,name:input.name.trim(),offer:input.offer.trim(),next_action:input.next_action.trim()};
    sending.current=true;setBusy(true);setError('');
    try{
      await intent.current.run(JSON.stringify([ctx.identity,accountId,current?.id,current?.version,body]),key=>current
        ? api.requestOperation('updateCommercialOpportunity',{path:{...path,opportunity_id:current.id},
          header:{'Idempotency-Key':key,'If-Match':`"${current.version}"`},body},ctx)
        : api.requestOperation('createCommercialOpportunity',{path,header:{'Idempotency-Key':key},body},ctx));
      if(ctx.isCurrent()){setUnknown(false);onSaved();}
    }catch(cause){
      if(ctx.isCurrent()&&!(cause instanceof LiveCancelled)){
        setUnknown(!(cause instanceof LiveError)||cause.status===0||cause.status>=500);
        setError(describeLiveError(cause));
      }
    }finally{sending.current=false;if(ctx.isCurrent())setBusy(false);}
  }
  return <form className="panel" aria-label={t(current?'Edit opportunity':'New opportunity')} onSubmit={event=>void submit(event)}>
    <div className="grid two-col">
      <label>{t('Opportunity name')}<input ref={name} required maxLength={200} disabled={disabled} value={input.name} onChange={e=>text('name',e.target.value)}/></label>
      <label>{t('Offer')}<input required maxLength={400} disabled={disabled} value={input.offer} onChange={e=>text('offer',e.target.value)}/></label>
      <label>{t('Stage')}<select aria-label={t('Stage')} value={input.stage} disabled={disabled} onChange={e=>setInput(value=>({...value,stage:e.target.value as OpportunityInput['stage']}))}>
        {Object.entries(stages).map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}
      </select></label>
      <label>{t('Currency code')}<input required maxLength={3} pattern="[A-Z]{3}" disabled={disabled} value={input.currency} onChange={e=>text('currency',e.target.value.toUpperCase())}/></label>
      <label>{t('Search owners')}<input disabled={disabled} value={directory.search} onChange={e=>directory.setSearch(e.target.value)}/></label>
      <label>{t('Opportunity owner')}<select aria-label={t('Opportunity owner')} required disabled={disabled} value={input.owner_membership_id} onChange={e=>setInput(value=>({...value,owner_membership_id:e.target.value}))}>
        <option value="">{t('Choose an owner')}</option>{[...owners].map(([id,label])=><option value={id} key={id}>{label}</option>)}
      </select></label>
    </div>
    {directory.loading&&<p role="status">{t('Loading owners…')}</p>}
    {directory.error&&<p role="alert">{directory.error} <button type="button" disabled={disabled} onClick={directory.retry}>{t('Retry')}</button></p>}
    {directory.offset+20<directory.total&&<button type="button" disabled={disabled} onClick={directory.more}>{t('More owners')}</button>}
    <label>{t('Next commitment')}<textarea maxLength={500} disabled={disabled} value={input.next_action} onChange={e=>text('next_action',e.target.value)}/></label>
    {unknown&&<p role="status">{t('Save again to confirm the original request.')}</p>}
    {error&&<p role="alert">{t(error)}</p>}
    <div className="inline">
      <button type="submit" disabled={busy||!input.owner_membership_id||!input.name.trim()||!input.offer.trim()||!/^[A-Z]{3}$/.test(input.currency)}>{t(busy?'Saving…':'Save opportunity')}</button>
      <button type="button" disabled={disabled} onClick={onCancel}>{t('Cancel')}</button>
    </div>
  </form>;
}
