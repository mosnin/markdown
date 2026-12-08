import type { SupabaseClient } from "@supabase/supabase-js";

import type { ApplyResult, InboundStore } from "./inbound";
import type { SubscriptionStore } from "./subscriptions";

/**
 * The production stores for consuming the bus, over the service-role client.
 * The tables are closed to every other role; applying an event is one SQL
 * function so the dedupe row and the change commit together.
 */

function fail(what: string, error: { message?: string } | null): never {
  throw new Error(`[admetos] ${what} failed${error?.message ? `: ${error.message}` : ""}`);
}

export function supabaseInboundStore(admin: SupabaseClient): InboundStore {
  return {
    async sealedSecrets(orgId) {
      const { data, error } = await admin.from("admetos_subscriptions").select("id, sealed_secret").eq("org_id", orgId);
      if (error) fail("sealedSecrets", error);
      return ((data ?? []) as Array<{ id: string; sealed_secret: string }>).map((r) => ({
        subscriptionId: r.id,
        sealedSecret: r.sealed_secret,
      }));
    },

    async apply({ issuer, orgId, eventId, type, change }) {
      const { data, error } =
        change.kind === "erased"
          ? await admin.rpc("admetos_apply_person_erased", {
              p_issuer: issuer,
              p_org_id: orgId,
              p_event_id: eventId,
              p_type: type,
              p_subject: change.subject,
            })
          : await admin.rpc("admetos_apply_member_event", {
              p_issuer: issuer,
              p_org_id: orgId,
              p_event_id: eventId,
              p_type: type,
              p_subject: change.subject,
              p_kind: change.kind,
              p_role: change.role,
              p_reason: change.kind === "removed" ? change.reason : "",
            });
      if (error) fail("apply", error);
      const r = (data ?? {}) as { outcome?: string; user_id?: string; memberships?: number; sessions?: number; erased?: boolean };
      if (r.outcome !== "applied" && r.outcome !== "duplicate" && r.outcome !== "no_member") fail("apply", { message: "unexpected result" });
      const out: ApplyResult = { outcome: r.outcome };
      if (r.user_id) out.userId = r.user_id;
      if (typeof r.memberships === "number") out.memberships = r.memberships;
      if (typeof r.sessions === "number") out.sessions = r.sessions;
      if (typeof r.erased === "boolean") out.erased = r.erased;
      return out;
    },

    async applyLifecycle({ issuer, orgId, eventId, type, change, now }) {
      const { data, error } =
        change.kind === "org_ended"
          ? await admin.rpc("admetos_apply_org_ended", {
              p_issuer: issuer,
              p_org_id: orgId,
              p_event_id: eventId,
              p_type: type,
              p_reason: change.reason,
            })
          : await admin.rpc("admetos_apply_agent_change", {
              p_org_id: orgId,
              p_event_id: eventId,
              p_type: type,
              p_kind: change.kind,
              p_agent_id: change.agentId,
              p_block: change.kind === "agent_stopped" ? change.block : null,
              // An event without a usable time counts as now.
              p_at: new Date(change.at ?? now).toISOString(),
            });
      if (error) fail("applyLifecycle", error);
      const r = (data ?? {}) as { outcome?: string; sessions?: number };
      if (r.outcome !== "applied" && r.outcome !== "duplicate" && r.outcome !== "unchanged") {
        fail("applyLifecycle", { message: "unexpected result" });
      }
      return { outcome: r.outcome, ...(typeof r.sessions === "number" ? { sessions: r.sessions } : {}) };
    },

    async record({ orgId, eventId, type }) {
      const { error } = await admin
        .from("admetos_inbound_events")
        .upsert({ org_id: orgId, event_id: eventId, type: type.slice(0, 200) }, { onConflict: "org_id,event_id", ignoreDuplicates: true });
      if (error) fail("record", error);
    },
  };
}

export function supabaseSubscriptionStore(admin: SupabaseClient): SubscriptionStore {
  return {
    async held(orgId) {
      const { data, error } = await admin.from("admetos_subscriptions").select("id, filter, endpoint").eq("org_id", orgId);
      if (error) fail("held", error);
      return ((data ?? []) as Array<{ id: string; filter: string; endpoint: string }>).map((r) => ({
        subscriptionId: r.id,
        filter: r.filter,
        endpoint: r.endpoint,
      }));
    },
    async store(row) {
      const { error } = await admin.from("admetos_subscriptions").insert({
        id: row.subscriptionId,
        org_id: row.orgId,
        filter: row.filter,
        endpoint: row.endpoint,
        sealed_secret: row.sealedSecret,
      });
      if (error) fail("store", error);
    },
    async forget(orgId, subscriptionId) {
      const { error } = await admin.from("admetos_subscriptions").delete().eq("org_id", orgId).eq("id", subscriptionId);
      if (error) fail("forget", error);
    },
  };
}
