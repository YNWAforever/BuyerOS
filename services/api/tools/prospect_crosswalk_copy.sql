-- Install once as the owner of the disposable clone, before connecting the staff tool.
BEGIN;
DO $$ BEGIN
    IF current_database() !~ '^buyeros_test_crosswalk_[a-zA-Z0-9_]+$' THEN
        RAISE EXCEPTION 'crosswalk rehearsal requires a designated database copy';
    END IF;
END $$;
CREATE SCHEMA prospect_crosswalk;
REVOKE ALL ON SCHEMA prospect_crosswalk FROM PUBLIC;
GRANT USAGE ON SCHEMA prospect_crosswalk TO buyeros_api;
CREATE TABLE prospect_crosswalk.history (
    workspace_id uuid NOT NULL REFERENCES public.workspaces(id), batch_id uuid NOT NULL,
    project_id uuid NOT NULL, buyer_id uuid NOT NULL, company_id uuid NOT NULL, account_id uuid NOT NULL,
    link_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES public.users(id),
    action text NOT NULL CHECK (action IN ('applied','reversed')),
    evidence_digest text NOT NULL, reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
    evidence jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id,batch_id,buyer_id,action), UNIQUE (workspace_id,link_id,action),
    FOREIGN KEY (workspace_id,project_id,buyer_id,company_id)
        REFERENCES public.project_buyers(workspace_id,project_id,id,company_id),
    FOREIGN KEY (workspace_id,account_id,company_id) REFERENCES public.commercial_accounts(workspace_id,id,company_id)
);
ALTER TABLE prospect_crosswalk.history ENABLE ROW LEVEL SECURITY;
ALTER TABLE prospect_crosswalk.history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON prospect_crosswalk.history
    USING (workspace_id=nullif(current_setting('app.workspace_id',true),'')::uuid)
    WITH CHECK (workspace_id=nullif(current_setting('app.workspace_id',true),'')::uuid);
GRANT SELECT,INSERT ON prospect_crosswalk.history TO buyeros_api;

-- An applied receipt must accompany the actual insertion, so a later batch cannot
-- adopt an existing project link and then withdraw it.
CREATE FUNCTION prospect_crosswalk.verify_new_link() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM public.commercial_prospect_links l
        WHERE l.xmin=pg_current_xact_id()::xid AND (l.workspace_id,l.project_id,l.buyer_id,l.company_id,l.account_id,l.id)
            = (NEW.workspace_id,NEW.project_id,NEW.buyer_id,NEW.company_id,NEW.account_id,NEW.link_id)) THEN
        RAISE EXCEPTION 'applied receipt requires a new link in this transaction';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER verify_applied_link BEFORE INSERT ON prospect_crosswalk.history
FOR EACH ROW WHEN (NEW.action='applied') EXECUTE FUNCTION prospect_crosswalk.verify_new_link();

-- Only the matching, previously journalled link can be withdrawn. The commercial
-- foreign keys refuse a withdrawal if an opportunity or plan already uses it.
CREATE FUNCTION prospect_crosswalk.withdraw_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    DELETE FROM public.commercial_prospect_links l USING prospect_crosswalk.history h
    WHERE h.action='applied' AND h.workspace_id=nullif(current_setting('app.workspace_id',true),'')::uuid
      AND (h.workspace_id,h.batch_id,h.project_id,h.buyer_id,h.company_id,h.account_id,h.link_id,h.evidence_digest)
        = (NEW.workspace_id,NEW.batch_id,NEW.project_id,NEW.buyer_id,NEW.company_id,NEW.account_id,NEW.link_id,NEW.evidence_digest)
      AND (l.workspace_id,l.project_id,l.buyer_id,l.company_id,l.account_id,l.id)
        = (h.workspace_id,h.project_id,h.buyer_id,h.company_id,h.account_id,h.link_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'crosswalk association is no longer current'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION prospect_crosswalk.withdraw_link() FROM PUBLIC;
CREATE TRIGGER withdraw_reviewed_link BEFORE INSERT ON prospect_crosswalk.history
FOR EACH ROW WHEN (NEW.action='reversed') EXECUTE FUNCTION prospect_crosswalk.withdraw_link();
COMMIT;
