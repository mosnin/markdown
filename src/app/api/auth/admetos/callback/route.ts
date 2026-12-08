import { NextResponse, type NextRequest } from "next/server";

import { ADMETOS_ROUTE_BASE, admetosConfig } from "@/lib/admetos/config";
import { FLOW_COOKIE, SESSION_COOKIE, SESSION_TTL_SECONDS, cookieOptions } from "@/lib/admetos/cookies";
import { completeSignIn } from "@/lib/admetos/flow";
import { admetosProvider, admetosRepo } from "@/lib/admetos/server";
import { enforceAdmetosOnly } from "@/lib/admetos/supabase_repo";
import { createAdminClient } from "@/lib/supabase/admin";

/** Completes Sign in with Admetos and starts a Poggle session. */
export async function GET(request: NextRequest) {
  const config = admetosConfig();
  if (!config) return new NextResponse(null, { status: 404 });
  let result: Awaited<ReturnType<typeof completeSignIn>>;
  try {
    await enforceAdmetosOnly(createAdminClient());
    const { discovery, jwks } = await admetosProvider(config);
    result = await completeSignIn({
      config,
      discovery,
      jwks,
      repo: admetosRepo(),
      query: request.nextUrl.searchParams,
      flowCookie: request.cookies.get(FLOW_COOKIE)?.value,
    });
  } catch (error) {
    console.error("[admetos/callback]", error instanceof Error ? error.message : error);
    result = { ok: false, reason: "internal" };
  }

  const target = result.ok ? new URL(result.returnTo, request.url) : new URL("/sign_in?error=sign_in_failed", request.url);
  if (!result.ok) console.warn("[admetos/callback] refused:", result.reason);
  const response = NextResponse.redirect(target);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(FLOW_COOKIE, "", cookieOptions(0, ADMETOS_ROUTE_BASE));
  if (result.ok) response.cookies.set(SESSION_COOKIE, result.sessionToken, cookieOptions(SESSION_TTL_SECONDS));
  return response;
}
