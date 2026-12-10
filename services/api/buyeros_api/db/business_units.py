"""Workspace unit directory and append-only reviews of planned access."""
from uuid import UUID

from sqlalchemy import ForeignKeyConstraint, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, TenantMixin


class BusinessUnit(Base, TenantMixin):
    __tablename__ = 'business_units'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)


class PlannedUnitGrant(Base, TenantMixin):
    __tablename__ = 'planned_unit_grants'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'unit_id', 'membership_id', 'version'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'unit_id'], ['business_units.workspace_id', 'business_units.id']),
        ForeignKeyConstraint(['workspace_id', 'membership_id'], ['memberships.workspace_id', 'memberships.id']),
        ForeignKeyConstraint(['reviewed_by'], ['users.id']),
    )
    unit_id: Mapped[UUID] = mapped_column(nullable=False)
    membership_id: Mapped[UUID] = mapped_column(nullable=False)
    membership_version: Mapped[int] = mapped_column(Integer, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    active: Mapped[bool] = mapped_column(nullable=False)
    reviewed_by: Mapped[UUID] = mapped_column(nullable=False)
    reason: Mapped[str] = mapped_column(String(1000), nullable=False)


class ProjectUnitReview(Base, TenantMixin):
    __tablename__ = 'project_unit_reviews'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'project_id', 'version'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id'], ['projects.workspace_id', 'projects.id']),
        ForeignKeyConstraint(['workspace_id', 'unit_id'], ['business_units.workspace_id', 'business_units.id']),
        ForeignKeyConstraint(['reviewed_by'], ['users.id']),
    )
    project_id: Mapped[UUID] = mapped_column(nullable=False)
    unit_id: Mapped[UUID | None]
    project_version: Mapped[int] = mapped_column(Integer, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    reviewed_by: Mapped[UUID] = mapped_column(nullable=False)
    reason: Mapped[str] = mapped_column(String(1000), nullable=False)
