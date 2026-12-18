import {
  createRemoteJWKSet,
  customFetch,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { z } from "zod";

import type { OrgClaim } from "./core";
import { admetosFetch } from "./trace";

/**
 * The OpenID Connect half of "Sign in with Admetos": discovery, PKCE, the
 * authorization URL, the code exchange, and verification of the three token
 * kinds Poggle receives (ID token, access token, back-channel logout token).
 * Nothing here touches storage or cookies, so every refusal is testable offline
 * against a local key set.
 */

/** Admetos signs every token with ES256 (specs/tokens.md). Nothing else is accepted. */
const ALGORITHMS = ["ES256"];
const CLOCK_TOLERANCE_SECONDS = 30;
const HTTP_TIMEOUT_MS = 10_000;
const LOGOUT_TOKEN_MAX_AGE_SECONDS = 5 * 60;

export class AdmetosError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "AdmetosError";
  }
}

const SLUG = /^[a-z][a-z0-9-]*[a-z0-9]$/;

/**
 * ADR 0002: exactly one org per token. A person's role is owner, admin or
 * member; `app` (a machine token) is not a person and cannot sign in.
 */
const OrgClaimSchema = z.object({
  id: z.string().min(1).max(128),
  slug: z.string().min(2).max(40).regex(SLUG),
  name: z.string().min(1).max(200),
  role: z.enum(["owner", "admin", "member"]),
  // Accounts' membership version; anything but a safe integer >= 1 reads as unstamped.
  membershipVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
});

// ----------------------------------------------------------------- discovery

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

const DiscoverySchema = z.object({
  issuer: z.string().url(),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  jwks_uri: z.string().url(),
  end_session_endpoint: z.string().url().optional(),
});

const discoveryCache = new Map<string, { value: Discovery; at: number }>();
const jwksCache = new Map<string, JWTVerifyGetKey>();
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
/**
 * ADR 0028: a fetched key set is trusted for two minutes, so a key the issuer
 * stops publishing stops verifying here soon after; a token whose kid is not
 * in the set refetches at once, at most every 30 seconds.
 */
export const JWKS_CACHE_MAX_AGE_MS = 120_000;
export const JWKS_COOLDOWN_MS = 30_000;

/**
 * The issuer's discovery document. It must name the configured issuer (OIDC
 * Discovery 4.3), or a misconfigured host could hand us someone else's keys.
 */
export async function discover(
  issuer: string,
  fetchImpl: typeof fetch = admetosFetch,
): Promise<Discovery> {
  const hit = discoveryCache.get(issuer);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.value;
  const res = await fetchImpl(`${issuer}/.well-known/openid-configuration`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new AdmetosError("discovery_failed");
  const parsed = DiscoverySchema.safeParse(await res.json());
  if (!parsed.success || parsed.data.issuer !== issuer) {
    throw new AdmetosError("discovery_invalid");
  }
  discoveryCache.set(issuer, { value: parsed.data, at: Date.now() });
  return parsed.data;
}

export function remoteJwks(jwksUri: string, fetchImpl: typeof fetch = admetosFetch): JWTVerifyGetKey {
  let jwks = jwksCache.get(jwksUri);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(jwksUri), {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      [customFetch]: fetchImpl,
    });
    jwksCache.set(jwksUri, jwks);
  }
  return jwks;
}

// ----------------------------------------------------------------- PKCE + URL

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function authorizationUrl(opts: {
  endpoint: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  nonce: string;
  codeChallenge: string;
  resource: string;
}): string {
  const url = new URL(opts.endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: opts.scopes.join(" "),
    state: opts.state,
    nonce: opts.nonce,
    code_challenge: opts.codeChallenge,
    code_challenge_method: "S256",
    resource: opts.resource,
  }).toString();
  return url.toString();
}

// ----------------------------------------------------------------- exchange

export interface TokenResponse {
  id_token: string;
  access_token: string;
}

export async function exchangeCode(opts: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  resource: string;
  fetchImpl?: typeof fetch;
}): Promise<TokenResponse> {
  const basic = btoa(
    `${encodeURIComponent(opts.clientId)}:${encodeURIComponent(opts.clientSecret)}`,
  );
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? admetosFetch)(opts.tokenEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: opts.code,
        redirect_uri: opts.redirectUri,
        code_verifier: opts.codeVerifier,
        client_id: opts.clientId,
        resource: opts.resource,
      }).toString(),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new AdmetosError("token_exchange_failed");
  }
  if (!res.ok) throw new AdmetosError("token_exchange_failed");
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.id_token !== "string") throw new AdmetosError("no_id_token");
  // The access token is authoritative for the org (ADR 0002); no token, no sign-in.
  if (typeof body.access_token !== "string") throw new AdmetosError("no_access_token");
  return { id_token: body.id_token, access_token: body.access_token };
}

// ----------------------------------------------------------------- verification

