-- Enroll canonical Ed25519 SPKI, independently of the receipt signing service.
CREATE TABLE poggle.review_operators (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  spki bytea NOT NULL CHECK (octet_length(spki)=44 AND
    substring(spki FROM 1 FOR 12)=decode('302a300506032b6570032100','hex')),
  organization text NOT NULL,
  installation text NOT NULL,
  reviewer text NOT NULL,
  withdrawn_at timestamptz,
  PRIMARY KEY(workspace_id,spki)
);
REVOKE ALL ON poggle.review_operators FROM PUBLIC;
ALTER TABLE poggle.review_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE poggle.review_operators FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON poggle.review_operators
  USING (workspace_id=nullif(current_setting('poggle.workspace_id',true),'')::uuid);
CREATE TRIGGER withdraw_only BEFORE UPDATE OR DELETE ON poggle.review_operators
  FOR EACH ROW EXECUTE FUNCTION poggle.withdraw_only();

-- Prior proofs remain for audit. The attester checks the signature. The
-- database pins enrollment and retains the exact bytes for offline inspection.
ALTER TABLE poggle.review_proofs
  ADD COLUMN operator_spki bytea,
  ADD COLUMN intent_message bytea,
  ADD COLUMN intent_signature bytea;
ALTER TABLE poggle.review_proofs ADD CONSTRAINT signed_intent CHECK (
  operator_spki IS NOT NULL AND octet_length(operator_spki)=44 AND
  intent_message IS NOT NULL AND octet_length(intent_message) BETWEEN 1 AND 65536 AND
  intent_signature IS NOT NULL AND octet_length(intent_signature)=64 AND
  key_fingerprint IS NOT NULL AND key_fingerprint<>encode(sha256(operator_spki),'hex')
) NOT VALID;

-- Keep a valid signed message from being attached to different columns
-- by a faulty proof writer. Ed25519 verification stays with the attester.
CREATE FUNCTION poggle.bind_intent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m jsonb; decision jsonb;
BEGIN
  m := convert_from(NEW.intent_message,'UTF8')::jsonb;
  SELECT result INTO STRICT decision FROM poggle.eval_decisions
    WHERE workspace_id=NEW.workspace_id AND run_id=NEW.run_id;
  IF (m @> jsonb_build_object(
        'type','poggle.review.intent.v1','workspace',NEW.workspace_id,'run',NEW.run_id,
        'organization',NEW.key_context->>'organization','installation',NEW.installation,
        'issuer',NEW.key_context->>'iss','audience',NEW.key_context->>'aud',
        'environment',NEW.key_context->>'environment','reviewer',NEW.reviewer,
        'session',NEW.session_id,'client',NEW.client_id,'grant',NEW.grant_id,
        'request',NEW.request_id,'action',NEW.action,'authority',NEW.authority_revision,
        'digest',NEW.authority_digest,'expiresAt',NEW.expires_at,
        'operation',decision->>'operation','subject',decision->>'subject',
        'revision',decision->>'subject_revision','suite',decision->>'suite_digest',
        'receiptSha256',encode(sha256(convert_to(decision->>'receipt','UTF8')),'hex'))
      AND sha256(convert_to(m->>'reason','UTF8'))=NEW.reason_sha
      AND sha256(convert_to(decision::text,'UTF8'))=NEW.result_sha) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unconfirmed operator command';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION poggle.bind_intent() FROM PUBLIC;
CREATE TRIGGER bind_intent BEFORE INSERT ON poggle.review_proofs
  FOR EACH ROW EXECUTE FUNCTION poggle.bind_intent();

CREATE FUNCTION poggle.pin_operator(w uuid, run uuid, digest text, expected_key bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM poggle.review_proofs p JOIN poggle.review_operators o
    ON o.workspace_id=p.workspace_id AND o.spki=p.operator_spki
      AND o.organization=p.key_context->>'organization' AND o.installation=p.installation
      AND o.reviewer=p.reviewer AND o.withdrawn_at IS NULL
    WHERE p.workspace_id=w AND p.run_id=run AND p.authority_digest=digest
      AND (expected_key IS NULL OR p.operator_spki=expected_key)
    FOR SHARE OF o;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION poggle.pin_operator(uuid,uuid,text,bytea) FROM PUBLIC;

CREATE FUNCTION poggle.confirm_operator() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT poggle.pin_operator(NEW.workspace_id,NEW.run_id,NEW.authority_digest,NULL) THEN
    RAISE EXCEPTION 'Unconfirmed review proof';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION poggle.confirm_operator() FROM PUBLIC;
-- Alphabetical order places this wait before verify_review_proof samples time.
CREATE CONSTRAINT TRIGGER verify_review_operator AFTER INSERT ON poggle.eval_reviews
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION poggle.confirm_operator();
