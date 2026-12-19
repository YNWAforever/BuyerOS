"""Private pilot state. No arbitrary business records or provider payloads are accepted."""
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Key = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,126}$")]
Short = Annotated[str, StringConstraints(max_length=240)]
Body = Annotated[str, StringConstraints(max_length=8000)]
Glossary = Annotated[str, StringConstraints(max_length=4000)]
Lang = Literal["zh", "en"]
Channel = Literal["w", "f", "r"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


PlaybookStage = Literal["identified", "contacted", "interested", "discovery", "meeting", "sample",
                        "evaluation", "proposal", "quotation", "negotiation", "won", "lost"]
PlaybookBase = Literal["wholesale", "services", "partnership", "agency", "saas"]
Gap = Literal["needs", "scope", "format", "feedback", "volume", "approver", "timing",
              "budget", "decision", "terms"]


class PlaybookCopy(Strict):
    en: Short
    zh: Short


class PlaybookStageCopy(Strict):
    stage: PlaybookStage
    goal: PlaybookCopy
    question: PlaybookCopy


class PlaybookCadenceStep(Strict):
    step: int = Field(ge=1, le=4)
    afterDays: int = Field(ge=0, le=30)
    channel: Literal["email"]
    goal: PlaybookCopy
    question: PlaybookCopy
    stageCopy: list[PlaybookStageCopy] = Field(default_factory=list, max_length=4)


class PlaybookMessageTemplate(Strict):
    subject: PlaybookCopy
    opening: PlaybookCopy


class PlaybookTemplates(Strict):
    followup: PlaybookMessageTemplate
    objection: PlaybookMessageTemplate


class PlaybookConfig(Strict):
    base: PlaybookBase
    name: Short
    version: int = Field(ge=1, le=100)
    visibleStages: list[PlaybookStage] = Field(min_length=2, max_length=12)
    stageLabels: dict[str, PlaybookCopy] = Field(default_factory=dict, max_length=12)
    stageGaps: dict[str, list[Gap]] = Field(default_factory=dict, max_length=12)
    gapQuestions: dict[str, PlaybookCopy] = Field(default_factory=dict, max_length=10)
    gapActions: dict[str, PlaybookCopy] = Field(default_factory=dict, max_length=10)
    cadence: list[PlaybookCadenceStep] = Field(min_length=4, max_length=4)
    cadenceStops: list[PlaybookStage] = Field(default_factory=list, max_length=8)
    templates: PlaybookTemplates | None = None
    summary: Short
    publishedBy: Key
    publishedAt: Short


class PlaybookProposal(Strict):
    id: Key
    baseVersion: int | None = Field(default=None, ge=1)
    config: PlaybookConfig
    authorId: Key
    authorName: Short | None = None
    createdAt: Short
    note: Short | None = None


class PlaybookTemplate(Strict):
    id: Key
    name: Short
    summary: Short
    base: PlaybookBase
    visibleStages: list[PlaybookStage] = Field(min_length=2, max_length=12)
    stageLabels: dict[str, PlaybookCopy] = Field(default_factory=dict, max_length=12)
    stageGaps: dict[str, list[Gap]] = Field(default_factory=dict, max_length=12)
    gapQuestions: dict[str, PlaybookCopy] = Field(default_factory=dict, max_length=10)
    gapActions: dict[str, PlaybookCopy] = Field(default_factory=dict, max_length=10)
    cadence: list[PlaybookCadenceStep] = Field(min_length=4, max_length=4)
    cadenceStops: list[PlaybookStage] = Field(default_factory=list, max_length=8)
    templates: PlaybookTemplates | None = None
    createdBy: Key
    createdAt: Short


class Brand(Strict):
    id: Key
    name: Short
    project: Short
    market: Short
    product: Short
    positioning: Body
    tone: Body
    criteria: Body
    exclusions: Body
    packaging: Short | None = None
    terminology: Short | None = None
    glossary: Glossary | None = None
    playbook: PlaybookBase | None = None
    playbookConfig: PlaybookConfig | None = None
    signature: Short | None = None
    defaultLanguage: Lang | None = None
    bannedPhrases: Annotated[str, StringConstraints(max_length=1200)] | None = None
    approvedClaims: Annotated[str, StringConstraints(max_length=2000)] | None = None
    approvalPolicy: Literal["author_allowed", "separate_reviewer"] | None = None
    requireSecondApproval: bool | None = None
    aiModel: Short | None = None
    aiBudgetUsd: int | None = Field(default=None, ge=0, le=100000)
    needsFirst: bool | None = None


class Preference(Strict):
    id: Key
    text: Short
    date: Short
    channel: Channel | None = None
    scope: Literal["brand", "workspace"] | None = None


class Brief(Strict):
    product: Short
    market: Short
    count: int = Field(ge=1, le=1000)
    channel: Channel | None = None
    email: bool
    language: Lang
    revision: int = Field(ge=1)
    concise: bool | None = None


class GeneratedText(Strict):
    subject: Annotated[str,StringConstraints(max_length=500)]
    body: Body


class Draft(Strict):
    generated: GeneratedText | None = None
    translationOf: Key | None = None
    translationBase: GeneratedText | None = None
    id: Key
    buyerId: Key
    brandId: Key
    brandName: Short
    subject: Annotated[str, StringConstraints(max_length=500)]
    body: Body
    kind: Literal["intro", "objection", "followup"] = "intro"
    version: int = Field(ge=0)
    brief: Brief
    date: Short
    needsReview: bool = False
    confirmedHash: Short | None = None
    buyerVersion: int | None = None
    sourceVersion: int | None = None
    threadId: Key | None = None


class DocumentCitation(Strict):
    docId: Key
    docName: Short
    sourceType: Literal["pdf", "docx", "md", "txt", "url"]
    docVersion: int = Field(default=1, ge=1)
    url: Annotated[str, StringConstraints(max_length=600)] | None = None
    chunkId: Key
    heading: Short | None = None
    excerpt: Annotated[str, StringConstraints(min_length=1, max_length=1800)]
    contextBefore: Annotated[str, StringConstraints(max_length=1200)] | None = None
    contextAfter: Annotated[str, StringConstraints(max_length=1200)] | None = None
    evidenceOnly: bool | None = None
    instructionLike: bool | None = None
    instructionSignals: list[Short] | None = Field(default=None, max_length=8)


class BuyerBriefMarker(Strict):
    mode: Literal["status", "why", "missing", "history", "next", "prep", "ready", "nudge"]
    version: int | None = Field(default=None, ge=1)
    closed: bool | None = None


class Message(Strict):
    by: Literal["user", "assistant"]
    text: Body
    citation: bool | None = None
    citations: list[DocumentCitation] = Field(default_factory=list, max_length=3)
    buyerId: Key | None = None
    buyerBrief: BuyerBriefMarker | None = None


Action = Literal["document","research","compare","draft","meeting","objection","followup","report","clarify"]


class Step(Strict):
    id: Key
    skill: Short
    action: Action
    status: Literal["ready","choice","blocked","done","paused","cancelled","superseded"]
    requires: list[Key] = Field(max_length=12)
    reason: Short | None = None


class GroundedAnswer(Strict):
    title: Body
    detail: Body
    supported: bool
    citation: DocumentCitation | None = None
    citations: list[DocumentCitation] | None = Field(default=None, max_length=3)
    conflict: bool | None = None


class EmailResult(Strict):
    buyerId: Key
    translationOf: Key | None = None
    translationBase: GeneratedText | None = None
    kind: Literal["intro","objection","followup"]
    subject: Annotated[str, StringConstraints(max_length=500)]
    body: Body


Topic = Literal["small", "packaging", "samples", "tasting", "price", "distribution",
                "scope", "outcome", "budget"]


class MeetingReview(Strict):
    kind: Literal["capture", "recall", "choose", "policy"]
    topics: list[Topic] = Field(max_length=6)
    timing: Short
    draft: bool
    allowMemory: bool


class BuyerNote(Strict):
    brandId: Key
    buyerId: Key
    buyerVersion: int = Field(ge=1)
    topics: list[Topic] = Field(max_length=6)
    detail: Annotated[str, StringConstraints(max_length=4000)]
    action: Short
    timing: Short
    date: Short
    done: bool


DealStage = Literal["identified", "contacted", "interested", "discovery", "meeting", "sample",
                    "evaluation", "proposal", "quotation", "negotiation", "won", "lost"]
DealName = Annotated[str, StringConstraints(min_length=1, max_length=100, pattern=r"^[^\r\n]+$")]


class DealEvent(Strict):
    id: Key
    date: Short


class DealUpdate(DealEvent):
    kind: Literal["update"]
    stage: DealStage
    note: Annotated[str, StringConstraints(min_length=1, max_length=2000)]
    requirements: Annotated[str, StringConstraints(max_length=1500)]
    questions: Annotated[str, StringConstraints(max_length=1000)]
    action: Short
    timing: Short
    gaps: list[Gap] = Field(max_length=7)
    topics: list[Topic] = Field(max_length=6)


class DealDraft(DealEvent):
    kind: Literal["draft"]
    subject: Annotated[str, StringConstraints(min_length=1,max_length=500)]
    body: Annotated[str, StringConstraints(min_length=1,max_length=8000)]
    language: Lang


class DealUndo(DealEvent):
    kind: Literal["undo"]
    target: Key


class Opportunity(Strict):
    id: Key
    buyerId: Key
    brandId: Key
    buyerVersion: int = Field(ge=1)
    ownerId: Key | None = None
    playbookVersion: int | None = Field(default=None, ge=1)
    name: DealName
    events: list[Annotated[DealUpdate | DealDraft | DealUndo, Field(discriminator="kind")]] = Field(min_length=1,max_length=500)


OutcomeReason = Literal["budget", "timing", "fit", "scope", "price", "competitor", "approval", "other"]


class FollowupRecord(Strict):
    id: Key
    dealId: Key
    eventId: Key
    playbookBase: PlaybookBase | None = None
    dueDate: Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}$")]
    status: Literal["open", "done"]
    date: Short
    channel: Literal["email", "whatsapp", "call"] | None = None
    result: Literal["sent", "no_response", "replied", "sample_requested",
                    "quotation_requested", "won", "lost"] | None = None
    stage: PlaybookStage | None = None
    touch: int | None = Field(default=None, ge=1, le=4)
    outcomeReason: OutcomeReason | None = None
    simulation: bool | None = None
    threadId: Key | None = None
    draftId: Key | None = None
    draftVersion: int | None = Field(default=None, ge=0)
    subject: Annotated[str, StringConstraints(max_length=500)] | None = None
    body: Body | None = None
    approvalDigest: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")] | None = None
    packageDigest: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")] | None = None
    recipientEmail: Annotated[str, StringConstraints(
        min_length=3, max_length=320, pattern=r"^[^@\s]{1,128}@[^@\s]{1,190}$")] | None = None
    replyToOutreachId: Key | None = None


