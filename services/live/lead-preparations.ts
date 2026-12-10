import type {components} from '@/services/generated/buyeros-api';
import type {LiveClient} from './client';
import type {SessionScope} from './session';
import {createOperationClient} from './operations';
import {leadContext} from './lead-context';

export type LeadPreparation=components['schemas']['LeadPreparationView'];
export type LeadPreparationInput=components['schemas']['LeadPreparationInput'];
export type LeadPreparationOrigin=components['schemas']['LeadPreparationOrigin'];
export type LeadPreparationRevision=components['schemas']['LeadPreparationRevisionView'];

const recordId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function readPreparationLink(search:string){
  const params=new URLSearchParams(search);
  const id=(name:string)=>{const value=params.get(name);return value&&recordId.test(value)?value:null;};
  const discussion=id('discussion'),version=Number(params.get('discussion_version'));
  return {buyer:id('buyer'),discussion,preparation:id('preparation'),revision:id('revision'),
    origin:discussion&&Number.isSafeInteger(version)&&version>0?{discussion_id:discussion,discussion_version:version}:null};
}
export function preparationPath(buyerId:string,details:{
  workspace?:string;project?:string;discussion?:string;discussion_version?:string;preparation?:string;revision?:string;
}={}){
  return `/app/outreach?${new URLSearchParams({buyer:buyerId,...details})}#outreach-preparations`;
}
export async function loadLeadPreparations(
  client:LiveClient,session:SessionScope,buyerId:string,offset=0,limit=20,signal?:AbortSignal,discussionId?:string,
){
  const ctx=leadContext(session,signal);
  return createOperationClient(client).requestOperation('listLeadPreparations',{
    path:{workspace_id:ctx.workspace,project_id:ctx.project,buyer_id:buyerId},query:{offset,limit,discussion_id:discussionId},
  },ctx);
}
export async function getLeadPreparation(client:LiveClient,session:SessionScope,preparationId:string,signal?:AbortSignal){
  const ctx=leadContext(session,signal);
  return createOperationClient(client).requestOperation('getLeadPreparation',{
    path:{workspace_id:ctx.workspace,project_id:ctx.project,preparation_id:preparationId},
  },ctx);
}
export async function listLeadPreparationRevisions(
  client:LiveClient,session:SessionScope,preparationId:string,offset=0,limit=20,signal?:AbortSignal,revisionId?:string,
){
  const ctx=leadContext(session,signal);
  return createOperationClient(client).requestOperation('listLeadPreparationRevisions',{
    path:{workspace_id:ctx.workspace,project_id:ctx.project,preparation_id:preparationId},query:{offset,limit,revision_id:revisionId},
  },ctx);
}
