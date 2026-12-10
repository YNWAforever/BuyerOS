'use client';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {readProjectBuyer} from '@/services/live/buyers';
import {LiveCancelled,type LiveClient} from '@/services/live/client';
import type {SessionScope} from '@/services/live/session';
import {readProspectOfferSources,type ProspectOfferSources} from '@/services/live/discussion-context';
import {MAX_TURN_OFFER_DOCUMENTS,type TurnOfferSources} from '@/services/live/conversation-turn';
import type {ProspectDiscussion} from '../conversation-home';
import type {ComposerChip} from './composer';

type ProspectRead = {kind:'ready';name:string;fitVersion:number|null;reviewedAt:string|null}|{kind:'changed'|'unavailable'};

export function useProspectContext(client:LiveClient,session:SessionScope,prospect:ProspectDiscussion|undefined,identity:string,reload:number){
  const [read,setRead]=useState<{key:string;value:ProspectRead}>();
  const id=prospect?.id,revision=prospect?.revision;
  const key=JSON.stringify([identity,id,revision,reload]);
  useEffect(()=>{
    if(!id)return;
    const controller=new AbortController();
    void (async()=>{
      const buyer=await readProjectBuyer(client,session,id,controller.signal);
      if(controller.signal.aborted||!session.isCurrent(identity))return;
      setRead({key,value:buyer.version===revision?{
        kind:'ready',name:buyer.name,fitVersion:buyer.fit?.assessment_version??null,
        reviewedAt:buyer.review?.assessment_id===buyer.fit?.id?buyer.review?.at??null:null,
      }:{kind:'changed'}});
    })().catch(error=>{
      if(!controller.signal.aborted&&session.isCurrent(identity)&&!(error instanceof LiveCancelled))setRead({key,value:{kind:'unavailable'}});
    });
    return()=>controller.abort();
  },[client,session,id,revision,identity,key]);
  return read?.key===key?read.value:null;
}

export function useProspectOfferSources(client:LiveClient,session:SessionScope,enabled:boolean,routeKey:string){
  const identity=session.identity(),[revision,reload]=useState(0);
  const [needsReview,setNeedsReview]=useState(false);
  const key=JSON.stringify([identity,routeKey,revision]);
  const [result,setResult]=useState<{key:string;offer:ProspectOfferSources|null}>();
  const [selection,setSelection]=useState<{key:string;ids:string[]}>();
  const offer=result?.key===key?result.offer:undefined;
  const selected=selection?.key===key?selection.ids:[];
  useEffect(()=>{
    if(!enabled)return;
    const own=new AbortController();
    void readProspectOfferSources(client,session,own.signal).then(value=>{
      if(!own.signal.aborted&&session.isCurrent(identity))setResult({key,offer:value});
    }).catch(error=>{
      if(!own.signal.aborted&&session.isCurrent(identity)&&!(error instanceof LiveCancelled))setResult({key,offer:null});
    });
    return()=>own.abort();
  },[client,session,identity,enabled,key]);
  const documents=offer?.documents.filter(doc=>selected.includes(doc.id)).map(({id,version})=>({id,version}));
  const payload:TurnOfferSources|undefined=enabled&&offer?.profileId&&documents?.length?{profile_id:offer.profileId,documents}:undefined;
  function select(id:string,checked:boolean){
    if(!enabled||!offer?.documents.some(doc=>doc.id===id))return;
    if(checked)setNeedsReview(false);
    setSelection(value=>{
      const ids=(value?.key===key?value.ids:[]).filter(old=>old!==id);
      return {key,ids:checked&&ids.length<MAX_TURN_OFFER_DOCUMENTS?[...ids,id]:ids};
    });
  }
  return {offer,selected,payload,select,needsReview:enabled&&needsReview,
    refresh:()=>reload(value=>value+1),reviewAgain:()=>{setNeedsReview(true);reload(value=>value+1);},
    continueWithoutSources:()=>setNeedsReview(false)};
}

export function ProspectOfferPicker({value,disabled,locale,t,navigate}:{
  value:ReturnType<typeof useProspectOfferSources>;disabled:boolean;locale:string;
  t:(text:string)=>string;navigate:(path:string)=>void;
}){
  const disclosure=useRef<HTMLDetailsElement>(null);
  useLayoutEffect(()=>{if(value.needsReview&&disclosure.current)disclosure.current.open=true;},[value.needsReview]);
  return <details ref={disclosure} className="conversation-prospect-offer">
    <summary>{t('Select offer sources')} ({value.selected.length})</summary>
    {value.needsReview&&<p role="status">{t('Offer sources changed. Review the latest revisions before sending.')}</p>}
    {value.offer===undefined?<p role="status">{t('Loading offer sources…')}</p>:
      value.offer===null?<><p role="status">{t('Offer sources are unavailable.')}</p>
        <button type="button" disabled={disabled} onClick={value.refresh}>{t('Retry')}</button></>:
      value.offer.documents.length===0?<p>{t('No approved offer documents are available.')}</p>:
      <fieldset disabled={disabled}>
        <legend>{t('Approved offer documents')}</legend>
        {value.offer.documents.map(doc=>{
          const checked=value.selected.includes(doc.id);
          return <div className="conversation-prospect-document" key={doc.id}>
            <label><input type="checkbox" checked={checked} disabled={!checked&&value.selected.length>=MAX_TURN_OFFER_DOCUMENTS}
              onChange={event=>value.select(doc.id,event.target.checked)}/>{doc.title}</label>
            <p>{t('Revision')} {doc.version} · <time dateTime={doc.updatedAt}>{new Date(doc.updatedAt).toLocaleDateString(locale)}</time></p>
            <ul>{doc.facts.map((fact,index)=><li key={index}>{fact}</li>)}</ul>
            <button type="button" onClick={()=>navigate(doc.path)}>{t('Open offer document')}</button>
          </div>;
        })}
      </fieldset>}
    {value.needsReview&&<button type="button" disabled={disabled} onClick={value.continueWithoutSources}>{t('Continue without offer sources')}</button>}
  </details>;
}

const starters=[
  ['sales-qualify','Check prospect fit','Check how {company} fits the approved ideal customer profile. Which qualification question should I verify next?'],
  ['sales-followup','Prepare a follow-up','Draft a follow-up for {company} asking what they would need to decide whether to try our offer.'],
  ['sales-prep','Prepare a meeting brief','Prepare a meeting brief for {company} covering what we know, what we still need to verify, and the decision we want to reach.'],
] as const;
export function prospectStarters(name:string,t:(value:string)=>string,offered:ReadonlySet<string>):ComposerChip[]{
  return starters.map(([key,label,prompt])=>({key,label:t(label),prompt:t(prompt).replace('{company}',()=>name),skillId:offered.has(key)?key:null}));
}
