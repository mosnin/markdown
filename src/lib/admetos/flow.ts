import type { JWTVerifyGetKey } from "jose";

import { ADMETOS_SIGN_IN_SCOPES, DEFAULT_RETURN_TO, type AdmetosConfig } from "./config";
import { SESSION_TTL_SECONDS, openFlow, sealFlow, sha256Hex } from "./cookies";
import { activeSession, revoke, signIn, type AdmetosRepo, type SessionRow } from "./core";
import {
  AdmetosError,
  authorizationUrl,
  constantTimeEqual,
  exchangeCode,
  pkceChallenge,
  randomToken,
  verifyAccessToken,
  verifyIdToken,
  verifyLogoutToken,
  type Discovery,
} from "./oidc";

/**
 * The relying-party flow, free of Next.js: start, complete, the current
 * session, and back-channel logout. Route handlers are thin wrappers that read
 * the request and write cookies, so every refusal is testable offline.
 */

/** A same-origin path, or the fallback. Refuses `//host`, `/\host` and absolute URLs. */
export function safeRelativePath(value: string | null | undefined, fallback: string): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f]/.test(value)) return fallback;
  return value;
}

export async function startSignIn(opts: {
  config: AdmetosConfig;
  discovery: Discovery;
  returnTo: string | null;
  now?: number;
}): Promise<{ url: string; flowCookie: string }> {
  const flow = {
    state: randomToken(),
    nonce: randomToken(),
    verifier: randomToken(),
    returnTo: safeRelativePath(opts.returnTo, DEFAULT_RETURN_TO),
  };
  const flowCookie = await sealFlow(flow, opts.config.clientSecret, opts.now);
  const url = authorizationUrl({
    endpoint: opts.discovery.authorization_endpoint,
    clientId: opts.config.clientId,
    redirectUri: opts.config.redirectUri,
    scopes: ADMETOS_SIGN_IN_SCOPES,
    state: flow.state,
    nonce: flow.nonce,
    codeChallenge: await pkceChallenge(flow.verifier),
    resource: opts.config.audience,
  });
  return { url, flowCookie };
}

export type CompleteResult =
  | { ok: true; returnTo: string; sessionToken: string; sessionId: string; userId: string; linked: boolean }
  | { ok: false; reason: string };

export async function completeSignIn(opts: {
  config: AdmetosConfig;
  discovery: Discovery;
  jwks: JWTVerifyGetKey;
  repo: AdmetosRepo;
  query: URLSearchParams;
  flowCookie: string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<CompleteResult> {
  const now = opts.now ?? Date.now;
  try {
    const flow = await openFlow(opts.flowCookie, opts.config.clientSecret, now());
    if (!flow) throw new AdmetosError("flow_invalid");
    const state = opts.query.get("state");
    if (!state || !constantTimeEqual(state, flow.state)) throw new AdmetosError("state_mismatch");
    if (opts.query.get("error")) throw new AdmetosError("provider_error");
    const code = opts.query.get("code");
    if (!code) throw new AdmetosError("code_missing");

    const tokens = await exchangeCode({
      tokenEndpoint: opts.discovery.token_endpoint,
      clientId: opts.config.clientId,
      clientSecret: opts.config.clientSecret,
      code,
      redirectUri: opts.config.redirectUri,
      codeVerifier: flow.verifier,
      resource: opts.config.audience,
      fetchImpl: opts.fetchImpl,
    });
    const identity = await verifyIdToken(tokens.id_token, {
      jwks: opts.jwks,
      issuer: opts.config.issuer,
      clientId: opts.config.clientId,
      nonce: flow.nonce,
    });
    // The access token is authoritative for the org, and it must be this
    // app's (audience, at+jwt) and this person's (subject).
    const access = await verifyAccessToken(tokens.access_token, {
      jwks: opts.jwks,
      issuer: opts.config.issuer,
      audience: opts.config.audience,
    });
    if (access.subject !== identity.subject) throw new AdmetosError("subject_mismatch");

    const sessionToken = randomToken();
    const outcome = await signIn(
      opts.repo,
      {
        issuer: opts.config.issuer,
        subject: identity.subject,
        email: identity.email,
        emailVerified: identity.emailVerified,
        name: identity.name,
        sid: identity.sid ?? access.sid,
        org: access.org,
        expiresAt: now() + SESSION_TTL_SECONDS * 1000,
        tokenHash: await sha256Hex(sessionToken),
      },
      now()
    );
    if (!outcome.ok) throw new AdmetosError(outcome.reason);
    return {
      ok: true,
      returnTo: flow.returnTo,
      sessionToken,
      sessionId: outcome.sessionId,
      userId: outcome.userId,
      linked: outcome.linked,
    };
  } catch (e) {
    if (e instanceof AdmetosError) return { ok: false, reason: e.reason };
    throw e;
  }
}

/** The active session behind a session cookie, or null. */
export async function sessionFromCookie(
  repo: AdmetosRepo,
  cookie: string | undefined,
  now = Date.now()
): Promise<SessionRow | null> {
  if (!cookie || cookie.length < 32 || cookie.length > 128) return null;
  return activeSession(repo, await sha256Hex(cookie), now);
}

export type BackchannelResult = { status: 200; revoked: number } | { status: 400; reason: string };

/**
 * OIDC Back-Channel Logout 1.0: verify the logout token (signature, iss, aud,
 * typ, events claim, no nonce, at most five minutes old), refuse a replayed
 * `jti`, then end every matching session: by `sid`, else all of `sub`.
 */
export async function backchannelLogout(opts: {
  config: AdmetosConfig;
  jwks: JWTVerifyGetKey;
  repo: AdmetosRepo;
  logoutToken: string | null;
  now?: () => number;
}): Promise<BackchannelResult> {
  const now = opts.now ?? Date.now;
  if (!opts.logoutToken) return { status: 400, reason: "missing" };
  try {
    const target = await verifyLogoutToken(opts.logoutToken, {
      jwks: opts.jwks,
      issuer: opts.config.issuer,
      clientId: opts.config.clientId,
    });
    const fresh = await opts.repo.consumeJti(
      { issuer: opts.config.issuer, jti: target.jti, expiresAt: target.acceptableUntil },
      now()
    );
    if (!fresh) return { status: 400, reason: "replay" };
    const revoked = await revoke(opts.repo, { issuer: opts.config.issuer, sid: target.sid, sub: target.sub }, now());
    return { status: 200, revoked };
  } catch (e) {
    if (e instanceof AdmetosError) return { status: 400, reason: e.reason };
    throw e;
  }
}

/** Where sign-out continues: the issuer's end-session endpoint, else null. */
export function endSessionUrl(config: AdmetosConfig, discovery: Discovery | null): string | null {
  if (!discovery?.end_session_endpoint) return null;
  const url = new URL(discovery.end_session_endpoint);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("post_logout_redirect_uri", config.postLogoutRedirectUri);
  return url.toString();
}
