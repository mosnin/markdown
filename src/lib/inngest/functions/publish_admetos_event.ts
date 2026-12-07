/**
 * Publish one Poggle change to the Admetos event bus.
 *
 * Sent by `scheduleAdmetosEvent` (src/server/services/admetos_bus_service.ts)
 * only when the bus is configured, with the originating request's
 * traceparent when it had one: every call here is a child span of it. Reads the record as it is now, so the card
 * never carries a stale title, re-reads the workspace's org so a record never
 * goes out under an org its owner has left, and builds an envelope whose id
 * is derived from the change: a retry is a no-op on the bus.
 *
 * A transient failure (bus or token endpoint down, 5xx, 429) throws, so
 * Inngest retries with its backoff. A refusal (no installation, a 4xx) is an
 * answer, not an outage: it is logged and dropped.
 */
import { inngest } from "@/lib/inngest/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { continuingTrace } from "@/lib/admetos/trace";
import {
  BusTokenCache,
  admetosBusConfig,
  buildEnvelope,
  publishToBus,
} from "@/lib/admetos/bus";
import {
  admetosOrgForWorkspace,
  admetosSnapshot,
} from "@/server/services/admetos_bus_service";

const tokens = new BusTokenCache();

export const publishAdmetosEvent = inngest.createFunction(
  {
    id: "publish-admetos-event",
    name: "Publish a change to the Admetos event bus",
    retries: 3,
  },
  { event: "admetos/publish" },
  async ({ event }) => {
    const cfg = admetosBusConfig();
    if (!cfg) return { skipped: "bus not configured" };
    const admin = createAdminClient();
    const orgId = await admetosOrgForWorkspace(admin, event.data.workspaceId);
    if (!orgId) return { skipped: "workspace has no Admetos org" };
    const change = await admetosSnapshot(admin, event.data);
    if (!change) return { skipped: "record gone or not publishable" };

    const envelope = await buildEnvelope(change, orgId);
    // Continue the trace of the request that made the change, when it had one.
    const fetch = continuingTrace(event.data.traceparent);
    const outcome = await publishToBus(envelope, cfg, { fetch, now: Date.now, cache: tokens });
    if (outcome.kind === "retry") {
      throw new Error(`admetos bus: ${outcome.reason}`);
    }
    if (outcome.kind === "dropped") {
      logger.warn(
        { type: envelope.type, id: envelope.id, orgId, reason: outcome.reason },
        "admetos bus: dropped",
      );
      return { dropped: outcome.reason };
    }
    return { published: envelope.id };
  },
);
