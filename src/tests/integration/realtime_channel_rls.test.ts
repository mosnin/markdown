import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SUPABASE_TOKEN_ISSUER } from "@/lib/admetos/supabase_token";
import { realtimeTopic } from "@/lib/realtime/topics";

/**
 * The Realtime boundary, against a real Postgres. Supabase Realtime authorizes
 * a private channel by running the caller's JWT, as the `authenticated` role,
 * through the RLS policies on realtime.messages with `realtime.topic()` set to
 * the channel's topic: a SELECT that returns the row lets them receive, an
 * INSERT that passes lets them send or track presence. This test does exactly
 * that, with the real functions from Poggle's migrations (membership helpers,
 * the Admetos identity gate, and the realtime policies) over a minimal model of
 * the tables they read.
 *
 * Needs the Postgres server binaries (initdb, pg_ctl, psql). Without them the
 * suite is skipped, never faked; set PG_BIN to point at them.
 */

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");

function findPgBin(): string | null {
  const candidates = [process.env.PG_BIN, ...listPgBins()].filter(Boolean) as string[];
  return candidates.find((d) => fs.existsSync(path.join(d, "initdb")) && fs.existsSync(path.join(d, "pg_ctl"))) ?? null;
}
function listPgBins(): string[] {
  const base = "/usr/lib/postgresql";
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base).sort().reverse().map((v) => path.join(base, v, "bin"));
}

const PG_BIN = findPgBin();
const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
const canRunAsPostgres = !IS_ROOT || spawnSync("id", ["postgres"]).status === 0;
const enabled = !!PG_BIN && canRunAsPostgres;

let dir = "";
let sock = "";

/** Runs a Postgres binary, as the postgres OS user when we are root (initdb refuses root). */
function pg(bin: string, args: string[], input?: string): string {
  const exe = path.join(PG_BIN!, bin);
  const [cmd, argv] = IS_ROOT ? ["runuser", ["-u", "postgres", "--", exe, ...args]] : [exe, args];
  return execFileSync(cmd, argv, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
}

function psql(sql: string): string {
  return pg("psql", ["-h", sock, "-p", "54329", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"], sql).trim();
}

/** The latest definition of public.<name>(...) across the migrations, verbatim. */
function migrationFunction(name: string): string {
  let found = "";
  for (const f of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), "utf8");
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    if (start >= 0) found = sql.slice(start, sql.indexOf("$$;", sql.indexOf("AS $$", start)) + 3);
  }
  if (!found) throw new Error(`function ${name} not found in migrations`);
  return found;
}

const OWNER_A = "a0000000-0000-4000-8000-00000000000a";
const VIEWER_A = "a0000000-0000-4000-8000-0000000000a2";
const OWNER_B = "b0000000-0000-4000-8000-00000000000b";
const WS_A = "a1000000-0000-4000-8000-000000000001";
const WS_B = "b1000000-0000-4000-8000-000000000001";
const NOTE_A = "a2000000-0000-4000-8000-000000000001";
const NOTE_B = "b2000000-0000-4000-8000-000000000001";
const BRANCH_B = "b3000000-0000-4000-8000-000000000001";
const RUN_A = "a4000000-0000-4000-8000-000000000001";
const RUN_B = "b4000000-0000-4000-8000-000000000001";
const PROJECT_B = "b5000000-0000-4000-8000-000000000001";
const SESSION_A = "a6000000-0000-4000-8000-000000000001";
const SESSION_A_REVOKED = "a6000000-0000-4000-8000-000000000002";

const SCHEMA = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, banned_until timestamptz, deleted_at timestamptz);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
  $f$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT nullif(auth.jwt() ->> 'sub', '')::uuid $f$;

CREATE SCHEMA realtime;
CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS
  $f$ SELECT nullif(current_setting('realtime.topic', true), '') $f$;
CREATE TABLE realtime.messages (
  id bigserial PRIMARY KEY, topic text NOT NULL, extension text NOT NULL,
  payload jsonb, event text, private boolean DEFAULT true
);
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA realtime, auth TO anon, authenticated, service_role;
GRANT SELECT, INSERT ON realtime.messages TO anon, authenticated, service_role;
GRANT USAGE ON SEQUENCE realtime.messages_id_seq TO anon, authenticated, service_role;

