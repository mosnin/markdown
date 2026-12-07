/**
 * The two cookies Sign in with Admetos sets.
 *
 * - The flow cookie: state, nonce and PKCE verifier for one sign-in in flight,
 *   sealed with AES-256-GCM under a key derived from the client secret, scoped
 *   to the Admetos routes and short-lived. Tampered, expired or foreign values
 *   open to null, never to an error.
 * - The session cookie: a random token. Only its SHA-256 is stored
 *   (admetos_sessions.token_hash), so the server can end a session at any time
 *   (sign-out, back-channel logout, linking) and a database read leaks nothing
 *   a browser could present.
 */

export const FLOW_COOKIE = "poggle_admetos_flow";
export const SESSION_COOKIE = "poggle_admetos_session";
export const FLOW_TTL_SECONDS = 600;
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export type FlowState = { state: string; nonce: string; verifier: string; returnTo: string };

async function keyFrom(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error("A cookie secret is required");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`poggle-admetos-flow:${secret}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function toB64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function fromB64url(value: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(value, "base64url");
  const out = new Uint8Array(new ArrayBuffer(buf.length));
  out.set(buf);
  return out;
}

/** `<iv>.<ciphertext>`, carrying its own expiry. */
export async function sealFlow(flow: FlowState, secret: string, now = Date.now()): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const exp = Math.floor(now / 1000) + FLOW_TTL_SECONDS;
  const plaintext = new TextEncoder().encode(JSON.stringify({ k: "flow", v: flow, exp }));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(secret), plaintext);
  return `${toB64url(iv)}.${toB64url(new Uint8Array(ciphertext))}`;
}

export async function openFlow(value: string | undefined, secret: string, now = Date.now()): Promise<FlowState | null> {
  if (!value) return null;
  try {
    const [iv, ciphertext] = value.split(".");
    if (!iv || !ciphertext) return null;
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(iv) }, await keyFrom(secret), fromB64url(ciphertext));
    const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as { k?: unknown; v?: unknown; exp?: unknown };
    if (parsed.k !== "flow" || typeof parsed.exp !== "number" || parsed.exp <= Math.floor(now / 1000)) return null;
    const v = parsed.v as Record<string, unknown> | null;
    if (!v || typeof v !== "object") return null;
    const { state, nonce, verifier, returnTo } = v;
    if (typeof state !== "string" || typeof nonce !== "string" || typeof verifier !== "string" || typeof returnTo !== "string") return null;
    return { state, nonce, verifier, returnTo };
  } catch {
    return null;
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("hex");
}

export function cookieOptions(maxAge: number, path = "/") {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path,
    maxAge,
  };
}
