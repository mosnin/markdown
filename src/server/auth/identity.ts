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
  const {
    data: { user },
  } = await supabase.auth.getUser();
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
