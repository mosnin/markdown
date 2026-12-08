import fs from "node:fs";
import path from "node:path";
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, exportJWK, generateKeyPair, jwtVerify, SignJWT, type JWK, type JWTPayload } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

import { ADMETOS_BACKCHANNEL_PATH, ADMETOS_CALLBACK_PATH, admetosConfig, isAdmetosEnabled } from "@/lib/admetos/config";
import { openFlow, sealFlow, sha256Hex } from "@/lib/admetos/cookies";
import {
  ACCOUNT_AMBIGUOUS,
  ACCOUNT_LINKED_ELSEWHERE,
  EMAIL_UNVERIFIED,
  signIn,
  ACCOUNT_ERASED,
  ORG_DELETED,
  MEMBERSHIP_STALE,
  type AdmetosRepo,
  type OrgClaim,
  type OrgEndReason,
  type SessionRow,
} from "@/lib/admetos/core";
import { membershipChangeApplies } from "@/lib/admetos/membership";
import { backchannelLogout, completeSignIn, endSessionUrl, safeRelativePath, sessionFromCookie, startSignIn } from "@/lib/admetos/flow";
import type { Discovery } from "@/lib/admetos/oidc";
import { mintSupabaseToken, SUPABASE_TOKEN_ISSUER } from "@/lib/admetos/supabase_token";

/**
 * Sign in with Admetos, offline: a fake ES256 issuer signs every token, the
 * token endpoint is a stub, and Poggle's records live in an in-memory model of
 * the tables the production repository touches (auth.users, connections and
 * their tokens, admetos_*), with the same linking and revocation semantics as
 * supabase/migrations/20261207000001_admetos_identity.sql.
 */

