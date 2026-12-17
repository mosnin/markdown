-- FOR SHARE requires update privileges. Expose only a yes/no check under
-- the migration owner, never UPDATE on tokens to the application role.
CREATE FUNCTION poggle.evaluation_granted(
  w uuid, token_hash text, principal text, client text, required_scope text, org text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE valid_until timestamptz;
BEGIN
  IF w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid
    OR required_scope NOT IN ('evals:publish','evals:verify') THEN
    RETURN false;
  END IF;
  SELECT t.expires_at INTO valid_until FROM poggle.api_tokens AS t
    JOIN poggle.workspaces AS ws ON ws.workspace_id=t.workspace_id AND ws.organization=org
    WHERE t.workspace_id=w AND t.digest=token_hash AND t.revoked_at IS NULL
      AND t.actor=principal AND t.client_id=client AND required_scope=ANY(t.scopes)
    FOR SHARE;
  -- Measure expiry after waiting for any concurrent token update.
  RETURN FOUND AND valid_until > clock_timestamp();
END;
$$;
REVOKE ALL ON FUNCTION poggle.evaluation_granted(uuid,text,text,text,text,text) FROM PUBLIC;
