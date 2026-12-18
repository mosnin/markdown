-- One enrollment per physical key per workspace. Rotation requires new material.
CREATE TABLE poggle.review_keys (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces(workspace_id),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  installation text NOT NULL CHECK (btrim(installation)<>''),
  context jsonb NOT NULL CHECK (jsonb_typeof(context)='object'
    AND context ?& ARRAY['organization','iss','aud','environment','kid']),
  enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  PRIMARY KEY (workspace_id,fingerprint)
);
REVOKE ALL ON poggle.review_keys FROM PUBLIC;
ALTER TABLE poggle.review_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE poggle.review_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON poggle.review_keys
  USING (workspace_id=nullif(current_setting('poggle.workspace_id',true),'')::uuid);

CREATE FUNCTION poggle.withdraw_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL
     AND (to_jsonb(NEW)-'withdrawn_at')=(to_jsonb(OLD)-'withdrawn_at') THEN
    NEW.withdrawn_at := clock_timestamp();
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Review key enrollment is immutable';
END;
$$;
REVOKE ALL ON FUNCTION poggle.withdraw_only() FROM PUBLIC;
CREATE TRIGGER withdraw_only BEFORE UPDATE OR DELETE ON poggle.review_keys
  FOR EACH ROW EXECUTE FUNCTION poggle.withdraw_only();

-- Old proofs stay readable for audit but cannot authorize another review.
ALTER TABLE poggle.review_proofs ADD COLUMN key_fingerprint text, ADD COLUMN key_context jsonb;

CREATE FUNCTION poggle.review_key_current(w uuid, inst text, fp text, ctx jsonb, pin boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RETURN false;
  END IF;
  IF pin THEN
    PERFORM 1 FROM poggle.review_keys
      WHERE workspace_id=w AND fingerprint=fp AND installation=inst AND context=ctx
        AND withdrawn_at IS NULL FOR SHARE;
  ELSE
    PERFORM 1 FROM poggle.review_keys
      WHERE workspace_id=w AND fingerprint=fp AND installation=inst AND context=ctx
        AND withdrawn_at IS NULL;
  END IF;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION poggle.review_key_current(uuid,text,text,jsonb,boolean) FROM PUBLIC;

CREATE FUNCTION poggle.pin_proof_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT poggle.review_key_current(NEW.workspace_id,NEW.installation,
      NEW.key_fingerprint,NEW.key_context,true) THEN
    RAISE EXCEPTION 'Unconfirmed review key';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION poggle.pin_proof_key() FROM PUBLIC;
CREATE TRIGGER pin_proof_key BEFORE INSERT ON poggle.review_proofs
  FOR EACH ROW EXECUTE FUNCTION poggle.pin_proof_key();

-- Lock before sampling expiry. A withdrawal already in progress must resolve
-- before a staged review can commit, even for a direct stage_review caller.
CREATE OR REPLACE FUNCTION poggle.confirm_review_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE issued bigint; deadline bigint; observed bigint; sampled timestamptz;
  authority jsonb; doc jsonb; binding jsonb; submitter_grant text;
BEGIN
  SELECT p.issued_at,p.expires_at INTO issued,deadline
    FROM poggle.review_proofs p JOIN poggle.eval_decisions d USING (workspace_id,run_id)
    JOIN poggle.review_keys k ON k.workspace_id=p.workspace_id AND k.installation=p.installation
      AND k.fingerprint=p.key_fingerprint AND k.context=p.key_context AND k.withdrawn_at IS NULL
    WHERE p.workspace_id=NEW.workspace_id AND p.run_id=NEW.run_id
      AND p.authority_digest=NEW.authority_digest AND p.authority_revision=NEW.authority_revision
      AND p.request_id=NEW.request_id AND p.session_id=NEW.session_id
      AND p.reviewer=NEW.reviewer AND p.client_id=NEW.client_id AND p.grant_id=NEW.grant_id
      AND p.installation=NEW.installation AND p.action=NEW.action
      AND p.reason_sha=sha256(convert_to(NEW.reason,'UTF8'))
      AND p.result_sha=sha256(convert_to(d.result::text,'UTF8')) FOR SHARE OF k;
  -- The earlier session trigger and stage_review may predate the key wait.
  -- Their locks stabilize the rows, but none of them stop the clock.
  sampled := clock_timestamp();
  observed := floor(extract(epoch FROM sampled));
  IF deadline IS NULL OR observed<issued OR observed>=deadline THEN
    RAISE EXCEPTION 'Unconfirmed review proof';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM poggle.review_sessions s
      WHERE s.workspace_id=NEW.workspace_id AND s.session_id=NEW.session_id
        AND s.revoked_at IS NULL AND s.issued_at<=sampled AND sampled<s.expires_at
        AND sampled<poggle.fresh_until(s.workspace_id,s.session_id)
  ) THEN
    RAISE EXCEPTION 'Unconfirmed review session';
  END IF;
  authority := poggle.local_authority(NEW.workspace_id,false);
  doc := authority->'document';
  SELECT submission_origin->'binding',submission_origin#>>'{history,submitterGrant}'
    INTO STRICT binding,submitter_grant FROM poggle.eval_decisions
    WHERE workspace_id=NEW.workspace_id AND run_id=NEW.run_id;
  IF (authority->>'revision'=NEW.authority_revision AND authority->'stopped'='false'::jsonb
      AND observed<(doc->>'validUntil')::bigint
      AND EXISTS (SELECT 1 FROM poggle.api_tokens t WHERE t.workspace_id=NEW.workspace_id
        AND t.digest=binding->>'submitterTokenDigest' AND t.revoked_at IS NULL
        AND sampled<t.expires_at)) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unconfirmed review authority';
  END IF;
  PERFORM poggle.review_chain(doc,submitter_grant,binding->>'clientId','evals:verify',observed);
  PERFORM poggle.review_chain(doc,NEW.grant_id,NEW.client_id,'evals:review',observed);
  RETURN NULL;
END;
$$;
