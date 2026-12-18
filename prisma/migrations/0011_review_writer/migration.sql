-- Apply atomically while review traffic is held. Remove the old grant on
-- upgrade even when the optional writer setup script has not been rerun.
DO $$
BEGIN
  IF to_regrole('poggle_review_writer') IS NOT NULL THEN
    REVOKE INSERT ON poggle.eval_reviews FROM poggle_review_writer;
  END IF;
END $$;

-- Resolve aliases to canonical IDs at every hop. A missing or ambiguous
-- holder/grant fails SELECT STRICT. Limit work even on malformed snapshots.
CREATE FUNCTION poggle.review_chain(doc jsonb, leaf text, client text, permission text, at_sec bigint)
RETURNS text[] LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE ref text := leaf; g jsonb; person jsonb; ids text[] := '{}';
BEGIN
  LOOP
    SELECT value INTO STRICT g FROM jsonb_array_elements(doc->'grants') WHERE value->>'id'=ref;
    SELECT value INTO STRICT person FROM jsonb_array_elements(doc->'principals')
      WHERE value->>'id'=g->>'holder' OR (value->'aliases') ? (g->>'holder');
    IF (person->>'status'='active' AND length(person->>'id')>0
        AND NOT (person->>'id'=ANY(ids)) AND cardinality(ids)<65
        AND g->'revoked'='false'::jsonb AND (g->'scopes') @> jsonb_build_array(permission)
        AND (g->>'notBefore')::bigint<=at_sec AND (g->>'expiresAt')::bigint>at_sec
        AND (cardinality(ids)>0 OR (g->>'clientId'=client AND
          (permission<>'evals:review' OR person->>'kind'='human')))) IS NOT TRUE THEN
      RAISE EXCEPTION 'Unconfirmed delegation';
    END IF;
    ids := array_append(ids,person->>'id');
    EXIT WHEN g->'parent'='null'::jsonb;
    ref := g->>'parent';
  END LOOP;
  RETURN ids;
END;
$$;
REVOKE ALL ON FUNCTION poggle.review_chain(jsonb,text,text,text,bigint) FROM PUBLIC;

-- The trusted service still verifies the signed receipt and computes the
-- audit digest. Never persist or return the session credential digest.
CREATE FUNCTION poggle.stage_review(w uuid, run uuid, req uuid, choice text, note text,
  who text, client text, delegation text, app text, rev text, audit text, sid uuid, credential text)
RETURNS SETOF uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  d poggle.eval_decisions%ROWTYPE;
  authority jsonb; doc jsonb; op jsonb; live jsonb; binding jsonb; history jsonb;
  authors text[]; reviewers text[]; contributor jsonb; saved jsonb; at_sec bigint;
BEGIN
  IF w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RAISE EXCEPTION 'Unconfirmed workspace';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,0));
  SELECT * INTO STRICT d FROM poggle.eval_decisions WHERE workspace_id=w AND run_id=run;
  binding := d.submission_origin->'binding';
  history := d.submission_origin->'history';
  authority := poggle.local_authority(w,true);
  doc := authority->'document';
  live := poggle.review_session(w,credential,true);
  IF (authority->>'revision'=rev AND authority->'stopped'='false'::jsonb
      AND doc->>'workspace'=w::text AND doc->>'installation'=app
      AND live->>'sessionId'=sid::text AND live->>'organization'=doc->>'organization'
      AND live->>'installation'=app AND live->>'reviewerId'=who
      AND live->>'clientId'=client AND live->>'grantId'=delegation) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unconfirmed review authority';
  END IF;
  SELECT value INTO STRICT op FROM jsonb_array_elements(doc->'operations')
    WHERE (value->>'operation')::uuid=d.operation;
  IF (poggle.evaluation_granted(w,binding->>'submitterTokenDigest',d.actor,d.client_id,
        'evals:verify',doc->>'organization')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unconfirmed submission';
  END IF;
  at_sec := floor(extract(epoch FROM clock_timestamp()));
  IF (at_sec<(doc->>'validUntil')::bigint AND at_sec<(live->>'expiresAt')::bigint
      AND d.submission_origin->'version'='1'::jsonb
      AND binding->>'organization'=doc->>'organization' AND binding->>'workspace'=w::text
      AND binding->>'actor'=d.actor AND binding->>'clientId'=d.client_id
      AND binding->>'operation'=d.operation::text AND binding->>'runId'=run::text
      AND binding->>'subject'=op->>'subject' AND binding->>'subjectRevision'=op->>'subjectRevision'
      AND binding->>'suiteDigest'=op->>'suiteDigest'
      AND binding->>'submitterTokenDigest'=op->>'submitterTokenDigest'
      AND history->>'installation'=app AND history->>'submitterGrant'=op->>'submitterGrant'
      AND history#>>'{submittedBy,0}'=d.actor AND op->>'stage'='pending'
      AND op->'superseded'='false'::jsonb AND op->'contributorsComplete'='true'::jsonb
      AND jsonb_array_length(history->'contributors')=jsonb_array_length(op->'contributors')
      AND length(d.result->>'receipt')>0 AND (choice='reject' OR d.result->>'verdict'='pass')
      AND length(btrim(note)) BETWEEN 1 AND 2000
      AND EXISTS (SELECT 1 FROM poggle.eval_revisions s WHERE s.workspace_id=w AND s.id=d.suite_id
        AND s.digest=op->>'suiteDigest' AND NOT EXISTS (SELECT 1 FROM poggle.eval_revisions newer
          WHERE newer.workspace_id=w AND newer.slug=s.slug AND newer.revision>s.revision))) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unconfirmed review target';
  END IF;
  authors := poggle.review_chain(doc,op->>'submitterGrant',d.client_id,'evals:verify',at_sec);
  reviewers := poggle.review_chain(doc,delegation,client,'evals:review',at_sec);
  IF authors[1] IS DISTINCT FROM d.actor OR reviewers[1] IS DISTINCT FROM who THEN
    RAISE EXCEPTION 'Unconfirmed principal';
  END IF;
  authors := authors || ARRAY(SELECT jsonb_array_elements_text(history->'submittedBy'));
  FOR contributor,saved IN SELECT value,history->'contributors'->(ordinality::int-1)
      FROM jsonb_array_elements(op->'contributors') WITH ORDINALITY LOOP
    IF (contributor->'lineageComplete'='true'::jsonb AND
        jsonb_build_array(contributor->'principal') || (contributor->'ancestors')=saved) IS NOT TRUE THEN
      RAISE EXCEPTION 'Unconfirmed contributors';
    END IF;
    authors := authors || ARRAY(SELECT jsonb_array_elements_text(saved));
  END LOOP;
  IF authors && reviewers OR EXISTS (SELECT 1 FROM unnest(authors) a
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(doc->'principals')
        WHERE value->>'id'=a AND value->>'status'='active')) THEN
    RAISE EXCEPTION 'Independent review required';
  END IF;
  RETURN QUERY INSERT INTO poggle.eval_reviews
    (workspace_id,run_id,request_id,action,reason,reviewer,client_id,grant_id,installation,
     authority_revision,authority_digest,session_id)
    VALUES (w,run,req,choice,note,who,client,delegation,app,rev,audit,sid)
    ON CONFLICT DO NOTHING RETURNING request_id;
END;
$$;
REVOKE ALL ON FUNCTION poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text) FROM PUBLIC;
