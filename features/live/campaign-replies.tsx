'use client';
import {useCallback,useEffect,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {describeLiveError,LiveCancelled} from '@/services/live/client';
import {leadContext} from '@/services/live/lead-context';

const zh:Record<string,string>={
  'Reply inbox':'回覆收件箱','My campaign follow-ups':'我的推廣跟進','Open reply':'開啟回覆','No replies yet.':'尚未收到回覆。',
  'No campaign replies assigned to you.':'暫時沒有指派給你的推廣回覆。','Previous':'上一頁','Next':'下一頁','Refresh':'重新載入',
  'Original reply':'原始回覆','Original email':'原始電郵','From':'寄件人','To':'收件人','Open campaign revision':'開啟推廣修訂',
  'Account':'客戶','Opportunity':'商機','Sales owner':'銷售負責人','Choose':'請選擇','None':'無','Assign follow-up':'指派跟進',
  'Accepted':'已接手','Assigned':'已指派','Unassigned':'未指派','Accept follow-up':'接手跟進','Loading…':'載入中…','My work queue':'我的工作佇列',
};
type Summary={id:string;sender:string;subject:string;received_at:string;owner_id:string|null;accepted_at:string|null};
type Reply=Summary&{body:string;source_account_id:string|null;account_id:string|null;account_name?:string;opportunity_id:string|null;
  opportunity_name:string|null;owner_name:string|null;mine:boolean;campaign_id:string;revision:number;request_id:string;
  original:{sender:string;recipient:string;subject:string;body:string}};
type Option={id:string;name:string};
type Options={owners:Option[];accounts:Option[];opportunities:Option[]};
type Read=<T,>(suffix:string,signal?:AbortSignal,method?:'GET'|'PUT',body?:unknown)=>Promise<T>;

export function CampaignReplies({locale,selected,queue,canAssign,canAccept}:{locale:string;selected:string|null;queue:boolean;canAssign:boolean;canAccept:boolean}){
  const {client,session}=useWorkspaceSession();
  const t=(s:string)=>locale==='zh-HK'?(zh[s]??s):s;
  const {workspace,project}=session.current();
  const scope=new URLSearchParams({workspace:workspace!,project:project!}).toString();
  const [page,setPage]=useState<{items:Summary[];more:boolean}|null>(null),[reply,setReply]=useState<Reply|null>(null);
  const [offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const request:Read=useCallback(async<T,>(suffix:string,signal?:AbortSignal,method:'GET'|'PUT'='GET',body?:unknown)=>{
    const ctx=leadContext(session,signal);
    const response=await client.request<T>({path:`/v1/workspaces/${ctx.workspace}/projects/${ctx.project}/email-campaigns/reply-inbox${suffix}`,
      scope:ctx.identity,token:await ctx.getToken(),signal:ctx.signal,method,body});
    if(!ctx.isCurrent()||signal?.aborted)throw new LiveCancelled();
    return response;
  },[client,session]);
  useEffect(()=>{
    const own=new AbortController();
    void Promise.all([request<{items:Summary[];more:boolean}>(`?mine=${queue}&offset=${offset}`,own.signal),
      selected?request<Reply>(`/${selected}`,own.signal):null]).then(([list,item])=>{
      if(!own.signal.aborted){setPage(list);setReply(item);setError('');setBusy(false);}
    }).catch(cause=>{if(!own.signal.aborted&&!(cause instanceof LiveCancelled)){setError(describeLiveError(cause));setBusy(false);}});
    return ()=>own.abort();
  },[request,queue,offset,refresh,selected]);
  function reload(){setBusy(true);setRefresh(n=>n+1);}
  async function change(action:'assignment'|'acceptance',body?:unknown){
    if(!reply||busy)return;
    setBusy(true);setError('');
    try{await request(`/${reply.id}/${action}`,undefined,'PUT',body);reload();}
    catch(cause){if(!(cause instanceof LiveCancelled)){setError(describeLiveError(cause));setBusy(false);}}
  }
  const account=reply?.account_id??reply?.source_account_id;
  const title=t(queue?'My campaign follow-ups':'Reply inbox');
  return <section className="panel" aria-label={title}><h2>{title}</h2>
    <button type="button" disabled={busy} onClick={reload}>{t('Refresh')}</button>
    {error&&<p role="alert">{error}</p>}
    {!page&&!error&&<p role="status">{t('Loading…')}</p>}
    {page&&!page.items.length&&<p>{t(queue?'No campaign replies assigned to you.':'No replies yet.')}</p>}
    {page?.items.map(item=><article className="activity" key={item.id}><div><strong>{item.subject}</strong>
      <p>{item.sender} · {t(item.accepted_at?'Accepted':item.owner_id?'Assigned':'Unassigned')}</p></div>
      <a href={`/app/outreach?${scope}&reply=${item.id}#original-reply`}>{t('Open reply')}</a></article>)}
    {page&&(offset>0||page.more)&&<div><button disabled={!offset||busy} onClick={()=>setOffset(n=>n-20)}>{t('Previous')}</button>
      <button disabled={!page.more||busy} onClick={()=>setOffset(n=>n+20)}>{t('Next')}</button></div>}
    {reply&&<section id="original-reply" aria-label={t('Original reply')}><h3>{reply.subject}</h3>
      <p>{reply.sender} · <time dateTime={reply.received_at}>{new Date(reply.received_at).toLocaleString(locale)}</time></p>
      <p style={{whiteSpace:'pre-wrap'}}>{reply.body}</p>
      <details><summary>{t('Original email')}</summary><p>{t('From')} {reply.original.sender} · {t('To')} {reply.original.recipient}</p>
        <strong>{reply.original.subject}</strong><p style={{whiteSpace:'pre-wrap'}}>{reply.original.body}</p></details>
      <p><a href={`/app/outreach?${scope}&campaign=${reply.campaign_id}&campaign_revision=${reply.revision}&message=${reply.request_id}#campaign-preview`}>{t('Open campaign revision')} {reply.revision}</a></p>
      {account&&<p>{t('Account')} · <a href={`/app/accounts?${scope}&account=${account}`}>{reply.account_name??account}</a></p>}
      {reply.opportunity_id&&<p>{t('Opportunity')} · <a href={`/app/accounts?${scope}&account=${account}&opportunity=${reply.opportunity_id}`}>{reply.opportunity_name}</a></p>}
      {reply.owner_id?<><p>{t('Sales owner')} · {reply.owner_name}</p><p>{t(reply.accepted_at?'Accepted':'Assigned')}
        {reply.accepted_at&&` · ${new Date(reply.accepted_at).toLocaleString(locale)}`}</p>
        {reply.mine&&<a href={`/app/operations?${scope}#campaign-follow-ups`}>{t('My work queue')}</a>}
        {reply.mine&&!reply.accepted_at&&canAccept&&<button disabled={busy} onClick={()=>void change('acceptance')}>{t('Accept follow-up')}</button>}</>:
        canAssign&&<AssignmentForm key={reply.id} {...{reply,request,t,busy}} onAssign={body=>void change('assignment',body)}/>}
    </section>}
  </section>;
}

function AssignmentForm({reply,request,t,busy,onAssign}:{reply:Reply;request:Read;t:(s:string)=>string;busy:boolean;
  onAssign:(body:{owner_id:string;account_id:string;opportunity_id:string|null})=>void}){
  const [account,setAccount]=useState(reply.source_account_id??''),[opportunity,setOpportunity]=useState(''),[owner,setOwner]=useState('');
  const [options,setOptions]=useState<Options|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  useEffect(()=>{
    const own=new AbortController();
    void request<Options>(`/${reply.id}/options${account?`?account_id=${encodeURIComponent(account)}`:''}`,own.signal).then(value=>{
      if(!own.signal.aborted){setOptions(value);setError('');}
    }).catch(cause=>{if(!own.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return ()=>own.abort();
  },[request,reply.id,account,retry]);
  return <form onSubmit={e=>{e.preventDefault();onAssign({owner_id:owner,account_id:account,opportunity_id:opportunity||null});}}>
    {error&&<p role="alert">{error} <button type="button" onClick={()=>setRetry(n=>n+1)}>{t('Refresh')}</button></p>}
    <fieldset disabled={busy||!options}><label>{t('Sales owner')} <select required value={owner} onChange={e=>setOwner(e.target.value)}>
      <option value="">{t('Choose')}</option>{options?.owners.map(choices)}</select></label>
    {!reply.source_account_id&&<label>{t('Account')} <select required value={account} onChange={e=>{setOptions(null);setOpportunity('');setAccount(e.target.value);}}>
      <option value="">{t('Choose')}</option>{options?.accounts.map(choices)}</select></label>}
    <label>{t('Opportunity')} <select disabled={!account} value={opportunity} onChange={e=>setOpportunity(e.target.value)}>
      <option value="">{t('None')}</option>{options?.opportunities.map(choices)}</select></label>
    <button disabled={!owner||!account}>{t('Assign follow-up')}</button></fieldset></form>;
}
function choices(item:Option){return <option key={item.id} value={item.id}>{item.name}</option>;}
