import fs from "node:fs";
import path from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTVerifyGetKey } from "jose";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

import {
  EventObjectData,
  LINK_RELATIONS,
  Link,
  OBJECT_URN_PATTERN,
  ObjectCard,
  POGGLE_OBJECTS,
  UNIVERSAL_KINDS,
  link,
  logEntryCard,
  logEntryTitle,
  noteCard,
  poggleUrn,
  sessionCard,
} from "@/lib/admetos/objects";
import {
  BusTokenCache,
  POGGLE_EVENTS,
  admetosBusConfig,
  buildEnvelope,
  eventType,
  publishToBus,
  type PoggleChange,
} from "@/lib/admetos/bus";
import {
  ADMETOS_AGENT_SCOPES,
  AgentTokenRefusal,
  admitAgentToken,
  looksLikeJwt,
  poggleScopesFor,
  verifyAgentToken,
} from "@/lib/admetos/agent_token";
import { admetosSnapshot, scheduleAdmetosEvent } from "@/server/services/admetos_bus_service";
import { inngest } from "@/lib/inngest/client";
import { continuingTrace, traceIdOf, tracingFetch } from "@/lib/admetos/trace";

/**
 * Poggle in the Admetos shared model, offline: the manifest's `objects` and
 * `events`, the local copy of the contract shapes (pinned to
 * @admetos/contracts when that checkout sits next to this one), cards that
 * carry labels and never content, the bus envelope and publish path against
 * a fake issuer and bus, and Admetos agent tokens on /api/mcp against a fake
 * ES256 issuer.
 */

const ROOT = path.resolve(__dirname, "../../..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public/.well-known/admetos-app.json"), "utf8"));
const CONTRACTS = path.resolve(ROOT, "../Admetos/platform/packages/contracts/src");
const hasContracts = fs.existsSync(path.join(CONTRACTS, "objects.ts"));

