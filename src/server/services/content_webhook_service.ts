import { type SupabaseClient } from "@supabase/supabase-js";
import { createHmac, randomBytes } from "crypto";
import { logger } from "@/lib/logger";
import {
  checkOutboundUrl,
  sendOutbound,
  type OutboundResult,
  type SendDeps,
} from "@/lib/security/outbound_url";

/**
 * Content webhook service.
 *
 * Workspace admins register HTTP endpoints that receive events when
 * notes, links, files, branches, or members change. Each webhook
 * specifies which event types it subscribes to, and outbound requests
 * are signed with HMAC-SHA256 so receivers can verify authenticity.
 *
 * HMAC signing:
 *
 *   Every outbound request carries the header
 *
 *     X-ContextStore-Signature: v1=<hmac-sha256-hex>
 *
 *   where the HMAC is computed over the string
 *
 *     `${timestamp}.${JSON.stringify(body)}`
 *
 *   using the webhook's secret as the key. The timestamp is included in
 *   the body (`body.timestamp`) so receivers can re-compute the
 *   signature deterministically.
 *
 * Delivery model:
 *
 *   - Fire-and-forget from the caller's perspective (dispatchEvent
 *     does not block).
 *   - Each delivery is recorded in content_webhook_deliveries.
 *   - Failed deliveries are retried up to MAX_ATTEMPTS with
 *     exponential backoff via retryFailedDeliveries, which the
 *     retry-content-webhooks Inngest cron runs every five minutes.
 *
 * Outbound safety (src/lib/security/outbound_url.ts):
 *
 *   The URL is someone's input, so every send goes through sendOutbound:
 *   https only, every resolved address public (checked at registration,
 *   before each send and again at connect time), no redirects, a deadline
 *   and a capped read. A delivery row keeps the status code and a short
 *   reason of our own wording, never the response body: storing what an
 *   endpoint answered would turn a misdirected request into a way to read
 *   whatever it reached.
 */

// ─── Supported event types ──────────────────────────────────────────────────

export const SUPPORTED_EVENT_TYPES = [
  "note.created",
  "note.updated",
  "note.trashed",
  "note.archived",
  "file.created",
  "file.updated",
  "link.created",
  "link.deleted",
  "branch.promoted",
  "branch.discarded",
  "member.joined",
  // ── Agent context relay ──────────────────────────────────────────────────
  // session.event is the firehose — every logged event. The other three are
  // the ones worth paging a human for: a session opened, a session ended, and
  // the two that mean work was left unfinished (attention = a blocker or a
  // cap was logged; capped = the run stopped because the plan ran out).
  "session.started",
  "session.event",
  "session.attention",
  "session.ended",
  "session.capped",
  // ── Multi-agent coordination ─────────────────────────────────────────────
  // notice.posted is how a team routes agent-to-agent chatter into Slack;
  // claim.conflict is the one that usually wants a human — two agents wanting
  // the same file means the work was split badly, and nobody else will notice.
  "notice.posted",
  "claim.conflict",
] as const;

export type ContentWebhookEventType = (typeof SUPPORTED_EVENT_TYPES)[number];

/** Max delivery attempts before a delivery is permanently marked failed. */
const MAX_ATTEMPTS = 3;

/**
 * http:// endpoints are refused unless this flag is set, and the flag is
 * ignored in production. Private and loopback addresses are refused either way.
 */
export function allowInsecureWebhooks(): boolean {
  return process.env.CONTENT_WEBHOOKS_ALLOW_HTTP === "1" && process.env.NODE_ENV !== "production";
}

function policyDeps(deps: SendDeps = {}): SendDeps {
  return { allowHttp: allowInsecureWebhooks(), ...deps };
}

// ─── Types ──────────────────────────────────────────────────────────────────

