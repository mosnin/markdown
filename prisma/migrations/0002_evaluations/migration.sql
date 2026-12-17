-- Publish the whole suite in one immutable row. No independently visible cases.
CREATE TABLE poggle.eval_revisions (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  slug text NOT NULL, revision integer NOT NULL CHECK (revision > 0),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  definition jsonb NOT NULL,
  case_count integer NOT NULL CHECK (case_count BETWEEN 1 AND 500),
  actor text NOT NULL, client_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, slug, revision),
  UNIQUE (workspace_id, id),
  CHECK (definition ? 'cases' AND jsonb_typeof(definition->'cases')='array'
         AND jsonb_array_length(definition->'cases')=case_count)
);
CREATE TABLE poggle.eval_decisions (
  workspace_id uuid NOT NULL, operation uuid NOT NULL,
  run_id uuid NOT NULL, suite_id uuid NOT NULL,
  actor text NOT NULL, client_id text NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, operation),
  UNIQUE (workspace_id, run_id),
  FOREIGN KEY (workspace_id, suite_id) REFERENCES poggle.eval_revisions(workspace_id,id)
);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['eval_revisions','eval_decisions'] LOOP
  EXECUTE format('ALTER TABLE poggle.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE poggle.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON poggle.%I USING (workspace_id = nullif(current_setting(''poggle.workspace_id'',true),'''')::uuid) WITH CHECK (workspace_id = nullif(current_setting(''poggle.workspace_id'',true),'''')::uuid)',t);
 END LOOP;
END $$;
REVOKE ALL ON poggle.eval_revisions,poggle.eval_decisions FROM PUBLIC;
ALTER TABLE poggle.api_tokens DROP CONSTRAINT api_tokens_scopes_check,
 ADD CONSTRAINT api_tokens_scopes_check CHECK(scopes <@ ARRAY['records:read','records:write','assurance:write','evals:publish','evals:verify']::text[]);
ALTER TABLE poggle.outbox DROP CONSTRAINT outbox_origin_check,
 ADD CONSTRAINT outbox_origin_check CHECK(origin IN ('custom','assurance','state_check','drift','verification'));