function contractArray(source: string, name: string): string[] {
  const m = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`).exec(source);
  expect(m, `${name} in the contract`).toBeTruthy();
  return [...m![1]!.replace(/\/\/.*$/gm, "").matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
}

describe("pinned to @admetos/contracts", () => {
  it.skipIf(!hasContracts)("the local shapes match the contract", () => {
    const objects = fs.readFileSync(path.join(CONTRACTS, "objects.ts"), "utf8");
    expect([...UNIVERSAL_KINDS]).toEqual(contractArray(objects, "UNIVERSAL_KINDS"));
    expect([...LINK_RELATIONS]).toEqual(contractArray(objects, "LINK_RELATIONS"));
    expect(objects).toContain(`export const OBJECT_URN_PATTERN = ${OBJECT_URN_PATTERN.toString()};`);
    expect(objects).toContain("export const MAX_LINKS = 20;");
    const cards = (src: string) =>
      [...src.slice(src.indexOf("export const ObjectCard")).matchAll(/is: z\.literal\("([a-z]+)"\)/g)].map((m) => m[1]);
    expect(cards(fs.readFileSync(path.join(ROOT, "src/lib/admetos/objects.ts"), "utf8"))).toEqual(cards(objects));
    const events = fs.readFileSync(path.join(CONTRACTS, "events.ts"), "utf8");
    expect(events).toContain(
      "export const EVENT_TYPE_PATTERN = /^com\\.admetos\\.[a-z][a-z0-9-]*\\.[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$/;",
    );
    for (const field of ["specversion", "id", "source", "type", "time", "subject", "datacontenttype", "data", "orgid", "actortype", "actorid"]) {
      expect(events).toMatch(new RegExp(`\\n    ${field}: `));
    }
  });
});

describe("manifest", () => {
  it("declares session, log entry and note on Poggle's own host, one {id} each", () => {
    expect(manifest.id).toBe("poggle");
    expect(manifest.homepage).toBe("https://poggle.xyz");
    expect(JSON.stringify(manifest)).not.toContain("example.com");
    expect(manifest.objects).toEqual(POGGLE_OBJECTS);
    expect(Object.fromEntries(POGGLE_OBJECTS.map((o) => [o.kind, o.is]))).toEqual({
      session: "thread",
      log_entry: "message",
      note: "document",
    });
    for (const o of manifest.objects) {
      expect(o.url.startsWith("https://poggle.xyz/app/o/")).toBe(true);
      expect(o.url.split("{id}")).toHaveLength(2);
    }
    expect(fs.existsSync(path.join(ROOT, "src/app/app/o/[kind]/[id]/page.tsx"))).toBe(true);
  });

  it("publishes exactly the events Poggle sends and declares agent scopes", () => {
    const declared = manifest.events.publishes.map((e: { type: string }) => e.type).sort();
    expect(declared).toEqual(Object.keys(POGGLE_EVENTS).map((e) => eventType(e as keyof typeof POGGLE_EVENTS)).sort());
    for (const t of declared) expect(t).toMatch(/^com\.admetos\.poggle\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
    expect(manifest.auth.agents.scopes).toEqual([...ADMETOS_AGENT_SCOPES]);
    for (const s of manifest.auth.agents.scopes) expect(manifest.auth.scopes).toContain(s);
    expect(manifest.auth.scopes).toContain("events:publish");
  });
});

const SESSION = "11111111-1111-4111-8111-111111111111";
const PREV = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const NOTE = "44444444-4444-4444-8444-444444444444";
const WS = "55555555-5555-4555-8555-555555555555";

describe("cards", () => {
  it("carry labels only and validate against the contract", () => {
    expect(sessionCard({ title: null, agent_tool: "claude-code" })).toEqual({ is: "thread", title: "claude-code session" });
    expect(logEntryTitle("handoff_requested")).toBe("Handoff requested");
    expect(logEntryCard({ event_type: "decision", occurred_at: "2026-12-07T10:00:00Z" })).toEqual({
      is: "message",
      title: "Decision",
      at: "2026-12-07T10:00:00.000Z",
    });
    for (const card of [
      sessionCard({ title: "x".repeat(400), agent_tool: "codex" }),
      logEntryCard({ event_type: "blocker" }),
      noteCard({ title: "" }),
    ]) {
      expect(ObjectCard.safeParse(card).success).toBe(true);
    }
    expect(() => poggleUrn("note", "has space")).toThrow();
  });
});

function entryChange(): PoggleChange {
  return {
    event: "log_entry.created",
    recordId: ENTRY,
    at: Date.UTC(2026, 11, 7, 10),
    subject: poggleUrn("log_entry", ENTRY),
    object: logEntryCard({ event_type: "decision", occurred_at: "2026-12-07T10:00:00Z" }),
    links: [link("part_of", "session", SESSION, "thread", "Refactor auth")],
    ids: { logEntryId: ENTRY, sessionId: SESSION },
  };
}

describe("envelope", () => {
  it("log_entry.created: urn subject, message card part_of its session, deterministic id", async () => {
    const env = await buildEnvelope(entryChange(), "org_1");
    expect(env.type).toBe("com.admetos.poggle.log_entry.created");
    expect(env.source).toBe("adm://poggle");
    expect(env.subject).toBe(`urn:admetos:poggle:log_entry:${ENTRY}`);
    expect(env.actortype).toBe("system");
    expect(env.actorid).toBe("poggle");
    expect(env.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const data = EventObjectData.parse(env.data);
    expect(data.links?.[0]).toEqual({ rel: "part_of", urn: `urn:admetos:poggle:session:${SESSION}`, is: "thread", title: "Refactor auth" });
    expect(data.links?.every((l) => Link.safeParse(l).success)).toBe(true);
    expect((await buildEnvelope(entryChange(), "org_1")).id).toBe(env.id);
    expect((await buildEnvelope({ ...entryChange(), event: "note.created" }, "org_1")).id).not.toBe(env.id);
  });
});

// ─── Snapshots read from a fake admin client ─────────────────────────────────

function fakeAdmin(tables: Record<string, Array<Record<string, unknown>>>) {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => {
          filters.push([col, val]);
          return q;
        },
        maybeSingle: async () => ({
          data: (tables[table] ?? []).find((r) => filters.every(([c, v]) => r[c] === v)) ?? null,
          error: null,
        }),
      };
      return q;
    },
  } as never;
}

describe("snapshot", () => {
  const admin = fakeAdmin({
    agent_sessions: [
      { id: SESSION, workspace_id: WS, title: "Refactor auth", agent_tool: "claude-code", status: "ended", started_at: "2026-12-07T09:00:00Z", ended_at: "2026-12-07T11:00:00Z", resumed_from_session_id: PREV },
      { id: PREV, workspace_id: WS, title: null, agent_tool: "codex", status: "ended", started_at: "2026-12-06T09:00:00Z", ended_at: null, resumed_from_session_id: null },
    ],
    session_events: [
      { id: ENTRY, workspace_id: WS, session_id: SESSION, event_type: "decision", importance: 5, occurred_at: "2026-12-07T10:00:00Z", summary: "SECRET summary" },
    ],
    notes: [{ id: NOTE, title: "Runbook", status: "active", created_at: "2026-12-07T08:00:00Z", boxes: { workspace_id: WS }, markdown_content: "SECRET body" }],
  });

  it("a resumed session links from the one it continued", async () => {
    const change = await admetosSnapshot(admin, { workspaceId: WS, event: "session.ended", recordId: SESSION });
    expect(change?.object).toEqual({ is: "thread", title: "Refactor auth" });
    expect(change?.links).toEqual([{ rel: "from", urn: `urn:admetos:poggle:session:${PREV}`, is: "thread", title: "codex session" }]);
    expect(change?.at).toBe(Date.parse("2026-12-07T11:00:00Z"));
  });

  it("never carries a summary or a note body, and never crosses workspaces", async () => {
    const entry = await admetosSnapshot(admin, { workspaceId: WS, event: "log_entry.created", recordId: ENTRY });
    const note = await admetosSnapshot(admin, { workspaceId: WS, event: "note.created", recordId: NOTE });
    expect(JSON.stringify([entry, note])).not.toContain("SECRET");
    expect(note?.object).toEqual({ is: "document", title: "Runbook" });
    expect(await admetosSnapshot(admin, { workspaceId: "other", event: "note.created", recordId: NOTE })).toBeNull();
    expect(await admetosSnapshot(admin, { workspaceId: "other", event: "session.started", recordId: SESSION })).toBeNull();
  });
});

describe("scheduling", () => {
  const busEnv = () => {
    vi.stubEnv("ADMETOS_EVENTS_URL", "https://events.admetos.test");
    vi.stubEnv("ADMETOS_ISSUER", "https://accounts.admetos.test");
    vi.stubEnv("ADMETOS_CLIENT_ID", "poggle-web");
    vi.stubEnv("ADMETOS_CLIENT_SECRET", "placeholder");
  };

  it("is inert unless the bus is configured, and awaits the hand-off when it is", async () => {
    const send = vi.mocked(inngest.send);
    send.mockClear();
    vi.stubEnv("ADMETOS_EVENTS_URL", "");
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(false);
    expect(send).not.toHaveBeenCalled();
    busEnv();
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(true);
    expect(send).toHaveBeenCalledWith({ name: "admetos/publish", data: { workspaceId: WS, event: "note.created", recordId: NOTE } });
    vi.unstubAllEnvs();
  });

  it("tries the hand-off again once, and never throws when Inngest is down", async () => {
    const send = vi.mocked(inngest.send);
    send.mockClear();
    busEnv();
    send.mockRejectedValueOnce(new Error("ingest down"));
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockClear();
    send.mockRejectedValueOnce(new Error("ingest down")).mockRejectedValueOnce(new Error("ingest down"));
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    vi.unstubAllEnvs();
  });

  it("carries the request's traceparent to the publish, which continues it", async () => {
    const send = vi.mocked(inngest.send);
    send.mockClear();
    busEnv();
    const parent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE, traceparent: parent });
    expect(send).toHaveBeenCalledWith({
      name: "admetos/publish",
      data: { workspaceId: WS, event: "note.created", recordId: NOTE, traceparent: parent },
    });
    vi.unstubAllEnvs();

    const seen: string[] = [];
    const inner = tracingFetch(async (input) => {
      seen.push(new Request(input).headers.get("traceparent") ?? "");
      return new Response(null, { status: 204 });
    }, { info: () => {}, warn: () => {} } as never);
    await continuingTrace(parent, inner)("https://events.admetos.test/v1/events", { method: "POST" });
    expect(traceIdOf(seen[0]!)).toBe("0af7651916cd43dd8448eb211c80319c");
    expect(seen[0]).not.toBe(parent); // a child span, not the parent's own
    seen.length = 0;
    await continuingTrace(undefined, inner)("https://events.admetos.test/v1/events", { method: "POST" });
    expect(traceIdOf(seen[0]!)).not.toBe("0af7651916cd43dd8448eb211c80319c");
  });
});

// ─── Bus ─────────────────────────────────────────────────────────────────────

const BUS_ENV = {
  ADMETOS_EVENTS_URL: "https://events.admetos.test",
  ADMETOS_ISSUER: "https://accounts.admetos.test",
  ADMETOS_CLIENT_ID: "poggle-web",
  ADMETOS_CLIENT_SECRET: "placeholder",
};

describe("bus", () => {
  it("config is inert unless fully set", () => {
    expect(admetosBusConfig({})).toBeNull();
    expect(admetosBusConfig({ ...BUS_ENV, ADMETOS_CLIENT_SECRET: undefined })).toBeNull();
    expect(admetosBusConfig({ ...BUS_ENV, ADMETOS_EVENTS_URL: "http://evil.test" })).toBeNull();
    expect(admetosBusConfig(BUS_ENV)).toBeTruthy();
  });

  it("publishes one CloudEvent with an org machine token; refusals are remembered", async () => {
    const cfg = admetosBusConfig(BUS_ENV)!;
    const calls: { url: string; body: string }[] = [];
    let tokenStatus = 200;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      if (url.endsWith("/oauth2/token")) {
        return tokenStatus === 200
          ? Response.json({ access_token: "machine", expires_in: 300 })
          : Response.json({ error: "invalid_grant" }, { status: tokenStatus });
      }
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    const env = await buildEnvelope(entryChange(), "org_1");
    const deps = { fetch: fakeFetch, now: () => 1_000_000, cache: new BusTokenCache() };
    expect(await publishToBus(env, cfg, deps)).toEqual({ kind: "published" });
    const tokenBody = new URLSearchParams(calls[0]!.body);
    expect(tokenBody.get("org")).toBe("org_1");
    expect(tokenBody.get("scope")).toBe("events:publish");
    expect(tokenBody.get("resource")).toBe("urn:admetos:events");
    expect(JSON.parse(calls[1]!.body).events[0]).toEqual(env);

    tokenStatus = 400;
    const refused = { ...deps, cache: new BusTokenCache() };
    expect((await publishToBus({ ...env, orgid: "org_2" }, cfg, refused)).kind).toBe("dropped");
    const before = calls.length;
    expect((await publishToBus({ ...env, orgid: "org_2" }, cfg, refused)).kind).toBe("dropped");
    expect(calls.length).toBe(before);
  });
});

// ─── Agent tokens ────────────────────────────────────────────────────────────

const ISSUER = "https://accounts.admetos.test";
let keys: { privateKey: CryptoKey; jwks: JWTVerifyGetKey } | null = null;
async function issuerKeys() {
  if (!keys) {
    const pair = await generateKeyPair("ES256");
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" };
    keys = { privateKey: pair.privateKey, jwks: createLocalJWKSet({ keys: [jwk] }) };
  }
  return keys;
}

async function agentToken(over: Record<string, unknown> = {}, opts: { ttl?: number; aud?: string } = {}) {
  const { privateKey } = await issuerKeys();
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    sub: "agent:agt_research01",
    agent: { id: "agt_research01", name: "Research agent" },
    org: { id: "org_1", slug: "acme", name: "Acme", role: "agent" },
    scope: "context:read",
    jti: "jti-0000001",
    ...over,
  })
    .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "urn:admetos:app:poggle")
    .setIssuedAt(now)
    .setExpirationTime(now + (opts.ttl ?? 300))
    .sign(privateKey);
}

describe("agent tokens", () => {
  it("verify for Poggle; a person's, another app's, or a long-lived one do not", async () => {
    const { jwks } = await issuerKeys();
    const ok = await verifyAgentToken(await agentToken(), { jwks, issuer: ISSUER });
    expect(ok.agent).toEqual({ id: "agt_research01", name: "Research agent" });
    const refused = async (token: string, code: string) => {
      await expect(verifyAgentToken(token, { jwks, issuer: ISSUER })).rejects.toSatisfy(
        (e: unknown) => e instanceof AgentTokenRefusal && e.code === code,
      );
    };
    await refused(await agentToken({ sub: "usr_1", agent: undefined, org: { id: "org_1", role: "member" } }), "invalid_token");
    await refused(await agentToken({}, { aud: "urn:admetos:app:operate" }), "invalid_token");
    await refused(await agentToken({}, { ttl: 3600 }), "invalid_token");
    await refused(await agentToken({ sid: "s1" }), "invalid_token");
    await refused(await agentToken({ scope: "events:publish" }), "insufficient_scope");
    expect(looksLikeJwt("cso_a_0123456789abcdef")).toBe(false);
  });

  it("admits into the org's one governed workspace as a member, never with generate or branch", async () => {
    const { jwks } = await issuerKeys();
    const workspacesForOrg = async (orgId: string) =>
      orgId === "org_1" ? [{ workspaceId: WS, ownerId: "user_owner" }] : [];
    const ctx = await admitAgentToken(await agentToken({ scope: "context:read context:write" }), { jwks, issuer: ISSUER, workspacesForOrg });
    expect(ctx).toMatchObject({ workspaceId: WS, userId: "user_owner", clientId: "admetos:agt_research01", role: "member" });
    expect(ctx.scope).toContain("context:propose");
    expect(ctx.scope).toContain("relay:write");
    expect(ctx.scope).not.toContain("context:generate");
    expect(ctx.scope).not.toContain("context:branch");
    expect(poggleScopesFor(["context:read"])).not.toContain("relay:write");

    await expect(
      admitAgentToken(await agentToken({ org: { id: "org_9", role: "agent" } }), { jwks, issuer: ISSUER, workspacesForOrg }),
    ).rejects.toSatisfy((e: unknown) => e instanceof AgentTokenRefusal && e.status === 403 && e.code === "no_workspace");
    await expect(
      admitAgentToken(await agentToken(), {
        jwks,
        issuer: ISSUER,
        workspacesForOrg: async () => [
          { workspaceId: WS, ownerId: "a" },
          { workspaceId: "ws2", ownerId: "b" },
        ],
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof AgentTokenRefusal && e.code === "ambiguous_workspace");
  });
});