async function verify(
  token: string,
  jwks: JWTVerifyGetKey,
  issuer: string,
  audience: string,
  requiredClaims: string[],
  maxTokenAge?: string,
) {
  try {
    return await jwtVerify(token, jwks, {
      issuer,
      audience,
      algorithms: ALGORITHMS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims,
      ...(maxTokenAge ? { maxTokenAge } : {}),
    });
  } catch {
    throw new AdmetosError("invalid_token");
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseOrg(payload: JWTPayload): OrgClaim | null {
  if (payload.org === undefined) return null;
  // ADR 0002: one org object. An array (or anything else) is refused.
  const org = OrgClaimSchema.safeParse(payload.org);
  if (!org.success) throw new AdmetosError("org_invalid");
  return org.data;
}

function optionalString(value: unknown, max = 200): string | null {
  return typeof value === "string" && value ? value.slice(0, max) : null;
}

export interface VerifiedIdentity {
  subject: string;
  /** Lowercased. Trusted for linking only together with `emailVerified`. */
  email: string;
  /** True only for `email_verified: true` (the boolean, not the string). */
  emailVerified: boolean;
  name: string | null;
  givenName: string | null;
  familyName: string | null;
  picture: string | null;
  sid: string | null;
}

/** OIDC Core 3.1.3.7: signature, iss, aud, exp, azp, nonce. An email is required. */
export async function verifyIdToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; clientId: string; nonce: string },
): Promise<VerifiedIdentity> {
  const { payload } = await verify(token, opts.jwks, opts.issuer, opts.clientId, ["exp", "iat", "sub"]);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if ((aud.length > 1 || payload.azp !== undefined) && payload.azp !== opts.clientId) {
    throw new AdmetosError("azp_mismatch");
  }
  if (typeof payload.nonce !== "string" || !constantTimeEqual(payload.nonce, opts.nonce)) {
    throw new AdmetosError("nonce_mismatch");
  }
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new AdmetosError("no_subject");
  }
  const email = z.string().email().max(320).safeParse(payload.email);
  if (!email.success) throw new AdmetosError("email_missing");
  const picture = optionalString(payload.picture, 2048);
  return {
    subject: payload.sub,
    email: email.data.toLowerCase(),
    emailVerified: payload.email_verified === true,
    name: optionalString(payload.name),
    givenName: optionalString(payload.given_name),
    familyName: optionalString(payload.family_name),
    picture: picture && picture.startsWith("https://") ? picture : null,
    sid: optionalString(payload.sid),
  };
}

/** RFC 9068: typ at+jwt, aud `urn:admetos:app:poggle`, exactly one org. */
export async function verifyAccessToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; audience: string },
): Promise<{ subject: string; org: OrgClaim; sid: string | null }> {
  const { payload, protectedHeader } = await verify(
    token,
    opts.jwks,
    opts.issuer,
    opts.audience,
    ["exp", "sub"],
  );
  if (protectedHeader.typ?.toLowerCase() !== "at+jwt") {
    throw new AdmetosError("not_access_token");
  }
  const org = parseOrg(payload);
  if (!org) throw new AdmetosError("org_missing");
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new AdmetosError("no_subject");
  }
  return { subject: payload.sub, org, sid: optionalString(payload.sid) };
}

const BACKCHANNEL_EVENT = "http://schemas.openid.net/event/backchannel-logout";

export interface LogoutTarget {
  sid: string | null;
  sub: string | null;
  jti: string;
  /** When the token stops being acceptable; replay records may be pruned after. */
  acceptableUntil: number;
}

/** OIDC Back-Channel Logout 1.0 section 2.6. Replay is checked by the caller (jti). */
export async function verifyLogoutToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; clientId: string },
): Promise<LogoutTarget> {
  const { payload, protectedHeader } = await verify(
    token,
    opts.jwks,
    opts.issuer,
    opts.clientId,
    ["iat", "jti"],
    `${LOGOUT_TOKEN_MAX_AGE_SECONDS}s`,
  );
  if (protectedHeader.typ?.toLowerCase() !== "logout+jwt") {
    throw new AdmetosError("not_logout_token");
  }
  if ("nonce" in payload) throw new AdmetosError("logout_token_nonce");
  if (typeof payload.jti !== "string" || !payload.jti || typeof payload.iat !== "number") {
    throw new AdmetosError("logout_token_incomplete");
  }
  const events = payload.events as Record<string, unknown> | undefined;
  const event = events?.[BACKCHANNEL_EVENT];
  if (!event || typeof event !== "object") {
    throw new AdmetosError("logout_event_missing");
  }
  const sid = optionalString(payload.sid);
  const sub = optionalString(payload.sub, 256);
  if (!sid && !sub) throw new AdmetosError("logout_target_missing");
  const acceptableUntil =
    (payload.iat + LOGOUT_TOKEN_MAX_AGE_SECONDS + CLOCK_TOLERANCE_SECONDS) * 1000;
  return { sid, sub, jti: payload.jti.slice(0, 256), acceptableUntil };
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