const ISSUER = "https://accounts.test";
const CLIENT_ID = "poggle-web";
const AUDIENCE = "urn:admetos:app:poggle";
const ENV = {
  ADMETOS_ISSUER: ISSUER,
  ADMETOS_CLIENT_ID: CLIENT_ID,
  ADMETOS_CLIENT_SECRET: "client-secret-placeholder",
  NEXT_PUBLIC_APP_URL: "https://poggle.test",
};
const config = admetosConfig(ENV)!;
const discovery: Discovery = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/oauth2/authorize`,
  token_endpoint: `${ISSUER}/oauth2/token`,
  jwks_uri: `${ISSUER}/.well-known/jwks.json`,
  end_session_endpoint: `${ISSUER}/oauth2/logout`,
};
const ORG = { id: "org_abcdefgh12", slug: "acme", name: "Acme", role: "owner" };
const KID = "test-key";

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("ES256")).privateKey;
  const pub = (await exportJWK(pair.publicKey)) as JWK;
  jwks = createLocalJWKSet({ keys: [{ ...pub, kid: KID, alg: "ES256", use: "sig" }] });
});

function sign(payload: JWTPayload, opts: { typ?: string; key?: CryptoKey; exp?: string | number | null; iat?: number } = {}) {
  const jwt = new SignJWT(payload).setProtectedHeader({ alg: "ES256", kid: KID, ...(opts.typ ? { typ: opts.typ } : {}) });
  if (opts.iat !== undefined) jwt.setIssuedAt(opts.iat);
  else jwt.setIssuedAt();
  if (opts.exp !== null) jwt.setExpirationTime(opts.exp ?? "5m");
  return jwt.sign(opts.key ?? privateKey);
}

function idToken(nonce: string, claims: JWTPayload = {}, opts: Parameters<typeof sign>[1] = {}) {
  return sign({ iss: ISSUER, aud: CLIENT_ID, sub: "sub_ada", nonce, email: "ada@example.com", email_verified: true, name: "Ada", sid: "sid_1", ...claims }, opts);
}

function accessToken(claims: JWTPayload = {}, opts: { typ?: string } = {}) {
  return sign({ iss: ISSUER, aud: AUDIENCE, sub: "sub_ada", client_id: CLIENT_ID, app: "poggle", scope: "openid profile email org:read", org: ORG, sid: "sid_1", jti: `at_${Math.random()}`, ...claims }, { typ: "at+jwt", ...opts });
}

function logoutToken(claims: JWTPayload = {}, opts: { typ?: string; iat?: number } = {}) {
  return sign(
    { iss: ISSUER, aud: CLIENT_ID, sub: "sub_ada", sid: "sid_1", jti: `jti_${Math.random()}`, events: { "http://schemas.openid.net/event/backchannel-logout": {} }, ...claims },
    { typ: "logout+jwt", exp: null, ...opts }
  );
}

// ─── In-memory model of the production tables ────────────────────────────────

type MemUser = { id: string; email: string; passwordDisabled: boolean; supabaseSessionsEnded: boolean };
type MemDb = {
  users: MemUser[];
  connections: Array<{ id: string; ownerId: string; status: string }>;
  connectionTokens: Array<{ id: string; connectionId: string; status: string; revokedAt: number | null }>;
  identities: Array<{ issuer: string; subject: string; userId: string; org: OrgClaim | null; erased?: boolean }>;
  orgEnds: Map<string, OrgEndReason>;
  sessions: Array<SessionRow & { tokenHash: string }>;
  jtis: Array<{ issuer: string; jti: string }>;
  /** admetos_membership_marks: newest membership version applied per issuer/org/subject. */
  marks: Map<string, number>;
};

function emptyDb(): MemDb {
  return { users: [], connections: [], connectionTokens: [], identities: [], sessions: [], jtis: [], orgEnds: new Map(), marks: new Map() };
}

let ids = 0;
const nextId = (p: string) => `${p}_${++ids}`;

function memoryRepo(db: MemDb): AdmetosRepo {
  function endAccountAccess(userId: string, now: number) {
    const user = db.users.find((u) => u.id === userId)!;
    user.passwordDisabled = true;
    user.supabaseSessionsEnded = true;
    for (const s of db.sessions) if (s.userId === userId && s.revokedAt === null) s.revokedAt = now;
    for (const c of db.connections.filter((c) => c.ownerId === userId)) {
      c.status = "revoked";
      for (const t of db.connectionTokens) if (t.connectionId === c.id && t.status !== "revoked") Object.assign(t, { status: "revoked", revokedAt: now });
    }
  }
  return {
    async findIdentity(issuer, subject) {
      const row = db.identities.find((i) => i.issuer === issuer && i.subject === subject);
      return row ? { userId: row.userId, erased: !!row.erased } : null;
    },
    async orgEnd(orgId) {
      return db.orgEnds.get(orgId) ?? null;
    },
    async reinstalled(orgId) {
      if (db.orgEnds.get(orgId) === "installation_removed") db.orgEnds.delete(orgId);
    },
    async usersByEmail(email) {
      return db.users.filter((u) => u.email.toLowerCase() === email.toLowerCase()).map((u) => u.id);
    },
    async linkExisting(issuer, subject, userId) {
      if (db.identities.some((i) => i.issuer === issuer && i.subject === subject)) return "identity_exists";
      if (db.identities.some((i) => i.userId === userId)) return ACCOUNT_LINKED_ELSEWHERE;
      db.identities.push({ issuer, subject, userId, org: null });
      endAccountAccess(userId, Date.now());
      return "linked";
    },
    async createUser({ email }) {
      const id = nextId("user");
      db.users.push({ id, email, passwordDisabled: false, supabaseSessionsEnded: false });
      return id;
    },
    async insertIdentity({ issuer, subject, userId }) {
      if (db.identities.some((i) => (i.issuer === issuer && i.subject === subject) || i.userId === userId)) return false;
      db.identities.push({ issuer, subject, userId, org: null });
      return true;
    },
    async admitMembership(issuer, orgId, subject, version) {
      const key = `${issuer}|${orgId}|${subject}`;
      if (!membershipChangeApplies(db.marks.get(key), version)) return false;
      if (version !== undefined) db.marks.set(key, version);
      return true;
    },
    async syncOrg(userId, org) {
      const row = db.identities.find((i) => i.userId === userId)!;
      row.org = { ...org };
    },
    async insertSession(row) {
      const id = nextId("session");
      db.sessions.push({ ...row, id, revokedAt: null });
      return id;
    },
    async sessionByTokenHash(tokenHash) {
      return db.sessions.find((s) => s.tokenHash === tokenHash) ?? null;
    },
    async revokeSession(id, now) {
      const s = db.sessions.find((s) => s.id === id);
      if (s && s.revokedAt === null) s.revokedAt = now;
    },
    async revokeSessions({ issuer, sid, subject }, now) {
      const hits = db.sessions.filter(
        (s) => s.issuer === issuer && s.revokedAt === null && (sid ? s.sid === sid && (!subject || s.subject === subject) : !!subject && s.subject === subject)
      );
      for (const s of hits) s.revokedAt = now;
      return hits.length;
    },
    async consumeJti({ issuer, jti }) {
      if (db.jtis.some((j) => j.issuer === issuer && j.jti === jti)) return false;
      db.jtis.push({ issuer, jti });
      return true;
    },
  };
}

function seedExisting(db: MemDb, email = "Ada@Example.com"): MemUser {
  const user: MemUser = { id: nextId("user"), email, passwordDisabled: false, supabaseSessionsEnded: false };
  db.users.push(user);
  const connection = { id: nextId("conn"), ownerId: user.id, status: "active" };
  db.connections.push(connection);
  db.connectionTokens.push({ id: nextId("tok"), connectionId: connection.id, status: "active", revokedAt: null });
  return user;
}

type Tokens = { id_token?: string; access_token?: string };

/** Runs the whole callback against a fake token endpoint that returns the given tokens. */
async function callback(db: MemDb, tokens: (nonce: string) => Promise<Tokens>, opts: { state?: string; flowCookie?: string | null } = {}) {
  const { url, flowCookie } = await startSignIn({ config, discovery, returnTo: "/app" });
  const authorize = new URL(url);
  const nonce = authorize.searchParams.get("nonce")!;
  const sent: URLSearchParams[] = [];
  const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
    sent.push(new URLSearchParams(String(init?.body)));
    return new Response(JSON.stringify(await tokens(nonce)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const query = new URLSearchParams({ code: "code_1", state: opts.state ?? authorize.searchParams.get("state")! });
  const result = await completeSignIn({
    config,
    discovery,
    jwks,
    repo: memoryRepo(db),
    query,
    flowCookie: opts.flowCookie === null ? undefined : (opts.flowCookie ?? flowCookie),
    fetchImpl,
  });
  return { result, sent, authorize };
}

const good = async (nonce: string): Promise<Tokens> => ({ id_token: await idToken(nonce), access_token: await accessToken() });

// ─── Config ──────────────────────────────────────────────────────────────────

describe("admetos config", () => {
  it("is off unless issuer, client id and client secret are all set", () => {
    expect(isAdmetosEnabled({})).toBe(false);
    expect(isAdmetosEnabled({ ...ENV, ADMETOS_CLIENT_SECRET: "" })).toBe(false);
    expect(isAdmetosEnabled({ ...ENV, ADMETOS_CLIENT_ID: "  " })).toBe(false);
    expect(isAdmetosEnabled({ ...ENV, ADMETOS_ISSUER: undefined })).toBe(false);
    expect(isAdmetosEnabled(ENV)).toBe(true);
  });

  it("names the app as the resource and derives its URLs", () => {
    expect(config.audience).toBe(AUDIENCE);
    expect(config.redirectUri).toBe(`https://poggle.test${ADMETOS_CALLBACK_PATH}`);
    expect(admetosConfig({ ...ENV, ADMETOS_ISSUER: `${ISSUER}/` })!.issuer).toBe(ISSUER);
  });
});

