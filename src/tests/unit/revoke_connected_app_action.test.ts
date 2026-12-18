import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * revokeConnectedAppAction takes the workspace id from the caller and runs on
 * the service-role client, which bypasses RLS. It must touch nothing, and
 * audit nothing, in a workspace where this user holds no consent.
 */

const USER_ID = "user-1";
const MY_WORKSPACE = "ws-mine";
const OTHER_WORKSPACE = "ws-theirs";

let consents: Array<{ id: string; user_id: string; client_id: string; workspace_id: string }> = [];
const writes: string[] = [];

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/server/auth/require_authenticated_user", () => ({
  requireAuthenticatedUser: vi.fn(async () => ({ user: { id: USER_ID }, workspace: { id: MY_WORKSPACE } })),
}));
vi.mock("@/server/services/oauth_token_service", () => ({
  revokeConsentTokens: vi.fn(async () => {
    writes.push("tokens");
  }),
}));
vi.mock("@/server/repositories/audit_event_repository", () => ({
  createAuditEvent: vi.fn(async (_db: unknown, event: { workspace_id: string }) => {
    writes.push(`audit:${event.workspace_id}`);
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let updating = false;
      const rows = () =>
        table === "oauth_consents"
          ? consents.filter((c) => Object.entries(filters).every(([k, v]) => (c as Record<string, unknown>)[k] === v))
          : [{ id: "client-row" }];
      const chain = {
        select: () => chain,
        update: () => {
          updating = true;
          return chain;
        },
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          return chain;
        },
        limit: () => chain,
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => void) => {
          if (updating) writes.push(`update:${table}:${rows().length}`);
          resolve({ data: null, error: null });
        },
      };
      return chain;
    },
  }),
}));

import { revokeConnectedAppAction } from "@/app/app/settings/oauth_actions";

beforeEach(() => {
  writes.length = 0;
  consents = [{ id: "consent-1", user_id: USER_ID, client_id: "client-a", workspace_id: MY_WORKSPACE }];
});

describe("revokeConnectedAppAction", () => {
  it("refuses a workspace where the user holds no consent, and writes nothing", async () => {
    const result = await revokeConnectedAppAction("client-a", OTHER_WORKSPACE);
    expect(result.ok).toBe(false);
    expect(writes).toEqual([]);
  });

  it("revokes and audits the user's own consent", async () => {
    const result = await revokeConnectedAppAction("client-a", MY_WORKSPACE);
    expect(result.ok).toBe(true);
    expect(writes).toEqual(["update:oauth_consents:1", "tokens", `audit:${MY_WORKSPACE}`]);
  });
});
