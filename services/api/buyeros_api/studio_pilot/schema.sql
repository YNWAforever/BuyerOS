CREATE SCHEMA IF NOT EXISTS studio_pilot;

-- The owner exists before the first save, so even revision zero can be locked.
CREATE TABLE IF NOT EXISTS studio_pilot.actors (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text COLLATE "C" NOT NULL UNIQUE,
    passphrase_hash bytea NOT NULL,
    role text NOT NULL CHECK (role IN ('operator', 'viewer')),
    policy jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(policy) = 'object'),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    archive jsonb CHECK (jsonb_typeof(archive) = 'object')
);
ALTER TABLE studio_pilot.actors ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE studio_pilot.actors ADD COLUMN IF NOT EXISTS identity_issuer text;
ALTER TABLE studio_pilot.actors ADD COLUMN IF NOT EXISTS identity_subject text;
ALTER TABLE studio_pilot.actors ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
ALTER TABLE studio_pilot.actors ADD COLUMN IF NOT EXISTS recovery_hash text;
ALTER TABLE studio_pilot.actors ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT clock_timestamp();
DROP INDEX IF EXISTS studio_pilot.pilot_actors_email_lower;
CREATE UNIQUE INDEX IF NOT EXISTS pilot_verified_email
    ON studio_pilot.actors (lower(email)) WHERE email_verified_at IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pilot_verified_identity
    ON studio_pilot.actors (identity_issuer, identity_subject) WHERE identity_subject IS NOT NULL;

CREATE TABLE IF NOT EXISTS studio_pilot.workspaces (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
    data_mode text NOT NULL DEFAULT 'pilot',
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    archive jsonb CHECK (archive IS NULL OR jsonb_typeof(archive) = 'object'),
    created_by uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE studio_pilot.workspaces ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'team';
ALTER TABLE studio_pilot.workspaces ADD COLUMN IF NOT EXISTS seat_limit integer NOT NULL DEFAULT 5;
ALTER TABLE studio_pilot.workspaces ADD COLUMN IF NOT EXISTS monthly_ai_budget_usd numeric(10,2) NOT NULL DEFAULT 0;
ALTER TABLE studio_pilot.workspaces ADD COLUMN IF NOT EXISTS retention_days integer NOT NULL DEFAULT 90;
ALTER TABLE studio_pilot.workspaces ADD COLUMN IF NOT EXISTS document_limit integer NOT NULL DEFAULT 50;
ALTER TABLE studio_pilot.workspaces ADD COLUMN IF NOT EXISTS queue_limit integer NOT NULL DEFAULT 10;
ALTER TABLE studio_pilot.workspaces DROP CONSTRAINT IF EXISTS pilot_workspace_limits;
ALTER TABLE studio_pilot.workspaces ADD CONSTRAINT pilot_workspace_limits CHECK (
    seat_limit BETWEEN 1 AND 500 AND document_limit BETWEEN 1 AND 500
    AND queue_limit BETWEEN 1 AND 100 AND retention_days BETWEEN 1 AND 3650
    AND monthly_ai_budget_usd = 0
);

CREATE TABLE IF NOT EXISTS studio_pilot.workspace_members (
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    active boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, actor_id)
);

