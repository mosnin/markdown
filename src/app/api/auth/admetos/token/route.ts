import { NextResponse } from "next/server";

import { isAdmetosEnabled } from "@/lib/admetos/config";
import { currentSupabaseToken } from "@/lib/admetos/server";

/**
 * The browser's Supabase token (Realtime) for the signed-in Admetos session:
 * short-lived, minted per request, refused by the database once the session
 * ends. Same-origin only: no CORS headers are sent.
 */
export async function GET() {
  if (!isAdmetosEnabled()) return new NextResponse(null, { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  const minted = await currentSupabaseToken();
  if (!minted) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers });
  return NextResponse.json({ access_token: minted.token, expires_at: minted.expiresAt }, { headers });
}