// ─── Authorization request ───────────────────────────────────────────────────

describe("authorization request", () => {
  it("uses code + PKCE S256 + state + nonce and names the app as the resource", async () => {
    const { url, flowCookie } = await startSignIn({ config, discovery, returnTo: "//evil.test" });
    const params = new URL(url).searchParams;
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe(CLIENT_ID);
    expect(params.get("redirect_uri")).toBe(config.redirectUri);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get("state")).toBeTruthy();
    expect(params.get("nonce")).toBeTruthy();
    expect(params.get("resource")).toBe(AUDIENCE);
    expect(params.get("scope")).toBe("openid profile email org:read");
    const flow = await openFlow(flowCookie, config.clientSecret);
    expect(flow?.returnTo).toBe("/welcome");
    expect(flow?.state).toBe(params.get("state"));
    expect(flow?.verifier).not.toBe(params.get("code_challenge"));
  });

  it("only returns to same-origin paths", () => {
    expect(safeRelativePath("/app/settings", "/x")).toBe("/app/settings");
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "/a\nb", "", null]) expect(safeRelativePath(bad, "/x")).toBe("/x");
  });

  it("opens the flow cookie only with the right key and before it expires", async () => {
    const flow = { state: "s", nonce: "n", verifier: "v", returnTo: "/app" };
    const sealed = await sealFlow(flow, config.clientSecret);
    expect(await openFlow(sealed, config.clientSecret)).toEqual(flow);
    expect(await openFlow(sealed, "another-secret")).toBeNull();
    expect(await openFlow(sealed, config.clientSecret, Date.now() + 11 * 60_000)).toBeNull();
    const [iv, body] = sealed.split(".");
    const tampered = `${iv}.${body[0] === "A" ? "B" : "A"}${body.slice(1)}`;
    expect(await openFlow(tampered, config.clientSecret)).toBeNull();
  });
});

