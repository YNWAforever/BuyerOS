"""Typed request and response contracts for the first commercial slice."""
from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

TrimmedText = Annotated[str, StringConstraints(strip_whitespace=True)]
OpportunityStage = Literal['discovery', 'qualified', 'proposal', 'negotiation', 'won', 'lost']


class ProspectLinkInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    buyer_id: UUID
    reason: TrimmedText = Field(min_length=3, max_length=1000)


class CommercialAccountView(BaseModel):
    id: UUID
    project_id: UUID
    company_id: UUID
    legal_name: str
    display_name: str
    domain: str | None
    link_id: UUID
    buyer_id: UUID
    buyer_version: int
    reviewed_at: datetime


class CommercialAccountPage(BaseModel):
    items: list[CommercialAccountView]
    offset: int
    limit: int
    total: int


class OpportunityInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: TrimmedText = Field(min_length=1, max_length=200)
    offer: TrimmedText = Field(min_length=1, max_length=400)
    owner_membership_id: UUID
    stage: OpportunityStage
    currency: str = Field(pattern=r'^[A-Z]{3}$')
    next_action: TrimmedText = Field(max_length=500)


class OpportunityView(OpportunityInput):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    project_id: UUID
    account_id: UUID
    version: int
    created_at: datetime
    updated_at: datetime


class OpportunityHandoff(BaseModel):
    opportunity_id: UUID
    opportunity_version: int
    proposal_id: UUID
    plan_id: UUID
    plan_name: str
    accepting_person: str
    occurred_at: datetime


class OpportunityPage(BaseModel):
    items: list[OpportunityView]
    offset: int
    limit: int
    total: int
    accepted_handoffs: list[OpportunityHandoff] = Field(default_factory=list)


class MarketPlanInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: TrimmedText = Field(min_length=1, max_length=200)
    segment: TrimmedText = Field(min_length=1, max_length=400)
    route_to_market: Literal['direct', 'distributor', 'partner', 'marketplace', 'other']
    owner_membership_id: UUID
    currency: str = Field(pattern=r'^[A-Z]{3}$')
    price_assumptions: TrimmedText = Field(max_length=2000)
    decision_notes: TrimmedText = Field(max_length=2000)
    target_measure: Literal['accounts_assessed', 'deals_accepted', 'paid_trials']
    target_count: int = Field(strict=True, ge=1, le=1_000_000)
    next_review_on: date


class MarketPlanCreate(MarketPlanInput):
    market: str = Field(pattern=r'^[A-Z]{2}$')
    profile_id: UUID
    profile_hash: str = Field(pattern=r'^sha256:[0-9a-f]{64}$')
    offer_revision: int = Field(strict=True, ge=1, le=2_147_483_647)


class MarketPlanBasis(BaseModel):
    profile_id: UUID
    profile_number: int
    profile_hash: str
    offer_revision: int
    offer_snapshot: str
    markets: list[str]


class MarketPlanView(MarketPlanCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    project_id: UUID
    profile_number: int
    offer_snapshot: str
    version: int
    created_at: datetime
    updated_at: datetime


class MarketPlanPage(BaseModel):
    items: list[MarketPlanView]
    offset: int
    limit: int
    total: int
    reviewed_basis: MarketPlanBasis | None


class PlanAccountInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    active: bool = Field(strict=True)
    expected_version: int = Field(strict=True, ge=0, le=2_147_483_647, description='Zero when the account has never been linked to this plan.')


class PlanAccountMembership(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    plan_id: UUID
    account_id: UUID
    active: bool
    version: int


class PlanAccountItem(BaseModel):
    account: CommercialAccountView
    version: int = Field(description='Zero when the account has never been linked to this plan.')


class PlanAccountPage(BaseModel):
    items: list[PlanAccountItem]
    offset: int
    limit: int
    total: int


class PlanQualificationItem(BaseModel):
    account: CommercialAccountView
    assessment_id: UUID | None
    verdict: str | None
    assessed_at: datetime | None
    review_id: UUID | None
    review_state: str | None
    reviewed_at: datetime | None


class PlanQualificationPage(BaseModel):
    items: list[PlanQualificationItem]
    offset: int
    limit: int
    total: int
    accounts_assessed: int = Field(description='Participating accounts whose latest assessment for the pinned profile has an accepted or rejected human review.')


class PlanEvidenceItem(BaseModel):
    id: UUID | None
    cited_version: int | None
    status: Literal['available', 'deleted', 'expired', 'access_blocked', 'stale', 'changed', 'unverified']
    relationship: str | None = None
    kind: str | None = None
    excerpt: str | None = None
    source_url: str | None = None
    observed_at: datetime | None = None


class PlanEvidencePage(BaseModel):
    items: list[PlanEvidenceItem]
    offset: int
    limit: int
    total: int


class PlanOutcomeItem(BaseModel):
    id: UUID
    account: CommercialAccountView
    stage: Literal['reply', 'meeting', 'opportunity', 'disqualified']
    source: Literal['manual']
    occurred_at: datetime
    notes: str | None
    provenance_reference: str | None
    actor_display_name: str | None
    supersedes_id: UUID | None


class PlanOutcomePage(BaseModel):
    items: list[PlanOutcomeItem]
    offset: int
    limit: int
    total: int


class DealProposalInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    account_id: UUID
    opportunity_id: UUID
    opportunity_version: int = Field(strict=True, ge=1, le=2_147_483_647)
    action: Literal['accept', 'withdraw']
    supersedes_id: UUID | None = None
    accepting_person: TrimmedText = Field(min_length=1, max_length=200, pattern=r'^[^\x00]*$')
    occurred_at: AwareDatetime
    source_reference: TrimmedText = Field(min_length=3, max_length=1000, pattern=r'^[^\x00]*$')
    reason: TrimmedText = Field(min_length=3, max_length=1000, pattern=r'^[^\x00]*$')


class DealDecisionInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    approved: bool = Field(strict=True)
    reason: TrimmedText = Field(min_length=3, max_length=1000, pattern=r'^[^\x00]*$')


class DealProposalView(DealProposalInput):
    id: UUID
    plan_id: UUID
    opportunity_name: str
    status: Literal['pending', 'accepted', 'withdrawn', 'superseded', 'rejected']
    proposed_at: datetime
    reviewed_at: datetime | None
    review_reason: str | None
    can_review: bool


class DealProposalPage(BaseModel):
    items: list[DealProposalView]
    offset: int
    limit: int
    total: int
    deals_accepted: int


class TrialProposalInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    account_id: UUID
    opportunity_id: UUID
    opportunity_version: int = Field(strict=True, ge=1, le=2_147_483_647)
    receipt_id: UUID
    supersedes_id: UUID | None = None
    action: Literal['verify', 'withdraw']
    reason: TrimmedText = Field(min_length=3, max_length=1000, pattern=r'^[^\x00]*$')


class TrialReceiptView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    trial_id: UUID
    label: str
    paid_on: date


class TrialProposalView(TrialProposalInput):
    id: UUID
    opportunity_name: str
    trial_id: UUID
    receipt_label: str
    paid_on: date
    status: Literal['pending', 'verified', 'withdrawn', 'superseded', 'rejected']
    proposed_at: datetime
    reviewed_at: datetime | None
    review_reason: str | None
    can_review: bool


class TrialProposalPage(BaseModel):
    mode: Literal['synthetic', 'awaiting_source']
    can_propose: bool
    receipts: list[TrialReceiptView]
    items: list[TrialProposalView]
    offset: int
    limit: int
    total: int
    paid_trials: int | None
