'use client';
import {useRef,useState,type FormEvent} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components} from '@/services/generated/buyeros-api';
import {ActionIntent} from '@/services/live/action-intent';
import {buyerOperationContext} from '@/services/live/buyers';
import {describeLiveError,LiveCancelled,LiveError} from '@/services/live/client';
import {createOperationClient} from '@/services/live/operations';
import {LeadLink} from './lead-workflow/link';
import {usePlanPage} from './market-plan-progress';
import {PlanOpportunityPicker,PlanRecordPaging,type PlanOpportunity} from './plan-opportunity-picker';

type Trial=components['schemas']['TrialProposalView'];
type Receipt=components['schemas']['TrialReceiptView'];
type Translate=(text:string)=>string;
const statuses={pending:'Awaiting payment review',verified:'Verified trial',withdrawn:'Withdrawn trial',
  superseded:'Superseded trial review',rejected:'Rejected payment evidence'} as const;
const readTrials=(api:ReturnType<typeof createOperationClient>,path:{workspace_id:string;project_id:string;plan_id:string},
  query:{offset:number;limit:number},ctx:ReturnType<typeof buyerOperationContext>)=>api.requestOperation('listPlanPaidTrials',{path,query},ctx);

export function PaidTrials({planId,target,locale,t}:{planId:string;target:number;locale:string;t:Translate}){
  const {session}=useWorkspaceSession(),{workspace,project}=session.current();
  const scope=new URLSearchParams({workspace:workspace!,project:project!});
  const {page,error,reload}=usePlanPage(planId,readTrials);
  const [editor,setEditor]=useState<{prior?:Trial;review?:Trial}|null>(null);
  const reviewTime=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});
  const paymentDate=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'});
  return <section className="panel" aria-label={t('Paid trials')}>
    <div className="inline spread"><h2>{t('Paid trials')}</h2>
      {page?.can_propose&&editor===null&&<button type="button" onClick={()=>setEditor({})}>{t('Propose trial verification')}</button>}
    </div>
    {error?<div role="alert"><p>{t(error)}</p><button type="button" onClick={()=>reload()}>{t('Retry')}</button></div>:
      !page?<p role="status">{t('Loading paid trials…')}</p>:page.mode==='awaiting_source'||page.paid_trials===null?
        <p>{t('Awaiting an authoritative payment source.')}</p>:<>
          <p aria-live="polite">{t('Synthetic payment records')} · {page.paid_trials.toLocaleString(locale)} / {target.toLocaleString(locale)}</p>
          {editor&&<TrialEditor key={editor.review?.id??editor.prior?.id??'new'} planId={planId} receipts={page.receipts}
            prior={editor.prior} review={editor.review} t={t} onClose={()=>setEditor(null)} onSaved={()=>{setEditor(null);reload(0);}}/>}
          {!page.items.length&&<p>{t('No trial verification proposals yet.')}</p>}
          {page.items.map(trial=><article className="activity" key={trial.id}>
            <div><h3>{trial.opportunity_name}</h3>
              <p>{t(statuses[trial.status])} · {t('Opportunity revision')} {trial.opportunity_version}</p>
              <p>{t('Synthetic receipt')} {trial.receipt_label} · <time dateTime={trial.paid_on}>{paymentDate.format(new Date(trial.paid_on))}</time></p>
              <p>{trial.reason}</p>
              {trial.reviewed_at&&<p><time dateTime={trial.reviewed_at}>{reviewTime.format(new Date(trial.reviewed_at))}</time> · {trial.review_reason}</p>}
              <LeadLink href={`/app/accounts?${scope}&account=${trial.account_id}&opportunity=${trial.opportunity_id}`}>{t('Open opportunity')}</LeadLink>
            </div>
            {editor===null&&trial.can_review&&<button type="button" onClick={()=>setEditor({review:trial})}>{t('Review trial verification')}</button>}
            {editor===null&&page.can_propose&&(trial.status==='verified'||trial.status==='withdrawn')&&
              <button type="button" onClick={()=>setEditor({prior:trial})}>{t('Propose correction')}</button>}
          </article>)}
          {editor===null&&<PlanRecordPaging page={page} onPage={reload} t={t}/>}
        </>}
  </section>;
}

