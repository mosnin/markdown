-- =============================================================================
-- Admetos Accounts member events: a person removed from an org loses Poggle
-- Migration: 20261209000001_admetos_member_events.sql
--
-- Poggle consumes com.admetos.accounts.member.removed and
-- member.role_changed (src/lib/admetos/inbound.ts). Poggle workspaces are
-- single-owner; an Admetos org reaches Poggle through the workspaces its
-- owners and admins own (the same rule agent and person tokens use,
-- src/server/auth/admetos_agent_auth.ts), and through the org recorded on the
-- person's identity link at their last sign-in.
--
--   - admetos_subscriptions: the bus subscriptions Poggle made per org, with
--     the signing secret sealed by the app (AES-256-GCM, never in the clear).
--   - admetos_inbound_events: one row per (org, event id), written in the same
--     transaction that applies the event, so a redelivery changes nothing.
--   - admetos_apply_member_event: the one transaction that applies an event.
--
-- All closed to every role but the service role.
-- =============================================================================

CREATE TABLE public.admetos_subscriptions (
  id            text        PRIMARY KEY,
  org_id        text        NOT NULL,
  filter        text        NOT NULL,
  endpoint      text        NOT NULL,
  sealed_secret text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admetos_subscriptions_org_idx ON public.admetos_subscriptions (org_id);

ALTER TABLE public.admetos_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_subscriptions FROM anon, authenticated;
SELECT public.apply_identity_gate('public.admetos_subscriptions'::regclass);

CREATE TABLE public.admetos_inbound_events (
  org_id      text        NOT NULL,
  event_id    text        NOT NULL,
  type        text        NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

CREATE INDEX admetos_inbound_events_received_idx ON public.admetos_inbound_events (received_at);

ALTER TABLE public.admetos_inbound_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_inbound_events FROM anon, authenticated;
SELECT public.apply_identity_gate('public.admetos_inbound_events'::regclass);

-- ---------------------------------------------------------------------------
-- Applies one Accounts member event, or nothing when (org, event id) was
-- already recorded. The caller has verified the signature against this org's
-- secrets and checked that the payload's org and subject match the envelope.
--
-- removed (p_kind = 'removed'):
--   - deletes the person's memberships in the org's workspaces, except a
--     workspace they own (it is theirs, not the org's);
--   - when the org on their identity link is this org, clears it, so their own
--     workspace stops being one of the org's and their org role is gone;
--     their Admetos sessions, opened under this org, are revoked;
--   - writes a member.removed audit event in each workspace it touched.
-- role_changed (p_kind = 'role_changed'):
--   - sets the org role on their identity link when that link's org is this
--     org, exactly as signing in would; it never creates a link or a workspace
--     membership, and never changes a role Poggle granted in a workspace.
-- Returns {outcome, user_id, memberships, sessions}; outcome is 'duplicate',
-- 'applied' or 'no_member'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admetos_apply_member_event(
  p_issuer   text,
  p_org_id   text,
  p_event_id text,
  p_type     text,
  p_subject  text,
  p_kind     text,
  p_role     text,
  p_reason   text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inserted     integer;
  v_user       uuid;
  v_org_now    text;
  v_role_now   text;
  v_org_ws     uuid[];
  v_touched    uuid[] := '{}';
  v_members    integer := 0;
  v_identity   integer := 0;
  v_sessions   integer := 0;
  v_ws         uuid;
BEGIN
  IF p_kind NOT IN ('removed', 'role_changed') OR p_role NOT IN ('owner', 'admin', 'member') THEN
    RAISE EXCEPTION 'admetos_apply_member_event: bad arguments';
  END IF;

  INSERT INTO public.admetos_inbound_events (org_id, event_id, type)
  VALUES (p_org_id, p_event_id, left(p_type, 200))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN
    RETURN jsonb_build_object('outcome', 'duplicate');
  END IF;

  SELECT user_id, org_id, org_role INTO v_user, v_org_now, v_role_now
    FROM public.admetos_identities
   WHERE issuer = p_issuer AND subject = p_subject
   FOR UPDATE;
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('outcome', 'no_member');
  END IF;

  -- The org's workspaces, as the token rules define them, before any change.
  SELECT coalesce(array_agg(w.id), '{}') INTO v_org_ws
    FROM public.workspaces w
   WHERE w.owner_id IN (
     SELECT i.user_id FROM public.admetos_identities i
      WHERE i.issuer = p_issuer AND i.org_id = p_org_id AND i.org_role IN ('owner', 'admin')
   );

  IF p_kind = 'role_changed' THEN
    IF v_org_now IS DISTINCT FROM p_org_id OR v_role_now IS NOT DISTINCT FROM p_role THEN
      RETURN jsonb_build_object('outcome', 'no_member', 'user_id', v_user);
    END IF;
    UPDATE public.admetos_identities
       SET org_role = p_role, org_synced_at = now()
     WHERE issuer = p_issuer AND subject = p_subject;
    FOR v_ws IN SELECT id FROM public.workspaces WHERE owner_id = v_user LOOP
      INSERT INTO public.audit_events (workspace_id, actor_type, actor_id, object_type, object_id, event_type, metadata)
      VALUES (v_ws, 'system', 'admetos', 'user', v_user::text, 'member.role_changed',
              jsonb_build_object('via', 'accounts', 'org', p_org_id, 'from', v_role_now, 'to', p_role, 'event_id', p_event_id));
    END LOOP;
    RETURN jsonb_build_object('outcome', 'applied', 'user_id', v_user, 'memberships', 0, 'sessions', 0);
  END IF;

  -- removed
  WITH gone AS (
    DELETE FROM public.workspace_memberships m
     USING public.workspaces w
     WHERE w.id = m.workspace_id
       AND m.user_id = v_user
       AND m.workspace_id = ANY (v_org_ws)
       AND w.owner_id <> v_user
    RETURNING m.workspace_id
  )
  SELECT count(*), coalesce(array_agg(workspace_id), '{}') INTO v_members, v_touched FROM gone;

  IF v_org_now = p_org_id THEN
    UPDATE public.admetos_identities
       SET org_id = NULL, org_slug = NULL, org_name = NULL, org_role = NULL, org_synced_at = now()
     WHERE issuer = p_issuer AND subject = p_subject;
    GET DIAGNOSTICS v_identity = ROW_COUNT;

    UPDATE public.admetos_sessions
       SET revoked_at = now()
     WHERE user_id = v_user AND issuer = p_issuer AND revoked_at IS NULL;
    GET DIAGNOSTICS v_sessions = ROW_COUNT;

    -- Their own workspaces were the org's only through their role in it.
    SELECT v_touched || coalesce(array_agg(w.id), '{}') INTO v_touched
      FROM public.workspaces w
     WHERE w.owner_id = v_user AND w.id = ANY (v_org_ws);
  END IF;

  IF v_members = 0 AND v_identity = 0 THEN
    RETURN jsonb_build_object('outcome', 'no_member', 'user_id', v_user);
  END IF;

  FOR v_ws IN SELECT DISTINCT unnest(v_touched) LOOP
    INSERT INTO public.audit_events (workspace_id, actor_type, actor_id, object_type, object_id, event_type, metadata)
    VALUES (v_ws, 'system', 'admetos', 'user', v_user::text, 'member.removed',
            jsonb_build_object('via', 'accounts', 'org', p_org_id, 'reason', p_reason, 'role', p_role,
                               'sessions', v_sessions, 'event_id', p_event_id));
  END LOOP;

  RETURN jsonb_build_object('outcome', 'applied', 'user_id', v_user, 'memberships', v_members, 'sessions', v_sessions);
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_apply_member_event(text, text, text, text, text, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_apply_member_event(text, text, text, text, text, text, text, text) TO service_role;
