import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  TARGET_KINDS,
  isIrreversible,
  targetArguments,
  toolAnnotations,
  toolDeclaration,
} from "@/lib/admetos/tool_policy";
import * as kit from "../support/admetos-conformance/index.js";

// The manifest's mcp.tools against the tools /api/mcp really serves. Under
// ADR 0025 and 0026 the gateway trusts only the manifest and treats a tool it
// does not name as destructive and irreversible, so an undeclared tool sends
// every call through approval. The catalog comes from tools/list on the real
// route, never from a list retyped here. Adapted from Operate's
// tests/admetos-tool-policy.test.ts.

const ROOT = process.cwd();
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public/.well-known/admetos-app.json"), "utf8")) as {
  mcp: { tools: ReturnType<typeof toolDeclaration>[] };
};
const WS = "00000000-0000-0000-0000-00000000bbbb";
const USER = "00000000-0000-0000-0000-00000000aaaa";
const EVERY_SCOPE = [
  "context:read", "context:search", "context:bundles", "context:propose", "context:generate", "context:branch",
  "relay:read", "relay:write", "evals:read", "evals:write",
];

vi.mock("@/server/services/oauth_token_service", () => ({
  parseBearerAccessToken: (header: string | null | undefined) => {
    const token = header?.match(/^Bearer (cso_a_\S+)$/)?.[1];
    return token ? { prefix: token, hash: token, full: token } : null;
  },
  resolveAccessToken: async () => ({ userId: USER, workspaceId: WS, clientId: "client_policy", scope: EVERY_SCOPE }),
}));
vi.mock("@/server/repositories/workspace_membership_repository", () => ({
  getWorkspaceRole: async () => "member",
}));
vi.mock("@/server/services/audit_service", () => ({ auditMcp: async () => {} }));
vi.mock("@/lib/api/rate_limit", () => ({ apiWriteLimit: async () => ({ allowed: true }) }));
const runLookups: string[] = [];
vi.mock("@/server/services/eval_service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRunDetail: async (_admin: unknown, _actor: unknown, runId: string) => {
    runLookups.push(runId);
    throw new (await import("@/server/domain/errors")).NotFoundError("Run", runId);
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const result = { data: [], error: null, count: 0 };
    const chain: unknown = new Proxy(() => chain, {
      get: (_t, prop) => {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve(result);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => chain;
      },
    });
    return chain;
  },
}));

const route = await import("@/app/api/mcp/route");

type ListedTool = {
  name: string;
  inputSchema?: { properties?: Record<string, unknown> };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
};

async function rpc(method: string, params?: unknown): Promise<{ result?: Record<string, unknown>; error?: { code: number; message: string } }> {
  const res = await route.POST(
    new Request("https://poggle.xyz/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer cso_a_policypolicy", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
    }) as never,
  );
  return (await res.json()) as never;
}

const catalog = ((await rpc("tools/list")).result as { tools: ListedTool[] }).tools;
const declared = manifest.mcp.tools.map((d) => d.name);

