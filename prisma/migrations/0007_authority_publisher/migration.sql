-- Trusted directory service only. Bootstrap the installation and first head
-- separately with the emergency stop on. A publisher cannot change either.
CREATE FUNCTION poggle.publish_authority(w uuid, expected bigint, incoming bigint, doc jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  head bigint;
  prior jsonb;
  org text;
  observed bigint;
  deadline bigint;
  sampled bigint;
BEGIN
  IF w IS NULL OR w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid
     OR (expected > 0 AND incoming > expected) IS NOT TRUE
     OR (jsonb_typeof(doc)='object' AND octet_length(doc::text)<=1048576
         AND doc->>'workspace'=w::text AND doc->'version'='1'::jsonb
         AND jsonb_typeof(doc->'installation')='string' AND length(btrim(doc->>'installation'))>0
         AND jsonb_typeof(doc->'organization')='string'
         AND jsonb_typeof(doc->'observedAt')='number' AND doc->>'observedAt' ~ '^[1-9][0-9]{0,14}$'
         AND jsonb_typeof(doc->'validUntil')='number' AND doc->>'validUntil' ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE
  THEN RETURN 'invalid'; END IF;

  -- Match final review lock order. Load the immutable row in a new statement
  -- after waiting, so a concurrently committed successor is visible.
  SELECT revision INTO head FROM poggle.authority_heads WHERE workspace_id=w FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unbound'; END IF;
  SELECT document INTO STRICT prior FROM poggle.authority_versions WHERE workspace_id=w AND revision=head;
  SELECT organization INTO STRICT org FROM poggle.workspaces WHERE workspace_id=w FOR SHARE;
  IF doc->>'organization' IS DISTINCT FROM org OR prior->>'organization' IS DISTINCT FROM org
     OR prior->'installation' IS DISTINCT FROM doc->'installation' OR prior->>'workspace' IS DISTINCT FROM w::text
  THEN RETURN 'unbound'; END IF;

  -- A retry can confirm history even after expiry. Never move the head for it.
  IF incoming <= head THEN
    IF EXISTS (SELECT 1 FROM poggle.authority_versions WHERE workspace_id=w AND revision=incoming AND document=doc)
    THEN RETURN 'replayed'; END IF;
    RETURN 'conflict';
  END IF;
  IF expected<>head THEN RETURN 'conflict'; END IF;

  observed := (doc->>'observedAt')::bigint;
  deadline := (doc->>'validUntil')::bigint;
  sampled := floor(extract(epoch FROM clock_timestamp()))::bigint;
  IF observed>sampled OR observed<sampled-60 OR deadline<=sampled OR deadline>observed+300
     OR observed<coalesce((prior->>'observedAt')::bigint,0)
  THEN RETURN 'stale'; END IF;

  INSERT INTO poggle.authority_versions(workspace_id,revision,document) VALUES(w,incoming,doc);
  UPDATE poggle.authority_heads SET revision=incoming WHERE workspace_id=w AND revision=head;
  IF NOT FOUND THEN RAISE EXCEPTION 'Authority head changed'; END IF;
  -- A blocked insert or trigger may consume the remaining freshness budget.
  sampled := floor(extract(epoch FROM clock_timestamp()))::bigint;
  IF observed>sampled OR observed<sampled-60 OR deadline<=sampled
  THEN RAISE EXCEPTION 'Authority publication expired'; END IF;
  RETURN 'published';
END;
$$;
REVOKE ALL ON FUNCTION poggle.publish_authority(uuid,bigint,bigint,jsonb) FROM PUBLIC;
