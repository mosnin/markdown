import { type NextRequest, NextResponse } from "next/server";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import { refreshSession } from "@/lib/supabase/proxy";
import { buildCsp } from "@/lib/security/csp";

// ─── Nonce-based Content Security Policy ─────────────────────────────────────
//
// Next.js 16 reads the nonce from the Content-Security-Policy REQUEST header
// (set below via requestHeaders) and automatically injects it into all
// framework-generated script tags, enabling strict nonce-based CSP on every
// dynamically-rendered page.
//
// Pages MUST be dynamically rendered for nonces to work: static pages are
// built at build time when no request exists, so no nonce can be injected.
// Marketing pages guarantee this via `await connection()` in their component.
//
// The policy itself, and why each source is in it, lives in
// src/lib/security/csp.ts.

/**
 * Next.js 16 proxy — nonce-based CSP + Supabase session refresh.
 *
 * Renamed from middleware.ts (middleware is deprecated in Next.js 16).
 * Runs on every non-static request. For each request it:
 * 1. Generates a cryptographically random nonce for Content Security Policy.
 * 2. Sets the nonce as the `x-nonce` request header so Next.js can extract it.
 * 3. Sets the CSP in the request headers so Next.js applies the nonce to scripts.
 * 4. Delegates to `refreshSession` for Supabase auth cookie refresh.
 * 5. Sets the CSP response header so browsers enforce the policy.
 *
 * Authorization is NOT enforced here — it lives in server components via
 * `requireAuthenticatedUser()`.
 */
export default async function proxy(
  request: NextRequest,
): Promise<NextResponse> {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce);

  // Thread the nonce + CSP into the request headers so Next.js can
  // extract the nonce and apply it to all framework-injected scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  // Refresh Supabase auth cookies, forwarding the augmented headers.
  // With Sign in with Admetos on, Supabase Auth sessions are never refreshed:
  // its cookies are ignored everywhere and its tokens refused by the database.
  const response = isAdmetosEnabled()
    ? NextResponse.next({ request: { headers: requestHeaders } })
    : await refreshSession(request, requestHeaders);

  // Set CSP on the outgoing response so browsers enforce the policy.
  response.headers.set("Content-Security-Policy", csp);

  return response;
}

export const config = {
  matcher: [
    /*
     * Run on all paths except:
     * - _next/static  (Next.js static assets)
     * - _next/image   (image optimisation)
     * - favicon.ico
     * - common static asset extensions
     *
     * Also skip prefetch requests — they don't need the CSP header.
     */
    {
      source:
        "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
