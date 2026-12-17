import { type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveRelayAuth } from "@/server/auth/relay_auth";
import { withRelayHandler, hasOneSession } from "@/server/api/with_relay_handler";
import {
  apiOk,
  E_BAD_REQUEST,
  E_INSUFFICIENT_SCOPE,
  E_UNAUTHORIZED,
} from "@/lib/api/response";
import {
  ingestEvents,
  validateRelayBatch,
  openOrResumeSession,
  type IngestEventRequest,
  type OpenSessionRequest,
} from "@/server/services/session_ingest_service";

import { withRelayReceipt } from "@/server/services/relay_receipt";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/relay/events
 *
 * The ingest endpoint. Everything a hook observes arrives here.
 *
 * Body, either form:
 *
 *   { "session_id": "<uuid>", "events": [ ... ] }
 *   { "session": { project, external_id, ... }, "events": [ ... ] }
 *
 * The second form opens-or-resumes the session in the same round trip, which
 * is what the hook shims use: a PostToolUse hook has no way to know whether
 * the SessionStart hook ran, or whether its POST succeeded, and one request is
 * cheaper than two on a path that runs after every tool call.
 *
 * Idempotency: give each event a `client_event_id`. Replays are dropped
 * server-side without consuming a sequence number, so a hook can spool events
 * to disk and re-send the whole spool after the agent process was killed
 * mid-flight — which is exactly what happens at a usage cap.
 *
 * Auth: relay key, or OAuth token with `relay:write`.
 */
export const POST = withRelayHandler(async (request: NextRequest) => {
  const ctx = await resolveRelayAuth(request);
  if (!ctx) return E_UNAUTHORIZED();
  if (!ctx.canWrite) return E_INSUFFICIENT_SCOPE("relay:write");

  let body: {
    receipt_nonce?: string;
    session_id?: string;
    session?: OpenSessionRequest;
    expected_session?: OpenSessionRequest;
    events?: IngestEventRequest[];
  };
  try {
    body = await request.json();
  } catch {
    return E_BAD_REQUEST("Request body must be valid JSON");
  }

  if (!hasOneSession(body)) return E_BAD_REQUEST("Specify exactly one session or session_id.");

  if (body.expected_session !== undefined && !body.session_id)
    return E_BAD_REQUEST("expected_session requires a cached session_id.");
  validateRelayBatch(body.events);
  if (body.receipt_nonce !== undefined) {
    if (typeof body.receipt_nonce !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.receipt_nonce) ||
        body.events.some(event => !event.client_event_id)) {
      return E_BAD_REQUEST("A receipt requires a UUID v4 nonce and keyed events.");
    }
  }

  const admin = createAdminClient();

  let sessionId = body.session_id;
  if (!sessionId) {
    if (!body.session) {
      return E_BAD_REQUEST("Either session_id or session must be provided");
    }
    const { session } = await openOrResumeSession(
      admin,
      ctx.workspaceId,
      body.session
    );
    sessionId = session.id;
  }

  const result = await ingestEvents(
    admin,
    ctx.workspaceId,
    sessionId,
    body.events,
    body.expected_session,
  );

  return apiOk(withRelayReceipt({ ...body, events: body.events }, result), 202);
});
