'use client';
import {useEffect,useState} from 'react';
import {readProjectBuyer} from '@/services/live/buyers';
import {LiveCancelled,type LiveClient} from '@/services/live/client';
import type {SessionScope} from '@/services/live/session';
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

const starters=[
  ['sales-qualify','Check prospect fit','Check how {company} fits the approved ideal customer profile. Which qualification question should I verify next?'],
  ['sales-followup','Prepare a follow-up','Draft a follow-up for {company} asking what they would need to decide whether to try our offer.'],
  ['sales-prep','Prepare a meeting brief','Prepare a meeting brief for {company} covering what we know, what we still need to verify, and the decision we want to reach.'],
] as const;
export function prospectStarters(name:string,t:(value:string)=>string,offered:ReadonlySet<string>):ComposerChip[]{
  return starters.map(([key,label,prompt])=>({key,label:t(label),prompt:t(prompt).replace('{company}',()=>name),skillId:offered.has(key)?key:null}));
}