describe("the manifest declares every MCP tool", () => {
  it("names each tool the endpoint lists, and nothing else", () => {
    expect([...declared].sort()).toEqual(catalog.map((t) => t.name).sort());
    expect(new Set(declared).size).toBe(declared.length);
  });

  it("tells a caller what it told the gateway", () => {
    for (const tool of catalog) {
      const d = toolDeclaration(tool.name);
      expect({ name: tool.name, ...tool.annotations }).toEqual({
        name: tool.name,
        readOnlyHint: d.effect === "read",
        openWorldHint: d.effect === "external",
        destructiveHint: d.effect !== "read" && isIrreversible(d),
      });
      expect(toolAnnotations(tool.name)).toEqual(tool.annotations);
    }
  });

  it("declares a read for exactly the tools that write nothing", () => {
    const source = fs.readFileSync(path.join(ROOT, "src/app/api/mcp/route.ts"), "utf8");
    for (const tool of catalog) {
      const at = source.indexOf(`name: "${tool.name}",`);
      const writes = /writes: (true|false)/.exec(source.slice(at))?.[1];
      expect([tool.name, toolDeclaration(tool.name).effect === "read"]).toEqual([tool.name, writes === "false"]);
    }
  });

  it("takes nothing back automatically that cannot be, and only through a call that changes something", () => {
    for (const d of manifest.mcp.tools) {
      if (d.effect === "read") expect([d.name, d.compensation]).toEqual([d.name, undefined]);
      if (typeof d.compensation === "object") expect(toolDeclaration(d.compensation.tool).effect).not.toBe("read");
      if (d.observe) expect([d.name, toolDeclaration(d.observe.tool).effect]).toEqual([d.name, "read"]);
    }
    // The gate's run is a recorded act and goes out on the bus: it is never undone.
    expect(toolDeclaration("verify")).toMatchObject({ effect: "write", irreversible: true, compensation: "none" });
  });

  it("treats a tool it does not name as the gateway does", () => {
    expect(toolDeclaration("not_a_tool")).toMatchObject({ effect: "destructive", irreversible: true });
  });
});

describe("what a call is declared to touch", () => {
  it("names the kind of record every target argument holds", () => {
    const targets = manifest.mcp.tools.flatMap((d) => (d.target ? [d.target.argument] : []));
    expect(targets.length).toBeGreaterThan(0);
    for (const argument of new Set(targets)) expect([argument, TARGET_KINDS[argument] !== undefined]).toEqual([argument, true]);
  });

  it("reads a target's URN back to the id, and nothing else", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(targetArguments("get_verification", { run_id: `urn:admetos:poggle:verification:${id}` })).toEqual({ run_id: id });
    expect(targetArguments("get_note", { note_id: `urn:admetos:poggle:note:${id}` })).toEqual({ note_id: id });
    expect(targetArguments("get_verification", { run_id: id })).toBeNull();
    expect(targetArguments("get_verification", { run_id: `urn:admetos:poggle:note:${id}` })).toBeNull();
    expect(targetArguments("get_verification", { run_id: `urn:admetos:operate:verification:${id}` })).toBeNull();
    expect(targetArguments("list_boxes", { run_id: `urn:admetos:poggle:verification:${id}` })).toBeNull();
  });

  it("hands the tool the id when a caller names its target by URN", async () => {
    const id = "22222222-2222-4222-8222-222222222222";
    runLookups.length = 0;
    const answer = await rpc("tools/call", { name: "get_verification", arguments: { run_id: `urn:admetos:poggle:verification:${id}` } });
    expect(answer.error?.code).toBe(-32004);
    expect(runLookups).toEqual([id]);
  });
});

describe("the Admetos conformance kit", () => {
  it("is the build its header names", () => {
    const text = fs.readFileSync(path.join(ROOT, "src/tests/support/admetos-conformance/index.js"), "utf8");
    const header = text.match(/^(?:\/\/.*\n)+/)![0];
    expect(header).toMatch(/commit: [0-9a-f]{40}/);
    const hash = /content-sha256: ([0-9a-f]{64})/.exec(header)?.[1];
    const body = text.slice(text.indexOf("\n", text.indexOf("content-sha256:")) + 1);
    expect(createHash("sha256").update(body).digest("hex")).toBe(hash);
  });

  it("passes the manifest and policy rules", async () => {
    const { results } = await kit.runConformance({ manifest, mcpTools: async () => catalog });
    const rules = [
      "manifest.valid",
      "policy.tools-declared",
      "policy.irreversible-declared",
      "policy.environment-declared",
      "policy.declarations-match-tools",
    ];
    const ran = results.filter((r) => rules.includes(r.id));
    expect(ran.map((r) => r.id).sort()).toEqual([...rules].sort());
    expect(kit.formatResults(ran)).toBe(rules.map((id) => `ok   ${id}`).join("\n"));
  });
});
