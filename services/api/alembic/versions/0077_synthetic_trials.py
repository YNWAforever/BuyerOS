"""Keep synthetic paid-trial proposals and decisions separate from live finance facts."""
from pathlib import Path
from runpy import run_path

from alembic import op
from sqlalchemy import text

revision = '0077_synthetic_trials'
down_revision = '0076_accepted_deals'
branch_labels = depends_on = None
TABLES = ('commercial_synthetic_trial_proposals', 'commercial_synthetic_trial_decisions')


def _fences(head):
    run_path(str(Path(__file__).with_name(f'{down_revision}.py')))['_fences'](head)


def upgrade():
    op.execute('''
    CREATE TABLE commercial_synthetic_trial_proposals (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), project_id uuid NOT NULL,
        plan_id uuid NOT NULL, account_id uuid NOT NULL, opportunity_id uuid NOT NULL,
        opportunity_version integer NOT NULL CHECK(opportunity_version>0), opportunity_name varchar(200) NOT NULL,
        trial_id uuid NOT NULL, receipt_id uuid NOT NULL, receipt_label varchar(100) NOT NULL, paid_on date NOT NULL,
        supersedes_id uuid, action varchar(12) NOT NULL CHECK(action IN ('verify','withdraw')),
        reason varchar(1000) NOT NULL CHECK(length(btrim(reason))>=3), proposed_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(workspace_id,id), UNIQUE(workspace_id,project_id,trial_id,id),
        FOREIGN KEY(workspace_id,project_id,plan_id,account_id)
            REFERENCES commercial_plan_accounts(workspace_id,project_id,plan_id,account_id),
        FOREIGN KEY(workspace_id,project_id,account_id,opportunity_id)
            REFERENCES commercial_opportunities(workspace_id,project_id,account_id,id),
        FOREIGN KEY(workspace_id,project_id,trial_id,supersedes_id)
            REFERENCES commercial_synthetic_trial_proposals(workspace_id,project_id,trial_id,id),
        CHECK(action <> 'withdraw' OR supersedes_id IS NOT NULL));
    CREATE INDEX ix_synth_trials_plan ON commercial_synthetic_trial_proposals(workspace_id,project_id,plan_id,created_at DESC,id);
    CREATE INDEX ix_synth_trials_plan_account ON commercial_synthetic_trial_proposals(workspace_id,project_id,plan_id,account_id);
    CREATE INDEX ix_synth_trials_opportunity ON commercial_synthetic_trial_proposals(workspace_id,project_id,account_id,opportunity_id);
    CREATE INDEX ix_synth_trials_supersedes ON commercial_synthetic_trial_proposals(workspace_id,supersedes_id);
    CREATE INDEX ix_synth_trials_author ON commercial_synthetic_trial_proposals(proposed_by);
    CREATE TABLE commercial_synthetic_trial_decisions (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), proposal_id uuid NOT NULL,
        approved boolean NOT NULL, reviewed_by uuid NOT NULL REFERENCES users(id),
        reason varchar(1000) NOT NULL CHECK(length(btrim(reason))>=3),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(workspace_id,proposal_id),
        FOREIGN KEY(workspace_id,proposal_id) REFERENCES commercial_synthetic_trial_proposals(workspace_id,id));
    CREATE INDEX ix_synth_trials_reviewer ON commercial_synthetic_trial_decisions(reviewed_by);
    ''')
    for table in TABLES:
        op.execute(f'ALTER TABLE {table} ENABLE ROW LEVEL SECURITY')
        op.execute(f'ALTER TABLE {table} FORCE ROW LEVEL SECURITY')
        op.execute(f"CREATE POLICY tenant_isolation ON {table} "
                   "USING (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid) "
                   "WITH CHECK (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid)")
        op.execute(f'REVOKE ALL ON {table} FROM PUBLIC,buyeros_api,buyeros_worker')
        op.execute(f'GRANT SELECT,INSERT ON {table} TO buyeros_api')
    _fences(revision)


def downgrade():
    op.execute('LOCK TABLE commercial_synthetic_trial_proposals, commercial_synthetic_trial_decisions IN ACCESS EXCLUSIVE MODE')
    op.execute('ALTER TABLE commercial_synthetic_trial_proposals NO FORCE ROW LEVEL SECURITY')
    if op.get_bind().execute(text('SELECT EXISTS(SELECT 1 FROM commercial_synthetic_trial_proposals)')).scalar_one():
        raise RuntimeError('Preserve synthetic trial review history before downgrade')
    for table in reversed(TABLES):
        op.execute(f'DROP TABLE {table}')
    _fences(down_revision)
