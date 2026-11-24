-- Installed by the disposable pilot fixture. Catalog writes belong to the fixture owner.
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
    state text NOT NULL CHECK (state IN ('draft','in_review','approved')),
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
