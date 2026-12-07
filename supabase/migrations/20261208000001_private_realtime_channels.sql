-- =============================================================================
-- Private Realtime channels: RLS is the boundary for presence, broadcast and
-- Yjs, whichever sign-in is on.
-- Migration: 20261208000001_private_realtime_channels.sql
--
-- Every channel Poggle opens is private (src/lib/realtime/topics.ts), so
-- Supabase Realtime authorizes each join, presence track and broadcast by
-- running the caller's token through the policies below on realtime.messages.
--
--   read  (receive broadcast and presence): a member of the workspace that
--         owns the topic's record.
--   write (send broadcast, track presence): presence needs membership;
--         broadcast needs a role that can write (note edits and Yjs updates);
--         server-only topics (operator runs, project session events, the
--         activity feed) take no writes from end users at all.
--
-- Both halves also pass through public.identity_token_allowed(), so with Sign
-- in with Admetos on, only a token Poggle minted for a live Admetos session is
-- accepted, exactly as on every table. The anon role has no policy: refused.
-- The server's service role bypasses RLS and keeps broadcasting.
--
-- Operator step, once per project: Realtime settings, turn OFF "Allow public
-- access" so a public channel with the same topic name cannot be opened with
-- the anon key. Until then these policies guard private channels only.
-- =============================================================================

-- The workspace that owns a topic's record, or NULL for a topic Poggle does not
-- use, a malformed id, or a record that does not exist.
CREATE OR REPLACE FUNCTION public.realtime_topic_workspace(p_topic text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kind text;
  v_raw  text;
  v_id   uuid;
BEGIN
  IF p_topic IS NULL OR position(':' IN p_topic) = 0 THEN
    RETURN NULL;
  END IF;
  v_kind := split_part(p_topic, ':', 1);
  v_raw  := lower(substr(p_topic, length(v_kind) + 2));
  IF v_raw !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  v_id := v_raw::uuid;

  IF v_kind IN ('note_edits', 'note_presence', 'note_crdt', 'note_crdt_awareness') THEN
    RETURN (SELECT b.workspace_id FROM public.notes n JOIN public.boxes b ON b.id = n.box_id WHERE n.id = v_id);
  ELSIF v_kind = 'branch_presence' THEN
    RETURN (SELECT d.workspace_id FROM public.draft_branches d WHERE d.id = v_id);
  ELSIF v_kind IN ('branch_presence_list', 'activity_feed') THEN
    RETURN (SELECT w.id FROM public.workspaces w WHERE w.id = v_id);
  ELSIF v_kind = 'operator_run' THEN
    RETURN (SELECT r.workspace_id FROM public.workspace_operator_runs r WHERE r.id = v_id);
  ELSIF v_kind = 'project' THEN
    RETURN (SELECT p.workspace_id FROM public.projects p WHERE p.id = v_id);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.realtime_topic_workspace(text) FROM public;
GRANT EXECUTE ON FUNCTION public.realtime_topic_workspace(text) TO authenticated, service_role;

-- Whether the caller may read (p_write = false) or write (p_write = true) on a
-- topic, for one Realtime extension ('broadcast' or 'presence').
CREATE OR REPLACE FUNCTION public.realtime_topic_allowed(p_topic text, p_extension text, p_write boolean)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kind      text := split_part(COALESCE(p_topic, ''), ':', 1);
  v_workspace uuid := public.realtime_topic_workspace(p_topic);
BEGIN
  IF v_workspace IS NULL OR NOT public.owns_workspace(v_workspace) THEN
    RETURN false;
  END IF;
  IF NOT p_write THEN
    RETURN true;
  END IF;
  IF p_extension = 'presence' THEN
    RETURN v_kind IN ('note_presence', 'note_crdt_awareness', 'branch_presence', 'branch_presence_list');
  END IF;
  IF p_extension = 'broadcast' THEN
    RETURN v_kind IN ('note_edits', 'note_crdt') AND public.can_write_workspace(v_workspace);
  END IF;
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.realtime_topic_allowed(text, text, boolean) FROM public;
GRANT EXECUTE ON FUNCTION public.realtime_topic_allowed(text, text, boolean) TO authenticated, service_role;

DROP POLICY IF EXISTS poggle_realtime_read ON realtime.messages;
CREATE POLICY poggle_realtime_read
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.identity_token_allowed())
    AND public.realtime_topic_allowed((SELECT realtime.topic()), extension, false)
  );

DROP POLICY IF EXISTS poggle_realtime_write ON realtime.messages;
CREATE POLICY poggle_realtime_write
  ON realtime.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT public.identity_token_allowed())
    AND public.realtime_topic_allowed((SELECT realtime.topic()), extension, true)
  );
