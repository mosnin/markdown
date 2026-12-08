import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * POST /api/billing/webhook, offline: the signature is checked before
 * anything runs, an event whose apply fails is applied by Creem's retry
 * (the replay marker is written only after a successful apply), and a
 * redelivery after success is a no-op.
 */

type Row = Record<string, unknown>;

const db = {
  processed: new Map<string, Row>(),
  subscriptions: new Map<string, Row>(),
  failNextUpsert: false,
  upserts: 0,
};

function table(name: string) {
  const filters: Record<string, unknown> = {};
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = (col: string, val: unknown) => {
    filters[col] = val;
    return q;
  };
  q.maybeSingle = async () => {
    if (name === "processed_webhook_events") {
      return { data: db.processed.get(filters.webhook_id as string) ?? null, error: null };
    }
    return { data: db.subscriptions.get(filters.workspace_id as string) ?? null, error: null };
  };
  q.insert = async (row: Row) => {
    const id = row.webhook_id as string;
    if (db.processed.has(id)) return { error: { code: "23505", message: "duplicate key" } };
    db.processed.set(id, row);
    return { error: null };
  };
  q.upsert = async (row: Row) => {
    if (db.failNextUpsert) {
      db.failNextUpsert = false;
      return { error: { message: "connection reset" } };
    }
    db.upserts++;
    const id = row.workspace_id as string;
    db.subscriptions.set(id, { ...(db.subscriptions.get(id) ?? {}), ...row });
    return { error: null };
  };
  return q;
}

// The adapter's ESM build imports "next/server" without an extension, which
// Node's ESM loader refuses outside Next; its CommonJS build is the same code.
vi.mock("@creem_io/nextjs", () => createRequire(import.meta.url)("@creem_io/nextjs"));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: table }) }));
vi.mock("@/server/services/subscription_service", () => ({ planFromProductId: () => "pro" }));

const { POST } = await import("@/app/api/billing/webhook/route");

const SECRET = "test-placeholder-secret";

function event(id: string) {
  return JSON.stringify({
    id,
    eventType: "checkout.completed",
    created_at: 1_765_000_000,
    object: {
      id: "ch_1",
      object: "checkout",
      product: { id: "prod_pro", object: "product" },
      customer: { id: "cust_1", object: "customer" },
      subscription: { id: "sub_1", object: "subscription" },
      metadata: { workspace_id: "ws-1" },
    },
  });
}

function request(body: string, signature?: string | null): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature !== null) {
    headers.set("creem-signature", signature ?? createHmac("sha256", SECRET).update(body).digest("hex"));
  }
  return new Request("https://poggle.test/api/billing/webhook", { method: "POST", headers, body }) as NextRequest;
}

describe("Creem billing webhook", () => {
  beforeEach(() => {
    db.processed.clear();
    db.subscriptions.clear();
    db.failNextUpsert = false;
    db.upserts = 0;
    vi.stubEnv("CREEM_WEBHOOK_SECRET", SECRET);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("applies a checkout once and records it after the apply", async () => {
    const res = await POST(request(event("evt_1")));
    expect(res.status).toBe(200);
    expect(db.subscriptions.get("ws-1")).toMatchObject({ plan: "pro", status: "active", creem_subscription_id: "sub_1" });
    expect(db.processed.has("evt_1")).toBe(true);
  });

  it("applies on Creem's retry after an apply failed", async () => {
    db.failNextUpsert = true;
    const first = await POST(request(event("evt_2")));
    expect(first.status).toBe(500);
    expect(db.subscriptions.has("ws-1")).toBe(false);
    expect(db.processed.has("evt_2")).toBe(false);

    const retry = await POST(request(event("evt_2")));
    expect(retry.status).toBe(200);
    expect(db.subscriptions.get("ws-1")).toMatchObject({ plan: "pro", status: "active" });
    expect(db.processed.has("evt_2")).toBe(true);
  });

  it("ignores a redelivery of an event already applied", async () => {
    await POST(request(event("evt_3")));
    expect(db.upserts).toBe(1);
    const again = await POST(request(event("evt_3")));
    expect(again.status).toBe(200);
    expect(db.upserts).toBe(1);
  });

  it("refuses a missing signature", async () => {
    const res = await POST(request(event("evt_4"), null));
    expect(res.status).toBe(401);
    expect(db.upserts).toBe(0);
    expect(db.processed.size).toBe(0);
  });

  it("refuses a wrong signature, including a malformed one", async () => {
    const body = event("evt_5");
    const wrong = createHmac("sha256", "another-placeholder").update(body).digest("hex");
    expect((await POST(request(body, wrong))).status).toBe(401);
    expect((await POST(request(body, "not-hex"))).status).toBe(401);
    expect((await POST(request(body, wrong.slice(0, 32)))).status).toBe(401);
    // A valid signature over a different body does not carry over.
    const other = createHmac("sha256", SECRET).update(event("evt_other")).digest("hex");
    expect((await POST(request(body, other))).status).toBe(401);
    expect(db.upserts).toBe(0);
  });

  it("fails closed when no secret is configured", async () => {
    vi.stubEnv("CREEM_WEBHOOK_SECRET", "");
    const res = await POST(request(event("evt_6")));
    expect(res.status).toBe(500);
    expect(db.upserts).toBe(0);
  });
});
