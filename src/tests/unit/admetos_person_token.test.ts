import fs from "node:fs";
import path from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

import { AgentTokenRefusal } from "@/lib/admetos/agent_token";
import {
  admetosScopeForTool,
  admetosTokenKind,
  admitPersonToken,
  personScopesFor,
  verifyPersonToken,
  type AccountForSubject,
  type RoleInWorkspace,
} from "@/lib/admetos/person_token";

/**
 * A person's Admetos access token on /api/mcp, offline against a fake ES256
 * issuer: what verifies, what is refused and why, and that the person acts in
 * the org's workspace with exactly the role they hold there.
 */

const ISSUER = "https://accounts.admetos.test";
const AUDIENCE = "urn:admetos:app:poggle";
const ROOT = path.resolve(__dirname, "../../..");
const WS = "55555555-5555-4555-8555-555555555555";
const OTHER_WS = "66666666-6666-4666-8666-666666666666";

let privateKey: CryptoKey;
let jwks: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" }] });
});

async function personToken(
  over: Record<string, unknown> = {},
  opts: { ttl?: number; aud?: string | string[]; typ?: string; key?: CryptoKey; iss?: string; expired?: boolean } = {},
) {
  const now = Math.floor(Date.now() / 1000) - (opts.expired ? 900 : 0);
  return new SignJWT({
    client_id: "mcp-gateway-client",
    app: "poggle",
    org: { id: "org_1", slug: "acme", name: "Acme", role: "member" },
    scope: "openid context:read context:write",
    jti: "jti-person-0001",
    ...over,
  })
    .setProtectedHeader({ alg: "ES256", typ: opts.typ ?? "at+jwt", kid: "k1" })
    .setSubject((over.sub as string) ?? "usr_ada")
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? [AUDIENCE, `${ISSUER}/oauth2/userinfo`])
    .setIssuedAt(now)
    .setExpirationTime(now + (opts.ttl ?? 300))
    .sign(opts.key ?? privateKey);
}

const refused = async (p: Promise<unknown>, status: number, code: string) => {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof AgentTokenRefusal && e.status === status && e.code === code);
};

describe("person tokens: verification", () => {
  it("accepts Poggle's audience alongside userinfo and reads the person and org", async () => {
    const ok = await verifyPersonToken(await personToken(), { jwks, issuer: ISSUER });
    expect(ok).toMatchObject({ subject: "usr_ada", orgId: "org_1", orgRole: "member", clientId: "mcp-gateway-client" });
    expect(ok.scopes).toEqual(["context:read", "context:write"]);
  });

  it("refuses everything that is not a person's five-minute token for Poggle", async () => {
    const v = (t: string) => verifyPersonToken(t, { jwks, issuer: ISSUER });
    const other = (await generateKeyPair("ES256")).privateKey;
    await refused(v(await personToken({}, { key: other })), 401, "invalid_token");
    await refused(v(await personToken({}, { iss: "https://evil.test" })), 401, "invalid_token");
    await refused(v(await personToken({}, { aud: "urn:admetos:app:operate" })), 401, "invalid_token");
    await refused(v(await personToken({}, { aud: [AUDIENCE, "urn:admetos:mcp"] })), 401, "invalid_token");
    await refused(v(await personToken({}, { typ: "JWT" })), 401, "invalid_token");
    await refused(v(await personToken({}, { ttl: 3600 })), 401, "invalid_token");
    await refused(v(await personToken({}, { expired: true })), 401, "invalid_token");
    // A machine token, an app role, an agent token, a delegated token.
    await refused(v(await personToken({ sub: "mcp-gateway-client" })), 401, "invalid_token");
    await refused(v(await personToken({ org: { id: "org_1", role: "app" } })), 401, "invalid_token");
    await refused(v(await personToken({ sub: "agent:agt_research01", org: { id: "org_1", role: "agent" } })), 401, "invalid_token");
    await refused(v(await personToken({ act: { sub: "agt_research01" } })), 401, "invalid_token");
    await refused(v(await personToken({ org: undefined })), 401, "invalid_token");
    await refused(v(await personToken({ scope: "openid events:publish" })), 403, "insufficient_scope");
  });

  it("is told apart from an agent token before verification only to pick the verifier", async () => {
    expect(admetosTokenKind(await personToken())).toBe("person");
    expect(admetosTokenKind(await personToken({ sub: "agent:agt_x", org: { id: "o", role: "agent" } }))).toBe("agent");
    expect(admetosTokenKind("eyJ.not.ajwt")).toBe("person");
  });
});

