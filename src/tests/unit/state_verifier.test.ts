import { describe, expect, it, vi } from "vitest";
import { ClaimedEffect, checkEffect, GRAPH_GRACE_MS, type UrlProbe } from "@/lib/verifier/effects";
import { fakeGraph, httpGraphReader, parseGraphNode, unavailableGraph, type GraphNode } from "@/lib/graph/graph_reader";
import { BusTokenCache } from "@/lib/admetos/bus";
import { httpUrlProbe } from "@/server/verifier/url_probe";

const URN = "urn:admetos:operate:task:t1";
const MSG = "urn:admetos:podium:message:m1";
const SET_AT = "2026-12-13T10:00:00.000Z";
const LATER = Date.parse(SET_AT) + GRAPH_GRACE_MS + 1_000;

const noProbe: UrlProbe = async () => ({ ok: false, reason: "not used" });

function task(state: string, time: string): GraphNode {
  return { id: URN, urns: [URN], records: [{ urn: URN, app: "operate", kind: "task", card: { is: "work", title: "Ship", state }, time }], recent: [
    {id: "event", subject: URN, type: "com.admetos.operate.task.status_changed", time},
  ] };
}

async function check(raw: unknown, graph = fakeGraph({}), now = LATER, probe: UrlProbe = noProbe) {
  return checkEffect(ClaimedEffect.parse(raw), { graph: { ...graph, confirmOperate: async () => true }, probe, now: () => now });
}

describe("field_changed", () => {
  it("is verified when the Graph's card carries the value, with the card as evidence", async () => {
    const res = await check({ effect: "field_changed", urn: URN, field: "state", value: "done", at: SET_AT }, fakeGraph({ [URN]: task("done", SET_AT) }));
    expect(res).toMatchObject({ result: "verified", verdict: "pass", gate_verdict: "go", outcome: "met" });
    expect(res.evidence[0]).toMatchObject({ source: "graph", observed: { urn: URN, field: "state", value: "done" } });
  });

  it("is refuted once the Graph has had time to catch up and still says otherwise", async () => {
    const res = await check({ effect: "field_changed", urn: URN, field: "state", value: "done", at: SET_AT }, fakeGraph({ [URN]: task("open", "2026-12-13T09:00:00Z") }));
    expect(res).toMatchObject({ result: "refuted", verdict: "fail", gate_verdict: "stop", outcome: "refuted" });
  });

  it("is unknown while the bus may still be catching up", async () => {
    const res = await check(
      { effect: "field_changed", urn: URN, field: "state", value: "done", at: SET_AT },
      fakeGraph({ [URN]: task("open", "2026-12-13T09:00:00Z") }),
      Date.parse(SET_AT) + 10_000,
    );
    expect(res).toMatchObject({ result: "unknown", verdict: "hold", gate_verdict: "hold", outcome: "unevaluable" });
  });

  it("is unknown when a later change may have overwritten it", async () => {
    const res = await check({ effect: "field_changed", urn: URN, field: "state", value: "done", at: SET_AT }, fakeGraph({ [URN]: task("open", "2026-12-13T11:00:00Z") }));
    expect(res.result).toBe("unknown");
  });

  it("is unknown when the card does not carry the field, the record is absent or the Graph cannot be read", async () => {
    const g = fakeGraph({ [URN]: task("done", SET_AT) });
    expect((await check({ effect: "field_changed", urn: URN, field: "priority", value: "high" }, g)).result).toBe("unknown");
    expect((await check({ effect: "field_changed", urn: URN, field: "state", value: "done" })).result).toBe("unknown");
    expect((await check({ effect: "field_changed", urn: URN, field: "state", value: "done" }, unavailableGraph("no org"))).evidence[0]!.detail).toContain("no org");
  });
});

