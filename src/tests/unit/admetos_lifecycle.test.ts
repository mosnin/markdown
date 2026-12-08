import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

import { AgentTokenRefusal, admitAgentToken, type StoppedFor } from "@/lib/admetos/agent_token";
import {
  admetosConsumerConfig,
  AGENT_REVOKED,
  CONSUMED_EVENT_TYPES,
  GOVERN_AGENT_DELETED,
  GOVERN_AGENT_STATUS_CHANGED,
  INSTALLATION_REMOVED,
  lifecycleChange,
  ORGANIZATION_DELETED,
  parseEnvelope,
  receiveDelivery,
  sealSecret,
  secretAad,
  signWebhook,
  type InboundStore,
  type LifecycleChange,
} from "@/lib/admetos/inbound";
import { admitPersonToken } from "@/lib/admetos/person_token";

/**
 * The org and agent lifecycle, offline: which deliveries mean what, the
 * delivery path against an in-memory store with the database's rules
 * (supabase/migrations/20261212000001_admetos_lifecycle.sql), and that a
 * stopped org or agent, or an erased person, is refused on /api/mcp.
 */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 7)));
const cfg = admetosConsumerConfig({
  ADMETOS_EVENTS_URL: "https://events.example",
  ADMETOS_ISSUER: "https://accounts.example",
  ADMETOS_CLIENT_ID: "poggle",
  ADMETOS_CLIENT_SECRET: "s",
  ADMETOS_WEBHOOK_SECRET_KEY: KEY,
})!;
const ORG = "org_acme";
const AGENT = "agt_builder0001";

function envelope(type: string, data: Record<string, unknown>, over: Record<string, unknown> = {}): string {
  const govern = type.startsWith("com.admetos.govern.");
  return JSON.stringify({
    specversion: "1.0",
    id: `evt_${Math.random().toString(36).slice(2)}`,
    source: govern ? "adm://govern" : "adm://accounts",
    type,
    time: "2026-12-08T10:00:00.000Z",
    orgid: ORG,
    ...(govern ? { subject: `urn:admetos:govern:agent:${AGENT}` } : {}),
    data: govern ? { agentId: AGENT, ...data } : { org: ORG, ...data },
    ...over,
  });
}

const change = (body: string) => lifecycleChange(parseEnvelope(body)!);

describe("lifecycle events: what each delivery means", () => {
  it("subscribes to all five", () => {
    for (const t of [INSTALLATION_REMOVED, ORGANIZATION_DELETED, AGENT_REVOKED, GOVERN_AGENT_STATUS_CHANGED, GOVERN_AGENT_DELETED]) {
      expect(CONSUMED_EVENT_TYPES).toContain(t);
    }
  });

  it("reads each event", () => {
    const at = Date.parse("2026-12-08T10:00:00.000Z");
    expect(change(envelope(INSTALLATION_REMOVED, { appId: "poggle" }))).toEqual({ kind: "org_ended", reason: "installation_removed" });
    expect(change(envelope(ORGANIZATION_DELETED, {}))).toEqual({ kind: "org_ended", reason: "organization_deleted" });
    expect(change(envelope(AGENT_REVOKED, { agentId: AGENT }))).toEqual({ kind: "agent_stopped", agentId: AGENT, block: "revoked", at });
    expect(change(envelope(GOVERN_AGENT_DELETED, {}))).toEqual({ kind: "agent_stopped", agentId: AGENT, block: "govern_deleted", at });
    expect(change(envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "suspended" }))).toEqual({
      kind: "agent_stopped",
      agentId: AGENT,
      block: "govern_status",
      at,
    });
    expect(change(envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "active" }))).toEqual({ kind: "agent_active", agentId: AGENT, at });
    // A Govern instance is still Govern, and the subject names the agent when data does not.
    expect(change(envelope(GOVERN_AGENT_DELETED, { agentId: undefined }, { source: "adm://govern/eu", subject: AGENT }))).toMatchObject({
      agentId: AGENT,
    });
  });

  it("ignores what is not Poggle's, not from the right service, or not about the envelope's org", () => {
    for (const body of [
      envelope(INSTALLATION_REMOVED, { appId: "operate" }),
      envelope(INSTALLATION_REMOVED, {}),
      envelope(ORGANIZATION_DELETED, { org: "org_other" }),
      envelope(ORGANIZATION_DELETED, { org: undefined }),
      envelope(ORGANIZATION_DELETED, {}, { source: "adm://operate" }),
      envelope(AGENT_REVOKED, { agentId: "agt_x" }),
      envelope(AGENT_REVOKED, { agentId: AGENT }, { source: "adm://govern" }),
      envelope(GOVERN_AGENT_DELETED, {}, { source: "adm://accounts" }),
      envelope(GOVERN_AGENT_DELETED, {}, { source: "adm://governor" }),
      envelope(GOVERN_AGENT_DELETED, { agentId: "not-an-agent" }),
      envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "" }),
      envelope("com.admetos.govern.agent.created", {}),
    ]) {
      expect(change(body)).toBeNull();
    }
  });
});

