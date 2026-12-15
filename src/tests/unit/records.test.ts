import { it, expect } from "vitest";
import { entry, filter, validateNext } from "../../lib/records";
const item = {
  id: crypto.randomUUID(),
  request: crypto.randomUUID(),
  expected: 0,
  kind: "research.interview.v1",
  subject: "interview:37",
  title: "Handoff",
  payload: { tags: ["timing"], minutes: 7 },
};
it("can start a record without a product, a workflow or another application", () => {
  validateNext(entry.parse(item), null);
  validateNext({ ...item, expected: 1 }, { ...item, seq: 1 });
});
it("preserves identity and rejects competing revisions", () => {
  for (const delta of [
    { expected: 0 },
    { kind: "lab.v1" },
    { subject: "other" },
  ])
    expect(() =>
      validateNext({ ...item, expected: 1, ...delta }, { ...item, seq: 1 }),
    ).toThrow();
});
it("reserves trusted types and server provenance", () => {
  for (const delta of [
    { kind: "poggle.assurance.v1" },
    { kind: "unknown" },
    { actor: "admin" },
    { payload: { body: "a".repeat(16385) } },
    { payload: {} },
  ])
    expect(entry.safeParse({ ...item, ...delta }).success).toBe(false);
  expect(filter.safeParse({ workspace_id: "other" }).success).toBe(false);
  expect(filter.safeParse({ before: 3 }).success).toBe(false);
});
