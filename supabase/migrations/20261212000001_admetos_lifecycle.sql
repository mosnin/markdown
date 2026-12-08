-- =============================================================================
-- Admetos org and agent lifecycle, and erasure on the first person.erased
-- Migration: 20261212000001_admetos_lifecycle.sql
--
-- Poggle consumes, besides the member events (src/lib/admetos/inbound.ts):
--
--   com.admetos.accounts.installation.removed (appId poggle)
--   com.admetos.accounts.organization.deleted
--   com.admetos.accounts.agent.revoked
--   com.admetos.govern.agent.status_changed
--   com.admetos.govern.agent.deleted
--
-- Admetos's events spec says the two org events cannot reach the app being
-- removed or the apps of a deleted workspace (the grant is gone when the event
-- fans out). Poggle handles them anyway, so the effect is right if one is ever
-- delivered.
--
--   - admetos_org_ends: an org that uninstalled Poggle or was deleted. Its
--     Admetos tokens, agents' and people's, are refused while the row exists.
--     A sign-in through the org deletes an uninstall row (Admetos only issues
--     that token while Poggle is installed); nothing deletes a deletion.
--   - admetos_agent_blocks: an Admetos agent whose tokens are refused for an
--     org. revoked (Accounts' operator kill switch) and govern_deleted are for
--     good; govern_status lasts until a newer Govern status of active. `at` is
--     the envelope time of the event that set it.
--   - admetos_apply_org_ended: one transaction. Both reasons revoke the
--     Admetos sessions of everyone whose sign-in was for the org. A deletion
--     also ends their memberships in the org's workspaces (except a workspace
--     they own) and clears the org from their identity links.
--   - admetos_apply_agent_change: one transaction, with the ordering above.
--   - admetos_identities.erased_at, and admetos_apply_person_erased replaced:
--     the person deleted their Admetos account, so the first person.erased,
--     from any org, erases Poggle's copy of them. It no longer waits for the
--     last org or for workspaces someone else owns. erased_at refuses any
--     later sign-in before the org link could be filled in again.
--
-- All closed to every role but the service role.
-- =============================================================================

ALTER TABLE public.admetos_identities ADD COLUMN IF NOT EXISTS erased_at timestamptz;

