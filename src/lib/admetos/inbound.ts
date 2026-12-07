// Consuming the Admetos event bus. Pure: WebCrypto and injected lookups only,
// so every rule here runs offline in a test. The database half is one SQL
// function (supabase/migrations/20261209000001_admetos_member_events.sql);
// src/lib/admetos/subscriptions.ts registers the subscriptions that deliver
// the events; src/app/api/webhooks/admetos/route.ts is the endpoint.
//
// Poggle consumes two Accounts events, so a person removed from an org loses
// Poggle the moment Accounts says so, not when their session runs out:
//
//   com.admetos.accounts.member.removed       their memberships in the org's
//     workspaces end, and when their Poggle sign-in was for that org, the org
//     link and their Admetos sessions end too
//   com.admetos.accounts.member.role_changed  the org role on their identity
//     link is set, as signing in would; never a new link or membership
//   com.admetos.accounts.person.erased        they deleted their Admetos
//     account: the removal above, then their account is erased (see
//     supabase/migrations/20261210000001_admetos_person_erased.sql)
//
// Inert unless the bus is configured (ADMETOS_EVENTS_URL, ADMETOS_ISSUER,
// ADMETOS_CLIENT_ID, ADMETOS_CLIENT_SECRET) AND ADMETOS_WEBHOOK_SECRET_KEY
// holds a 32-byte base64 key, which seals the per-subscription signing secrets
// at rest. Without both the endpoint answers 404 and nothing subscribes.

import { admetosBusConfig, type AdmetosBusConfig } from "./bus";

export const MEMBER_REMOVED = "com.admetos.accounts.member.removed";
export const MEMBER_ROLE_CHANGED = "com.admetos.accounts.member.role_changed";
export const PERSON_ERASED = "com.admetos.accounts.person.erased";
/** What Poggle subscribes to, one subscription per type per org. Must equal the manifest's `events.subscribes`. */
export const CONSUMED_EVENT_TYPES = [MEMBER_REMOVED, MEMBER_ROLE_CHANGED, PERSON_ERASED] as const;

const ACCOUNTS_SOURCE = "adm://accounts";
const ROLES = ["owner", "admin", "member"] as const;
type OrgRole = (typeof ROLES)[number];

/** The bus's delivery header (`WEBHOOK_SIGNATURE_HEADER` in @admetos/contracts). */
export const WEBHOOK_SIGNATURE_HEADER = "admetos-signature";
export const SIGNATURE_TOLERANCE_SECONDS = 300;
/** Envelope data is at most 64 KiB; leave room for the attributes. */
export const MAX_BODY_BYTES = 128 * 1024;

export type AdmetosConsumerConfig = AdmetosBusConfig & { secretKey: Uint8Array };

type Env = Record<string, string | undefined>;

function decodeBase64(raw: string): Uint8Array | null {
  try {
    const bin = atob(raw.trim());
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Null (inert) unless the bus is configured and the sealing key is usable. */
export function admetosConsumerConfig(env: Env = process.env): AdmetosConsumerConfig | null {
  const bus = admetosBusConfig(env);
  const raw = env.ADMETOS_WEBHOOK_SECRET_KEY;
  if (!bus || !raw) return null;
  const secretKey = decodeBase64(raw);
  if (!secretKey || secretKey.length !== 32) return null;
  return { ...bus, secretKey };
}

// ── Signing secrets at rest ──────────────────────────────────────────────

const SEALED_PREFIX = "v1:";
const utf8 = (s: string) => new TextEncoder().encode(s);

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Additional data: a sealed secret cannot be moved to another org's row. */
export function secretAad(orgId: string, subscriptionId: string): string {
  return `${orgId}/${subscriptionId}`;
}

/** `v1:` + base64(12-byte IV and AES-256-GCM ciphertext). */
export async function sealSecret(key: Uint8Array, plaintext: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(aad) }, await aesKey(key), utf8(plaintext)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return SEALED_PREFIX + btoa(String.fromCharCode(...out));
}

/** Null when the value is not ours (wrong key, wrong row, tampered). */
export async function openSecret(key: Uint8Array, sealed: string, aad: string): Promise<string | null> {
  if (!sealed.startsWith(SEALED_PREFIX)) return null;
  const raw = decodeBase64(sealed.slice(SEALED_PREFIX.length));
  if (!raw || raw.length < 13) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: raw.slice(0, 12), additionalData: utf8(aad) },
      await aesKey(key),
      raw.slice(12),
    );
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