describe("record_exists, message_sent and record_deleted", () => {
  it("verifies a record the Graph has a live card for; never refutes one it has not seen", async () => {
    expect((await check({ effect: "record_exists", urn: URN }, fakeGraph({ [URN]: task("open", SET_AT) }))).result).toBe("verified");
    expect((await check({ effect: "record_exists", urn: URN })).result).toBe("unknown");
  });

  it("verifies a message, and refutes a record that is not one", async () => {
    const m: GraphNode = { id: MSG, urns: [MSG], records: [{ urn: MSG, app: "podium", kind: "message", card: { is: "message", title: "Hi" }, time: SET_AT }], recent: [] };
    expect((await check({ effect: "message_sent", urn: MSG }, fakeGraph({ [MSG]: m }))).result).toBe("verified");
    expect((await check({ effect: "message_sent", urn: URN }, fakeGraph({ [URN]: task("open", SET_AT) }))).result).toBe("refuted");
    expect((await check({ effect: "message_sent", urn: MSG })).result).toBe("unknown");
  });

  it("verifies a deletion only when the Graph recorded one", async () => {
    const gone: GraphNode = { id: URN, urns: [URN], records: [], recent: [{ id: "e9", type: "com.admetos.operate.task.deleted", subject: URN, time: SET_AT }] };
    expect((await check({ effect: "record_deleted", urn: URN }, fakeGraph({ [URN]: gone }))).result).toBe("verified");
    const quiet: GraphNode = { ...gone, recent: [] };
    expect((await check({ effect: "record_deleted", urn: URN }, fakeGraph({ [URN]: quiet }))).result).toBe("unknown");
    expect((await check({ effect: "record_deleted", urn: URN, at: SET_AT }, fakeGraph({ [URN]: task("open", "2026-12-13T09:00:00Z") }))).result).toBe("refuted");
    expect((await check({ effect: "record_deleted", urn: URN })).result).toBe("unknown");
  });
});

