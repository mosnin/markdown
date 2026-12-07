"use server";

import { redirect } from "next/navigation";
import { signOutSignedInUser } from "@/server/auth/identity";

/**
 * Server action: sign the current user out.
 *
 * Ends the session with whichever provider is active and redirects to
 * /sign_in (or the provider's end-session page).
 * Call this from a Client Component form or button.
 */
export async function signOut(): Promise<never> {
  redirect(await signOutSignedInUser());
}
