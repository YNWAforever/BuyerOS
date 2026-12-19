import type { BrandDocument, Brief, DocumentCitation, Lang, LearningEvidence, ProjectData } from '../live/conversation/guided/model'
import type { Archive, Thread } from '../live/conversation/guided/session'
import type { BrandKit } from '../live/conversation/guided/brand-kit'
import type { OutcomeReason } from '../live/conversation/guided/followup'
import type { KnowledgeLifecycle } from '../live/conversation/guided/knowledge-lifecycle'

export type Action = 'document'|'research'|'compare'|'draft'|'meeting'|'objection'|'followup'|'report'|'clarify'
export type PlanStep = {
  id:string; skill:string; action:Action; status:'ready'|'choice'|'blocked'|'done'|'paused'|'cancelled'|'superseded'
  requires:string[]; reason?:string
}
export type PilotPlan = {
  id:string; brief:Brief; steps:PlanStep[]; decision:string; buyerId?:string
  assistant?:AssistantOutput
}
export type StudioCommand =
  | {kind:'source'|'resume'|'pause'|'cancel'}
  | {kind:'channel';channel?:'w'|'f'|'r'}
  | {kind:'draft'|'followup'|'meeting'|'objection';buyerId:string}
  | {kind:'batch';ids:string[]}
export type PreparedEmail = {buyerId:string;kind:'intro'|'objection'|'followup';subject:string;body:string;translationOf?:string;translationBase?:{subject:string;body:string}}
export type StudioMode = 'rules'|'simulation'|'live'
export type LiveTrial = {brandId:string;expiresAt:string}
export type AiModel = {
  id:string;name:string;provider?:string;zdr:boolean;training:boolean;chatCompletions:boolean
  inputPricePerM:number;outputPricePerM:number;goMonthlyLimit:number;eligible:boolean;note?:string
}
export type AssistantOutput = {
  reply?:import('../live/conversation/guided/buyer-reply').ReplyReview
  opportunity?:import('../live/conversation/guided/opportunities').OpportunityReview
  review?:import('../live/conversation/guided/relationship').MeetingReview
  mode:StudioMode|'fallback'
  view:'choose'|'shortlist'|'document'|'draft'|'meeting'|'report'|'unavailable'|'clarify'|'profile'|'recipient'|'gap'|'list'|'blocked'
  order:string[]; buyerId?:string; steps:PlanStep[]; groups:string[][]
  emailState:'waiting'|'ready'|'paused'|'cancelled'|'none'; emailBuyerId?:string
  questions:string[]; emails:PreparedEmail[]; meetingLanguage:Lang; gentle:boolean
  rememberShort:boolean; batch:boolean; resume:boolean; clarification?:string
  document?:{title:string;detail:string;supported:boolean;citation?:DocumentCitation;citations?:DocumentCitation[];conflict?:boolean}
  citations:('document'|'buyer')[]; sourceVersion?:number; versions:Record<string,number>
  blockedBy?:'access'|'eligibility'|'stale'|'source'|'language'|'writing';remaining:string[];invalidated:string[]
}
export type PlanRequest = {
  replyApproval?:import('../live/conversation/guided/buyer-reply').ReplyApproval
  brandId:string; threadId:string; clientMessageId:string; text:string; lang:Lang
  brief:Brief; source:boolean; selected:string[]; activeId?:string
  mode?:StudioMode;temporary?:boolean;command?:StudioCommand;translateEditsFor?:string
}
export type Snapshot = {
  live?:LiveTrial|null
  models?:AiModel[]
  actor:{id:string;name:string;role:string;workspaceRole?:'owner'|'editor'|'viewer'}; workspace:string
  workspaceId?:string|null;workspaceName?:string
  workspaces?:WorkspaceSummary[];members?:WorkspaceMember[]
  revision:number
  archive:Archive|null; projects:ProjectData[]; accessVersion:string
}
export type MailboxStatus = {
  configured:boolean;connected:boolean;account?:string|null;lastSync?:string|null
}
export type MailboxSyncItem = {
  threadId:string;messageId:string;sender:string;senderName:string;subject:string;receivedAt:string;buyerId?:string
}
export type MailboxThread = {
  threadId:string;messageId:string;sender:string;senderName:string;subject:string;text:string
}
export type WorkspaceSummary = {
  id:string|null;name:string;role:'owner'|'editor'|'viewer';revision:number;current:boolean
}
export type WorkspaceMember = {
  actorId:string;name:string;role:'owner'|'editor'|'viewer';active:boolean;version:number
}
export type WorkspaceInvitation = {
  id:string;token:string;expiresAt:string;role:'editor'|'viewer'
  email?:string|null;alias?:string|null;delivery?:InvitationDelivery|null
}
export type InvitationDelivery = {
  id:string;status:'queued'|'sent'|'captured'|'failed';provider:string;attempts:number
  lastError?:string|null;updatedAt:string
}
export type InvitationListItem = {
  id:string;email?:string|null;recipientName?:string|null;role:'editor'|'viewer'
  status:'pending'|'accepted'|'revoked'|'expired';createdAt:string;expiresAt:string
  acceptedAt?:string|null;revokedAt?:string|null;delivery?:InvitationDelivery|null
}
export type AuthConfig = {
  hosted:boolean;provider:string|null;signInUrl:string|null;mailMode:'capture'|'resend'
}
export type RecoveryResult = {code?:string|null;delivery?:InvitationDelivery|null}
export type SessionItem = {
  id:string;current:boolean;userAgent:string;createdAt:string;lastSeenAt:string
}
export type AuditFilter = {
  action?:string;actorName?:string;dateFrom?:string;dateTo?:string;export?:boolean
}
export type TenantOnboarding = {
  tenantKey:string;workspaceScoped:boolean;startedAt:string
  events:Record<string,string>;steps:{key:string;done:boolean}[];completed:string[]
  nextAction:string|null;firstValueAt:string|null;secondsToFirstValue:number|null
}
export type AuditEvent = {
  id:number;action:string;target?:string|null;metadata:Record<string,unknown>
  actor?:string|null;createdAt:string
}
export type DocumentJob = {
  id:string;kind:string;status:'queued'|'running'|'completed'|'failed'
  deadLetter?:boolean
  targetId?:string|null;attempts:number;error?:string|null;createdAt:string;updatedAt:string
  result?:BrandDocument|null
}
export type ReviewAnchor =
  | {field:'subject'|'body';text:string}
  | {field:'passage';docId:string;docVersion:number;chunkId:string;text:string}
