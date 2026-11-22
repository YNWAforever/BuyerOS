"""Scope market plan participation to reviewed accounts in the same project."""
from pathlib import Path
from runpy import run_path

from alembic import op
from sqlalchemy import text

revision = '0075_plan_accounts'
down_revision = '0074_market_plans'
branch_labels = depends_on = None


def _fences(head):
    run_path(str(Path(__file__).with_name(f'{down_revision}.py')))['_fences'](head)


def upgrade():
    op.execute('''
    ALTER TABLE commercial_market_plans ADD CONSTRAINT uq_market_plans_project_id UNIQUE(workspace_id,project_id,id);
    CREATE TABLE commercial_plan_accounts (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), project_id uuid NOT NULL,
        plan_id uuid NOT NULL, account_id uuid NOT NULL, active boolean NOT NULL DEFAULT true,
        version integer NOT NULL DEFAULT 1 CHECK(version>0),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(workspace_id,id), UNIQUE(workspace_id,project_id,plan_id,account_id),
        FOREIGN KEY(workspace_id,project_id,plan_id) REFERENCES commercial_market_plans(workspace_id,project_id,id),
        FOREIGN KEY(workspace_id,project_id,account_id) REFERENCES commercial_prospect_links(workspace_id,project_id,account_id)
    );
    CREATE INDEX ix_plan_accounts_account ON commercial_plan_accounts(workspace_id,project_id,account_id);
    ALTER TABLE commercial_plan_accounts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE commercial_plan_accounts FORCE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON commercial_plan_accounts
        USING (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid)
        WITH CHECK (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid);
    REVOKE ALL ON commercial_plan_accounts FROM PUBLIC,buyeros_api,buyeros_worker;
    GRANT SELECT,INSERT ON commercial_plan_accounts TO buyeros_api;
    GRANT UPDATE (active,version,updated_at) ON commercial_plan_accounts TO buyeros_api;
    ''')
    _fences(revision)


def downgrade():
    op.execute('LOCK TABLE commercial_plan_accounts IN ACCESS EXCLUSIVE MODE')
    op.execute('ALTER TABLE commercial_plan_accounts NO FORCE ROW LEVEL SECURITY')
    if op.get_bind().execute(text('SELECT EXISTS(SELECT 1 FROM commercial_plan_accounts)')).scalar_one():
        raise RuntimeError('Preserve market plan participation history before downgrade')
    op.execute('DROP TABLE commercial_plan_accounts')
    op.execute('ALTER TABLE commercial_market_plans DROP CONSTRAINT uq_market_plans_project_id')
    _fences(down_revision)