class BuyerContact(Strict):
    buyerId: Key
    buyerVersion: int = Field(ge=1)
    email: Annotated[str, StringConstraints(
        min_length=3, max_length=320, pattern=r"^[^@\s]{1,128}@[^@\s]{1,190}$")]
    date: Short


class MailboxItem(Strict):
    id: Key
    threadId: Key
    messageId: Key | None = None
    sender: Annotated[str, StringConstraints(
        min_length=3, max_length=320, pattern=r"^[^@\s]{1,128}@[^@\s]{1,190}$")]
    senderName: Short
    subject: Annotated[str, StringConstraints(max_length=500)]
    receivedAt: Short
    buyerId: Key | None = None
    state: Literal["review", "dismissed", "recorded"]
    outreachId: Key | None = None


class CadenceEvent(Strict):
    id: Key
    dealId: Key
    touch: int | None = Field(default=None, ge=1, le=4)
    action: Literal["pause", "resume", "skip"]
    reason: Short
    date: Short


class DocumentChunk(Strict):
    id: Key
    heading: Short | None = None
    text: Annotated[str, StringConstraints(min_length=1, max_length=1800)]


KnowledgeRole = Literal["general", "profile", "offer", "proof", "objection", "template"]


class BrandDocument(Strict):
    id: Key
    name: Short
    kind: Literal["file", "url"]
    sourceType: Literal["pdf", "docx", "md", "txt", "url"]
    url: Annotated[str, StringConstraints(max_length=600)] | None = None
    role: KnowledgeRole | None = None
    owner: Short | None = None
    reviewBy: Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}$")] | None = None
    date: Short
    version: int = Field(ge=1)
    characters: int = Field(ge=1, le=80000)
    chunks: list[DocumentChunk] = Field(min_length=1, max_length=60)


