import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { BusTokenCache } from "@/lib/admetos/bus";
import { membershipChangeApplies } from "@/lib/admetos/membership";
import {
  admetosConsumerConfig,
  CONSUMED_EVENT_TYPES,
  checkSignature,
  memberChange,
  MEMBER_REMOVED,
  MEMBER_ROLE_CHANGED,
  openSecret,
  PERSON_ERASED,
  parseEnvelope,
  receiveDelivery,
  sealSecret,
  secretAad,
  signWebhook,
  type ApplyResult,
  type InboundStore,
  type MemberChange,
} from "@/lib/admetos/inbound";
import { ensureSubscriptions, type HeldSubscription } from "@/lib/admetos/subscriptions";

/**
 * Consuming Accounts' member events, offline: the signature, the envelope
 * rules and the delivery path against an in-memory store that keeps the
 * database's promise (record and apply together; a recorded event is a
 * duplicate). The SQL itself runs against Postgres in
 * src/tests/integration/admetos_member_events.test.ts.
 */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const ENV = {
  ADMETOS_EVENTS_URL: "https://events.example",
  ADMETOS_ISSUER: "https://accounts.example",
  ADMETOS_CLIENT_ID: "poggle",
  ADMETOS_CLIENT_SECRET: "s",
  ADMETOS_WEBHOOK_SECRET_KEY: KEY,
};
const cfg = admetosConsumerConfig(ENV)!;
const ORG = "org_acme";
const now = () => Math.floor(Date.now() / 1000);

function envelope(type: string, userId: string, data: Record<string, unknown> = {}, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    specversion: "1.0",
    id: `evt_${Math.random().toString(36).slice(2)}`,
    source: "adm://accounts",
    type,
    time: new Date().toISOString(),
    subject: `urn:admetos:accounts:person:${userId}`,
    datacontenttype: "application/json",
    orgid: ORG,
    actortype: "system",
    actorid: "accounts",
    data: { org: ORG, memberId: `mem_${userId}`, userId, role: "member", by: "usr_owner", ...(type === MEMBER_REMOVED ? { reason: "removed" } : { previousRole: "member" }), ...data },
    ...over,
  });
}

/** Ana is a member of the org's workspace; Bob is linked with no membership. */
async function world() {
  const memberships = new Map<string, string>([["usr_ana", "member"]]);
  const linked = new Set(["usr_ana", "usr_bob"]);
  const seen = new Set<string>();
  const applied: MemberChange[] = [];
  const secret = "whsec_acme";
  const sealed = await sealSecret(cfg.secretKey, secret, secretAad(ORG, "sub_1"));
  const store: InboundStore = {
    async sealedSecrets(orgId) {
      return orgId === ORG ? [{ subscriptionId: "sub_1", sealedSecret: sealed }] : [];
    },
    async apply({ orgId, eventId, change }): Promise<ApplyResult> {
      const k = `${orgId}/${eventId}`;
      if (seen.has(k)) return { outcome: "duplicate" };
      seen.add(k);
      if (!linked.has(change.subject)) return { outcome: "no_member" };
      applied.push(change);
      if (change.kind === "removed" || change.kind === "erased") {
        const had = memberships.delete(change.subject);
        return { outcome: had ? "applied" : "no_member", userId: change.subject };
      }
      if (!memberships.has(change.subject)) return { outcome: "no_member", userId: change.subject };
      memberships.set(change.subject, change.role);
      return { outcome: "applied", userId: change.subject };
    },
    async applyLifecycle() {
      throw new Error("not a member event");
    },
    async record({ orgId, eventId }) {
      seen.add(`${orgId}/${eventId}`);
    },
  };
  return { store, memberships, applied, secret };
}

