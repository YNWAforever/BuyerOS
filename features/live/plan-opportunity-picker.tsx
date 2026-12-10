'use client';
import {useEffect,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components} from '@/services/generated/buyeros-api';
import {buyerOperationContext} from '@/services/live/buyers';
import {describeLiveError,LiveCancelled} from '@/services/live/client';
import {createOperationClient} from '@/services/live/operations';

type Accounts=components['schemas']['PlanAccountPage'];
type Opportunities=components['schemas']['OpportunityPage'];
export type PlanOpportunity=components['schemas']['OpportunityView'];
type Translate=(text:string)=>string;

export function PlanRecordPaging({page,onPage,t}:{page:{offset:number;limit:number;total:number};onPage:(offset:number)=>void;t:Translate}){
  if(page.total<=page.limit)return null;
  return <div className="inline">
    <button type="button" disabled={page.offset===0} onClick={()=>onPage(Math.max(0,page.offset-page.limit))}>{t('Previous page')}</button>
    <span>{page.offset+1}–{Math.min(page.offset+page.limit,page.total)} / {page.total}</span>
    <button type="button" disabled={page.offset+page.limit>=page.total} onClick={()=>onPage(page.offset+page.limit)}>{t('Next page')}</button>
  </div>;
}

export function PlanOpportunityPicker({planId,fixed,t,onPick}:{
  planId:string;fixed?:{account_id:string;opportunity_id:string};t:Translate;onPick:(row:PlanOpportunity|null)=>void;
}){
  const {client,session}=useWorkspaceSession();
  const [accounts,setAccounts]=useState<Accounts|null>(null),[accountOffset,setAccountOffset]=useState(0);
  const [opportunities,setOpportunities]=useState<Opportunities|null>(null),[opportunityOffset,setOpportunityOffset]=useState(0);
  const [account,setAccount]=useState(fixed?.account_id??''),[opportunity,setOpportunity]=useState('');
  const [accountError,setAccountError]=useState(''),[opportunityError,setOpportunityError]=useState('');
  const [revision,setRevision]=useState(0);
  const fixedId=fixed?.opportunity_id;
  useEffect(()=>{
    if(fixedId)return;
    const own=new AbortController(),ctx=buyerOperationContext(session);
    void createOperationClient(client).requestOperation('listMarketPlanAccounts',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId},query:{offset:accountOffset,limit:20},
    },{...ctx,signal:AbortSignal.any([ctx.signal,own.signal])}).then(data=>{
      if(!own.signal.aborted&&ctx.isCurrent())setAccounts(data);
    }).catch(cause=>{if(!own.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setAccountError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,planId,fixedId,accountOffset,revision]);
  useEffect(()=>{
    if(!account)return;
    const own=new AbortController(),ctx=buyerOperationContext(session);
    void createOperationClient(client).requestOperation('listCommercialOpportunities',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!,account_id:account},
      query:{offset:opportunityOffset,limit:20,opportunity_id:fixedId},
    },{...ctx,signal:AbortSignal.any([ctx.signal,own.signal])}).then(data=>{
      if(own.signal.aborted||!ctx.isCurrent())return;
      setOpportunities(data);
      if(fixedId)onPick(data.items[0]??null);
    }).catch(cause=>{if(!own.signal.aborted&&ctx.isCurrent()&&!(cause instanceof LiveCancelled))setOpportunityError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,account,fixedId,onPick,opportunityOffset,revision]);
  function chooseAccount(value:string){
    setAccount(value);setOpportunity('');setOpportunities(null);setOpportunityOffset(0);setOpportunityError('');onPick(null);
  }
  function retry(){setAccountError('');setOpportunityError('');setRevision(value=>value+1);}
  const fixedOpportunity=opportunities?.items[0];
  return <>
    {!fixedId&&<>
      <label>{t('Commercial account')}<select aria-label={t('Commercial account')} required value={account} onChange={event=>chooseAccount(event.target.value)}>
        <option value="">{t('Choose an account')}</option>{accounts?.items.map(({account})=><option key={account.id} value={account.id}>
          {[account.display_name,account.legal_name!==account.display_name?account.legal_name:null,account.domain].filter(Boolean).join(' · ')}
        </option>)}
      </select></label>
      {accounts&&<PlanRecordPaging page={accounts} t={t} onPage={offset=>{chooseAccount('');setAccounts(null);setAccountOffset(offset);}}/>}
      {accounts?.total===0&&<p>{t('Link an account to this plan first.')}</p>}
    </>}
    {account&&(fixedId?<>
      {fixedOpportunity&&<p>{fixedOpportunity.name} · {t('Opportunity revision')} {fixedOpportunity.version}</p>}
      {opportunities?.total===0&&<p>{t('This opportunity is unavailable in the selected account.')}</p>}
    </>:<>
      <label>{t('Opportunity')}<select aria-label={t('Opportunity')} required value={opportunity} onChange={event=>{
        const id=event.target.value;setOpportunity(id);onPick(opportunities?.items.find(item=>item.id===id)??null);
      }}><option value="">{t('Choose an opportunity')}</option>{opportunities?.items.map(item=><option key={item.id} value={item.id}>
        {item.name} · v{item.version}
      </option>)}</select></label>
      {opportunities&&<PlanRecordPaging page={opportunities} t={t} onPage={offset=>{
        setOpportunity('');setOpportunities(null);onPick(null);setOpportunityOffset(offset);
      }}/>}
      {opportunities?.total===0&&<p>{t('Create an opportunity for this account first.')}</p>}
    </>)}
    {(accountError||opportunityError)&&<div role="alert"><p>{t(accountError||opportunityError)}</p>
      <button type="button" onClick={retry}>{t('Retry')}</button></div>}
  </>;
}
