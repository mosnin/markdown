-- =============================================================================
-- Supabase scaffolding for the local migration harness (scripts/db_test.sh).
--
-- A hosted Supabase database arrives with roles, schemas and functions that
-- Poggle's migrations assume. A stock PostgreSQL 16 cluster has none of them,
-- so this file creates the minimum the migrations and the database tests
-- touch, before the first migration runs. It is applied to a throwaway
-- cluster only; it is never a migration and never runs against Supabase.
--
-- Everything here mirrors Supabase's own definitions in shape (names, column
-- types, how auth.uid() reads the JWT claims), trimmed to what is used.
-- Where Supabase relies on a service this harness does not run (GoTrue,
-- Storage, Realtime), the stub is the table or function the migrations name,
-- with no behaviour behind it. Each stub says so.
--
-- Real extensions, not stubs: pgcrypto and uuid-ossp ship with PostgreSQL;
-- vector (pgvector) and pg_cron are installed from the distribution's
-- packages (postgresql-16-pgvector, postgresql-16-cron), and the harness
-- refuses to start without them rather than faking a vector type.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Roles. Supabase's API roles: PostgREST switches to anon or authenticated
-- per request; service_role bypasses RLS. None of them log in directly.
-- ---------------------------------------------------------------------------
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;

-- Supabase grants the API roles every privilege on public and lets RLS and
-- explicit REVOKEs narrow it. The migrations are written against that.
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Extensions in the schema Supabase keeps them in.
-- ---------------------------------------------------------------------------
CREATE SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
-- Supabase's search_path includes extensions, so the migrations call
-- gen_random_bytes() and friends unqualified.
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET search_path = "$user", public, extensions', current_database());
END $$;
SET search_path = "$user", public, extensions;

-- ---------------------------------------------------------------------------
-- auth: GoTrue's schema. STUB: no GoTrue runs, so these tables are only
-- written by tests. Columns are the subset of GoTrue's that the migrations
-- and tests read, with GoTrue's types.
-- ---------------------------------------------------------------------------
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE auth.users (
  instance_id          uuid,
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  aud                  varchar(255),
  role                 varchar(255),
  email                varchar(255),
  encrypted_password   varchar(255),
  email_confirmed_at   timestamptz,
  last_sign_in_at      timestamptz,
  raw_app_meta_data    jsonb       DEFAULT '{}'::jsonb,
  raw_user_meta_data   jsonb       DEFAULT '{}'::jsonb,
  is_super_admin       boolean,
  created_at           timestamptz DEFAULT now(),
  updated_at           timestamptz DEFAULT now(),
  phone                text,
  banned_until         timestamptz,
  deleted_at           timestamptz,
  is_anonymous         boolean     NOT NULL DEFAULT false
);

CREATE TABLE auth.identities (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id     text        NOT NULL,
  user_id         uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  identity_data   jsonb       NOT NULL DEFAULT '{}'::jsonb,
  provider        text        NOT NULL,
  email           text,
  last_sign_in_at timestamptz,
  created_at      timestamptz DEFAULT now(),
  updated_at      timestamptz DEFAULT now()
);

CREATE TABLE auth.sessions (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  not_after  timestamptz
);

CREATE TABLE auth.refresh_tokens (
  id         bigserial   PRIMARY KEY,
  token      varchar(255),
  user_id    varchar(255),
  revoked    boolean,
  session_id uuid        REFERENCES auth.sessions(id) ON DELETE CASCADE,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- The JWT accessors, as Supabase defines them: PostgREST puts the verified
-- claims in request.jwt.claims (and, on older versions, request.jwt.claim.*).
-- Tests impersonate a user with set_config('request.jwt.claims', ...).
CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

CREATE FUNCTION auth.role() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

CREATE FUNCTION auth.email() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

CREATE FUNCTION auth.jwt() RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.email(), auth.jwt()
  TO anon, authenticated, service_role;
GRANT SELECT ON auth.users TO service_role;

-- ---------------------------------------------------------------------------
-- storage: Supabase Storage's schema. STUB: no Storage API runs; the tables
-- exist so bucket seeds, cleanup functions and policies can reference them.
-- ---------------------------------------------------------------------------
CREATE SCHEMA storage;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;

CREATE TABLE storage.buckets (
  id                 text        PRIMARY KEY,
  name               text        NOT NULL UNIQUE,
  owner              uuid,
  public             boolean     DEFAULT false,
  avif_autodetection boolean     DEFAULT false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  created_at         timestamptz DEFAULT now(),
  updated_at         timestamptz DEFAULT now()
);

CREATE TABLE storage.objects (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id        text        REFERENCES storage.buckets(id),
  name             text,
  owner            uuid,
  owner_id         text,
  metadata         jsonb,
  path_tokens      text[]      GENERATED ALWAYS AS (string_to_array(name, '/')) STORED,
  version          text,
  created_at       timestamptz DEFAULT now(),
  updated_at       timestamptz DEFAULT now(),
  last_accessed_at timestamptz DEFAULT now()
);
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT ALL ON storage.buckets, storage.objects TO anon, authenticated, service_role;

-- Supabase's path helpers, same definitions.
CREATE FUNCTION storage.foldername(name text) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE _parts text[];
BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  RETURN _parts[1:array_length(_parts, 1) - 1];
END $$;

CREATE FUNCTION storage.filename(name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE _parts text[];
BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  RETURN _parts[array_length(_parts, 1)];
END $$;

-- ---------------------------------------------------------------------------
-- realtime: Supabase Realtime's schema. STUB: no Realtime server runs; the
-- messages table exists so the channel policies can be created on it, and
-- realtime.topic() reads the setting Realtime sets per subscription.
-- ---------------------------------------------------------------------------
CREATE SCHEMA realtime;
GRANT USAGE ON SCHEMA realtime TO anon, authenticated, service_role;

CREATE TABLE realtime.messages (
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  topic       text        NOT NULL,
  extension   text        NOT NULL,
  payload     jsonb,
  event       text,
  private     boolean     DEFAULT false,
  inserted_at timestamp   NOT NULL DEFAULT now(),
  updated_at  timestamp   NOT NULL DEFAULT now(),
  PRIMARY KEY (id, inserted_at)
);
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON realtime.messages TO authenticated, service_role;

CREATE FUNCTION realtime.topic() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('realtime.topic', true), '')::text
$$;
GRANT EXECUTE ON FUNCTION realtime.topic() TO anon, authenticated, service_role;
