import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ChecksPage from "@/app/app/checks/page";
import CheckPage from "@/app/app/checks/[checkId]/page";
import DriftPage from "@/app/app/drift/page";
import EvalsPage from "@/app/app/evals/page";

const reads = vi.hoisted(() => ({
  user: vi.fn(),
  checks: vi.fn(),
  detail: vi.fn(),
  drift: vi.fn(),
  suites: vi.fn(),
  runs: vi.fn(),
}));

vi.mock("@/server/auth/require_authenticated_user", () => ({ requireAuthenticatedUser: reads.user }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/server/services/context_ledger_service", () => ({
  listChecks: reads.checks, getStateCheckDetail: reads.detail, driftReport: reads.drift,
}));
vi.mock("@/server/repositories/eval_repository", () => ({ listEvalSuites: reads.suites, listEvalRuns: reads.runs }));
vi.mock("@/components/relay/topbar", () => ({ Topbar: () => null, Breadcrumb: () => null }));
vi.mock("next/link", () => ({ default: (props: ComponentProps<"a">) => <a {...props} /> }));

const failure = new Error("private provider information");
const suite = { id: "s1", slug: "quality", name: "Message delivery", pass_threshold: 1 };
const run = { id: "r1", suite_id: "s1", subject_urn: "message1", pass_rate: 1, verdict: "pass" };
const field = { urn: "object1", field: "status", value: "ready" };
const observation = { source: "graph", detail: "The value changed later.", observed: { ...field, value: "pending" } };
const params = Promise.resolve({ checkId: "check1" });
const detail = async (data: object) => {
  reads.detail.mockResolvedValue({ effect: "field_changed", result: "unknown", claimed: field, run_ref: "run1", ...data });
  return renderToStaticMarkup(await CheckPage({ params }));
};

beforeEach(() => {
  vi.resetAllMocks();
  reads.user.mockResolvedValue({ workspace: { id: "ws1" }, user: { id: "u1" } });
  reads.runs.mockResolvedValue([run]);
  reads.suites.mockResolvedValue([suite]);
});

describe("evidence availability", () => {
  it("distinguishes an interrupted checks read from an empty workspace", async () => {
    reads.checks.mockRejectedValueOnce(failure).mockResolvedValueOnce([]);
    const failed = renderToStaticMarkup(await ChecksPage());
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Try again");
    expect(failed).not.toContain("No checks yet");
    expect(failed).not.toContain(failure.message);
    expect(reads.checks).toHaveBeenCalledWith({}, { workspaceId: "ws1", userId: "u1", clientId: null });
    const empty = renderToStaticMarkup(await ChecksPage());
    expect(empty).toContain("No checks yet");
    expect(empty).not.toContain('role="alert"');
  });

  it("never reports a clean history after a drift read fails", async () => {
    reads.drift.mockRejectedValue(failure);
    const html = renderToStaticMarkup(await DriftPage());
    expect(html).toContain("Drift could not be checked");
    expect(html).not.toMatch(/No decisions recorded|No drift|private provider/);
  });

  it("keeps the latest visible verification for each suite", async () => {
    reads.runs.mockResolvedValue([run, { ...run, id: "r0", verdict: "fail" }]);
    const html = renderToStaticMarkup(await EvalsPage());
    expect(html).toContain(">Pass<");
    expect(html).not.toContain(">Fail<");
    expect(reads.runs).toHaveBeenCalledWith({}, "ws1", { limit: 200 });
  });

  it("keeps the suite when verifications are unavailable", async () => {
    reads.runs.mockRejectedValue(failure);
    const html = renderToStaticMarkup(await EvalsPage());
    expect(html).toContain(suite.name);
    expect(html).toContain("Result unavailable");
    expect(html).not.toMatch(/No recent result|Not run|0 recent/);
  });

  it("keeps links to verifications when suites are unavailable", async () => {
    reads.suites.mockRejectedValue(failure);
    const html = renderToStaticMarkup(await EvalsPage());
    expect(html).toContain("Suites could not be loaded");
    expect(html).toContain('/app/evals/runs/r1');
    expect(html).toContain(run.subject_urn);
    expect(html).not.toContain("No suites yet");
  });

  it("does not offer suite creation if both reads failed", async () => {
    reads.runs.mockRejectedValue(failure);
    reads.suites.mockRejectedValue(failure);
    const html = renderToStaticMarkup(await EvalsPage());
    expect(html).toContain("Try again");
    expect(html).not.toMatch(/create_eval_suite|No suites yet|private provider/);
  });

  it("does not infer no run ever from a truncated history", async () => {
    reads.runs.mockResolvedValue(Array(200).fill({ ...run, suite_id: "other" }));
    const html = renderToStaticMarkup(await EvalsPage());
    expect(html).toContain("No recent result");
    expect(html).not.toMatch(/Not run|Result unavailable/);
  });

  it("does not suppress an authentication failure", async () => {
    reads.user.mockRejectedValue(failure);
    await expect(EvalsPage()).rejects.toBe(failure);
    expect(reads.runs).not.toHaveBeenCalled();
    expect(reads.suites).not.toHaveBeenCalled();
  });
});

describe("recorded comparisons", () => {
  it("preserves the stored verdict and links to the corresponding observation", async () => {
    const html = await detail({ evidence: [{ source: "graph", detail: "Note" }, observation] });
    expect(html).toContain("Unknown");
    expect(html).toContain("Observed at verification");
    expect(html).toContain("pending");
    expect(html).toContain('href="#evidence-2"');
    expect(html).toContain('id="evidence-2"');
    expect(html).toContain("Run run1");
    expect(reads.detail).toHaveBeenCalledWith({}, { workspaceId: "ws1", userId: "u1", clientId: null }, "check1");
  });

  it.each([{ urn: "other" }, { field: "other" }])("ignores a different target %o", async (other) => {
    const html = await detail({ evidence: [{ ...observation, observed: { ...observation.observed, ...other } }] });
    expect(html).not.toContain("Observed at verification");
  });

  it("does not match two missing identifiers", async () => {
    const html = await detail({ claimed: { field: "status", value: 0 }, evidence: [
      { ...observation, observed: { field: "status", value: false } },
    ] });
    expect(html).not.toContain("Observed at verification");
  });

  it("shows an explicit absence of observations", async () => {
    expect(await detail({ evidence: [] })).toContain("No observations recorded");
  });

  it("uses the verifier default when no HTTP status was requested", async () => {
    const html = await detail({ effect: "url_serves", claimed: {}, evidence: [
      { source: "fetch", detail: "Unavailable", observed: { status: 503 } },
    ] });
    expect(html).toContain("2xx");
    expect(html).toContain("503");
    expect(html).toContain("Unknown");
  });

  it("escapes observed text and preserves falsy values", async () => {
    const html = await detail({ claimed: { ...field, value: false }, evidence: [
      { ...observation, observed: { ...field, value: "<script>untrusted</script>" } },
    ] });
    expect(html).toContain(">false</dd>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
});
