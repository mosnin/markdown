import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { SUPABASE_TOKEN_ISSUER } from "@/lib/admetos/supabase_token";

/**
 * The database half of "Admetos is the only sign-in" is SQL, so these checks
 * read the migrations: the gate accepts only app-minted tokens for a live
 * session, linking revokes rather than deletes, and no table added later
 * escapes the gate.
 */

const DIR = path.resolve(process.cwd(), "supabase/migrations");
const GATE = "20261207000001_admetos_identity.sql";
const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const gateSql = fs.readFileSync(path.join(DIR, GATE), "utf8");

function fn(name: string): string {
  const start = gateSql.indexOf(`FUNCTION public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  return gateSql.slice(start, gateSql.indexOf("$$;", start));
}

describe("identity gate migration", () => {
  it("is off by default and, when on, accepts only a minted token for an active session", () => {
    expect(gateSql).toMatch(/admetos_only\s+boolean\s+NOT NULL DEFAULT false/);
    const gate = fn("identity_token_allowed");
    expect(gate).toContain(`(auth.jwt() ->> 'iss') = '${SUPABASE_TOKEN_ISSUER}'`);
    expect(gate).toContain("s.id::text = (auth.jwt() ->> 'session_id')");
    expect(gate).toContain("s.user_id = auth.uid()");
    expect(gate).toContain("s.revoked_at IS NULL");
    expect(gate).toContain("s.expires_at > now()");
    expect(gate).toContain("banned_until");
  });

  it("puts a restrictive policy on every RLS table and on storage", () => {
    expect(fn("apply_identity_gate")).toContain("AS RESTRICTIVE FOR ALL TO authenticated");
    expect(gateSql).toContain("c.relrowsecurity");
    expect(gateSql).toContain("apply_identity_gate('storage.objects'::regclass)");
  });

  it("revokes or disables every earlier credential on link, deleting nothing", () => {
    const end = fn("admetos_end_account_access");
    for (const target of ["auth.refresh_tokens", "auth.sessions", "auth.users", "public.admetos_sessions", "public.connection_tokens", "public.connections"]) {
      expect(end).toContain(`UPDATE ${target}`);
    }
    expect(end).not.toMatch(/\bDELETE\b/i);
    expect(fn("admetos_link_existing")).toContain("PERFORM public.admetos_end_account_access(p_user_id)");
  });

  it("keeps sign-in helpers away from end users", () => {
    for (const f of ["admetos_users_by_email(text)", "admetos_link_existing(text, text, uuid)", "admetos_end_account_access(uuid)", "admetos_consume_logout_jti(text, text, timestamptz)"]) {
      expect(gateSql).toContain(`REVOKE ALL ON FUNCTION public.${f} FROM public, anon, authenticated;`);
    }
    for (const t of ["identity_settings", "admetos_identities", "admetos_sessions", "admetos_logout_jtis"]) {
      expect(gateSql).toContain(`REVOKE ALL ON public.${t} FROM anon, authenticated;`);
    }
  });

  it("is applied to every table created by a later migration", () => {
    const later = files.filter((f) => f > GATE);
    for (const f of later) {
      const sql = fs.readFileSync(path.join(DIR, f), "utf8");
      for (const m of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+(public\.)?([a-z_][a-z0-9_]*)/gi)) {
        const table = m[2];
        expect(sql, `${f} creates ${table} without the identity gate`).toMatch(
          new RegExp(`apply_identity_gate\\('public\\.${table}'`, "i")
        );
      }
    }
  });
});