// ── Signatures ───────────────────────────────────────────────────────────

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** `t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`, as the bus signs. */
export async function signWebhook(secret: string, rawBody: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${nowSeconds},v1=${await hmacHex(secret, `${nowSeconds}.${rawBody}`)}`;
}

export type SignatureCheck = "ok" | "missing" | "malformed" | "stale" | "bad";

/** Freshness first (a stale delivery is stale whatever its signature), then every secret, in constant time. */
export async function checkSignature(
  secrets: readonly string[],
  rawBody: string,
  header: string | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<SignatureCheck> {
  if (!header) return "missing";
  const parts = new Map<string, string>();
  for (const kv of header.split(",")) {
    const i = kv.indexOf("=");
    if (i > 0) parts.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
  }
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1");
  if (!Number.isInteger(t) || !v1 || !/^[0-9a-f]{64}$/.test(v1)) return "malformed";
  if (Math.abs(nowSeconds - t) > SIGNATURE_TOLERANCE_SECONDS) return "stale";
  let ok = false;
  for (const secret of secrets) {
    if (timingSafeEqual(await hmacHex(secret, `${t}.${rawBody}`), v1)) ok = true;
  }
  return ok ? "ok" : "bad";
}

// ── Envelope ─────────────────────────────────────────────────────────────

/** The attributes Poggle reads. Untrusted until checkSignature says ok. */
export type InboundEnvelope = {
  id: string;
  type: string;
  source: string;
  orgid: string;
  subject?: string;
  data: Record<string, unknown>;
};

export function parseEnvelope(rawBody: string): InboundEnvelope | null {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const e = json as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 256 ? v : null);
  const id = str(e.id);
  const type = str(e.type);
  const source = str(e.source);
  const orgid = str(e.orgid);
  if (e.specversion !== "1.0" || !id || !type || !source || !orgid) return null;
  const data = e.data && typeof e.data === "object" && !Array.isArray(e.data) ? (e.data as Record<string, unknown>) : {};
  const subject = str(e.subject);
  return { id, type, source, orgid, ...(subject ? { subject } : {}), data };
}

export type MemberChange =
  | { kind: "removed"; subject: string; role: OrgRole; reason: "removed" | "left" }
  | { kind: "role_changed"; subject: string; role: OrgRole }
  | { kind: "erased"; subject: string };

/**
 * What an Accounts member event asks of Poggle, or null: not from Accounts,
 * `data.org` not the envelope's org, a subject that is not that person's URN,
 * or a role Accounts does not define.
 */
export function memberChange(e: InboundEnvelope): MemberChange | null {
  if (e.type !== MEMBER_REMOVED && e.type !== MEMBER_ROLE_CHANGED && e.type !== PERSON_ERASED) return null;
  if (e.source !== ACCOUNTS_SOURCE) return null;
  const d = e.data;
  const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 128;
  if (!id(d.org) || d.org !== e.orgid || !id(d.userId)) return null;
  if (e.subject !== `urn:admetos:accounts:person:${d.userId}`) return null;
  if (e.type === PERSON_ERASED) return { kind: "erased", subject: d.userId };
  if (typeof d.role !== "string" || !(ROLES as readonly string[]).includes(d.role)) return null;
  const role = d.role as OrgRole;
  if (e.type === MEMBER_ROLE_CHANGED) return { kind: "role_changed", subject: d.userId, role };
  if (d.reason !== "removed" && d.reason !== "left") return null;
  return { kind: "removed", subject: d.userId, role, reason: d.reason };
}

// ── Delivery ─────────────────────────────────────────────────────────────

export type MemberOutcome = "applied" | "duplicate" | "no_member" | "ignored";

export type ApplyResult = { outcome: Exclude<MemberOutcome, "ignored">; userId?: string; memberships?: number; sessions?: number; erased?: boolean };

export interface InboundStore {
  /** Sealed secrets of this org's subscriptions. */
  sealedSecrets(orgId: string): Promise<Array<{ subscriptionId: string; sealedSecret: string }>>;
  /** Record (org, event id) and apply the change in one transaction; a recorded event is a duplicate. */
  apply(input: { issuer: string; orgId: string; eventId: string; type: string; change: MemberChange }): Promise<ApplyResult>;
  /** Record (org, event id) for an event Poggle acknowledges and ignores. */
  record(input: { orgId: string; eventId: string; type: string }): Promise<void>;
}

export type ReceiveResult = { status: 204 | 401 | 404; outcome?: MemberOutcome; userId?: string };

/** A delivery to `POST /api/webhooks/admetos`. Every refusal of the signature is 401 with no detail. */
export async function receiveDelivery(
  cfg: AdmetosConsumerConfig | null,
  store: InboundStore,
  rawBody: string,
  signature: string | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<ReceiveResult> {
  if (!cfg) return { status: 404 };
  const e = parseEnvelope(rawBody);
  if (!e) return { status: 401 };
  const secrets: string[] = [];
  for (const row of await store.sealedSecrets(e.orgid)) {
    const s = await openSecret(cfg.secretKey, row.sealedSecret, secretAad(e.orgid, row.subscriptionId));
    if (s) secrets.push(s);
  }
  if ((await checkSignature(secrets, rawBody, signature, nowSeconds)) !== "ok") return { status: 401 };
  const change = memberChange(e);
  if (!change) {
    await store.record({ orgId: e.orgid, eventId: e.id, type: e.type });
    return { status: 204, outcome: "ignored" };
  }
  // Database trouble throws: the route answers 5xx and the bus retries.
  const r = await store.apply({ issuer: cfg.issuer, orgId: e.orgid, eventId: e.id, type: e.type, change });
  return { status: 204, outcome: r.outcome, ...(r.userId ? { userId: r.userId } : {}) };
}