describe("url_serves", () => {
  const ok: UrlProbe = async () => ({ ok: true, status: 200, contentType: "text/html", text: "<h1>Launch</h1>", bytes: 15 });

  it("is verified with the status and the text, refuted without them, unknown when unreachable", async () => {
    expect((await check({ effect: "url_serves", url: "https://example.org/" }, undefined, LATER, ok)).result).toBe("verified");
    expect((await check({ effect: "url_serves", url: "https://example.org/", contains: "Launch" }, undefined, LATER, ok)).result).toBe("verified");
    expect((await check({ effect: "url_serves", url: "https://example.org/", contains: "Pricing" }, undefined, LATER, ok)).result).toBe("refuted");
    expect((await check({ effect: "url_serves", url: "https://example.org/", status: 404 }, undefined, LATER, ok)).result).toBe("refuted");
    const down: UrlProbe = async () => ({ ok: false, reason: "timed out" });
    expect((await check({ effect: "url_serves", url: "https://example.org/" }, undefined, LATER, down)).result).toBe("unknown");
  });

  it("never keeps the body in the evidence", async () => {
    const res = await check({ effect: "url_serves", url: "https://example.org/", contains: "Launch" }, undefined, LATER, ok);
    expect(JSON.stringify(res)).not.toContain("<h1>");
  });

  it("answers a status-only check without waiting on a body that never ends", async () => {
    const open = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode("partial")); } });
    const f = vi.fn(async () => new Response(open, { status: 200 }));
    const probe = httpUrlProbe(f as unknown as typeof fetch);
    expect(await probe("https://example.org/stream", { readBody: false })).toMatchObject({ ok: true, status: 200 });
    const asked: Array<boolean | undefined> = [];
    const spy: UrlProbe = async (_u, o) => (asked.push(o?.readBody), ok(_u, o));
    await check({ effect: "url_serves", url: "https://example.org/" }, undefined, LATER, spy);
    await check({ effect: "url_serves", url: "https://example.org/", contains: "Launch" }, undefined, LATER, spy);
    expect(asked).toEqual([false, true]);
  });

  it("verifies a real server that flushes 200 and leaves the body open", async () => {
    const { createServer } = await import("node:http");
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: hello\n\n"); // and never end
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    // The SSRF guard refuses loopback, so the public URL is pointed at the local server here.
    const local = ((_u: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}/`, init)) as unknown as typeof fetch;
    try {
      const started = Date.now();
      const res = await checkEffect({ effect: "url_serves", url: "https://example.org/stream" }, { graph: fakeGraph({}), probe: httpUrlProbe(local), now: () => LATER });
      expect(res.result).toBe("verified");
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("refuses private addresses and follows no redirects", async () => {
    const f = vi.fn(async () => new Response("moved", { status: 301, headers: { location: "http://127.0.0.1/" } }));
    const probe = httpUrlProbe(f as unknown as typeof fetch);
    expect(await probe("http://127.0.0.1/admin")).toMatchObject({ ok: false });
    expect(await probe("http://localhost:3000/")).toMatchObject({ ok: false });
    expect(f).not.toHaveBeenCalled();
    expect(await probe("https://example.org/")).toMatchObject({ ok: true, status: 301 });
    expect(f).toHaveBeenCalledWith("https://example.org/", expect.objectContaining({ redirect: "manual" }));
  });
});

describe("the Graph reader", () => {
  const cfg = { eventsUrl: "https://events.example.test", issuer: "https://accounts.example.test", clientId: "poggle", clientSecret: "s" };

  function fakeFetch(answer: (url: string) => Response) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/oauth2/token")) {
        expect(String(init?.body)).toContain("scope=events%3Aread");
        return Response.json({ access_token: "tok", expires_in: 300 });
      }
      return answer(url);
    });
  }

  it("reads a node with an events:read machine token", async () => {
    const f = fakeFetch(() => Response.json({ id: URN, urns: [URN], records: [{ urn: URN, app: "operate", kind: "task", card: { is: "work", title: "Ship", state: "open" }, time: SET_AT }], recent: [], claims: [] }));
    const g = httpGraphReader(cfg, "org_1", { fetch: f as unknown as typeof fetch, now: () => 0, cache: new BusTokenCache() });
    const answer = await g.node(URN);
    expect(answer).toMatchObject({ kind: "found", node: { id: URN, records: [{ urn: URN }] } });
    expect(f).toHaveBeenCalledWith(`${cfg.eventsUrl}/v1/graph/nodes/${encodeURIComponent(URN)}`, expect.anything());
  });

  it("says absent on 404 and unavailable on anything else", async () => {
    const absent = httpGraphReader(cfg, "org_1", { fetch: fakeFetch(() => new Response("", { status: 404 })) as unknown as typeof fetch, now: () => 0, cache: new BusTokenCache() });
    expect(await absent.node(URN)).toEqual({ kind: "absent" });
    const down = httpGraphReader(cfg, "org_1", { fetch: fakeFetch(() => new Response("", { status: 503 })) as unknown as typeof fetch, now: () => 0, cache: new BusTokenCache() });
    expect(await down.node(URN)).toMatchObject({ kind: "unavailable" });
  });

  it("answers unavailable when the body stalls past the deadline", async () => {
    const stalled = fakeFetch(() => ({ status: 200, ok: true, json: () => new Promise(() => {}) }) as unknown as Response);
    const g = httpGraphReader(cfg, "org_1", { fetch: stalled as unknown as typeof fetch, now: () => 0, cache: new BusTokenCache(), timeoutMs: 20 });
    await expect(g.node(URN)).resolves.toMatchObject({ kind: "unavailable" });
  });

  it("drops malformed records rather than trusting them", () => {
    expect(parseGraphNode({ id: URN, records: [{ urn: URN, time: SET_AT, card: "nope" }, { urn: URN, time: SET_AT, card: { is: "work" } }], recent: [{ id: 1 }] })).toMatchObject({
      records: [{ urn: URN }],
      recent: [],
    });
    expect(parseGraphNode(null)).toBeNull();
  });
});
