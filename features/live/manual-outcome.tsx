'use client';
import {useEffect,useRef,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {LiveCancelled,describeLiveError} from '@/services/live/client';
import {ActionIntent} from '@/services/live/action-intent';
import {recordOutcome,correctOutcome,type Outcome} from '@/services/live/outcomes';

type OutcomeDraft={stage:Outcome['stage'];occurred:string;notes:string;reason:string};
const emptyDraft:OutcomeDraft={stage:'reply',occurred:'',notes:'',reason:''};

function localInput(value:string){
  const date=new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16);
}

export function useOutcomeEditor(canRecord:boolean,onSaved?:()=>void){
  const {client,session}=useWorkspaceSession();
  const [buyer,setBuyer]=useState<{id:string;name:string}|null>(null);
  const [correcting,setCorrecting]=useState<Outcome|null>(null);
  const [drafts,setDrafts]=useState<Record<string,OutcomeDraft>>({});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const saving=useRef(false);
  const intents=useRef(new Map<string,ActionIntent<Outcome>>());
  const draftKey=correcting?`correction:${correcting.id}`:buyer?`buyer:${buyer.id}`:null;
  const draft=(draftKey&&drafts[draftKey])||emptyDraft;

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
  function cancelCorrection(){
    if(!correcting||saving.current)return;
    clearDraft(`correction:${correcting.id}`);setCorrecting(null);setError('');
  }
  async function submit(){
    if(!canRecord||!draftKey||saving.current)return false;
    const {stage,occurred,notes,reason}=draft;
    const target=correcting?.buyer_id||buyer?.id;
    if(!target||notes.trim().length<3||!occurred||correcting&&reason.trim().length<3){
      setError('Choose a buyer, time and notes. Corrections need a reason.');return false;
    }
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
      if(!session.isCurrent(identity))return false;
      intents.current.delete(draftKey);
      if(correcting){clearDraft(draftKey);setCorrecting(null);}
      else setDrafts(current=>({...current,[draftKey]:{...current[draftKey],notes:''}}));
      onSaved?.();
      return true;
    }catch(cause){
      if(session.isCurrent(identity)&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));
      return false;
    }finally{
      saving.current=false;
      if(session.isCurrent(identity))setBusy(false);
    }
  }
  return {buyer,correcting,draft,error,busy,openBuyer,startCorrection,updateDraft,cancelCorrection,submit};
}

export type OutcomeEditor=ReturnType<typeof useOutcomeEditor>;

export function OutcomeFields({editor,t,onSaved,onCancel}:{editor:OutcomeEditor;t:(value:string)=>string;onSaved?:()=>void;onCancel?:()=>void}){
  const {buyer,correcting,draft,error,busy,updateDraft,cancelCorrection,submit}=editor;
  const {stage,occurred,notes,reason}=draft;
  const disabled=busy||(!buyer&&!correcting);
  const stageInput=useRef<HTMLSelectElement>(null);
  useEffect(()=>{if(buyer||correcting)stageInput.current?.focus();},[buyer,correcting]);
  return <div>
    <p>{correcting?t('Correcting an earlier event'):buyer?t('Selected buyer')+': '+buyer.name:t('Select a buyer in Results to record an outcome.')}</p>
    <div className="inline live-outcome-fields">
      <label>{t('Stage')} <select ref={stageInput} aria-label={t('Outcome stage')} disabled={disabled} value={stage} onChange={e=>updateDraft({stage:e.target.value as Outcome['stage']})}>
        {(['reply','meeting','opportunity','disqualified'] as const).map(value=><option key={value} value={value}>{t(value)}</option>)}
      </select></label>
      <label>{t('Occurred at')} <input type="datetime-local" aria-label={t('Occurred at')} disabled={disabled} value={occurred} onChange={e=>updateDraft({occurred:e.target.value})}/></label>
    </div>
    <label>{t('Notes')} <textarea aria-label={t('Outcome notes')} disabled={disabled} value={notes} onChange={e=>updateDraft({notes:e.target.value})} maxLength={2000}/></label>
    {correcting&&<label>{t('Correction reason')} <input aria-label={t('Correction reason')} disabled={busy} value={reason} onChange={e=>updateDraft({reason:e.target.value})} maxLength={1000}/></label>}
    <div className="inline">
      <button type="button" disabled={disabled} onClick={()=>void submit().then(saved=>{if(saved)onSaved?.();})}>{busy?t('Saving…'):correcting?t('Append correction'):t('Record manual outcome')}</button>
      {correcting&&<button type="button" disabled={busy} onClick={cancelCorrection}>{t('Cancel correction')}</button>}
      {onCancel&&<button type="button" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>}
    </div>
    {error&&<p role="alert">{t(error)}</p>}
  </div>;
}
