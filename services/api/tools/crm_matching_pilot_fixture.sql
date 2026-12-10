-- Installed only by the disposable fixture; the runtime has no privileges here.
-- The fictional remote provider commits independently. The runtime has no privileges here.
CREATE TABLE IF NOT EXISTS crm_pilot.fake_deals (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, connection_id uuid NOT NULL,
    external_id text NOT NULL, company_external_id text NOT NULL, fields jsonb NOT NULL,
    PRIMARY KEY (workspace_id,unit_id,connection_id,external_id)
);
CREATE TABLE IF NOT EXISTS crm_pilot.fake_receipts (
    workspace_id uuid NOT NULL, unit_id uuid NOT NULL, connection_id uuid NOT NULL,
    request_id uuid NOT NULL, deal_id text NOT NULL, digest text NOT NULL,
    PRIMARY KEY (workspace_id,unit_id,connection_id,request_id),
    UNIQUE (workspace_id,unit_id,connection_id,deal_id),
    FOREIGN KEY (workspace_id,unit_id,connection_id,deal_id) REFERENCES crm_pilot.fake_deals
);
