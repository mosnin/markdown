import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { SECURITY_HEADERS, buildCsp, connectSources } from "@/lib/security/csp";

/** The CSP Poggle sends and the static headers beside it. */

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(";").map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name!, values];
    }),
  );
}

const PROD = {
  NODE_ENV: "production",
  NEXT_PUBLIC_SUPABASE_URL: "https://db.poggle.example",
  NEXT_PUBLIC_SENTRY_DSN: "https://publickey@o123.ingest.us.sentry.io/456",
};

describe("content security policy", () => {
  it("allows scripts only by nonce, and no framing, plugins or foreign forms", () => {
    const d = directives(buildCsp("bm9uY2U=", PROD));
    expect(d.get("script-src")).toEqual(["'self'", "'nonce-bm9uY2U='", "'strict-dynamic'"]);
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("frame-src")).toEqual(["'none'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'self'"]);
    expect(d.get("form-action")).toEqual(["'self'"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.has("upgrade-insecure-requests")).toBe(true);
    expect(d.get("script-src")).not.toContain("'unsafe-inline'");
  });

  it("reaches the configured Supabase project (REST and Realtime) and Sentry's ingest host", () => {
    const connect = directives(buildCsp("n", PROD)).get("connect-src")!;
    expect(connect).toEqual(expect.arrayContaining([
      "'self'",
      "https://db.poggle.example",
      "wss://db.poggle.example",
      "https://o123.ingest.us.sentry.io",
      "https://*.ingest.us.sentry.io",
      "https://*.supabase.co",
      "wss://*.supabase.co",
    ]));
    // The DSN's public key is not a source.
    expect(connect.join(" ")).not.toContain("publickey");
  });

  it("ignores malformed URLs and keeps dev's eval only in development", () => {
    expect(connectSources({ NEXT_PUBLIC_SUPABASE_URL: "javascript:alert(1)", NEXT_PUBLIC_SENTRY_DSN: "not a url" })).not.toContain(
      "javascript:alert(1)",
    );
    const dev = directives(buildCsp("n", { NODE_ENV: "development" }));
    expect(dev.get("script-src")).toContain("'unsafe-eval'");
    expect(dev.has("upgrade-insecure-requests")).toBe(false);
  });
});

describe("static security headers", () => {
  const h = Object.fromEntries(SECURITY_HEADERS.map(({ key, value }) => [key, value]));
  it("sets HSTS, nosniff, a referrer policy and a frame refusal", () => {
    expect(h["Strict-Transport-Security"]).toMatch(/^max-age=\d{8,}; includeSubDomains; preload$/);
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["X-Frame-Options"]).toBe("DENY");
  });
  it("lets voice notes use the microphone on Poggle's own origin only", () => {
    expect(h["Permissions-Policy"]).toContain("microphone=(self)");
    expect(h["Permissions-Policy"]).toContain("camera=()");
  });
});

describe("the proxy is wired", () => {
  const ROOT = path.resolve(__dirname, "../../..");

  // Next only runs a proxy that sits beside the app directory. At the repo root
  // (with the app in src/app) it built cleanly and never ran, so no response
  // carried a CSP.
  it("sits beside src/app, not at the repo root", () => {
    expect(fs.existsSync(path.join(ROOT, "src/app"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "src/proxy.ts"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "proxy.ts"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "middleware.ts"))).toBe(false);
    const proxy = fs.readFileSync(path.join(ROOT, "src/proxy.ts"), "utf8");
    expect(proxy).toContain("buildCsp(nonce)");
    expect(proxy).toContain('requestHeaders.set("x-nonce", nonce)');
  });

  it("hands the nonce to the theme's inline pre-paint script", () => {
    const layout = fs.readFileSync(path.join(ROOT, "src/app/layout.tsx"), "utf8");
    expect(layout).toContain('get("x-nonce")');
    expect(layout).toMatch(/nonce=\{nonce\}/);
  });
});
