-- =============================================================================
-- Workspace invitations: an invitee can no longer rewrite their invitation,
-- and accepting one no longer trusts who the caller says they are
-- Migration: 20261217000001_invitation_accept_hardening.sql
--
-- Two gaps that, together, let any signed-in user join any workspace as admin:
--
--   1. workspace_invitations_user_update (20260415000002) let the invited
--      person UPDATE their own pending row. A policy with only USING checks
--      the new row against the same expression, and that expression names
--      only email and status, so workspace_id, role and token were free to
--      change. A user could invite their own email into their own workspace,
--      then point the row at someone else's workspace with role 'admin'.
--   2. accept_workspace_invitation (20260430000003) is SECURITY DEFINER,
--      callable through PostgREST, and took the user id and email as
--      parameters. Whoever held a token could accept it as any account.
--
-- After this migration:
--
--   - The invitee has no UPDATE policy. Declining goes through
--     decline_workspace_invitation(p_token).
--   - The API roles may UPDATE only the status column, so no policy, present
--     or future, lets a row be moved to another workspace or role. The admin
--     policies carry an explicit WITH CHECK, and an invitation can only be
--     inserted in the name of the person inserting it.
--   - accept_workspace_invitation takes the user from auth.uid() and the
--     email from the JWT. p_user_id and p_user_email stay in the signature so
--     the deployed app keeps working; they are now only compared with the
--     session and a mismatch is refused.
--   - An invitation is honoured only while the person who issued it can
--     still administer the workspace it names. This also turns away a row
--     that was rewritten before this migration and is still pending.
--
-- Not repaired here: memberships already created through the old gap. See
-- the query at the end of this file.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Policies and grants on workspace_invitations
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS workspace_invitations_user_update ON public.workspace_invitations;

DROP POLICY IF EXISTS workspace_invitations_admin_insert ON public.workspace_invitations;
CREATE POLICY workspace_invitations_admin_insert
  ON public.workspace_invitations
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.can_admin_workspace(workspace_id)
    AND invited_by = (SELECT auth.uid())
  );

DROP POLICY IF EXISTS workspace_invitations_admin_update ON public.workspace_invitations;
CREATE POLICY workspace_invitations_admin_update
  ON public.workspace_invitations
  FOR UPDATE
  TO authenticated
  USING (public.can_admin_workspace(workspace_id))
  WITH CHECK (public.can_admin_workspace(workspace_id));

-- The app only ever changes status through the API (revoke). Everything else
-- about an invitation is fixed when it is written.
REVOKE UPDATE ON public.workspace_invitations FROM anon, authenticated;
GRANT UPDATE (status) ON public.workspace_invitations TO authenticated;

-- ---------------------------------------------------------------------------
-- invitation_issuer_can_admin(workspace, issuer)
--
-- True while the person who issued an invitation owns the workspace or is an
-- admin member of it. Internal to the two functions below.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.invitation_issuer_can_admin(
  p_workspace_id uuid,
  p_issuer       uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_issuer IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.workspaces w
       WHERE w.id = p_workspace_id AND w.owner_id = p_issuer
    )
    OR EXISTS (
      SELECT 1 FROM public.workspace_memberships m
       WHERE m.workspace_id = p_workspace_id
         AND m.user_id = p_issuer
         AND m.role = 'admin'
    )
  );
$$;