export interface ContentWebhook {
  id: string;
  workspace_id: string;
  name: string;
  url: string;
  secret: string;
  event_types: string[];
  status: "active" | "disabled";
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContentWebhookDelivery {
  id: string;
  webhook_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  status: "pending" | "delivered" | "failed";
  response_status: number | null;
  /** A short reason of our own wording ("HTTP 500", "Timed out"), never the endpoint's body. */
  response_body: string | null;
  attempts: number;
  next_retry_at: string | null;
  created_at: string;
}

/** What the settings page shows for a delivery. */
export type ContentWebhookDeliverySummary = Pick<
  ContentWebhookDelivery,
  "id" | "webhook_id" | "event_type" | "status" | "response_status" | "attempts" | "next_retry_at" | "created_at"
>;

const DELIVERY_SUMMARY_COLUMNS =
  "id, webhook_id, event_type, status, response_status, attempts, next_retry_at, created_at";

// ─── CRUD ───────────────────────────────────────────────────────────────────

export async function createWebhook(
  supabase: SupabaseClient,
  input: {
    workspaceId: string;
    name: string;
    url: string;
    eventTypes: string[];
    createdBy: string;
  },
  deps: SendDeps = {},
): Promise<{ webhook: ContentWebhook; secret: string }> {
  const name = input.name.trim();
  if (!name) throw new Error("Webhook name is required");
  if (name.length > 200) throw new Error("Webhook name must be 200 characters or fewer");

  const url = input.url.trim();
  await validateWebhookUrl(url, deps);

  const eventTypes = input.eventTypes.filter((e) =>
    (SUPPORTED_EVENT_TYPES as readonly string[]).includes(e),
  );
  if (eventTypes.length === 0) {
    throw new Error("At least one valid event type is required");
  }

  const secret = generateSecret();

  const { data, error } = await supabase
    .from("content_webhooks")
    .insert({
      workspace_id: input.workspaceId,
      name,
      url,
      secret,
      event_types: eventTypes,
      created_by: input.createdBy,
    })
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message ?? "Failed to create webhook");
  }
  return { webhook: data as ContentWebhook, secret };
}

export async function listWebhooks(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<Omit<ContentWebhook, "secret">[]> {
  const { data } = await supabase
    .from("content_webhooks")
    .select("id, workspace_id, name, url, event_types, status, created_by, created_at, updated_at")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  return (data ?? []) as Omit<ContentWebhook, "secret">[];
}

export interface UpdateWebhookPatch {
  name?: string;
  url?: string;
  eventTypes?: string[];
  status?: "active" | "disabled";
}

export async function updateWebhook(
  supabase: SupabaseClient,
  webhookId: string,
  patch: UpdateWebhookPatch,
  deps: SendDeps = {},
): Promise<ContentWebhook> {
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n) throw new Error("Webhook name is required");
    if (n.length > 200) throw new Error("Webhook name must be 200 characters or fewer");
    update.name = n;
  }
  if (patch.url !== undefined) {
    await validateWebhookUrl(patch.url.trim(), deps);
    update.url = patch.url.trim();
  }
  if (patch.eventTypes !== undefined) {
    const filtered = patch.eventTypes.filter((e) =>
      (SUPPORTED_EVENT_TYPES as readonly string[]).includes(e),
    );
    if (filtered.length === 0) {
      throw new Error("At least one valid event type is required");
    }
    update.event_types = filtered;
  }
  if (patch.status !== undefined) {
    update.status = patch.status;
  }
  const { data, error } = await supabase
    .from("content_webhooks")
    .update(update)
    .eq("id", webhookId)
    .select()
    .single();
  if (error || !data) throw new Error(error?.message ?? "Failed to update webhook");
  return data as ContentWebhook;
}

export async function deleteWebhook(
  supabase: SupabaseClient,
  webhookId: string,
): Promise<void> {
  const { error } = await supabase
    .from("content_webhooks")
    .delete()
    .eq("id", webhookId);
  if (error) throw new Error(error.message);
}

// ─── Delivery list ──────────────────────────────────────────────────────────

export async function listRecentDeliveries(
  supabase: SupabaseClient,
  webhookId: string,
  limit: number = 20,
): Promise<ContentWebhookDeliverySummary[]> {
  const { data } = await supabase
    .from("content_webhook_deliveries")
    .select(DELIVERY_SUMMARY_COLUMNS)
    .eq("webhook_id", webhookId)
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data ?? []) as ContentWebhookDeliverySummary[];
}

// ─── Dispatch ───────────────────────────────────────────────────────────────

/**
 * Fire-and-forget dispatch. Finds all active webhooks for the workspace
 * that match the given event_type, POSTs to each with HMAC signature,
 * and records delivery rows. This function does NOT await the HTTP
 * calls — callers should not block on webhook delivery.
 */
export function dispatchEvent(
  supabase: SupabaseClient,
  workspaceId: string,
  eventType: string,
  payload: Record<string, unknown>,
): void {
  // Fire-and-forget: kick off async work without blocking the caller.
  void dispatchEventAsync(supabase, workspaceId, eventType, payload);
}

/** The awaited form of dispatchEvent. Never throws. */
export async function dispatchEventAsync(
  supabase: SupabaseClient,
  workspaceId: string,
  eventType: string,
  payload: Record<string, unknown>,
  deps: SendDeps = {},
): Promise<void> {
  try {
    const { data: webhooks } = await supabase
      .from("content_webhooks")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("status", "active")
      .contains("event_types", [eventType]);
    if (!webhooks || webhooks.length === 0) return;

    const timestamp = new Date().toISOString();
    const body = { event_type: eventType, timestamp, payload };
    const bodyJson = JSON.stringify(body);

    await Promise.allSettled(
      (webhooks as ContentWebhook[]).map((wh) =>
        deliverWebhook(supabase, wh, eventType, bodyJson, timestamp, payload, deps),
      ),
    );
  } catch (err) {
    logger.error(
      { workspaceId, eventType, err: err instanceof Error ? err.message : String(err) },
      "content webhook dispatch error",
    );
  }
}