class KnowledgeSourceOrigin(Strict):
    sourceBrandId: Key
    sourceBrandName: Short
    sourceKnowledgeId: Key
    sourceKnowledgeVersion: int = Field(ge=1)
    importedAt: Short
    targetVersion: int = Field(ge=1)
    replacedAt: Short
    approvedBy: Key | None = None
    approvedAt: Short | None = None


class KnowledgeEntry(Strict):
    id: Key
    role: KnowledgeRole
    language: Lang | None = None
    variantGroupId: Key | None = None
    variantGroupVersion: int | None = Field(default=None, ge=1)
    title: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    body: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    owner: Short | None = None
    reviewBy: Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}$")] | None = None
    sensitive: bool = False
    status: Literal["draft", "in_review", "approved", "expired"]
    version: int = Field(ge=1)
    authorId: Key
    approvedBy: Key | None = None
    approvedAt: Short | None = None
    suggestedFrom: Key | None = None
    sourceBrandId: Key | None = None
    sourceBrandName: Short | None = None
    sourceKnowledgeId: Key | None = None
    sourceKnowledgeVersion: int | None = Field(default=None, ge=1)
    importedAt: Short | None = None
    sourceHistory: list[KnowledgeSourceOrigin] | None = Field(default=None, max_length=50)
    retiredAt: Short | None = None
    retiredBy: Key | None = None
    supersededByKnowledgeId: Key | None = None


