-- An isolated service verifies Ed25519 and the operator's exact intent.
-- A proof alone has no effect. Only stage_review may write a terminal row.
CREATE TABLE poggle.review_proofs (
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  authority_digest text NOT NULL CHECK (authority_digest ~ '^[a-f0-9]{64}$'),
  authority_revision text NOT NULL,
  request_id uuid NOT NULL,
  session_id uuid NOT NULL,
  reviewer text NOT NULL,
  client_id text NOT NULL,
  grant_id text NOT NULL,
  installation text NOT NULL,
  action text NOT NULL CHECK (action IN ('approve','reject')),
  reason_sha bytea NOT NULL CHECK (octet_length(reason_sha)=32),
  result_sha bytea NOT NULL CHECK (octet_length(result_sha)=32),
  issued_at bigint NOT NULL CHECK (issued_at>0),
  expires_at bigint NOT NULL CHECK (expires_at=issued_at+300),
  PRIMARY KEY (workspace_id,run_id,authority_digest),
  FOREIGN KEY (workspace_id,run_id) REFERENCES poggle.eval_decisions(workspace_id,run_id)
);
REVOKE ALL ON poggle.review_proofs FROM PUBLIC;
ALTER TABLE poggle.review_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE poggle.review_proofs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON poggle.review_proofs
  USING (workspace_id=nullif(current_setting('poggle.workspace_id',true),'')::uuid)
  WITH CHECK (workspace_id=nullif(current_setting('poggle.workspace_id',true),'')::uuid
    AND NOT has_function_privilege(current_user,
      'poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)','EXECUTE')
    AND NOT pg_has_role(current_user,'poggle_runtime','MEMBER')
    AND pg_has_role(current_user,'poggle_review_attester','USAGE'));

CREATE FUNCTION poggle.confirm_review_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE issued bigint; deadline bigint; observed bigint;
BEGIN
  SELECT p.issued_at,p.expires_at INTO issued,deadline
    FROM poggle.review_proofs p JOIN poggle.eval_decisions d USING (workspace_id,run_id)
    WHERE p.workspace_id=NEW.workspace_id AND p.run_id=NEW.run_id
      AND p.authority_digest=NEW.authority_digest AND p.authority_revision=NEW.authority_revision
      AND p.request_id=NEW.request_id AND p.session_id=NEW.session_id
      AND p.reviewer=NEW.reviewer AND p.client_id=NEW.client_id AND p.grant_id=NEW.grant_id
      AND p.installation=NEW.installation AND p.action=NEW.action
      AND p.reason_sha=sha256(convert_to(NEW.reason,'UTF8'))
      AND p.result_sha=sha256(convert_to(d.result::text,'UTF8'));
  observed := floor(extract(epoch FROM clock_timestamp()));
  IF deadline IS NULL OR observed<issued OR observed>=deadline THEN
    RAISE EXCEPTION 'Unconfirmed review proof';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION poggle.confirm_review_proof() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER verify_review_proof AFTER INSERT ON poggle.eval_reviews
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION poggle.confirm_review_proof();
