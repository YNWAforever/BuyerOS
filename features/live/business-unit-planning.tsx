'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components,operations} from '@/services/generated/buyeros-api';
import {ActionIntent} from '@/services/live/action-intent';
import type {SessionScope} from '@/services/live/session';
import {describeLiveError,LiveCancelled,LiveError} from '@/services/live/client';
import {createOperationClient} from '@/services/live/operations';
import {PlanRecordPaging} from './plan-opportunity-picker';

type Unit=components['schemas']['BusinessUnitView'];
type Units=components['schemas']['BusinessUnitPage'];
type Reviews=components['schemas']['ProjectUnitReviewPage'];
type Saved=operations['createBusinessUnit']['responses'][201]['content']['application/json']['data']|
  operations['reviewProjectBusinessUnit']['responses'][201]['content']['application/json']['data'];
type Translate=(message:string)=>string;

function planningContext(session:SessionScope){
  const captured=session.captureWriteContext();
  return {...captured,getToken:async()=>session.token()||'',isCurrent:()=>session.isCurrent(captured.identity)};
}

type PlanningProps={projectName?:string;projectActive:boolean;unitAccess:boolean;onAssignment:()=>void;t:Translate};

export function BusinessUnitPlanning(props:PlanningProps){
  const {t}=props;
  const [open,setOpen]=useState(false);
  return <details className="panel" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('Business unit planning')}</summary>
    {open&&<Planning {...props}/>}
  </details>;
}

