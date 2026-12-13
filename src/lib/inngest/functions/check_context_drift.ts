/**
 * The context ledger's later look: a couple of minutes after an agent records
 * what it believed, compare it with the Admetos Graph (src/server/services/
 * context_ledger_service.ts `checkDrift`). The wait lets the bus index the
 * changes that happened before the decision. A drifted record queues
 * drift.detected in the outbox in the same transaction as its results.
 */
import { inngest } from "@/lib/inngest/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { DRIFT_CHECK_DELAY, checkDrift } from "@/server/services/context_ledger_service";

export const checkContextDrift = inngest.createFunction(
  {
    id: "check-context-drift",
    name: "Compare an agent's beliefs with the Admetos Graph",
    retries: 2,
  },
  { event: "poggle/context.check" },
  async ({ event, step }) => {
    await step.sleep("let the bus catch up", DRIFT_CHECK_DELAY);
    const { workspaceId, recordId } = event.data;
    return step.run("check drift", async () => {
      const result = await checkDrift(createAdminClient(), { workspaceId, userId: null, clientId: null }, recordId);
      return { status: result.status, counts: result.counts };
    });
  },
);
