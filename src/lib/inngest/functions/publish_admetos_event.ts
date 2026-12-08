/**
 * The fast path for one change on the Admetos event bus.
 *
 * Sent by `scheduleAdmetosEvent` (src/server/services/admetos_bus_service.ts)
 * once the change's outbox row is committed, with the originating request's
 * traceparent kept on the row: every call here is a child span of it. Sends
 * that row if nobody has tried it yet (src/server/services/
 * admetos_outbox_service.ts `publishFromOutbox`) and otherwise does nothing.
 *
 * No Inngest retries: a failed send leaves the row backed off in the outbox
 * and the drain (drain_admetos_outbox.ts) owns every retry, so one row is
 * never sent by two retry schedules.
 */
import { inngest } from "@/lib/inngest/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { admetosFetch } from "@/lib/admetos/trace";
import { admetosBusConfig } from "@/lib/admetos/bus";
import { busTokens, publishFromOutbox } from "@/server/services/admetos_outbox_service";

export const publishAdmetosEvent = inngest.createFunction(
  {
    id: "publish-admetos-event",
    name: "Publish a change to the Admetos event bus",
    retries: 0,
  },
  { event: "admetos/publish" },
  async ({ event }) => {
    const cfg = admetosBusConfig();
    if (!cfg) return { skipped: "bus not configured" };
    const { workspaceId, event: change, recordId } = event.data;
    const result = await publishFromOutbox(
      createAdminClient(),
      { workspaceId, event: change, recordId },
      { cfg, fetch: admetosFetch, now: Date.now, cache: busTokens },
    );
    return { result };
  },
);
