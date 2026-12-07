/**
 * Next.js instrumentation hook.
 * Runs once at server startup before any request is handled.
 *
 * Used to fail fast when required environment variables are missing.
 * This prevents obscure runtime errors deep inside service functions
 * (e.g. createAdminClient() throwing mid-request).
 *
 * See: https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateServerEnv } = await import("@/lib/env");
    validateServerEnv();

    // Sign in with Admetos on: close the database to Supabase Auth tokens at
    // boot rather than at the first sign-in. The sign-in routes repeat it.
    const { isAdmetosEnabled } = await import("@/lib/admetos/config");
    if (isAdmetosEnabled()) {
      const [{ enforceAdmetosOnly }, { createAdminClient }] = await Promise.all([
        import("@/lib/admetos/supabase_repo"),
        import("@/lib/supabase/admin"),
      ]);
      await enforceAdmetosOnly(createAdminClient()).catch((error: unknown) => {
        console.error("[admetos] could not turn on the identity gate:", error instanceof Error ? error.message : error);
      });
    }
  }
}
