import type { PilotAdapter, Snapshot, PlanRequest, PilotPlan, MailboxStatus, MailboxSyncItem,
  MailboxThread, DocumentHit, ThreadCollaboration } from './contracts'
import type { BrandDocument } from '../live/conversation/guided/model'
import type { Archive } from '../live/conversation/guided/session'

export type Endpoint = 'login'|'register'|'logout'|'workspace'|'plan'
  |'auth/config'|'onboarding'|'demo'
  |'identity'|'identity/recovery'|'recover'|'admin'|'admin/export'|'admin/delete'|'admin/retention'|'admin/retry'
  |'admin/import'|'admin/import/validate'
  |'brand-kit/export'|'brand-kit/import'
  |'identity/sessions'|'identity/sessions/revoke-others'|`identity/sessions/${string}`
  |'mailbox'|'mailbox/start'|'mailbox/sync'|'mailbox/thread'|'mailbox/disconnect'
  |'documents/extract-url'|'documents/replace-url'|'documents/jobs/file'|'documents/search'
  |'workspaces'|'workspaces/switch'|'workspaces/members'|'workspaces/invitations'|'workspaces/transfer'
  |`workspaces/invitations/${string}/revoke`|'workspaces/invitations/accept'|'audit'|`audit?${string}`|'jobs'
  |`threads/${string}/collaboration`|`threads/${string}/comments`|`threads/${string}/comments/${string}`
  |`threads/${string}/handoff`|`threads/${string}/outreach-package`|`threads/${string}/delivery/dry-run`
  |`threads/${string}/claim-ack`|`threads/${string}/approval-trace`|`opportunities/${string}/approval-trace`
  |'notifications'|'notifications?unread=1'|'notifications/read'|'notifications/preferences'|'reviews'|'reviews?mine=1'|'reviews/digest'|'review-metrics'
  |'feedback'|'feedback/summary'
  |`knowledge-impact?${string}`
  |`insights/${string}`
type Status = PilotAdapter['status']
type Operation = {actorId:string;expected:number;operation:string;archive:Archive}
export type SyncEvent =
  | {type:'status';status:Status;message?:string}
  | {type:'end';reason:'expired'|'forbidden'|'changed'}
  | {type:'replace';snapshot:Snapshot;reason:'access'|'remote'|'reload';copy?:Archive}

export class PilotError extends Error {
  status:number
  requestId?:string
  constructor(status:number,message:string,requestId?:string){
    super(message)
    this.status=status
    this.requestId=requestId
  }
}

export async function pilotRequest<T>(path:Endpoint,body?:object,signal?:AbortSignal,method?:string):Promise<T>{
  const response=await fetch('/api/pilot/'+path,{
    method:method??(!body?'GET':path==='workspace'?'PUT':'POST'),
    cache:'no-store',credentials:'same-origin',signal,
    headers:body?{'Content-Type':'application/json','X-Pilot-Request':'1'}:undefined,
    body:body?JSON.stringify(body):undefined,
  })
  const data:unknown=await response.json().catch(()=>null)
  const requestId=response.headers.get('X-Request-ID')??undefined
  const detail=data&&typeof data==='object'&&'detail' in data?data.detail:undefined
  if(!response.ok||!data||typeof detail==='string'){
    throw new PilotError(response.status,typeof detail==='string'?detail:'Unable to reach BuyerOS.',requestId)
  }
  return data as T
}

export async function readWorkspace(signal?:AbortSignal){
  const snapshot=await pilotRequest<Snapshot>('workspace',undefined,signal)
  if(!snapshot.actor?.id||!snapshot.workspace||!Array.isArray(snapshot.projects))throw new PilotError(403,'No workspace access.')
  return snapshot
}

// A JSONB round trip can reorder object fields. Array order remains significant.
function comparable(archive:Archive|null){
  return JSON.stringify(archive,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value)
}

