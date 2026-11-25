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
