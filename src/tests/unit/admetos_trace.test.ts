import { describe, expect, it, vi } from "vitest";

import { traceIdOf, traceparent, tracingFetch } from "@/lib/admetos/trace";

/** Outbound Admetos calls carry a W3C traceparent and are logged with its trace id. */

const VALID = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

describe("traceparent", () => {
  it("starts a sampled trace, or continues a valid parent with a new span", () => {
    const root = traceparent();
    expect(root).toMatch(VALID);
    expect(root.endsWith("-01")).toBe(true);
    const parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00";
    const child = traceparent(parent);
    expect(traceIdOf(child)).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(child).not.toBe(parent);
    expect(child.endsWith("-00")).toBe(true);
    expect(traceIdOf(traceparent("garbage"))).not.toBeNull();
    expect(traceIdOf(traceparent(`00-${"0".repeat(32)}-00f067aa0ba902b7-01`))).not.toBe("0".repeat(32));
  });
});

describe("tracing fetch", () => {
  it("sends traceparent and logs the call with the same trace id, never the query or body", async () => {
    const seen: Request[] = [];
    const inner = vi.fn(async (input: RequestInfo | URL) => {
      seen.push(input as Request);
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch;
    const log = { info: vi.fn(), warn: vi.fn() };
    const res = await tracingFetch(inner, log as never)("https://accounts.admetos.test/oauth2/token?code=secret", {
      method: "POST",
      body: "client_secret=hunter2",
    });
    expect(res.status).toBe(201);
    const header = seen[0]!.headers.get("traceparent")!;
    expect(header).toMatch(VALID);
    expect(await seen[0]!.text()).toBe("client_secret=hunter2");
    const [fields, msg] = log.info.mock.calls[0]!;
    expect(msg).toBe("admetos_call");
    expect(fields).toMatchObject({ traceparent: header, trace_id: traceIdOf(header), method: "POST", host: "accounts.admetos.test", path: "/oauth2/token", status: 201 });
    expect(JSON.stringify(fields)).not.toContain("secret");
    expect(JSON.stringify(fields)).not.toContain("hunter2");
  });

  it("logs a failed call and rethrows", async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const inner = (async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    await expect(tracingFetch(inner, log as never)("https://events.admetos.test/v1/events")).rejects.toThrow("network down");
    expect(log.warn.mock.calls[0]![1]).toBe("admetos_call_failed");
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ host: "events.admetos.test", error: "TypeError" });
  });
});
