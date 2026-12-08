import type { SupabaseClient } from "@supabase/supabase-js";

import { ACCOUNT_LINKED_ELSEWHERE, type AdmetosRepo, type LinkResult, type SessionRow } from "./core";

/**
 * The production `AdmetosRepo`, over the service-role client. The admetos_*
 * tables are closed to every other role; linking and revocation run as one
 * SQL function each so they are atomic.
 */

type SessionRecord = {
  id: string;
  user_id: string;
  issuer: string;
  subject: string;
  sid: string | null;
  expires_at: string;
  revoked_at: string | null;
};

function toSession(r: SessionRecord): SessionRow {
  return {
    id: r.id,
    userId: r.user_id,
    issuer: r.issuer,
    subject: r.subject,
    sid: r.sid,
    expiresAt: Date.parse(r.expires_at),
    revokedAt: r.revoked_at ? Date.parse(r.revoked_at) : null,
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function fail(what: string, error: { message?: string } | null): never {
  throw new Error(`[admetos] ${what} failed${error?.message ? `: ${error.message}` : ""}`);
}

export function supabaseRepo(admin: SupabaseClient): AdmetosRepo {
  return {
    async findIdentity(issuer, subject) {
      const { data, error } = await admin
        .from("admetos_identities")
        .select("user_id, erased_at")
        .eq("issuer", issuer)
        .eq("subject", subject)
        .maybeSingle();
      if (error) fail("findIdentity", error);
      return data ? { userId: data.user_id as string, erased: data.erased_at !== null } : null;
    },

    async orgEnd(orgId) {
      const { data, error } = await admin.from("admetos_org_ends").select("reason").eq("org_id", orgId).maybeSingle();
      if (error) fail("orgEnd", error);
      const reason = (data as { reason?: string } | null)?.reason;
      return reason === "installation_removed" || reason === "organization_deleted" ? reason : null;
    },

    async reinstalled(orgId) {
      const { error } = await admin
        .from("admetos_org_ends")
        .delete()
        .eq("org_id", orgId)
        .eq("reason", "installation_removed");
      if (error) fail("reinstalled", error);
    },

    async usersByEmail(email) {
      const { data, error } = await admin.rpc("admetos_users_by_email", { p_email: email });
      if (error) fail("usersByEmail", error);
      return ((data ?? []) as unknown[]).map(String);
    },

    async linkExisting(issuer, subject, userId) {
      const { data, error } = await admin.rpc("admetos_link_existing", {
        p_issuer: issuer,
        p_subject: subject,
        p_user_id: userId,
      });
      if (error) fail("linkExisting", error);
      if (data === "linked" || data === "identity_exists" || data === ACCOUNT_LINKED_ELSEWHERE) return data as LinkResult;
      fail("linkExisting", { message: `unexpected result ${String(data)}` });
    },

    async createUser({ email, name }) {
      const { data, error } = await admin.auth.admin.createUser({
        email,
        email_confirm: true,
        user_metadata: { full_name: name },
        app_metadata: { provider: "admetos" },
      });
      if (error || !data.user) fail("createUser", error);
      return data.user.id;
    },

    async insertIdentity({ issuer, subject, userId }) {
      const { error } = await admin
        .from("admetos_identities")
        .insert({ issuer, subject, user_id: userId, linked_existing: false });
      if (!error) return true;
      if (error.code === "23505") return false;
      fail("insertIdentity", error);
    },

    async admitMembership(issuer, orgId, subject, version) {
      const { data, error } = await admin.rpc("admetos_admit_membership", {
        p_issuer: issuer,
        p_org_id: orgId,
        p_subject: subject,
        p_version: version ?? null,
      });
      if (error) fail("admitMembership", error);
      return data === true;
    },

    async syncOrg(userId, org, now) {
      const { error } = await admin
        .from("admetos_identities")
        .update({ org_id: org.id, org_slug: org.slug, org_name: org.name, org_role: org.role, org_synced_at: iso(now) })
        .eq("user_id", userId);
      if (error) fail("syncOrg", error);
    },

    async insertSession(row) {
      const { data, error } = await admin
        .from("admetos_sessions")
        .insert({
          token_hash: row.tokenHash,
          user_id: row.userId,
          issuer: row.issuer,
          subject: row.subject,
          sid: row.sid,
          expires_at: iso(row.expiresAt),
        })
        .select("id")
        .single();
      if (error || !data) fail("insertSession", error);
      return data.id as string;
    },

    async sessionByTokenHash(tokenHash) {
      const { data, error } = await admin
        .from("admetos_sessions")
        .select("id, user_id, issuer, subject, sid, expires_at, revoked_at")
        .eq("token_hash", tokenHash)
        .maybeSingle();
      if (error) fail("sessionByTokenHash", error);
      return data ? toSession(data as SessionRecord) : null;
    },

    async revokeSession(id, now) {
      const { error } = await admin
        .from("admetos_sessions")
        .update({ revoked_at: iso(now) })
        .eq("id", id)
        .is("revoked_at", null);
      if (error) fail("revokeSession", error);
    },

    async revokeSessions({ issuer, sid, subject }, now) {
      let query = admin.from("admetos_sessions").update({ revoked_at: iso(now) }).eq("issuer", issuer).is("revoked_at", null);
      if (sid) {
        query = query.eq("sid", sid);
        if (subject) query = query.eq("subject", subject);
      } else if (subject) {
        query = query.eq("subject", subject);
      } else {
        return 0;
      }
      const { data, error } = await query.select("id");
      if (error) fail("revokeSessions", error);
      return (data ?? []).length;
    },

    async consumeJti({ issuer, jti, expiresAt }) {
      const { data, error } = await admin.rpc("admetos_consume_logout_jti", {
        p_issuer: issuer,
        p_jti: jti,
        p_expires_at: iso(expiresAt),
      });
      if (error) fail("consumeJti", error);
      return data === true;
    },
  };
}

/** Turns on the database's identity gate. Idempotent; a no-op once on. */
export async function enforceAdmetosOnly(admin: SupabaseClient): Promise<void> {
  const { error } = await admin
    .from("identity_settings")
    .update({ admetos_only: true, updated_at: new Date().toISOString() })
    .eq("id", true)
    .eq("admetos_only", false);
  if (error) fail("enforceAdmetosOnly", error);
}
