import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * GET /api/v1/relay/file_notes: auth, scope and workspace isolation.
 *
 * The index carries what agents said about a codebase, so the only projects a
 * caller can reach are the ones in its own workspace. Anything else is a 404,
 * indistinguishable from a project that does not exist.
 */

const { mockResolveRelayAuth, mockGetProjectBySlug, mockLoadFileNotes } = vi.hoisted(() => ({
  mockResolveRelayAuth: vi.fn(),
  mockGetProjectBySlug: vi.fn(),
  mockLoadFileNotes: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/server/auth/relay_auth", () => ({ resolveRelayAuth: mockResolveRelayAuth }));
vi.mock("@/server/repositories/project_repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/repositories/project_repository")>()),
  getProjectBySlug: mockGetProjectBySlug,
}));
vi.mock("@/server/services/file_notes_service", () => ({ loadFileNotes: mockLoadFileNotes }));

import { GET } from "@/app/api/v1/relay/file_notes/route";

const MY_WORKSPACE = "11111111-1111-1111-1111-111111111111";
const OTHER_WORKSPACE = "99999999-9999-9999-9999-999999999999";
const PROJECT = { id: "22222222-2222-2222-2222-222222222222", slug: "acme-api", workspace_id: MY_WORKSPACE };

function request(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/v1/relay/file_notes?${query}`, {
    headers: { authorization: "Bearer pgr_v1_test" },
  });
}

function auth(overrides: Record<string, unknown> = {}) {
  mockResolveRelayAuth.mockResolvedValue({
    source: "relay_key",
    workspaceId: MY_WORKSPACE,
    connectionId: "conn-1",
    tokenId: "tok-1",
    canRead: true,
    canWrite: true,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Projects are looked up per workspace, as the real repository does.
  mockGetProjectBySlug.mockImplementation(async (_client: unknown, workspaceId: string, slug: string) =>
    workspaceId === MY_WORKSPACE && slug === PROJECT.slug ? PROJECT : null
  );
  mockLoadFileNotes.mockResolvedValue([
    { path: "src/charges/create.ts", notes: [{ summary: "Charges are idempotent" }] },
  ]);
});

describe("GET /api/v1/relay/file_notes", () => {
  it("refuses a request with no valid token", async () => {
    mockResolveRelayAuth.mockResolvedValue(null);
    const res = await GET(request("project=acme-api"));
    expect(res.status).toBe(401);
    expect(mockLoadFileNotes).not.toHaveBeenCalled();
  });

  it("refuses a token without relay:read", async () => {
    auth({ canRead: false });
    const res = await GET(request("project=acme-api"));
    expect(res.status).toBe(401);
    expect((await res.json()).error_code).toBe("insufficient_scope");
    expect(mockLoadFileNotes).not.toHaveBeenCalled();
  });

  it("requires a project", async () => {
    auth();
    const res = await GET(request(""));
    expect(res.status).toBe(400);
  });

  it("answers 404 for another workspace's project, and reads nothing", async () => {
    auth({ workspaceId: OTHER_WORKSPACE });
    const res = await GET(request("project=acme-api"));
    expect(res.status).toBe(404);
    expect(mockGetProjectBySlug).toHaveBeenCalledWith(expect.anything(), OTHER_WORKSPACE, "acme-api");
    expect(mockLoadFileNotes).not.toHaveBeenCalled();
  });

  it("returns the project's index, leaving the asking session out", async () => {
    auth();
    const res = await GET(request("project=acme-api&session_id=sess-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.project).toEqual({ id: PROJECT.id, slug: "acme-api" });
    expect(body.data.paths).toEqual([
      { path: "src/charges/create.ts", notes: [{ summary: "Charges are idempotent" }] },
    ]);
    expect(mockLoadFileNotes).toHaveBeenCalledWith(expect.anything(), PROJECT.id, {
      excludeSessionId: "sess-1",
    });
  });
});
