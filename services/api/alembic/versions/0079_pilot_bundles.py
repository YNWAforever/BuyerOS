"""Create the marketing, CRM and finance pilot schemas as additive tenant tables."""
from pathlib import Path
from runpy import run_path

from alembic import op
from sqlalchemy import text

revision = '0079_pilot_bundles'
down_revision = '0078_business_unit_review'
branch_labels = depends_on = None


BUNDLES = (
    ('campaign_pilot', r'''
-- Runtime marketing tables. Migration 0079 creates them; fixtures create them only when absent.
CREATE SCHEMA campaign_pilot;
GRANT USAGE ON SCHEMA campaign_pilot TO buyeros_api;
CREATE TABLE campaign_pilot.libraries (
    workspace_id uuid NOT NULL, project_id uuid NOT NULL, catalog jsonb NOT NULL,
    PRIMARY KEY (workspace_id, project_id),
    FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id)
);
CREATE TABLE campaign_pilot.history (
    workspace_id uuid NOT NULL, project_id uuid NOT NULL, campaign_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0), revision integer NOT NULL CHECK (revision BETWEEN 1 AND version),
    state text NOT NULL CHECK (state IN ('draft','in_review','approved','scheduled')),
    actor_id uuid NOT NULL REFERENCES users(id), recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    snapshot jsonb, digest text NOT NULL,
    PRIMARY KEY (workspace_id, project_id, campaign_id, version),
    FOREIGN KEY (workspace_id, project_id) REFERENCES campaign_pilot.libraries(workspace_id, project_id),
    FOREIGN KEY (workspace_id, project_id, campaign_id, revision)
        REFERENCES campaign_pilot.history(workspace_id, project_id, campaign_id, version),
    CHECK ((snapshot IS NOT NULL) = (revision = version)), CHECK ((state = 'draft') = (revision = version))
);
ALTER TABLE campaign_pilot.libraries ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.history ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.libraries FORCE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON campaign_pilot.libraries USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON campaign_pilot.history USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
GRANT SELECT ON campaign_pilot.libraries TO buyeros_api;
GRANT SELECT, INSERT ON campaign_pilot.history TO buyeros_api;

CREATE TABLE campaign_pilot.dispatch_config (
    workspace_id uuid NOT NULL, project_id uuid NOT NULL, connection_id uuid NOT NULL UNIQUE,
    sender jsonb NOT NULL, purpose text NOT NULL CHECK (purpose = 'wholesale_intro'), paused boolean NOT NULL,
    PRIMARY KEY (workspace_id, project_id), UNIQUE (workspace_id, project_id, connection_id),
    FOREIGN KEY (workspace_id, project_id) REFERENCES campaign_pilot.libraries
);
CREATE TABLE campaign_pilot.deliveries (
    workspace_id uuid NOT NULL, project_id uuid NOT NULL, campaign_id uuid NOT NULL, revision integer NOT NULL,
    recipient_id uuid NOT NULL, request_id uuid PRIMARY KEY, connection_id uuid NOT NULL, due_at timestamptz NOT NULL,
    state text NOT NULL CHECK (state IN ('prepared','unknown','accepted','suppressed')), reason text,
    UNIQUE (workspace_id, project_id, campaign_id, revision, recipient_id),
    UNIQUE (workspace_id, project_id, connection_id, request_id),
    FOREIGN KEY (workspace_id, project_id, connection_id) REFERENCES campaign_pilot.dispatch_config(workspace_id, project_id, connection_id),
    FOREIGN KEY (workspace_id, project_id, campaign_id, revision) REFERENCES campaign_pilot.history ON DELETE CASCADE
);
CREATE INDEX deliveries_due_idx ON campaign_pilot.deliveries(workspace_id, project_id, due_at, request_id)
    WHERE state IN ('prepared','unknown');
CREATE TABLE campaign_pilot.receipts (
    workspace_id uuid NOT NULL, project_id uuid NOT NULL, connection_id uuid NOT NULL, request_id uuid NOT NULL,
    event_id text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (connection_id, event_id),
    FOREIGN KEY (workspace_id, project_id, connection_id, request_id)
        REFERENCES campaign_pilot.deliveries(workspace_id, project_id, connection_id, request_id) ON DELETE CASCADE
);
ALTER TABLE campaign_pilot.dispatch_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.dispatch_config FORCE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON campaign_pilot.dispatch_config USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON campaign_pilot.deliveries USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON campaign_pilot.receipts USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
GRANT SELECT ON campaign_pilot.dispatch_config, campaign_pilot.deliveries, campaign_pilot.receipts TO buyeros_api;
GRANT INSERT ON campaign_pilot.deliveries, campaign_pilot.receipts TO buyeros_api;
GRANT UPDATE (state,reason) ON campaign_pilot.deliveries TO buyeros_api;

-- The final recipient check and the fictional submission share one boundary with catalog and pause changes.
CREATE FUNCTION campaign_pilot.lock_dispatch_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('campaign-inputs:' || OLD.workspace_id || ':' || OLD.project_id, 0));
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER lock_catalog BEFORE UPDATE OR DELETE ON campaign_pilot.libraries
    FOR EACH ROW EXECUTE FUNCTION campaign_pilot.lock_dispatch_inputs();
CREATE TRIGGER lock_config BEFORE UPDATE OR DELETE ON campaign_pilot.dispatch_config
    FOR EACH ROW EXECUTE FUNCTION campaign_pilot.lock_dispatch_inputs();

CREATE TABLE campaign_pilot.replies (
    id uuid PRIMARY KEY, workspace_id uuid NOT NULL, project_id uuid NOT NULL,
    connection_id uuid NOT NULL, request_id uuid NOT NULL, event_id text NOT NULL,
    sender text NOT NULL, subject text NOT NULL, body text NOT NULL, received_at timestamptz NOT NULL,
    UNIQUE (connection_id,event_id), UNIQUE (workspace_id,project_id,id),
    FOREIGN KEY (workspace_id,project_id,connection_id,request_id)
        REFERENCES campaign_pilot.deliveries(workspace_id,project_id,connection_id,request_id) ON DELETE CASCADE
);
CREATE INDEX replies_inbox_idx ON campaign_pilot.replies(workspace_id,project_id,received_at DESC,id);
CREATE INDEX replies_delivery_idx ON campaign_pilot.replies(workspace_id,project_id,connection_id,request_id);
CREATE INDEX deliveries_reporting_idx ON campaign_pilot.deliveries(workspace_id,project_id,due_at);
CREATE TABLE campaign_pilot.reply_assignments (
    reply_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, project_id uuid NOT NULL,
    owner_id uuid NOT NULL, account_id uuid NOT NULL, opportunity_id uuid,
    assigned_by uuid NOT NULL REFERENCES users, assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    accepted_at timestamptz, accepted_by uuid REFERENCES users,
    CHECK ((accepted_at IS NULL) = (accepted_by IS NULL)),
    FOREIGN KEY (workspace_id,project_id,reply_id) REFERENCES campaign_pilot.replies(workspace_id,project_id,id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id,owner_id) REFERENCES memberships(workspace_id,id),
    FOREIGN KEY (workspace_id,project_id,account_id) REFERENCES commercial_prospect_links(workspace_id,project_id,account_id),
    FOREIGN KEY (workspace_id,project_id,account_id,opportunity_id) REFERENCES commercial_opportunities(workspace_id,project_id,account_id,id)
);
CREATE INDEX reply_owner_queue_idx ON campaign_pilot.reply_assignments(workspace_id,project_id,owner_id);
ALTER TABLE campaign_pilot.replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.replies FORCE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.reply_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_pilot.reply_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON campaign_pilot.replies USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON campaign_pilot.reply_assignments USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
GRANT SELECT, INSERT ON campaign_pilot.replies, campaign_pilot.reply_assignments TO buyeros_api;
GRANT UPDATE (accepted_at,accepted_by) ON campaign_pilot.reply_assignments TO buyeros_api;
'''),
    ('crm_pilot', r'''
-- Runtime CRM tables. Migration 0079 creates them; fixtures create them only when absent.
CREATE SCHEMA crm_pilot;
GRANT USAGE ON SCHEMA crm_pilot TO buyeros_api;

CREATE TABLE crm_pilot.connections (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, id uuid NOT NULL, label text NOT NULL,
    paused boolean NOT NULL DEFAULT false,
    PRIMARY KEY (workspace_id,unit_id,id),
    FOREIGN KEY (workspace_id,unit_id) REFERENCES business_units(workspace_id,id)
);
CREATE TABLE crm_pilot.company_snapshots (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, connection_id uuid NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'company'), external_id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0), source_at timestamptz NOT NULL,
    legal_name text NOT NULL, registry_id text, country text, domain text,
    PRIMARY KEY (workspace_id,unit_id,connection_id,record_type,external_id,revision),
    FOREIGN KEY (workspace_id,unit_id,connection_id) REFERENCES crm_pilot.connections
);
CREATE TABLE crm_pilot.match_reviews (
    workspace_id uuid NOT NULL, project_id uuid NOT NULL, account_id uuid NOT NULL,
    unit_id uuid NOT NULL, connection_id uuid NOT NULL, record_type text NOT NULL, external_id text NOT NULL,
    source_revision integer NOT NULL, version integer NOT NULL CHECK (version > 0),
    reviewed_by uuid NOT NULL REFERENCES users(id), reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000), local_evidence jsonb NOT NULL,
    PRIMARY KEY (workspace_id,project_id,account_id,unit_id,connection_id,version),
    FOREIGN KEY (workspace_id,project_id,account_id) REFERENCES commercial_prospect_links(workspace_id,project_id,account_id),
    FOREIGN KEY (workspace_id,unit_id,connection_id,record_type,external_id,source_revision) REFERENCES crm_pilot.company_snapshots
);
CREATE INDEX crm_match_source ON crm_pilot.match_reviews(workspace_id,unit_id,connection_id,record_type,external_id,source_revision);

ALTER TABLE crm_pilot.connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.connections FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.company_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.company_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.match_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.match_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON crm_pilot.connections USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON crm_pilot.company_snapshots USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON crm_pilot.match_reviews USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
GRANT SELECT ON ALL TABLES IN SCHEMA crm_pilot TO buyeros_api;
GRANT INSERT ON crm_pilot.match_reviews TO buyeros_api;

CREATE TABLE crm_pilot.deal_snapshots (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, connection_id uuid NOT NULL,
    record_type text NOT NULL DEFAULT 'deal' CHECK (record_type = 'deal'), external_id text NOT NULL,
    company_external_id text NOT NULL, revision integer NOT NULL CHECK (revision > 0), source_at timestamptz NOT NULL,
    name text NOT NULL, offer text NOT NULL, currency text NOT NULL, stage text NOT NULL, owner text NOT NULL,
    PRIMARY KEY (workspace_id,unit_id,connection_id,record_type,external_id,revision),
    FOREIGN KEY (workspace_id,unit_id,connection_id) REFERENCES crm_pilot.connections
);
CREATE TABLE crm_pilot.handoffs (
    request_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, project_id uuid NOT NULL, account_id uuid NOT NULL,
    opportunity_id uuid NOT NULL, opportunity_version integer NOT NULL CHECK (opportunity_version > 0),
    unit_id uuid NOT NULL, connection_id uuid NOT NULL, match_version integer NOT NULL,
    approved_by uuid NOT NULL REFERENCES users(id), approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    preview jsonb NOT NULL, digest text NOT NULL, link_id text,
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','unknown','accepted','superseded','conflict')),
    remote_deal_id text, reconciled_at timestamptz,
    CHECK ((state='accepted') = (remote_deal_id IS NOT NULL AND reconciled_at IS NOT NULL)),
    FOREIGN KEY (workspace_id,project_id,account_id,opportunity_id)
        REFERENCES commercial_opportunities(workspace_id,project_id,account_id,id),
    FOREIGN KEY (workspace_id,project_id,account_id,unit_id,connection_id,match_version)
        REFERENCES crm_pilot.match_reviews(workspace_id,project_id,account_id,unit_id,connection_id,version)
);
CREATE UNIQUE INDEX crm_handoff_live_opportunity ON crm_pilot.handoffs(workspace_id,project_id,account_id,opportunity_id,unit_id,connection_id)
    WHERE state IN ('queued','unknown','accepted');
CREATE UNIQUE INDEX crm_handoff_live_link ON crm_pilot.handoffs(workspace_id,unit_id,connection_id,link_id)
    WHERE link_id IS NOT NULL AND state IN ('queued','unknown','accepted');
CREATE INDEX crm_handoff_history ON crm_pilot.handoffs(workspace_id,project_id,account_id,opportunity_id,unit_id,connection_id,approved_at DESC,request_id);
ALTER TABLE crm_pilot.deal_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.deal_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_pilot.handoffs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON crm_pilot.deal_snapshots USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON crm_pilot.handoffs USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
GRANT SELECT ON crm_pilot.deal_snapshots,crm_pilot.handoffs TO buyeros_api;
GRANT INSERT ON crm_pilot.handoffs TO buyeros_api;
GRANT UPDATE (state,remote_deal_id,reconciled_at) ON crm_pilot.handoffs TO buyeros_api;
'''),
    ('ops_pilot', r'''
-- Runtime order and finance tables. Migration 0079 creates them; fixtures create them only when absent.
CREATE SCHEMA ops_pilot;
GRANT USAGE ON SCHEMA ops_pilot TO buyeros_api;

CREATE TABLE ops_pilot.feeds (
    workspace_id uuid NOT NULL, project_id uuid NOT NULL, unit_id uuid NOT NULL,
    connection_id uuid NOT NULL, account_id uuid NOT NULL, label text NOT NULL,
    PRIMARY KEY (workspace_id,unit_id,connection_id),
    UNIQUE (workspace_id,project_id),
    FOREIGN KEY (workspace_id,unit_id) REFERENCES business_units(workspace_id,id),
    FOREIGN KEY (workspace_id,project_id,account_id) REFERENCES commercial_prospect_links(workspace_id,project_id,account_id)
);
CREATE TABLE ops_pilot.observations (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, connection_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0), observed_at timestamptz NOT NULL,
    snapshot jsonb CHECK (jsonb_typeof(snapshot) = 'object'),
    PRIMARY KEY (workspace_id,unit_id,connection_id,revision),
    FOREIGN KEY (workspace_id,unit_id,connection_id) REFERENCES ops_pilot.feeds
);
CREATE INDEX ops_confirmed_observation ON ops_pilot.observations(workspace_id,unit_id,connection_id,revision DESC)
    WHERE snapshot IS NOT NULL;
ALTER TABLE ops_pilot.feeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops_pilot.feeds FORCE ROW LEVEL SECURITY;
ALTER TABLE ops_pilot.observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops_pilot.observations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON ops_pilot.feeds USING (workspace_id=nullif(current_setting('app.workspace_id',true),'')::uuid);
CREATE POLICY tenant ON ops_pilot.observations USING (workspace_id=nullif(current_setting('app.workspace_id',true),'')::uuid);
GRANT SELECT ON ops_pilot.feeds,ops_pilot.observations TO buyeros_api;
'''),
)


def _fences(head):
    run_path(str(Path(__file__).with_name(f'{down_revision}.py')))['_fences'](head)


def upgrade():
    for schema, ddl in BUNDLES:
        present = op.get_bind().execute(text('SELECT to_regnamespace(:name) IS NOT NULL'),
                                        {'name': schema}).scalar_one()
        if not present:
            op.execute(ddl)
    _fences(revision)


def downgrade():
    for schema, _ in BUNDLES:
        present = op.get_bind().execute(text('SELECT to_regnamespace(:name) IS NOT NULL'),
                                        {'name': schema}).scalar_one()
        if present:
            op.execute(f'REVOKE ALL ON SCHEMA {schema} FROM buyeros_api')
            op.execute(f'DROP SCHEMA {schema} CASCADE')
    _fences(down_revision)
