-- One terminal review per immutable decision. This row is also the audit
-- event. A correction requires a new run, never a rewrite of this row.
CREATE TABLE poggle.eval_reviews (
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  request_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('approve','reject')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  reviewer text NOT NULL CHECK (length(reviewer) BETWEEN 1 AND 256),
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 256),
  grant_id text NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 256),
  installation text NOT NULL CHECK (length(installation) BETWEEN 1 AND 256),
  authority_revision text NOT NULL CHECK (length(authority_revision) BETWEEN 1 AND 256),
  authority_digest text NOT NULL CHECK (authority_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,run_id),
  UNIQUE (workspace_id,request_id),
  FOREIGN KEY (workspace_id,run_id) REFERENCES poggle.eval_decisions(workspace_id,run_id)
);
ALTER TABLE poggle.eval_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE poggle.eval_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON poggle.eval_reviews
  USING (workspace_id = nullif(current_setting('poggle.workspace_id',true),'')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('poggle.workspace_id',true),'')::uuid);
REVOKE ALL ON poggle.eval_reviews FROM PUBLIC;