function Planning({projectName,projectActive,unitAccess,onAssignment,t}:PlanningProps){
  const {client,session}=useWorkspaceSession();
  const [units,setUnits]=useState<Units|null>(null),[reviews,setReviews]=useState<Reviews|null>(null);
  const [revision,setRevision]=useState(0),[offset,setOffset]=useState(0),[reviewOffset,setReviewOffset]=useState(0);
  const [unitError,setUnitError]=useState(''),[reviewError,setReviewError]=useState('');
  const [editor,setEditor]=useState<'create'|Unit|'clear'|null>(null);
  const date=new Intl.DateTimeFormat(undefined,{dateStyle:'medium'});
  useEffect(()=>{
    const own=new AbortController(),ctx=planningContext(session);
    void createOperationClient(client).requestOperation('listBusinessUnits',{
      path:{workspace_id:ctx.workspace},query:{offset,limit:20},
    },{...ctx,signal:AbortSignal.any([ctx.signal,own.signal])}).then(value=>{
      if(ctx.isCurrent()&&!own.signal.aborted)setUnits(value);
    }).catch(cause=>{if(ctx.isCurrent()&&!own.signal.aborted&&!(cause instanceof LiveCancelled))setUnitError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,offset,revision]);
  useEffect(()=>{
    if(!projectName)return;
    const own=new AbortController(),ctx=planningContext(session);
    void createOperationClient(client).requestOperation('listProjectBusinessUnitReviews',{
      path:{workspace_id:ctx.workspace,project_id:ctx.project!},query:{offset:reviewOffset,limit:10},
    },{...ctx,signal:AbortSignal.any([ctx.signal,own.signal])}).then(value=>{
      if(ctx.isCurrent()&&!own.signal.aborted)setReviews(value);
    }).catch(cause=>{if(ctx.isCurrent()&&!own.signal.aborted&&!(cause instanceof LiveCancelled))setReviewError(describeLiveError(cause));});
    return()=>own.abort();
  },[client,session,projectName,reviewOffset,revision]);
  function refresh(){setUnits(null);setReviews(null);setUnitError('');setReviewError('');setRevision(value=>value+1);}
  const canReview=projectActive&&!!reviews;
  return <section aria-label={t('Business unit planning')}>
    <p>{t(unitAccess?'Assigning a project limits access to members with a current grant for that unit.':'Reviews are saved for rollout planning. Project access still follows workspace membership.')}</p>
    {editor&&<PlanningReview key={typeof editor==='string'?editor:editor.id} edit={editor} reviews={reviews} projectName={projectName}
      onClose={()=>setEditor(null)} onSaved={()=>{if(unitAccess&&editor!=='create')onAssignment();setEditor(null);setReviewOffset(0);refresh();}} t={t}/>}
    {(unitError||reviewError)&&<div role="alert"><p>{t(unitError||reviewError)}</p>
      <button type="button" onClick={refresh}>{t('Retry')}</button></div>}
    {units?<>
      {editor===null&&<button type="button" onClick={()=>setEditor('create')}>{t('New business unit')}</button>}
      {!units.items.length&&<p>{t('No business units yet.')}</p>}
      <ul>{units.items.map(unit=><li className="inline" key={unit.id}><span>{unit.name}</span>
        {canReview&&editor===null&&<button type="button" onClick={()=>setEditor(unit)}>{t('Review project assignment')}</button>}</li>)}</ul>
      {editor===null&&<PlanRecordPaging page={units} onPage={value=>{setUnits(null);setOffset(value);}} t={t}/>}
    </>:!unitError&&<p role="status">{t('Loading business units…')}</p>}
    {projectName&&<section aria-label={t('Assignment review history')}>
      <h3>{projectName} · {t('Assignment review history')}</h3>
      {reviews?<>
        {canReview&&editor===null&&reviews.version>0&&<button type="button" onClick={()=>setEditor('clear')}>{t('Review leaving project unassigned')}</button>}
        {!reviews.items.length&&<p>{t('No assignment reviews yet.')}</p>}
        <ul>{reviews.items.map(review=><li key={review.id}>
          <strong>{review.unit_name??t('Unassigned')}</strong> · <time dateTime={review.created_at}>{date.format(new Date(review.created_at))}</time>
          <p>{review.reason}</p>
        </li>)}</ul>
        {editor===null&&<PlanRecordPaging page={reviews} onPage={value=>{setReviews(null);setReviewOffset(value);}} t={t}/>}
      </>:!reviewError&&<p role="status">{t('Loading assignment reviews…')}</p>}
    </section>}
  </section>;
}

function PlanningReview({edit,reviews,projectName,onClose,onSaved,t}:{
  edit:'create'|Unit|'clear';reviews:Reviews|null;projectName?:string;onClose:()=>void;onSaved:()=>void;t:Translate;
}){
  const {client,session}=useWorkspaceSession();
  const [name,setName]=useState(''),[reason,setReason]=useState('');
  const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState('');
  const sending=useRef(false),intent=useRef(new ActionIntent<Saved>());
  const create=edit==='create',ready=reason.trim().length>=3&&(create?name.trim().length>0:!!reviews);
  const title=t(create?'New business unit':'Review project assignment');
  async function submit(event:FormEvent){
    event.preventDefault();
    if(!ready||sending.current)return;
    const ctx=planningContext(session),api=createOperationClient(client);
    sending.current=true;setBusy(true);setError('');
    try{
      if(create){
        const body={name:name.trim(),reason:reason.trim()};
        await intent.current.run(JSON.stringify([ctx.identity,body]),key=>api.requestOperation('createBusinessUnit',{
          path:{workspace_id:ctx.workspace},body,header:{'Idempotency-Key':key},
        },ctx));
      }else if(reviews&&ctx.project){
        const body={expected_version:reviews.version,project_version:reviews.project_version,
          unit_id:edit==='clear'?null:edit.id,reason:reason.trim()};
        await intent.current.run(JSON.stringify([ctx.identity,body]),key=>api.requestOperation('reviewProjectBusinessUnit',{
          path:{workspace_id:ctx.workspace,project_id:ctx.project!},body,header:{'Idempotency-Key':key},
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
  return <form aria-label={title} className="panel" onSubmit={event=>void submit(event)}>
    <h3>{title}</h3>
    <fieldset disabled={busy||uncertain}>
      {create?<label>{t('Business unit name')}<input required maxLength={200} value={name} onChange={event=>setName(event.target.value)}/></label>:
        <p>{projectName} · {edit==='clear'?t('Unassigned'):edit.name}</p>}
      <label>{t('Reason')}<textarea required minLength={3} maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)}/></label>
    </fieldset>
    {error&&<p role="alert">{t(error)}</p>}
    {uncertain&&<p role="status">{t('Save again to confirm the original request.')}</p>}
    <div className="inline"><button type="submit" disabled={!ready||busy}>{t(create?'Create business unit':'Save assignment review')}</button>
      <button type="button" disabled={busy||uncertain} onClick={onClose}>{t('Cancel')}</button></div>
  </form>;
}
