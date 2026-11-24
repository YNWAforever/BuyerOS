'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {describeLiveError,LiveCancelled,LiveError} from '@/services/live/client';
import {leadContext} from '@/services/live/lead-context';
import {preparationPath} from '@/services/live/lead-preparations';

type Item={id:string;name:string;version:number};
type Template=Item&{subject:string;body:string};
type Source={preparation_id:string;revision_id:string;buyer_id:string;origin:{discussion_id:string;discussion_version:number}|null};
type Draft={audience:string;sender:string;template:string;subject:string;body:string;local_time:string;zone:string;
  occurrence:'earlier'|'later'|null;preparation:Pick<Source,'preparation_id'|'revision_id'>|null};
type Recipient={id:string;name:string;email:string;company:string;subject:string;body:string;exclusion:string|null};
type Snapshot={draft:Draft;audience:Item;sender:Item&{email:string};template:Template;recipients:Recipient[];send_at:string;source:Source|null};
type Entry={version:number;revision:number;digest:string;state:'draft'|'in_review'|'approved'|'scheduled';recorded_at:string;actor_id:string;snapshot:Snapshot|null};
type Delivery={recipient_id:string;revision:number;state:string;reason:string|null;event_id:string|null;request_id:string};
type Campaign={id:string;history:Entry[];deliveries:Delivery[]};
type Library={audiences:Item[];templates:Template[];senders:Item[];preparations:(Source&{label:string;brief:string})[];
  simulated_dispatch:boolean;simulation_paused:boolean;items:{id:string;subject:string;state:Entry['state']}[]};
const zh:Record<string,string>={
  'Email campaigns':'電郵推廣活動','Campaign':'推廣活動','New campaign':'新增推廣活動','Audience':'受眾','Email template':'電郵範本',
  'Sender':'寄件人','Subject':'主旨','Message':'內容','Planned local time':'預計當地時間','Time zone':'時區','Repeated time':'重複時間',
  'Choose if repeated':'時間重複時請選擇','Earlier occurrence':'較早時段','Later occurrence':'較後時段','Reviewed preparation':'已審核的準備資料',
  'None':'無','Save draft':'儲存草稿','Request review':'提交審核','Approve revision':'批准修訂','Return to draft':'退回草稿',
  'Revision history':'修訂紀錄','Revision':'修訂','Saved preview':'已儲存的預覽','eligible':'符合資格','excluded':'已排除',
  'Eligible':'符合資格','unsubscribed':'已取消訂閱','hard_bounce':'永久退信','permission_unknown':'未確認許可','draft':'草稿',
  'in_review':'待審核','approved':'已批准','Dispatch disabled':'傳送已停用','Preparation revision':'準備資料修訂','Originating discussion':'原來的討論',
  'Refresh':'重新載入','Loading…':'載入中…','Reviewer':'審核人','Eligible recipients':'符合資格的收件人','Review shortlist':'審核名單',
  'Fictional provider':'模擬供應商','Simulated dispatch paused':'模擬傳送已暫停','Schedule simulation':'安排模擬傳送','scheduled':'已排程',
  'Delivery status':'傳送狀態','Refresh status':'重新載入狀態','prepared':'待傳送','unknown':'等候確認','accepted':'已接納','suppressed':'已停止傳送',
  'authorization_revoked':'授權已撤銷','revision_changed':'修訂已變更','purpose_changed':'許可用途已變更','sender_changed':'寄件人已變更','recipient_changed':'收件人已變更',
  'Confirm schedule':'確認排程','Singapore time':'新加坡時間','Request ID':'請求編號','Receipt':'回條','Direct buyers':'直接買家','Introduction':'首次聯絡','Follow-up':'跟進','Pilot team':'試行團隊',
  'Choose the earlier or later occurrence.':'請選擇較早或較後時段。','This local time does not exist.':'此當地時間不存在。',
  'Use a valid date and time zone.':'請輸入有效日期及時區。','Use {{name}} or {{company}} for personalization.':'請使用 {{name}} 或 {{company}} 加入個人化內容。',
};
function initialDraft(library:Library):Draft{
  const template=library.templates[0];
  return {audience:library.audiences[0].id,sender:library.senders[0].id,template:template.id,subject:template.subject,
    body:template.body,local_time:'',zone:'Asia/Singapore',occurrence:null,preparation:null};
}

