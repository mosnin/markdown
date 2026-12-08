import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";

/**
 * Outbound requests to URLs a person typed (content webhooks today).
 *
 * The rule is "public internet only": the scheme is https (http only behind
 * an explicit dev flag), every address the host resolves to must be public
 * (no private, loopback, link-local, CGNAT, metadata, multicast or reserved
 * ranges, in IPv4 or IPv6, including IPv4-mapped and NAT64 forms), redirects
 * are never followed, every request has a deadline, and at most
 * MAX_RESPONSE_BYTES of the response is read and then thrown away. Callers
 * get a status code or a short reason, never the response body, so a refused
 * or misdirected request cannot be used to read anything.
 *
 * The address check runs twice: before the request (so a refusal is a clear
 * reason, not a connection error) and inside the socket's own DNS lookup, so
 * a name that changes its answer between the two (DNS rebinding) is still
 * refused at connect time.
 */

export const OUTBOUND_TIMEOUT_MS = 10_000;
export const MAX_RESPONSE_BYTES = 64 * 1024;

/** Resolves a host name to every address it has. */
export type ResolveHost = (hostname: string) => Promise<string[]>;

export const systemResolve: ResolveHost = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

// ─── Address classification ─────────────────────────────────────────────────

function ipv4ToInt(dotted: string): number | null {
  const parts = dotted.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

const V4_BLOCKED: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
];

function inV4Range(ip: number, base: string, bits: number): boolean {
  const b = ipv4ToInt(base)!;
  const size = 2 ** (32 - bits);
  return ip >= b && ip < b + size;
}

function isPublicIpv4(dotted: string): boolean {
  const n = ipv4ToInt(dotted);
  if (n === null) return false;
  return !V4_BLOCKED.some(([base, bits]) => inV4Range(n, base, bits));
}

/** Eight 16-bit groups, or null when the text is not an IPv6 address. */
function ipv6Groups(text: string): number[] | null {
  if (text.includes("%")) return null; // zone ids only exist on link-local
  let s = text;
  const tail: number[] = [];
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dotted) {
    const n = ipv4ToInt(dotted[1]!);
    if (n === null) return null;
    tail.push(Math.floor(n / 65536), n % 65536);
    s = s.slice(0, -dotted[1]!.length);
    if (s.endsWith(":") && !s.endsWith("::")) s = s.slice(0, -1);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) =>
    part === "" ? [] : part.split(":").map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const want = 8 - tail.length;
  let groups: number[];
  if (halves.length === 2) {
    const fill = want - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...new Array<number>(fill).fill(0), ...rest, ...tail];
  } else {
    if (head.length !== want) return null;
    groups = [...head, ...tail];
  }
  if (groups.length !== 8 || groups.some((g) => !Number.isFinite(g))) return null;
  return groups;
}

