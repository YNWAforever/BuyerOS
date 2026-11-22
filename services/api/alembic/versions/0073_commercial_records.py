"""Add reviewed prospect links, workspace accounts and project opportunities."""
from pathlib import Path
from runpy import run_path

from alembic import op
from sqlalchemy import text

revision = '0073_commercial_records'
down_revision = '0072_turn_event_boundaries'
branch_labels = depends_on = None
TABLES = ('commercial_accounts', 'commercial_prospect_links', 'commercial_opportunities')


def _fences(head=revision):
    directory = Path(__file__).parent
    credits = run_path(str(directory / '0062_xverum_credits.py'))
    credits['fences'](head)
    tables = credits['TABLES'] + ('xverum_enrichments',)
    for name in ('0063_xverum_dispatch', '0065_sales_lifecycle', '0066_conversation_turns',
                 '0068_conversation_turn_events', '0069_conversation_turn_reconciliations',
                 '0070_turn_rate_windows', '0071_conversation_retention'):
        tables += run_path(str(directory / f'{name}.py'))['TABLES']
    checks = ''.join(f" AND EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.{table}') "
                     "AND relrowsecurity AND relforcerowsecurity)" for table in tables)
    op.execute('CREATE OR REPLACE FUNCTION public.buyeros_xverum_connections_ready() RETURNS boolean '
               'LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$ SELECT '
               f"COALESCE((SELECT version_num='{head}' FROM public.alembic_version),false){checks} $$")


def upgrade():
    common = '''id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id),
                created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
                UNIQUE(workspace_id,id),'''
    op.execute(f'''
    CREATE TABLE commercial_accounts ({common}
        company_id uuid NOT NULL,
        UNIQUE(workspace_id,company_id), UNIQUE(workspace_id,id,company_id),
        FOREIGN KEY(workspace_id,company_id) REFERENCES companies(workspace_id,id));
    CREATE TABLE commercial_prospect_links ({common}
        project_id uuid NOT NULL, buyer_id uuid NOT NULL, company_id uuid NOT NULL, account_id uuid NOT NULL,
        buyer_version integer NOT NULL CHECK(buyer_version>0), reviewer_membership_id uuid NOT NULL,
        reason varchar(1000) NOT NULL CHECK(length(btrim(reason))>=3),
        UNIQUE(workspace_id,project_id,buyer_id), UNIQUE(workspace_id,project_id,account_id),
        FOREIGN KEY(workspace_id,project_id,buyer_id,company_id)
            REFERENCES project_buyers(workspace_id,project_id,id,company_id),
        FOREIGN KEY(workspace_id,account_id,company_id) REFERENCES commercial_accounts(workspace_id,id,company_id),
        FOREIGN KEY(workspace_id,reviewer_membership_id) REFERENCES memberships(workspace_id,id));
    CREATE INDEX ix_commercial_links_account ON commercial_prospect_links(workspace_id,account_id,company_id);
    CREATE INDEX ix_commercial_links_reviewer ON commercial_prospect_links(workspace_id,reviewer_membership_id);
    CREATE TABLE commercial_opportunities ({common}
        project_id uuid NOT NULL, account_id uuid NOT NULL, owner_membership_id uuid NOT NULL,
        name varchar(200) NOT NULL CHECK(length(btrim(name))>=1),
        offer varchar(400) NOT NULL CHECK(length(btrim(offer))>=1),
        stage varchar(16) NOT NULL CHECK(stage IN ('discovery','qualified','proposal','negotiation','won','lost')),
        currency varchar(3) NOT NULL CHECK(currency ~ '^[A-Z]{{3}}$'),
        next_action varchar(500) NOT NULL,
        version integer NOT NULL DEFAULT 1 CHECK(version>0),
        FOREIGN KEY(workspace_id,project_id,account_id)
            REFERENCES commercial_prospect_links(workspace_id,project_id,account_id),
        FOREIGN KEY(workspace_id,owner_membership_id) REFERENCES memberships(workspace_id,id));
    CREATE INDEX ix_commercial_opportunities_account ON commercial_opportunities(workspace_id,project_id,account_id,created_at,id);
    CREATE INDEX ix_commercial_opportunities_owner ON commercial_opportunities(workspace_id,owner_membership_id);
    ''')
    for table in TABLES:
        op.execute(f'ALTER TABLE {table} ENABLE ROW LEVEL SECURITY')
        op.execute(f'ALTER TABLE {table} FORCE ROW LEVEL SECURITY')
        op.execute(f"CREATE POLICY tenant_isolation ON {table} "
                   "USING (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid) "
                   "WITH CHECK (workspace_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid)")
        op.execute(f'REVOKE ALL ON {table} FROM PUBLIC,buyeros_api,buyeros_worker')
        op.execute(f'GRANT SELECT,INSERT ON {table} TO buyeros_api')
    op.execute('GRANT UPDATE (name,offer,stage,currency,next_action,owner_membership_id,version,updated_at) '
               'ON commercial_opportunities TO buyeros_api')
    _fences()


def downgrade():
    for table in TABLES:
        op.execute(f'LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE')
        op.execute(f'ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY')
        if op.get_bind().execute(text(f'SELECT EXISTS(SELECT 1 FROM {table})')).scalar_one():
            raise RuntimeError('Preserve populated commercial accounts, links and opportunities before downgrade')
    for table in reversed(TABLES):
        op.execute(f'DROP TABLE {table}')
    run_path(str(Path(__file__).with_name(f'{down_revision}.py')))['fences']()
