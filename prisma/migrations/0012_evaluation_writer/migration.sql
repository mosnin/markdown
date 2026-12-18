-- Apply in the migration transaction with evaluation traffic held.
DO $$
BEGIN
  IF to_regrole('poggle_runtime') IS NOT NULL THEN
    REVOKE INSERT ON poggle.eval_revisions,poggle.eval_decisions FROM poggle_runtime;
  END IF;
END $$;

-- The trusted evaluator compiles graders and computes canonical digests.
-- Both entry points serialize with review and recheck the scoped credential.
CREATE FUNCTION poggle.stage_revision(w uuid, org text, token_hash text, who text, client text,
  rev integer, pin text, spec jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE saved uuid; slug_key text := spec->>'slug';
BEGIN
  IF w IS NULL OR w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,0));
  IF poggle.evaluation_granted(w,token_hash,who,client,'evals:publish',org) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  IF (slug_key ~ '^[a-z0-9][a-z0-9-]{0,59}$' AND jsonb_typeof(spec->'slug')='string'
      AND jsonb_typeof(spec->'name')='string' AND length(btrim(spec->>'name'))>0
      AND jsonb_typeof(spec->'pass_threshold')='number'
      AND (spec->>'pass_threshold')::numeric BETWEEN 0 AND 1
      AND (NOT spec ? 'baseline_pass_rate' OR (jsonb_typeof(spec->'baseline_pass_rate')='number'
        AND (spec->>'baseline_pass_rate')::numeric BETWEEN 0 AND 1))
      AND rev=(SELECT coalesce(max(revision),0)+1 FROM poggle.eval_revisions
        WHERE workspace_id=w AND slug=slug_key)
      AND jsonb_array_length(spec->'cases') BETWEEN 1 AND 500
      AND (SELECT count(DISTINCT c->>'key') FROM jsonb_array_elements(spec->'cases') c
        WHERE jsonb_typeof(c->'key')='string' AND c->>'key' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
          AND jsonb_typeof(c->'must')='boolean')=jsonb_array_length(spec->'cases')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid suite revision';
  END IF;
  INSERT INTO poggle.eval_revisions(workspace_id,slug,revision,digest,definition,case_count,actor,client_id)
    VALUES(w,slug_key,rev,pin,spec,jsonb_array_length(spec->'cases'),who,client) RETURNING id INTO saved;
  RETURN saved;
END $$;
REVOKE ALL ON FUNCTION poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb) FROM PUBLIC;

-- Match decideVerdict, including the unrounded best case and the rounded
-- baseline comparison. Never accept a partial or reordered evidence list.
CREATE FUNCTION poggle.stage_decision(w uuid, org text, token_hash text, who text, client text,
  op uuid, run uuid, suite uuid, fingerprint_hash text, body jsonb, origin jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s poggle.eval_revisions%ROWTYPE; binding jsonb := origin->'binding';
  yes_count integer; no_count integer; unknown_count integer; required_failed boolean;
  threshold_value double precision; baseline double precision; rate double precision;
  outcome text; regression boolean := false;
BEGIN
  IF w IS NULL OR w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,0));
  IF poggle.evaluation_granted(w,token_hash,who,client,'evals:verify',org) IS NOT TRUE THEN
    RETURN false;
  END IF;
  SELECT * INTO STRICT s FROM poggle.eval_revisions WHERE workspace_id=w AND id=suite;
  IF (NOT EXISTS (SELECT 1 FROM poggle.eval_revisions WHERE workspace_id=w AND slug=s.slug AND revision>s.revision)
      AND body->>'workspace'=w::text AND lower(body->>'operation')=op::text AND body->>'run_id'=run::text
      AND body->>'suite_digest'=s.digest AND body#>>'{suite,id}'=suite::text
      AND body#>>'{suite,slug}'=s.slug AND body#>'{suite,revision}'=to_jsonb(s.revision)
      AND body#>'{suite,name}'=s.definition->'name'
      AND (NOT (body->'suite' ? 'pass_threshold') OR body#>'{suite,pass_threshold}'=s.definition->'pass_threshold')
      AND (NOT body ? 'receipt' OR (jsonb_typeof(body->'receipt')='string' AND length(body->>'receipt')>0
        AND body->'suite' ? 'pass_threshold'))
      AND jsonb_typeof(body->'subject')='string' AND length(btrim(body->>'subject'))>0
      AND jsonb_typeof(body->'subject_revision')='string' AND body->>'subject_revision' ~ '^[a-f0-9]{64}$'
      AND binding->>'organization'=org AND binding->>'submitterTokenDigest'=token_hash
      AND binding->'operation'=body->'operation' AND binding->'workspace'=body->'workspace'
      AND binding->'subject'=body->'subject' AND binding->'subjectRevision'=body->'subject_revision'
      AND binding->>'suiteDigest'=s.digest AND origin ? 'history'
      AND jsonb_array_length(body->'evidence')=s.case_count) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unconfirmed decision target';
  END IF;
  SELECT count(*) FILTER (WHERE e->>'result'='pass'), count(*) FILTER (WHERE e->>'result'='fail'),
         count(*) FILTER (WHERE e->>'result'='neutral'), bool_or(e->>'result'='fail' AND e->'must'='true'::jsonb)
    INTO yes_count,no_count,unknown_count,required_failed
    FROM jsonb_array_elements(body->'evidence') WITH ORDINALITY AS evidence(e,i)
    JOIN jsonb_array_elements(s.definition->'cases') WITH ORDINALITY AS cases(c,i) USING(i)
    WHERE e->'case'=c->'key' AND e->'must'=c->'must'
      AND jsonb_typeof(e->'detail')='string' AND e->>'grader'=coalesce(c#>>'{grader,kind}','equals');
  IF yes_count+no_count+unknown_count<>s.case_count THEN
    RAISE EXCEPTION 'Incomplete decision evidence';
  END IF;
  threshold_value := (s.definition->>'pass_threshold')::double precision;
  baseline := (s.definition->>'baseline_pass_rate')::double precision;
  rate := floor(yes_count::double precision/nullif(yes_count+no_count,0)*10000+0.5)/10000;
  IF required_failed OR (yes_count+unknown_count)::double precision/s.case_count<threshold_value THEN
    outcome := 'fail';
  ELSIF unknown_count>0 THEN outcome := 'hold';
  ELSIF rate<threshold_value THEN outcome := 'fail';
  ELSIF rate<baseline THEN outcome := 'hold'; regression := true;
  ELSE outcome := 'pass';
  END IF;
  IF (body->'total'=to_jsonb(s.case_count) AND body->'passed'=to_jsonb(yes_count)
      AND body->'failed'=to_jsonb(no_count) AND body->'unevaluable'=to_jsonb(unknown_count)
      AND body->'pass_rate'=coalesce(to_jsonb(rate),'null'::jsonb)
      AND body->'baseline_pass_rate'=coalesce(s.definition->'baseline_pass_rate','null'::jsonb)
      AND body->'regressed'=to_jsonb(regression) AND body->>'verdict'=outcome
      AND body->>'gate_verdict'=CASE outcome WHEN 'pass' THEN 'go' WHEN 'fail' THEN 'stop' ELSE 'hold' END
      AND jsonb_array_length(body->'reasons')>0) IS NOT TRUE THEN
    RAISE EXCEPTION 'Contradictory decision';
  END IF;
  INSERT INTO poggle.eval_decisions
    (workspace_id,operation,run_id,suite_id,actor,client_id,fingerprint,result,submission_origin)
    VALUES(w,op,run,suite,who,client,fingerprint_hash,body,origin);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb) FROM PUBLIC;
