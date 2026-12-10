"""Contracts for the workspace admin’s staged business-unit configuration."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000, pattern=r'^[^\x00]*$')]
NewVersion = Annotated[int, Field(strict=True, ge=0, lt=2_147_483_647)]
ExistingVersion = Annotated[int, Field(strict=True, ge=1, le=2_147_483_647)]


class BusinessUnitCreate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r'^[^\x00]*$')]
    reason: Reason


class BusinessUnitView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    created_at: datetime


class BusinessUnitPage(BaseModel):
    items: list[BusinessUnitView]
    offset: int
    limit: int
    total: int
    mode: Literal['planned']


class PlannedGrantInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    expected_version: NewVersion
    membership_version: ExistingVersion
    active: bool = Field(strict=True)
    reason: Reason


class PlannedGrantView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    unit_id: UUID
    membership_id: UUID
    membership_version: int
    version: int
    active: bool
    reviewed_by: UUID
    reason: str
    created_at: datetime


class PlannedGrantPage(BaseModel):
    items: list[PlannedGrantView]
    offset: int
    limit: int
    total: int
    mode: Literal['planned']


class ProjectUnitReviewInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    expected_version: NewVersion
    project_version: ExistingVersion
    unit_id: UUID | None
    reason: Reason


class ProjectUnitReviewView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    project_id: UUID
    project_version: int
    unit_id: UUID | None
    unit_name: str | None = None
    version: int
    reviewed_by: UUID
    reason: str
    created_at: datetime


class ProjectUnitReviewPage(BaseModel):
    project_version: int
    version: int
    items: list[ProjectUnitReviewView]
    offset: int
    limit: int
    total: int
    mode: Literal['planned']
