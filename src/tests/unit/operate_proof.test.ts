import { afterEach, expect, it, vi } from "vitest";
import { checkEffect } from "@/lib/verifier/effects";
import { fakeGraph, type GraphReader } from "@/lib/graph/graph_reader";
import { operateProof } from "@/server/verifier/operate_proof";

const urn = "urn:admetos:operate:task:owner01";
const org = "org_local0001";
const key = "test-only-org-key".repeat(3);
const time = "2027-05-01T08:00:00Z";
const record = {
  urn,
  app: "operate",
  kind: "task",
  time,
  card: { is: "work", state: "done" },
};
const event = {
  id: "receipt01",
  subject: urn,
  type: "com.admetos.operate.task.completed",
  time,
};
const current = { id: urn, urns: [urn], records: [record], recent: [event] };
async function verify(
  node = current,
  confirmOperate?: GraphReader["confirmOperate"],
) {
  return (
    await checkEffect(
      { effect: "field_changed", urn, field: "state", value: "done", at: time },
      {
        graph: { ...fakeGraph({ [urn]: node }), confirmOperate },
        now: () => Date.parse(time) + 600000,
        probe: async () => {
          throw Error("unexpected probe");
        },
      },
    )
  ).gate_verdict;
}
afterEach(() => {
  vi.unstubAllEnvs();
});

it("requires the exact current event as well as the card", async () => {
  const proof = vi.fn(async () => true);
  expect(await verify(current, proof)).toBe("go");
  expect(proof).toHaveBeenCalledWith({ event: event.id, urn, state: "done" });
  expect(await verify()).toBe("hold");
  expect(await verify(current, async () => false)).toBe("hold");
  expect(
    await verify(current, async () => {
      throw Error("lost response");
    }),
  ).toBe("hold");
  const other = { ...event, id: "other" };
  for (const node of [
    { ...current, recent: [] },
    { ...current, urns: ["other"] },
    { ...current, records: [record, record] },
    { ...current, recent: [{ ...other, subject: urn + "2" }] },
    {
      ...current,
      recent: [
        event,
        { ...other, type: "com.admetos.operate.task.status_changed" },
      ],
    },
    { ...current, recent: [event, { ...other, time: "2027-05-01T08:01:00Z" }] },
    { ...current, recent: [{ ...other, time: "not-a-date" }] },
  ])
    expect(await verify(node, proof)).toBe("hold");
  expect(proof).toHaveBeenCalledTimes(1);
});

it("only confirms with a scoped credential, a fixed origin and an explicit 204", async () => {
  const send = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(null, { status: 204 }),
  );
  vi.stubEnv("OPERATE_PROOF_KEYS", JSON.stringify({ [org]: key }));
  vi.stubEnv("OPERATE_PROOF_ORIGIN", "https://owner.invalid");
  expect(await verify(current, operateProof(org, send))).toBe("go");
  const [url, init] = send.mock.calls[0]!;
  expect(String(url)).toBe("https://owner.invalid/admetos/task-proof");
  expect(init).toMatchObject({
    redirect: "error",
    cache: "no-store",
    headers: { "X-Admetos-Org": org },
  });
  expect(JSON.parse(String(init?.body))).toEqual({
    event: event.id,
    id: "owner01",
    state: "done",
  });
  expect(await verify(current, operateProof("org_different", send))).toBe(
    "hold",
  );
  vi.stubEnv("OPERATE_PROOF_ORIGIN", "http://owner.invalid");
  expect(await verify(current, operateProof(org, send))).toBe("hold");
  expect(send).toHaveBeenCalledTimes(1);
});

it("does not substitute a newer identical transition for a pinned one", async () => {
  const result = await checkEffect(
    {
      effect: "field_changed",
      urn,
      field: "state",
      value: "done",
      event_id: "previous",
    },
    {
      graph: {
        ...fakeGraph({ [urn]: current }),
        confirmOperate: async () => true,
      },
      now: () => Date.parse(time),
      probe: async () => {
        throw Error("unexpected probe");
      },
    },
  );
  expect(result.gate_verdict).toBe("hold");
});

it("checks an exact owner version when older retries fill the history window", async () => {
  const node = {
    ...current,
    recent: Array.from({ length: 10 }, (_, i) => ({
      ...event,
      id: String(i),
      time: "2027-05-01T07:00:00Z",
    })),
  };
  const proof = vi.fn(async () => true);
  expect(await verify(node, proof)).toBe("go");
  expect(proof).toHaveBeenCalledWith({
    urn,
    event: `version:${Date.parse(time)}`,
    state: "done",
  });
  expect(await verify(node, async () => false)).toBe("hold");
});