/** One signed POST through the outbound policy. Never throws. */
function postSigned(
  webhook: Pick<ContentWebhook, "url" | "secret">,
  timestamp: string,
  bodyJson: string,
  deps: SendDeps,
): Promise<OutboundResult> {
  const signature = signBody(webhook.secret, timestamp, bodyJson);
  return sendOutbound(
    webhook.url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ContextStore-Signature": `v1=${signature}`,
        "X-ContextStore-Timestamp": timestamp,
      },
      body: bodyJson,
    },
    policyDeps(deps),
  );
}

function outcomeColumns(result: OutboundResult): {
  delivered: boolean;
  response_status: number | null;
  response_body: string;
} {
  return result.kind === "response"
    ? { delivered: result.ok, response_status: result.status, response_body: result.reason }
    : { delivered: false, response_status: null, response_body: result.reason };
}

async function deliverWebhook(
  supabase: SupabaseClient,
  webhook: ContentWebhook,
  eventType: string,
  bodyJson: string,
  timestamp: string,
  payload: Record<string, unknown>,
  deps: SendDeps,
): Promise<void> {
  // Create a delivery row first so we always have a trace.
  const { data: deliveryRow } = await supabase
    .from("content_webhook_deliveries")
    .insert({
      webhook_id: webhook.id,
      event_type: eventType,
      payload,
      status: "pending",
      attempts: 1,
    })
    .select("id")
    .single();
  const deliveryId = (deliveryRow as { id?: string } | null)?.id;

  const result = await postSigned(webhook, timestamp, bodyJson, deps);
  const { delivered, response_status, response_body } = outcomeColumns(result);

  if (deliveryId) {
    // A first failure stays pending with a retry due in 30s; the retry sweep
    // owns the backoff and the final "failed".
    await supabase
      .from("content_webhook_deliveries")
      .update({
        status: delivered ? "delivered" : "pending",
        response_status,
        response_body,
        attempts: 1,
        next_retry_at: delivered ? null : new Date(Date.now() + 30_000).toISOString(),
      })
      .eq("id", deliveryId);
  }

  logger.info(
    { webhookId: webhook.id, eventType, delivered, responseStatus: response_status },
    "content webhook delivery",
  );
}

// ─── Test event ─────────────────────────────────────────────────────────────

/**
 * Dispatch a one-off synthetic "test.event" to a specific webhook so the
 * admin can verify their endpoint receives signed payloads correctly.
 *
 * Differences from `dispatchEvent`:
 *   - Targets a single webhook by id (not all matching subscribers).
 *   - Ignores the webhook's `event_types` subscription list (always sent).
 *   - Refuses disabled webhooks so behaviour mirrors production — a
 *     disabled hook would not receive live traffic either. Callers
 *     must re-enable first.
 *   - Payload is flagged with `is_test: true` so the deliveries row is
 *     identifiable without a schema change.
 *   - On failure we record the attempt but do NOT schedule a retry
 *     (`next_retry_at` stays null) and set final status to "failed".
 *     This keeps the test out of the retry budget and avoids the
 *     retry sweep touching it.
 *   - This call is awaited (not fire-and-forget) so the caller can
 *     surface success/failure to the UI.
 */
export async function sendTestEvent(
  supabase: SupabaseClient,
  input: { workspaceId: string; webhookId: string },
  deps: SendDeps = {},
): Promise<{ delivered: boolean; responseStatus: number | null; reason: string }> {
  const { data: webhook, error } = await supabase
    .from("content_webhooks")
    .select("*")
    .eq("id", input.webhookId)
    .eq("workspace_id", input.workspaceId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!webhook) throw new Error("Webhook not found");

  const wh = webhook as ContentWebhook;
  if (wh.status === "disabled") {
    throw new Error("Re-enable the webhook before sending a test event");
  }

  const timestamp = new Date().toISOString();
  const eventType = "test.event";
  const payload: Record<string, unknown> = {
    is_test: true,
    message: "This is a test event from Context Store",
    workspace_id: input.workspaceId,
    webhook_id: wh.id,
  };
  const bodyJson = JSON.stringify({ event_type: eventType, timestamp, payload });

  // Record delivery row first so we always have a trace. Mark is_test in
  // the payload (no schema change required).
  const { data: deliveryRow } = await supabase
    .from("content_webhook_deliveries")
    .insert({
      webhook_id: wh.id,
      event_type: eventType,
      payload,
      status: "pending",
      attempts: 1,
    })
    .select("id")
    .single();
  const deliveryId = (deliveryRow as { id?: string } | null)?.id;

  const result = await postSigned(wh, timestamp, bodyJson, deps);
  const { delivered, response_status, response_body } = outcomeColumns(result);

  if (deliveryId) {
    // Test events never retry: we finalize status immediately with
    // next_retry_at=null so the retry sweep won't pick this row up.
    await supabase
      .from("content_webhook_deliveries")
      .update({
        status: delivered ? "delivered" : "failed",
        response_status,
        response_body,
        attempts: 1,
        next_retry_at: null,
      })
      .eq("id", deliveryId);
  }

  logger.info(
    { webhookId: wh.id, eventType, delivered, responseStatus: response_status, isTest: true },
    "content webhook test delivery",
  );

  return { delivered, responseStatus: response_status, reason: response_body };
}

