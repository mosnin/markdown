import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const repo = vi.hoisted(() => ({
  getContextRecord: vi.fn(),
  getStateCheck: vi.fn(),
  insertContextRecord: vi.fn(),
  insertStateCheck: vi.fn(),
  listContextItems: vi.fn(),
  listContextRecords: vi.fn(),
  listStateChecks: vi.fn(),
  saveDrift: vi.fn(),
}));
vi.mock("@/server/repositories/context_ledger_repository", () => repo);
vi.mock("@/server/services/admetos_bus_service", () => ({ scheduleAdmetosEvent: vi.fn(), admetosOrgForWorkspace: vi.fn() }));

import { fakeGraph } from "@/lib/graph/graph_reader";
import { NotFoundError, ValidationError } from "@/server/domain/errors";
import { agentRefFor, checkDrift, driftReport, recordContext, verifyState } from "@/server/services/context_ledger_service";

const admin = {} as SupabaseClient;
const person = { workspaceId: "ws-1", userId: "user-1", clientId: "client_x" };
const agentToken = { workspaceId: "ws-1", userId: "user-1", clientId: "admetos:agt_abcdefgh12" };
const URN = "urn:admetos:operate:task:t1";
const RECORD_ID = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-13T10:05:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  repo.insertContextRecord.mockResolvedValue(RECORD_ID);
  repo.insertStateCheck.mockImplementation(async (_a: unknown, i: { subject: string }) => ({ id: "chk-1", subject: i.subject }));
});

describe("recording what an agent believed", () => {
  it("stores hashes and excerpts, names the agent, and asks for a later check when a belief names a record", async () => {
    const schedule = vi.fn(async () => {});
    const res = await recordContext(
      admin,
      person,
      {
        agent: "planner",
        run: "run-7",
        decision: "Close the task",
        beliefs: [
          { kind: "tool_result", ref: "get_task", urn: URN, content: { state: "open", body: "x".repeat(400) + "TAIL_NEVER_KEPT" }, facts: { state: "open" } },
          { kind: "memory", ref: "mem_9", hash: "c".repeat(64), excerpt: "Customer prefers email" },
        ],
      },
      { now: () => NOW, schedule },
    );
    expect(res).toEqual({ record_id: RECORD_ID, agent: "planner", run: "run-7", beliefs: 2, decided_at: new Date(NOW).toISOString() });
    const written = repo.insertContextRecord.mock.calls[0]![1];
    expect(written).toMatchObject({ workspace_id: "ws-1", agent_ref: "planner", run_ref: "run-7", created_by: "user-1", client_id: "client_x" });
    expect(JSON.stringify(written.items)).not.toContain("TAIL_NEVER_KEPT");
    expect(written.items[0].excerpt.length).toBeLessThanOrEqual(280);
    expect(written.items[0].hash).toMatch(/^[0-9a-f]{64}$/);
    expect(schedule).toHaveBeenCalledWith({ workspaceId: "ws-1", recordId: RECORD_ID });
  });

  it("an Admetos agent's own token names it, whatever it says", () => {
    expect(agentRefFor(agentToken, "someone-else")).toBe("agt_abcdefgh12");
    expect(agentRefFor(person, undefined)).toBe("client_x");
  });

  it("refuses an empty record, a bad belief and a decision in the future", async () => {
    await expect(recordContext(admin, person, { beliefs: [] })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordContext(admin, person, { beliefs: [{ kind: "rumour", ref: "x", hash: "a".repeat(64) }] })).rejects.toThrow(/belief 1/);
    await expect(
      recordContext(admin, person, { decided_at: "2027-01-01T00:00:00Z", beliefs: [{ kind: "memory", ref: "m", hash: "a".repeat(64) }] }, { now: () => NOW }),
    ).rejects.toThrow(/future/);
  });
});

