import type {LiveClient} from './client';
import {LiveCancelled} from './client';
import type {SessionScope} from './session';

export const projectSearchKinds=['prospect','document','discussion'] as const;
export type ProjectSearchKind=typeof projectSearchKinds[number];
export type ProjectSearchItem={id:string;title:string;domain?:string|null;revision?:number;dated_at?:string};
export type ProjectSearchGroup={items:ProjectSearchItem[];more:boolean};
export type ProjectSearchResults=Partial<Record<ProjectSearchKind,ProjectSearchGroup>>;
export const recordUuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function searchProjectRecords(client:LiveClient,session:SessionScope,query:string,signal:AbortSignal){
  const {workspace,project}=session.current(),identity=session.identity(),token=session.token();
  if(!workspace||!project||!token||signal.aborted)throw new LiveCancelled('Project search scope changed');
  const params=new URLSearchParams({q:query});
  const result=await client.request<{workspace_id:string;project_id:string;groups:ProjectSearchResults}>({
    path:`/v1/workspaces/${workspace}/projects/${project}/search?${params}`,
    token,scope:identity,signal:AbortSignal.any([signal,session.controller().signal]),
  });
  if(signal.aborted||!session.isCurrent(identity))throw new LiveCancelled('Project search scope changed');
  if(result?.workspace_id!==workspace||result.project_id!==project||!result.groups||Array.isArray(result.groups)||
    Object.entries(result.groups).some(([kind,group])=>!projectSearchKinds.includes(kind as ProjectSearchKind)||
      !group||typeof group.more!=='boolean'||!Array.isArray(group.items)||group.items.length>8||
      group.items.some(item=>!item||typeof item.id!=='string'||!recordUuid.test(item.id)||
        typeof item.title!=='string'||!item.title.trim()||item.title.length>400||
        (item.domain!=null&&(typeof item.domain!=='string'||item.domain.length>255))||
        (kind==='document'&&(!Number.isSafeInteger(item.revision)||item.revision!<1))||
        (kind!=='prospect'&&(typeof item.dated_at!=='string'||!Number.isFinite(Date.parse(item.dated_at)))))))
    throw new Error('Invalid project search results');
  return result.groups;
}

export function projectSearchPath(kind:ProjectSearchKind,item:ProjectSearchItem,workspace:string,project:string){
  const params=new URLSearchParams({workspace,project});
  if(kind==='discussion')return `/app/discussions/s/${item.id}?${params}`;
  if(kind==='document'){
    params.set('document',item.id);
    return `/app/documents?${params}`;
  }
  params.set('buyer',item.id);
  return `/app/discover?${params}`;
}
