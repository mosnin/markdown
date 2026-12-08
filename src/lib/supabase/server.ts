import { createServerClient } from "@supabase/ssr";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import { currentSupabaseToken } from "@/lib/admetos/server";

/**
 * Server-side Supabase client.
 *
 * Use in Server Components, Server Actions, and Route Handlers.
 * Reads and writes auth cookies via next/headers so the session
 * is available across server renders.
 *
 * Must be called inside an async function — `cookies()` requires
 * the request context to be active.
 *
 * With Sign in with Admetos on, the client carries a token minted for the
 * request's Admetos session instead (null when signed out, so RLS sees anon),
 * and Supabase Auth cookies are never read. `supabase.auth.*` is unavailable
 * on that client: go through `@/server/auth/identity` for the signed-in user.
 */
export async function createClient() {
  if (isAdmetosEnabled()) {
    const minted = await currentSupabaseToken();
    return createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        accessToken: async () => minted?.token ?? null,
        auth: { persistSession: false, autoRefreshToken: false },
      }
    );
  }

  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll is called from Server Components where cookies are
            // read-only. The middleware handles the actual cookie refresh,
            // so this is safe to ignore here.
          }
        },
      },
    }
  );
}
