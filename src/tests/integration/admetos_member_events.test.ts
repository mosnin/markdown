import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Admetos Accounts member events against a real Postgres: the migration's
 * `admetos_apply_member_event`, over a minimal model of the tables it reads
 * and writes. Needs the Postgres server binaries (initdb, pg_ctl, psql);
 * without them the suite is skipped, never faked. Set PG_BIN to point at them.
 */

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const PORT = "54331";

function listPgBins(): string[] {
  const base = "/usr/lib/postgresql";
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base).sort().reverse().map((v) => path.join(base, v, "bin"));
}
const PG_BIN = [process.env.PG_BIN, ...listPgBins()].filter(Boolean).find((d) => fs.existsSync(path.join(d!, "initdb"))) ?? null;
const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
const enabled = !!PG_BIN && (!IS_ROOT || spawnSync("id", ["postgres"]).status === 0);

let dir = "";

function pg(bin: string, args: string[], input?: string): string {
  const exe = path.join(PG_BIN!, bin);
  const [cmd, argv] = IS_ROOT ? ["runuser", ["-u", "postgres", "--", exe, ...args]] : [exe, args];
  return execFileSync(cmd, argv, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
}
function psql(sql: string): string {
  return pg("psql", ["-h", dir, "-p", PORT, "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"], sql).trim();
}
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

const ISS = "https://accounts.example";
const ORG = "org_acme";
const OTHER_ORG = "org_other";
// Owner of the org's workspace, a member invited there, and someone in another org.
const OWNER = "a0000000-0000-4000-8000-000000000001";
const ANA = "a0000000-0000-4000-8000-000000000002";
const EVE = "a0000000-0000-4000-8000-000000000003";
const BOB = "a0000000-0000-4000-8000-000000000004";
const WS_ACME = "b0000000-0000-4000-8000-000000000001";
const WS_ANA = "b0000000-0000-4000-8000-000000000002";
const WS_EVE = "b0000000-0000-4000-8000-000000000003";

const SCHEMA = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, banned_until timestamptz);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT '{}'::jsonb $f$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT NULL::uuid $f$;
CREATE TABLE public.identity_settings (id boolean PRIMARY KEY DEFAULT true, admetos_only boolean NOT NULL DEFAULT false);
INSERT INTO public.identity_settings VALUES (true, false);
CREATE TABLE public.workspaces (id uuid PRIMARY KEY, owner_id uuid NOT NULL);
CREATE TABLE public.workspace_memberships (workspace_id uuid, user_id uuid, role text, UNIQUE (workspace_id, user_id));
CREATE TABLE public.admetos_identities (
  issuer text, subject text, user_id uuid UNIQUE, org_id text, org_slug text, org_name text, org_role text,
  org_synced_at timestamptz, PRIMARY KEY (issuer, subject));
CREATE TABLE public.admetos_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, issuer text, subject text,
  revoked_at timestamptz, expires_at timestamptz DEFAULT now() + interval '1 day');
CREATE TABLE public.audit_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_type text NOT NULL,
  actor_id text NOT NULL, object_type text NOT NULL, object_id text NOT NULL, event_type text NOT NULL, metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now());
`;

const SEED = `
TRUNCATE public.workspaces, public.workspace_memberships, public.admetos_identities, public.admetos_sessions,
  public.audit_events, public.admetos_inbound_events, auth.users;
INSERT INTO auth.users (id) VALUES ('${OWNER}'), ('${ANA}'), ('${EVE}'), ('${BOB}');
INSERT INTO public.workspaces VALUES ('${WS_ACME}', '${OWNER}'), ('${WS_ANA}', '${ANA}'), ('${WS_EVE}', '${EVE}');
INSERT INTO public.workspace_memberships VALUES
  ('${WS_ACME}', '${OWNER}', 'admin'), ('${WS_ACME}', '${ANA}', 'member'),
  ('${WS_ANA}', '${ANA}', 'admin'), ('${WS_EVE}', '${EVE}', 'admin'), ('${WS_EVE}', '${ANA}', 'viewer');
