'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {ActionIntent} from '@/services/live/action-intent';
import {describeLiveError,LiveCancelled} from '@/services/live/client';
import {leadContext} from '@/services/live/lead-context';

type Identity={legal_name:string;registry_id:string|null;domain:string|null};
type Local=Identity&{reviewed_at:string};
type External=Identity&{external_id:string;country:string|null;revision:number;source_at:string};
type Review={version:number;reviewed_at:string;reason:string;local_evidence:Local;source:External};
type Comparison={connection:string;local:Local;local_digest:string;candidates:External[];current_version:number;
  history:Review[];more_candidates:boolean;more_history:boolean};
const zh:Record<string,string>={
  'CRM matching':'CRM 帳戶配對','Local account':'本地帳戶','Registry ID':'註冊編號','Country':'國家或地區','Domain':'網域',
  'Source time':'來源時間','Account link reviewed':'帳戶連結審核時間','CRM revision':'CRM 修訂','Review reason':'審核原因',
  'Confirm match':'確認配對','Match history':'配對紀錄','Current match':'目前配對','Review':'審核',
  'No CRM candidates for this account.':'此帳戶沒有可供審核的 CRM 記錄。','Previous':'上一頁','Next':'下一頁',
  'Fictional CRM':'模擬 CRM','Unavailable':'未提供','Loading…':'載入中…','Refresh':'重新載入',
};

export function CrmMatch({account,canReview,locale}:{account:string;canReview:boolean;locale:string}){
  const {client,session}=useWorkspaceSession();
  const [data,setData]=useState<Comparison|null>(null),[selected,select]=useState(''),[reason,setReason]=useState('');
  const [offset,setOffset]=useState(0),[historyOffset,setHistoryOffset]=useState(0),[refresh,setRefresh]=useState(0);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const intent=useRef(new ActionIntent<Review>());
  const sending=useRef(false);
  const t=(label:string)=>locale==='zh-HK'?(zh[label]??label):label;
  const date=(value:string)=><time dateTime={value}>{new Date(value).toLocaleString(locale)}</time>;
  const path=useCallback((workspace:string,project:string)=>`/v1/workspaces/${workspace}/projects/${project}/commercial/accounts/${account}/crm-match`,[account]);
  useEffect(()=>{
    const controller=new AbortController(),ctx=leadContext(session,controller.signal);
    void ctx.getToken().then(token=>client.request<Comparison>({
      path:`${path(ctx.workspace,ctx.project!)}?offset=${offset}&history_offset=${historyOffset}`,scope:ctx.identity,token,signal:ctx.signal,
    })).then(value=>{if(ctx.isCurrent()&&!controller.signal.aborted)setData(value);})
      .catch(cause=>{if(!controller.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return ()=>controller.abort();
  },[client,session,path,offset,historyOffset,refresh]);
  function reload(){setData(null);setError('');setRefresh(n=>n+1);}
  async function save(event:React.FormEvent){
    event.preventDefault();
    const source=data?.candidates.find(candidate=>candidate.external_id===selected);
    if(!canReview||!data||!source||reason.trim().length<3||sending.current)return;
    const ctx=leadContext(session);
    const body={external_id:source.external_id,source_revision:source.revision,expected_version:data.current_version,
      local_digest:data.local_digest,reason:reason.trim()};
    sending.current=true;setBusy(true);setError('');
    try{
      await intent.current.run(JSON.stringify([ctx.identity,account,body]),async key=>client.request<Review>({
        path:path(ctx.workspace,ctx.project!),method:'POST',scope:ctx.identity,token:await ctx.getToken(),signal:ctx.signal,idempotencyKey:key,body,
      }));
      if(ctx.isCurrent()){select('');setReason('');setHistoryOffset(0);reload();}
    }catch(cause){if(ctx.isCurrent()&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));}
    finally{sending.current=false;if(ctx.isCurrent())setBusy(false);}
  }
  function identity(row:Identity,country?:string|null){
    return <dl><dt>{t('Registry ID')}</dt><dd>{row.registry_id??t('Unavailable')}</dd>
      {country!==undefined&&<><dt>{t('Country')}</dt><dd>{country??t('Unavailable')}</dd></>}
      <dt>{t('Domain')}</dt><dd>{row.domain??t('Unavailable')}</dd></dl>;
  }
  function historical(offsetChange:number){setData(null);setHistoryOffset(offsetChange);setError('');}
  function nextCandidates(offsetChange:number){setData(null);select('');setOffset(offsetChange);setError('');}
  return <section className="panel" aria-label={t('CRM matching')}><h2>{t('CRM matching')}</h2>
    {error&&<p role="alert">{error} <button type="button" disabled={busy} onClick={reload}>{t('Refresh')}</button></p>}
    {!data&&!error&&<p role="status">{t('Loading…')}</p>}
    {data&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,240px),1fr))',gap:'1rem'}}>
      <section aria-label={t('Local account')}><h3>{t('Local account')}</h3><strong>{data.local.legal_name}</strong>
        {identity(data.local)}<p>{t('Account link reviewed')} · {date(data.local.reviewed_at)}</p></section>
      <form onSubmit={event=>void save(event)}><h3>{t(data.connection)}</h3>
        {!data.candidates.length&&<p>{t('No CRM candidates for this account.')}</p>}
        {data.candidates.map(row=><article key={row.external_id} className="activity"><div>
          {canReview?<label><input type="radio" name="crm-candidate" value={row.external_id} checked={selected===row.external_id}
            disabled={busy} onChange={()=>select(row.external_id)}/>{row.legal_name} · {row.external_id}</label>:<strong>{row.legal_name} · {row.external_id}</strong>}
          {identity(row,row.country)}<p>{t('Source time')} · {date(row.source_at)} · {t('CRM revision')} {row.revision}</p>
        </div></article>)}
        {(offset>0||data.more_candidates)&&<div className="inline"><button type="button" disabled={busy||!offset} onClick={()=>nextCandidates(offset-20)}>{t('Previous')}</button>
          <button type="button" disabled={busy||!data.more_candidates} onClick={()=>nextCandidates(offset+20)}>{t('Next')}</button></div>}
        {canReview&&data.candidates.length>0&&<><label>{t('Review reason')}<textarea value={reason} disabled={busy} onChange={e=>setReason(e.target.value)} required minLength={3} maxLength={1000}/></label>
          <button disabled={busy||!selected||reason.trim().length<3}>{t('Confirm match')}</button></>}
      </form>
    </div>
    {data.history.length>0&&<section aria-label={t('Match history')}><h3>{t('Match history')}</h3>
      {data.history.map(row=><details key={row.version}><summary>{row.version===data.current_version?t('Current match'):`${t('Review')} ${row.version}`} · {row.source.external_id} · {row.source.country}</summary>
        <p>{row.reason} · {date(row.reviewed_at)}</p><h4>{t('Local account')} · {row.local_evidence.legal_name}</h4>{identity(row.local_evidence)}
        <h4>{t(data.connection)} · {row.source.legal_name}</h4>{identity(row.source,row.source.country)}
        <p>{t('Source time')} · {date(row.source.source_at)} · {t('CRM revision')} {row.source.revision}</p></details>)}
      {(historyOffset>0||data.more_history)&&<div className="inline"><button type="button" disabled={busy||!historyOffset} onClick={()=>historical(historyOffset-20)}>{t('Previous')}</button>
        <button type="button" disabled={busy||!data.more_history} onClick={()=>historical(historyOffset+20)}>{t('Next')}</button></div>}
    </section>}</>}
  </section>;
}
