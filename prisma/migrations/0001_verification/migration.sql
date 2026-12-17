-- Poggle verification kernel. PostgreSQL only; no provider extensions,
-- hosted authentication schema, storage schema, or realtime dependencies.
CREATE SCHEMA poggle;
REVOKE ALL ON SCHEMA poggle FROM PUBLIC;

CREATE TABLE poggle.workspaces (
  workspace_id uuid PRIMARY KEY,
  organization text NOT NULL CHECK (length(organization) BETWEEN 1 AND 128),
  publish_events boolean NOT NULL DEFAULT false
);
CREATE TABLE poggle.record_entries (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  id uuid NOT NULL, seq integer NOT NULL CHECK(seq > 0),
  request uuid NOT NULL, actor text NOT NULL, client_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK(length(kind) BETWEEN 1 AND 96),
  subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 300),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload) = 'object'),
  PRIMARY KEY(workspace_id,id,seq), UNIQUE(workspace_id,request)
);
CREATE INDEX records_recent ON poggle.record_entries(workspace_id,created_at DESC,id,seq DESC);
CREATE INDEX records_subject ON poggle.record_entries(workspace_id,subject,created_at DESC);
CREATE TABLE poggle.assurance_events (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  run uuid NOT NULL, seq integer NOT NULL CHECK(seq > 0),
  request uuid NOT NULL, actor text, client_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  command jsonb NOT NULL CHECK(jsonb_typeof(command) = 'object'),
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot) = 'object'),
  check_id uuid, drift boolean NOT NULL,
  PRIMARY KEY(workspace_id,run,seq), UNIQUE(workspace_id,request)
);
CREATE INDEX assurance_recent ON poggle.assurance_events(workspace_id,created_at DESC,run,seq DESC);

CREATE TABLE poggle.context_records (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid        NOT NULL REFERENCES poggle.workspaces(workspace_id),
  agent_ref        text        NOT NULL CHECK (char_length(agent_ref) BETWEEN 1 AND 200),
  run_ref          text        CHECK (run_ref IS NULL OR char_length(run_ref) BETWEEN 1 AND 200),
  decision         text        CHECK (decision IS NULL OR char_length(decision) <= 280),
  subject_urn      text        CHECK (subject_urn IS NULL OR char_length(subject_urn) <= 256),
  decided_at       timestamptz NOT NULL,
  items_total      integer     NOT NULL DEFAULT 0 CHECK (items_total >= 0),
  -- Set by the drift check; null until it has run.
  drift_status     text        CHECK (drift_status IS NULL OR drift_status IN ('drifted', 'clean', 'unchecked')),
  consistent       integer     NOT NULL DEFAULT 0 CHECK (consistent >= 0),
  stale            integer     NOT NULL DEFAULT 0 CHECK (stale >= 0),
  contradicted     integer     NOT NULL DEFAULT 0 CHECK (contradicted >= 0),
  missing          integer     NOT NULL DEFAULT 0 CHECK (missing >= 0),
  unchecked        integer     NOT NULL DEFAULT 0 CHECK (unchecked >= 0),
  checked_at       timestamptz,
  -- What the first check that found drift saw, written once and never
  -- changed: drift.detected is delivered from this, so a later check
  -- (say, while the Graph is down) cannot take the notification back.
  drifted_at       timestamptz,
  drift_snapshot   jsonb,
  created_by       text,
  client_id        text        CHECK (client_id IS NULL OR char_length(client_id) <= 200),
  created_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE poggle.context_records ADD UNIQUE(workspace_id,id);
CREATE INDEX context_records_workspace_idx ON poggle.context_records (workspace_id, decided_at DESC);
CREATE INDEX context_records_agent_idx ON poggle.context_records (workspace_id, agent_ref, decided_at DESC);
CREATE INDEX context_records_run_idx ON poggle.context_records (workspace_id, run_ref, decided_at DESC) WHERE run_ref IS NOT NULL;

CREATE TABLE poggle.context_items (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id     uuid        NOT NULL,
  workspace_id  uuid        NOT NULL REFERENCES poggle.workspaces(workspace_id),
  kind          text        NOT NULL CHECK (kind IN ('context_pack', 'memory', 'tool_result')),
  ref           text        NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 200),
  urn           text        CHECK (urn IS NULL OR char_length(urn) <= 256),
  hash          text        NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  excerpt       text        NOT NULL DEFAULT '' CHECK (char_length(excerpt) <= 280),
  observed_at   timestamptz,
  facts         jsonb       CHECK (facts IS NULL OR jsonb_typeof(facts) = 'object'),
  position      integer     NOT NULL DEFAULT 0,
  -- The drift check's answer for this belief.
  result        text        CHECK (result IS NULL OR result IN ('consistent', 'stale', 'contradicted', 'missing', 'unchecked')),
  detail        text        CHECK (detail IS NULL OR char_length(detail) <= 500),
  evidence      jsonb
);

