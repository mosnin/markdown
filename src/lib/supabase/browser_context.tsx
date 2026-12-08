"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "./browser";

/**
 * Which Supabase client the browser uses, decided once by the server layout so
 * components never learn which identity provider is active: with no token URL,
 * the cookie-session client; with one, a client that fetches short-lived
 * tokens from it (Sign in with Admetos).
 */
const TokenUrlContext = createContext<string | null>(null);

export function SupabaseBrowserProvider({ tokenUrl, children }: { tokenUrl: string | null; children: ReactNode }) {
  return <TokenUrlContext.Provider value={tokenUrl}>{children}</TokenUrlContext.Provider>;
}

function tokenFetcher(tokenUrl: string): () => Promise<string | null> {
  let cached: { token: string; expiresAt: number } | null = null;
  return async () => {
    if (cached && cached.expiresAt - 30_000 > Date.now()) return cached.token;
    try {
      const res = await fetch(tokenUrl, { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) return (cached = null);
      const body = (await res.json()) as { access_token?: unknown; expires_at?: unknown };
      if (typeof body.access_token !== "string" || typeof body.expires_at !== "number") return (cached = null);
      cached = { token: body.access_token, expiresAt: body.expires_at };
      return cached.token;
    } catch {
      return null;
    }
  };
}

export function useSupabaseBrowserClient(): SupabaseClient {
  const tokenUrl = useContext(TokenUrlContext);
  return useMemo(() => {
    if (!tokenUrl) return createClient();
    return createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      accessToken: tokenFetcher(tokenUrl),
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }, [tokenUrl]);
}