// ─── Callback ────────────────────────────────────────────────────────────────

describe("callback", () => {
  it("signs in, sending resource and the PKCE verifier on the token request", async () => {
    const db = emptyDb();
    const { result, sent } = await callback(db, good);
    expect(result.ok).toBe(true);
    expect(sent[0].get("grant_type")).toBe("authorization_code");
    expect(sent[0].get("resource")).toBe(AUDIENCE);
    expect(sent[0].get("code_verifier")).toBeTruthy();
    if (!result.ok) return;
    expect(result.returnTo).toBe("/app");
    expect(result.linked).toBe(false);
    const session = await sessionFromCookie(memoryRepo(db), result.sessionToken);
    expect(session?.userId).toBe(result.userId);
    expect(session?.sid).toBe("sid_1");
    expect(db.users).toHaveLength(1);
    // Only the token's hash is stored.
    expect(db.sessions[0].tokenHash).toBe(await sha256Hex(result.sessionToken));
    expect(JSON.stringify(db)).not.toContain(result.sessionToken);
  });

  const refusals: Array<[string, (nonce: string) => Promise<Tokens>]> = [
    ["wrong nonce", async () => ({ id_token: await idToken("other"), access_token: await accessToken() })],
    ["id token without nonce", async (n) => ({ id_token: await idToken(n, { nonce: undefined }), access_token: await accessToken() })],
    ["wrong issuer", async (n) => ({ id_token: await idToken(n, { iss: "https://evil.test" }), access_token: await accessToken() })],
    ["wrong audience", async (n) => ({ id_token: await idToken(n, { aud: "someone-else" }), access_token: await accessToken() })],
    ["azp of another client", async (n) => ({ id_token: await idToken(n, { aud: [CLIENT_ID, "x"], azp: "x" }), access_token: await accessToken() })],
    ["several audiences and no azp", async (n) => ({ id_token: await idToken(n, { aud: [CLIENT_ID, "x"] }), access_token: await accessToken() })],
    ["expired id token", async (n) => ({ id_token: await idToken(n, {}, { exp: Math.floor(Date.now() / 1000) - 3600 }), access_token: await accessToken() })],
    ["id token without exp", async (n) => ({ id_token: await idToken(n, {}, { exp: null }), access_token: await accessToken() })],
    ["unknown signing key", async (n) => ({ id_token: await idToken(n, {}, { key: otherKey }), access_token: await accessToken() })],
    [
      "HS256 id token",
      async (n) => ({
        id_token: await new SignJWT({ iss: ISSUER, aud: CLIENT_ID, sub: "sub_ada", nonce: n, email: "ada@example.com", email_verified: true })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(new TextEncoder().encode("x".repeat(40))),
        access_token: await accessToken(),
      }),
    ],
    ["access token not at+jwt", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({}, { typ: "JWT" }) })],
    ["access token for another app", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ aud: "urn:admetos:app:other" }) })],
    ["access token from another issuer", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ iss: "https://evil.test" }) })],
    ["access token without org", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ org: undefined }) })],
    ["org as an array", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ org: [ORG] }) })],
    ["machine (app) org role", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ org: { ...ORG, role: "app" } }) })],
    ["unknown org role", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ org: { ...ORG, role: "superuser" } }) })],
    ["different subject", async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ sub: "sub_eve" }) })],
    ["no access token", async (n) => ({ id_token: await idToken(n) })],
    ["no id token", async () => ({ access_token: await accessToken() })],
  ];
  for (const [name, tokens] of refusals) {
    it(`refuses: ${name}`, async () => {
      const db = emptyDb();
      const { result } = await callback(db, tokens);
      expect(result.ok).toBe(false);
      expect(db.sessions).toHaveLength(0);
      expect(db.users).toHaveLength(0);
    });
  }

  it("refuses a wrong state, a provider error, and a missing or forged flow cookie", async () => {
    expect((await callback(emptyDb(), good, { state: "forged" })).result).toEqual({ ok: false, reason: "state_mismatch" });
    expect((await callback(emptyDb(), good, { flowCookie: null })).result).toEqual({ ok: false, reason: "flow_invalid" });
    const foreign = await sealFlow({ state: "s", nonce: "n", verifier: "v", returnTo: "/" }, "another-secret");
    expect((await callback(emptyDb(), good, { flowCookie: foreign })).result).toEqual({ ok: false, reason: "flow_invalid" });

    const { url, flowCookie } = await startSignIn({ config, discovery, returnTo: null });
    const state = new URL(url).searchParams.get("state")!;
    const result = await completeSignIn({
      config,
      discovery,
      jwks,
      repo: memoryRepo(emptyDb()),
      query: new URLSearchParams({ state, error: "access_denied" }),
      flowCookie,
    });
    expect(result).toEqual({ ok: false, reason: "provider_error" });
  });

  it("refuses when the token endpoint fails", async () => {
    const { url, flowCookie } = await startSignIn({ config, discovery, returnTo: null });
    const state = new URL(url).searchParams.get("state")!;
    const result = await completeSignIn({
      config,
      discovery,
      jwks,
      repo: memoryRepo(emptyDb()),
      query: new URLSearchParams({ state, code: "c" }),
      flowCookie,
      fetchImpl: (async () => new Response("{}", { status: 400 })) as typeof fetch,
    });
    expect(result).toEqual({ ok: false, reason: "token_exchange_failed" });
  });
});