ReviewDecisionKind = Literal["document", "knowledge", "source_change", "claim_conflict",
                            "numeric_conflict", "suggestion", "learning"]
ReviewDecisionAction = Literal["assigned", "resolved", "rejected", "reopened", "renewed",
                               "approved", "edited", "retired"]


class LearningEvidence(Strict):
    source: Literal["unsupported_answer", "language_unavailable", "buyer_reply_signal", "outcome_stage"]
    topic: Literal[
        "identified", "contacted", "interested", "discovery", "meeting", "sample", "evaluation",
        "proposal", "quotation", "negotiation", "won", "lost", "general", "profile", "offer",
        "proof", "objection", "template", "pricing", "expensive", "moq", "oversize", "negative",
        "samples", "positive", "sizes", "scope", "timeline", "budget", "interest",
    ]
    count: int = Field(ge=2)
    base: PlaybookBase
    role: KnowledgeRole | None = None
    language: Lang | None = None
    currentAnswers: int | None = Field(default=None, ge=0)
    sourceId: Key | None = None
    sourceVersion: int | None = Field(default=None, ge=1)
    playbookVersion: int | None = Field(default=None, ge=1)
    gap: Gap | None = None
    responses: int | None = Field(default=None, ge=0)
    opportunities: int | None = Field(default=None, ge=1)


