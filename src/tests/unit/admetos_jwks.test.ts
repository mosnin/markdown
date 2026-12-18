import { exportJWK, generateKeyPair, type JWK } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";

import { JWKS_CACHE_MAX_AGE_MS, JWKS_COOLDOWN_MS, remoteJwks } from "@/lib/admetos/oidc";

/**
 * ADR 0028: a fetched key set is trusted for two minutes, and an unknown kid
 * refetches at once but at most every 30 seconds. A key Admetos stops
 * publishing must stop verifying here within that window, not after the
 * library's ten minute default.
 */

const KID = "key-1";

async function issuer() {
  const pub = (await exportJWK((await generateKeyPair("ES256")).publicKey)) as JWK;
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ keys: [{ ...pub, kid: KID, alg: "ES256", use: "sig" }] }), {
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

const header = (kid: string) => ({ alg: "ES256", kid });
const token = { payload: "", signature: "" } as never;

afterEach(() => vi.useRealTimers());

describe("remoteJwks", () => {
  it("follows the two minute rule", () => {
    expect(JWKS_CACHE_MAX_AGE_MS).toBe(120_000);
    expect(JWKS_COOLDOWN_MS).toBe(30_000);
  });

  it("fetches the set again once it is two minutes old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { fetchImpl, calls } = await issuer();
    const jwks = remoteJwks(`https://accounts.test/${crypto.randomUUID()}/jwks.json`, fetchImpl);
    await jwks(header(KID), token);
    expect(calls()).toBe(1);
    vi.advanceTimersByTime(60_000);
    await jwks(header(KID), token);
    expect(calls()).toBe(1);
    vi.advanceTimersByTime(61_000);
    await jwks(header(KID), token);
    expect(calls()).toBe(2);
  });

  it("refetches for an unknown kid at most every 30 seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { fetchImpl, calls } = await issuer();
    const jwks = remoteJwks(`https://accounts.test/${crypto.randomUUID()}/jwks.json`, fetchImpl);
    await jwks(header(KID), token);
    await expect(jwks(header("rotated"), token)).rejects.toThrow();
    expect(calls()).toBe(1);
    vi.advanceTimersByTime(31_000);
    await expect(jwks(header("rotated"), token)).rejects.toThrow();
    expect(calls()).toBe(2);
  });
});
