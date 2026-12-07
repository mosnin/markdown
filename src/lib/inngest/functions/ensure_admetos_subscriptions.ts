/**
 * Keeps Poggle's Admetos bus subscriptions in place (src/lib/admetos/subscriptions.ts).
 *
 * Runs hourly. Every org an identity link records that lacks a subscription
 * for a consumed type gets `ensureSubscriptions`; a complete org costs one
 * query. Inert unless consuming is configured.
 */
import { inngest } from "@/lib/inngest/client";
import { admetosConsumerConfig, CONSUMED_EVENT_TYPES } from "@/lib/admetos/inbound";
import { supabaseSubscriptionStore } from "@/lib/admetos/inbound_store";
import { ensureSubscriptions, subscriptionTokens, webhookEndpoint } from "@/lib/admetos/subscriptions";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_ORGS_PER_RUN = 25;

export const ensureAdmetosSubscriptions = inngest.createFunction(
  { id: "ensure-admetos-subscriptions", name: "Ensure Admetos bus subscriptions" },
  { cron: "17 * * * *" },
  async ({ step }) => {
    const cfg = admetosConsumerConfig();
    if (!cfg) return { skipped: "not configured" };

    const orgs = await step.run("orgs-missing-subscriptions", async () => {
      const admin = createAdminClient();
      const { data: identities, error } = await admin.from("admetos_identities").select("org_id").not("org_id", "is", null);
      if (error) throw new Error(error.message);
      const { data: subs, error: subError } = await admin.from("admetos_subscriptions").select("org_id, filter");
      if (subError) throw new Error(subError.message);
      const have = new Map<string, Set<string>>();
      for (const s of (subs ?? []) as Array<{ org_id: string; filter: string }>) {
        if (!have.has(s.org_id)) have.set(s.org_id, new Set());
        have.get(s.org_id)!.add(s.filter);
      }
      const all = new Set(((identities ?? []) as Array<{ org_id: string }>).map((r) => r.org_id));
      return [...all].filter((o) => CONSUMED_EVENT_TYPES.some((t) => !have.get(o)?.has(t))).slice(0, MAX_ORGS_PER_RUN);
    });

    const results: Record<string, string> = {};
    for (const org of orgs) {
      results[org] = await step.run(`ensure-${org}`, async () => {
        const r = await ensureSubscriptions(
          cfg,
          {
            fetch,
            now: Date.now,
            cache: subscriptionTokens,
            store: supabaseSubscriptionStore(createAdminClient()),
            endpoint: webhookEndpoint(),
          },
          org,
        );
        return r.ok ? `created ${r.created.length}, kept ${r.kept.length}` : r.reason;
      });
    }
    return results;
  },
);
