import { cache } from "react";
import { cookies } from "next/headers";
import type { User } from "@supabase/supabase-js";

import { ADMETOS_LOGIN_PATH, ADMETOS_TOKEN_PATH, isAdmetosEnabled } from "@/lib/admetos/config";
import { SESSION_COOKIE, cookieOptions } from "@/lib/admetos/cookies";
import { endSessionUrl } from "@/lib/admetos/flow";
import { admetosProvider, admetosRepo, currentAdmetosSession, requireAdmetosConfig } from "@/lib/admetos/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * The identity seam. Everything that needs "who is signed in" asks here, so no
 * page or component knows whether Supabase Auth or Sign in with Admetos is the
 * active provider. Admetos is active exactly when its three env vars are set
 * (`@/lib/admetos/config`), and then it is the only one.
 */

export type IdentityCapabilities = {
  /** The account has a password this app can change. */
  passwords: boolean;
};

export function identityCapabilities(): IdentityCapabilities {
  return { passwords: !isAdmetosEnabled() };
}

/** The one sign-in button when a hosted provider owns the whole flow, else null (the in-app form). */
export function hostedSignIn(): { path: string; label: string } | null {
  return isAdmetosEnabled() ? { path: ADMETOS_LOGIN_PATH, label: "Continue with Admetos" } : null;
}

/** Where the browser's Supabase client gets its tokens, or null for the cookie session. */
export function browserTokenUrl(): string | null {
  return isAdmetosEnabled() ? ADMETOS_TOKEN_PATH : null;
}

function isSuspended(user: User, now = Date.now()): boolean {
  const until = (user as User & { banned_until?: string | null }).banned_until;
  return !!until && Date.parse(until) > now;
}

/** The signed-in user, verified server-side, or null. */
export const getSignedInUser = cache(async (): Promise<User | null> => {
  if (isAdmetosEnabled()) {
    const session = await currentAdmetosSession();
    if (!session) return null;
    const { data, error } = await createAdminClient().auth.admin.getUserById(session.userId);
    if (error || !data.user || isSuspended(data.user)) return null;
    return data.user;
  }
  const supabase = await createClient();
  // Resolve the user from the JWT. getClaims() verifies the token locally (no
  // network round-trip when the project uses asymmetric signing keys), which is
  // far cheaper than getUser() on every render — and getUser() ran on every
  // navigation. The proxy (refreshSession) already refreshes the token each
  // request, so the access token is fresh by render time. Downstream code only
  // reads id, email, and user_metadata off this user. If getClaims is
  // unavailable or fails for any reason, we fall back to getUser() so behaviour
  // is never worse than before.
  let user: User | null = null;
  try {
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims as
      | {
          sub?: string;
          email?: string;
          phone?: string;
          app_metadata?: Record<string, unknown>;
          user_metadata?: Record<string, unknown>;
          aud?: string | string[];
        }
      | undefined;
    if (claims?.sub && claims.email) {
      user = {
        id: claims.sub,
        email: claims.email,
        phone: claims.phone ?? "",
        app_metadata: claims.app_metadata ?? {},
        user_metadata: claims.user_metadata ?? {},
        aud: Array.isArray(claims.aud) ? (claims.aud[0] ?? "") : (claims.aud ?? ""),
        created_at: "",
      } as User;
    }
  } catch {
    // Fall through to the getUser() path below.
  }
  if (!user) {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  }
  return user;
});

/** Merges into the signed-in user's profile metadata (name, theme, notifications). */
export async function updateSignedInUserMetadata(patch: Record<string, unknown>): Promise<void> {
  if (isAdmetosEnabled()) {
    const user = await getSignedInUser();
    if (!user) throw new Error("Unauthenticated");
    const { error } = await createAdminClient().auth.admin.updateUserById(user.id, {
      user_metadata: { ...(user.user_metadata ?? {}), ...patch },
    });
    if (error) throw error;
    return;
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ data: patch });
  if (error) throw error;
}

/** Ends the current session; returns where the browser goes next. */
export async function signOutSignedInUser(): Promise<string> {
  if (isAdmetosEnabled()) {
    const config = requireAdmetosConfig();
    const store = await cookies();
    const session = await currentAdmetosSession();
    if (session) await admetosRepo().revokeSession(session.id, Date.now());
    store.set(SESSION_COOKIE, "", cookieOptions(0));
    const provider = await admetosProvider(config).catch(() => null);
    return endSessionUrl(config, provider?.discovery ?? null) ?? "/sign_in";
  }
  const supabase = await createClient();
  await supabase.auth.signOut();
  return "/sign_in";
}
