-- Internal projection. Derive the dependency set from each immutable version.
-- No caller supplied grant list. UNION terminates even on cyclic historical data.
CREATE FUNCTION poggle.review_dependencies(doc jsonb, op uuid, reviewer_grant text)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
  WITH RECURSIVE target AS (
    SELECT x FROM jsonb_array_elements(doc->'operations') x
      WHERE lower(x->>'operation')=op::text
  ), grants AS MATERIALIZED (
    SELECT g FROM jsonb_array_elements(doc->'grants') g
  ), path(id) AS (
    SELECT unnest(ARRAY[reviewer_grant,x->>'submitterGrant']) FROM target
    UNION
    SELECT g->>'parent' FROM path JOIN grants ON g->>'id'=path.id
      WHERE g->>'parent' IS NOT NULL
  ), linked AS (
    SELECT g FROM grants JOIN path ON g->>'id'=path.id
  ), authors AS (
    SELECT c FROM target CROSS JOIN LATERAL jsonb_array_elements(x->'contributors') c
  ), people(id) AS (
    SELECT g->>'holder' FROM linked
    UNION SELECT c->>'principal' FROM authors
    UNION SELECT jsonb_array_elements_text(c->'ancestors') FROM authors
  ), identities AS (
    SELECT p FROM jsonb_array_elements(doc->'principals') p
      WHERE p->>'id' IN (SELECT id FROM people)
  )
  SELECT CASE WHEN (SELECT count(*) FROM target)=1
    AND (SELECT count(*) FROM linked)=(SELECT count(*) FROM path)
    AND (SELECT count(*) FROM identities)=(SELECT count(*) FROM people)
    THEN jsonb_build_array(doc->'version',doc->'workspace',doc->'installation',doc->'organization',
      (SELECT x FROM target),
      (SELECT jsonb_agg(g ORDER BY g) FROM linked),
      (SELECT jsonb_agg(p ORDER BY p) FROM identities))
    END
$$;
REVOKE ALL ON FUNCTION poggle.review_dependencies(jsonb,uuid,text) FROM PUBLIC;

-- Caller first locks the head and stop. Report continuity only for the exact
-- recorded approval. No history, key material or reviewer reason is returned.
CREATE FUNCTION poggle.approval_continuity(w uuid, run uuid, expected text, fp text, ctx jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE first_rev bigint; last_rev bigint; old_gen bigint; gen bigint; op uuid;
  prior_at bigint; prior_until bigint; sampled bigint; deadline bigint; changed boolean;
  reviewer_grant text; original jsonb; observed jsonb; item record; seen integer := 0;
BEGIN
  IF w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RETURN 'hold';
  END IF;
  SELECT split_part(r.authority_revision,'/',1)::bigint,split_part(r.authority_revision,'/',2)::bigint,
         h.revision,s.generation,d.operation,r.grant_id
    INTO first_rev,old_gen,last_rev,gen,op,reviewer_grant
    FROM poggle.eval_reviews r
    JOIN poggle.review_proofs p USING(workspace_id,run_id,authority_digest)
    JOIN poggle.eval_decisions d USING(workspace_id,run_id)
    JOIN poggle.authority_heads h USING(workspace_id)
    JOIN poggle.authority_stops s USING(workspace_id)
    WHERE r.workspace_id=w AND r.run_id=run AND r.action='approve'
      AND p.operator_spki IS NOT NULL AND p.key_fingerprint=fp AND p.key_context=ctx
      AND NOT s.stopped AND h.revision::text || '/' || s.generation::text=expected;
  IF NOT FOUND OR last_rev<first_rev OR last_rev-first_rev>31 THEN RETURN 'hold'; END IF;
  changed := gen<>old_gen;
  FOR item IN SELECT revision,document FROM poggle.authority_versions
      WHERE workspace_id=w AND revision BETWEEN first_rev AND last_rev ORDER BY revision LOOP
    IF item.revision<>first_rev+seen THEN RETURN 'hold'; END IF;
    -- A later complete snapshot cannot fill a gap in a prior observation.
    IF (jsonb_typeof(item.document->'observedAt')='number'
        AND item.document->>'observedAt' ~ '^[1-9][0-9]{0,14}$'
        AND jsonb_typeof(item.document->'validUntil')='number'
        AND item.document->>'validUntil' ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
      RETURN 'hold';
    END IF;
    sampled := (item.document->>'observedAt')::bigint;
    deadline := (item.document->>'validUntil')::bigint;
    IF sampled>extract(epoch FROM clock_timestamp()) OR deadline<=sampled OR deadline>sampled+300
       OR sampled<prior_at OR sampled>prior_until THEN RETURN 'hold'; END IF;
    prior_at := sampled;
    prior_until := deadline;
    observed := poggle.review_dependencies(item.document,op,reviewer_grant);
    IF observed IS NULL THEN RETURN 'hold'; END IF;
    IF seen=0 THEN original := observed;
    ELSIF observed<>original THEN changed := true;
    END IF;
    seen := seen+1;
  END LOOP;
  IF seen<>last_rev-first_rev+1 THEN RETURN 'hold'; END IF;
  RETURN CASE WHEN changed THEN 'reopen' ELSE 'current' END;
END;
$$;
REVOKE ALL ON FUNCTION poggle.approval_continuity(uuid,uuid,text,text,jsonb) FROM PUBLIC;
