'use client';

import {useEffect,useState,type ReactNode} from 'react';
import {useSearchParams} from 'next/navigation';
import {useSessionSnapshot,useWorkspaceSession} from '@/features/providers/workspace-session';
import type {components} from '@/services/generated/buyeros-api';
import {LiveCancelled} from '@/services/live/client';
import {recordUuid} from '@/services/live/project-search';
import {LeadLink} from './lead-workflow/link';

type Document=components['schemas']['OfferDocument'];
type Props={t:(value:string)=>string;locale:'en'|'zh-HK';canEdit:boolean};
export function OfferDocumentDetailRoute({children,enabled,...props}:Props&{children:ReactNode;enabled:boolean}){
  const id=useSearchParams().get('document');
  const {identity}=useSessionSnapshot();
  if(!enabled||!id)return children;
  return <OfferDocumentDetail key={`${identity}:${id}`} {...props} id={id}/>;
}

function OfferDocumentDetail({id,t,locale,canEdit}:Props&{id:string}){
  const {client,session}=useWorkspaceSession();
  const [document,setDocument]=useState<Document|null>();
  const [attempt,setAttempt]=useState(0);
  const {workspace,project}=session.current();
  useEffect(()=>{
    if(!workspace||!project||!recordUuid.test(id))return;
    const own=new AbortController(),identity=session.identity();
    const signal=AbortSignal.any([own.signal,session.controller().signal]);
    const params=new URLSearchParams({project_id:project});
    void client.request<Document>({path:`/v1/workspaces/${workspace}/offer-documents/${id}?${params}`,
      token:session.token(),scope:identity,signal}).then(row=>{
      if(!signal.aborted&&session.isCurrent(identity))setDocument(row.id===id&&row.workspace_id===workspace&&
        row.project_id===project&&row.status==='ready'&&Date.parse(row.retention_until??'')>Date.now()&&
        Number.isFinite(Date.parse(row.updated_at))?row:null);
    }).catch(error=>{
      if(!signal.aborted&&session.isCurrent(identity)&&!(error instanceof LiveCancelled))setDocument(null);
    });
    return()=>own.abort();
  },[client,session,workspace,project,id,attempt]);
  const scope=new URLSearchParams({workspace:workspace??'',project:project??''});
  const offerScope=new URLSearchParams(scope);offerScope.set('document',id);
  return <section className="panel live-offer-document-detail">
    <LeadLink href={`/app/documents?${scope}`}>{t('All documents')}</LeadLink>
    {!recordUuid.test(id)||document===null?<>
      <p role="alert">{t('Offer document unavailable.')}</p>
      {recordUuid.test(id)&&<button type="button" onClick={()=>{setDocument(undefined);setAttempt(value=>value+1);}}>{t('Retry')}</button>}
    </>:!document?<p role="status">{t('Loading offer document…')}</p>:<>
      <h2>{document.filename}</h2>
      <p>{t('Revision')} {document.version} · <time dateTime={document.updated_at}>
        {new Intl.DateTimeFormat(locale,{dateStyle:'medium'}).format(new Date(document.updated_at))}</time></p>
      {canEdit&&<LeadLink href={`/app/discover/edit?${offerScope}#offer-documents`}>{t('Open in offer')}</LeadLink>}
    </>}
  </section>;
}
