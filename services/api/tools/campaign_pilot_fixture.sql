-- Installed only by the disposable fixture; the runtime has no privileges here.
-- The fictional provider commits independently. The API role has no access to its store.
CREATE TABLE IF NOT EXISTS campaign_pilot.fake_provider_messages (
    connection_id uuid NOT NULL, request_id uuid NOT NULL, message jsonb NOT NULL,
    PRIMARY KEY (connection_id, request_id)
);
