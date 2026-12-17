-- A read before append can go stale. Validate all replay keys under the
-- allocator's session lock before inserting any sibling or firing any trigger.
-- The caller is the ingest service. It supplies normalized, sanitized rows.
CREATE FUNCTION public.append_session_events_checked(
  p_workspace_id uuid, p_session_id uuid, p_events jsonb
) RETURNS SETOF public.session_events
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  item jsonb;
  saved public.session_events%ROWTYPE;
  expected_inserts integer;
  inserted bigint;
BEGIN
  IF jsonb_typeof(p_events) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid relay batch' USING ERRCODE = 'P4002';
  END IF;
  expected_inserts := jsonb_array_length(p_events);
  IF expected_inserts NOT BETWEEN 1 AND 200 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_events) AS t(e)
    WHERE e->>'client_event_id' IS NOT NULL
    GROUP BY e->>'client_event_id'
    HAVING count(*) > 1 OR e->>'client_event_id' = ''
  ) THEN
    RAISE EXCEPTION 'Invalid relay batch' USING ERRCODE = 'P4002';
  END IF;

  PERFORM 1 FROM public.agent_sessions
    WHERE id = p_session_id AND workspace_id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session unavailable' USING ERRCODE = 'P4002';
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_events) LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR
       jsonb_typeof(item->'incomplete') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'Missing relay evidence' USING ERRCODE = 'P4002';
    END IF;
    IF item->>'client_event_id' IS NULL THEN CONTINUE; END IF;
    SELECT * INTO saved FROM public.session_events
      WHERE session_id = p_session_id AND client_event_id = item->>'client_event_id'
      FOR SHARE;
    IF NOT FOUND THEN CONTINUE; END IF;
    expected_inserts := expected_inserts - 1;

    IF saved.workspace_id <> p_workspace_id OR saved.redacted_at IS NOT NULL
       OR item->'incomplete' = 'true'::jsonb
       OR saved.payload->'truncated' = 'true'::jsonb
       OR saved.payload->'redaction_error' = 'true'::jsonb THEN
      RAISE EXCEPTION 'Unverifiable replay' USING ERRCODE = 'P4002';
    END IF;

    -- Keep in step with relay_replay.ts. Object order is immaterial. Array
    -- order matters. Only a caller supplied occurrence time identifies work.
    IF jsonb_build_object(
         'event_type', saved.event_type, 'summary', saved.summary,
         'payload', saved.payload, 'actor', saved.actor, 'files', saved.files,
         'importance', saved.importance, 'tool_name', saved.tool_name,
         'tokens_in', saved.tokens_in, 'tokens_out', saved.tokens_out,
         'cost_usd', saved.cost_usd, 'client_event_id', saved.client_event_id
       ) IS DISTINCT FROM ((item - 'incomplete' - 'occurred_at') ||
          jsonb_build_object('tool_name', nullif(item->>'tool_name', '')))
       OR (item ? 'occurred_at' AND
           saved.occurred_at IS DISTINCT FROM (item->>'occurred_at')::timestamptz) THEN
      RAISE EXCEPTION 'Conflicting replay' USING ERRCODE = 'P4001';
    END IF;
  END LOOP;

  -- The allocator ignores the transient incomplete flag. Its inserts,
  -- counters and outbox rows roll back together on any unexpected skip.
  RETURN QUERY SELECT * FROM public.append_session_events(p_session_id, p_events);
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted <> expected_inserts THEN
    RAISE EXCEPTION 'Unverified insert count' USING ERRCODE = 'P4002';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.append_session_events_checked(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_session_events_checked(uuid, uuid, jsonb) TO service_role;
-- Only the checked function's owner should invoke the old allocator.
REVOKE EXECUTE ON FUNCTION public.append_session_events(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
