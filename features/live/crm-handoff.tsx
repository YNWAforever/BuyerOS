'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {ActionIntent} from '@/services/live/action-intent';
import {describeLiveError,LiveCancelled} from '@/services/live/client';
import {leadContext} from '@/services/live/lead-context';

type Field={field:string;local:string;remote:string|null;owner:'local'|'crm';send:boolean};
type Comparison={connection:string;company:{legal_name:string;external_id:string;registry_id:string|null};match_version:number;opportunity_version:number;
  action:'create'|'link';deal:{external_id:string;name:string;revision:number}|null;fields:Field[]};
type Handoff={request_id:string;state:'queued'|'unknown'|'accepted'|'superseded'|'conflict';remote_deal_id:string|null;preview:Comparison};
type Readback={comparison:Comparison|null;digest?:string;candidates:{id:string;name:string}[];handoff:Handoff|null};
const zh:Record<string,string>={
  'CRM handoff':'CRM 交接','CRM destination':'CRM 目的地','New CRM deal':'新增 CRM 交易','Opportunity revision':'商機修訂',
  'Account match revision':'帳戶配對修訂','CRM deal revision':'CRM 交易修訂','Field':'欄位','BuyerOS value':'BuyerOS 值','CRM value':'CRM 值',
  'Field owner':'欄位負責方','Connector action':'連接器操作','Send':'傳送','Keep':'保留','Name':'名稱','Offer':'方案','Currency':'貨幣',
  'Stage':'階段','Owner':'負責人','Approve create':'核准建立','Approve link':'核准連結','Fictional CRM':'模擬 CRM',
  'Review the CRM account match before handing off this opportunity.':'請先審核 CRM 帳戶配對，再交接此商機。',
  'Request ID':'請求編號','CRM deal':'CRM 交易','Approved request':'已核准請求','Refresh status':'重新載入狀態','Loading…':'載入中…',
  'Queued':'已排隊','Awaiting acknowledgement':'等待確認','Accepted':'已接納','Source or access changed':'來源或權限已變更','CRM conflict':'CRM 資料衝突',
};
const status={queued:'Queued',unknown:'Awaiting acknowledgement',accepted:'Accepted',superseded:'Source or access changed',conflict:'CRM conflict'};
const fields:Record<string,string>={name:'Name',offer:'Offer',currency:'Currency',stage:'Stage',owner:'Owner'};

export function CrmHandoff({account,opportunity,canReview,locale}:{account:string;opportunity:string;canReview:boolean;locale:string}){
  const [open,setOpen]=useState(false);
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{locale==='zh-HK'?zh['CRM handoff']:'CRM handoff'}</summary>
    {open&&<HandoffReview {...{account,opportunity,canReview,locale}}/>}
  </details>;
}

function HandoffReview({account,opportunity,canReview,locale}:{account:string;opportunity:string;canReview:boolean;locale:string}){
  const {client,session}=useWorkspaceSession();
  const t=(key:string)=>locale==='zh-HK'?(zh[key]??key):key;
  const [link,setLink]=useState(''),[data,setData]=useState<Readback|null>(null),[retry,setRetry]=useState(0);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const intent=useRef(new ActionIntent<Handoff>());
  const path=useCallback((ws:string,project:string)=>`/v1/workspaces/${ws}/projects/${project}/commercial/accounts/${account}/crm-match/opportunities/${opportunity}/handoff`,[account,opportunity]);
  useEffect(()=>{
    const controller=new AbortController(),ctx=leadContext(session,controller.signal);
    const query=link?`?${new URLSearchParams({link_id:link})}`:'';
    void ctx.getToken().then(token=>client.request<Readback>({path:path(ctx.workspace,ctx.project!)+query,token,
      scope:ctx.identity,signal:ctx.signal})).then(result=>{
      if(ctx.isCurrent()&&!controller.signal.aborted)setData(result);
    }).catch(cause=>{if(ctx.isCurrent()&&!controller.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return ()=>controller.abort();
  },[client,session,path,link,retry]);
  function refresh(){setData(null);setError('');setLink('');setRetry(n=>n+1);}
  async function approve(){
    if(!canReview||!data?.digest||busy)return;
    const ctx=leadContext(session),body={digest:data.digest,link_id:link||null};
    setBusy(true);setError('');
    try{
      const result=await intent.current.run(JSON.stringify([ctx.identity,account,opportunity,body]),async key=>client.request<Handoff>({
        path:path(ctx.workspace,ctx.project!),scope:ctx.identity,token:await ctx.getToken(),signal:ctx.signal,
        method:'POST',idempotencyKey:key,body,
      }));
      if(ctx.isCurrent())setData(prior=>prior&&({...prior,handoff:result}));
    }catch(cause){if(ctx.isCurrent()&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));}
    finally{if(ctx.isCurrent())setBusy(false);}
  }
  const saved=data?.handoff;
  const final=saved&&['queued','unknown','accepted'].includes(saved.state);
  const preview=final?saved.preview:data?.comparison;
  return <section aria-label={t('CRM handoff')}>
    <button type="button" disabled={busy} onClick={refresh}>{t('Refresh status')}</button>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p role="status">{t('Loading…')}</p>}
    {saved&&<div aria-label={t('Approved request')}><p role="status">{t(status[saved.state])}</p>
      <p>{t('Request ID')} · <span style={{overflowWrap:'anywhere'}}>{saved.request_id}</span></p>
      {saved.remote_deal_id&&<p>{t('CRM deal')} · <span style={{overflowWrap:'anywhere'}}>{saved.remote_deal_id}</span></p>}</div>}
    {data&&!preview&&<p>{t('Review the CRM account match before handing off this opportunity.')}</p>}
    {preview&&<>
      <p>{t(preview.connection)} · {preview.company.legal_name} · {preview.company.external_id}
        {preview.company.registry_id&&` · ${preview.company.registry_id}`}</p>
      <p>{t('Opportunity revision')} {preview.opportunity_version} · {t('Account match revision')} {preview.match_version}</p>
      {preview.deal&&<p>{preview.deal.name} · {preview.deal.external_id} · {t('CRM deal revision')} {preview.deal.revision}</p>}
      {!final&&canReview&&<label>{t('CRM destination')} <select value={link} disabled={busy} onChange={event=>{
        setData(null);setError('');setLink(event.target.value);
      }}><option value="">{t('New CRM deal')}</option>{data?.candidates.map(row=><option key={row.id} value={row.id}>{row.name} · {row.id}</option>)}</select></label>}
      <div style={{overflowX:'auto'}}><table><thead><tr>{['Field','BuyerOS value','CRM value','Field owner','Connector action'].map(label=><th scope="col" key={label}>{t(label)}</th>)}</tr></thead>
        <tbody>{preview.fields.map(row=><tr key={row.field}><th scope="row">{t(fields[row.field]??row.field)}</th>
          <td style={{overflowWrap:'anywhere'}}>{row.local}</td><td>{row.remote??'—'}</td><td>{row.owner==='crm'?'CRM':'BuyerOS'}</td>
          <td>{row.send?t('Send'):preview.action==='link'?t('Keep'):'—'}</td></tr>)}</tbody></table></div>
      {!final&&canReview&&<button type="button" disabled={busy} onClick={()=>void approve()}>{t(preview.action==='link'?'Approve link':'Approve create')}</button>}
    </>}
  </section>;
}