describe("Accounts member events", () => {
  it("a signed removal cuts access", async () => {
    const w = await world();
    const body = envelope(MEMBER_REMOVED, "usr_ana");
    const r = await receiveDelivery(cfg, w.store, body, await signWebhook(w.secret, body));
    expect(r).toMatchObject({ status: 204, outcome: "applied" });
    expect(w.memberships.has("usr_ana")).toBe(false);
  });

  it("a replay is a no-op", async () => {
    const w = await world();
    const body = envelope(MEMBER_REMOVED, "usr_ana");
    const sig = await signWebhook(w.secret, body);
    await receiveDelivery(cfg, w.store, body, sig);
    w.memberships.set("usr_ana", "member"); // invited back meanwhile
    expect(await receiveDelivery(cfg, w.store, body, sig)).toMatchObject({ status: 204, outcome: "duplicate" });
    expect(w.memberships.get("usr_ana")).toBe("member");
    expect(w.applied).toHaveLength(1);
  });

  it("a wrong, missing, stale or tampered signature is 401 and changes nothing", async () => {
    const w = await world();
    const body = envelope(MEMBER_REMOVED, "usr_ana");
    expect((await receiveDelivery(cfg, w.store, body, await signWebhook("whsec_wrong", body))).status).toBe(401);
    expect((await receiveDelivery(cfg, w.store, body, null)).status).toBe(401);
    expect((await receiveDelivery(cfg, w.store, body, await signWebhook(w.secret, body, now() - 301))).status).toBe(401);
    expect((await receiveDelivery(cfg, w.store, body.replace("usr_ana", "usr_bob"), await signWebhook(w.secret, body))).status).toBe(401);
    expect((await receiveDelivery(cfg, w.store, "not json", "t=1,v1=00")).status).toBe(401);
    expect(w.memberships.get("usr_ana")).toBe("member");
    expect(w.applied).toHaveLength(0);
  });

  it("another org's event touches nothing", async () => {
    const w = await world();
    // Another org: no secrets here, so even a real secret's signature is refused.
    const foreign = envelope(MEMBER_REMOVED, "usr_ana", { org: "org_other" }, { orgid: "org_other" });
    expect((await receiveDelivery(cfg, w.store, foreign, await signWebhook(w.secret, foreign))).status).toBe(401);
    // Signed for this org, but the payload names another org: acknowledged, not applied.
    const mismatch = envelope(MEMBER_REMOVED, "usr_ana", { org: "org_other" });
    expect(await receiveDelivery(cfg, w.store, mismatch, await signWebhook(w.secret, mismatch))).toMatchObject({ status: 204, outcome: "ignored" });
    expect(w.memberships.get("usr_ana")).toBe("member");
    expect(w.applied).toHaveLength(0);
  });

  it("role_changed never creates a membership", async () => {
    const w = await world();
    const bob = envelope(MEMBER_ROLE_CHANGED, "usr_bob", { role: "admin" });
    expect(await receiveDelivery(cfg, w.store, bob, await signWebhook(w.secret, bob))).toMatchObject({ outcome: "no_member" });
    expect(w.memberships.has("usr_bob")).toBe(false);
    const ana = envelope(MEMBER_ROLE_CHANGED, "usr_ana", { role: "admin" });
    expect(await receiveDelivery(cfg, w.store, ana, await signWebhook(w.secret, ana))).toMatchObject({ outcome: "applied" });
    expect(w.memberships.get("usr_ana")).toBe("admin");
  });

  it("answers 404 while consuming is off", async () => {
    const w = await world();
    expect(admetosConsumerConfig({ ...ENV, ADMETOS_WEBHOOK_SECRET_KEY: "" })).toBeNull();
    expect(admetosConsumerConfig({ ...ENV, ADMETOS_WEBHOOK_SECRET_KEY: btoa("short") })).toBeNull();
    const body = envelope(MEMBER_REMOVED, "usr_ana");
    expect((await receiveDelivery(null, w.store, body, await signWebhook(w.secret, body))).status).toBe(404);
  });

  it("acts only on Accounts events whose payload and subject agree with the envelope", () => {
    const parse = (b: string) => memberChange(parseEnvelope(b)!);
    expect(parse(envelope(MEMBER_REMOVED, "usr_ana", { reason: "left", role: "owner" }))).toEqual({ kind: "removed", subject: "usr_ana", role: "owner", reason: "left" });
    expect(parse(envelope(MEMBER_ROLE_CHANGED, "usr_ana", { role: "admin" }))).toEqual({ kind: "role_changed", subject: "usr_ana", role: "admin" });
    expect(parse(envelope(MEMBER_REMOVED, "usr_ana", {}, { source: "adm://govern" }))).toBeNull();
    expect(parse(envelope(MEMBER_REMOVED, "usr_ana", {}, { subject: "urn:admetos:accounts:person:usr_bob" }))).toBeNull();
    expect(parse(envelope(MEMBER_REMOVED, "usr_ana", { role: "agent" }))).toBeNull();
    expect(parse(envelope(MEMBER_REMOVED, "usr_ana", { reason: "fired" }))).toBeNull();
    expect(parse(envelope("com.admetos.accounts.agent.revoked", "usr_ana"))).toBeNull();
    // An erasure carries no role or reason; it still needs the right org and subject.
    const erased = (data: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
      envelope(PERSON_ERASED, "usr_ana", { memberId: undefined, role: undefined, previousRole: undefined, ...data }, over);
    expect(parse(erased())).toEqual({ kind: "erased", subject: "usr_ana" });
    expect(parse(erased({ org: "org_other" }))).toBeNull();
    expect(parse(erased({}, { subject: "urn:admetos:accounts:person:usr_bob" }))).toBeNull();
    expect(parse(erased({}, { source: "adm://govern" }))).toBeNull();
  });

  it("carries Accounts' membership version, and reads anything but a safe integer >= 1 as unstamped", () => {
    const parse = (b: string) => memberChange(parseEnvelope(b)!);
    expect(parse(envelope(MEMBER_ROLE_CHANGED, "usr_ana", { role: "admin", membershipVersion: 7 }))).toEqual({
      kind: "role_changed",
      subject: "usr_ana",
      role: "admin",
      membershipVersion: 7,
    });
    expect(parse(envelope(MEMBER_REMOVED, "usr_ana", { membershipVersion: 3 }))).toMatchObject({ kind: "removed", membershipVersion: 3 });
    expect(parse(envelope(PERSON_ERASED, "usr_ana", { role: undefined, membershipVersion: 9 }))).toEqual({ kind: "erased", subject: "usr_ana", membershipVersion: 9 });
    for (const bad of [0, -2, 1.5, "4", null, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parse(envelope(MEMBER_REMOVED, "usr_ana", { membershipVersion: bad }))).not.toHaveProperty("membershipVersion");
    }
  });

  it("applies membership changes newest first: older and, once stamped, unstamped changes do not apply", () => {
    expect(membershipChangeApplies(undefined, undefined)).toBe(true);
    expect(membershipChangeApplies(undefined, 1)).toBe(true);
    expect(membershipChangeApplies(5, 5)).toBe(true);
    expect(membershipChangeApplies(5, 6)).toBe(true);
    expect(membershipChangeApplies(5, 4)).toBe(false);
    expect(membershipChangeApplies(5, undefined)).toBe(false);
  });

  it("a signed erasure ends access once; a replay and another org's erasure change nothing", async () => {
    const w = await world();
    const body = envelope(PERSON_ERASED, "usr_ana", { role: undefined });
    expect(await receiveDelivery(cfg, w.store, body, await signWebhook(w.secret, body))).toMatchObject({ status: 204, outcome: "applied", userId: "usr_ana" });
    expect(w.memberships.has("usr_ana")).toBe(false);
    expect(await receiveDelivery(cfg, w.store, body, await signWebhook(w.secret, body))).toMatchObject({ status: 204, outcome: "duplicate" });
    // Signed for another org, which holds no secret here: refused before anything is applied.
    const foreign = envelope(PERSON_ERASED, "usr_bob", { org: "org_other" }, { orgid: "org_other" });
    expect((await receiveDelivery(cfg, w.store, foreign, await signWebhook(w.secret, foreign))).status).toBe(401);
    expect(w.applied).toEqual([{ kind: "erased", subject: "usr_ana" }]);
  });

  it("checks freshness before any secret, both ways", async () => {
    const body = "{}";
    expect(await checkSignature(["a"], body, await signWebhook("a", body, now() + 301))).toBe("stale");
    expect(await checkSignature(["b", "a"], body, await signWebhook("a", body))).toBe("ok");
  });

  it("seals a secret to its org and subscription", async () => {
    const sealed = await sealSecret(cfg.secretKey, "whsec", secretAad(ORG, "sub_1"));
    expect(sealed).not.toContain("whsec");
    expect(await openSecret(cfg.secretKey, sealed, secretAad(ORG, "sub_1"))).toBe("whsec");
    expect(await openSecret(cfg.secretKey, sealed, secretAad("org_other", "sub_1"))).toBeNull();
  });
});

describe("subscriptions", () => {
  function fakeBus() {
    let seq = 0;
    let remote: Array<{ id: string; filter: string; endpoint: string; secret: string }> = [];
    const calls: Array<{ method: string; path: string; body: string }> = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
      calls.push({ method: init?.method ?? "GET", path: url.pathname, body });
      const json = (status: number, b?: unknown) => new Response(b === undefined ? null : JSON.stringify(b), { status });
      if (url.pathname === "/oauth2/token") return json(200, { access_token: "machine", expires_in: 300 });
      if (url.pathname === "/v1/subscriptions" && init?.method === "GET") return json(200, { subscriptions: remote.map((r) => ({ id: r.id, filter: r.filter, endpoint: r.endpoint })) });
      if (url.pathname === "/v1/subscriptions" && init?.method === "POST") {
        const b = JSON.parse(body) as { filter: string; endpoint: string };
        const sub = { id: `sub_${++seq}`, ...b, secret: `whsec_${seq}` };
        remote.push(sub);
        return json(201, sub);
      }
      if (init?.method === "DELETE") {
        remote = remote.filter((r) => r.id !== decodeURIComponent(url.pathname.split("/").pop()!));
        return json(204);
      }
      return json(404, {});
    }) as typeof fetch;
    return { fetcher, calls, remote: () => remote };
  }

  it("makes one subscription per consumed type with an events:subscribe token, sealed, and is idempotent", async () => {
    const bus = fakeBus();
    const rows: Array<HeldSubscription & { orgId: string; sealedSecret: string }> = [];
    const deps = {
      fetch: bus.fetcher,
      now: Date.now,
      cache: new BusTokenCache(),
      endpoint: "https://poggle.xyz/api/webhooks/admetos",
      store: {
        held: async (orgId: string) => rows.filter((r) => r.orgId === orgId),
        store: async (row: HeldSubscription & { orgId: string; sealedSecret: string }) => void rows.push(row),
        forget: async (orgId: string, id: string) => void rows.splice(rows.findIndex((r) => r.orgId === orgId && r.subscriptionId === id), 1),
      },
    };
    const first = await ensureSubscriptions(cfg, deps, ORG);
    const ids = CONSUMED_EVENT_TYPES.map((_, i) => `sub_${i + 1}`);
    expect(first).toMatchObject({ ok: true, created: ids });
    expect(bus.remote().map((r) => r.filter)).toEqual([...CONSUMED_EVENT_TYPES]);
    expect(Object.fromEntries(new URLSearchParams(bus.calls.find((c) => c.path === "/oauth2/token")!.body))).toMatchObject({ org: ORG, scope: "events:subscribe", resource: "urn:admetos:events" });
    for (const r of rows) expect(r.sealedSecret).not.toContain("whsec_");
    expect(await ensureSubscriptions(cfg, deps, ORG)).toMatchObject({ ok: true, kept: ids, created: [] });
  });

  it("are the manifest's events.subscribes, with the scope to make them", () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "public/.well-known/admetos-app.json"), "utf8"));
    expect(manifest.events.subscribes.map((s: { filter: string }) => s.filter)).toEqual([...CONSUMED_EVENT_TYPES]);
    for (const s of manifest.events.subscribes) expect(new URL(s.endpoint).pathname).toBe("/api/webhooks/admetos");
    expect(manifest.auth.scopes).toContain("events:subscribe");
  });
});