CREATE TABLE public.workspaces (id uuid PRIMARY KEY, owner_id uuid NOT NULL);
CREATE TABLE public.workspace_memberships (workspace_id uuid, user_id uuid, role text, UNIQUE (workspace_id, user_id));
CREATE TABLE public.boxes (id uuid PRIMARY KEY, workspace_id uuid NOT NULL);
CREATE TABLE public.notes (id uuid PRIMARY KEY, box_id uuid NOT NULL);
CREATE TABLE public.draft_branches (id uuid PRIMARY KEY, workspace_id uuid NOT NULL);
CREATE TABLE public.workspace_operator_runs (id uuid PRIMARY KEY, workspace_id uuid NOT NULL);
CREATE TABLE public.projects (id uuid PRIMARY KEY, workspace_id uuid NOT NULL);
CREATE TABLE public.identity_settings (id boolean PRIMARY KEY DEFAULT true, admetos_only boolean NOT NULL DEFAULT false);
INSERT INTO public.identity_settings VALUES (true, false);
CREATE TABLE public.admetos_sessions (id uuid PRIMARY KEY, user_id uuid, revoked_at timestamptz, expires_at timestamptz);
`;

const SEED = `
INSERT INTO auth.users (id) VALUES ('${OWNER_A}'), ('${VIEWER_A}'), ('${OWNER_B}');
INSERT INTO public.workspaces VALUES ('${WS_A}', '${OWNER_A}'), ('${WS_B}', '${OWNER_B}');
INSERT INTO public.workspace_memberships VALUES
  ('${WS_A}', '${OWNER_A}', 'admin'), ('${WS_A}', '${VIEWER_A}', 'viewer'), ('${WS_B}', '${OWNER_B}', 'admin');
INSERT INTO public.boxes VALUES ('c0000000-0000-4000-8000-00000000000a', '${WS_A}'), ('c0000000-0000-4000-8000-00000000000b', '${WS_B}');
INSERT INTO public.notes VALUES ('${NOTE_A}', 'c0000000-0000-4000-8000-00000000000a'), ('${NOTE_B}', 'c0000000-0000-4000-8000-00000000000b');
INSERT INTO public.draft_branches VALUES ('${BRANCH_B}', '${WS_B}');
INSERT INTO public.workspace_operator_runs VALUES ('${RUN_A}', '${WS_A}'), ('${RUN_B}', '${WS_B}');
INSERT INTO public.projects VALUES ('${PROJECT_B}', '${WS_B}');
INSERT INTO public.admetos_sessions VALUES
  ('${SESSION_A}', '${OWNER_A}', NULL, now() + interval '1 day'),
  ('${SESSION_A_REVOKED}', '${OWNER_A}', now(), now() + interval '1 day');
`;

type Claims = Record<string, unknown> | null;

const ownerA: Claims = { sub: OWNER_A, role: "authenticated" };
const viewerA: Claims = { sub: VIEWER_A, role: "authenticated" };

function literal(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** Whether `claims` (as `authenticated`, or anon when null) may receive on `topic` via `extension`. */
function canRead(claims: Claims, topic: string, extension: "broadcast" | "presence" = "broadcast"): boolean {
  const out = psql(`
BEGIN;
INSERT INTO realtime.messages (topic, extension) VALUES (${literal(topic)}, '${extension}');
SET LOCAL ROLE ${claims ? "authenticated" : "anon"};
SELECT set_config('request.jwt.claims', ${literal(JSON.stringify(claims ?? { role: "anon" }))}, true);
SELECT set_config('realtime.topic', ${literal(topic)}, true);
SELECT count(*) FROM realtime.messages WHERE topic = ${literal(topic)} AND extension = '${extension}';
ROLLBACK;`);
  return Number(out.split("\n").pop()) > 0;
}

/** Whether `claims` may send a broadcast or track presence on `topic`. */
function canWrite(claims: Claims, topic: string, extension: "broadcast" | "presence"): boolean {
  const out = psql(`
BEGIN;
SET LOCAL ROLE ${claims ? "authenticated" : "anon"};
SELECT set_config('request.jwt.claims', ${literal(JSON.stringify(claims ?? { role: "anon" }))}, true);
SELECT set_config('realtime.topic', ${literal(topic)}, true);
DO $$ BEGIN
  INSERT INTO realtime.messages (topic, extension) VALUES (${literal(topic)}, '${extension}');
  RAISE NOTICE 'allowed';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'refused';
