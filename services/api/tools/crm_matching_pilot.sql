-- Installed only by the disposable CRM fixture. The runtime cannot change source evidence.
CREATE SCHEMA crm_pilot;
GRANT USAGE ON SCHEMA crm_pilot TO buyeros_api;

CREATE TABLE crm_pilot.connections (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, id uuid NOT NULL, label text NOT NULL,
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
