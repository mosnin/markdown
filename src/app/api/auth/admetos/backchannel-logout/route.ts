import { NextResponse, type NextRequest } from "next/server";

import { admetosConfig } from "@/lib/admetos/config";
import { backchannelLogout } from "@/lib/admetos/flow";
import { admetosProvider, admetosRepo } from "@/lib/admetos/server";

/**
 * OIDC Back-Channel Logout: Admetos posts a logout token here when a session
 * ends there. 200 when accepted (even if nothing matched), 400 when refused.
 */
export async function POST(request: NextRequest) {
  const config = admetosConfig();
  if (!config) return new NextResponse(null, { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  let logoutToken: string | null = null;
  try {
    const form = await request.formData();
    const value = form.get("logout_token");
    logoutToken = typeof value === "string" ? value : null;
  } catch {
    logoutToken = null;
  }
  if (!logoutToken) return NextResponse.json({ error: "invalid_request" }, { status: 400, headers });
  try {
    const { jwks } = await admetosProvider(config);
    const result = await backchannelLogout({ config, jwks, repo: admetosRepo(), logoutToken });
    if (result.status === 200) return new NextResponse(null, { status: 200, headers });
    return NextResponse.json({ error: "invalid_request" }, { status: 400, headers });
  } catch (error) {
    console.error("[admetos/backchannel-logout]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "server_error" }, { status: 500, headers });
  }
}