export function EmailCampaigns({locale,canEdit,canReview,initialCampaign,initialRevision,originalMessage}:{locale:string;canEdit:boolean;canReview:boolean;
  initialCampaign:string|null;initialRevision:number;originalMessage:string|null}){
  const {client,session}=useWorkspaceSession();
  const t=(text:string)=>locale==='zh-HK'?(zh[text]??text):text.replaceAll('_',' ');
  const [library,setLibrary]=useState<Library|null>(null),[record,setRecord]=useState<Campaign|null>(null);
  const [selected,setSelected]=useState(initialCampaign??''),[draft,setDraft]=useState<Draft|null>(null),[dirty,setDirty]=useState(false);
  const [revision,setRevision]=useState(0),[refresh,setRefresh]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef<{fingerprint:string;id:string;key:string}|null>(null);
  const refreshingVersion=useRef<number|null>(null);
  const linkedRevision=useRef(initialRevision);
  const request=useCallback(async <T,>(suffix:string,signal?:AbortSignal,body?:unknown,key?:string)=>{
    const ctx=leadContext(session,signal);
    const value=await client.request<T>({path:`/v1/workspaces/${ctx.workspace}/projects/${ctx.project}/email-campaigns${suffix}`,
      scope:ctx.identity,token:await ctx.getToken(),signal:ctx.signal,method:body?'POST':'GET',body,idempotencyKey:key});
    if(!ctx.isCurrent()||signal?.aborted)throw new LiveCancelled();
    return value;
  },[client,session]);
  useEffect(()=>{
    const own=new AbortController();
    void Promise.all([request<Library>('',own.signal),selected?request<Campaign>(`/${selected}`,own.signal):null]).then(([lib,saved])=>{
      if(own.signal.aborted)return;
      const head=saved?.history[0],snap=saved?.history.find(row=>row.version===head?.revision)?.snapshot;
      const pinned=linkedRevision.current?saved?.history.find(r=>r.revision===linkedRevision.current&&r.state==='approved'):null;
      const showVersion=refreshingVersion.current??(linkedRevision.current?pinned?.version??0:head?.version??0);
      const shown=saved?.history.find(r=>r.version===showVersion);
      const shownSnapshot=saved?.history.find(r=>r.version===shown?.revision)?.snapshot;
      setLibrary(lib);setRecord(saved);setDraft(shownSnapshot?.draft??snap?.draft??initialDraft(lib));setRevision(showVersion);
      const missing=linkedRevision.current&&!pinned;linkedRevision.current=0;refreshingVersion.current=null;
      setDirty(false);setError(missing?'Campaign revision unavailable':'');setBusy(false);
    }).catch(cause=>{if(!own.signal.aborted&&!(cause instanceof LiveCancelled)){setError(describeLiveError(cause));setBusy(false);}});
    return ()=>own.abort();
  },[request,selected,refresh]);
  function choose(id:string){refreshingVersion.current=null;setBusy(true);setSelected(id);setRecord(null);setDraft(null);pending.current=null;}
  function edit(partial:Partial<Draft>){if(draft){setDraft({...draft,...partial});setDirty(true);}}
  const head=record?.history[0];
  async function act(action:'save'|'submit'|'approve'|'return'|'schedule'){
    if(busy||!draft)return;
    const body={action,expected_version:head?.version??0,digest:head?.digest??null,draft:action==='save'?draft:null};
    const fingerprint=JSON.stringify([selected,body]);
    if(pending.current?.fingerprint!==fingerprint)pending.current={fingerprint,id:selected||crypto.randomUUID(),key:crypto.randomUUID()};
    const {id,key}=pending.current;
    setBusy(true);setError('');
    try{
      await request(`/${id}`,undefined,body,key);
      setSelected(id);setRefresh(n=>n+1);pending.current=null;
    }catch(cause){if(cause instanceof LiveCancelled)return;
      const messages:Record<string,string>={AMBIGUOUS_LOCAL_TIME:'Choose the earlier or later occurrence.',NONEXISTENT_LOCAL_TIME:'This local time does not exist.',
        INVALID_LOCAL_TIME:'Use a valid date and time zone.',INVALID_PERSONALIZATION:'Use {{name}} or {{company}} for personalization.'};
      setError(cause instanceof LiveError&&messages[cause.code]?messages[cause.code]:describeLiveError(cause));setBusy(false);
    }
  }
  const entry=record?.history.find(row=>row.version===revision),snapshot=record?.history.find(row=>row.version===entry?.revision)?.snapshot;
  const scope=session.current();
  return <section className="panel" aria-label={t('Email campaigns')}><h2>{t('Email campaigns')}</h2><p>{t(library?.simulated_dispatch?(library.simulation_paused?'Simulated dispatch paused':'Fictional provider'):'Dispatch disabled')}</p>
    {error&&<p role="alert">{t(error)} <button type="button" onClick={()=>{setBusy(true);setRefresh(n=>n+1);}}>{t('Refresh')}</button></p>}
    {!library&&!error&&<p role="status">{t('Loading…')}</p>}
    {library&&<label>{t('Campaign')} <select value={selected} disabled={busy} onChange={e=>choose(e.target.value)}>
      <option value="">{t('New campaign')}</option>{library.items.map(c=><option key={c.id} value={c.id}>{c.subject} · {t(c.state)}</option>)}
    </select></label>}
    {library&&draft&&canEdit&&<form onSubmit={e=>{e.preventDefault();void act('save');}}><fieldset disabled={busy||!!head&&revision!==head.version}>
      <label>{t('Audience')} <select value={draft.audience} onChange={e=>edit({audience:e.target.value})}>{library.audiences.map(a=><option key={a.id} value={a.id}>{t(a.name)}</option>)}</select></label>
      <label>{t('Email template')} <select value={draft.template} onChange={e=>{const v=library.templates.find(i=>i.id===e.target.value)!;edit({template:v.id,subject:v.subject,body:v.body});}}>{library.templates.map(a=><option key={a.id} value={a.id}>{t(a.name)}</option>)}</select></label>
      <label>{t('Sender')} <select value={draft.sender} onChange={e=>edit({sender:e.target.value})}>{library.senders.map(a=><option key={a.id} value={a.id}>{t(a.name)}</option>)}</select></label>
      {(library.preparations.length>0||draft.preparation)&&<label>{t('Reviewed preparation')} <select value={draft.preparation?.revision_id??''} onChange={e=>{
        const prep=library.preparations.find(p=>p.revision_id===e.target.value);edit({preparation:prep?{preparation_id:prep.preparation_id,revision_id:prep.revision_id}:null});}}>
        <option value="">{t('None')}</option>{library.preparations.map(p=><option key={p.revision_id} value={p.revision_id}>{p.label}</option>)}
      </select></label>}
      {draft.preparation&&<blockquote>{library.preparations.find(p=>p.revision_id===draft.preparation?.revision_id)?.brief}</blockquote>}
      <label>{t('Subject')} <input required maxLength={300} value={draft.subject} onChange={e=>edit({subject:e.target.value})}/></label>
      <label>{t('Message')} <textarea required rows={4} maxLength={12000} value={draft.body} onChange={e=>edit({body:e.target.value})}/></label>
      <label>{t('Planned local time')} <input required type="datetime-local" value={draft.local_time} onChange={e=>edit({local_time:e.target.value})}/></label>
      <label>{t('Time zone')} <input required value={draft.zone} onChange={e=>edit({zone:e.target.value})}/></label>
      <label>{t('Repeated time')} <select value={draft.occurrence??''} onChange={e=>edit({occurrence:(e.target.value||null) as Draft['occurrence']})}>
        <option value="">{t('Choose if repeated')}</option><option value="earlier">{t('Earlier occurrence')}</option><option value="later">{t('Later occurrence')}</option></select></label>
      <button disabled={!dirty&&!!head}>{t('Save draft')}</button></fieldset></form>}
    {head&&<div className="inline">{head.state==='draft'&&canEdit&&<button disabled={busy||dirty||revision!==head.version} onClick={()=>void act('submit')}>{t('Request review')}</button>}
      {head.state==='in_review'&&canReview&&<button disabled={busy||dirty||revision!==head.version} onClick={()=>void act('approve')}>{t('Approve revision')}</button>}
      {head.state==='approved'&&canReview&&library?.simulated_dispatch&&snapshot&&!dirty&&revision===head.version&&
        <details key={`${selected}/${head.version}`}><summary>{t('Schedule simulation')}</summary>
          <p>{t('Revision')} {head.revision} · {snapshot.sender.email}</p>
          <p>{t('Eligible recipients')} · {snapshot.recipients.filter(r=>!r.exclusion).map(r=>r.name).join(', ')}</p>
          <p>{t('Singapore time')} · <time dateTime={snapshot.send_at}>{new Intl.DateTimeFormat(locale,{timeZone:'Asia/Singapore',
            dateStyle:'medium',timeStyle:'short'}).format(new Date(snapshot.send_at))}</time></p>
          <button disabled={busy} onClick={()=>void act('schedule')}>{t('Confirm schedule')}</button>
        </details>}
      {head.state!=='draft'&&canEdit&&<button disabled={busy||dirty||revision!==head.version} onClick={()=>void act('return')}>{t('Return to draft')}</button>}</div>}
    {record&&<label>{t('Revision history')} <select value={revision} disabled={busy||dirty} onChange={e=>{
      const version=Number(e.target.value),row=record.history.find(r=>r.version===version);
      const saved=record.history.find(r=>r.version===row?.revision)?.snapshot;
      if(saved){setDraft(saved.draft);setRevision(version);}
    }}>
      {record.history.map(r=><option key={r.version} value={r.version}>{t('Revision')} {r.revision} · {t(r.state)}</option>)}</select></label>}
    {snapshot&&entry&&<section id="campaign-preview" aria-label={t('Saved preview')}><h3>{snapshot.draft.subject}</h3>
      <p>{snapshot.sender.name} &lt;{snapshot.sender.email}&gt; · {snapshot.draft.local_time.replace('T',' ')} {snapshot.draft.zone} · <time dateTime={snapshot.send_at}>{snapshot.send_at}</time></p>
      {entry.state==='approved'&&<p>{t('Reviewer')} {entry.actor_id} · {new Date(entry.recorded_at).toLocaleString(locale)}</p>}
      {snapshot.source&&<p><a href={preparationPath(snapshot.source.buyer_id,{workspace:scope.workspace!,project:scope.project!,preparation:snapshot.source.preparation_id,revision:snapshot.source.revision_id})}>{t('Preparation revision')}</a>
        {snapshot.source.origin&&<> · <a href={`/app/discussions/s/${snapshot.source.origin.discussion_id}?${new URLSearchParams({workspace:scope.workspace!,project:scope.project!})}`}>{t('Originating discussion')} · {snapshot.source.origin.discussion_version}</a></>}</p>}
      <p>{snapshot.recipients.filter(r=>!r.exclusion).length} {t('eligible')} · {snapshot.recipients.filter(r=>r.exclusion).length} {t('excluded')}</p>
      {snapshot.recipients.map(r=><details key={r.id} open={originalMessage&&record?.deliveries.some(d=>d.revision===entry.revision&&d.request_id===originalMessage&&d.recipient_id===r.id)?true:undefined}><summary>{r.name} · {r.company} · {t(r.exclusion??'Eligible')}</summary><p>{r.email}</p><strong>{r.subject}</strong><p style={{whiteSpace:'pre-wrap'}}>{r.body}</p></details>)}
    </section>}
    {entry&&snapshot&&record?.deliveries.some(d=>d.revision===entry.revision)&&<section aria-label={t('Delivery status')}>
      <h3>{t('Delivery status')}</h3>
      <button type="button" disabled={busy||dirty} onClick={()=>{refreshingVersion.current=revision;setBusy(true);setRefresh(n=>n+1);}}>{t('Refresh status')}</button>
      {record.deliveries.filter(d=>d.revision===entry.revision).map(d=><details key={d.request_id}>
        <summary>{snapshot.recipients.find(r=>r.id===d.recipient_id)?.name} · {t(d.state)}{d.reason&&` · ${t(d.reason)}`}</summary>
        <p>{t('Request ID')} · {d.request_id}</p>{d.event_id&&<p>{t('Receipt')} · {d.event_id}</p>}
      </details>)}
    </section>}
  </section>;
}