CREATE TABLE public.admetos_org_ends (
  org_id   text        PRIMARY KEY,
  reason   text        NOT NULL CHECK (reason IN ('installation_removed', 'organization_deleted')),
  ended_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admetos_org_ends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_org_ends FROM anon, authenticated;
SELECT public.apply_identity_gate('public.admetos_org_ends'::regclass);

CREATE TABLE public.admetos_agent_blocks (
  org_id   text        NOT NULL,
  agent_id text        NOT NULL,
  reason   text        NOT NULL CHECK (reason IN ('revoked', 'govern_deleted', 'govern_status')),
  at       timestamptz NOT NULL,
  PRIMARY KEY (org_id, agent_id)
);

ALTER TABLE public.admetos_agent_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_agent_blocks FROM anon, authenticated;
SELECT public.apply_identity_gate('public.admetos_agent_blocks'::regclass);

-- ---------------------------------------------------------------------------
-- The org uninstalled Poggle (installation_removed) or was deleted
-- (organization_deleted). Returns {outcome, sessions, memberships, links};
-- outcome is 'duplicate' or 'applied'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admetos_apply_org_ended(
  p_issuer   text,
  p_org_id   text,
  p_event_id text,
  p_type     text,
  p_reason   text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inserted   integer;
  v_org_ws   uuid[];
  v_users    uuid[];
  v_sessions integer := 0;
  v_members  integer := 0;
  v_links    integer := 0;
  v_ws       uuid;
BEGIN
  IF p_reason NOT IN ('installation_removed', 'organization_deleted') THEN
    RAISE EXCEPTION 'admetos_apply_org_ended: bad arguments';
  END IF;

  INSERT INTO public.admetos_inbound_events (org_id, event_id, type)
  VALUES (p_org_id, p_event_id, left(p_type, 200))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN
    RETURN jsonb_build_object('outcome', 'duplicate');
  END IF;

  -- A deletion is never downgraded to an uninstall.
  INSERT INTO public.admetos_org_ends (org_id, reason, ended_at)
  VALUES (p_org_id, p_reason, now())
  ON CONFLICT (org_id) DO UPDATE
     SET reason = CASE WHEN admetos_org_ends.reason = 'organization_deleted'
                       THEN admetos_org_ends.reason ELSE excluded.reason END,
         ended_at = now();

  -- The org's workspaces and the people whose sign-in was for it, before any change.
  SELECT coalesce(array_agg(w.id), '{}') INTO v_org_ws
    FROM public.workspaces w
   WHERE w.owner_id IN (
     SELECT i.user_id FROM public.admetos_identities i
      WHERE i.issuer = p_issuer AND i.org_id = p_org_id AND i.org_role IN ('owner', 'admin')
   );
  SELECT coalesce(array_agg(i.user_id), '{}') INTO v_users
    FROM public.admetos_identities i
   WHERE i.issuer = p_issuer AND i.org_id = p_org_id;

  UPDATE public.admetos_sessions
     SET revoked_at = now()
   WHERE user_id = ANY (v_users) AND issuer = p_issuer AND revoked_at IS NULL;
  GET DIAGNOSTICS v_sessions = ROW_COUNT;

  IF p_reason = 'organization_deleted' THEN
    DELETE FROM public.workspace_memberships m
     USING public.workspaces w
     WHERE w.id = m.workspace_id
       AND m.user_id = ANY (v_users)
       AND m.workspace_id = ANY (v_org_ws)
       AND w.owner_id <> m.user_id;
    GET DIAGNOSTICS v_members = ROW_COUNT;

    UPDATE public.admetos_identities
       SET org_id = NULL, org_slug = NULL, org_name = NULL, org_role = NULL, org_synced_at = now()
     WHERE issuer = p_issuer AND org_id = p_org_id;
    GET DIAGNOSTICS v_links = ROW_COUNT;
  END IF;

  FOR v_ws IN SELECT DISTINCT unnest(v_org_ws) LOOP
    INSERT INTO public.audit_events (workspace_id, actor_type, actor_id, object_type, object_id, event_type, metadata)
    VALUES (v_ws, 'system', 'admetos', 'workspace', v_ws::text,
            CASE WHEN p_reason = 'organization_deleted' THEN 'org.deleted' ELSE 'org.uninstalled' END,
            jsonb_build_object('via', 'accounts', 'org', p_org_id, 'sessions', v_sessions,
                               'memberships', v_members, 'event_id', p_event_id));
  END LOOP;

  RETURN jsonb_build_object('outcome', 'applied', 'sessions', v_sessions,
                            'memberships', v_members, 'links', v_links);
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_apply_org_ended(text, text, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_apply_org_ended(text, text, text, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- An agent stopped (p_kind 'agent_stopped', p_block revoked / govern_deleted /
-- govern_status) or reactivated by Govern (p_kind 'agent_active'). Returns
-- {outcome}: 'duplicate', 'applied', or 'unchanged' (an older event, or a
-- block it may not lift or replace).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admetos_apply_agent_change(
  p_org_id   text,
  p_event_id text,
  p_type     text,
  p_kind     text,
  p_agent_id text,
  p_block    text,
  p_at       timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inserted integer;
  v_reason text;
  v_at     timestamptz;
BEGIN
  IF p_kind NOT IN ('agent_stopped', 'agent_active')
     OR (p_kind = 'agent_stopped' AND p_block NOT IN ('revoked', 'govern_deleted', 'govern_status')) THEN
    RAISE EXCEPTION 'admetos_apply_agent_change: bad arguments';
  END IF;

  INSERT INTO public.admetos_inbound_events (org_id, event_id, type)
  VALUES (p_org_id, p_event_id, left(p_type, 200))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN
    RETURN jsonb_build_object('outcome', 'duplicate');
  END IF;

  SELECT reason, at INTO v_reason, v_at
    FROM public.admetos_agent_blocks
   WHERE org_id = p_org_id AND agent_id = p_agent_id
   FOR UPDATE;

  IF p_kind = 'agent_active' THEN
    IF v_reason IS DISTINCT FROM 'govern_status' OR v_at > p_at THEN
      RETURN jsonb_build_object('outcome', 'unchanged');
    END IF;
    DELETE FROM public.admetos_agent_blocks WHERE org_id = p_org_id AND agent_id = p_agent_id;
    RETURN jsonb_build_object('outcome', 'applied');
  END IF;

  IF v_reason IN ('revoked', 'govern_deleted') THEN
    RETURN jsonb_build_object('outcome', 'unchanged');
  END IF;
  IF v_reason IS NOT NULL AND p_block = 'govern_status' AND v_at > p_at THEN
    RETURN jsonb_build_object('outcome', 'unchanged');
  END IF;
  INSERT INTO public.admetos_agent_blocks (org_id, agent_id, reason, at)
  VALUES (p_org_id, p_agent_id, p_block, p_at)
  ON CONFLICT (org_id, agent_id) DO UPDATE SET reason = excluded.reason, at = excluded.at;
  RETURN jsonb_build_object('outcome', 'applied');
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_apply_agent_change(text, text, text, text, text, text, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_apply_agent_change(text, text, text, text, text, text, timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- person.erased, replaced: the removal in the event's org as before, then, on
-- the first such event from any org, the account's erasure. Everything else
-- is unchanged from 20261210000001_admetos_person_erased.sql.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admetos_apply_person_erased(
  p_issuer   text,
  p_org_id   text,
  p_event_id text,
  p_type     text,
  p_subject  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user      uuid;
  v_org_now   text;
  v_role_now  text;
  v_erased_at timestamptz;
  v_result    jsonb;
  v_org_ws    uuid[];
  v_erased    boolean := false;
  v_ws        uuid;
BEGIN
  SELECT user_id, org_id, org_role, erased_at INTO v_user, v_org_now, v_role_now, v_erased_at
    FROM public.admetos_identities
   WHERE issuer = p_issuer AND subject = p_subject;

  -- The removal records the event; its role is the link's when the link is
  -- this org's, which is the only role Poggle knows.
  v_result := public.admetos_apply_member_event(
    p_issuer, p_org_id, p_event_id, p_type, p_subject, 'removed',
    CASE WHEN v_org_now = p_org_id AND v_role_now IS NOT NULL THEN v_role_now ELSE 'member' END,
    'erased');
  IF v_result->>'outcome' = 'duplicate' OR v_user IS NULL THEN
    RETURN v_result;
  END IF;

  -- The org's workspaces, other than their own.
  SELECT coalesce(array_agg(w.id), '{}') INTO v_org_ws
    FROM public.workspaces w
   WHERE w.owner_id <> v_user
     AND w.owner_id IN (
       SELECT i.user_id FROM public.admetos_identities i
        WHERE i.issuer = p_issuer AND i.org_id = p_org_id AND i.org_role IN ('owner', 'admin')
     );

  DELETE FROM public.user_notification_preferences WHERE user_id = v_user AND workspace_id = ANY (v_org_ws);
  DELETE FROM public.user_feed_read_cursors WHERE user_id = v_user AND workspace_id = ANY (v_org_ws);
  DELETE FROM public.oauth_consents WHERE user_id = v_user AND workspace_id = ANY (v_org_ws);

  -- The person deleted their Admetos account: the first event from any org
  -- erases Poggle's copy; a later one finds it erased and changes nothing more.
  IF v_erased_at IS NULL THEN
    DELETE FROM public.workspace_invitations i
     USING auth.users u
     WHERE u.id = v_user AND u.email IS NOT NULL AND lower(i.email) = lower(u.email) AND i.status = 'pending';

    PERFORM public.admetos_end_account_access(v_user);

    UPDATE auth.users
       SET email = NULL,
           phone = NULL,
           raw_user_meta_data = jsonb_build_object('full_name', 'Former member'),
           banned_until = 'infinity',
           updated_at = now()
     WHERE id = v_user;
    DELETE FROM auth.identities WHERE user_id = v_user;

    DELETE FROM public.oauth_access_tokens WHERE user_id = v_user;
    DELETE FROM public.oauth_refresh_tokens WHERE user_id = v_user;
    DELETE FROM public.oauth_authorization_codes WHERE user_id = v_user;
    DELETE FROM public.oauth_consents WHERE user_id = v_user;
    DELETE FROM public.webauthn_credentials WHERE user_id = v_user;
    DELETE FROM public.webauthn_challenges WHERE user_id = v_user;
    DELETE FROM public.user_agent_preferences WHERE user_id = v_user;
    DELETE FROM public.operator_notification_preferences WHERE user_id = v_user;
    DELETE FROM public.user_notification_preferences WHERE user_id = v_user;
    DELETE FROM public.user_feed_read_cursors WHERE user_id = v_user;

    UPDATE public.admetos_identities
       SET org_id = NULL, org_slug = NULL, org_name = NULL, org_role = NULL,
           org_synced_at = now(), erased_at = now()
     WHERE issuer = p_issuer AND subject = p_subject;

    v_erased := true;

    FOR v_ws IN SELECT id FROM public.workspaces WHERE owner_id = v_user LOOP
      INSERT INTO public.audit_events (workspace_id, actor_type, actor_id, object_type, object_id, event_type, metadata)
      VALUES (v_ws, 'system', 'admetos', 'user', v_user::text, 'person.erased',
              jsonb_build_object('via', 'accounts', 'org', p_org_id, 'event_id', p_event_id));
    END LOOP;
  END IF;

  RETURN v_result || jsonb_build_object('outcome', CASE WHEN v_erased THEN 'applied' ELSE v_result->>'outcome' END, 'erased', v_erased);
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_apply_person_erased(text, text, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_apply_person_erased(text, text, text, text, text) TO service_role;