/** The database's rules, in memory: dedupe on (org, event id); deletion is never downgraded; revoked and deleted are for good; active lifts only an older Govern status. */
async function world() {
  const seen = new Set<string>();
  const ends = new Map<string, "installation_removed" | "organization_deleted">();
  const blocks = new Map<string, { reason: string; at: number }>();
  const sessions = new Map<string, number>([[ORG, 2]]);
  const secret = "whsec_acme";
  const sealed = await sealSecret(cfg.secretKey, secret, secretAad(ORG, "sub_1"));
  const store: InboundStore = {
    async sealedSecrets(orgId) {
      return orgId === ORG ? [{ subscriptionId: "sub_1", sealedSecret: sealed }] : [];
    },
    async apply() {
      throw new Error("not a lifecycle event");
    },
    async applyLifecycle({ orgId, eventId, change, now }: { orgId: string; eventId: string; change: LifecycleChange; now: number }) {
      const k = `${orgId}/${eventId}`;
      if (seen.has(k)) return { outcome: "duplicate" };
      seen.add(k);
      if (change.kind === "org_ended") {
        if (ends.get(orgId) !== "organization_deleted") ends.set(orgId, change.reason);
        const n = sessions.get(orgId) ?? 0;
        sessions.set(orgId, 0);
        return { outcome: "applied", sessions: n };
      }
      const key = `${orgId}/${change.agentId}`;
      const at = change.at ?? now;
      const held = blocks.get(key);
      if (change.kind === "agent_active") {
        if (held?.reason !== "govern_status" || held.at > at) return { outcome: "unchanged" };
        blocks.delete(key);
        return { outcome: "applied" };
      }
      if (held && (held.reason === "revoked" || held.reason === "govern_deleted")) return { outcome: "unchanged" };
      if (held && change.block === "govern_status" && held.at > at) return { outcome: "unchanged" };
      blocks.set(key, { reason: change.block, at });
      return { outcome: "applied" };
    },
    async record({ orgId, eventId }) {
      seen.add(`${orgId}/${eventId}`);
    },
  };
  const deliver = async (body: string, s = secret) => receiveDelivery(cfg, store, body, await signWebhook(s, body));
  return { store, ends, blocks, sessions, deliver };
}

describe("lifecycle events: delivery", () => {
  it("an uninstall ends the org's sessions once; a replay is a duplicate", async () => {
    const w = await world();
    const body = envelope(INSTALLATION_REMOVED, { appId: "poggle" });
    expect(await w.deliver(body)).toEqual({ status: 204, outcome: "applied" });
    expect(w.ends.get(ORG)).toBe("installation_removed");
    expect(w.sessions.get(ORG)).toBe(0);
    expect(await w.deliver(body)).toEqual({ status: 204, outcome: "duplicate" });
  });

  it("a deletion is never downgraded to an uninstall", async () => {
    const w = await world();
    await w.deliver(envelope(ORGANIZATION_DELETED, {}));
    await w.deliver(envelope(INSTALLATION_REMOVED, { appId: "poggle" }));
    expect(w.ends.get(ORG)).toBe("organization_deleted");
  });

  it("a forged, unsigned or other-org delivery changes nothing", async () => {
    const w = await world();
    const body = envelope(ORGANIZATION_DELETED, {});
    expect((await w.deliver(body, "whsec_forged")).status).toBe(401);
    expect((await receiveDelivery(cfg, w.store, body, null)).status).toBe(401);
    // Another org holds no secret here: refused before anything is read.
    const foreign = envelope(ORGANIZATION_DELETED, { org: "org_other" }, { orgid: "org_other" });
    expect((await w.deliver(foreign)).status).toBe(401);
    // Signed for this org but about another: acknowledged, not applied.
    expect(await w.deliver(envelope(ORGANIZATION_DELETED, { org: "org_other" }))).toEqual({ status: 204, outcome: "ignored" });
    // Another app uninstalled: acknowledged, not applied.
    expect(await w.deliver(envelope(INSTALLATION_REMOVED, { appId: "operate" }))).toEqual({ status: 204, outcome: "ignored" });
    // A Govern event from Accounts: not Govern's word.
    expect(await w.deliver(envelope(GOVERN_AGENT_DELETED, {}, { source: "adm://accounts" }))).toEqual({ status: 204, outcome: "ignored" });
    expect(w.ends.size).toBe(0);
    expect(w.blocks.size).toBe(0);
    expect(w.sessions.get(ORG)).toBe(2);
  });

  it("revocation and deletion are for good; Govern's active lifts only an older Govern status", async () => {
    const w = await world();
    const t = (iso: string) => ({ time: iso });
    await w.deliver(envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "suspended" }, t("2026-12-08T10:00:00Z")));
    expect(w.blocks.get(`${ORG}/${AGENT}`)?.reason).toBe("govern_status");
    // An older active does not lift a newer suspension.
    expect(await w.deliver(envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "active" }, t("2026-12-08T09:00:00Z")))).toMatchObject({
      outcome: "unchanged",
    });
    expect(await w.deliver(envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "active" }, t("2026-12-08T11:00:00Z")))).toMatchObject({
      outcome: "applied",
    });
    expect(w.blocks.size).toBe(0);

    await w.deliver(envelope(AGENT_REVOKED, { agentId: AGENT }));
    expect(await w.deliver(envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "active" }, t("2026-12-09T00:00:00Z")))).toMatchObject({
      outcome: "unchanged",
    });
    expect(await w.deliver(envelope(GOVERN_AGENT_STATUS_CHANGED, { status: "suspended" }, t("2026-12-09T00:00:00Z")))).toMatchObject({
      outcome: "unchanged",
    });
    expect(w.blocks.get(`${ORG}/${AGENT}`)?.reason).toBe("revoked");
  });
});

