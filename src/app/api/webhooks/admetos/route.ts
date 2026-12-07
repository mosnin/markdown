import { NextResponse, type NextRequest } from "next/server";

import { admetosConsumerConfig, MAX_BODY_BYTES, receiveDelivery, WEBHOOK_SIGNATURE_HEADER } from "@/lib/admetos/inbound";
import { supabaseInboundStore } from "@/lib/admetos/inbound_store";
import { traceIdOf, traceparent } from "@/lib/admetos/trace";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Deliveries from the Admetos event bus (src/lib/admetos/inbound.ts). 404
 * while consuming is off, 401 for any signature it refuses (no detail), 204
 * once applied or acknowledged, 500 on database trouble so the bus retries.
 * The bus's traceparent is continued: the log lines carry its trace id.
 */
export async function POST(request: NextRequest) {
  const cfg = admetosConsumerConfig();
  if (!cfg) return new NextResponse(null, { status: 404 });
  const trace = traceparent(request.headers.get("traceparent"));
  const trace_id = traceIdOf(trace);
  const headers = { "Cache-Control": "no-store" };
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413, headers });
  try {
    const result = await receiveDelivery(cfg, supabaseInboundStore(createAdminClient()), raw, request.headers.get(WEBHOOK_SIGNATURE_HEADER));
    if (result.status === 401) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers });
    if (result.status === 404) return new NextResponse(null, { status: 404 });
    if (result.outcome === "applied" && result.userId) {
      // The audit trail is in the database (audit_events); this line is for operators. Ids only.
      console.info("[admetos/webhook] member change applied", { userId: result.userId, trace_id });
    }
    return new NextResponse(null, { status: 204, headers });
  } catch (error) {
    console.error("[admetos/webhook]", error instanceof Error ? error.message : error, { trace_id });
    return NextResponse.json({ error: "server_error" }, { status: 500, headers });
  }
}
