import { RelayEvidenceError } from "@/server/domain/errors/relay_evidence_error";
import { withApiHandler } from "./with_api_handler";
import { RepositoryError } from "@/server/domain/errors";
import { apiError } from "@/lib/api/response";

// Keep database diagnostics out of relay clients. A failed reply cannot establish delivery.
export function withRelayHandler(handler: Parameters<typeof withApiHandler>[0]) {
  return withApiHandler(async (request, context) => {
    try {
      return await handler(request, context);
    } catch (error) {
      if (error instanceof RelayEvidenceError) return apiError(error.code, error.message, 409);
      if (error instanceof RepositoryError)
        return apiError("relay_unconfirmed", "Relay request unconfirmed. Check the original session.", 500);
      throw error;
    }
  });
}

export function hasOneSession(body: { session_id?: string; session?: unknown }) {
  if (!body || typeof body !== "object") return false;
  return body.session_id !== undefined
    ? typeof body.session_id === "string" && !!body.session_id.trim() && body.session === undefined
    : !!body.session && typeof body.session === "object" && !Array.isArray(body.session);
}