CREATE TABLE IF NOT EXISTS studio_pilot.sessions (
    token_hash text PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
ALTER TABLE studio_pilot.sessions ADD COLUMN IF NOT EXISTS workspace_id uuid
    REFERENCES studio_pilot.workspaces ON DELETE SET NULL;
ALTER TABLE studio_pilot.sessions ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid();
UPDATE studio_pilot.sessions SET id = gen_random_uuid() WHERE id IS NULL;
ALTER TABLE studio_pilot.sessions ALTER COLUMN id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pilot_sessions_id ON studio_pilot.sessions (id);
ALTER TABLE studio_pilot.sessions ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE studio_pilot.sessions ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE studio_pilot.sessions ADD COLUMN IF NOT EXISTS user_agent text;

CREATE TABLE IF NOT EXISTS studio_pilot.workspace_invitations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    email text NOT NULL,
    role text NOT NULL CHECK (role IN ('editor', 'viewer')),
    token_hash text NOT NULL UNIQUE,
    invited_by uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    accepted_at timestamptz,
    accepted_by uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pilot_invitation_workspace
    ON studio_pilot.workspace_invitations (workspace_id, created_at);
ALTER TABLE studio_pilot.workspace_invitations ADD COLUMN IF NOT EXISTS recipient_id uuid
    REFERENCES studio_pilot.actors ON DELETE CASCADE;
ALTER TABLE studio_pilot.workspace_invitations ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

CREATE TABLE IF NOT EXISTS studio_pilot.audit_events (
    id bigserial PRIMARY KEY,
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    action text NOT NULL,
    target text,
    metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pilot_audit_workspace
    ON studio_pilot.audit_events (workspace_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS studio_pilot.document_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('document.extract', 'document.replace', 'document.index')),
    status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    brand_id text,
    source_name text,
    payload bytea,
    result jsonb,
    target_id text,
    attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
    error text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE studio_pilot.document_jobs ALTER COLUMN workspace_id DROP NOT NULL;
ALTER TABLE studio_pilot.document_jobs ADD COLUMN IF NOT EXISTS brand_id text;
ALTER TABLE studio_pilot.document_jobs ADD COLUMN IF NOT EXISTS source_name text;
ALTER TABLE studio_pilot.document_jobs ADD COLUMN IF NOT EXISTS payload bytea;
ALTER TABLE studio_pilot.document_jobs ADD COLUMN IF NOT EXISTS result jsonb;
ALTER TABLE studio_pilot.document_jobs ADD COLUMN IF NOT EXISTS lease_id uuid;
ALTER TABLE studio_pilot.document_jobs ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE studio_pilot.document_jobs ADD COLUMN IF NOT EXISTS dead_lettered_at timestamptz;
CREATE TABLE IF NOT EXISTS studio_pilot.worker_heartbeat (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    last_seen timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE studio_pilot.worker_heartbeat ADD COLUMN IF NOT EXISTS last_retention_at timestamptz;
ALTER TABLE studio_pilot.worker_heartbeat ADD COLUMN IF NOT EXISTS last_retention jsonb;
CREATE INDEX IF NOT EXISTS pilot_jobs_workspace
    ON studio_pilot.document_jobs (workspace_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS pilot_jobs_queue
    ON studio_pilot.document_jobs (status, created_at) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS studio_pilot.thread_collaboration (
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    thread_id text NOT NULL,
    assigned_actor_id uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    review_state text NOT NULL DEFAULT 'draft'
        CHECK (review_state IN ('draft', 'in_review', 'approved', 'changes_requested')),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_by uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, thread_id)
);
ALTER TABLE studio_pilot.thread_collaboration ADD COLUMN IF NOT EXISTS approved_kind text;
ALTER TABLE studio_pilot.thread_collaboration ADD COLUMN IF NOT EXISTS approved_subject_id text;
ALTER TABLE studio_pilot.thread_collaboration ADD COLUMN IF NOT EXISTS approved_subject_version integer;
ALTER TABLE studio_pilot.thread_collaboration ADD COLUMN IF NOT EXISTS approved_hash text;
ALTER TABLE studio_pilot.thread_collaboration ADD COLUMN IF NOT EXISTS approved_by uuid
    REFERENCES studio_pilot.actors ON DELETE SET NULL;
ALTER TABLE studio_pilot.thread_collaboration ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE studio_pilot.thread_collaboration ADD COLUMN IF NOT EXISTS claim_ack jsonb;
UPDATE studio_pilot.thread_collaboration SET review_state = 'in_review'
WHERE review_state = 'approved' AND approved_hash IS NULL;

CREATE TABLE IF NOT EXISTS studio_pilot.thread_comments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    thread_id text NOT NULL,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pilot_comments_thread
    ON studio_pilot.thread_comments (workspace_id, thread_id, created_at);
ALTER TABLE studio_pilot.thread_comments ADD COLUMN IF NOT EXISTS resolved boolean NOT NULL DEFAULT false;
ALTER TABLE studio_pilot.thread_comments ADD COLUMN IF NOT EXISTS resolved_by uuid
    REFERENCES studio_pilot.actors ON DELETE SET NULL;
ALTER TABLE studio_pilot.thread_comments ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
ALTER TABLE studio_pilot.thread_comments ADD COLUMN IF NOT EXISTS subject_hash text;
ALTER TABLE studio_pilot.thread_comments ADD COLUMN IF NOT EXISTS subject_version integer;
ALTER TABLE studio_pilot.thread_comments ADD COLUMN IF NOT EXISTS anchor jsonb;
ALTER TABLE studio_pilot.thread_comments ADD COLUMN IF NOT EXISTS suggestion text;

CREATE TABLE IF NOT EXISTS studio_pilot.notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    created_by uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('assignment', 'review', 'comment', 'mention', 'approval_revoked')),
    thread_id text NOT NULL,
    comment_id uuid REFERENCES studio_pilot.thread_comments ON DELETE SET NULL,
    read_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pilot_notifications_recipient
    ON studio_pilot.notifications (workspace_id, actor_id, read_at, created_at DESC);
ALTER TABLE studio_pilot.notifications ALTER COLUMN thread_id DROP NOT NULL;
ALTER TABLE studio_pilot.notifications ADD COLUMN IF NOT EXISTS digest_day date;
ALTER TABLE studio_pilot.notifications ADD COLUMN IF NOT EXISTS in_app boolean NOT NULL DEFAULT true;
ALTER TABLE studio_pilot.notifications ADD COLUMN IF NOT EXISTS email_requested boolean NOT NULL DEFAULT false;
ALTER TABLE studio_pilot.notifications ADD COLUMN IF NOT EXISTS emailed_at timestamptz;
ALTER TABLE studio_pilot.notifications ADD COLUMN IF NOT EXISTS deferred_at timestamptz;
ALTER TABLE studio_pilot.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE studio_pilot.notifications ADD CONSTRAINT notifications_kind_check CHECK (
    (kind = 'digest' AND digest_day IS NOT NULL AND thread_id IS NULL)
    OR (kind IN ('assignment', 'review', 'comment', 'mention', 'approval_revoked') AND thread_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS pilot_digest_day
    ON studio_pilot.notifications (workspace_id, actor_id, digest_day) WHERE digest_day IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studio_pilot_app') THEN
        CREATE ROLE studio_pilot_app NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studio_pilot_worker') THEN
        CREATE ROLE studio_pilot_worker NOLOGIN;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS studio_pilot.pilot_feedback (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    task text NOT NULL CHECK (task IN ('setup','review','knowledge','operations','handoff','overall')),
    confidence smallint NOT NULL CHECK (confidence BETWEEN 1 AND 5),
    friction text CHECK (friction IS NULL OR length(friction) <= 1000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pilot_feedback_workspace
    ON studio_pilot.pilot_feedback (workspace_id, task, created_at DESC);
ALTER TABLE studio_pilot.pilot_feedback ADD COLUMN IF NOT EXISTS thread_id text;
ALTER TABLE studio_pilot.pilot_feedback ADD COLUMN IF NOT EXISTS thread_stage text;
ALTER TABLE studio_pilot.pilot_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.pilot_feedback FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pilot_feedback_tenant ON studio_pilot.pilot_feedback;
CREATE POLICY pilot_feedback_tenant ON studio_pilot.pilot_feedback
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT ON studio_pilot.pilot_feedback TO studio_pilot_app;
GRANT USAGE ON SCHEMA studio_pilot TO studio_pilot_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    studio_pilot.workspaces,
    studio_pilot.workspace_members,
    studio_pilot.workspace_invitations,
    studio_pilot.audit_events,
    studio_pilot.document_jobs,
    studio_pilot.thread_collaboration,
    studio_pilot.thread_comments,
    studio_pilot.notifications
TO studio_pilot_app;
GRANT USAGE, SELECT ON SEQUENCE studio_pilot.audit_events_id_seq TO studio_pilot_app;

ALTER TABLE studio_pilot.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.workspaces FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.workspace_members FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.workspace_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.workspace_invitations FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.audit_events FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.document_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.document_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.thread_collaboration ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.thread_collaboration FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.thread_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.thread_comments FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.notifications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS workspace_tenant_scope ON studio_pilot.workspaces;
CREATE POLICY workspace_tenant_scope ON studio_pilot.workspaces
    USING (id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

DROP POLICY IF EXISTS member_tenant_scope ON studio_pilot.workspace_members;
CREATE POLICY member_tenant_scope ON studio_pilot.workspace_members
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

DROP POLICY IF EXISTS invitation_tenant_scope ON studio_pilot.workspace_invitations;
CREATE POLICY invitation_tenant_scope ON studio_pilot.workspace_invitations
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

DROP POLICY IF EXISTS audit_tenant_scope ON studio_pilot.audit_events;
CREATE POLICY audit_tenant_scope ON studio_pilot.audit_events
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

DROP POLICY IF EXISTS job_tenant_scope ON studio_pilot.document_jobs;
CREATE POLICY job_tenant_scope ON studio_pilot.document_jobs
    USING (
        workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
        OR (workspace_id IS NULL
            AND actor_id = NULLIF(current_setting('app.actor_id', true), '')::uuid)
    )
    WITH CHECK (
        workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
        OR (workspace_id IS NULL
            AND actor_id = NULLIF(current_setting('app.actor_id', true), '')::uuid)
    );

DROP POLICY IF EXISTS collaboration_tenant_scope ON studio_pilot.thread_collaboration;
CREATE POLICY collaboration_tenant_scope ON studio_pilot.thread_collaboration
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

DROP POLICY IF EXISTS comment_tenant_scope ON studio_pilot.thread_comments;
CREATE POLICY comment_tenant_scope ON studio_pilot.thread_comments
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

DROP POLICY IF EXISTS notification_tenant_scope ON studio_pilot.notifications;
CREATE POLICY notification_tenant_scope ON studio_pilot.notifications
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS studio_pilot.receipts (
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    operation text COLLATE "C" NOT NULL,
    request_hash bytea NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    PRIMARY KEY (actor_id, operation)
);

-- Local operation receipts contain hashes, never prompts, excerpts or model credentials.
CREATE TABLE IF NOT EXISTS studio_pilot.assistant_turns (
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    brand_id text NOT NULL,
    thread_id text NOT NULL,
    message_id text NOT NULL,
    revision bigint NOT NULL,
    access_version text NOT NULL,
    request_hash bytea NOT NULL,
    result_hash bytea NOT NULL,
    PRIMARY KEY (actor_id,brand_id,thread_id,message_id)
);

-- A replay is possible only while the originating archive revision is current.
-- Keep the spent operation identity after discarding the short-lived response.
CREATE TABLE IF NOT EXISTS studio_pilot.go_turns (
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    brand_id text NOT NULL,
    thread_id text NOT NULL,
    message_id text NOT NULL,
    revision bigint NOT NULL,
    access_version text NOT NULL,
    request_hash bytea NOT NULL,
    result jsonb,
    result_hash bytea,
    PRIMARY KEY (actor_id,brand_id,thread_id,message_id)
);

CREATE TABLE IF NOT EXISTS studio_pilot.go_calls (
    actor_id uuid NOT NULL,
    brand_id text NOT NULL,
    thread_id text NOT NULL,
    message_id text NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('planner','writer')),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    payload_hash text NOT NULL,
    policy_hash text NOT NULL,
    reserved_micros integer NOT NULL CHECK (reserved_micros > 0),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
    input_tokens integer,
    output_tokens integer,
    allowance numeric,
    charge_micros integer CHECK (charge_micros=0),
    PRIMARY KEY (actor_id,brand_id,thread_id,message_id,purpose),
    FOREIGN KEY (actor_id,brand_id,thread_id,message_id)
        REFERENCES studio_pilot.go_turns ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS pilot_go_rate ON studio_pilot.go_calls (actor_id,started_at);

-- Short-lived OAuth state is consumed once and contains no mailbox content.
CREATE TABLE IF NOT EXISTS studio_pilot.gmail_oauth_states (
    state_hash text PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    verifier text NOT NULL,
    expires_at timestamptz NOT NULL
);
ALTER TABLE studio_pilot.gmail_oauth_states ADD COLUMN IF NOT EXISTS session_hash text;
ALTER TABLE studio_pilot.gmail_oauth_states ADD COLUMN IF NOT EXISTS thread_id text;

GRANT SELECT, INSERT, UPDATE ON studio_pilot.actors TO studio_pilot_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON studio_pilot.sessions, studio_pilot.gmail_oauth_states
    TO studio_pilot_app;
GRANT SELECT, INSERT ON studio_pilot.receipts, studio_pilot.assistant_turns TO studio_pilot_app;
GRANT SELECT, INSERT, UPDATE ON studio_pilot.go_turns, studio_pilot.go_calls TO studio_pilot_app;
CREATE OR REPLACE FUNCTION studio_pilot.release_unused_turn(
    session_key text, actor_key uuid, brand_key text, thread_key text, message_key text, request_key bytea
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    PERFORM 1 FROM studio_pilot.sessions
      WHERE token_hash = session_key AND actor_id = actor_key AND workspace_id IS NULL
        AND expires_at > clock_timestamp();
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM 1 FROM studio_pilot.go_turns
      WHERE (actor_id, brand_id, thread_id, message_id) = (actor_key, brand_key, thread_key, message_key)
        AND request_hash = request_key AND result IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    DELETE FROM studio_pilot.go_turns AS turn
      WHERE (turn.actor_id, turn.brand_id, turn.thread_id, turn.message_id) =
            (actor_key, brand_key, thread_key, message_key)
        AND NOT EXISTS (SELECT FROM studio_pilot.go_calls AS entry
          WHERE (entry.actor_id, entry.brand_id, entry.thread_id, entry.message_id) =
                (actor_key, brand_key, thread_key, message_key));
END $$;
REVOKE ALL ON FUNCTION studio_pilot.release_unused_turn(text,uuid,text,text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION studio_pilot.release_unused_turn(text,uuid,text,text,text,bytea) TO studio_pilot_app;
GRANT SELECT ON studio_pilot.worker_heartbeat TO studio_pilot_app;
REVOKE DELETE, UPDATE ON studio_pilot.audit_events FROM studio_pilot_app;

CREATE OR REPLACE FUNCTION studio_pilot.directory(session_key text)
RETURNS TABLE(id uuid, name text, role text, revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT w.id, w.name, m.role, w.revision FROM studio_pilot.sessions s
    JOIN studio_pilot.workspace_members m ON m.actor_id = s.actor_id AND m.active
    JOIN studio_pilot.workspaces w ON w.id = m.workspace_id
    WHERE s.token_hash = session_key AND s.expires_at > clock_timestamp()
    ORDER BY w.created_at, w.id
$$;
CREATE OR REPLACE FUNCTION studio_pilot.invite_workspace(digest text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT workspace_id FROM studio_pilot.workspace_invitations
    WHERE token_hash = digest AND expires_at > clock_timestamp() AND accepted_at IS NULL AND revoked_at IS NULL
$$;
REVOKE ALL ON FUNCTION studio_pilot.directory(text), studio_pilot.invite_workspace(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION studio_pilot.directory(text), studio_pilot.invite_workspace(text) TO studio_pilot_app;

GRANT USAGE ON SCHEMA studio_pilot TO studio_pilot_worker;
CREATE OR REPLACE FUNCTION studio_pilot.recovery_code_active(actor_key uuid, digest text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT EXISTS (
        SELECT 1 FROM studio_pilot.actors WHERE id = actor_key
            AND email_verified_at IS NOT NULL AND recovery_hash = digest
    )
$$;
REVOKE ALL ON FUNCTION studio_pilot.recovery_code_active(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION studio_pilot.recovery_code_active(uuid, text) TO studio_pilot_worker;
GRANT SELECT (id, name, role, policy, archive) ON studio_pilot.actors TO studio_pilot_worker;
GRANT SELECT (email, email_verified_at) ON studio_pilot.actors TO studio_pilot_worker;
GRANT SELECT ON studio_pilot.workspace_members, studio_pilot.workspaces,
    studio_pilot.thread_collaboration TO studio_pilot_worker;
GRANT SELECT, UPDATE ON studio_pilot.document_jobs TO studio_pilot_worker;
GRANT SELECT, DELETE ON studio_pilot.workspace_invitations TO studio_pilot_worker;
GRANT SELECT, INSERT, UPDATE ON studio_pilot.worker_heartbeat TO studio_pilot_worker;
GRANT SELECT, INSERT, UPDATE ON studio_pilot.notifications TO studio_pilot_worker;
DO $$
DECLARE relation_name text;
BEGIN
    FOREACH relation_name IN ARRAY ARRAY['workspace_members','workspaces','thread_collaboration','document_jobs','notifications']
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS worker_access ON studio_pilot.%I', relation_name);
        EXECUTE format('CREATE POLICY worker_access ON studio_pilot.%I TO studio_pilot_worker USING (true) WITH CHECK (true)', relation_name);
    END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS studio_pilot.notification_preferences (
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    assignment_enabled boolean NOT NULL DEFAULT true,
    review_enabled boolean NOT NULL DEFAULT true,
    comment_enabled boolean NOT NULL DEFAULT true,
    mention_enabled boolean NOT NULL DEFAULT true,
    approval_revoked_enabled boolean NOT NULL DEFAULT true,
    digest_enabled boolean NOT NULL DEFAULT true,
    in_app boolean NOT NULL DEFAULT true,
    email boolean NOT NULL DEFAULT false,
    quiet_start smallint CHECK (quiet_start BETWEEN 0 AND 23),
    quiet_end smallint CHECK (quiet_end BETWEEN 0 AND 23),
    timezone text NOT NULL DEFAULT 'Asia/Singapore',
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, actor_id)
);
ALTER TABLE studio_pilot.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.notification_preferences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notification_preferences_tenant ON studio_pilot.notification_preferences;
CREATE POLICY notification_preferences_tenant ON studio_pilot.notification_preferences
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
DROP POLICY IF EXISTS worker_access ON studio_pilot.notification_preferences;
CREATE POLICY worker_access ON studio_pilot.notification_preferences
    TO studio_pilot_worker USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON studio_pilot.notification_preferences TO studio_pilot_app;
GRANT SELECT ON studio_pilot.notification_preferences TO studio_pilot_worker;

CREATE TABLE IF NOT EXISTS studio_pilot.draft_authors (
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    thread_id text NOT NULL,
    draft_id text NOT NULL,
    draft_version integer NOT NULL DEFAULT 0 CHECK (draft_version >= 0),
    content_hash text NOT NULL,
    author_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, thread_id, draft_id, draft_version, content_hash)
);
CREATE INDEX IF NOT EXISTS pilot_draft_authors_thread
    ON studio_pilot.draft_authors (workspace_id, thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pilot_draft_authors_wording
    ON studio_pilot.draft_authors (workspace_id, content_hash, created_at);
ALTER TABLE studio_pilot.draft_authors ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.draft_authors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS draft_authors_tenant ON studio_pilot.draft_authors;
CREATE POLICY draft_authors_tenant ON studio_pilot.draft_authors
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON studio_pilot.draft_authors TO studio_pilot_app;

CREATE TABLE IF NOT EXISTS studio_pilot.thread_approval_signatures (
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    thread_id text NOT NULL,
    subject_hash text NOT NULL,
    actor_id uuid NOT NULL REFERENCES studio_pilot.actors ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, thread_id, subject_hash, actor_id)
);
CREATE INDEX IF NOT EXISTS pilot_approval_signatures_subject
    ON studio_pilot.thread_approval_signatures (workspace_id, thread_id, subject_hash);
ALTER TABLE studio_pilot.thread_approval_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.thread_approval_signatures FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approval_signatures_tenant ON studio_pilot.thread_approval_signatures;
CREATE POLICY approval_signatures_tenant ON studio_pilot.thread_approval_signatures
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON studio_pilot.thread_approval_signatures TO studio_pilot_app;

CREATE TABLE IF NOT EXISTS studio_pilot.approval_records (
    workspace_id uuid NOT NULL REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    thread_id text NOT NULL,
    review_version integer NOT NULL,
    context_hash text NOT NULL,
    wording jsonb NOT NULL,
    certificate jsonb NOT NULL,
    digest text NOT NULL,
    PRIMARY KEY (workspace_id, thread_id, review_version)
);
ALTER TABLE studio_pilot.approval_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.approval_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approval_records_tenant ON studio_pilot.approval_records;
CREATE POLICY approval_records_tenant ON studio_pilot.approval_records
    USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
    WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT ON studio_pilot.approval_records TO studio_pilot_app;

CREATE TABLE IF NOT EXISTS studio_pilot.onboarding_events (
    tenant_key text NOT NULL,
    event text NOT NULL CHECK (event IN (
        'signup', 'brand_confirmed', 'document_added', 'document_selected',
        'first_sourced_answer', 'sample_reply_confirmed', 'teammate_invited'
    )),
    workspace_id uuid REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_key, event)
);
CREATE INDEX IF NOT EXISTS pilot_onboarding_workspace
    ON studio_pilot.onboarding_events (workspace_id, occurred_at);
ALTER TABLE studio_pilot.onboarding_events DROP CONSTRAINT IF EXISTS onboarding_events_event_check;
ALTER TABLE studio_pilot.onboarding_events ADD CONSTRAINT onboarding_events_event_check CHECK (event IN (
    'signup', 'brand_confirmed', 'document_added', 'document_selected', 'first_sourced_answer',
    'sample_reply_confirmed', 'teammate_invited', 'teammate_joined', 'first_review', 'first_approval', 'first_handoff'
));
ALTER TABLE studio_pilot.onboarding_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.onboarding_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS onboarding_tenant_scope ON studio_pilot.onboarding_events;
CREATE POLICY onboarding_tenant_scope ON studio_pilot.onboarding_events
    USING (
        workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
        OR (workspace_id IS NULL AND actor_id = NULLIF(current_setting('app.actor_id', true), '')::uuid)
    )
    WITH CHECK (
        workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
        OR (workspace_id IS NULL AND actor_id = NULLIF(current_setting('app.actor_id', true), '')::uuid)
    );
GRANT SELECT, INSERT ON studio_pilot.onboarding_events TO studio_pilot_app;

CREATE TABLE IF NOT EXISTS studio_pilot.mail_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid REFERENCES studio_pilot.workspaces ON DELETE CASCADE,
    actor_id uuid REFERENCES studio_pilot.actors ON DELETE SET NULL,
    invitation_id uuid REFERENCES studio_pilot.workspace_invitations ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('invite','recovery','notification','digest')),
    recipient text NOT NULL,
    subject text NOT NULL,
    body_ciphertext bytea,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','captured','failed')),
    provider text NOT NULL DEFAULT 'capture',
    provider_ref text,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pilot_mail_workspace
    ON studio_pilot.mail_outbox (workspace_id, created_at DESC, id DESC);
ALTER TABLE studio_pilot.mail_outbox ADD COLUMN IF NOT EXISTS notification_id uuid
    REFERENCES studio_pilot.notifications ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS pilot_mail_notification ON studio_pilot.mail_outbox (notification_id);
CREATE INDEX IF NOT EXISTS pilot_mail_queue
    ON studio_pilot.mail_outbox (status, created_at) WHERE status = 'queued';
ALTER TABLE studio_pilot.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_kind_check;
ALTER TABLE studio_pilot.mail_outbox ADD CONSTRAINT mail_outbox_kind_check
    CHECK (kind IN ('invite','recovery','notification','digest'));
ALTER TABLE studio_pilot.mail_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_pilot.mail_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mail_tenant_scope ON studio_pilot.mail_outbox;
CREATE POLICY mail_tenant_scope ON studio_pilot.mail_outbox
    USING (
        workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
        OR (workspace_id IS NULL AND actor_id = NULLIF(current_setting('app.actor_id', true), '')::uuid)
    )
    WITH CHECK (
        workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
        OR (workspace_id IS NULL AND actor_id = NULLIF(current_setting('app.actor_id', true), '')::uuid)
    );

CREATE TABLE IF NOT EXISTS studio_pilot.oidc_states (
    state_hash text PRIMARY KEY,
    cookie_hash text NOT NULL,
    verifier text NOT NULL,
    nonce text NOT NULL,
    next_path text NOT NULL DEFAULT '/',
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON studio_pilot.mail_outbox TO studio_pilot_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON studio_pilot.oidc_states TO studio_pilot_app;
GRANT SELECT, INSERT, UPDATE ON studio_pilot.mail_outbox TO studio_pilot_worker;
GRANT DELETE ON studio_pilot.document_jobs, studio_pilot.workspace_invitations, studio_pilot.notifications
    TO studio_pilot_worker;
GRANT INSERT ON studio_pilot.audit_events TO studio_pilot_worker;
GRANT USAGE, SELECT ON SEQUENCE studio_pilot.audit_events_id_seq TO studio_pilot_worker;
DO $$
DECLARE relation_name text;
BEGIN
    FOREACH relation_name IN ARRAY ARRAY['workspace_invitations','audit_events','mail_outbox']
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS worker_access ON studio_pilot.%I', relation_name);
        EXECUTE format('CREATE POLICY worker_access ON studio_pilot.%I TO studio_pilot_worker USING (true) WITH CHECK (true)', relation_name);
    END LOOP;
END $$;
