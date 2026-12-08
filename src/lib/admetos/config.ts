/**
 * Sign in with Admetos: configuration.
 *
 * On only when ADMETOS_ISSUER, ADMETOS_CLIENT_ID and ADMETOS_CLIENT_SECRET are
 * all set. On means Admetos is the ONLY human sign-in: the Supabase Auth flows
 * refuse, Supabase session cookies are ignored, and the database refuses
 * tokens Supabase Auth issued (supabase/migrations/20261207000001). Off means
 * nothing changes.
 *
 * Pure: reads an env source (process.env by default), so the proxy, routes and
 * tests share one answer.
 */

/** This app's id in its manifest (`public/.well-known/admetos-app.json`). */
export const ADMETOS_APP_ID = "poggle";

/** `email` puts `email` + `email_verified` in the ID token; `org:read` the org. */
export const ADMETOS_SIGN_IN_SCOPES = ["openid", "profile", "email", "org:read"];

export const ADMETOS_ROUTE_BASE = "/api/auth/admetos";
export const ADMETOS_LOGIN_PATH = `${ADMETOS_ROUTE_BASE}/login`;
export const ADMETOS_CALLBACK_PATH = `${ADMETOS_ROUTE_BASE}/callback`;
export const ADMETOS_LOGOUT_PATH = `${ADMETOS_ROUTE_BASE}/logout`;
export const ADMETOS_BACKCHANNEL_PATH = `${ADMETOS_ROUTE_BASE}/backchannel-logout`;
export const ADMETOS_TOKEN_PATH = `${ADMETOS_ROUTE_BASE}/token`;

/** Where a fresh sign-in lands, as with the Supabase flow. */
export const DEFAULT_RETURN_TO = "/welcome";

export type AdmetosConfig = {
  /** No trailing slash; must equal the discovery document's `issuer`. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** RFC 8707 resource: the audience of this app's access tokens. */
  audience: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
};

type EnvSource = Record<string, string | undefined>;

export function appAudience(appId: string): string {
  return `urn:admetos:app:${appId}`;
}

export function appOrigin(source: EnvSource = process.env): string {
  return (source.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

export function admetosConfig(source: EnvSource = process.env): AdmetosConfig | null {
  const issuer = source.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  const clientId = source.ADMETOS_CLIENT_ID?.trim();
  const clientSecret = source.ADMETOS_CLIENT_SECRET?.trim();
  if (!issuer || !clientId || !clientSecret) return null;
  const origin = appOrigin(source);
  return {
    issuer,
    clientId,
    clientSecret,
    audience: appAudience(ADMETOS_APP_ID),
    redirectUri: `${origin}${ADMETOS_CALLBACK_PATH}`,
    postLogoutRedirectUri: `${origin}/`,
  };
}

export function isAdmetosEnabled(source: EnvSource = process.env): boolean {
  return admetosConfig(source) !== null;
}
