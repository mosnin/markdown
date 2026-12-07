import { cache } from "react";
import { cookies } from "next/headers";

import { createAdminClient } from "@/lib/supabase/admin";
import { admetosConfig, type AdmetosConfig } from "./config";
import { SESSION_COOKIE } from "./cookies";
import type { AdmetosRepo, SessionRow } from "./core";
import { sessionFromCookie } from "./flow";
import { discover, remoteJwks, type Discovery } from "./oidc";
import { supabaseRepo } from "./supabase_repo";
import { mintSupabaseToken } from "./supabase_token";

/**
 * The Next.js side of Sign in with Admetos: the live config, discovery, key
 * set and repository, the session behind the request's cookie, and the
 * Supabase token minted for it. Everything here is per request.
 */

export function requireAdmetosConfig(): AdmetosConfig {
  const config = admetosConfig();
  if (!config) throw new Error("Sign in with Admetos is not configured");
  return config;
}

export function admetosRepo(): AdmetosRepo {
  return supabaseRepo(createAdminClient());
}

export async function admetosProvider(config: AdmetosConfig): Promise<{ discovery: Discovery; jwks: ReturnType<typeof remoteJwks> }> {
  const discovery = await discover(config.issuer);
  return { discovery, jwks: remoteJwks(discovery.jwks_uri) };
}

/** The active Admetos session of this request, or null. Never reads Supabase cookies. */
export const currentAdmetosSession = cache(async (): Promise<SessionRow | null> => {
  const store = await cookies();
  return sessionFromCookie(admetosRepo(), store.get(SESSION_COOKIE)?.value);
});

/** A short-lived Supabase token for this request's session, or null when signed out. */
export const currentSupabaseToken = cache(async (): Promise<{ token: string; expiresAt: number } | null> => {
  const session = await currentAdmetosSession();
  if (!session) return null;
  return mintSupabaseToken({
    secret: process.env.SUPABASE_JWT_SECRET ?? "",
    userId: session.userId,
    sessionId: session.id,
    email: null,
  });
});
