import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { formatMcpCheck, runMcpCheck, runMcpEvals } from "../support/mcp-check";

// The MCPJam check against the real /api/mcp route and its real tool code. The database client is a chainable fake
// that finds nothing, the OAuth token lookup and the service layer behind the read tools answer from fixtures, and
// nothing leaves the process. Telemetry stays off: DO_NOT_TRACK / MCPJAM_TELEMETRY_DISABLED in CI.

const URL_ = "https://poggle.xyz/api/mcp";
const WS = "00000000-0000-0000-0000-00000000bbbb";
const USER = "00000000-0000-0000-0000-00000000aaaa";
const BOX = "00000000-0000-0000-0000-0000000000b1";
const BRANCH = "00000000-0000-0000-0000-0000000000c1";
const NOTE = "00000000-0000-0000-0000-0000000000a1";
const NO_ONE = "00000000-0000-0000-0000-00000000dddd";
const FULL = "cso_a_fullfullfull";
const READ = "cso_a_readreadread";
const GONE = "cso_a_gonegonegone";
const SNAPSHOT = fileURLToPath(new URL("../mcp-surface/poggle.json", import.meta.url));

const grants: Record<string, { scope: string[]; role: string | null }> = {
  [FULL]: { scope: ["context:read", "context:search", "context:bundles", "context:propose", "context:generate", "context:branch", "relay:read", "relay:write", "evals:read", "evals:write"], role: "member" },
  [READ]: { scope: ["context:read"], role: "member" },
  [GONE]: { scope: ["context:read"], role: null },
};