INSERT INTO public.admetos_identities (issuer, subject, user_id, org_id, org_role) VALUES
  ('${ISS}', 'usr_owner', '${OWNER}', '${ORG}', 'owner'),
  ('${ISS}', 'usr_ana', '${ANA}', '${ORG}', 'member'),
  ('${ISS}', 'usr_eve', '${EVE}', '${OTHER_ORG}', 'owner'),
  ('${ISS}', 'usr_bob', '${BOB}', '${ORG}', 'member');
INSERT INTO public.admetos_sessions (user_id, issuer, subject) VALUES
  ('${OWNER}', '${ISS}', 'usr_owner'), ('${ANA}', '${ISS}', 'usr_ana'), ('${EVE}', '${ISS}', 'usr_eve');
`;

function apply(org: string, eventId: string, subject: string, kind: "removed" | "role_changed", role: string, reason = "removed") {
  const type = kind === "removed" ? "com.admetos.accounts.member.removed" : "com.admetos.accounts.member.role_changed";
  return JSON.parse(
    psql(`SELECT public.admetos_apply_member_event('${ISS}', '${org}', '${eventId}', '${type}', '${subject}', '${kind}', '${role}', '${reason}')::text;`),
  ) as { outcome: string; memberships?: number; sessions?: number };
}
const n = (sql: string) => Number(psql(sql));
const memberships = (user: string) => psql(`SELECT coalesce(string_agg(workspace_id::text || ':' || role, ',' ORDER BY workspace_id), '') FROM public.workspace_memberships WHERE user_id = '${user}'`);
const liveSessions = (user: string) => n(`SELECT count(*) FROM public.admetos_sessions WHERE user_id = '${user}' AND revoked_at IS NULL`);
const identity = (subject: string) => psql(`SELECT coalesce(org_id, '-') || '/' || coalesce(org_role, '-') FROM public.admetos_identities WHERE subject = '${subject}'`);

describe.skipIf(!enabled)("Admetos member events (real Postgres)", () => {
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "poggle-members-"));
    if (IS_ROOT) execFileSync("chown", ["postgres", dir]);
    pg("initdb", ["-D", path.join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
    pg("pg_ctl", ["-D", path.join(dir, "data"), "-o", `-k ${dir} -p ${PORT} -c listen_addresses=''`, "-w", "-l", path.join(dir, "log"), "start"]);
    psql(SCHEMA);
    for (const f of ["identity_token_allowed", "apply_identity_gate"]) psql(migrationFunction(f));
    psql(fs.readFileSync(path.join(MIGRATIONS, "20261209000001_admetos_member_events.sql"), "utf8"));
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

  beforeEach(() => {
    psql(SEED);
  });

  it("a removal ends the person's memberships in the org's workspaces, their org link and their sessions, and is audited", () => {
    const r = apply(ORG, "evt_1", "usr_ana", "removed", "member");
    expect(r).toMatchObject({ outcome: "applied", memberships: 1, sessions: 1 });
    // Gone from the org's workspace; their own workspace and another org's stay.
    expect(memberships(ANA)).toBe(`${WS_ANA}:admin,${WS_EVE}:viewer`);
    expect(identity("usr_ana")).toBe("-/-");
    expect(liveSessions(ANA)).toBe(0);
    const audit = psql(`SELECT workspace_id || '|' || actor_type || '|' || actor_id || '|' || event_type || '|' || (metadata->>'reason') FROM public.audit_events`);
    expect(audit).toBe(`${WS_ACME}|system|admetos|member.removed|removed`);
    // Everyone else is untouched.
    expect(memberships(OWNER)).toBe(`${WS_ACME}:admin`);
    expect(liveSessions(OWNER)).toBe(1);
    expect(liveSessions(EVE)).toBe(1);
  });

  it("an owner who leaves stops making their workspace the org's, and keeps it", () => {
    expect(apply(ORG, "evt_owner", "usr_owner", "removed", "owner", "left")).toMatchObject({ outcome: "applied", memberships: 0, sessions: 1 });
    expect(memberships(OWNER)).toBe(`${WS_ACME}:admin`);
    expect(identity("usr_owner")).toBe("-/-");
    expect(psql(`SELECT workspace_id || '|' || (metadata->>'reason') FROM public.audit_events`)).toBe(`${WS_ACME}|left`);
  });

  it("a replay is a no-op", () => {
    apply(ORG, "evt_2", "usr_ana", "removed", "member");
    // Ana is invited back by the owner; the same event again must not remove her.
    psql(`INSERT INTO public.workspace_memberships VALUES ('${WS_ACME}', '${ANA}', 'member')`);
    expect(apply(ORG, "evt_2", "usr_ana", "removed", "member")).toEqual({ outcome: "duplicate" });
    expect(memberships(ANA)).toContain(`${WS_ACME}:member`);
    expect(n("SELECT count(*) FROM public.audit_events")).toBe(1);
  });

  it("another org's event touches nothing in this org", () => {
    // Ana removed from the other org: only her place in that org's workspace ends.
    expect(apply(OTHER_ORG, "evt_3", "usr_ana", "removed", "member")).toMatchObject({ outcome: "applied", memberships: 1, sessions: 0 });
    expect(memberships(ANA)).toBe(`${WS_ACME}:member,${WS_ANA}:admin`);
    // Her link and sessions were for this org, so they stay.
    expect(identity("usr_ana")).toBe(`${ORG}/member`);
    expect(liveSessions(ANA)).toBe(1);
    expect(psql("SELECT workspace_id FROM public.audit_events")).toBe(WS_EVE);
    // Eve removed from this org: she belongs to another one; nothing of hers changes.
    expect(apply(ORG, "evt_4", "usr_eve", "removed", "owner")).toMatchObject({ outcome: "no_member" });
    expect(identity("usr_eve")).toBe(`${OTHER_ORG}/owner`);
    expect(memberships(EVE)).toBe(`${WS_EVE}:admin`);
    expect(liveSessions(EVE)).toBe(1);
    expect(n("SELECT count(*) FROM public.audit_events")).toBe(1);
  });

  it("role_changed sets the org role on an existing link and never creates a link or a membership", () => {
    expect(apply(ORG, "evt_5", "usr_bob", "role_changed", "admin")).toMatchObject({ outcome: "applied" });
    expect(identity("usr_bob")).toBe(`${ORG}/admin`);
    // Bob has no workspace membership, and gets none.
    expect(memberships(BOB)).toBe("");
    // A subject Poggle has never seen: nothing is created.
    expect(apply(ORG, "evt_6", "usr_nobody", "role_changed", "owner")).toEqual({ outcome: "no_member" });
    expect(n("SELECT count(*) FROM public.admetos_identities")).toBe(4);
    // A role change for another org's person does not move their link.
    expect(apply(ORG, "evt_7", "usr_eve", "role_changed", "member")).toMatchObject({ outcome: "no_member" });
    expect(identity("usr_eve")).toBe(`${OTHER_ORG}/owner`);
    // A Poggle workspace role is never touched.
    expect(apply(ORG, "evt_8", "usr_ana", "role_changed", "admin")).toMatchObject({ outcome: "applied" });
    expect(memberships(ANA)).toContain(`${WS_ACME}:member`);
    expect(n("SELECT count(*) FROM public.workspace_memberships")).toBe(5);
  });

  it("keeps the tables and the function away from end users", () => {
    const priv = psql(`SELECT has_function_privilege('authenticated', 'public.admetos_apply_member_event(text,text,text,text,text,text,text,text)', 'EXECUTE')::text
      || ',' || has_table_privilege('authenticated', 'public.admetos_subscriptions', 'SELECT')::text`);
    expect(priv).toBe("false,false");
  });
});
