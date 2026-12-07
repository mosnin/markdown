import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

import { SECURITY_HEADERS } from "./src/lib/security/csp";

// ─── Security headers ────────────────────────────────────────────────────────
//
// The Content-Security-Policy needs a per-request nonce, so proxy.ts sets it.
// Everything else is static and comes from the same module.

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        // Apply security headers to all routes.
        source: "/(.*)",
        headers: [...SECURITY_HEADERS],
      },
      // ── Stable API / discovery endpoints ───────────────────────────────
      {
        source: "/.well-known/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=3600, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/api/v1/system_guide",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=3600, stale-while-revalidate=86400",
          },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  // Suppress Sentry source-map upload logs in CI — they are noisy and
  // not actionable. Upload will still run when SENTRY_AUTH_TOKEN is set.
  silent: true,
});
