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
-- The fictional provider commits independently. The API role has no access to its store.
CREATE TABLE campaign_pilot.fake_provider_messages (
    connection_id uuid NOT NULL, request_id uuid NOT NULL, message jsonb NOT NULL,
    PRIMARY KEY (connection_id, request_id)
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
