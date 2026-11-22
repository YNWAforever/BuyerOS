"""Local commercial identity and work, separate from qualification history."""
import uuid
from datetime import date, datetime

from sqlalchemy import BigInteger, CheckConstraint, Date, DateTime, ForeignKeyConstraint, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, TenantMixin


class CommercialAccount(Base, TenantMixin):
    __tablename__ = 'commercial_accounts'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'company_id'),
        UniqueConstraint('workspace_id', 'id', 'company_id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'company_id'], ['companies.workspace_id', 'companies.id']),
    )
    company_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)


class CommercialProspectLink(Base, TenantMixin):
    __tablename__ = 'commercial_prospect_links'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'project_id', 'buyer_id'),
        UniqueConstraint('workspace_id', 'project_id', 'account_id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'buyer_id', 'company_id'],
                             ['project_buyers.workspace_id', 'project_buyers.project_id', 'project_buyers.id',
                              'project_buyers.company_id']),
        ForeignKeyConstraint(['workspace_id', 'account_id', 'company_id'],
                             ['commercial_accounts.workspace_id', 'commercial_accounts.id',
                              'commercial_accounts.company_id']),
        ForeignKeyConstraint(['workspace_id', 'reviewer_membership_id'], ['memberships.workspace_id', 'memberships.id']),
        CheckConstraint('buyer_version>0', name='positive_buyer_version'),
        CheckConstraint('length(btrim(reason))>=3', name='review_reason'),
        Index('ix_commercial_links_account', 'workspace_id', 'account_id', 'company_id'),
        Index('ix_commercial_links_reviewer', 'workspace_id', 'reviewer_membership_id'),
    )
    project_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    buyer_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    company_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    account_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    buyer_version: Mapped[int] = mapped_column(Integer, nullable=False)
    reviewer_membership_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    reason: Mapped[str] = mapped_column(String(1000), nullable=False)


class CommercialOpportunity(Base, TenantMixin):
    __tablename__ = 'commercial_opportunities'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'project_id', 'account_id', 'id', name='uq_opportunity_project_account_id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'account_id'],
                             ['commercial_prospect_links.workspace_id', 'commercial_prospect_links.project_id',
                              'commercial_prospect_links.account_id']),
        ForeignKeyConstraint(['workspace_id', 'owner_membership_id'], ['memberships.workspace_id', 'memberships.id']),
        CheckConstraint("stage IN ('discovery','qualified','proposal','negotiation','won','lost')", name='stage'),
        CheckConstraint("currency ~ '^[A-Z]{3}$'", name='currency'),
        CheckConstraint('length(btrim(name))>=1', name='name'),
        CheckConstraint('length(btrim(offer))>=1', name='offer'),
        CheckConstraint('version>0', name='version'),
        Index('ix_commercial_opportunities_account', 'workspace_id', 'project_id', 'account_id', 'created_at', 'id'),
        Index('ix_commercial_opportunities_owner', 'workspace_id', 'owner_membership_id'),
    )
    project_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    account_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    owner_membership_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    offer: Mapped[str] = mapped_column(String(400), nullable=False)
    stage: Mapped[str] = mapped_column(String(16), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    next_action: Mapped[str] = mapped_column(String(500), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, server_default='1')


class CommercialMarketPlan(Base, TenantMixin):
    __tablename__ = 'commercial_market_plans'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'project_id', 'id', name='uq_market_plans_project_id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id'], ['projects.workspace_id', 'projects.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'profile_id'],
                             ['icp_versions.workspace_id', 'icp_versions.project_id', 'icp_versions.id']),
        ForeignKeyConstraint(['workspace_id', 'owner_membership_id'], ['memberships.workspace_id', 'memberships.id']),
        Index('ix_market_plans_profile', 'workspace_id', 'project_id', 'profile_id'),
        Index('ix_market_plans_owner', 'workspace_id', 'owner_membership_id'),
    )
    project_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    market: Mapped[str] = mapped_column(String(2), nullable=False)
    profile_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    profile_number: Mapped[int] = mapped_column(BigInteger, nullable=False)
    profile_hash: Mapped[str] = mapped_column(String(80), nullable=False)
    offer_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    offer_snapshot: Mapped[str] = mapped_column(Text, nullable=False)
    owner_membership_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    segment: Mapped[str] = mapped_column(String(400), nullable=False)
    route_to_market: Mapped[str] = mapped_column(String(24), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    price_assumptions: Mapped[str] = mapped_column(String(2000), nullable=False)
    decision_notes: Mapped[str] = mapped_column(String(2000), nullable=False)
    target_measure: Mapped[str] = mapped_column(String(20), nullable=False)
    target_count: Mapped[int] = mapped_column(Integer, nullable=False)
    next_review_on: Mapped[date] = mapped_column(Date, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, server_default='1')


class CommercialPlanAccount(Base, TenantMixin):
    __tablename__ = 'commercial_plan_accounts'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'project_id', 'plan_id', 'account_id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'plan_id'],
                             ['commercial_market_plans.workspace_id', 'commercial_market_plans.project_id', 'commercial_market_plans.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'account_id'],
                             ['commercial_prospect_links.workspace_id', 'commercial_prospect_links.project_id',
                              'commercial_prospect_links.account_id']),
        CheckConstraint('version>0', name='version'),
        Index('ix_plan_accounts_account', 'workspace_id', 'project_id', 'account_id'),
    )
    project_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    plan_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    account_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    active: Mapped[bool] = mapped_column(nullable=False, server_default='true')
    version: Mapped[int] = mapped_column(Integer, nullable=False, server_default='1')


