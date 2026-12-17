import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import RunPage from "@/app/app/evals/runs/[runId]/page";

const detail = vi.hoisted(() => vi.fn());
vi.mock("@/server/auth/require_authenticated_user", () => ({
  requireAuthenticatedUser: async () => ({ workspace: { id: "w" }, user: { id: "u" } }),
}));
vi.mock("@/server/services/eval_service", () => ({ getRunDetail: detail }));
vi.mock("@/server/domain/errors", () => ({ NotFoundError: class extends Error {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/components/relay/topbar", () => ({ Topbar: () => null, Breadcrumb: () => null }));

async function render(results: Array<"pass" | "fail" | "neutral">) {
  const passed = results.filter((r) => r === "pass").length;
  const failed = results.filter((r) => r === "fail").length;
  const unevaluable = results.length - passed - failed;
  detail.mockResolvedValueOnce({
    suite: { name: "Relay recovery", slug: "relay" },
    run: {
      verdict: failed ? "fail" : unevaluable || !passed ? "hold" : "pass",
      reasons: ["Check delivery after an interruption."],
      subject_urn: "relay:local:fixture",
      passed, failed, unevaluable,
      pass_rate: passed + failed ? passed / (passed + failed) : null,
      baseline_pass_rate: null, created_at: new Date().toISOString(),
    },
    results: results.map((result, index) => ({
      id: "row" + index, result, must: true,
      case_key: result === "pass" ? "Delivery " + index : "retry." + "a".repeat(100) + index,
      detail: result === "pass" ? "Received once" : "Session " + "b".repeat(96),
      output: null,
    })),
  });
  return renderToStaticMarkup(await RunPage({ params: Promise.resolve({ runId: "run" }) }));
}

describe("Verification evidence", () => {
  it("links to the first failure and first unchecked result in the original order", async () => {
    const html = await render(["pass", "neutral", "fail", "fail", "neutral"]);
    expect(html).toContain('href="#case-row2"');
    expect(html).toContain('href="#case-row1"');
    expect(html).not.toContain('href="#case-row3"');
    expect(html).not.toContain('href="#case-row4"');
    expect(html).toMatch(/id="case-row2"[^>]*tabindex="-1"/i);
    expect(html.indexOf('id="case-row1"')).toBeLessThan(html.indexOf('id="case-row2"'));
    expect(html).toContain("retry." + "a".repeat(100) + "2");
  });

  it("keeps an unchecked result distinct from a failure", async () => {
    const html = await render(["neutral"]);
    expect(html).toContain("First unchecked case");
    expect(html).not.toContain("First failed case");
  });

  it("omits dead links in passing and empty runs", async () => {
    expect(await render(["pass"])).not.toContain('href="#case-');
    const empty = await render([]);
    expect(empty).not.toContain('href="#case-');
    expect(empty).toContain("Open the suite");
  });
});
