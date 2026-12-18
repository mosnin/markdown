-- Separate NOLOGIN group. Its login must never inherit runtime or writer.
GRANT USAGE ON SCHEMA poggle TO poggle_review_attester;
GRANT SELECT (workspace_id,organization) ON poggle.workspaces TO poggle_review_attester;
GRANT SELECT (workspace_id,digest,actor,client_id,revoked_at,expires_at,scopes)
  ON poggle.api_tokens TO poggle_review_attester;
GRANT SELECT (workspace_id,run_id) ON poggle.eval_reviews TO poggle_review_attester;
GRANT SELECT ON poggle.eval_decisions,poggle.eval_revisions TO poggle_review_attester;
GRANT EXECUTE ON FUNCTION poggle.local_authority(uuid,boolean),
  poggle.review_session(uuid,text,boolean) TO poggle_review_attester;
GRANT INSERT ON poggle.review_proofs TO poggle_review_attester;
GRANT EXECUTE ON FUNCTION poggle.review_key_current(uuid,text,text,jsonb,boolean) TO poggle_review_attester;
GRANT EXECUTE ON FUNCTION poggle.pin_operator(uuid,uuid,text,bytea) TO poggle_review_attester;
