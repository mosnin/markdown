-- =============================================================================
-- Admetos Accounts person.erased: a person who deleted their Admetos account
-- Migration: 20261210000001_admetos_person_erased.sql
--
-- Poggle consumes com.admetos.accounts.person.erased (src/lib/admetos/
-- inbound.ts). Accounts publishes it once per org the person belonged to,
-- after member.removed, but delivery order is not guaranteed, so the erasure
-- performs the removal itself.
--
-- admetos_apply_person_erased, in one transaction:
--   - records (org, event id) and applies the removal exactly as
--     member.removed does (admetos_apply_member_event, reason 'erased'); a
--     recorded event is a duplicate and changes nothing;
--   - deletes the person's notification preferences, feed cursors and OAuth
--     consents in the org's workspaces;
--   - when no other org still holds their identity link and they belong to no
--     workspace someone else owns, erases the account: everything it could be
--     entered with ends (admetos_end_account_access), the Supabase Auth email,
--     phone and name are replaced (the name with 'Former member'), its Supabase
--     identities, passkeys, OAuth tokens and personal preferences are deleted,
--     and it is banned. The identity link row stays, without its org, so a
--     later event for the same subject finds the account and changes nothing.
-- Work records stay: workspaces they own, documents and audit rows keep their
-- ids, and every name Poggle shows for them is read from the erased account.
-- Returns the removal's result plus `erased`.
-- =============================================================================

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
  v_user     uuid;
  v_org_now  text;
  v_role_now text;
  v_result   jsonb;
  v_org_ws   uuid[];
  v_elsewhere boolean;
  v_erased   boolean := false;
  v_ws       uuid;
BEGIN
  SELECT user_id, org_id, org_role INTO v_user, v_org_now, v_role_now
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

  -- Another org still holds the link: that org's own event erases the account.
  SELECT org_id INTO v_org_now
    FROM public.admetos_identities
   WHERE issuer = p_issuer AND subject = p_subject;
  IF v_org_now IS NOT NULL AND v_org_now <> p_org_id THEN
    RETURN v_result || jsonb_build_object('erased', false);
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

  SELECT EXISTS (
    SELECT 1 FROM public.workspace_memberships m
      JOIN public.workspaces w ON w.id = m.workspace_id
     WHERE m.user_id = v_user AND w.owner_id <> v_user
  ) INTO v_elsewhere;

  IF NOT v_elsewhere THEN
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
       SET org_id = NULL, org_slug = NULL, org_name = NULL, org_role = NULL, org_synced_at = now()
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
