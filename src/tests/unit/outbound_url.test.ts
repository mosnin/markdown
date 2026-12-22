import http from "node:http";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

import {
  checkOutboundUrl,
  guardedLookup,
  isPublicAddress,
  nodeTransport,
  sendOutbound,
  type OutboundTransport,
} from "@/lib/security/outbound_url";
import {
  generateSecret,
  listRecentDeliveries,
  retryFailedDeliveries,
  sendTestEvent,
  type ContentWebhook,
} from "@/server/services/content_webhook_service";

/**
 * The outbound policy for URLs a person typed, offline: address
 * classification, the URL check with a fake resolver, the connect-time
 * guard against a name that changes its answer, no redirects, a deadline,
 * and content webhooks keeping a status and a reason rather than a body.
 */

const dns = (map: Record<string, string[]>) => async (host: string) => {
  const a = map[host];
  if (!a) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  return a;
};

const POST = { method: "POST" as const, headers: { "content-type": "application/json" }, body: "{}" };

describe("isPublicAddress", () => {
  it.each([
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "127.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:a9fe:a9fe",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2002:0a00:0001::1",
    "fd00:ec2::254",
    "fc00::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001:db8::1",
    "not-an-ip",
  ])("refuses %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(["93.184.215.14", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    },
  );
});

describe("checkOutboundUrl", () => {
  const resolve = dns({
    "hooks.example.test": ["93.184.215.14"],
    "internal.example.test": ["10.0.0.7"],
    "mixed.example.test": ["93.184.215.14", "169.254.169.254"],
    "v6.example.test": ["::1"],
  });

  it("allows an https URL whose host resolves only to public addresses", async () => {
    expect((await checkOutboundUrl("https://hooks.example.test/in", { resolve })).ok).toBe(true);
  });

  it.each([
    ["https://10.0.0.5/hook", "private IPv4 literal"],
    ["https://[::1]/hook", "IPv6 loopback literal"],
    ["https://[::ffff:127.0.0.1]/hook", "IPv4-mapped loopback"],
    ["https://2130706433/hook", "integer form of 127.0.0.1"],
    ["https://169.254.169.254/latest/meta-data", "metadata address"],
    ["https://internal.example.test/hook", "name resolving to a private address"],
    ["https://mixed.example.test/hook", "name with one private answer among public ones"],
    ["https://v6.example.test/hook", "name resolving to IPv6 loopback"],
    ["https://localhost/hook", "localhost"],
    ["https://metadata.google.internal/", "internal name"],
    ["https://unknown.example.test/hook", "name that does not resolve"],
  ])("refuses %s (%s)", async (url) => {
    const r = await checkOutboundUrl(url, { resolve });
    expect(r.ok).toBe(false);
  });

  it("refuses http:// unless the dev flag allows it", async () => {
    expect(await checkOutboundUrl("http://hooks.example.test/in", { resolve })).toEqual({
      ok: false,
      reason: "must use https://",
    });
    expect((await checkOutboundUrl("http://hooks.example.test/in", { resolve, allowHttp: true })).ok).toBe(true);
    // The flag relaxes the scheme only, never the address rule.
    expect((await checkOutboundUrl("http://internal.example.test/in", { resolve, allowHttp: true })).ok).toBe(false);
  });
});

