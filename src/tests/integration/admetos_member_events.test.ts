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
CREATE TABLE auth.users (id uuid PRIMARY KEY, banned_until timestamptz, email text, phone text, raw_user_meta_data jsonb,
  encrypted_password text DEFAULT 'hash', updated_at timestamptz);
CREATE TABLE auth.identities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, identity_data jsonb);
CREATE TABLE auth.refresh_tokens (id bigserial PRIMARY KEY, user_id varchar, revoked boolean, updated_at timestamptz);
CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, not_after timestamptz, updated_at timestamptz);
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
CREATE TABLE public.connections (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, status text DEFAULT 'active', updated_at timestamptz);
CREATE TABLE public.connection_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), connection_id uuid, status text DEFAULT 'active', revoked_at timestamptz);
CREATE TABLE public.workspace_invitations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, email text, status text DEFAULT 'pending');
CREATE TABLE public.user_notification_preferences (user_id uuid, workspace_id uuid, PRIMARY KEY (user_id, workspace_id));
CREATE TABLE public.user_feed_read_cursors (user_id uuid, workspace_id uuid, PRIMARY KEY (user_id, workspace_id));
CREATE TABLE public.oauth_consents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, workspace_id uuid);
CREATE TABLE public.oauth_access_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.oauth_refresh_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.oauth_authorization_codes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.webauthn_credentials (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.webauthn_challenges (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.user_agent_preferences (user_id uuid PRIMARY KEY);
CREATE TABLE public.operator_notification_preferences (user_id uuid PRIMARY KEY);
CREATE TABLE public.audit_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_type text NOT NULL,
  actor_id text NOT NULL, object_type text NOT NULL, object_id text NOT NULL, event_type text NOT NULL, metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now());
`;

const SEED = `
TRUNCATE public.workspaces, public.workspace_memberships, public.admetos_identities, public.admetos_sessions,
  public.audit_events, public.admetos_inbound_events, auth.users, auth.identities, auth.refresh_tokens, auth.sessions,
  public.connections, public.connection_tokens, public.workspace_invitations, public.user_notification_preferences,
  public.user_feed_read_cursors, public.oauth_consents, public.oauth_access_tokens, public.oauth_refresh_tokens,
  public.oauth_authorization_codes, public.webauthn_credentials, public.webauthn_challenges, public.user_agent_preferences,
  public.operator_notification_preferences, public.admetos_org_ends, public.admetos_agent_blocks,
  public.admetos_membership_marks;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('${OWNER}', 'owner@acme.test', '{"full_name":"Olga Owner"}'), ('${ANA}', 'ana@acme.test', '{"full_name":"Ana Lima"}'),
  ('${EVE}', 'eve@other.test', '{"full_name":"Eve Other"}'), ('${BOB}', 'bob@acme.test', '{"full_name":"Bob Acme"}');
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
function erase(org: string, eventId: string, subject: string) {
  return JSON.parse(
    psql(`SELECT public.admetos_apply_person_erased('${ISS}', '${org}', '${eventId}', 'com.admetos.accounts.person.erased', '${subject}')::text;`),
  ) as { outcome: string; memberships?: number; sessions?: number; erased?: boolean };
}
const account = (user: string) =>
  psql(`SELECT coalesce(email, '-') || '|' || coalesce(raw_user_meta_data->>'full_name', '-') || '|' || coalesce(encrypted_password, '-') || '|' || (banned_until IS NOT NULL)::text FROM auth.users WHERE id = '${user}'`);
/** Personal rows: Supabase identity, passkey, OAuth token, preferences. */
function personalRows(user: string, ws: string) {
  psql(`INSERT INTO auth.identities (user_id) VALUES ('${user}');
    INSERT INTO auth.refresh_tokens (user_id, revoked) VALUES ('${user}', false);
    INSERT INTO public.webauthn_credentials (user_id) VALUES ('${user}');
    INSERT INTO public.oauth_access_tokens (user_id) VALUES ('${user}');
    INSERT INTO public.user_agent_preferences (user_id) VALUES ('${user}');
    INSERT INTO public.user_notification_preferences VALUES ('${user}', '${ws}');`);
}
const personal = (user: string) =>
  n(`SELECT (SELECT count(*) FROM auth.identities WHERE user_id = '${user}') + (SELECT count(*) FROM public.webauthn_credentials WHERE user_id = '${user}')
    + (SELECT count(*) FROM public.oauth_access_tokens WHERE user_id = '${user}') + (SELECT count(*) FROM public.user_agent_preferences WHERE user_id = '${user}')
    + (SELECT count(*) FROM public.user_notification_preferences WHERE user_id = '${user}') + (SELECT count(*) FROM auth.refresh_tokens WHERE user_id = '${user}' AND NOT revoked)`);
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
    psql(migrationFunction("admetos_end_account_access"));
    psql(fs.readFileSync(path.join(MIGRATIONS, "20261210000001_admetos_person_erased.sql"), "utf8"));
    psql(fs.readFileSync(path.join(MIGRATIONS, "20261212000001_admetos_lifecycle.sql"), "utf8"));
    psql(fs.readFileSync(path.join(MIGRATIONS, "20261213000001_admetos_membership_versions.sql"), "utf8"));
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

  describe("person.erased", () => {
    beforeEach(() => {
      // Ana is in the org's workspace (WS_ACME) only; she owns WS_ANA.
      psql(`DELETE FROM public.workspace_memberships WHERE user_id = '${ANA}' AND workspace_id = '${WS_EVE}'`);
      personalRows(ANA, WS_ACME);
      personalRows(OWNER, WS_ACME);
    });

    it("a signed erasure removes the person from the org and erases their account, and nobody else's", () => {
      expect(erase(ORG, "evt_e1", "usr_ana")).toMatchObject({ outcome: "applied", memberships: 1, sessions: 1, erased: true });
      expect(memberships(ANA)).toBe(`${WS_ANA}:admin`);
      expect(identity("usr_ana")).toBe("-/-");
      expect(liveSessions(ANA)).toBe(0);
      expect(account(ANA)).toBe("-|Former member||true");
      expect(personal(ANA)).toBe(0);
      // The account row and its workspace stay, so their work keeps its owner id.
      expect(n(`SELECT count(*) FROM public.workspaces WHERE owner_id = '${ANA}'`)).toBe(1);
      expect(psql(`SELECT string_agg(workspace_id || '|' || event_type || '|' || coalesce(metadata->>'reason', '-'), ',' ORDER BY event_type) FROM public.audit_events`)).toBe(
        `${WS_ACME}|member.removed|erased,${WS_ANA}|person.erased|-`,
      );
      // The owner is untouched.
      expect(account(OWNER)).toBe("owner@acme.test|Olga Owner|hash|false");
      expect(personal(OWNER)).toBe(6);
      expect(memberships(OWNER)).toBe(`${WS_ACME}:admin`);
      expect(liveSessions(OWNER)).toBe(1);
    });

    it("a replay is a no-op", () => {
      erase(ORG, "evt_e2", "usr_ana");
      psql(`UPDATE auth.users SET raw_user_meta_data = '{"full_name":"Someone"}' WHERE id = '${ANA}'`);
      expect(erase(ORG, "evt_e2", "usr_ana")).toEqual({ outcome: "duplicate" });
      expect(account(ANA)).toContain("Someone");
      expect(n("SELECT count(*) FROM public.audit_events")).toBe(2);
    });

    it("an unknown subject changes nothing", () => {
      expect(erase(ORG, "evt_e3", "usr_nobody")).toMatchObject({ outcome: "no_member" });
      expect(account(EVE)).toBe("eve@other.test|Eve Other|hash|false");
      expect(memberships(EVE)).toBe(`${WS_EVE}:admin`);
      expect(liveSessions(EVE)).toBe(1);
      expect(n("SELECT count(*) FROM public.audit_events")).toBe(0);
    });

    it("the first erasure from any org erases the account; a later one changes nothing more", () => {
      // The person deleted their Admetos account: an erasure from the other org
      // does not wait for this org's, nor for workspaces someone else owns.
      psql(`INSERT INTO public.workspace_memberships VALUES ('${WS_EVE}', '${ANA}', 'viewer')`);
      expect(erase(OTHER_ORG, "evt_e4", "usr_ana")).toMatchObject({ erased: true });
      expect(account(ANA)).toBe("-|Former member||true");
      expect(personal(ANA)).toBe(0);
      expect(identity("usr_ana")).toBe("-/-");
      expect(n(`SELECT count(*) FROM public.admetos_identities WHERE subject = 'usr_ana' AND erased_at IS NOT NULL`)).toBe(1);
      expect(liveSessions(ANA)).toBe(0);
      // The other org's erasure ended her place in its workspace; this org's ends hers here, and erases nothing twice.
      expect(memberships(ANA)).toBe(`${WS_ACME}:member,${WS_ANA}:admin`);
      expect(erase(ORG, "evt_e5", "usr_ana")).toMatchObject({ erased: false });
      expect(memberships(ANA)).toBe(`${WS_ANA}:admin`);
      expect(n(`SELECT count(*) FROM public.audit_events WHERE event_type = 'person.erased'`)).toBe(1);
    });

    it("ends access whether it arrives before or after member.removed", () => {
      // Before: the erasure removes; the late member.removed finds nothing to do.
      expect(erase(ORG, "evt_e7", "usr_ana")).toMatchObject({ outcome: "applied", erased: true });
      expect(apply(ORG, "evt_r7", "usr_ana", "removed", "member")).toMatchObject({ outcome: "no_member" });
      expect(memberships(ANA)).toBe(`${WS_ANA}:admin`);
      // After: member.removed has cleared the link; the erasure still erases.
      expect(apply(ORG, "evt_r8", "usr_bob", "removed", "member")).toMatchObject({ outcome: "applied" });
      expect(erase(ORG, "evt_e8", "usr_bob")).toMatchObject({ outcome: "applied", erased: true });
      expect(account(BOB)).toBe("-|Former member||true");
    });
  });

  describe("org and agent lifecycle", () => {
    const orgEnded = (org: string, eventId: string, reason: "installation_removed" | "organization_deleted") =>
      JSON.parse(
        psql(`SELECT public.admetos_apply_org_ended('${ISS}', '${org}', '${eventId}', 'com.admetos.accounts.${reason === "installation_removed" ? "installation.removed" : "organization.deleted"}', '${reason}')::text;`),
      ) as { outcome: string; sessions?: number; memberships?: number; links?: number };
    const agent = (eventId: string, kind: "agent_stopped" | "agent_active", block: string | null, at: string, id = "agt_builder0001") =>
      (JSON.parse(
        psql(`SELECT public.admetos_apply_agent_change('${ORG}', '${eventId}', 'com.admetos.govern.agent.status_changed', '${kind}', '${id}', ${block ? `'${block}'` : "NULL"}, '${at}')::text;`),
      ) as { outcome: string }).outcome;
    const block = (id = "agt_builder0001") =>
      psql(`SELECT coalesce((SELECT reason FROM public.admetos_agent_blocks WHERE org_id = '${ORG}' AND agent_id = '${id}'), '-')`);
    const end = (org: string) => psql(`SELECT coalesce((SELECT reason FROM public.admetos_org_ends WHERE org_id = '${org}'), '-')`);

    it("an uninstall ends the org's sessions and keeps memberships and links; a replay is a duplicate", () => {
      expect(orgEnded(ORG, "evt_u1", "installation_removed")).toMatchObject({ outcome: "applied", sessions: 2, memberships: 0, links: 0 });
      expect(end(ORG)).toBe("installation_removed");
      expect(liveSessions(OWNER) + liveSessions(ANA)).toBe(0);
      expect(memberships(ANA)).toBe(`${WS_ACME}:member,${WS_ANA}:admin,${WS_EVE}:viewer`);
      expect(identity("usr_ana")).toBe(`${ORG}/member`);
      // The other org is untouched.
      expect(liveSessions(EVE)).toBe(1);
      expect(end(OTHER_ORG)).toBe("-");
      expect(psql(`SELECT workspace_id || '|' || event_type FROM public.audit_events`)).toBe(`${WS_ACME}|org.uninstalled`);
      expect(orgEnded(ORG, "evt_u1", "installation_removed")).toEqual({ outcome: "duplicate" });
    });

    it("a deletion also ends memberships in the org's workspaces and the org links, keeps owners' workspaces, and is never downgraded", () => {
      expect(orgEnded(ORG, "evt_d1", "organization_deleted")).toMatchObject({ outcome: "applied", sessions: 2, memberships: 1, links: 3 });
      expect(memberships(ANA)).toBe(`${WS_ANA}:admin,${WS_EVE}:viewer`);
      expect(memberships(OWNER)).toBe(`${WS_ACME}:admin`);
      expect(identity("usr_ana")).toBe("-/-");
      expect(identity("usr_eve")).toBe(`${OTHER_ORG}/owner`);
      expect(orgEnded(ORG, "evt_d2", "installation_removed")).toMatchObject({ outcome: "applied" });
      expect(end(ORG)).toBe("organization_deleted");
    });

    it("revocation and deletion are for good; Govern's active lifts only an older Govern status; replays are duplicates", () => {
      expect(agent("evt_a1", "agent_stopped", "govern_status", "2026-12-08T10:00:00Z")).toBe("applied");
      expect(block()).toBe("govern_status");
      expect(agent("evt_a2", "agent_active", null, "2026-12-08T09:00:00Z")).toBe("unchanged");
      expect(agent("evt_a3", "agent_stopped", "govern_status", "2026-12-08T08:00:00Z")).toBe("unchanged");
      expect(agent("evt_a4", "agent_active", null, "2026-12-08T11:00:00Z")).toBe("applied");
      expect(block()).toBe("-");
      expect(agent("evt_a4", "agent_active", null, "2026-12-08T11:00:00Z")).toBe("duplicate");
      expect(agent("evt_a5", "agent_stopped", "revoked", "2026-12-08T12:00:00Z")).toBe("applied");
      expect(agent("evt_a6", "agent_active", null, "2026-12-09T00:00:00Z")).toBe("unchanged");
      expect(agent("evt_a7", "agent_stopped", "govern_status", "2026-12-09T00:00:00Z")).toBe("unchanged");
      expect(block()).toBe("revoked");
      expect(agent("evt_a8", "agent_stopped", "govern_deleted", "2026-12-08T13:00:00Z", "agt_other00001")).toBe("applied");
      expect(agent("evt_a9", "agent_active", null, "2026-12-09T00:00:00Z", "agt_other00001")).toBe("unchanged");
      expect(block("agt_other00001")).toBe("govern_deleted");
    });
  });

  describe("membership versions", () => {
    const TYPES = { removed: "member.removed", role_changed: "member.role_changed", erased: "person.erased" } as const;
    const change = (eventId: string, subject: string, kind: keyof typeof TYPES, version: number | null, role = "member") =>
      JSON.parse(
        psql(`SELECT public.admetos_apply_member_change('${ISS}', '${ORG}', '${eventId}', 'com.admetos.accounts.${TYPES[kind]}', '${subject}', '${kind}', '${role}', 'removed', ${version ?? "NULL"})::text;`),
      ) as { outcome: string; erased?: boolean };
    const admit = (subject: string, version: number | null) =>
      psql(`SELECT public.admetos_admit_membership('${ISS}', '${ORG}', '${subject}', ${version ?? "NULL"})::text`) === "true";
    const mark = (subject: string) =>
      psql(`SELECT coalesce((SELECT version::text FROM public.admetos_membership_marks WHERE issuer = '${ISS}' AND org_id = '${ORG}' AND subject = '${subject}'), '-')`);

    it("two role changes delivered out of order leave the newer", () => {
      expect(change("evt_v3", "usr_ana", "role_changed", 3, "admin")).toMatchObject({ outcome: "applied" });
      expect(change("evt_v2", "usr_ana", "role_changed", 2, "owner")).toEqual({ outcome: "ignored" });
      expect(identity("usr_ana")).toBe(`${ORG}/admin`);
      expect(mark("usr_ana")).toBe("3");
      // Once stamped, an unstamped change is older; a replay of the ignored one is a duplicate.
      expect(change("evt_unstamped", "usr_ana", "role_changed", null, "owner")).toEqual({ outcome: "ignored" });
      expect(change("evt_v2", "usr_ana", "role_changed", 2, "owner")).toEqual({ outcome: "duplicate" });
      expect(identity("usr_ana")).toBe(`${ORG}/admin`);
    });

    it("a sign-in with a token from before a removal is refused; one from a later change is admitted", () => {
      expect(change("evt_r5", "usr_ana", "removed", 5)).toMatchObject({ outcome: "applied" });
      expect(identity("usr_ana")).toBe("-/-");
      expect(admit("usr_ana", 4)).toBe(false);
      expect(admit("usr_ana", null)).toBe(false);
      expect(mark("usr_ana")).toBe("5");
      expect(admit("usr_ana", 6)).toBe(true);
      expect(mark("usr_ana")).toBe("6");
      // The removal is not undone by a late role change from before it.
      expect(change("evt_c4", "usr_ana", "role_changed", 4, "admin")).toEqual({ outcome: "ignored" });
    });

    it("a removal for a person Poggle has never seen still sets the mark their later sign-in is checked against", () => {
      expect(change("evt_r5x", "usr_newcomer", "removed", 5)).toMatchObject({ outcome: "no_member" });
      expect(mark("usr_newcomer")).toBe("5");
      expect(admit("usr_newcomer", 4)).toBe(false);
      expect(admit("usr_newcomer", 5)).toBe(true);
    });

    it("an erasure applies whatever its version, and the mark outlives it", () => {
      expect(change("evt_r9", "usr_ana", "removed", 9)).toMatchObject({ outcome: "applied" });
      expect(change("evt_e2", "usr_ana", "erased", 2)).toMatchObject({ outcome: "applied", erased: true });
      expect(change("evt_e0", "usr_bob", "erased", null)).toMatchObject({ outcome: "applied", erased: true });
      expect(mark("usr_ana")).toBe("9");
      expect(admit("usr_ana", 8)).toBe(false);
    });

    it("keeps the marks and the functions away from end users", () => {
      const priv = psql(`SELECT has_table_privilege('authenticated', 'public.admetos_membership_marks', 'SELECT')::text
        || ',' || has_function_privilege('authenticated', 'public.admetos_admit_membership(text,text,text,bigint)', 'EXECUTE')::text
        || ',' || has_function_privilege('authenticated', 'public.admetos_apply_member_change(text,text,text,text,text,text,text,text,bigint)', 'EXECUTE')::text`);
      expect(priv).toBe("false,false,false");
    });
  });

  it("keeps the tables and the function away from end users", () => {
    const priv = psql(`SELECT has_function_privilege('authenticated', 'public.admetos_apply_member_event(text,text,text,text,text,text,text,text)', 'EXECUTE')::text
      || ',' || has_function_privilege('authenticated', 'public.admetos_apply_person_erased(text,text,text,text,text)', 'EXECUTE')::text
      || ',' || has_table_privilege('authenticated', 'public.admetos_subscriptions', 'SELECT')::text
      || ',' || has_function_privilege('authenticated', 'public.admetos_apply_org_ended(text,text,text,text,text)', 'EXECUTE')::text
      || ',' || has_function_privilege('authenticated', 'public.admetos_apply_agent_change(text,text,text,text,text,text,timestamptz)', 'EXECUTE')::text
      || ',' || has_table_privilege('authenticated', 'public.admetos_org_ends', 'SELECT')::text
      || ',' || has_table_privilege('authenticated', 'public.admetos_agent_blocks', 'SELECT')::text`);
    expect(priv).toBe("false,false,false,false,false,false,false");
  });
});