// ─── Retry ──────────────────────────────────────────────────────────────────

/**
 * Retry pending deliveries that are due. Run by the retry-content-webhooks
 * Inngest cron (and the bearer-protected /api/internal/webhook_retry).
 * Respects MAX_ATTEMPTS — deliveries that have exhausted retries are
 * permanently marked 'failed'.
 */
export async function retryFailedDeliveries(
  supabase: SupabaseClient,
  deps: SendDeps = {},
): Promise<{ retried: number; permanentlyFailed: number }> {
  const now = new Date().toISOString();
  const { data: pending } = await supabase
    .from("content_webhook_deliveries")
    .select("id, event_type, payload, attempts, content_webhooks!inner(id, url, secret, status)")
    .eq("status", "pending")
    .lte("next_retry_at", now)
    .limit(100);

  let retried = 0;
  let permanentlyFailed = 0;

  type DueRow = Pick<ContentWebhookDelivery, "id" | "event_type" | "payload" | "attempts"> & {
    content_webhooks: WebhookTarget | WebhookTarget[];
  };
  type WebhookTarget = Pick<ContentWebhook, "id" | "url" | "secret" | "status">;

  for (const row of (pending ?? []) as unknown as DueRow[]) {
    const wh = Array.isArray(row.content_webhooks) ? row.content_webhooks[0] : row.content_webhooks;
    if (!wh) continue;
    const newAttempt = row.attempts + 1;

    if (newAttempt > MAX_ATTEMPTS || wh.status === "disabled") {
      // Max attempts exhausted or webhook disabled — permanently fail.
      await supabase
        .from("content_webhook_deliveries")
        .update({ status: "failed", attempts: newAttempt, next_retry_at: null })
        .eq("id", row.id);
      permanentlyFailed++;
      continue;
    }

    const timestamp = new Date().toISOString();
    const bodyJson = JSON.stringify({
      event_type: row.event_type,
      timestamp,
      payload: row.payload,
    });
    const result = await postSigned(wh, timestamp, bodyJson, deps);
    const { delivered, response_status, response_body } = outcomeColumns(result);

    const update: Record<string, unknown> = {
      status: delivered ? "delivered" : "pending",
      response_status,
      response_body,
      attempts: newAttempt,
    };

    if (!delivered) {
      if (newAttempt >= MAX_ATTEMPTS) {
        update.status = "failed";
        update.next_retry_at = null;
        permanentlyFailed++;
      } else {
        // Exponential backoff: 30s, 120s, 480s, ...
        const backoffMs = 30_000 * Math.pow(4, newAttempt - 1);
        update.next_retry_at = new Date(Date.now() + backoffMs).toISOString();
      }
    } else {
      update.next_retry_at = null;
      retried++;
    }

    await supabase
      .from("content_webhook_deliveries")
      .update(update)
      .eq("id", row.id);
  }

  return { retried, permanentlyFailed };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Generate a 32-byte random secret, hex-encoded (64 chars). */
export function generateSecret(): string {
  return randomBytes(32).toString("hex");
}

/**
 * HMAC-SHA256 signature over `${timestamp}.${bodyJson}` using the
 * webhook's secret.
 */
export function signBody(secret: string, timestamp: string, bodyJson: string): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${bodyJson}`)
    .digest("hex");
}

/**
 * The outbound policy at registration: https only, and the host must resolve
 * only to public addresses. Delivery checks again, so a later DNS change
 * cannot reopen the hole.
 */
async function validateWebhookUrl(raw: string, deps: SendDeps): Promise<void> {
  const check = await checkOutboundUrl(raw, policyDeps(deps));
  if (!check.ok) throw new Error(`Webhook URL ${check.reason}`);
}
