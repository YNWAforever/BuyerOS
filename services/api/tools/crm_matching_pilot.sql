-- Installed only by the disposable CRM fixture. The runtime cannot change source evidence.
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

-- The fictional remote provider commits independently. The runtime has no privileges here.
CREATE TABLE crm_pilot.fake_deals (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, connection_id uuid NOT NULL,
    external_id text NOT NULL, company_external_id text NOT NULL, fields jsonb NOT NULL,
    PRIMARY KEY (workspace_id,unit_id,connection_id,external_id)
);
CREATE TABLE crm_pilot.fake_receipts (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, connection_id uuid NOT NULL,
    request_id uuid NOT NULL, deal_id text NOT NULL, digest text NOT NULL,
    PRIMARY KEY (workspace_id,unit_id,connection_id,request_id),
    UNIQUE (workspace_id,unit_id,connection_id,deal_id),
    FOREIGN KEY (workspace_id,unit_id,connection_id,deal_id) REFERENCES crm_pilot.fake_deals
);