// ─── Linking ─────────────────────────────────────────────────────────────────

describe("linking", () => {
  it("links the one account with the verified email on the first sign-in and ends everything it had", async () => {
    const db = emptyDb();
    const existing = seedExisting(db);
    const earlier = { id: "session_old", userId: existing.id, issuer: ISSUER, subject: "sub_old", sid: null, expiresAt: Date.now() + 1e6, revokedAt: null, tokenHash: "h" };
    db.sessions.push(earlier);

    const { result } = await callback(db, good);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.linked).toBe(true);
    expect(result.userId).toBe(existing.id);
    expect(db.users).toHaveLength(1);

    // Revoked or disabled, never deleted.
    expect(existing.passwordDisabled).toBe(true);
    expect(existing.supabaseSessionsEnded).toBe(true);
    expect(db.sessions.find((s) => s.id === "session_old")!.revokedAt).not.toBeNull();
    expect(db.connections).toHaveLength(1);
    expect(db.connections[0].status).toBe("revoked");
    expect(db.connectionTokens).toHaveLength(1);
    expect(db.connectionTokens[0].status).toBe("revoked");
    // The new session is untouched by the revocation.
    expect((await sessionFromCookie(memoryRepo(db), result.sessionToken))?.userId).toBe(existing.id);
  });

  it("resolves later sign-ins by subject alone, without revoking again", async () => {
    const db = emptyDb();
    const existing = seedExisting(db);
    const first = await callback(db, good);
    // A connection created after linking survives later sign-ins.
    db.connections.push({ id: "conn_new", ownerId: existing.id, status: "active" });

    const later = await callback(db, async (n) => ({ id_token: await idToken(n, { email: "ada.new@example.com" }), access_token: await accessToken() }));
    expect(later.result.ok && later.result.userId).toBe(existing.id);
    expect(later.result.ok && later.result.linked).toBe(false);
    expect(db.connections.find((c) => c.id === "conn_new")!.status).toBe("active");
    // The first session is still live: a new sign-in does not end other devices.
    expect(first.result.ok && (await sessionFromCookie(memoryRepo(db), first.result.sessionToken))).toBeTruthy();
  });

  it("never links on a later sign-in, even when the email now matches someone", async () => {
    const db = emptyDb();
    const first = await callback(db, good);
    const victim = seedExisting(db, "victim@example.com");
    const later = await callback(db, async (n) => ({ id_token: await idToken(n, { email: "victim@example.com" }), access_token: await accessToken() }));
    expect(later.result.ok && later.result.userId).toBe(first.result.ok && first.result.userId);
    expect(victim.passwordDisabled).toBe(false);
    expect(db.connections.every((c) => c.status === "active")).toBe(true);
  });

  it("creates a new account when no account matches", async () => {
    const db = emptyDb();
    seedExisting(db, "someone@example.com");
    const { result } = await callback(db, good);
    expect(result.ok && result.linked).toBe(false);
    expect(db.users).toHaveLength(2);
    expect(db.connections[0].status).toBe("active");
  });

  it("refuses when more than one account matches", async () => {
    const db = emptyDb();
    seedExisting(db, "ada@example.com");
    seedExisting(db, "ADA@example.com");
    const { result } = await callback(db, good);
    expect(result).toEqual({ ok: false, reason: ACCOUNT_AMBIGUOUS });
    expect(db.users.every((u) => !u.passwordDisabled)).toBe(true);
    expect(db.sessions).toHaveLength(0);
  });

  it("refuses an unverified email on a first sign-in, and does not link it", async () => {
    const db = emptyDb();
    const existing = seedExisting(db);
    for (const emailVerified of [false, "true", undefined]) {
      const { result } = await callback(db, async (n) => ({ id_token: await idToken(n, { email_verified: emailVerified }), access_token: await accessToken() }));
      expect(result).toEqual({ ok: false, reason: EMAIL_UNVERIFIED });
    }
    expect(existing.passwordDisabled).toBe(false);
    expect(db.identities).toHaveLength(0);
  });

  it("refuses to link an account another subject already holds", async () => {
    const db = emptyDb();
    const existing = seedExisting(db);
    db.identities.push({ issuer: ISSUER, subject: "sub_other", userId: existing.id, org: null });
    const { result } = await callback(db, good);
    expect(result).toEqual({ ok: false, reason: ACCOUNT_LINKED_ELSEWHERE });
  });

  it("keeps the org and its role in sync on every sign-in", async () => {
    const db = emptyDb();
    await callback(db, good);
    expect(db.identities[0].org).toEqual(ORG);
    await callback(db, async (n) => ({ id_token: await idToken(n), access_token: await accessToken({ org: { ...ORG, role: "member" } }) }));
    expect(db.identities[0].org?.role).toBe("member");
  });

  it("refuses an erased person and never fills their link in again", async () => {
    const db = emptyDb();
    const first = await callback(db, good);
    expect(first.result.ok).toBe(true);
    // What person.erased leaves: the link kept, its org cleared, marked erased.
    Object.assign(db.identities[0], { org: null, erased: true });
    const sessionsBefore = db.sessions.length;
    const again = await callback(db, good);
    expect(again.result).toEqual({ ok: false, reason: ACCOUNT_ERASED });
    expect(db.identities[0].org).toBeNull();
    expect(db.sessions).toHaveLength(sessionsBefore);
    expect(db.users).toHaveLength(1);
  });

  it("refuses sign-in through a deleted org, and an uninstalled org is back on sign-in", async () => {
    const db = emptyDb();
    db.orgEnds.set(ORG.id, "organization_deleted");
    expect((await callback(db, good)).result).toEqual({ ok: false, reason: ORG_DELETED });
    expect(db.identities).toHaveLength(0);
    expect(db.sessions).toHaveLength(0);

    db.orgEnds.set(ORG.id, "installation_removed");
    const back = await callback(db, good);
    expect(back.result.ok).toBe(true);
    expect(db.orgEnds.has(ORG.id)).toBe(false);
    expect(db.identities[0].org).toEqual(ORG);
  });

  describe("membership versions", () => {
    const stamped = (version: unknown) => async (n: string): Promise<Tokens> => ({
      id_token: await idToken(n),
      access_token: await accessToken({ org: { ...ORG, membershipVersion: version } }),
    });
    const mark = (db: MemDb) => db.marks.get(`${ISSUER}|${ORG.id}|sub_ada`);

    it("a sign-in moves the mark, and a token from before a newer change is refused without writing anything", async () => {
      const db = emptyDb();
      expect((await callback(db, stamped(3))).result.ok).toBe(true);
      expect(mark(db)).toBe(3);
      // Accounts removed them at version 5 (the event moved the mark).
      db.marks.set(`${ISSUER}|${ORG.id}|sub_ada`, 5);
      db.identities[0].org = null;
      const sessions = db.sessions.length;

      expect((await callback(db, stamped(4))).result).toEqual({ ok: false, reason: MEMBERSHIP_STALE });
      expect((await callback(db, good)).result).toEqual({ ok: false, reason: MEMBERSHIP_STALE });
      expect(db.identities[0].org).toBeNull();
      expect(db.sessions).toHaveLength(sessions);
      expect(mark(db)).toBe(5);

      // Re-added at version 6: the org link comes back.
      expect((await callback(db, stamped(6))).result.ok).toBe(true);
      expect(db.identities[0].org).toMatchObject({ id: ORG.id, role: ORG.role });
      expect(mark(db)).toBe(6);
    });

    it("a removal recorded before the person ever signed in still refuses their older token", async () => {
      const db = emptyDb();
      db.marks.set(`${ISSUER}|${ORG.id}|sub_ada`, 5);
      expect((await callback(db, stamped(4))).result).toEqual({ ok: false, reason: MEMBERSHIP_STALE });
      expect(db.identities).toHaveLength(0);
      expect(db.users).toHaveLength(0);
    });

    it("an unreadable version is unstamped", async () => {
      const db = emptyDb();
      for (const v of [0, -1, 1.5, "7", null]) {
        expect((await callback(db, stamped(v))).result.ok).toBe(true);
      }
      expect(mark(db)).toBeUndefined();
    });
  });

  it("a refused sign-in does not lift an uninstall", async () => {
    const db = emptyDb();
    seedExisting(db, "ada@example.com");
    seedExisting(db, "ADA@example.com");
    db.orgEnds.set(ORG.id, "installation_removed");
    expect((await callback(db, good)).result).toEqual({ ok: false, reason: ACCOUNT_AMBIGUOUS });
    expect(db.orgEnds.get(ORG.id)).toBe("installation_removed");
  });

  it("decides in the pure core, independent of the flow", async () => {
    const db = emptyDb();
    const input = {
      issuer: ISSUER,
      subject: "sub_x",
      email: "x@example.com",
      emailVerified: true,
      name: null,
      sid: null,
      org: ORG as OrgClaim,
      expiresAt: Date.now() + 1000,
      tokenHash: "hash",
    };
    const outcome = await signIn(memoryRepo(db), input, Date.now());
    expect(outcome.ok && outcome.created).toBe(true);
  });
});