END $$;
RESET ROLE;
SELECT count(*) FROM realtime.messages;
ROLLBACK;`);
  return Number(out.split("\n").pop()) > 0;
}

describe.skipIf(!enabled)("private realtime channels under RLS (real Postgres)", () => {
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "poggle-rt-"));
    sock = dir;
    if (IS_ROOT) execFileSync("chown", ["postgres", dir]);
    pg("initdb", ["-D", path.join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
    pg("pg_ctl", ["-D", path.join(dir, "data"), "-o", `-k ${sock} -p 54329 -c listen_addresses=''`, "-w", "-l", path.join(dir, "log"), "start"]);
    psql(SCHEMA);
    for (const f of ["owns_workspace", "workspace_role", "can_write_workspace", "identity_token_allowed"]) {
      psql(migrationFunction(f));
    }
    psql(fs.readFileSync(path.join(MIGRATIONS, "20261208000001_private_realtime_channels.sql"), "utf8"));
    psql(SEED);
  }, 60_000);

  afterAll(() => {
    if (!dir) return;
    try {
      pg("pg_ctl", ["-D", path.join(dir, "data"), "-m", "immediate", "stop"]);
    } catch {
      // Already stopped.
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lets a member join their own workspace's note, branch and run channels", () => {
    expect(canRead(ownerA, realtimeTopic("noteCrdt", NOTE_A))).toBe(true);
    expect(canRead(ownerA, realtimeTopic("notePresence", NOTE_A), "presence")).toBe(true);
    expect(canRead(ownerA, realtimeTopic("operatorRun", RUN_A))).toBe(true);
    expect(canWrite(ownerA, realtimeTopic("noteCrdt", NOTE_A), "broadcast")).toBe(true);
    expect(canWrite(ownerA, realtimeTopic("notePresence", NOTE_A), "presence")).toBe(true);
  });

  it("refuses a user another workspace's channels, to read or to write", () => {
    for (const topic of [
      realtimeTopic("noteCrdt", NOTE_B),
      realtimeTopic("noteEdits", NOTE_B),
      realtimeTopic("notePresence", NOTE_B),
      realtimeTopic("noteCrdtAwareness", NOTE_B),
      realtimeTopic("branchPresence", BRANCH_B),
      realtimeTopic("branchPresenceList", WS_B),
      realtimeTopic("operatorRun", RUN_B),
      realtimeTopic("project", PROJECT_B),
      realtimeTopic("activityFeed", WS_B),
    ]) {
      expect(canRead(ownerA, topic), topic).toBe(false);
      expect(canRead(ownerA, topic, "presence"), topic).toBe(false);
      expect(canWrite(ownerA, topic, "broadcast"), topic).toBe(false);
      expect(canWrite(ownerA, topic, "presence"), topic).toBe(false);
    }
    // And the owner of that workspace can.
    expect(canRead({ sub: OWNER_B, role: "authenticated" }, realtimeTopic("noteCrdt", NOTE_B))).toBe(true);
  });

  it("refuses the anon key, unknown topics and malformed ids", () => {
    expect(canRead(null, realtimeTopic("noteCrdt", NOTE_A))).toBe(false);
    expect(canWrite(null, realtimeTopic("noteCrdt", NOTE_A), "broadcast")).toBe(false);
    expect(canRead(ownerA, `secret:${NOTE_A}`)).toBe(false);
    expect(canRead(ownerA, "note_crdt:not-a-uuid")).toBe(false);
    expect(canRead(ownerA, `note_crdt:${NOTE_A}:extra`)).toBe(false);
  });

  it("keeps server-only topics read-only and Yjs writes to roles that can write", () => {
    expect(canWrite(ownerA, realtimeTopic("operatorRun", RUN_A), "broadcast")).toBe(false);
    expect(canWrite(ownerA, realtimeTopic("activityFeed", WS_A), "broadcast")).toBe(false);
    expect(canWrite(ownerA, realtimeTopic("noteCrdt", NOTE_A), "presence")).toBe(false);
    expect(canRead(viewerA, realtimeTopic("noteCrdt", NOTE_A))).toBe(true);
    expect(canWrite(viewerA, realtimeTopic("noteCrdt", NOTE_A), "broadcast")).toBe(false);
    expect(canWrite(viewerA, realtimeTopic("notePresence", NOTE_A), "presence")).toBe(true);
  });

  it("with Sign in with Admetos on, accepts only a token minted for a live Admetos session", () => {
    psql("UPDATE public.identity_settings SET admetos_only = true;");
    try {
      const topic = realtimeTopic("noteCrdt", NOTE_A);
      const minted = { sub: OWNER_A, role: "authenticated", iss: SUPABASE_TOKEN_ISSUER, session_id: SESSION_A };
      expect(canRead(minted, topic)).toBe(true);
      expect(canWrite(minted, topic, "broadcast")).toBe(true);
      // A Supabase Auth token for the same person, a revoked session, someone else's session.
      expect(canRead(ownerA, topic)).toBe(false);
      expect(canRead({ ...minted, session_id: SESSION_A_REVOKED }, topic)).toBe(false);
      expect(canRead({ ...minted, sub: OWNER_B, session_id: SESSION_A }, realtimeTopic("noteCrdt", NOTE_B))).toBe(false);
      // Still the workspace boundary on top.
      expect(canRead(minted, realtimeTopic("noteCrdt", NOTE_B))).toBe(false);
    } finally {
      psql("UPDATE public.identity_settings SET admetos_only = false;");
    }
  });
});
