"""Typed request and response contracts for the first commercial slice."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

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


class OpportunityPage(BaseModel):
    items: list[OpportunityView]
    offset: int
    limit: int
    total: int
