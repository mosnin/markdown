import { SignJWT } from "jose";

/**
 * The token Poggle hands Supabase (PostgREST, Realtime, Storage) for a person
 * signed in with Admetos. Supabase verifies it with the project's JWT secret;
 * the database's identity gate then accepts it only while the Admetos session
 * it names is active (supabase/migrations/20261207000001_admetos_identity.sql).
 *
 * `iss` is what tells it apart from a token Supabase Auth issued: Supabase Auth
 * sets its own URL there, and no Supabase Auth user can choose a top-level claim.
 */
export const SUPABASE_TOKEN_ISSUER = "poggle:admetos";
export const SUPABASE_TOKEN_TTL_SECONDS = 5 * 60;

export async function mintSupabaseToken(opts: {
  secret: string;
  userId: string;
  sessionId: string;
  email: string | null;
  now?: number;
}): Promise<{ token: string; expiresAt: number }> {
  if (!opts.secret) throw new Error("SUPABASE_JWT_SECRET is not set");
  const iat = Math.floor((opts.now ?? Date.now()) / 1000);
  const exp = iat + SUPABASE_TOKEN_TTL_SECONDS;
  const token = await new SignJWT({
    role: "authenticated",
    session_id: opts.sessionId,
    ...(opts.email ? { email: opts.email } : {}),
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(SUPABASE_TOKEN_ISSUER)
    .setSubject(opts.userId)
    .setAudience("authenticated")
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(opts.secret));
  return { token, expiresAt: exp * 1000 };
}
