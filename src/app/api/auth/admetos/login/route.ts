import { NextResponse, type NextRequest } from "next/server";

import { ADMETOS_ROUTE_BASE, admetosConfig } from "@/lib/admetos/config";
import { FLOW_COOKIE, FLOW_TTL_SECONDS, cookieOptions } from "@/lib/admetos/cookies";
import { startSignIn } from "@/lib/admetos/flow";
import { admetosProvider } from "@/lib/admetos/server";
import { enforceAdmetosOnly } from "@/lib/admetos/supabase_repo";
import { createAdminClient } from "@/lib/supabase/admin";

/** Starts Sign in with Admetos: code flow, PKCE S256, state, nonce, resource. */
export async function GET(request: NextRequest) {
  const config = admetosConfig();
  if (!config) return new NextResponse(null, { status: 404 });
  try {
    // Without it no session could reach the database; refuse before leaving.
    if (!process.env.SUPABASE_JWT_SECRET) throw new Error("SUPABASE_JWT_SECRET is not set");
    // Admetos is the only sign-in from here on, in the database too.
    await enforceAdmetosOnly(createAdminClient());
    const { discovery } = await admetosProvider(config);
    const { url, flowCookie } = await startSignIn({
      config,
      discovery,
      returnTo: request.nextUrl.searchParams.get("returnTo"),
    });
    const response = NextResponse.redirect(url);
    response.headers.set("Cache-Control", "no-store");
    response.cookies.set(FLOW_COOKIE, flowCookie, cookieOptions(FLOW_TTL_SECONDS, ADMETOS_ROUTE_BASE));
    return response;
  } catch (error) {
    console.error("[admetos/login]", error instanceof Error ? error.message : error);
    return NextResponse.redirect(new URL("/sign_in?error=sign_in_failed", request.url));
  }
}