// ─── Sessions ────────────────────────────────────────────────────────────────

describe("sessions", () => {
  it("are inactive once revoked or expired, and for unknown or malformed cookies", async () => {
    const db = emptyDb();
    const { result } = await callback(db, good);
    if (!result.ok) throw new Error("sign-in failed");
    const repo = memoryRepo(db);
    expect(await sessionFromCookie(repo, result.sessionToken, Date.now() + 8 * 24 * 3600 * 1000)).toBeNull();
    expect(await sessionFromCookie(repo, "x".repeat(43))).toBeNull();
    expect(await sessionFromCookie(repo, "short")).toBeNull();
    expect(await sessionFromCookie(repo, undefined)).toBeNull();
    await repo.revokeSession(result.sessionId, Date.now());
    expect(await sessionFromCookie(repo, result.sessionToken)).toBeNull();
    expect(db.sessions).toHaveLength(1);
  });

  it("send sign-out on to the issuer's end-session endpoint", () => {
    const url = new URL(endSessionUrl(config, discovery)!);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/oauth2/logout`);
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe("https://poggle.test/");
    expect(endSessionUrl(config, { ...discovery, end_session_endpoint: undefined })).toBeNull();
  });
});

// ─── Back-channel logout ─────────────────────────────────────────────────────

describe("back-channel logout", () => {
  async function signedIn(db: MemDb, sid = "sid_1") {
    const { result } = await callback(db, async (n) => ({ id_token: await idToken(n, { sid }), access_token: await accessToken({ sid }) }));
    if (!result.ok) throw new Error("sign-in failed");
    return result;
  }
  const logout = (db: MemDb, token: string | null) => backchannelLogout({ config, jwks, repo: memoryRepo(db), logoutToken: token });

  it("revokes the session with the token's sid, and only it", async () => {
    const db = emptyDb();
    const one = await signedIn(db, "sid_1");
    const two = await signedIn(db, "sid_2");
    expect(await logout(db, await logoutToken({ sid: "sid_1" }))).toEqual({ status: 200, revoked: 1 });
    expect(await sessionFromCookie(memoryRepo(db), one.sessionToken)).toBeNull();
    expect(await sessionFromCookie(memoryRepo(db), two.sessionToken)).not.toBeNull();
  });

  it("revokes every session of the subject when there is no sid", async () => {
    const db = emptyDb();
    await signedIn(db, "sid_1");
    await signedIn(db, "sid_2");
    expect(await logout(db, await logoutToken({ sid: undefined }))).toEqual({ status: 200, revoked: 2 });
  });

  it("refuses a replayed jti", async () => {
    const db = emptyDb();
    await signedIn(db);
    const token = await logoutToken({ jti: "jti_fixed" });
    expect((await logout(db, token)).status).toBe(200);
    expect(await logout(db, token)).toEqual({ status: 400, reason: "replay" });
  });

  const now = Math.floor(Date.now() / 1000);
  const refusals: Array<[string, () => Promise<string | null>]> = [
    ["missing token", async () => null],
    ["a nonce", () => logoutToken({ nonce: "n" })],
    ["no events claim", () => logoutToken({ events: undefined })],
    ["the wrong event", () => logoutToken({ events: { "http://example.com/other": {} } })],
    ["older than five minutes", () => logoutToken({}, { iat: now - 6 * 60 })],
    ["not logout+jwt", () => logoutToken({}, { typ: "JWT" })],
    ["another audience", () => logoutToken({ aud: "someone-else" })],
    ["another issuer", () => logoutToken({ iss: "https://evil.test" })],
    ["neither sid nor sub", () => logoutToken({ sid: undefined, sub: undefined })],
    ["no jti", () => logoutToken({ jti: undefined })],
    ["an unknown key", () => sign({ iss: ISSUER, aud: CLIENT_ID, sub: "sub_ada", jti: "j", events: { "http://schemas.openid.net/event/backchannel-logout": {} } }, { typ: "logout+jwt", exp: null, key: otherKey })],
  ];
  for (const [name, make] of refusals) {
    it(`refuses a logout token with ${name}`, async () => {
      const db = emptyDb();
      const session = await signedIn(db);
      const result = await logout(db, await make());
      expect(result.status).toBe(400);
      expect(await sessionFromCookie(memoryRepo(db), session.sessionToken)).not.toBeNull();
    });
  }
});

// ─── The token Supabase receives ─────────────────────────────────────────────

describe("supabase token", () => {
  const secret = "s".repeat(40);

  it("names the Admetos session and is signed with the project secret", async () => {
    const { token, expiresAt } = await mintSupabaseToken({ secret, userId: "user-1", sessionId: "session-1", email: null });
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { audience: "authenticated", issuer: SUPABASE_TOKEN_ISSUER });
    expect(payload.sub).toBe("user-1");
    expect(payload.role).toBe("authenticated");
    expect(payload.session_id).toBe("session-1");
    expect(decodeProtectedHeader(token).alg).toBe("HS256");
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(5 * 60 * 1000);
    expect((decodeJwt(token).exp ?? 0) - (decodeJwt(token).iat ?? 0)).toBe(300);
  });

  it("carries the claims a Supabase Auth token gives RLS, and no workspace", async () => {
    const { token } = await mintSupabaseToken({ secret, userId: "user-1", sessionId: "session-1", email: "ada@example.test" });
    const claims = decodeJwt(token);
    expect(claims).toMatchObject({
      role: "authenticated",
      aud: "authenticated",
      email: "ada@example.test",
      aal: "aal1",
      is_anonymous: false,
      app_metadata: { provider: "admetos" },
    });
    expect(Object.keys(claims).some((k) => k.includes("workspace"))).toBe(false);
  });

  it("is never minted without a secret", async () => {
    await expect(mintSupabaseToken({ secret: "", userId: "u", sessionId: "s", email: null })).rejects.toThrow();
  });
});

// ─── Manifest ────────────────────────────────────────────────────────────────

describe("manifest", () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "public/.well-known/admetos-app.json"), "utf8"));

  it("is poggle's, with https URLs that match the routes", () => {
    expect(manifest.id).toBe("poggle");
    // Sign-in asks for these; the rest (bus, agent tokens) are the app's own.
    expect(manifest.auth.scopes.slice(0, 4)).toEqual(["openid", "profile", "email", "org:read"]);
    expect(new URL(manifest.auth.redirectUris[0]).pathname).toBe(ADMETOS_CALLBACK_PATH);
    expect(new URL(manifest.auth.backchannelLogoutUri).pathname).toBe(ADMETOS_BACKCHANNEL_PATH);
    for (const u of [...manifest.auth.redirectUris, manifest.auth.backchannelLogoutUri, manifest.homepage]) expect(new URL(u).protocol).toBe("https:");
  });

  const contracts = process.env.ADMETOS_CONTRACTS_DIR ?? path.resolve(process.cwd(), "../Admetos/platform/packages/contracts");
  const manifestModule = path.join(contracts, "src/manifest.ts");
  it.skipIf(!fs.existsSync(manifestModule))("validates against the contracts AppManifest schema", async () => {
    const mod = (await import(/* @vite-ignore */ manifestModule)) as {
      AppManifest: { parse: (v: unknown) => unknown };
      manifestProblems: (m: unknown) => string[];
    };
    const parsed = mod.AppManifest.parse(manifest);
    expect(mod.manifestProblems(parsed)).toEqual([]);
  });
});