class ReviewDecision(Strict):
    id: Key
    itemKey: Key
    targetId: Key | None = None
    targetVersion: int | None = Field(default=None, ge=1)
    kind: ReviewDecisionKind
    action: ReviewDecisionAction
    assignedActorId: Key | None = None
    reason: Short | None = None
    date: Short
    actorId: Key
    learningEvidence: LearningEvidence | None = None


class OpportunityReview(Strict):
    evidence: Annotated[str, StringConstraints(max_length=2000)] | None = None
    intent: Literal["open","new","update","advice","draft","choose"]
    dealId: Key | None = None
    lastEventId: Key | None = None
    title: Short | None = None
    stage: DealStage | None = None
    priority: Gap | None = None
    topics: list[Topic] = Field(max_length=6)
    timing: Short


ReplySignal = Literal["positive", "negative", "oversize", "sizes", "pricing", "expensive", "moq", "samples",
                      "interest", "scope", "timeline", "budget", "proposal", "meeting"]


class ReplyLink(Strict):
    lane: Literal["product","pack","engagement"] | None = None
    dealId: Key
    lastEventId: Key


class ReplyApproval(Strict):
    sourceId: Key
    buyerId: Key
    signals: list[ReplySignal] = Field(max_length=8)
    outbound: bool = False
    links: list[ReplyLink] = Field(max_length=2)
    language: Lang
    tone: Literal["warm", "direct", "formal"]
    concise: bool
    preferences: bool
    strategy: Literal["direct", "followup", "short"] | None = None


class ReplyReview(Strict):
    sourceId: Key
    signals: list[ReplySignal] = Field(max_length=8)
    sizes: list[Short] = Field(max_length=8)
    evidence: dict[ReplySignal, Short]
    productId: Key | None = None
    packId: Key | None = None
    engagementId: Key | None = None
    unresolved: bool = False
    hold: Literal["optout","conflict","empty"] | None = None
    approval: ReplyApproval | None = None
    draft: GeneratedText | None = None
    blocked: bool = False


class AssistantOutput(Strict):
    reply: ReplyReview | None = None
    opportunity: OpportunityReview | None = None
    review: MeetingReview | None = None
    mode: Literal["rules","simulation","fallback","live"]
    view: Literal["choose","shortlist","document","draft","meeting","report","unavailable",
                  "clarify","profile","recipient","gap","list","blocked"]
    order: list[Key] = Field(max_length=1000)
    buyerId: Key | None = None
    steps: list[Step] = Field(max_length=12)
    groups: list[list[Key]] = Field(max_length=12)
    emailState: Literal["waiting","ready","paused","cancelled","none"]
    emailBuyerId: Key | None = None
    questions: list[Short] = Field(max_length=3)
    emails: list[EmailResult] = Field(max_length=12)
    meetingLanguage: Lang
    gentle: bool
    rememberShort: bool
    batch: bool
    resume: bool
    clarification: Short | None = None
    document: GroundedAnswer | None = None
    citations: list[Literal["document","buyer"]]
    sourceVersion: int | None = None
    versions: dict[Key,int]
    blockedBy: Literal["access","eligibility","stale","source","language","writing"] | None = None
    remaining: list[Key] = Field(default_factory=list)
    invalidated: list[Key] = Field(default_factory=list)


class Plan(Strict):
    id: Key
    brief: Brief
    steps: list[Step] = Field(max_length=12)
    decision: Short
    buyerId: Key | None = None
    assistant: AssistantOutput | None = None


