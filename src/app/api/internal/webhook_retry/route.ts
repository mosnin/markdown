import { createHash, timingSafeEqual } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { retryFailedDeliveries } from "@/server/services/content_webhook_service";

export const runtime = "nodejs";

/**
 * POST /api/internal/webhook_retry
 *
 * Cron endpoint that retries failed content webhook deliveries.
 * Authenticated via the platform-level `WEBHOOK_RETRY_CRON_TOKEN` env
 * var. Callers pass the token in the `Authorization: Bearer <token>`
 * header.
 *
 * The retry-content-webhooks Inngest cron already runs the sweep every
 * five minutes; this endpoint is for an operator or an external scheduler
 * that wants to run it on demand. It is idempotent: retries are gated by
 * next_retry_at and max attempt counts.
 *
 * Response shape: `{ ok, retried, permanently_failed }`.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.WEBHOOK_RETRY_CRON_TOKEN;
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: "WEBHOOK_RETRY_CRON_TOKEN not configured" },
      { status: 500 },
    );
  }
  const auth = req.headers.get("authorization") ?? "";
  const presented = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : "";
  if (!presented || !sameToken(presented, secret)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  const admin = createAdminClient();
  const result = await retryFailedDeliveries(admin);

  return NextResponse.json({
    ok: true,
    retried: result.retried,
    permanently_failed: result.permanentlyFailed,
  });
}

/** Constant-time comparison of two tokens of any length. */
function sameToken(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}