function TrialEditor({planId,receipts,prior,review,t,onClose,onSaved}:{
  planId:string;receipts:Receipt[];prior?:Trial;review?:Trial;t:Translate;onClose:()=>void;onSaved:()=>void;
}){
  const {client,session}=useWorkspaceSession();
  const [opportunity,setOpportunity]=useState<PlanOpportunity|null>(null);
  const [receiptId,setReceiptId]=useState(prior?.receipt_id??''),[reason,setReason]=useState('');
  const [approved,setApproved]=useState(true),[action,setAction]=useState<'verify'|'withdraw'>('verify');
  const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState('');
  const sending=useRef(false),intent=useRef(new ActionIntent<Trial>());
  const choices=prior?receipts.filter(receipt=>receipt.trial_id===prior.trial_id):receipts;
  const selected=choices.find(receipt=>receipt.id===(action==='withdraw'?prior?.receipt_id:receiptId));
  const ready=reason.trim().length>=3&&(!!review||!!opportunity&&!!selected);
  async function submit(event:FormEvent){
    event.preventDefault();
    if(!ready||sending.current)return;
    const ctx=buyerOperationContext(session),api=createOperationClient(client);
    const path={workspace_id:ctx.workspace,project_id:ctx.project!,plan_id:planId};
    sending.current=true;setBusy(true);setError('');
    try{
      if(review){
        const body={approved,reason:reason.trim()};
        await intent.current.run(JSON.stringify([ctx.identity,path,review.id,body]),key=>api.requestOperation('reviewPlanPaidTrial',{
          path:{...path,proposal_id:review.id},body,header:{'Idempotency-Key':key},
        },ctx));
      }else if(opportunity&&selected){
        const body={account_id:opportunity.account_id,opportunity_id:opportunity.id,opportunity_version:opportunity.version,
          receipt_id:selected.id,action,reason:reason.trim(),supersedes_id:prior?.id};
        await intent.current.run(JSON.stringify([ctx.identity,path,body]),key=>api.requestOperation('proposePlanPaidTrial',{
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
  const title=t(review?'Review trial verification':prior?'Propose correction':'Propose trial verification');
  const disabled=busy||uncertain;
  return <form className="panel" aria-label={title} onSubmit={event=>void submit(event)}>
    <h3>{title}</h3>
    <fieldset disabled={disabled}>
      {review?<>
        <p>{review.opportunity_name} · {t('Opportunity revision')} {review.opportunity_version}</p>
        <p>{t('Synthetic receipt')} {review.receipt_label} · {review.paid_on} · {t(review.action==='withdraw'?'Withdraw verification':'Verify payment')}</p>
        <label>{t('Decision')}<select value={String(approved)} onChange={event=>setApproved(event.target.value==='true')}>
          <option value="true">{t('Approve')}</option><option value="false">{t('Reject')}</option>
        </select></label>
      </>:<>
        <PlanOpportunityPicker planId={planId} fixed={prior} t={t} onPick={setOpportunity}/>
        {prior?.status==='verified'&&<label>{t('Correction')}<select value={action} onChange={event=>setAction(event.target.value as typeof action)}>
          <option value="verify">{t('Correct payment evidence')}</option><option value="withdraw">{t('Withdraw verification')}</option>
        </select></label>}
        {action==='withdraw'?<p>{t('Synthetic receipt')} {prior?.receipt_label}</p>:
          <label>{t('Synthetic receipt')}<select aria-label={t('Synthetic receipt')} required value={receiptId} onChange={event=>setReceiptId(event.target.value)}>
            <option value="">{t('Choose a receipt')}</option>{choices.map(receipt=><option key={receipt.id} value={receipt.id}>
              {receipt.label} · {receipt.paid_on}
            </option>)}
          </select></label>}
      </>}
      <label>{t('Reason')}<textarea required minLength={3} maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)}/></label>
    </fieldset>
    {error&&<p role="alert">{t(error)}</p>}
    {uncertain&&<p role="status">{t('Save again to confirm the original request.')}</p>}
    <div className="inline"><button type="submit" disabled={!ready||busy}>{t('Save trial verification')}</button>
      <button type="button" disabled={disabled} onClick={onClose}>{t('Cancel')}</button></div>
  </form>;
}