REVOKE ALL ON FUNCTION public.invitation_issuer_can_admin(uuid, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invitation_issuer_can_admin(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- accept_workspace_invitation(p_token, p_user_id, p_user_email)
--
-- Who is accepting comes from the session: auth.uid() and the JWT's email.
-- p_user_id and p_user_email are kept for the callers that already pass them
-- and are only compared with the session. The function bypasses RLS, so it
-- also applies the identity gate every table policy applies.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_workspace_invitation(
  p_token       text,
  p_user_id     uuid DEFAULT NULL,
  p_user_email  text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id     uuid := auth.uid();
  v_email       text := lower(nullif(btrim(auth.jwt() ->> 'email'), ''));
  v_invitation  public.workspace_invitations;
BEGIN
  IF v_user_id IS NULL OR v_email IS NULL OR NOT public.identity_token_allowed() THEN
    RAISE EXCEPTION 'Sign in to accept this invitation.' USING ERRCODE = '42501';
  END IF;

  IF p_token IS NULL THEN
    RAISE EXCEPTION 'Invitation token is required';
  END IF;

  IF (p_user_id IS NOT NULL AND p_user_id <> v_user_id)
     OR (p_user_email IS NOT NULL AND lower(btrim(p_user_email)) <> v_email) THEN
    RAISE EXCEPTION 'An invitation can only be accepted by the signed-in user.' USING ERRCODE = '42501';
  END IF;

  -- Look up and lock the invitation so two accepts cannot both succeed.
  SELECT * INTO v_invitation
    FROM public.workspace_invitations
   WHERE token = p_token
   FOR UPDATE;

  IF NOT FOUND OR v_invitation.status <> 'pending' THEN
    RAISE EXCEPTION 'Invitation not found or already used.';
  END IF;

  IF v_invitation.expires_at < now() THEN
    RAISE EXCEPTION 'This invitation has expired.';
  END IF;

  IF lower(btrim(v_invitation.email)) <> v_email THEN
    RAISE EXCEPTION 'This invitation was issued to a different email address.';
  END IF;

  IF NOT public.invitation_issuer_can_admin(v_invitation.workspace_id, v_invitation.invited_by) THEN
    RAISE EXCEPTION 'This invitation is no longer valid. Ask a workspace admin to send a new one.';
  END IF;

  -- Idempotent on (workspace_id, user_id): an existing member keeps their row.
  INSERT INTO public.workspace_memberships (
    workspace_id, user_id, role, invited_by, accepted_at
  ) VALUES (
    v_invitation.workspace_id,
    v_user_id,
    v_invitation.role,
    v_invitation.invited_by,
    now()
  )
  ON CONFLICT (workspace_id, user_id) DO NOTHING;

  UPDATE public.workspace_invitations
     SET status = 'accepted',
         accepted_at = now()
   WHERE id = v_invitation.id;

  RETURN v_invitation.workspace_id;
END;
$$;

-- Supabase's default privileges grant EXECUTE to anon by name, which the
-- earlier REVOKE ... FROM PUBLIC did not remove.
REVOKE ALL ON FUNCTION public.accept_workspace_invitation(text, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_workspace_invitation(text, uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- decline_workspace_invitation(p_token)
--
-- The invitee's only write to an invitation: pending to declined, for an
-- invitation addressed to the signed-in user's own email. Returns the row.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decline_workspace_invitation(p_token text)
RETURNS public.workspace_invitations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email       text := lower(nullif(btrim(auth.jwt() ->> 'email'), ''));
  v_invitation  public.workspace_invitations;
BEGIN
  IF auth.uid() IS NULL OR v_email IS NULL OR NOT public.identity_token_allowed() THEN
    RAISE EXCEPTION 'Sign in to decline this invitation.' USING ERRCODE = '42501';
  END IF;

  IF p_token IS NULL THEN
    RAISE EXCEPTION 'Invitation token is required';
  END IF;

  SELECT * INTO v_invitation
    FROM public.workspace_invitations
   WHERE token = p_token
   FOR UPDATE;

  -- One message for every refusal: a caller the invitation is not addressed
  -- to learns nothing about whether the token exists.
  IF NOT FOUND
     OR v_invitation.status <> 'pending'
     OR lower(btrim(v_invitation.email)) <> v_email THEN
    RAISE EXCEPTION 'Invitation not found or already used.';
  END IF;

  UPDATE public.workspace_invitations
     SET status = 'declined'
   WHERE id = v_invitation.id
  RETURNING * INTO v_invitation;

  RETURN v_invitation;
END;
$$;

REVOKE ALL ON FUNCTION public.decline_workspace_invitation(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decline_workspace_invitation(text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Finding what the old gap may already have been used for (run by hand; this
-- migration changes no membership). A membership created by accepting an
-- invitation copies the invitation's invited_by, so these are the rows where
-- the "inviter" is the member themself or cannot administer the workspace:
--
--   SELECT m.workspace_id, m.user_id, m.role, m.invited_by, m.accepted_at
--     FROM public.workspace_memberships m
--    WHERE m.invited_by IS NOT NULL
--      AND (m.invited_by = m.user_id
--           OR NOT public.invitation_issuer_can_admin(m.workspace_id, m.invited_by));
--
-- An attacker who knew a real admin's user id could have written it into
-- invited_by, so an empty result is not proof. Pending invitations a
-- workspace's admins do not recognise should be revoked.
-- ---------------------------------------------------------------------------