function v4From(hi: number, lo: number): string {
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

function isPublicIpv6(text: string): boolean {
  const g = ipv6Groups(text);
  if (!g) return false;
  const zeroUntil = (n: number) => g.slice(0, n).every((x) => x === 0);
  // ::/128 unspecified, ::1 loopback, ::/96 IPv4-compatible (deprecated).
  if (zeroUntil(6)) return false;
  // ::ffff:0:0/96 IPv4-mapped: judge the IPv4 address it carries.
  if (zeroUntil(5) && g[5] === 0xffff) return isPublicIpv4(v4From(g[6]!, g[7]!));
  // 64:ff9b::/96 NAT64: judge the embedded IPv4 address.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isPublicIpv4(v4From(g[6]!, g[7]!));
  }
  // 2002::/16 6to4: the IPv4 address sits in groups 1 and 2.
  if (g[0] === 0x2002) return isPublicIpv4(v4From(g[1]!, g[2]!));
  const first = g[0]!;
  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local (incl. fd00:ec2::254)
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local (deprecated)
  if ((first & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (first === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (first === 0x2001 && g[1] === 0x0000) return false; // Teredo
  if (first === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return false; // discard-only
  return true;
}

/** True only for an address on the public internet. Anything unparseable is not. */
export function isPublicAddress(address: string): boolean {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const family = isIP(a);
  if (family === 4) return isPublicIpv4(a);
  if (family === 6) return isPublicIpv6(a);
  return false;
}

// ─── URL policy ─────────────────────────────────────────────────────────────

export type OutboundPolicy = {
  /** Allow http:// as well as https://. Development only. */
  allowHttp?: boolean;
  resolve?: ResolveHost;
};

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

const BLOCKED_NAME = /(^|\.)(localhost|local|internal|home\.arpa)$/;

/** The parts of the policy that need no network: scheme and host name. */
export function checkUrlShape(raw: string, policy: OutboundPolicy = {}): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "not a valid URL" };
  }
  if (url.protocol !== "https:" && !(policy.allowHttp && url.protocol === "http:")) {
    return { ok: false, reason: "must use https://" };
  }
  if (url.username || url.password) return { ok: false, reason: "must not carry credentials" };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return { ok: false, reason: "has no host" };
  if (isIP(host)) {
    if (!isPublicAddress(host)) return { ok: false, reason: "points at a private address" };
  } else if (BLOCKED_NAME.test(host) || !host.includes(".")) {
    return { ok: false, reason: "points at a private address" };
  }
  return { ok: true, url };
}

/** The full policy: shape, then every address the host resolves to. */
export async function checkOutboundUrl(raw: string, policy: OutboundPolicy = {}): Promise<UrlCheck> {
  const shape = checkUrlShape(raw, policy);
  if (!shape.ok) return shape;
  const host = shape.url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return shape;
  let addresses: string[];
  try {
    addresses = await (policy.resolve ?? systemResolve)(host);
  } catch {
    return { ok: false, reason: "host could not be resolved" };
  }
  if (addresses.length === 0) return { ok: false, reason: "host could not be resolved" };
  if (!addresses.every(isPublicAddress)) return { ok: false, reason: "points at a private address" };
  return shape;
}

/**
 * A socket lookup that refuses non-public answers, so the address checked is
 * the address connected to. Plugged into http(s).request as `lookup`.
 */
export function guardedLookup(resolve: ResolveHost = systemResolve): LookupFunction {
  return (hostname, options, callback) => {
    const cb = callback as unknown as (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void;
    resolve(hostname)
      .then((addresses) => {
        const bad = addresses.length === 0 || !addresses.every(isPublicAddress);
        if (bad) {
          const err: NodeJS.ErrnoException = new Error("address is not public");
          err.code = "EPRIVATEADDR";
          cb(err, "", 0);
          return;
        }
        const list = addresses.map((address) => ({ address, family: isIP(address) }));
        if ((options as { all?: boolean }).all) cb(null, list);
        else cb(null, list[0]!.address, list[0]!.family);
      })
      .catch((e: NodeJS.ErrnoException) => cb(e, "", 0));
  };
}

// ─── Sending ────────────────────────────────────────────────────────────────

export type OutboundRequest = {
  method: "POST";
  headers: Record<string, string>;
  body: string;
};

/**
 * What a caller may keep: a status code, or a short reason of our own
 * wording. Never a response body or a raw error message.
 */
export type OutboundResult =
  | { kind: "response"; status: number; ok: boolean; reason: string }
  | { kind: "refused"; reason: string }
  | { kind: "failed"; reason: string };

/** Low-level transport: returns the status code only. */
export type OutboundTransport = (
  url: URL,
  req: OutboundRequest & { signal: AbortSignal },
) => Promise<{ status: number }>;

/** node:http(s) with the guarded lookup, no redirects, a capped body read. */
export function nodeTransport(resolve: ResolveHost = systemResolve): OutboundTransport {
  return (url, req) =>
    new Promise((resolvePromise, reject) => {
      const mod = url.protocol === "http:" ? http : https;
      const r = mod.request(
        url,
        {
          method: req.method,
          headers: { ...req.headers, "content-length": Buffer.byteLength(req.body).toString() },
          lookup: guardedLookup(resolve),
          signal: req.signal,
        },
        (res) => {
          let read = 0;
          const status = res.statusCode ?? 0;
          res.on("data", (chunk: Buffer) => {
            read += chunk.length;
            if (read > MAX_RESPONSE_BYTES) res.destroy();
          });
          res.on("end", () => resolvePromise({ status }));
          res.on("close", () => resolvePromise({ status }));
          res.on("error", () => resolvePromise({ status }));
        },
      );
      r.on("error", reject);
      r.end(req.body);
    });
}

export type SendDeps = OutboundPolicy & {
  transport?: OutboundTransport;
  timeoutMs?: number;
};

function failureReason(err: unknown): OutboundResult {
  const e = err as { name?: string; code?: string } | null;
  if (e?.code === "EPRIVATEADDR") return { kind: "refused", reason: "Refused: address is not public" };
  if (e?.name === "AbortError" || e?.code === "ABORT_ERR") return { kind: "failed", reason: "Timed out" };
  return { kind: "failed", reason: "Connection failed" };
}

/** Check the URL against the policy, then send once. Never throws. */
export async function sendOutbound(raw: string, req: OutboundRequest, deps: SendDeps = {}): Promise<OutboundResult> {
  const resolve = deps.resolve ?? systemResolve;
  const check = await checkOutboundUrl(raw, { ...deps, resolve });
  if (!check.ok) return { kind: "refused", reason: `Refused: URL ${check.reason}` };
  const transport = deps.transport ?? nodeTransport(resolve);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? OUTBOUND_TIMEOUT_MS);
  try {
    const { status } = await transport(check.url, { ...req, signal: controller.signal });
    if (status >= 300 && status < 400) {
      return { kind: "response", status, ok: false, reason: `HTTP ${status}: redirects are not followed` };
    }
    const ok = status >= 200 && status < 300;
    return { kind: "response", status, ok, reason: `HTTP ${status}` };
  } catch (err) {
    return failureReason(err);
  } finally {
    clearTimeout(timer);
  }
}