describe("sendOutbound", () => {
  it("never contacts a refused URL", async () => {
    const transport = vi.fn<OutboundTransport>(async () => ({ status: 200 }));
    const r = await sendOutbound("https://internal.example.test/x", POST, {
      resolve: dns({ "internal.example.test": ["192.168.0.10"] }),
      transport,
    });
    expect(r).toEqual({ kind: "refused", reason: "Refused: URL points at a private address" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not follow a redirect, even to a private address", async () => {
    const transport = vi.fn<OutboundTransport>(async () => ({ status: 302 }));
    const r = await sendOutbound("https://hooks.example.test/x", POST, {
      resolve: dns({ "hooks.example.test": ["93.184.215.14"] }),
      transport,
    });
    expect(r).toEqual({ kind: "response", status: 302, ok: false, reason: "HTTP 302: redirects are not followed" });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("gives up at the deadline", async () => {
    const transport: OutboundTransport = (_url, req) =>
      new Promise((_resolve, reject) =>
        req.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))),
      );
    const r = await sendOutbound("https://hooks.example.test/x", POST, {
      resolve: dns({ "hooks.example.test": ["93.184.215.14"] }),
      transport,
      timeoutMs: 20,
    });
    expect(r).toEqual({ kind: "failed", reason: "Timed out" });
  });
});

describe("connect-time guard", () => {
  it("refuses inside the socket lookup", async () => {
    const lookup = guardedLookup(dns({ "rebind.example.test": ["10.0.0.1"] }));
    const err = await new Promise<NodeJS.ErrnoException | null>((done) =>
      lookup("rebind.example.test", { all: true }, (e) => done(e)),
    );
    expect(err?.code).toBe("EPRIVATEADDR");
  });

  it("refuses a name that answers public first and private at connect time", async () => {
    // Exercise the lookup installed by nodeTransport without opening a socket.
    // A host proxy or pooled connection can otherwise consume the request before lookup.
    const rebinding = vi.fn().mockResolvedValueOnce(["93.184.215.14"]).mockResolvedValueOnce(["127.0.0.1"]);
    const onAddress = vi.fn();
    const request = vi.spyOn(http, "request").mockImplementation((url, options) => {
      if (!(url instanceof URL) || typeof options !== "object" || !options.lookup) {
        throw new Error("missing guarded lookup");
      }
      const lookup = options.lookup;
      const req = Object.assign(new EventEmitter(), {
        end() {
          lookup(url.hostname, { all: true }, (err, address) => {
            if (err) req.emit("error", err);
            else {
              onAddress(address);
              req.emit("error", new Error("unexpected connection attempt"));
            }
          });
        },
      });
      return req as unknown as http.ClientRequest;
    });
    try {
      const r = await sendOutbound("http://rebind.example.test/", POST, {
        resolve: rebinding,
        allowHttp: true,
        transport: nodeTransport(rebinding),
      });
      expect(r).toEqual({ kind: "refused", reason: "Refused: address is not public" });
      expect(request).toHaveBeenCalledTimes(1);
      expect(rebinding.mock.calls).toEqual([["rebind.example.test"], ["rebind.example.test"]]);
      expect(onAddress).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });
});

// ─── Content webhooks on top of it ──────────────────────────────────────────

function webhookFixture(url: string): ContentWebhook {
  return {
    id: "wh-1",
    workspace_id: "ws-1",
    name: "Hook",
    url,
    secret: generateSecret(),
    event_types: ["note.created"],
    status: "active",
    created_by: "user-1",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

/** Just enough Supabase for sendTestEvent, listRecentDeliveries and the retry sweep. */
function fakeSupabase(webhook: ContentWebhook, due: unknown[] = []) {
  const updates: Array<Record<string, unknown>> = [];
  const selects: string[] = [];
  const chain = (result: unknown) => {
    const c: Record<string, unknown> = {};
    for (const m of ["eq", "lte", "limit", "order", "select"]) c[m] = () => c;
    c.maybeSingle = async () => ({ data: webhook, error: null });
    c.single = async () => ({ data: { id: "del-1" }, error: null });
    c.then = (resolve: (v: unknown) => void) => resolve({ data: result, error: null });
    return c;
  };
  const client = {
    from: (table: string) => ({
      select: (cols: string) => {
        selects.push(`${table}:${cols}`);
        return chain(table === "content_webhook_deliveries" ? due : [webhook]);
      },
      insert: () => chain(null),
      update: (u: Record<string, unknown>) => {
        updates.push(u);
        return chain(null);
      },
    }),
  };
  return { client: client as never, updates, selects };
}

describe("content webhook deliveries", () => {
  it("record a refusal and never contact an endpoint that resolves privately", async () => {
    const { client, updates } = fakeSupabase(webhookFixture("https://hooks.example.test/in"));
    const transport = vi.fn<OutboundTransport>(async () => ({ status: 200 }));
    const r = await sendTestEvent(
      client,
      { workspaceId: "ws-1", webhookId: "wh-1" },
      { resolve: dns({ "hooks.example.test": ["10.0.0.7"] }), transport },
    );
    expect(r).toEqual({ delivered: false, responseStatus: null, reason: "Refused: URL points at a private address" });
    expect(transport).not.toHaveBeenCalled();
    expect(updates.at(-1)).toMatchObject({ status: "failed", response_body: "Refused: URL points at a private address" });
  });

  it("keep the status code and a reason of our own, never the response body", async () => {
    const { client, updates } = fakeSupabase(webhookFixture("https://hooks.example.test/in"));
    const r = await sendTestEvent(
      client,
      { workspaceId: "ws-1", webhookId: "wh-1" },
      { resolve: dns({ "hooks.example.test": ["93.184.215.14"] }), transport: async () => ({ status: 500 }) },
    );
    expect(r).toEqual({ delivered: false, responseStatus: 500, reason: "HTTP 500" });
    expect(updates.at(-1)).toMatchObject({ response_status: 500, response_body: "HTTP 500" });
  });

  it("list deliveries with explicit columns, without payload or body", async () => {
    const { client, selects } = fakeSupabase(webhookFixture("https://hooks.example.test/in"));
    await listRecentDeliveries(client, "wh-1");
    const cols = selects.find((s) => s.startsWith("content_webhook_deliveries:"))!;
    expect(cols).not.toContain("*");
    expect(cols).not.toContain("response_body");
    expect(cols).not.toContain("payload");
    expect(cols).toContain("response_status");
  });

  it("retry through the same policy, so a URL that now resolves privately is refused", async () => {
    const wh = webhookFixture("https://hooks.example.test/in");
    const due = [{ id: "del-9", event_type: "note.created", payload: { a: 1 }, attempts: 1, content_webhooks: wh }];
    const { client, updates } = fakeSupabase(wh, due);
    const transport = vi.fn<OutboundTransport>(async () => ({ status: 200 }));
    const r = await retryFailedDeliveries(client, {
      resolve: dns({ "hooks.example.test": ["fd00:ec2::254"] }),
      transport,
    });
    expect(r).toEqual({ retried: 0, permanentlyFailed: 0 });
    expect(transport).not.toHaveBeenCalled();
    expect(updates.at(-1)).toMatchObject({ status: "pending", attempts: 2, response_body: "Refused: URL points at a private address" });
  });
});

describe("retry schedule", () => {
  it("the retry sweep is registered with Inngest on a cron", async () => {
    const { allFunctions } = await import("@/lib/inngest/functions");
    const fn = allFunctions.find((f) => f.id() === "poggle-retry-content-webhooks" || f.id().endsWith("retry-content-webhooks"));
    expect(fn).toBeTruthy();
    const triggers = (fn as unknown as { opts: { triggers?: Array<{ cron?: string }> } }).opts.triggers ?? [];
    expect(triggers.some((t) => t.cron === "*/5 * * * *")).toBe(true);
  });
});