describe("checking drift", () => {
  const record = { id: RECORD_ID, workspace_id: "ws-1", agent_ref: "planner", run_ref: "run-7", decided_at: "2026-12-13T10:05:00Z", drift_status: null };
  const items = [
    { id: "i1", kind: "tool_result", ref: "get_task", urn: URN, hash: "a".repeat(64), excerpt: "", observed_at: "2026-12-13T10:00:00Z", facts: { state: "open" } },
    { id: "i2", kind: "memory", ref: "mem", urn: URN, hash: "b".repeat(64), excerpt: "", observed_at: null, facts: null },
    { id: "i3", kind: "context_pack", ref: "pack", urn: null, hash: "c".repeat(64), excerpt: "", observed_at: null, facts: null },
  ];
  const graph = fakeGraph({
    [URN]: { id: URN, urns: [URN], records: [{ urn: URN, app: "operate", kind: "task", card: { is: "work", title: "T", state: "done" }, time: "2026-12-13T10:02:00Z" }], recent: [] },
  });

  it("judges each belief, saves the counts and publishes drift.detected the first time", async () => {
    repo.getContextRecord.mockResolvedValue(record);
    repo.listContextItems.mockResolvedValue(items);
    const publish = vi.fn();
    const node = vi.spyOn(graph, "node");
    const res = await checkDrift(admin, person, RECORD_ID, { graph, publish });
    expect(res.status).toBe("drifted");
    expect(res.beliefs.map((b) => b.result)).toEqual(["stale", "consistent", "unchecked"]);
    expect(node).toHaveBeenCalledTimes(1);
    expect(repo.saveDrift).toHaveBeenCalledWith(admin, RECORD_ID, expect.objectContaining({ status: "drifted", stale: 1, consistent: 1, unchecked: 1 }), expect.any(Array), "ws-1");
    expect(publish).toHaveBeenCalledWith({ workspaceId: "ws-1", event: "drift.detected", recordId: RECORD_ID });
  });

  it("does not publish a record that had already drifted", async () => {
    repo.getContextRecord.mockResolvedValue({ ...record, drift_status: "drifted" });
    repo.listContextItems.mockResolvedValue(items);
    const publish = vi.fn();
    await checkDrift(admin, person, RECORD_ID, { graph, publish });
    expect(publish).not.toHaveBeenCalled();
  });

  it("answers not found for a record outside the workspace or a malformed id", async () => {
    repo.getContextRecord.mockResolvedValue(null);
    await expect(checkDrift(admin, person, RECORD_ID, { graph })).rejects.toBeInstanceOf(NotFoundError);
    await expect(checkDrift(admin, person, "nope", { graph })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("drift per agent and per run", () => {
  it("rolls records up, drifted first", async () => {
    const base = { consistent: 0, stale: 0, contradicted: 0, missing: 0, unchecked: 0 };
    repo.listContextRecords.mockResolvedValue([
      { ...base, id: "r1", agent_ref: "a", run_ref: "x", drift_status: "clean", consistent: 2, decided_at: "2026-12-13T10:00:00Z" },
      { ...base, id: "r2", agent_ref: "b", run_ref: "y", drift_status: "drifted", stale: 1, decided_at: "2026-12-13T09:00:00Z" },
      { ...base, id: "r3", agent_ref: "b", run_ref: null, drift_status: null, decided_at: "2026-12-13T08:00:00Z" },
    ]);
    const report = await driftReport(admin, person);
    expect(report.agents.map((a) => [a.key, a.records, a.checked, a.clean, a.drifted, a.counts.stale])).toEqual([
      ["b", 2, 1, 0, 1, 1],
      ["a", 1, 1, 1, 0, 0],
    ]);
    expect(report.runs.map((r) => r.key)).toEqual(["y", "x"]);
    await expect(driftReport(admin, person, { agent: "" })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("verifying a claimed effect", () => {
  it("records the check with its answer and evidence", async () => {
    const graph = fakeGraph({
      [URN]: { id: URN, urns: [URN], records: [{ urn: URN, app: "operate", kind: "task", card: { is: "work", title: "T", state: "done" }, time: "2026-12-13T10:00:00Z" }], recent: [{ id: "event", type: "com.admetos.operate.task.completed", subject: URN, time: "2026-12-13T10:00:00Z" }] },
    });
    const res = await verifyState(admin, agentToken, { effect: "field_changed", urn: URN, field: "state", value: "done", run: "run-7" }, { graph: { ...graph, confirmOperate: async () => true }, now: () => NOW });
    expect(res).toMatchObject({ check_id: "chk-1", effect: "field_changed", subject: URN, result: "verified", gate_verdict: "go" });
    expect(repo.insertStateCheck.mock.calls[0]![1]).toMatchObject({ agent_ref: "agt_abcdefgh12", run_ref: "run-7", subject: URN });
  });

  it("keeps each surface to its effects", async () => {
    await expect(verifyState(admin, person, { effect: "url_serves", url: "https://example.org/" }, { allow: ["record_exists"] })).rejects.toThrow(/not checked here/);
    await expect(verifyState(admin, person, { effect: "teleported", urn: URN })).rejects.toBeInstanceOf(ValidationError);
  });
});
