"""Add project market plans pinned to the exact reviewed commercial offer."""
from pathlib import Path
from runpy import run_path

from alembic import op
from sqlalchemy import text

revision = '0074_market_plans'
down_revision = '0073_commercial_records'
branch_labels = depends_on = None


def _fences(head):
    run_path(str(Path(__file__).with_name(f'{down_revision}.py')))['_fences'](head)


def upgrade():
    op.execute('''
    CREATE TABLE commercial_market_plans (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), project_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        market varchar(2) NOT NULL CHECK(market ~ '^[A-Z]{2}$'),
        profile_id uuid NOT NULL, profile_number bigint NOT NULL CHECK(profile_number>0),
        profile_hash varchar(80) NOT NULL, offer_revision integer NOT NULL CHECK(offer_revision>0),
        offer_snapshot text NOT NULL, owner_membership_id uuid NOT NULL,
        name varchar(200) NOT NULL CHECK(length(btrim(name))>0),
        segment varchar(400) NOT NULL CHECK(length(btrim(segment))>0),
        route_to_market varchar(24) NOT NULL CHECK(route_to_market IN ('direct','distributor','partner','marketplace','other')),
        currency varchar(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
        price_assumptions varchar(2000) NOT NULL, decision_notes varchar(2000) NOT NULL,
        target_measure varchar(20) NOT NULL CHECK(target_measure IN ('accounts_assessed','deals_accepted','paid_trials')),
        target_count integer NOT NULL CHECK(target_count BETWEEN 1 AND 1000000), next_review_on date NOT NULL,
        version integer NOT NULL DEFAULT 1 CHECK(version>0),
        UNIQUE(workspace_id,id),
        FOREIGN KEY(workspace_id,project_id) REFERENCES projects(workspace_id,id),
        FOREIGN KEY(workspace_id,project_id,profile_id) REFERENCES icp_versions(workspace_id,project_id,id),
        FOREIGN KEY(workspace_id,owner_membership_id) REFERENCES memberships(workspace_id,id));
    CREATE INDEX ix_market_plans_project ON commercial_market_plans(workspace_id,project_id,created_at DESC,id);
    CREATE INDEX ix_market_plans_profile ON commercial_market_plans(workspace_id,project_id,profile_id);
    CREATE INDEX ix_market_plans_owner ON commercial_market_plans(workspace_id,owner_membership_id);
    ALTER TABLE commercial_market_plans ENABLE ROW LEVEL SECURITY;
    ALTER TABLE commercial_market_plans FORCE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON commercial_market_plans
        USING (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid)
        WITH CHECK (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid);
    REVOKE ALL ON commercial_market_plans FROM PUBLIC,buyeros_api,buyeros_worker;
    GRANT SELECT,INSERT ON commercial_market_plans TO buyeros_api;
    GRANT UPDATE (owner_membership_id,name,segment,route_to_market,currency,price_assumptions,decision_notes,
                  target_measure,target_count,next_review_on,version,updated_at) ON commercial_market_plans TO buyeros_api;
    ''')
    _fences(revision)


def downgrade():
    op.execute('LOCK TABLE commercial_market_plans IN ACCESS EXCLUSIVE MODE')
    op.execute('ALTER TABLE commercial_market_plans NO FORCE ROW LEVEL SECURITY')
    if op.get_bind().execute(text('SELECT EXISTS(SELECT 1 FROM commercial_market_plans)')).scalar_one():
        raise RuntimeError('Preserve populated market plans before downgrade')
    op.execute('DROP TABLE commercial_market_plans')
    _fences(down_revision)
