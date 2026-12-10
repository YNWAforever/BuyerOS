import type {components} from '@/services/generated/buyeros-api';
import {createOperationClient} from './operations';
import type {LiveClient} from './client';
import type {SessionScope} from './session';
import {toBuyerPage, type LiveBuyerPage} from './mapping';

import type {ActionIntent} from './action-intent';
import type {ReviewSelection} from './buyer-selection';

export type ReviewResult=components['schemas']['BulkResult']|components['schemas']['AsyncJob'];
export function submitBuyerReview(client:LiveClient,session:SessionScope,intent:ActionIntent<ReviewResult>,
  selection:ReviewSelection,status:'accepted'|'rejected'|'needs_information',reason:string){
  const ctx=buyerOperationContext(session),payload={selection,status,reason:reason.trim()};
  return intent.run(JSON.stringify({identity:ctx.identity,payload}),key=>createOperationClient(client).requestOperation('reviewBuyers',{
    path:{workspace_id:ctx.workspace,project_id:ctx.project!},header:{'Idempotency-Key':key},body:payload,
  },ctx));
}

type BuyerFilters=components['schemas']['BuyerFilters'];
export type BuyerSort = 'name_asc'|'best_fit';
export type BuyerFit = NonNullable<BuyerFilters['fit']>[number];
export type BuyerReview = NonNullable<BuyerFilters['review']>[number];
export type BuyerQueue = ''|'unassigned'|'unknown'|'unassigned_unknown';
export interface BuyerQuery {
  q:string; sort:BuyerSort; fit:BuyerFit[]; review:BuyerReview[]; queue:BuyerQueue;
  listId:string; runId:string; ownerMembershipId:string; evidenceAfter:string; size:8|12|24; offset:number;
}
export interface BuyerSnapshot {id:string; total:number; expiresAt:string; clipped:boolean;}
const sizes=new Set([8,12,24]);
const fits=new Set<BuyerFit>(['match','needs_review','not_a_match']);
const reviews=new Set<BuyerReview>(['awaiting_review','accepted','rejected','needs_information']);
const queues=new Set<BuyerQueue>(['unassigned','unknown','unassigned_unknown']);
export function readBuyerQuery(search:string):BuyerQuery {
  const p=new URLSearchParams(search);
  const parsedSize=Number(p.get('size')||12),parsedOffset=Number(p.get('offset')||0);
  return {q:(p.get('q')||'').slice(0,200),sort:p.get('sort')==='best_fit'?'best_fit':'name_asc',
    fit:p.getAll('fit').filter((value):value is BuyerFit=>fits.has(value as BuyerFit)),
    review:p.getAll('review').filter((value):value is BuyerReview=>reviews.has(value as BuyerReview)),
    queue:queues.has(p.get('queue') as BuyerQueue)?p.get('queue') as BuyerQueue:'',
    listId:p.get('list_id')??'',runId:p.get('run_id')??'',
    ownerMembershipId:p.get('owner_membership_id')??'',evidenceAfter:p.get('evidence_retrieved_after')??'',
    size:sizes.has(parsedSize)?parsedSize as 8|12|24:12,
    offset:Number.isSafeInteger(parsedOffset)&&parsedOffset>=0?parsedOffset:0};
}
export function writeBuyerQuery(url:URL,query:BuyerQuery):string {
  for(const key of ['q','fit','review','queue','list_id','run_id','owner_membership_id','evidence_retrieved_after','sort','size','offset'])url.searchParams.delete(key);
  if(query.q)url.searchParams.set('q',query.q);
  for(const value of query.fit)url.searchParams.append('fit',value);
  for(const value of query.review)url.searchParams.append('review',value);
  if(query.queue)url.searchParams.set('queue',query.queue);
  if(query.listId)url.searchParams.set('list_id',query.listId);
  if(query.runId)url.searchParams.set('run_id',query.runId);
  if(query.ownerMembershipId)url.searchParams.set('owner_membership_id',query.ownerMembershipId);
  if(query.evidenceAfter)url.searchParams.set('evidence_retrieved_after',query.evidenceAfter);
  if(query.sort!=='name_asc')url.searchParams.set('sort',query.sort);
  if(query.size!==12)url.searchParams.set('size',String(query.size));
  if(query.offset)url.searchParams.set('offset',String(query.offset));
  return url.pathname+url.search+url.hash;
}
export function buyerOperationContext(session:SessionScope){
  const captured=session.captureWriteContext();
  if(!captured.project)throw new Error('Select a project');
  return {...captured,getToken:async()=>{
    const token=session.token();if(!token)throw new Error('Sign-in required');return token;
  },isCurrent:()=>session.isCurrent(captured.identity)};
}
export async function readProjectBuyer(client:LiveClient,session:SessionScope,id:string,signal:AbortSignal){
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))throw new Error('The prospect record is unavailable.');
  const ctx=buyerOperationContext(session);
  const buyer=await createOperationClient(client).requestOperation('getBuyer',{
    path:{workspace_id:ctx.workspace,buyer_id:id},
  },{...ctx,signal:AbortSignal.any([ctx.signal,signal])});
  if(buyer.id!==id||buyer.workspace_id!==ctx.workspace||buyer.project_id!==ctx.project||
    typeof buyer.name!=='string'||!buyer.name.trim()||!Number.isSafeInteger(buyer.version)||buyer.version<1)
    throw new Error('The prospect record is unavailable.');
  return buyer;
}
export function buyerQueryForPreset(filters:BuyerFilters,sort:BuyerSort):Omit<BuyerQuery,'size'|'offset'>{
  const {owner_unassigned:unassigned,unknown_fit:unknown}=filters;
  return {
    q:filters.q??'',fit:filters.fit??[],review:filters.review??[],sort,
    queue:unassigned&&unknown?'unassigned_unknown':unassigned?'unassigned':unknown?'unknown':'',
    listId:filters.list_id??'',runId:filters.run_id??'',ownerMembershipId:filters.owner_membership_id??'',
    evidenceAfter:filters.evidence_retrieved_after??'',
  };
}
export function buyerFiltersForQuery(query:BuyerQuery):BuyerFilters{
  return {q:query.q||undefined,fit:query.fit.length?query.fit:undefined,review:query.review.length?query.review:undefined,
    owner_unassigned:query.queue==='unassigned'||query.queue==='unassigned_unknown'?true:undefined,
    unknown_fit:query.queue==='unknown'||query.queue==='unassigned_unknown'?true:undefined,
    list_id:query.listId||undefined,run_id:query.runId||undefined,
    owner_membership_id:query.ownerMembershipId||undefined,evidence_retrieved_after:query.evidenceAfter||undefined};
}
export async function createBuyerSnapshot(client:LiveClient,session:SessionScope,query:BuyerQuery):Promise<BuyerSnapshot>{
  const ctx=buyerOperationContext(session),raw=await createOperationClient(client).requestOperation('createBuyerSnapshot',{
    path:{workspace_id:ctx.workspace,project_id:ctx.project!},
    header:{'Idempotency-Key':crypto.randomUUID()},
    body:{filters:buyerFiltersForQuery(query),sort:query.sort,requested_limit:1000},
  },ctx);
  return {id:raw.id,total:raw.total,expiresAt:raw.expires_at,clipped:raw.result_limit_reached};
}
export async function loadBuyerPage(client:LiveClient,session:SessionScope,snapshotId:string,query:BuyerQuery):Promise<LiveBuyerPage>{
  const ctx=buyerOperationContext(session),raw=await createOperationClient(client).requestOperation('listBuyers',{
    path:{workspace_id:ctx.workspace,project_id:ctx.project!},
    query:{snapshot_id:snapshotId,offset:query.offset,limit:query.size},
  },ctx);
  return toBuyerPage(raw);
}