export function createSync(snapshot:Snapshot,notify:(event:SyncEvent)=>void){
  const controller=new AbortController()
  const {signal}=controller
  const actorId=snapshot.actor.id
  let revision=snapshot.revision
  let status:Status='saved'
  let pending:Archive|undefined
  let operation:Operation|undefined
  let timer:ReturnType<typeof setTimeout>|undefined
  let saving:Promise<void>|undefined
  let checking:Promise<void>|undefined
  const reviewStamps=new Map<string,string>()

  function stamped(archive:Archive,stamps=reviewStamps):Archive{
    if(!stamps.size)return archive
    return {...archive,rooms:archive.rooms.map(room=>{
      const brand=room.brand.id
      return {...room,
        reviewDecisions:room.reviewDecisions?.map(item=>{
          const date=stamps.get(`${brand}/decision/${item.id}`)
          return date?{...item,date}:item
        }),
        knowledgeEntries:room.knowledgeEntries?.map(entry=>{
          const approvedAt=stamps.get(`${brand}/knowledge/${entry.id}/${entry.version}`)
          return approvedAt?{...entry,approvedAt}:entry
        }),
      }
    })}
  }

  function dirty(){return Boolean(pending||operation)}
  function close(){
    clearTimeout(timer)
    pending=operation=undefined
    controller.abort()
  }
  function active(){
    if(signal.aborted)throw new Error('Session changed.')
  }
  function report(next:Status,message?:string){
    if(signal.aborted||status===next&&!message)return
    status=next
    notify({type:'status',status,message})
  }
  function finish(event:Exclude<SyncEvent,{type:'status'}>){
    close()
    notify(event)
  }
  function fail(error:unknown){
    if(signal.aborted)return
    if(error instanceof PilotError){
      if(error.status===401||error.status===403){
        finish({type:'end',reason:error.status===401?'expired':'forbidden'})
        return
      }
      if(error.status===409){
        report('conflict')
        return
      }
    }
    if(status!=='conflict')report('offline',error instanceof PilotError?error.message:undefined)
  }

  async function read(){
    active()
    const next=await readWorkspace(signal)
    active()
    if(next.actor.id!==actorId||next.workspace!==snapshot.workspace){
      finish({type:'end',reason:'changed'})
    }else if(next.accessVersion!==snapshot.accessVersion||next.actor.role!==snapshot.actor.role){
      finish({type:'replace',snapshot:next,reason:'access'})
    }
    active()
    return next
  }

  function reconcile(next:Snapshot){
    if(next.revision===revision)return
    if(operation&&next.revision===operation.expected+1){
      const recovered=new Map<string,string>()
      for(const room of next.archive?.rooms??[]){
        for(const item of room.reviewDecisions??[])recovered.set(`${room.brand.id}/decision/${item.id}`,item.date)
        for(const entry of room.knowledgeEntries??[])if(entry.approvedAt)
          recovered.set(`${room.brand.id}/knowledge/${entry.id}/${entry.version}`,entry.approvedAt)
      }
      if(comparable(next.archive)===comparable(stamped(operation.archive,recovered))){
        recovered.forEach((value,key)=>reviewStamps.set(key,value))
        revision=next.revision
        operation=undefined
        return
      }
    }
    if(dirty()){
      report('conflict')
    }else if(next.revision>revision){
      finish({type:'replace',snapshot:next,reason:'remote'})
    }
  }

  function check():Promise<void>{
    if(checking)return checking
    const before=revision
    checking=read().then(next=>{
      // Focus events can race a successful PUT. Always check access, but never
      // mistake our own in-flight save or an older GET for another writer.
      if(saving||before!==revision||status==='conflict')return
      reconcile(next)
      if(!dirty())report('saved')
    }).catch(fail).finally(()=>{checking=undefined})
    return checking
  }

  async function reload(keep:boolean){
    try{
      const next=await read()
      const copy=keep?(pending??operation?.archive):undefined
      finish({type:'replace',snapshot:next,reason:'reload',copy})
    }catch(error){
      fail(error)
      if(!signal.aborted)throw error
    }
  }

  function writable(){
    active()
    if(status==='conflict')throw new Error('Workspace changed. Reload before continuing.')
  }

  async function drain(){
    writable()
    try{
      // Keep a sent operation immutable, even when new typing arrives offline.
      // Only replay if the server still has its original base revision.
      if(operation||status==='offline'){
        reconcile(await read())
        writable()
      }
      while(pending||operation){
        if(!operation&&pending){
          operation={actorId,expected:revision,operation:crypto.randomUUID(),archive:stamped(pending)}
          pending=undefined
        }
        report('saving')
        const receipt=await pilotRequest<{revision:number;reviewStamps?:Record<string,string>}>('workspace',operation,signal)
        active()
        if(receipt.revision!==revision+1)throw new Error('Unexpected save revision.')
        for(const [key,value] of Object.entries(receipt.reviewStamps??{}))reviewStamps.set(key,value)
        revision=receipt.revision
        operation=undefined
      }
      report('saved')
    }catch(error){
      if(operation&&error instanceof PilotError&&[413,422].includes(error.status)){
        // This payload was rejected before commit. Let a corrected edit replace it.
        pending??=operation.archive
        operation=undefined
      }
      fail(error)
      throw error
    }
  }

  function flush(){
    clearTimeout(timer)
    saving??=drain().finally(()=>{saving=undefined})
    return saving
  }

  function change(archive:Archive){
    if(signal.aborted)return
    pending=archive
    if(status==='conflict'||status==='offline')return
    report('saving')
    clearTimeout(timer)
    timer=setTimeout(()=>{void flush().catch(()=>{})},400)
  }

  async function plan(request:PlanRequest):Promise<PilotPlan>{
    await flush()
    writable()
    const expected=revision
    try{
      const result=await pilotRequest<PilotPlan>('plan',{...request,actorId,revision:expected},signal)
      writable()
      if(dirty()||revision!==expected)throw new Error('The request changed. Try again.')
      return result
    }catch(error){
      if(error instanceof PilotError&&[401,403,409].includes(error.status))fail(error)
      throw error
    }
  }

  async function checkAccess(){
    try{
      await flush()
      const latest=await read()
      reconcile(latest)
      return !signal.aborted&&!dirty()&&latest.revision===revision&&status==='saved'
    }catch(error){fail(error);return false}
  }
  const mailbox={
    status:()=>pilotRequest<MailboxStatus>('mailbox',undefined,signal),
    start:(threadId?:string)=>pilotRequest<{authUrl:string}>('mailbox/start',{threadId},signal),
    sync:(brandId:string)=>pilotRequest<{items:MailboxSyncItem[]}>('mailbox/sync',{brandId},signal),
    thread:(brandId:string,itemId:string)=>pilotRequest<MailboxThread>('mailbox/thread',{brandId,itemId},signal),
    disconnect:(revokeProject:boolean)=>pilotRequest<{connected:false;revoked:boolean}>('mailbox/disconnect',{revokeProject},signal),
  }
  async function extractDocumentFile(brandId:string,file:File):Promise<BrandDocument>{
    return uploadDocument('documents/extract-file',{brandId},file)
  }
  async function enqueueDocumentFile(brandId:string,file:File,documentId?:string){
    await flush()
    writable()
    const form=new FormData()
    form.append('brandId',brandId)
    if(documentId)form.append('documentId',documentId)
    form.append('file',file)
    const response=await fetch('/api/pilot/documents/jobs/file',{
      method:'POST',cache:'no-store',credentials:'same-origin',signal,headers:{'X-Pilot-Request':'1'},body:form,
    })
    const data:unknown=await response.json().catch(()=>null)
    const detail=data&&typeof data==='object'&&'detail' in data?(data as {detail?:unknown}).detail:undefined
    if(!response.ok||!data||typeof detail==='string')throw new PilotError(response.status,
      typeof detail==='string'?detail:'Unable to reach BuyerOS.')
    return (data as {job:import('./contracts').DocumentJob}).job
  }
  async function uploadDocument(path:'documents/extract-file'|'documents/replace-file',
    fields:Record<string,string>,file:File):Promise<BrandDocument>{
    await flush()
    writable()
    const form=new FormData()
    for(const [key,value] of Object.entries(fields))form.append(key,value)
    form.append('file',file)
    const response=await fetch('/api/pilot/'+path,{
      method:'POST',cache:'no-store',credentials:'same-origin',signal,headers:{'X-Pilot-Request':'1'},body:form,
    })
    const data:unknown=await response.json().catch(()=>null)
    const detail=data&&typeof data==='object'&&'detail' in data?(data as {detail?:unknown}).detail:undefined
    if(!response.ok||!data||typeof detail==='string')throw new PilotError(response.status,
      typeof detail==='string'?detail:'Unable to reach BuyerOS.')
    return (data as {document:BrandDocument}).document
  }
  const documents={
    extractFile:extractDocumentFile,
    extractUrl:async(brandId:string,url:string)=>(await pilotRequest<{document:BrandDocument}>(
      'documents/extract-url',{brandId,url},signal)).document,
    replaceFile:(brandId:string,documentId:string,file:File)=>uploadDocument(
      'documents/replace-file',{brandId,documentId},file),
    replaceUrl:async(brandId:string,documentId:string,url:string)=>(await pilotRequest<{document:BrandDocument}>(
      'documents/replace-url',{brandId,documentId,url},signal)).document,
    enqueueFile:enqueueDocumentFile,
    job:async(id:string)=>(await pilotRequest<{job:import('./contracts').DocumentJob}>(
      `jobs/${encodeURIComponent(id)}` as Endpoint,undefined,signal)).job,
    search:async(brandId:string,query:string,docIds:string[]=[])=>(await pilotRequest<{results:DocumentHit[]}>(
      'documents/search',{brandId,query,docIds},signal)).results,
  }
  const workspaces={
    create:async(name:string)=>{
      await flush();writable()
      return pilotRequest<import('./contracts').WorkspaceSummary>('workspaces',{name},signal)
    },
    switch:async(workspaceId:string|null)=>{
      await flush();writable()
      return pilotRequest<{workspaceId:string|null}>('workspaces/switch',{workspaceId},signal)
    },
    members:async()=>(await pilotRequest<{items:import('./contracts').WorkspaceMember[]}>(
      'workspaces/members',undefined,signal)).items,
    updateMember:async(actorId:string,body:{role:'owner'|'editor'|'viewer';active:boolean;version:number})=>{
      await flush();writable()
      return pilotRequest<import('./contracts').WorkspaceMember>(
        `workspaces/members/${encodeURIComponent(actorId)}` as Endpoint,body,signal,'PATCH')
    },
    transfer:async(workspaceId:string,member:import('./contracts').WorkspaceMember)=>{
      await flush();writable()
      return pilotRequest<{transferred:boolean;newOwnerName:string}>('workspaces/transfer',
        {workspaceId,actorId:member.actorId,version:member.version},signal)
    },
    invite:async(recipient:string,role:'editor'|'viewer')=>{
      await flush();writable()
      const target=recipient.includes('@')?{email:recipient}:{alias:recipient}
      return pilotRequest<import('./contracts').WorkspaceInvitation>('workspaces/invitations',{...target,role},signal)
    },
    invitations:async()=>(await pilotRequest<{items:import('./contracts').InvitationListItem[]}>(
      'workspaces/invitations',undefined,signal)).items,
    revokeInvitation:async(id:string)=>{
      await flush();writable()
      return pilotRequest<{revoked:boolean;id:string}>(
        `workspaces/invitations/${encodeURIComponent(id)}/revoke` as Endpoint,{},signal)
    },
    accept:async(token:string)=>{
      await flush();writable()
      return pilotRequest<{workspaceId:string;role:'editor'|'viewer'}>(
        'workspaces/invitations/accept',{token},signal)
    },
    audit:async(filters?:import('./contracts').AuditFilter)=>{
      const params=new URLSearchParams()
      if(filters?.action)params.set('action',filters.action)
      if(filters?.actorName)params.set('actorName',filters.actorName)
      if(filters?.dateFrom)params.set('dateFrom',filters.dateFrom)
      if(filters?.dateTo)params.set('dateTo',filters.dateTo)
      if(filters?.export)params.set('export','true')
      const path=(params.size?'audit?'+params.toString():'audit') as Endpoint
      return (await pilotRequest<{items:import('./contracts').AuditEvent[]}>(path,undefined,signal)).items
    },
    jobs:async()=>(await pilotRequest<{items:import('./contracts').DocumentJob[]}>('jobs',undefined,signal)).items,
    pilotFeedback:async()=>(await pilotRequest<{items:import('./contracts').PilotFeedbackItem[]}>('feedback',undefined,signal)).items,
    submitPilotFeedback:async(body:import('./contracts').PilotFeedbackInput)=>{
      if(body.threadId)await flush()
      return (await pilotRequest<{item:import('./contracts').PilotFeedbackItem}>('feedback',body,signal)).item
    },
    pilotFeedbackSummary:()=>pilotRequest<import('./contracts').PilotFeedbackSummary>('feedback/summary',undefined,signal),
  }
  const brandKits={
    exportBrand:async(brandId:string,includeKnowledge:boolean)=>{
      await flush();writable()
      return (await pilotRequest<{kit:import('../live/conversation/guided/brand-kit').BrandKit}>(
        'brand-kit/export',{brandId,includeKnowledge},signal)).kit
    },
    importKit:async(kit:import('../live/conversation/guided/brand-kit').BrandKit)=>{
      await flush();writable()
      const expected=revision
      const result=await pilotRequest<{revision:number;archive:Archive}>(
        'brand-kit/import',{expected,operation:crypto.randomUUID(),kit},signal)
      active()
      if(result.revision!==expected+1)throw new Error('Unexpected save revision.')
      if(pending||operation){
        report('conflict')
        throw new Error('Workspace changed during import.')
      }
      revision=result.revision
      report('saved')
      return result
    },
  }
  function reviewedRevision(expected:number){
    writable()
    if(dirty()||status!=='saved'||revision!==expected)throw new PilotError(409,'review_changed')
  }
  async function reviewRequest(threadId:string,body?:object){
    if(body)reviewedRevision(revision)
    else await flush()
    const result=await pilotRequest<ThreadCollaboration>(
      `threads/${encodeURIComponent(threadId)}/collaboration`,body,signal,body?'PATCH':'GET')
    reviewedRevision(result.workspaceRevision)
    return result
  }
  const collaboration:PilotAdapter['collaboration']={
    get:threadId=>reviewRequest(threadId),
    update:reviewRequest,
    handoff:async(threadId,review)=>{
      reviewedRevision(review.workspaceRevision)
      const result=await pilotRequest<{id:string;version:number;subject:string;body:string}>(
        `threads/${encodeURIComponent(threadId)}/handoff`,{version:review.version,subjectHash:review.subjectHash},signal)
      reviewedRevision(review.workspaceRevision)
      return result
    },
    acknowledgeGuardrails:async(threadId,body)=>{
      reviewedRevision(revision)
      const result=await pilotRequest<ThreadCollaboration>(
        `threads/${encodeURIComponent(threadId)}/claim-ack`,body,signal)
      reviewedRevision(result.workspaceRevision)
      return result
    },
    outreachPackage:async(threadId,review)=>{
      reviewedRevision(review.workspaceRevision)
      const result=await pilotRequest<import('./contracts').OutreachPackage>(
        `threads/${encodeURIComponent(threadId)}/outreach-package`,
        {version:review.version,subjectHash:review.subjectHash},signal)
      reviewedRevision(review.workspaceRevision)
      return result
    },
    dryRunDelivery:async(threadId,review)=>{
      reviewedRevision(review.workspaceRevision)
      const result=await pilotRequest<import('./contracts').DeliveryDryRun>(
        `threads/${encodeURIComponent(threadId)}/delivery/dry-run`,
        {version:review.version,subjectHash:review.subjectHash},signal)
      reviewedRevision(review.workspaceRevision)
      return result
    },
    comment:async(threadId,body,subjectHash,anchor,suggestion)=>{
      reviewedRevision(revision)
      return (await pilotRequest<{comment:import('./contracts').ThreadComment}>(
        `threads/${encodeURIComponent(threadId)}/comments`,{body,subjectHash,anchor,suggestion},signal)).comment
    },
    resolveComment:async(threadId:string,commentId:string,resolved:boolean)=>{
      await flush();writable()
      return (await pilotRequest<{comment:import('./contracts').ThreadComment}>(
        `threads/${encodeURIComponent(threadId)}/comments/${encodeURIComponent(commentId)}`,
        {resolved},signal,'PATCH')).comment
    },
    preferences:()=>pilotRequest<import('./contracts').NotificationPreferences>('notifications/preferences',undefined,signal),
    savePreferences:prefs=>pilotRequest<import('./contracts').NotificationPreferences>('notifications/preferences',prefs,signal,'PATCH'),
    notifications:async(unreadOnly=false)=>(await pilotRequest<{items:import('./contracts').NotificationItem[]}>(
      unreadOnly?'notifications?unread=1':'notifications',undefined,signal)).items,
    markNotificationsRead:async(ids:string[]=[])=>(await pilotRequest<{updated:number}>(
      'notifications/read',{ids},signal)).updated,
    reviewQueue:async(mine=false)=>(await pilotRequest<{items:import('./contracts').ReviewQueueItem[]}>(
      mine?'reviews?mine=1':'reviews',undefined,signal)).items,
    reviewDigest:()=>pilotRequest<import('./contracts').ReviewDigest>('reviews/digest',undefined,signal),
    reviewMetrics:()=>pilotRequest<import('./contracts').ReviewMetrics>('review-metrics',undefined,signal),
    approvalTrace:(threadId:string)=>pilotRequest<import('./contracts').ApprovalTrace>(
      `threads/${encodeURIComponent(threadId)}/approval-trace`,undefined,signal),
    opportunityApprovalTrace:(dealId:string)=>pilotRequest<import('./contracts').OpportunityApprovalTrace>(
      `opportunities/${encodeURIComponent(dealId)}/approval-trace`,undefined,signal),
  }
  const insights=(brandId:string)=>pilotRequest<import('./contracts').BrandInsights>(
    `insights/${encodeURIComponent(brandId)}`,undefined,signal)
  const knowledgeImpact=(brandId:string,knowledgeId:string)=>pilotRequest<import('./contracts').KnowledgeImpact>(
    `knowledge-impact?brandId=${encodeURIComponent(brandId)}&knowledgeId=${encodeURIComponent(knowledgeId)}`,undefined,signal)
  const loadDemo=async()=>{
    await flush();writable()
    return (await pilotRequest<{projects:import('../live/conversation/guided/model').ProjectData[]}>(
      'demo',undefined,signal)).projects
  }
  const onboarding=async()=>{
    await flush();writable()
    return pilotRequest<import('./contracts').TenantOnboarding>('onboarding',undefined,signal)
  }
  return {change,plan,flush,check,reload,dirty,close,checkAccess,mailbox,documents,workspaces,brandKits,collaboration,insights,knowledgeImpact,loadDemo,onboarding,stamped}
}
