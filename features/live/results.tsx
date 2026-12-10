'use client';
import {useEffect,useState} from 'react';
import {LiveCancelled,describeLiveError} from '@/services/live/client';
import {utcMonth,getUsage,type Usage} from '@/services/live/usage';
import {listOutcomes,type OutcomePage} from '@/services/live/outcomes';
import {useWorkspaceSession,useSessionSnapshot} from '@/features/providers/workspace-session';
import {LiveBuyerResults} from './buyer-results';
import {LeadLink} from './lead-workflow/link';
import {OutcomeFields,useOutcomeEditor} from './manual-outcome';

function money(value:{amount:string;currency:string}|null|undefined){return value?`${value.amount} ${value.currency}`:'—';}
function utcDate(value:string){return `${value}T00:00:00.000Z`;}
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

export function LiveResults({locale,canReview,canEdit,canQuote,canAssign,canImport=false,contextualStudio=false,ownMembershipId,t}:{locale:'en'|'zh-HK';canReview:boolean;canEdit:boolean;canQuote:boolean;canAssign:boolean;canImport?:boolean;contextualStudio?:boolean;ownMembershipId:string|null;t:(value:string)=>string}){
  const {client,session}=useWorkspaceSession(),scope=useSessionSnapshot().scope;
  const canRecord=canEdit||canReview;
  const [page,setPage]=useState<OutcomePage|null>(null),[offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0);
  const [error,setError]=useState(''),[loading,setLoading]=useState(true);
  const editor=useOutcomeEditor(canRecord,()=>{
    setPage(null);setLoading(true);setError('');setOffset(0);setRefresh(value=>value+1);
  });
  useEffect(()=>{
    if(!scope.workspace||!scope.project)return;
    let active=true;
    void listOutcomes(client,session,offset).then(value=>{if(active)setPage(value);})
      .catch(cause=>{if(active&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[client,session,scope.workspace,scope.project,offset,refresh]);
  return <>
    <LiveBuyerResults {...{contextualStudio,locale,canReview,canEdit,canQuote,canAssign,canImport,ownMembershipId}}
      outcomeEditor={canRecord?editor:undefined} showOutcomeAction/>
    <LiveUsage t={t}/>
    <section className="panel" aria-label={t('Manual outcomes')}><h2>{t('Manual outcomes')}</h2>
    <p>{t('These stages are entered by staff. They do not verify mailbox activity or send a message.')}</p>
    {canRecord&&<OutcomeFields editor={editor} t={t}/>}
    {error&&<p role="alert">{error}</p>}{loading&&<p role="status">{t('Loading outcomes…')}</p>}
    {page&&<><p>{page.total} {t('outcome events')}</p>{page.items.length?page.items.map(row=><div className="activity" key={row.id}>
      <div><b>{t(row.stage)}</b><p>{t('Source')}: {t('manual')} · {t('Occurred at')}: {localeDate(row.occurred_at,locale)} · {t('Recorded at')}: {localeDate(row.recorded_at,locale)}</p>
        <p>{row.notes}{row.correction_reason&&<> · {t('Correction reason')}: {row.correction_reason}</>} · {t('Actor')}: {row.actor_display_name||t('Staff member (name unavailable)')}</p><details><summary>{t('Technical details')}</summary><p>{t('Actor')}: <code>{row.actor_id}</code> · {t('Selected buyer')}: <code>{row.buyer_id}</code>{row.supersedes_id&&<> · {t('Corrects')}: <code>{row.supersedes_id}</code></>}</p></details></div>
      <div className="inline">
         {scope.workspace&&scope.project&&<LeadLink href={`/app/discover?${new URLSearchParams({workspace:scope.workspace,project:scope.project,buyer:row.buyer_id})}`}>{t('Open prospect')}</LeadLink>}
         {canRecord&&<button type="button" disabled={editor.busy} onClick={()=>editor.startCorrection(row)}>{t('Correct event')}</button>}
       </div></div>):<p>{t('No manual outcomes recorded.')}</p>}
      <div className="inline"><button disabled={offset===0} onClick={()=>{setPage(null);setLoading(true);setOffset(Math.max(0,offset-10));}}>{t('Previous')}</button>
        <span>{page.total?offset+1:0}–{Math.min(offset+page.items.length,page.total)} / {page.total}</span>
        <button disabled={offset+page.items.length>=page.total} onClick={()=>{setPage(null);setLoading(true);setOffset(offset+10);}}>{t('Next')}</button></div></>}
    </section>
  </>;
}