class Discussion(Strict):
    lastDealEvent: Key | None = None
    meeting: BuyerNote | None = None
    previousMeetings: list[BuyerNote] = Field(default_factory=list,max_length=500)
    id: Key
    title: Short
    compose: Body
    log: list[Message]
    stage: Literal["home","choose","shortlist","document","draft","meeting","report","unavailable",
                   "clarify","profile","recipient","gap","list","blocked"]
    brief: Brief
    previous: list[Brief]
    selected: list[Key]
    sourceIds: list[Key] = Field(default_factory=list,max_length=20)
    working: Draft | None = None
    pending: dict[Key,Draft] | None = None
    source: bool
    proposal: Preference | None = None
    objection: bool | None = None
    activeId: Key | None = None
    lastSearch: bool | None = None
    chains: bool | None = None
    intention: Literal["meeting","email","followup"] | None = None
    plan: Plan | None = None
    requestedBuyer: Key | None = None
    awaitingSource: bool | None = None
    citationVersion: int | None = None
    blockedBy: Literal["access","eligibility","source","stale","language","writing"] | None = None
    changes: list[Short] | None = None


class SavedList(Strict):
    threadId: Key
    ids: list[Key]
    brief: Brief


class Text(Strict):
    en: Body
    zh: Body


class Manual(Strict):
    id: Key
    name: Short
    channel: Channel
    region: Text
    signal: Text
    question: Text
    date: Short
    eligibility: Literal["pending", "accepted"] = "pending"
    version: int | None = Field(default=None, ge=1)
    sample: bool = False


class ProposalBrief(Strict):
    id: Key
    brandId: Key
    buyerId: Key
    buyerVersion: int = Field(ge=1)
    dealId: Key | None = None
    title: Short
    summary: Annotated[str, StringConstraints(min_length=1, max_length=2000)]
    scope: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    assumptions: Annotated[str, StringConstraints(min_length=1, max_length=3000)]
    openQuestions: Annotated[str, StringConstraints(min_length=1, max_length=3000)]
    nextStep: Short
    approvedReferences: Annotated[str, StringConstraints(max_length=3000)] = ""
    createdBy: Key
    date: Short
    version: int = Field(ge=1)


class Room(Strict):
    documents: list[BrandDocument] = Field(default_factory=list,max_length=20)
    knowledgeEntries: list[KnowledgeEntry] = Field(default_factory=list,max_length=500)
    opportunities: list[Opportunity] = Field(default_factory=list,max_length=500)
    followups: list[FollowupRecord] = Field(default_factory=list,max_length=2000)
    cadenceEvents: list[CadenceEvent] = Field(default_factory=list,max_length=5000)
    reviewDecisions: list[ReviewDecision] | None = Field(default=None, max_length=2000)
    playbookHistory: list[PlaybookConfig] | None = Field(default=None, max_length=20)
    playbookProposal: PlaybookProposal | None = None
    buyerContacts: list[BuyerContact] = Field(default_factory=list,max_length=500)
    mailboxItems: list[MailboxItem] = Field(default_factory=list,max_length=500)
    buyerNotes: list[BuyerNote] = Field(default_factory=list,max_length=500)
    proposalBriefs: list[ProposalBrief] | None = Field(default=None, max_length=200)
    versionFloor: dict[Key,int] | None = None
    brand: Brand
    enabled: bool
    memories: list[Preference] = Field(max_length=3)
    threads: list[Discussion]
    manual: list[Manual]
    drafts: list[Draft]
    saved: list[SavedList]
    active: Key | None = None
    fresh: Discussion | None = None


class ArchiveOnboarding(Strict):
    mode: Literal["clean", "demo"] | None = None
    profileConfirmed: bool = False
    demoOpen: bool = False
    sampleReplyDone: bool = False


class Archive(Strict):
    version: Literal[1]
    current: Key
    rooms: list[Room] = Field(min_length=1,max_length=40)
    lang: Lang
    personal: list[Preference] = Field(default_factory=list,max_length=2)
    onboarding: ArchiveOnboarding | None = None
    playbookLibrary: list[PlaybookTemplate] | None = Field(default=None, max_length=50)
