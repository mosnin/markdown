import { describe, expect, it } from "vitest";
import {
  BeliefInput,
  countResults,
  driftStatus,
  judgeBelief,
  sha256,
  storedBelief,
  type Belief,
} from "@/lib/ledger/drift";
import type { GraphAnswer, GraphNode } from "@/lib/graph/graph_reader";

const URN = "urn:admetos:operate:task:t1";
const READ_AT = "2026-12-13T10:00:00.000Z";
const DECIDED_AT = "2026-12-13T10:05:00.000Z";

function belief(fields: Partial<Belief> = {}): Belief {
  return { kind: "tool_result", ref: "get_task", urn: URN, hash: "a".repeat(64), excerpt: "", observed_at: READ_AT, facts: { state: "open" }, ...fields };
}

function node(card: Record<string, unknown>, time: string, recent: GraphNode["recent"] = []): GraphAnswer {
  return { kind: "found", node: { id: URN, urns: [URN], records: [{ urn: URN, app: "operate", kind: "task", card, time }], recent } };
}

describe("storing a belief", () => {
  it("keeps the hash and an excerpt, never the content", () => {
    const parsed = BeliefInput.parse({ kind: "memory", ref: "mem_1", content: { secret: "the whole document ".repeat(40) } });
    const b = storedBelief(parsed);
    expect(b.hash).toBe(sha256(JSON.stringify({ secret: "the whole document ".repeat(40) })));
    expect(b.excerpt.length).toBeLessThanOrEqual(280);
    expect(JSON.stringify(b)).not.toContain('"secret"');
    expect(b).not.toHaveProperty("content");
  });

  it("takes a hash the agent computed", () => {
    const hash = "B".repeat(64);
    expect(storedBelief(BeliefInput.parse({ kind: "context_pack", ref: "pack", hash, excerpt: "short" }))).toMatchObject({
      hash: hash.toLowerCase(),
      excerpt: "short",
      urn: null,
      facts: null,
    });
  });

  it("refuses a belief with neither hash nor content, and facts without the record they came from", () => {
    expect(BeliefInput.safeParse({ kind: "memory", ref: "m" }).success).toBe(false);
    expect(BeliefInput.safeParse({ kind: "memory", ref: "m", hash: "a".repeat(64), facts: { state: "open" } }).success).toBe(false);
    expect(BeliefInput.safeParse({ kind: "memory", ref: "m", hash: "nothex" }).success).toBe(false);
  });
});

describe("judging a belief against the Graph", () => {
  it("is consistent when the Graph agrees", () => {
    expect(judgeBelief(belief(), node({ is: "work", title: "T", state: "open" }, "2026-12-13T09:00:00Z"), DECIDED_AT)).toMatchObject({
      result: "consistent",
      graph_urn: URN,
    });
  });

  it("is stale when the record changed after the agent read it and before it decided", () => {
    const j = judgeBelief(belief(), node({ is: "work", title: "T", state: "done" }, "2026-12-13T10:02:00Z"), DECIDED_AT);
    expect(j.result).toBe("stale");
    expect(j.mismatches).toEqual([{ field: "state", believed: "open", graph: "done" }]);
  });

  it("is contradicted when the Graph already said otherwise when the agent read it", () => {
    expect(judgeBelief(belief(), node({ is: "work", title: "T", state: "done" }, "2026-12-13T09:00:00Z"), DECIDED_AT).result).toBe("contradicted");
  });

  it("is contradicted, not stale, when the agent did not say when it read it", () => {
    const j = judgeBelief(belief({ observed_at: null }), node({ is: "work", title: "T", state: "done" }, "2026-12-13T10:02:00Z"), DECIDED_AT);
    expect(j.result).toBe("contradicted");
  });

  it("is unchecked when the record changed after the decision: what it said then is not readable", () => {
    expect(judgeBelief(belief(), node({ is: "work", title: "T", state: "done" }, "2026-12-13T11:00:00Z"), DECIDED_AT).result).toBe("unchecked");
  });

  it("stays unchecked when the record changed after the decision even if it agrees now", () => {
    expect(judgeBelief(belief(), node({ is: "work", title: "T", state: "open" }, "2026-12-13T11:00:00Z"), DECIDED_AT).result).toBe("unchecked");
    expect(judgeBelief(belief({ facts: null }), node({ is: "work", title: "T", state: "open" }, "2026-12-13T11:00:00Z"), DECIDED_AT).result).toBe("unchecked");
  });

  it("is missing when the Graph has no record", () => {
    expect(judgeBelief(belief(), { kind: "absent" }, DECIDED_AT).result).toBe("missing");
  });

  it("is missing when the node has no live card and nothing changed after the decision", () => {
    const answer: GraphAnswer = { kind: "found", node: { id: URN, urns: [URN], records: [], recent: [{ id: "e1", type: "x.task.deleted", subject: URN, time: "2026-12-13T09:00:00Z" }] } };
    expect(judgeBelief(belief(), answer, DECIDED_AT).result).toBe("missing");
    const later: GraphAnswer = { kind: "found", node: { id: URN, urns: [URN], records: [], recent: [{ id: "e1", type: "x.task.deleted", subject: URN, time: "2026-12-13T12:00:00Z" }] } };
    expect(judgeBelief(belief(), later, DECIDED_AT).result).toBe("unchecked");
  });

  it("is unchecked without a URN, without an answer, or when the Graph cannot be read", () => {
    expect(judgeBelief(belief({ urn: null, facts: null }), null, DECIDED_AT).result).toBe("unchecked");
    expect(judgeBelief(belief(), null, DECIDED_AT).result).toBe("unchecked");
    expect(judgeBelief(belief(), { kind: "unavailable", reason: "no org" }, DECIDED_AT)).toMatchObject({
      result: "unchecked",
      detail: "The Graph could not be read: no org.",
    });
  });

  it("checks only the fields the card carries", () => {
    const j = judgeBelief(belief({ facts: { priority: "high" } }), node({ is: "work", title: "T", state: "open" }, "2026-12-13T09:00:00Z"), DECIDED_AT);
    expect(j.result).toBe("unchecked");
    expect(judgeBelief(belief({ facts: null }), node({ is: "work", title: "T" }, "2026-12-13T09:00:00Z"), DECIDED_AT).result).toBe("consistent");
  });

  it("compares numbers and strings by value, and null only with null", () => {
    expect(judgeBelief(belief({ facts: { count: 3 } }), node({ count: "3" }, "2026-12-13T09:00:00Z"), DECIDED_AT).result).toBe("consistent");
    expect(judgeBelief(belief({ facts: { due: null } }), node({ due: null }, "2026-12-13T09:00:00Z"), DECIDED_AT).result).toBe("consistent");
    expect(judgeBelief(belief({ facts: { due: null } }), node({ due: "2026-12-20" }, "2026-12-13T09:00:00Z"), DECIDED_AT).result).toBe("contradicted");
  });
});

describe("a record's status", () => {
  it("drifted when any belief drifted, clean only when every belief agreed", () => {
    expect(driftStatus(countResults(["consistent", "stale"]))).toBe("drifted");
    expect(driftStatus(countResults(["consistent", "missing", "unchecked"]))).toBe("drifted");
    expect(driftStatus(countResults(["consistent", "consistent"]))).toBe("clean");
    expect(driftStatus(countResults(["consistent", "unchecked"]))).toBe("unchecked");
    expect(driftStatus(countResults([]))).toBe("unchecked");
  });
});
