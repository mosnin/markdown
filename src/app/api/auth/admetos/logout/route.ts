import { NextResponse, type NextRequest } from "next/server";

import { isAdmetosEnabled } from "@/lib/admetos/config";
import { signOutSignedInUser } from "@/server/auth/identity";

/** Ends the Poggle session, then continues to the issuer's end-session page. */
export async function POST(request: NextRequest) {
  if (!isAdmetosEnabled()) return new NextResponse(null, { status: 404 });
  const next = await signOutSignedInUser();
  return NextResponse.redirect(new URL(next, request.url), 303);
}