vi.mock("@/server/services/oauth_token_service", () => ({
  parseBearerAccessToken: (header: string | null | undefined) => {
    const token = header?.match(/^Bearer (cso_a_\S+)$/)?.[1];
    return token ? { prefix: token, hash: token, full: token } : null;
  },
  resolveAccessToken: async (_db: unknown, parsed: { full: string }) => {
    const grant = grants[parsed.full];
    return grant ? { userId: grant.role ? USER : NO_ONE, workspaceId: WS, clientId: "client_check", scope: grant.scope } : null;
  },
}));
vi.mock("@/server/repositories/workspace_membership_repository", () => ({
  getWorkspaceRole: async (_db: unknown, _workspaceId: string, userId: string) => (userId === USER ? "member" : null),
}));
vi.mock("@/server/services/audit_service", () => ({ auditMcp: async () => {} }));
vi.mock("@/server/repositories/audit_event_repository", () => ({ createAuditEvent: async () => {} }));
vi.mock("@/lib/api/rate_limit", () => ({ apiWriteLimit: async () => ({ allowed: true }) }));
vi.mock("@/server/repositories/box_repository", () => ({
  listBoxesByWorkspace: async () => [{ id: BOX, name: "Check box", slug: "check-box", description: "", created_at: "2026-01-01", updated_at: "2026-01-01", workspace_id: WS }],
  getBoxById: async () => ({ id: BOX, name: "Check box", slug: "check-box", workspace_id: WS }),
}));
vi.mock("@/server/services/overview_service", () => ({ getBoxOverview: async () => ({ folders: [], notes: [], links: [] }) }));
vi.mock("@/server/repositories/note_repository", () => ({
  getNoteById: async () => ({ id: NOTE, box_id: BOX, title: "Check note", content: "Hello" }),
}));
vi.mock("@/server/services/workspace_search_service", () => ({ searchWorkspace: async () => [] }));
vi.mock("@/server/services/embedding_service", () => ({ semanticSearch: async () => [] }));
vi.mock("@/server/repositories/project_repository", () => ({
  getProjectBySlug: async () => ({ id: "proj_check", slug: "check" }),
  toProjectSlug: (value: string) => value,
}));
vi.mock("@/server/repositories/agent_session_repository", () => ({ listSessionsForProject: async () => [] }));
vi.mock("@/server/services/transcript_service", () => ({
  searchTranscripts: async () => [],
  readTranscriptWindow: async () => ({ turns: [] }),
}));
vi.mock("@/server/services/coordination_service", () => ({
  listActiveAgents: async () => [],
  checkIn: async () => ({}),
  postNotice: async () => ({ id: "n1", created_at: "2026-01-01" }),
  answerNotice: async () => {},
}));
vi.mock("@/server/services/session_ingest_service", () => ({ ingestEvents: async () => ({}), openOrResumeSession: async () => ({ session: { id: "s1" } }) }));
vi.mock("@/server/services/handoff_brief_service", () => ({ createBriefForProject: async () => ({}) }));
vi.mock("@/server/services/branch_service", () => ({
  listDraftBranches: async () => [],
  getDraftBranch: async () => ({ id: BRANCH, workspace_id: WS, authored_by_client_id: null, authored_by_connection_id: null }),
}));
vi.mock("@/server/services/branch_diff_service", () => ({
  getBranchDiff: async () => ({ branchId: BRANCH, branchName: "check", headCount: 0, totalBytesAdded: 0, totalBytesRemoved: 0, rows: [], pendingOps: [] }),
}));
vi.mock("@/server/services/context_bundle_service", () => ({ assembleContextBundle: async () => ({ notes: [] }) }));
vi.mock("@/server/repositories/note_link_repository", () => ({ listLinksFromNote: async () => [], listLinksToNote: async () => [] }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    // Every query ends in an empty result; `from(...).select().eq()...` can be chained and awaited.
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

async function handler(): Promise<typeof fetch> {
  const route = await import("@/app/api/mcp/route");
  return async (input, init) => {
    const request = new Request(input, init);
    return request.method === "GET" ? route.GET() : route.POST(request as never);
  };
}

async function call(fetcher: typeof fetch, token: string, name: string, args: Record<string, unknown>) {
  const res = await fetcher(URL_, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return (await res.json()) as { result?: unknown; error?: { code: number; message: string } };
}

describe("Poggle MCP check", { timeout: 120_000 }, () => {
  it("passes the MCPJam check against /api/mcp", async () => {
    const report = await runMcpCheck({
      name: "poggle",
      target: { url: URL_, fetch: await handler(), token: FULL },
      readTools: [
        "list_boxes", "get_box_overview", "list_folder_contents", "get_note", "get_linked_notes", "search_workspace",
        "semantic_search", "get_context_bundle", "get_branch_diff", "list_branches", "list_agent_sessions",
        "search_agent_history", "read_transcript_window", "list_active_agents", "list_eval_suites",
      ],
      fixtures: {
        get_box_overview: { box_id: BOX },
        list_folder_contents: { box_id: BOX, folder_id: null },
        get_note: { note_id: NOTE },
        get_linked_notes: { note_id: NOTE },
        search_workspace: { query: "check" },
        semantic_search: { query: "check" },
        get_context_bundle: { note_id: NOTE },
        get_branch_diff: { branch_id: BRANCH },
        list_agent_sessions: { project: "check" },
        search_agent_history: { project: "check", query: "check" },
        read_transcript_window: { session_id: "s1" },
        list_active_agents: { project: "check" },
      },
      snapshot: { path: SNAPSHOT },
      auth: { forbidden: { token: GONE, why: "a token whose user has left the workspace", status: 403 } },
    });
    expect(report.failures, formatMcpCheck(report)).toEqual([]);
  });

  it("answers ping with an empty result (regression: it was Method not found)", async () => {
    const res = await (await handler())(URL_, { method: "POST", headers: { authorization: `Bearer ${READ}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }) });
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });

  it("refuses a write from a token that may only read", async () => {
    const fetcher = await handler();
    const refused = await call(fetcher, READ, "create_write_proposal", { box_id: BOX, title: "x", content: "y" });
    expect(refused.error?.message).toMatch(/scope/i);
    const listed = await fetcher(URL_, { method: "POST", headers: { authorization: `Bearer ${READ}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const names = ((await listed.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).toContain("list_boxes");
    expect(names).not.toContain("create_write_proposal");
  });

  it("model evals pick the tool a person means (only with MCP_EVALS=1)", async () => {
    const out = await runMcpEvals({
      target: { url: URL_, fetch: await handler(), token: FULL },
      cases: [
        { id: "boxes", prompt: "What boxes are in my workspace?", expectTool: "list_boxes" },
        { id: "search", prompt: "Search my notes for onboarding", expectTool: "search_workspace" },
      ],
    });
    if (out) for (const r of out) expect(r.accuracy, r.id).toBeGreaterThanOrEqual(0.66);
  });
});
