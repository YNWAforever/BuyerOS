"""Append-only payment verification history for isolated fixture runs."""
from datetime import date
from uuid import UUID

from sqlalchemy import Date, ForeignKeyConstraint, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, TenantMixin


class SyntheticTrialProposal(Base, TenantMixin):
    __tablename__ = 'commercial_synthetic_trial_proposals'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'project_id', 'trial_id', 'id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'plan_id', 'account_id'], [
            'commercial_plan_accounts.workspace_id', 'commercial_plan_accounts.project_id',
            'commercial_plan_accounts.plan_id', 'commercial_plan_accounts.account_id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'account_id', 'opportunity_id'], [
            'commercial_opportunities.workspace_id', 'commercial_opportunities.project_id',
            'commercial_opportunities.account_id', 'commercial_opportunities.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'trial_id', 'supersedes_id'], [
            'commercial_synthetic_trial_proposals.workspace_id', 'commercial_synthetic_trial_proposals.project_id',
            'commercial_synthetic_trial_proposals.trial_id', 'commercial_synthetic_trial_proposals.id']),
        ForeignKeyConstraint(['proposed_by'], ['users.id']),
    )
    project_id: Mapped[UUID] = mapped_column(nullable=False)
    plan_id: Mapped[UUID] = mapped_column(nullable=False)
    account_id: Mapped[UUID] = mapped_column(nullable=False)
    opportunity_id: Mapped[UUID] = mapped_column(nullable=False)
    opportunity_version: Mapped[int] = mapped_column(Integer, nullable=False)
    opportunity_name: Mapped[str] = mapped_column(String(200), nullable=False)
    trial_id: Mapped[UUID] = mapped_column(nullable=False)
    receipt_id: Mapped[UUID] = mapped_column(nullable=False)
    receipt_label: Mapped[str] = mapped_column(String(100), nullable=False)
    paid_on: Mapped[date] = mapped_column(Date, nullable=False)
    supersedes_id: Mapped[UUID | None]
    action: Mapped[str] = mapped_column(String(12), nullable=False)
    reason: Mapped[str] = mapped_column(String(1000), nullable=False)
    proposed_by: Mapped[UUID] = mapped_column(nullable=False)


class SyntheticTrialDecision(Base, TenantMixin):
    __tablename__ = 'commercial_synthetic_trial_decisions'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'proposal_id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'proposal_id'],
                             ['commercial_synthetic_trial_proposals.workspace_id', 'commercial_synthetic_trial_proposals.id']),
        ForeignKeyConstraint(['reviewed_by'], ['users.id']),
    )
    proposal_id: Mapped[UUID] = mapped_column(nullable=False)
    approved: Mapped[bool] = mapped_column(nullable=False)
    reviewed_by: Mapped[UUID] = mapped_column(nullable=False)
    reason: Mapped[str] = mapped_column(String(1000), nullable=False)
