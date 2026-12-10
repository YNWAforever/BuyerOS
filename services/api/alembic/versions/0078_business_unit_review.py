"""Store proposed business-unit access with a tenant-scoped review history."""
from pathlib import Path
from runpy import run_path

from alembic import op
from sqlalchemy import text

revision = '0078_business_unit_review'
down_revision = '0077_synthetic_trials'
branch_labels = depends_on = None
TABLES = ('business_units', 'planned_unit_grants', 'project_unit_reviews')


def _fences(head):
    run_path(str(Path(__file__).with_name(f'{down_revision}.py')))['_fences'](head)


def upgrade():
    op.execute('''
    CREATE TABLE business_units (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id),
        name varchar(200) NOT NULL CHECK(length(btrim(name))>0),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(workspace_id,id));
    CREATE UNIQUE INDEX ux_business_units_name ON business_units(workspace_id,lower(name));
    CREATE TABLE planned_unit_grants (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), unit_id uuid NOT NULL,
        membership_id uuid NOT NULL, membership_version integer NOT NULL CHECK(membership_version>0),
        version integer NOT NULL CHECK(version>0), active boolean NOT NULL,
        reviewed_by uuid NOT NULL REFERENCES users(id),
        reason varchar(1000) NOT NULL CHECK(length(btrim(reason))>=3),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(workspace_id,id), UNIQUE(workspace_id,unit_id,membership_id,version),
        FOREIGN KEY(workspace_id,unit_id) REFERENCES business_units(workspace_id,id),
        FOREIGN KEY(workspace_id,membership_id) REFERENCES memberships(workspace_id,id));
    CREATE INDEX ix_planned_grants_membership ON planned_unit_grants(workspace_id,membership_id);
    CREATE INDEX ix_planned_grants_reviewer ON planned_unit_grants(reviewed_by);
    CREATE TABLE project_unit_reviews (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), project_id uuid NOT NULL,
        unit_id uuid, project_version integer NOT NULL CHECK(project_version>0), version integer NOT NULL CHECK(version>0),
        reviewed_by uuid NOT NULL REFERENCES users(id),
        reason varchar(1000) NOT NULL CHECK(length(btrim(reason))>=3),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(workspace_id,id), UNIQUE(workspace_id,project_id,version),
        FOREIGN KEY(workspace_id,project_id) REFERENCES projects(workspace_id,id),
        FOREIGN KEY(workspace_id,unit_id) REFERENCES business_units(workspace_id,id));
    CREATE INDEX ix_project_unit_reviews_unit ON project_unit_reviews(workspace_id,unit_id);
    CREATE INDEX ix_project_unit_reviews_reviewer ON project_unit_reviews(reviewed_by);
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
    op.execute('LOCK TABLE business_units, planned_unit_grants, project_unit_reviews IN ACCESS EXCLUSIVE MODE')
    for table in TABLES:
        op.execute(f'ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY')
        if op.get_bind().execute(text(f'SELECT EXISTS(SELECT 1 FROM {table})')).scalar_one():
            raise RuntimeError('Preserve reviewed business-unit configuration before downgrade')
    for table in reversed(TABLES):
        op.execute(f'DROP TABLE {table}')
    _fences(down_revision)