describe("person tokens: acting as the member", () => {
  const accountForSubject: AccountForSubject = async (_iss, sub) =>
    sub === "usr_ada" ? { userId: "user-ada", suspended: false } : sub === "usr_banned" ? { userId: "user-b", suspended: true } : null;
  const workspacesForOrg = async (orgId: string) =>
    orgId === "org_1"
      ? [
          { workspaceId: WS, ownerId: "user-owner" },
          { workspaceId: OTHER_WS, ownerId: "user-other-admin" },
        ]
      : [];
  const roles = (r: Record<string, "owner" | "admin" | "member" | "viewer">): RoleInWorkspace =>
    async (ws, user) => (user === "user-ada" ? (r[ws] ?? null) : null);

  it("uses the one org workspace they belong to, with their role there and its scopes", async () => {
    const ctx = await admitPersonToken(await personToken(), {
      jwks,
      issuer: ISSUER,
      accountForSubject,
      workspacesForOrg,
      roleInWorkspace: roles({ [WS]: "member" }),
    });
    expect(ctx).toMatchObject({ userId: "user-ada", workspaceId: WS, role: "member", clientId: "admetos:mcp-gateway-client" });
    expect(ctx.scope).toEqual(
      expect.arrayContaining(["context:read", "context:search", "context:propose", "context:generate", "context:branch", "relay:write"]),
    );
  });

  it("gives a viewer read scopes only, and a read-only token no write scopes", async () => {
    const viewer = await admitPersonToken(await personToken(), {
      jwks,
      issuer: ISSUER,
      accountForSubject,
      workspacesForOrg,
      roleInWorkspace: roles({ [WS]: "viewer" }),
    });
    expect(viewer.role).toBe("viewer");
    expect(viewer.scope).toEqual(expect.arrayContaining(["context:read", "relay:read"]));
    for (const s of ["context:propose", "context:generate", "context:branch", "relay:write"]) expect(viewer.scope).not.toContain(s);
    expect(personScopesFor(["context:read"], "owner")).not.toContain("context:propose");
  });

  it("refuses an unlinked or suspended person, and one with no or two workspaces in the org", async () => {
    const base = { jwks, issuer: ISSUER, accountForSubject, workspacesForOrg };
    await refused(admitPersonToken(await personToken({ sub: "usr_stranger" }), { ...base, roleInWorkspace: roles({ [WS]: "member" }) }), 403, "not_linked");
    await refused(admitPersonToken(await personToken({ sub: "usr_banned" }), { ...base, roleInWorkspace: roles({ [WS]: "member" }) }), 403, "account_suspended");
    await refused(admitPersonToken(await personToken(), { ...base, roleInWorkspace: roles({}) }), 403, "no_workspace");
    await refused(
      admitPersonToken(await personToken({ org: { id: "org_9", slug: "x", name: "X", role: "owner" } }), {
        ...base,
        roleInWorkspace: roles({ [WS]: "member" }),
      }),
      403,
      "no_workspace",
    );
    await refused(
      admitPersonToken(await personToken(), { ...base, roleInWorkspace: roles({ [WS]: "member", [OTHER_WS]: "viewer" }) }),
      403,
      "ambiguous_workspace",
    );
    await refused(
      admitPersonToken(await personToken(), {
        ...base,
        accountForSubject: async () => {
          throw new Error("db down");
        },
        roleInWorkspace: roles({ [WS]: "member" }),
      }),
      503,
      "temporarily_unavailable",
    );
  });
  it("refuses a token issued before a newer membership change, and never moves the mark", async () => {
    const marks = new Map<string, number>([[`${ISSUER}|org_1|usr_ada`, 5]]);
    const membershipMark = async (iss: string, org: string, sub: string) => marks.get(`${iss}|${org}|${sub}`);
    const base = { jwks, issuer: ISSUER, accountForSubject, workspacesForOrg, roleInWorkspace: roles({ [WS]: "member" }), membershipMark };
    const org = (membershipVersion?: unknown) => ({ org: { id: "org_1", slug: "acme", name: "Acme", role: "member", membershipVersion } });
    await refused(admitPersonToken(await personToken(org(4)), base), 403, "stale_membership");
    await refused(admitPersonToken(await personToken(org()), base), 403, "stale_membership");
    await expect(admitPersonToken(await personToken(org(5)), base)).resolves.toMatchObject({ userId: "user-ada", workspaceId: WS });
    await expect(admitPersonToken(await personToken(org(6)), base)).resolves.toMatchObject({ userId: "user-ada" });
    expect(marks.get(`${ISSUER}|org_1|usr_ada`)).toBe(5);
    // With no mark yet, an unstamped token is fine.
    marks.clear();
    await expect(admitPersonToken(await personToken(org()), base)).resolves.toMatchObject({ userId: "user-ada" });
  });
});

describe("MCP tools and the manifest", () => {
  it("tags write tools with context:write for the gateway", () => {
    expect(admetosScopeForTool(["context:read"])).toBe("context:read");
    expect(admetosScopeForTool(["relay:read"])).toBe("context:read");
    expect(admetosScopeForTool(["context:propose"])).toBe("context:write");
    expect(admetosScopeForTool(["context:branch", "context:read"])).toBe("context:write");
    const route = fs.readFileSync(path.join(ROOT, "src/app/api/mcp/route.ts"), "utf8");
    expect(route).toContain('"com.admetos/scopes"');
    expect(route).toContain("resolveAdmetosBearer");
  });

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public/.well-known/admetos-app.json"), "utf8"));
  const CONTRACTS = path.resolve(ROOT, "../Admetos/platform/packages/contracts/src/manifest.ts");

  it("declares the MCP endpoint people's tokens reach and the scopes they carry", () => {
    expect(manifest.mcp.url).toBe("https://poggle.xyz/api/mcp");
    for (const s of ["context:read", "context:write"]) expect(manifest.auth.scopes).toContain(s);
  });

  it.skipIf(!fs.existsSync(CONTRACTS))("parses with the Admetos contract and has no problems", async () => {
    const contract = await import(/* @vite-ignore */ CONTRACTS);
    const parsed = contract.AppManifest.safeParse(manifest);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(contract.manifestProblems(parsed.data)).toEqual([]);
  });
});