// ─── /api/mcp refusals ───────────────────────────────────────────────────────

const ISSUER = "https://accounts.admetos.test";
const AUDIENCE = "urn:admetos:app:poggle";
const WS = "55555555-5555-4555-8555-555555555555";
let privateKey: CryptoKey;
let jwks: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" }] });
});

async function token(claims: Record<string, unknown>, sub: string, aud: string | string[]) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ jti: "jti-lifecycle-0001", ...claims })
    .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "k1" })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(aud)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
}

const agentToken = (agentId = AGENT) =>
  token(
    { agent: { id: agentId, name: "Builder" }, org: { id: ORG, role: "agent" }, scope: "context:read context:write" },
    `agent:${agentId}`,
    AUDIENCE,
  );
const personToken = () =>
  token(
    { client_id: "mcp-gateway-client", app: "poggle", org: { id: ORG, slug: "acme", name: "Acme", role: "member" }, scope: "context:read" },
    "usr_ada",
    [AUDIENCE, `${ISSUER}/oauth2/userinfo`],
  );

const workspacesForOrg = async (orgId: string) => (orgId === ORG ? [{ workspaceId: WS, ownerId: "user-owner" }] : []);
const stoppedBy =
  (ended: boolean, blocked: string[] = []): StoppedFor =>
  async (orgId, agentId) =>
    ended && orgId === ORG ? "org_ended" : agentId && blocked.includes(agentId) ? "agent_blocked" : null;

const refused = async (p: Promise<unknown>, status: number, code: string) => {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof AgentTokenRefusal && e.status === status && e.code === code);
};

describe("lifecycle: /api/mcp refuses what Admetos stopped", () => {
  it("an agent of an ended org, and a blocked agent, are refused; another agent is not", async () => {
    const base = { jwks, issuer: ISSUER, workspacesForOrg };
    expect(await admitAgentToken(await agentToken(), { ...base, stopped: stoppedBy(false) })).toMatchObject({ workspaceId: WS });
    await refused(admitAgentToken(await agentToken(), { ...base, stopped: stoppedBy(true) }), 403, "org_ended");
    await refused(admitAgentToken(await agentToken(), { ...base, stopped: stoppedBy(false, [AGENT]) }), 403, "agent_blocked");
    expect(await admitAgentToken(await agentToken("agt_other00001"), { ...base, stopped: stoppedBy(false, [AGENT]) })).toMatchObject({
      clientId: "admetos:agt_other00001",
    });
    await refused(
      admitAgentToken(await agentToken(), {
        ...base,
        stopped: async () => {
          throw new Error("db down");
        },
      }),
      503,
      "temporarily_unavailable",
    );
  });

  it("a person in an ended org, and an erased person, are refused", async () => {
    const base = {
      jwks,
      issuer: ISSUER,
      workspacesForOrg,
      roleInWorkspace: async () => "member" as const,
      accountForSubject: async () => ({ userId: "user-ada", suspended: false }),
    };
    expect(await admitPersonToken(await personToken(), { ...base, stopped: stoppedBy(false) })).toMatchObject({ userId: "user-ada" });
    await refused(admitPersonToken(await personToken(), { ...base, stopped: stoppedBy(true) }), 403, "org_ended");
    await refused(
      admitPersonToken(await personToken(), {
        ...base,
        stopped: stoppedBy(false),
        accountForSubject: async () => ({ userId: "user-ada", suspended: true, erased: true }),
      }),
      403,
      "account_erased",
    );
  });
});
