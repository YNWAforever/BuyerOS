'use client';
import {useEffect,useRef,useState} from 'react';
import {LiveCancelled,describeLiveError} from '@/services/live/client';
import {ActionIntent} from '@/services/live/action-intent';
import {utcMonth,getUsage,type Usage} from '@/services/live/usage';
import {listOutcomes,recordOutcome,correctOutcome,type Outcome,type OutcomePage} from '@/services/live/outcomes';
import {useWorkspaceSession,useSessionSnapshot} from '@/features/providers/workspace-session';
import {LiveBuyerResults} from './buyer-results';

function money(value:{amount:string;currency:string}|null|undefined){return value?`${value.amount} ${value.currency}`:'—';}
function utcDate(value:string){return `${value}T00:00:00.000Z`;}
function localInput(value:string){const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
function localeDate(value:string,locale:'en'|'zh-HK'){return new Date(value).toLocaleString(locale==='zh-HK'?'zh-HK':'en-US');}

export function LiveUsage({t}:{t:(value:string)=>string}){
  const {client,session}=useWorkspaceSession(),{scope,identity}=useSessionSnapshot();
  const [applied,setApplied]=useState(()=>utcMonth()),[refresh,setRefresh]=useState(0);
  const [from,setFrom]=useState(applied.from.slice(0,10)),[to,setTo]=useState(applied.to.slice(0,10));
  const periodChanged=utcDate(from)!==applied.from||utcDate(to)!==applied.to;
  const [usage,setUsage]=useState<Usage|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
  useEffect(()=>{
    if(!scope.workspace||!scope.project)return;
    let active=true;
    void getUsage(client,session,applied.from,applied.to).then(value=>{if(active)setUsage(value);})
      .catch(cause=>{if(active&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[client,session,identity,scope.workspace,scope.project,applied,refresh]);
  function apply(){
    if(!from||!to||from>=to){setError('Choose an increasing UTC date range.');return;}
    setUsage(null);setLoading(true);setError('');setApplied({from:utcDate(from),to:utcDate(to)});
  }
  return <section className="panel" aria-label={t('Usage')}><h2>{t('Usage')}</h2>
    <div className="inline live-usage-controls"><label>{t('From UTC')} <input type="date" aria-label={t('From UTC')} value={from} onChange={e=>setFrom(e.target.value)}/></label>
      <label>{t('To UTC')} <input type="date" aria-label={t('To UTC')} value={to} onChange={e=>setTo(e.target.value)}/></label>
      <button type="button" onClick={apply}>{t('Apply period')}</button><button type="button" onClick={()=>{setUsage(null);setLoading(true);setError('');setRefresh(v=>v+1);}}>{t('Refresh usage')}</button></div>
    {periodChanged&&<p role="status">{t('Apply the edited dates to change the report period.')}</p>}
    {loading&&<p role="status">{t('Loading usage…')}</p>}{error&&<p role="alert">{t(error)}</p>}
    {usage&&<>
      <section aria-label={t('Usage for the applied period')}>
        <h3>{t('Usage for the applied period')}</h3>
        <p>{t('{from} to {to} UTC, excluding the end date.').replace('{from}',new Date(usage.from).toISOString().slice(0,10)).replace('{to}',new Date(usage.to).toISOString().slice(0,10))}</p>
        <div className="grid two-col">
          <div className="activity"><b>{t('Settled metered cost')}</b><p>{money(usage.total_settled)}</p></div>
          <div className="activity"><b>{t('New accepted companies')}</b><p>{usage.accepted_company_count}</p></div>
          <div className="activity"><b>{t('Contactable accepted companies')}</b><p>{usage.eligible_contactable_company_count}</p></div>
          <div className="activity"><b>{t('Blended cost per accepted company')}</b><p>{money(usage.cost_per_accepted_company)}</p></div>
          <div className="activity"><b>{t('Blended cost per contactable company')}</b><p>{money(usage.cost_per_contactable_accepted_company)}</p></div>
        </div>
        <details><summary>{t('How these metrics are calculated')}</summary><p>{t(usage.denominator_definition)}</p></details>
        <details><summary>{t('Settled cost by category')}</summary>{usage.categories.map(row=><p key={row.category}>{t(row.category)}: {money(row.settled)}</p>)}</details>
      </section>
      <section aria-label={t('Current budget and holds')}>
        <h3>{t('Current budget and holds')}</h3>
        <p>{t('As of')} <time dateTime={usage.as_of}>{new Date(usage.as_of).toISOString().slice(0,16).replace('T',' ')} UTC</time></p>
        <div className="grid two-col">
          <div className="activity"><b>{t('Active holds')}</b><p>{money(usage.total_reserved)}</p></div>
          <div className="activity"><b>{t('Remaining approved budget for the current billing period')}</b><p>{money(usage.remaining)}</p></div>
        </div>
        <details><summary>{t('Active holds by category')}</summary>{usage.categories.map(row=><p key={row.category}>{t(row.category)}: {money(row.reserved)}</p>)}</details>
      </section>
      <details><summary>{t('Technical details')}</summary><p>{t('Project')}: <code>{usage.project_id}</code></p></details>
    </>}
  </section>;
}

type OutcomeDraft={stage:Outcome['stage'];occurred:string;notes:string;reason:string};
const emptyDraft:OutcomeDraft={stage:'reply',occurred:'',notes:'',reason:''};

export function LiveResults({locale,canReview,canEdit,canQuote,canAssign,canImport=false,contextualStudio=false,ownMembershipId,t}:{locale:'en'|'zh-HK';canReview:boolean;canEdit:boolean;canQuote:boolean;canAssign:boolean;canImport?:boolean;contextualStudio?:boolean;ownMembershipId:string|null;t:(value:string)=>string}){
  const {client,session}=useWorkspaceSession(),scope=useSessionSnapshot().scope;
  const canRecord=canEdit||canReview;
  const [buyer,setBuyer]=useState<{id:string;name:string}|null>(null);
  const [correcting,setCorrecting]=useState<Outcome|null>(null);
  const [drafts,setDrafts]=useState<Record<string,OutcomeDraft>>({});
  const [page,setPage]=useState<OutcomePage|null>(null),[offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0);
  const [error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const saving=useRef(false),stageInput=useRef<HTMLSelectElement>(null);
  const intents=useRef(new Map<string,ActionIntent<Outcome>>());
  const draftKey=correcting?`correction:${correcting.id}`:buyer?`buyer:${buyer.id}`:null;
  const {stage,occurred,notes,reason}=(draftKey&&drafts[draftKey])||emptyDraft;
  useEffect(()=>{if(buyer||correcting)stageInput.current?.focus();},[buyer,correcting]);
  useEffect(()=>{
    if(!scope.workspace||!scope.project)return;
    let active=true;
    void listOutcomes(client,session,offset).then(value=>{if(active)setPage(value);})
      .catch(cause=>{if(active&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[client,session,scope.workspace,scope.project,offset,refresh]);
  function openBuyer(id:string,name:string){
    if(!canRecord||saving.current)return;
    const key=`buyer:${id}`;
    setDrafts(current=>current[key]?current:{...current,[key]:{...emptyDraft,occurred:localInput(new Date().toISOString())}});
    setBuyer({id,name});setCorrecting(null);setError('');
  }
  function startCorrection(row:Outcome){
    if(!canRecord||saving.current)return;
    const key=`correction:${row.id}`;
    setDrafts(current=>current[key]?current:{...current,[key]:{stage:row.stage,occurred:localInput(row.occurred_at),notes:row.notes,reason:''}});
    setCorrecting(row);setError('');
  }
  function updateDraft(patch:Partial<OutcomeDraft>){
    if(!draftKey||saving.current)return;
    setDrafts(current=>({...current,[draftKey]:{...current[draftKey],...patch}}));
  }
  function clearDraft(key:string){
    setDrafts(current=>{
      const next={...current};
      delete next[key];
      return next;
    });
  }
  async function submit(){
    if(!canRecord||!draftKey||saving.current)return;
    const target=correcting?.buyer_id||buyer?.id;
    if(!target||notes.trim().length<3||!occurred||correcting&&reason.trim().length<3){setError(t('Choose a buyer, time and notes. Corrections need a reason.'));return;}
    saving.current=true;setBusy(true);setError('');
    const identity=session.identity();
    try{
      const data={stage,occurred_at:new Date(occurred).toISOString(),notes:notes.trim()};
      const fingerprint=JSON.stringify({identity,target,data,reason:reason.trim(),correction:correcting?.id,version:correcting?.version});
      const intent=intents.current.get(draftKey)??new ActionIntent<Outcome>();
      intents.current.set(draftKey,intent);
      await intent.run(fingerprint,id=>correcting
        ? correctOutcome(client,session,correcting.id,correcting.version,{...data,reason:reason.trim()},id)
        : recordOutcome(client,session,{...data,buyer_id:target,source:'manual'},id));
      if(!session.isCurrent(identity))return;
      intents.current.delete(draftKey);
      if(correcting){clearDraft(draftKey);setCorrecting(null);}
      else setDrafts(current=>({...current,[draftKey]:{...current[draftKey],notes:''}}));
      setPage(null);setLoading(true);setOffset(0);setRefresh(v=>v+1);
    }catch(cause){if(session.isCurrent(identity)&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));}
    finally{saving.current=false;if(session.isCurrent(identity))setBusy(false);}
  }
  return <>
    <LiveBuyerResults {...{contextualStudio,locale,canReview,canEdit,canQuote,canAssign,canImport,ownMembershipId}}
      onManualOutcome={canRecord?openBuyer:undefined} manualOutcomeBusy={busy}/>
    <LiveUsage t={t}/>
    <section className="panel" aria-label={t('Manual outcomes')}><h2>{t('Manual outcomes')}</h2>
    <p>{t('These stages are entered by staff. They do not verify mailbox activity or send a message.')}</p>
    {canRecord&&<div><p>{correcting?t('Correcting an earlier event'):buyer?t('Selected buyer')+': '+buyer.name:t('Select a buyer in Results to record an outcome.')}</p>
      <div className="inline live-outcome-fields"><label>{t('Stage')} <select ref={stageInput} aria-label={t('Outcome stage')} disabled={busy||!draftKey} value={stage} onChange={e=>updateDraft({stage:e.target.value as OutcomeDraft['stage']})}>{(['reply','meeting','opportunity','disqualified'] as const).map(value=><option key={value} value={value}>{t(value)}</option>)}</select></label>
        <label>{t('Occurred at')} <input type="datetime-local" aria-label={t('Occurred at')} disabled={busy||!draftKey} value={occurred} onChange={e=>updateDraft({occurred:e.target.value})}/></label></div>
      <label>{t('Notes')} <textarea aria-label={t('Outcome notes')} disabled={busy||!draftKey} value={notes} onChange={e=>updateDraft({notes:e.target.value})} maxLength={2000}/></label>
      {correcting&&<label>{t('Correction reason')} <input aria-label={t('Correction reason')} disabled={busy} value={reason} onChange={e=>updateDraft({reason:e.target.value})} maxLength={1000}/></label>}
      <div className="inline"><button type="button" disabled={busy||!draftKey} onClick={()=>void submit()}>{busy?t('Saving…'):correcting?t('Append correction'):t('Record manual outcome')}</button>
        {correcting&&<button type="button" disabled={busy} onClick={()=>{clearDraft(`correction:${correcting.id}`);setCorrecting(null);setError('');}}>{t('Cancel correction')}</button>}</div></div>}
    {error&&<p role="alert">{error}</p>}{loading&&<p role="status">{t('Loading outcomes…')}</p>}
    {page&&<><p>{page.total} {t('outcome events')}</p>{page.items.length?page.items.map(row=><div className="activity" key={row.id}>
      <div><b>{t(row.stage)}</b><p>{t('Source')}: {t('manual')} · {t('Occurred at')}: {localeDate(row.occurred_at,locale)} · {t('Recorded at')}: {localeDate(row.recorded_at,locale)}</p>
        <p>{row.notes}{row.correction_reason&&<> · {t('Correction reason')}: {row.correction_reason}</>} · {t('Actor')}: {row.actor_display_name||t('Staff member (name unavailable)')}</p><details><summary>{t('Technical details')}</summary><p>{t('Actor')}: <code>{row.actor_id}</code> · {t('Selected buyer')}: <code>{row.buyer_id}</code>{row.supersedes_id&&<> · {t('Corrects')}: <code>{row.supersedes_id}</code></>}</p></details></div>
      {canRecord&&<button type="button" disabled={busy} onClick={()=>startCorrection(row)}>{t('Correct event')}</button>}</div>):<p>{t('No manual outcomes recorded.')}</p>}
      <div className="inline"><button disabled={offset===0} onClick={()=>{setPage(null);setLoading(true);setOffset(Math.max(0,offset-10));}}>{t('Previous')}</button>
        <span>{page.total?offset+1:0}–{Math.min(offset+page.items.length,page.total)} / {page.total}</span>
        <button disabled={offset+page.items.length>=page.total} onClick={()=>{setPage(null);setLoading(true);setOffset(offset+10);}}>{t('Next')}</button></div></>}
    </section>
  </>;
}