export type ThreadComment = {
  id:string;actorId:string;actorName:string;body:string;createdAt:string
  anchor?:ReviewAnchor|null;suggestion?:string|null
  subjectVersion:number|null;outdated:boolean
  resolved:boolean;resolvedByName?:string|null;resolvedAt?:string|null
}
export type ThreadActivity = {
  id:number;action:string;metadata:Record<string,unknown>;actor?:string|null;createdAt:string
}
export type OutreachPackage = {
  package:{
    kind:'studio-outreach-simulation-v1';simulation:true;sent:false;channel:'email'
    brandId:string;buyerId:string;threadId:string;recipientName:string;recipientEmail:string|null
    draft:{id:string;version:number;subject:string;body:string}
    reviewVersion:number;subjectHash:string;approvalDigest:string
    sources:{id:string;name:string;version:number;role:string}[]
  }
  digest:string
}
export type DeliveryDryRun = {
  mode:'dry_run';simulation:true;sent:false;deliveredByBuyerOS:false
  status:'dry_run_accepted'|'blocked'|'suppressed'|'failed'
  reason:string|null;error?:string;attempts:number;idempotencyKey:string;provider:string
  providerRef?:string;approvalDigest:string;packageDigest:string
  checks:{approval:boolean;recipient:boolean;suppressed:boolean;dryRunOnly:true}
}
export type ThreadCollaboration = {
  threadId:string;assignedActorId:string|null;assignedActorName:string|null
  reviewState:'draft'|'in_review'|'approved'|'changes_requested'
  version:number;subjectKind:'draft'|'thread';subjectId:string;subjectVersion:number|null
  subjectHash:string;workspaceRevision:number;reviewable:boolean
  approvalValid:boolean;approvedAt?:string|null;approvedByName?:string|null
  approvalPolicy:'author_allowed'|'separate_reviewer';requireSecondApproval:boolean
  approvalPending:boolean;alreadySigned:boolean;currentUserIsAuthor:boolean
  draftAuthorId:string|null;draftAuthorName:string|null
  approvalSignatures:{actorId:string;actorName:string;createdAt:string}[]
  previousApproval:{subject:string;body:string;version:number;approvedAt:string;approvedByName:string}|null
  certificate:{payload:Record<string,unknown>;sha256:string}|null
  warnings:{code:string;message:string}[]
  guardrails:{
    ruleVersion:string
    issues:{id:string;code:string;message:string;term?:string|null;sourceId?:string|null;
      sourceName?:string|null;values?:string[];category?:'acknowledgeable'|'structural';remediation?:string}[]
    blockingIssueIds:string[]
    acknowledged:boolean
    acknowledgement:{subjectHash:string;ruleVersion:string;issueIds:string[];acknowledgedBy:string;
      acknowledgedByName?:string|null;acknowledgedAt:string;reason:string;issueCodes?:string[]}|null
    requiresAcknowledgement:boolean
    history:{kind:'acknowledged'|'invalidated';at:string|null;actor:string|null;ruleVersion?:string|null;
      issueCount?:number|null;issueCodes?:string[];current?:boolean;reason?:string|null;changes?:string[]}[]
  }
  comments:ThreadComment[];activity:ThreadActivity[]
}
export type ReviewQueueItem = {
  threadId:string;title:string;brandId:string|null;brandName:string|null;stage?:string|null
  assignedActorId:string|null;assignedActorName:string|null
  reviewState:ThreadCollaboration['reviewState'];version:number
  approvalValid:boolean;stalled:boolean;updatedAt:string
  approvalPending?:boolean;signatureCount?:number;requiredSignatures?:number
}
export type ReviewDigest = {
  assigned:number;inReview:number;changesRequested:number;approved:number;stalled:number;unread:number
  next:ReviewQueueItem[]
}
export type ReviewMetrics = {
  generatedAt:string;policy:'aggregate-event-metadata-only'
  approvals:number;approvalSamples:number
  averageApprovalSeconds:number|null;medianApprovalSeconds:number|null
  acknowledgements:number;editsAfterAcknowledgement:number
  acknowledgementsInvalidatedByAccess:number;abandonedReviews:number
  approvalRevocations:number;reopenedAnswers:number;stalledReviews:number;pendingRequests:number
  rules:{code:string;acknowledgements:number;invalidations:number;editsAfterAcknowledgement:number}[]
}
export type ApprovalTraceEvent = {
  kind:'review_state'|'owner_acknowledgement'|'acknowledgement_invalidated'|'approval_revoked'
    |'approval'|'simulated_outreach'|'buyer_reply'|'outcome'|'meeting'|'opportunity_stage'
  at:string|null;actor?:string|null;state?:string;requestedApproval?:boolean;pendingSecondApproval?:boolean
  ruleVersion?:string|null;issueCodes?:string[];issueCount?:number;reason?:string|null;changes?:string[]
  digest?:string;reviewVersion?:number;dealId?:string|null;dealName?:string|null;followupId?:string
  channel?:string|null;touch?:number|null;stage?:string|null;draftVersion?:number|null;approvalDigest?:string
  senderName?:string|null;subject?:string|null;outreachId?:string|null;source?:string;result?:string|null
  outcomeReason?:string|null;replyToOutreachId?:string;buyerId?:string|null;topics?:string[];done?:boolean
}
export type ApprovalTrace = {
  threadId:string;threadTitle?:string|null;generatedAt:string;associationOnly:boolean;minimumOutcomeSample:number
  approval:null|{
    digest:string;reviewVersion:number;subjectKind:string;subjectId:string;subjectVersion:number|null
    subjectHash:string;wordingHash?:string;approvedAt:string;approvedByName?:string|null;authorId?:string|null
    approvalPolicy:string;requireSecondApproval:boolean;currentlyValid:boolean
    signatures:{actorId:string;actorName:string;createdAt:string}[]
    guardrailRuleVersion?:string|null;issueIds:string[];issueCodes:string[]
    acknowledgement?:{acknowledgedByName?:string|null;acknowledgedAt?:string;reason?:string}|null
    sources:{id:string;name:string;version:number|null;sha256?:string;available:boolean}[]
  }
  events:ApprovalTraceEvent[]
  summary:{simulatedOutreach:number;buyerReplies:number;outcomesLogged:number;meetingsCaptured:number
    deals:{dealId:string;dealName:string;stage:string|null;stageUpdatedAt:string|null;
      simulatedOutreach:number;outcomesLogged:number}[]}
}
export type OpportunityApprovalTrace = {
  dealId:string;dealName?:string|null;brandId:string;associationOnly:boolean;generatedAt:string
  traces:ApprovalTrace[]
}
export type NotificationPreferences = {
  assignment:boolean;review:boolean;comment:boolean;mention:boolean;approvalRevoked:boolean
  digest:boolean;inApp:boolean;email:boolean;quietStart:number|null;quietEnd:number|null;timezone:string
}
export type NotificationItem = {
  id:string;kind:'assignment'|'review'|'comment'|'mention'|'approval_revoked'|'digest'
  threadId:string|null;brandId:string|null;commentId?:string|null;createdBy?:string|null
  readAt?:string|null;createdAt:string
}
export type PilotFeedbackTask = 'setup'|'review'|'knowledge'|'operations'|'handoff'|'overall'
export type PilotFeedbackItem = {
  id:string;task:PilotFeedbackTask;confidence:number;friction?:string|null;createdAt:string
  threadId?:string;stage?:Thread['stage']
}
export type PilotFeedbackInput = {task:PilotFeedbackTask;confidence:number;friction?:string;threadId?:string}
export type PilotFeedbackSummary = {
  tasks:{task:PilotFeedbackTask;responses:number;averageConfidence:number}[]
  comments:{id:string;task:PilotFeedbackTask;confidence:number;friction:string;actorName:string;createdAt:string}[]
}
export type LearningProposal = {key:string;evidence:LearningEvidence}
export type BrandInsights = {
  brandId:string;score:number
  steps:{key:'profile'|'products'|'criteria'|'voice'|'glossary'|'documents'|'buyers';done:boolean}[]
  documents:{total:number;uncited:string[];revisioned:number;conflicts:number;pendingSourceQuestions:number;
    roles:Record<string,number>;recommendedRoles:string[];uncitedByRole:Record<string,number>;
    knowledgeGaps:{role:string;count:number;state:'missing_role'|'uncited_role'|'content_gap'}[];
    dueReview:{name:string;owner?:string|null;reviewBy:string}[];lifecycle:KnowledgeLifecycle}
  metrics:{threads:number;drafts:number;shortlists:number;opportunities:number;won:number;
    outreachLogged:number;buyerReplies:number;replyRate:number;meetings:number;citations:number;
    simulatedOutreach:number;attributedSimulationReplies:number;
    outcomeLearning:{minimumSample:number;associationOnly:true;topics:{topic:string;sample:number;replies:number;replyRate:number;eligible:boolean}[];
      stages:{stage:string;outreach:number;responses:number;replied:number;samples:number;quotes:number;won:number;lost:number;replyRate:number;eligible:boolean}[];
      touches:{touch:number;outreach:number;responses:number;replied:number;samples:number;quotes:number;won:number;lost:number;replyRate:number;eligible:boolean}[];
      reasons:{reason:OutcomeReason;won:number;lost:number;replied:number;total:number;eligible:boolean}[];
      versions:{version:number|null;name?:string|null;opportunities:number;outreach:number;responses:number;
        touches:{touch:number;outreach:number;responses:number;replied:number;samples:number;quotes:number;won:number;lost:number;replyRate:number;eligible:boolean}[];
        eligible:boolean}[];
      recommendations:{kind:'stage'|'touch'|'reason';key:string;sample:number;responses:number;rate:number;direction:'strength'|'gap'}[];
      blockedBySample:boolean}}
  scorecard:{setupCompletion:number;firstValueEvidence:boolean;readyDrafts:number;knowledgeGaps:number;
    uncitedDocuments:number;simulatedOutreach:number;attributedReplies:number;replyRate:number;overdueDocuments:number}
  playbookImpact?:{
    minimumSample:number;associationOnly:true
    versions:{version:number|null;name?:string|null;base?:string;active:boolean;opportunities:number;outreach:number;
      responses:number;samples:number;quotes:number;won:number;replyRate:number;eligible:boolean}[]
  }
  knowledgeEffectiveness?:{
    minimumSample:number;associationOnly:true;evidenceBasis:'approval_certificates'
    answers:{knowledgeId:string;title:string;role:string;language?:string|null;version:number
      threadCount:number;citationCount:number;citedVersions:number[]
      approvalCertificateCount:number
      linkedOpportunities:number;outreach:number;responses:number;won:number;lost:number;meetings:number
      outcomeEligible:boolean}[]
    frequentlyCited:{knowledgeId:string;title:string;role:string;language?:string|null;version:number
      threadCount:number;citationCount:number;citedVersions:number[]
      approvalCertificateCount:number
      linkedOpportunities:number;outreach:number;responses:number;won:number;lost:number;meetings:number
      outcomeEligible:boolean}[]
    unused:{knowledgeId:string;title:string;role:string;language?:string|null;version:number}[]
    unansweredCategories:{kind:'unsupported'|'language_unavailable';role:string;language?:string|null
      count:number;eligible:boolean}[]
    buyerReplySignals:{signal:string;count:number;role:string;covered:boolean;eligible:boolean}[]
    buyerReplyGaps:{signal:string;count:number;role:string;covered:boolean;eligible:boolean}[]
    knowledgeGaps:{source:'unsupported_answer'|'language_unavailable'|'buyer_reply_signal'
      topic:string;language?:string|null;count:number;role:string;eligible:boolean}[]
    coverage:{activeAnswers:number;citedAnswers:number;unusedAnswers:number;totalCitations:number
      outcomeEligibleAnswers:number;approvalCertifiedAnswers:number;approvalLinkedOutreach:number}
  }
  learningProposals?:LearningProposal[]
  warnings:string[]
}
export type DocumentHit = {
  docId:string;docName:string;sourceType?:string;url?:string|null;role?:string;chunkId:string;heading?:string|null;text:string;score:number
}
export type KnowledgeDriftCode = 'current'|'source_updated'|'source_pending'|'source_retired'|'source_changed'|'target_retired'
export type KnowledgeDownstreamCopy = {
  brandId:string;brandName?:string|null;knowledgeId:string;title?:string|null
  status:string;version:number;language?:string|null;sourceBrandName?:string|null;sourceKnowledgeVersion?:number|null
  drift:KnowledgeDriftCode
  citations:{
    threads:{threadId:string;title:string;citedVersions:number[];stale:boolean}[]
    threadCount:number
    approvalCertificates:{threadId:string;title:string;digest:string;reviewVersion:number
      approvedAt?:string|null;approvedByName?:string|null;sourceVersions?:number[]}[]
    certificateCount:number
    legacyCertificateCount?:number
  }
  alreadyStale:number;willBecomeStale:number
}
export type KnowledgeImpact = {
  brandId:string;brandName?:string|null;knowledgeId:string;title:string
  status:string;version:number;sourceBrandId?:string|null;sourceBrandName?:string|null
  sourceKnowledgeVersion?:number|null
  citations:{
    threads:{threadId:string;title:string;citedVersions:number[];stale:boolean}[]
    threadCount:number
    approvalCertificates:{threadId:string;title:string;digest:string;reviewVersion:number
      approvedAt?:string|null;approvedByName?:string|null;sourceVersions?:number[]}[]
    certificateCount:number
    legacyCertificateCount?:number
  }
  opportunities:{dealId:string;dealName?:string|null;stage:string|null}[]
  reuseCopies:{brandId:string;brandName?:string|null;knowledgeId:string;title?:string|null
    status:string;version:number;language?:string|null;sourceKnowledgeVersion?:number|null;drift?:KnowledgeDriftCode
    citationCount?:number;certificateCount?:number}[]
  downstream?:{
    brandCount:number;copyCount:number;threadCount:number;certificateCount:number
    legacyCertificateCount:number;copies:KnowledgeDownstreamCopy[]
  }
  alreadyStale:number;willBecomeStale:number
}
export type PilotAdapter = {
  live?:LiveTrial|null
  initial:Archive; canWrite:boolean; role:string
  status:'saved'|'saving'|'offline'|'conflict'
  change:(archive:Archive)=>void
  stamped?:(archive:Archive)=>Archive
  plan:(request:PlanRequest)=>Promise<PilotPlan>
  signOut:()=>void
  checkAccess:()=>Promise<boolean>
  retry:()=>void
  loadDemo:()=>Promise<import('../live/conversation/guided/model').ProjectData[]>
  onboarding:()=>Promise<TenantOnboarding>
  brandKits:{
    exportBrand:(brandId:string,includeKnowledge:boolean)=>Promise<BrandKit>
    importKit:(kit:BrandKit)=>Promise<{revision:number;archive:Archive}>
  }
  mailbox:{
    status:()=>Promise<MailboxStatus>
    start:(threadId?:string)=>Promise<{authUrl:string}>
    sync:(brandId:string)=>Promise<{items:MailboxSyncItem[]}>
    thread:(brandId:string,itemId:string)=>Promise<MailboxThread>
    disconnect:(revokeProject:boolean)=>Promise<{connected:false;revoked:boolean}>
  }
  documents:{
    extractFile:(brandId:string,file:File)=>Promise<BrandDocument>
    extractUrl:(brandId:string,url:string)=>Promise<BrandDocument>
    replaceFile:(brandId:string,documentId:string,file:File)=>Promise<BrandDocument>
    replaceUrl:(brandId:string,documentId:string,url:string)=>Promise<BrandDocument>
    enqueueFile:(brandId:string,file:File,documentId?:string)=>Promise<DocumentJob>
    job:(id:string)=>Promise<DocumentJob>
    search:(brandId:string,query:string,docIds?:string[])=>Promise<DocumentHit[]>
  }
  workspaces:{
    create:(name:string)=>Promise<WorkspaceSummary>
    switch:(workspaceId:string|null)=>Promise<{workspaceId:string|null}>
    members:()=>Promise<WorkspaceMember[]>
    updateMember:(actorId:string,body:{role:'owner'|'editor'|'viewer';active:boolean;version:number})=>Promise<WorkspaceMember>
    transfer:(workspaceId:string,member:WorkspaceMember)=>Promise<{transferred:boolean;newOwnerName:string}>
    invite:(email:string,role:'editor'|'viewer')=>Promise<WorkspaceInvitation>
    invitations:()=>Promise<InvitationListItem[]>
    revokeInvitation:(id:string)=>Promise<{revoked:boolean;id:string}>
    accept:(token:string)=>Promise<{workspaceId:string;role:'editor'|'viewer'}>
    audit:(filters?:AuditFilter)=>Promise<AuditEvent[]>
    jobs:()=>Promise<DocumentJob[]>
    pilotFeedback:()=>Promise<PilotFeedbackItem[]>
    submitPilotFeedback:(body:PilotFeedbackInput)=>Promise<PilotFeedbackItem>
    pilotFeedbackSummary:()=>Promise<PilotFeedbackSummary>
  }
  collaboration:{
    get:(threadId:string)=>Promise<ThreadCollaboration>
    update:(threadId:string,body:{assignedActorId:string|null;reviewState:ThreadCollaboration['reviewState'];version:number;subjectHash:string})=>Promise<ThreadCollaboration>
    handoff:(threadId:string,review:ThreadCollaboration)=>Promise<{id:string;version:number;subject:string;body:string}>
    acknowledgeGuardrails:(threadId:string,body:{version:number;subjectHash:string;ruleVersion:string;
      issueIds:string[];reason:string})=>Promise<ThreadCollaboration>
    outreachPackage:(threadId:string,review:ThreadCollaboration)=>Promise<OutreachPackage>
    dryRunDelivery:(threadId:string,review:ThreadCollaboration)=>Promise<DeliveryDryRun>
    comment:(threadId:string,body:string,subjectHash:string,anchor?:ReviewAnchor,suggestion?:string)=>Promise<ThreadComment>
    resolveComment:(threadId:string,commentId:string,resolved:boolean)=>Promise<ThreadComment>
    notifications:(unreadOnly?:boolean)=>Promise<NotificationItem[]>
    preferences:()=>Promise<NotificationPreferences>
    savePreferences:(prefs:NotificationPreferences)=>Promise<NotificationPreferences>
    markNotificationsRead:(ids?:string[])=>Promise<number>
    reviewQueue:(mine?:boolean)=>Promise<ReviewQueueItem[]>
    reviewDigest:()=>Promise<ReviewDigest>
    reviewMetrics:()=>Promise<ReviewMetrics>
    approvalTrace:(threadId:string)=>Promise<ApprovalTrace>
    opportunityApprovalTrace:(dealId:string)=>Promise<OpportunityApprovalTrace>
  }
  insights:(brandId:string)=>Promise<BrandInsights>
  knowledgeImpact?:(brandId:string,knowledgeId:string)=>Promise<KnowledgeImpact>
}