ALTER TABLE poggle.context_items ADD FOREIGN KEY(workspace_id,record_id) REFERENCES poggle.context_records(workspace_id,id);
CREATE INDEX context_items_record_idx ON poggle.context_items (record_id, position);

CREATE TABLE poggle.state_checks (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid        NOT NULL REFERENCES poggle.workspaces(workspace_id),
  effect        text        NOT NULL CHECK (effect IN ('record_exists', 'field_changed', 'record_deleted', 'message_sent', 'url_serves')),
  subject       text        NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 2048),
  claimed       jsonb       NOT NULL CHECK (jsonb_typeof(claimed) = 'object'),
  result        text        NOT NULL CHECK (result IN ('verified', 'refuted', 'unknown')),
  evidence      jsonb       NOT NULL DEFAULT '[]'::jsonb,
  agent_ref     text        CHECK (agent_ref IS NULL OR char_length(agent_ref) <= 200),
  run_ref       text        CHECK (run_ref IS NULL OR char_length(run_ref) <= 200),
  created_by    text,
  client_id     text        CHECK (client_id IS NULL OR char_length(client_id) <= 200),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX state_checks_workspace_idx ON poggle.state_checks (workspace_id, created_at DESC);

CREATE INDEX checks_head ON poggle.state_checks(workspace_id,run_ref,created_at DESC,id DESC);
CREATE TABLE poggle.drift_observations (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(), run_ref uuid NOT NULL, record_id uuid NOT NULL,
  drift boolean NOT NULL, checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id)
);
CREATE INDEX drift_head ON poggle.drift_observations(workspace_id,run_ref,record_id,checked_at DESC,id DESC);

-- The event ID is opaque; no evidence payload or source content is published.
CREATE TABLE poggle.outbox (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(), organization text NOT NULL,
  origin text NOT NULL CHECK(origin IN ('custom','assurance','state_check','drift')),
  stream uuid NOT NULL, seq integer NOT NULL CHECK(seq>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz, lease_id uuid, lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,origin,stream,seq)
);
CREATE INDEX outbox_pending ON poggle.outbox(workspace_id,created_at,id) WHERE delivered_at IS NULL;

-- Hashes of high-entropy credentials. Workspace comes from the token prefix,
-- then the digest is resolved strictly inside that workspace.
CREATE TABLE poggle.api_tokens (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
  actor text NOT NULL CHECK(length(actor) BETWEEN 1 AND 200),
  client_id text NOT NULL CHECK(length(client_id) BETWEEN 1 AND 200),
  scopes text[] NOT NULL CHECK(scopes <@ ARRAY['records:read','records:write','assurance:write']::text[]),
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  PRIMARY KEY(workspace_id,digest)
);

CREATE VIEW poggle.record_history WITH (security_invoker=true) AS
 SELECT workspace_id,'custom'::text origin,id,seq,actor,client_id,created_at,kind,subject,title,payload
 FROM poggle.record_entries
 UNION ALL
 SELECT workspace_id,'assurance',run,seq,actor,client_id,created_at,'poggle.assurance.v1',
 snapshot#>>'{contract,task}',snapshot#>>'{contract,title}',
 jsonb_build_object('command',command,'snapshot',snapshot,'check',check_id,'drift',drift)
 FROM poggle.assurance_events;

-- Scope every relation, even if an application query omits its predicate.
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['workspaces','record_entries','assurance_events','state_checks',
  'context_records','context_items','drift_observations','outbox','api_tokens'] LOOP
  EXECUTE format('ALTER TABLE poggle.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE poggle.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON poggle.%I USING (workspace_id = nullif(current_setting(''poggle.workspace_id'',true),'''')::uuid) WITH CHECK (workspace_id = nullif(current_setting(''poggle.workspace_id'',true),'''')::uuid)',t);
 END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA poggle FROM PUBLIC;
