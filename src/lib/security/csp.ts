/**
 * Poggle's Content Security Policy and the static security headers, in one
 * pure module so the proxy, next.config and the tests share one answer.
 *
 * The policy is per request (a fresh nonce), built in proxy.ts and sent on the
 * request (so Next.js stamps the nonce on its scripts) and on the response.
 *
 * What the browser talks to, and why each source is here:
 *   - 'self': the app, its API routes (including /api/inngest, which only
 *     Inngest's servers call, and the Admetos sign-in routes) and its assets.
 *   - Supabase: REST, Storage and the Realtime WebSocket, from
 *     NEXT_PUBLIC_SUPABASE_URL, plus *.supabase.co for projects on the default
 *     domain.
 *   - Sentry: the ingest host of NEXT_PUBLIC_SENTRY_DSN, plus Sentry's regional
 *     ingest domains (a DSN's host is o<n>.ingest.<region>.sentry.io, which
 *     *.ingest.sentry.io alone does not match).
 * Inngest is server to server and needs nothing in the browser policy.
 * Sign in with Admetos leaves by top-level navigation (a link, then
 * redirects), which no fetch directive governs.
 */

type Env = Record<string, string | undefined>;

const SENTRY_INGEST = ["https://*.ingest.sentry.io", "https://*.ingest.us.sentry.io", "https://*.ingest.de.sentry.io"];

function origin(url: string | undefined): URL | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/** connect-src sources beyond 'self'. */
export function connectSources(env: Env = process.env): string[] {
  const out = new Set<string>(["https://*.supabase.co", "wss://*.supabase.co", ...SENTRY_INGEST]);
  const supabase = origin(env.NEXT_PUBLIC_SUPABASE_URL);
  if (supabase) {
    out.add(supabase.origin);
    out.add(`${supabase.protocol === "https:" ? "wss:" : "ws:"}//${supabase.host}`);
  }
  // A DSN is https://<public key>@<host>/<project>; only the host is a source.
  const sentry = origin(env.NEXT_PUBLIC_SENTRY_DSN);
  if (sentry) out.add(`${sentry.protocol}//${sentry.host}`);
  return [...out];
}

export function buildCsp(nonce: string, env: Env = process.env): string {
  const isDev = env.NODE_ENV === "development";
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // Tailwind v4 and next-themes write inline styles at runtime.
    "style-src 'self' 'unsafe-inline'",
    // Markdown may embed data: images; anything remote must be https.
    "img-src 'self' data: blob: https:",
    "font-src 'self'",
    `connect-src 'self' ${connectSources(env).join(" ")}`,
    // The local-embedding worker is a same-origin module.
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  if (!isDev) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

/** Headers every response carries, CSP aside (it needs the per-request nonce). */
export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Legacy twin of frame-ancestors 'none' for browsers without CSP level 2.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];
