import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AgentsPage from "@/app/app/agents/page";

const { projects, sessions } = vi.hoisted(() => ({ projects: vi.fn(), sessions: vi.fn() }));
vi.mock("@/server/auth/require_authenticated_user", () => ({
  requireAuthenticatedUser: async () => ({ workspace: { id: "local" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/server/repositories/project_repository", () => ({ listProjects: projects }));
vi.mock("@/server/repositories/agent_session_repository", () => ({ listSessionsForProject: sessions }));
vi.mock("@/components/relay/topbar", () => ({ Topbar: () => null, Breadcrumb: () => null }));

const render = async () => renderToStaticMarkup(await AgentsPage());
beforeEach(() => {
  projects.mockReset().mockResolvedValue([{ id: "one" }, { id: "two" }]);
  sessions.mockReset().mockResolvedValue([]);
});

it("keeps project lookup failure distinct from an empty history", async () => {
  projects.mockRejectedValueOnce(Error("private detail"));
  const html = await render();
  expect(projects).toHaveBeenCalledWith({}, "local");
  expect(sessions).not.toHaveBeenCalled();
  expect(html).toContain("Retry session lookup");
  expect(html).not.toMatch(/No agent|private detail|poggle init/);
  const recovered = await render();
  expect(recovered).toContain("No sessions");
  expect(recovered).not.toContain("Retry session lookup");
});

it("retains visible rows and withholds totals when another project cannot be read", async () => {
  sessions.mockResolvedValueOnce([{
    id: "s1", title: "Original session", event_count: 1, status: "idle",
  }]).mockRejectedValueOnce(Error("private detail"));
  const html = await render();
  expect(html).toContain("Original session");
  expect(html).toContain("Session list incomplete");
  expect(html).toContain('href="/app/agents"');
  expect(html).not.toMatch(/working now|stopped without finishing|private detail/);
  expect(await render()).not.toContain("Session list incomplete");
});

it("offers a local inspection path without pretending to see the workstation queue", async () => {
  const html = await render();
  expect(html).toContain("Check a local queue");
  expect(html).toContain("poggle status --json");
  expect(html).not.toContain("Delivery verified");
});

it("counts an ended session with no outcome separately from known interruptions", async () => {
  sessions.mockResolvedValueOnce([{
    id: "s1", title: "Earlier", event_count: 1, status: "ended", end_reason: "unknown",
  }]);
  expect(await render()).toContain("1 outcome unknown");
});

it("makes the original source and review step discoverable before a retry", async () => {
  const html = await render();
  expect(html).toContain("Keep the original queue until the evidence matches.");
});
