'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useWorkspaceSession,useSessionSnapshot} from '@/features/providers/workspace-session';
import {LiveCancelled,describeLiveError} from '@/services/live/client';
import {loadLeadCase,listLeadEvidence,type LeadObservationRecord} from '@/services/live/lead-workflow';
import type {LeadIntentInput} from '@/services/live/lead-intents';
import {useLeadOperation,LeadRecovery} from './operation';
import {leadText,leadTime,hktInput,hktIso,safeLeadUrl,type LeadLocale} from './copy';

const actions=['observation.append'] as const;
type Claim='employment'|'procurement_scope'|'channel_ownership';
const claimLabels={employment:'Employment',procurement_scope:'Purchasing responsibility',channel_ownership:'Channel ownership'};
function isClaim(value:string):value is Claim{return Object.hasOwn(claimLabels,value);}
type Replacement={id:string;claim:Claim;personId:string|null;personName:string;contactId:string|null;checkedAt:string};
export function LeadEvidencePanel({buyerId,locale,canEdit,onChanged=()=>{}}:{
  buyerId:string;locale:LeadLocale;canEdit:boolean;onChanged?:()=>void;
}){
  const {client,session}=useWorkspaceSession(),snapshot=useSessionSnapshot();
  const [history,setHistory]=useState<{offset:number;rows:LeadObservationRecord[];total:number}|null>(null),[error,setError]=useState('');
  const [offset,setOffset]=useState(0);
  const [draftClaim,setClaim]=useState<Claim>('employment'),[selection,setSelection]=useState({id:'new',name:''});
  const [replacement,setReplacement]=useState<Replacement|null>(null);
  const sourceInput=useRef<HTMLInputElement>(null);
  const claim=replacement?.claim??draftClaim;
  const person=replacement?(replacement.personId??''):selection.id;
  const [name,setName]=useState(''),[role,setRole]=useState(''),[observed,setObserved]=useState<string|null>(null);
  const [title,setTitle]=useState(''),[url,setUrl]=useState(''),[excerpt,setExcerpt]=useState('');
  const [kind,setKind]=useState<'official'|'professional'|'other'>('official'),[published,setPublished]=useState('');
  const [rationale,setRationale]=useState(''),[limitations,setLimitations]=useState('');
  const [stance,setStance]=useState<'supports'|'refutes'|'uncertain'>('supports');
  const [channelType,setChannelType]=useState<'business_email'|'business_phone'|'procurement_form'|'referral'>('business_email');
  const [channel,setChannel]=useState('');
  const t=(value:string)=>leadText(locale,value);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const identity=session.identity();
    const page=await listLeadEvidence(client,session,buyerId,offset,20,signal);
    if(signal?.aborted||!session.isCurrent(identity))throw new LiveCancelled('evidence scope changed');
    setHistory({offset,rows:page.items,total:page.total});setError('');
  },[client,session,buyerId,offset]);
  const readback=useCallback(async()=>{await refresh();setReplacement(null);onChanged();},[refresh,onChanged]);
  const operation=useLeadOperation(buyerId,actions,readback,locale);
  useEffect(()=>{
    const own=new AbortController();
    void loadLeadCase(client,session,buyerId,own.signal).then(current=>{
      if(!own.signal.aborted)setObserved(value=>value??hktInput(current.as_of));
    }).catch(cause=>{if(!own.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,buyerId,snapshot.identity]);
  useEffect(()=>{
    const own=new AbortController();
    void Promise.resolve().then(()=>refresh(own.signal)).catch(cause=>{
      if(!own.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));
    });
    return()=>own.abort();
  },[refresh,snapshot.identity]);
  const page=history?.offset===offset?history:null;
  const rows=page?.rows??null,total=page?.total??0;
  const people=new Map((rows??[]).flatMap(row=>row.person_id&&typeof row.person?.full_name==='string'
    ?[[row.person_id,row.person.full_name] as const]:[]));
  if(selection.name&&!people.has(selection.id))people.set(selection.id,selection.name);
  if(replacement?.personId&&!people.has(replacement.personId))people.set(replacement.personId,replacement.personName);
  const superseded=new Set(rows?.map(row=>row.supersedes_id));
  const disabled=operation.busy||operation.historyBlocked||operation.unknown||operation.pending.length>0;
  function replace(row:LeadObservationRecord){
    if(!isClaim(row.claim))return;
    setReplacement({id:row.id,claim:row.claim,personId:row.person_id??null,contactId:row.contact_id??null,
      personName:people.get(row.person_id??'')??t('Name unavailable'),checkedAt:row.checked_at});
    sourceInput.current?.focus();
  }
  async function save(event:React.FormEvent){
    event.preventDefault();
    if(!observed)return;
    const selected=person==='new'?{full_name:name,role:role||null}:person?{person_id:person}:null;
    const input:LeadIntentInput={action:'observation.append',buyer_id:buyerId,payload:{
      claim,stance,person:selected,checked_at:hktIso(observed),
      channel:replacement?.contactId?{contact_id:replacement.contactId}:claim==='channel_ownership'
        ?{type:channelType,value:channel,person_id:person&&person!=='new'?person:null}:null,
      sources:[{title,url,excerpt,source_kind:kind,published_on:published||null,published_precision:published?'date':null}],
      rationale,limitations:limitations||null,supersedes_id:replacement?.id,
    }};
    await operation.run(input,'Lead evidence saved.');
  }
  return <section className="panel" aria-label={t('Manual lead evidence')}>
    <h4>{t('Manual lead evidence')}</h4>
    <p>{t('Manual source verification does not verify delivery or grant sending permission.')}</p>
    {error&&<p role="alert">{t(error)}</p>}
    {rows===null&&!error&&<p role="status">{t('Loading lead evidence…')}</p>}
    {rows?.length===0&&<p>{t('No manual lead evidence yet.')}</p>}
    {rows?.map(row=><article className="activity" key={row.id}>
      <div><b>{row.person_id?(row.availability==='policy_blocked'?t('Name unavailable'):people.get(row.person_id)??t('Name unavailable')):t('Department or referral')}</b>
        <p>{t(isClaim(row.claim)?claimLabels[row.claim]:row.claim)} · {t(row.stance==='supports'?'Supports':row.stance==='refutes'?'Refutes':'Uncertain')}</p>
        <p>{t('Observed')}: <time dateTime={row.checked_at}>{leadTime(row.checked_at,locale)}</time></p>
        {row.redacted?<p>{t('Source evidence is unavailable or expired.')}</p>:<>
          <p>{row.rationale}</p>{row.limitations&&<p>{row.limitations}</p>}
          {row.channel&&<p>{row.channel.value as string} · {t(row.channel.validity==='provider_marked_valid'?'Technical check: provider marked valid':'Technical check: not tested')}</p>}
          {row.sources.map((source,index)=><div key={`${row.id}:${index}`}>
            {safeLeadUrl(source.url)?<a href={safeLeadUrl(source.url)!} target="_blank" rel="noopener noreferrer">{source.title}</a>:<span>{source.title}</span>}
            <blockquote>{source.excerpt}</blockquote>
            <small>{source.published_on?`${t('Publication date')}: ${source.published_on}`:t('No publication date supplied')}</small>
          </div>)}
        </>}
        {superseded.has(row.id)?<p>{t('Replaced by a later observation')}</p>:canEdit&&row.availability!=='policy_blocked'&&
          <button type="button" disabled={disabled||replacement!==null} onClick={()=>replace(row)}>{t('Record replacement evidence')}</button>}
      </div>
    </article>)}
    {history&&history.total>20&&<div className="inline"><button disabled={operation.busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-20))}>{t('Previous page')}</button>
      {rows&&<span>{offset+1}–{Math.min(total,offset+rows.length)} / {total}</span>}
      <button disabled={operation.busy||!rows||offset+rows.length>=total} onClick={()=>setOffset(offset+20)}>{t('Next page')}</button></div>}
    {canEdit&&<form onSubmit={event=>void save(event)}>
      {replacement&&<div className="inline">
        <p>{t('Replacing observation from')} <time dateTime={replacement.checkedAt}>{leadTime(replacement.checkedAt,locale)}</time></p>
        <button type="button" disabled={disabled} onClick={()=>setReplacement(null)}>{t('Cancel replacement')}</button>
      </div>}
      <div className="grid two-col">
        <label>{t('Evidence claim')}<select aria-label={t('Evidence claim')} value={claim} disabled={disabled||!!replacement} onChange={e=>{
          const next=e.target.value as Claim;
          setClaim(next);if(next!=='channel_ownership'&&!person)setSelection({id:'new',name:''});
        }}>
          <option value="employment">{t('Employment')}</option><option value="procurement_scope">{t('Purchasing responsibility')}</option><option value="channel_ownership">{t('Channel ownership')}</option>
        </select></label>
        <label>{t('Evidence person')}<select aria-label={t('Evidence person')} value={person} disabled={disabled||!!replacement}
          onChange={e=>setSelection({id:e.target.value,name:people.get(e.target.value)??''})}>
          <option value="new">{t('New person')}</option>{claim==='channel_ownership'&&<option value="">{t('Department or referral')}</option>}
          {[...people].map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select></label>
      </div>
      {person==='new'&&<div className="grid two-col"><label>{t('Person name')}<input aria-label={t('Person name')} required maxLength={200} disabled={disabled} value={name} onChange={e=>setName(e.target.value)}/></label>
        <label>{t('Person role')}<input aria-label={t('Person role')} maxLength={200} disabled={disabled} value={role} onChange={e=>setRole(e.target.value)}/></label></div>}
      {claim==='channel_ownership'&&!replacement?.contactId&&<div className="grid two-col"><label>{t('Channel type')}<select aria-label={t('Channel type')} value={channelType} disabled={disabled} onChange={e=>setChannelType(e.target.value as typeof channelType)}>
        <option value="business_email">{t('Business email')}</option><option value="business_phone">{t('Business phone')}</option><option value="procurement_form">{t('Procurement form')}</option><option value="referral">{t('Referral link')}</option>
      </select></label><label>{t('New channel value')}<input aria-label={t('New channel value')} required maxLength={400} disabled={disabled} value={channel} onChange={e=>setChannel(e.target.value)}/></label></div>}
      <div className="grid two-col"><label>{t('Evidence observed at (Hong Kong)')}<input aria-label={t('Evidence observed at (Hong Kong)')} type="datetime-local" required disabled={disabled} value={observed??''} onChange={e=>setObserved(e.target.value)}/></label>
        <label>{t('Source stance')}<select aria-label={t('Source stance')} value={stance} disabled={disabled} onChange={e=>setStance(e.target.value as typeof stance)}><option value="supports">{t('Supports')}</option><option value="refutes">{t('Refutes')}</option><option value="uncertain">{t('Uncertain')}</option></select></label></div>
      <label>{t('Evidence source title')}<input ref={sourceInput} aria-label={t('Evidence source title')} required maxLength={300} disabled={disabled} value={title} onChange={e=>setTitle(e.target.value)}/></label>
      <label>{t('Evidence source URL')}<input aria-label={t('Evidence source URL')} type="url" required maxLength={2048} disabled={disabled} value={url} onChange={e=>setUrl(e.target.value)}/></label>
      <label>{t('Evidence excerpt')}<textarea aria-label={t('Evidence excerpt')} required maxLength={4000} disabled={disabled} value={excerpt} onChange={e=>setExcerpt(e.target.value)}/></label>
      <div className="grid two-col"><label>{t('Source type')}<select aria-label={t('Source type')} value={kind} disabled={disabled} onChange={e=>setKind(e.target.value as typeof kind)}><option value="official">{t('Official')}</option><option value="professional">{t('Professional')}</option><option value="other">{t('Other')}</option></select></label>
        <label>{t('Publication date (optional)')}<input aria-label={t('Publication date (optional)')} type="date" disabled={disabled} value={published} onChange={e=>setPublished(e.target.value)}/></label></div>
      <label>{t('Evidence rationale')}<textarea aria-label={t('Evidence rationale')} required maxLength={4000} disabled={disabled} value={rationale} onChange={e=>setRationale(e.target.value)}/></label>
      <label>{t('Evidence limitations')}<textarea aria-label={t('Evidence limitations')} maxLength={4000} disabled={disabled} value={limitations} onChange={e=>setLimitations(e.target.value)}/></label>
      <button type="submit" disabled={disabled||!observed}>{t('Save lead evidence')}</button>
    </form>}
    <LeadRecovery operation={operation} locale={locale}/>
  </section>;
}
