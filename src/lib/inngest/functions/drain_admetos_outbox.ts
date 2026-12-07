/**
 * Drains the Admetos outbox (src/server/services/admetos_outbox_service.ts).
 *
 * Runs every minute. Sends every row that is due: one the fast path never
 * reached (the process died after the change committed, Inngest was down)
 * and one whose earlier send failed and has backed off. Each row is claimed
 * with a conditional update before it is sent, so overlapping runs never
 * send one row twice, and a resend carries the same CloudEvents id. Rows
 * that run out of attempts stay as dead letters with an error logged.
 *
 * Then prunes rows sent more than seven days ago.
 */
import { inngest } from "@/lib/inngest/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { admetosFetch } from "@/lib/admetos/trace";
import { admetosBusConfig } from "@/lib/admetos/bus";
import {
  busTokens,
  drainAdmetosOutbox as drain,
  pruneAdmetosOutbox,
} from "@/server/services/admetos_outbox_service";

export const drainAdmetosOutbox = inngest.createFunction(
  { id: "drain-admetos-outbox", name: "Send what the Admetos outbox still owes the bus" },
  { cron: "* * * * *" },
  async ({ step }) => {
    const sent = await step.run("send-due-rows", () => {
      const cfg = admetosBusConfig();
      return drain(
        createAdminClient(),
        cfg ? { cfg, fetch: admetosFetch, now: Date.now, cache: busTokens } : null,
      );
    });
    const pruned = await step.run("prune-sent-rows", () => pruneAdmetosOutbox(createAdminClient()));
    return { ...sent, pruned };
  },
);
