-- =============================================================================
-- Sign in with Admetos — identity links, sessions, and the identity gate
-- Migration: 20261207000001_admetos_identity.sql
--
-- When the app runs with ADMETOS_ISSUER, ADMETOS_CLIENT_ID and
-- ADMETOS_CLIENT_SECRET set, Admetos is the only human sign-in. The app turns
-- on `identity_settings.admetos_only`, and from then on the database refuses
-- every token Supabase Auth issued: only tokens the app minted for a live
-- Admetos session (iss = 'poggle:admetos', session_id = an active row in
-- admetos_sessions) pass the restrictive `identity_gate` policy on every table.
--
-- With the flag off (the default) the gate always passes and nothing changes.
--
-- The admetos_* tables have RLS on and no policies: only the service role
-- (the app's server) reads or writes them.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Settings: one row, written only by the service role.
-- ---------------------------------------------------------------------------

CREATE TABLE public.identity_settings (
  id            boolean     PRIMARY KEY DEFAULT true CHECK (id),
  admetos_only  boolean     NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.identity_settings (id, admetos_only) VALUES (true, false)
  ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.identity_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.identity_settings FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Identity links: one Admetos subject ↔ one auth.users row, for good.
--    The org the subject last signed in with is recorded here: Poggle
--    workspaces are single-owner, so there is no team to mirror it onto.
-- ---------------------------------------------------------------------------

CREATE TABLE public.admetos_identities (
  issuer          text        NOT NULL,
  subject         text        NOT NULL,
  user_id         uuid        NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  linked_existing boolean     NOT NULL DEFAULT false,
  org_id          text,
  org_slug        text,
  org_name        text,
  org_role        text        CHECK (org_role IN ('owner', 'admin', 'member')),
  org_synced_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject)
);

ALTER TABLE public.admetos_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_identities FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Sessions. The cookie holds a random token; only its SHA-256 is stored.
-- ---------------------------------------------------------------------------

CREATE TABLE public.admetos_sessions (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text        NOT NULL UNIQUE,
  user_id     uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  issuer      text        NOT NULL,
  subject     text        NOT NULL,
  sid         text,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admetos_sessions_user_idx    ON public.admetos_sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX admetos_sessions_subject_idx ON public.admetos_sessions (issuer, subject) WHERE revoked_at IS NULL;
CREATE INDEX admetos_sessions_sid_idx     ON public.admetos_sessions (issuer, sid) WHERE revoked_at IS NULL;

ALTER TABLE public.admetos_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_sessions FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Back-channel logout replay guard: one row per accepted logout token.
-- ---------------------------------------------------------------------------

CREATE TABLE public.admetos_logout_jtis (
  issuer      text        NOT NULL,
  jti         text        NOT NULL,
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (issuer, jti)
);

ALTER TABLE public.admetos_logout_jtis ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_logout_jtis FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The gate.
--    Off: always true. On: only an app-minted token for an active, unrevoked,
--    unexpired Admetos session of the calling user, who is not suspended.
--    SECURITY DEFINER so it can read admetos_sessions and auth.users.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.identity_token_allowed()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN NOT COALESCE((SELECT admetos_only FROM public.identity_settings WHERE id), false) THEN true
    ELSE EXISTS (
      SELECT 1
      FROM public.admetos_sessions s
      JOIN auth.users u ON u.id = s.user_id
      WHERE (auth.jwt() ->> 'iss') = 'poggle:admetos'
        AND s.id::text = (auth.jwt() ->> 'session_id')
        AND s.user_id = auth.uid()
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND (u.banned_until IS NULL OR u.banned_until <= now())
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.identity_token_allowed() FROM public;
GRANT EXECUTE ON FUNCTION public.identity_token_allowed() TO anon, authenticated, service_role;

-- Adds the restrictive gate to one table. Restrictive policies are ANDed with
-- the permissive ones, so every existing policy keeps its meaning and gains
-- "and the token is one the current identity mode accepts".
-- Every table created after this migration must call it too
-- (src/tests/unit/admetos_gate_migrations.test.ts checks).
CREATE OR REPLACE FUNCTION public.apply_identity_gate(t regclass)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  EXECUTE format('DROP POLICY IF EXISTS identity_gate ON %s', t);
  EXECUTE format(
    'CREATE POLICY identity_gate ON %s AS RESTRICTIVE FOR ALL TO authenticated '
    'USING ((SELECT public.identity_token_allowed())) '
    'WITH CHECK ((SELECT public.identity_token_allowed()))',
    t
  );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_identity_gate(regclass) FROM public, anon, authenticated;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS t
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND c.relrowsecurity
  LOOP
    PERFORM public.apply_identity_gate(r.t);
  END LOOP;
END;
$$;

-- Storage goes through the same gate (export artifacts are served by signed
-- URLs from the service role, which bypasses RLS).
SELECT public.apply_identity_gate('storage.objects'::regclass);

-- ---------------------------------------------------------------------------
-- 6. Service-role helpers used by the sign-in flow.
-- ---------------------------------------------------------------------------

-- Existing accounts whose email matches, case-insensitively.
CREATE OR REPLACE FUNCTION public.admetos_users_by_email(p_email text)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id
  FROM auth.users u
  WHERE lower(u.email) = lower(p_email)
    AND u.deleted_at IS NULL;
$$;

-- Links a subject to an existing account and, in the same transaction, ends
-- everything issued before Admetos vouched for the address. Nothing is
-- deleted: credentials are revoked or disabled.
--   - Supabase Auth: refresh tokens revoked, sessions closed (not_after),
--     password disabled (empty hash, as Supabase stores SSO-only accounts).
--   - Earlier Admetos sessions of the account: revoked.
--   - Agent credentials (connections and their tokens, the only API tokens and
--     integrations Poggle has): revoked.
-- Refuses ('account_linked_elsewhere') when another subject holds the account,
-- and ('identity_exists') when the subject was linked meanwhile.
CREATE OR REPLACE FUNCTION public.admetos_link_existing(
  p_issuer  text,
  p_subject text,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.admetos_identities WHERE issuer = p_issuer AND subject = p_subject) THEN
    RETURN 'identity_exists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admetos_identities WHERE user_id = p_user_id) THEN
    RETURN 'account_linked_elsewhere';
  END IF;

  INSERT INTO public.admetos_identities (issuer, subject, user_id, linked_existing)
  VALUES (p_issuer, p_subject, p_user_id, true);

  PERFORM public.admetos_end_account_access(p_user_id);
  RETURN 'linked';
END;
$$;

CREATE OR REPLACE FUNCTION public.admetos_end_account_access(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE auth.refresh_tokens
     SET revoked = true, updated_at = now()
   WHERE user_id = p_user_id::text AND revoked IS DISTINCT FROM true;

  UPDATE auth.sessions
     SET not_after = now(), updated_at = now()
   WHERE user_id = p_user_id AND (not_after IS NULL OR not_after > now());

  UPDATE auth.users
     SET encrypted_password = '', updated_at = now()
   WHERE id = p_user_id;

  UPDATE public.admetos_sessions
     SET revoked_at = now()
   WHERE user_id = p_user_id AND revoked_at IS NULL;

  UPDATE public.connection_tokens t
     SET status = 'revoked', revoked_at = now()
    FROM public.connections c
    JOIN public.workspaces w ON w.id = c.workspace_id
   WHERE t.connection_id = c.id
     AND w.owner_id = p_user_id
     AND t.status <> 'revoked';

  UPDATE public.connections c
     SET status = 'revoked', updated_at = now()
    FROM public.workspaces w
   WHERE w.id = c.workspace_id
     AND w.owner_id = p_user_id
     AND c.status <> 'revoked';
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_users_by_email(text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.admetos_link_existing(text, text, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.admetos_end_account_access(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_users_by_email(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admetos_link_existing(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admetos_end_account_access(uuid) TO service_role;

-- Records a logout token id; false when it was already recorded.
CREATE OR REPLACE FUNCTION public.admetos_consume_logout_jti(
  p_issuer     text,
  p_jti        text,
  p_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inserted integer;
BEGIN
  DELETE FROM public.admetos_logout_jtis WHERE expires_at < now() - interval '1 day';
  INSERT INTO public.admetos_logout_jtis (issuer, jti, expires_at)
  VALUES (p_issuer, p_jti, p_expires_at)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_consume_logout_jti(text, text, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_consume_logout_jti(text, text, timestamptz) TO service_role;
