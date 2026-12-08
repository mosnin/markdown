/**
 * Retries content webhook deliveries that are due
 * (src/server/services/content_webhook_service.ts `retryFailedDeliveries`).
 *
 * Runs every five minutes. A first failure leaves the delivery pending with
 * a retry due in 30 seconds; this sweep sends it again with backoff and marks
 * it failed after the last attempt. Idempotent: each row is gated by
 * `next_retry_at` and its attempt count.
 */
import { inngest } from "@/lib/inngest/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { retryFailedDeliveries } from "@/server/services/content_webhook_service";

export const retryContentWebhooks = inngest.createFunction(
  { id: "retry-content-webhooks", name: "Retry content webhook deliveries" },
  { cron: "*/5 * * * *" },
  async ({ step }) => {
    return step.run("retry-due-deliveries", () => retryFailedDeliveries(createAdminClient()));
  },
);