class CommercialDealProposal(Base, TenantMixin):
    __tablename__ = 'commercial_deal_proposals'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'id'),
        UniqueConstraint('workspace_id', 'project_id', 'account_id', 'opportunity_id', 'id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'plan_id', 'account_id'], [
            'commercial_plan_accounts.workspace_id', 'commercial_plan_accounts.project_id',
            'commercial_plan_accounts.plan_id', 'commercial_plan_accounts.account_id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'account_id', 'opportunity_id'], [
            'commercial_opportunities.workspace_id', 'commercial_opportunities.project_id',
            'commercial_opportunities.account_id', 'commercial_opportunities.id']),
        ForeignKeyConstraint(['workspace_id', 'project_id', 'account_id', 'opportunity_id', 'supersedes_id'], [
            'commercial_deal_proposals.workspace_id', 'commercial_deal_proposals.project_id',
            'commercial_deal_proposals.account_id', 'commercial_deal_proposals.opportunity_id', 'commercial_deal_proposals.id']),
        ForeignKeyConstraint(['proposed_by'], ['users.id']),
    )
    project_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    plan_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    account_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    opportunity_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    opportunity_version: Mapped[int] = mapped_column(Integer, nullable=False)
    opportunity_name: Mapped[str] = mapped_column(String(200), nullable=False)
    supersedes_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    action: Mapped[str] = mapped_column(String(12), nullable=False)
    accepting_person: Mapped[str] = mapped_column(String(200), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    source_reference: Mapped[str] = mapped_column(String(1000), nullable=False)
    reason: Mapped[str] = mapped_column(String(1000), nullable=False)
    proposed_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)


class CommercialDealDecision(Base, TenantMixin):
    __tablename__ = 'commercial_deal_decisions'
    __table_args__ = (
        UniqueConstraint('workspace_id', 'proposal_id'),
        ForeignKeyConstraint(['workspace_id'], ['workspaces.id']),
        ForeignKeyConstraint(['workspace_id', 'proposal_id'],
                             ['commercial_deal_proposals.workspace_id', 'commercial_deal_proposals.id']),
        ForeignKeyConstraint(['reviewed_by'], ['users.id']),
    )
    proposal_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    approved: Mapped[bool] = mapped_column(nullable=False)
    reviewed_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    reason: Mapped[str] = mapped_column(String(1000), nullable=False)
