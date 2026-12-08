/**
 * Sign in with Admetos: what happens to Poggle's own records once the tokens
 * are verified. Pure: no Next.js, no network. The production repository
 * (`./supabase_repo.ts`) and the in-memory one the tests use implement the same
 * interface, so linking and revocation are decided in one place.
 *
 * Linking: on a subject's FIRST sign-in, and only then, it is linked to an
 * existing Poggle account whose email matches the verified email, and only when
 * exactly one account matches. Linking ends every earlier session and
 * credential of that account (Supabase sessions and password, earlier Admetos
 * sessions, agent connections and their tokens) in the same transaction, so
 * nothing issued before Admetos vouched for the address outlives the link.
 * Every later sign-in resolves by subject alone; an email change at Admetos
 * neither moves nor breaks the link.
 */

export type AdmetosRole = "owner" | "admin" | "member";

/** `membershipVersion`: Accounts' stamp on the membership the token was issued under. */
export type OrgClaim = { id: string; slug: string; name: string; role: AdmetosRole; membershipVersion?: number };

export const ACCOUNT_LINKED_ELSEWHERE = "account_linked_elsewhere";
export const ACCOUNT_AMBIGUOUS = "account_ambiguous";
export const EMAIL_UNVERIFIED = "email_unverified";
export const IDENTITY_CONFLICT = "identity_conflict";
/** Admetos said the person deleted their account; nothing fills the link in again. */
export const ACCOUNT_ERASED = "account_erased";
/** Admetos said the org was deleted; nothing signs in through it again. */
export const ORG_DELETED = "org_deleted";
/** The token was issued before a membership change Poggle already applied. */
export const MEMBERSHIP_STALE = "membership_stale";

export type OrgEndReason = "installation_removed" | "organization_deleted";

export type SessionRow = {
  id: string;
  userId: string;
  issuer: string;
  subject: string;
  sid: string | null;
  expiresAt: number;
  revokedAt: number | null;
};

export type LinkResult = "linked" | "identity_exists" | typeof ACCOUNT_LINKED_ELSEWHERE;

export interface AdmetosRepo {
  /** `erased` once Admetos said the person deleted their account. */
  findIdentity(issuer: string, subject: string): Promise<{ userId: string; erased?: boolean } | null>;
  /** Why the org's Admetos access ended (uninstall or deletion), or null. */
  orgEnd(orgId: string): Promise<OrgEndReason | null>;
  /** A sign-in through an uninstalled org: Poggle is installed again. Never lifts a deletion. */
  reinstalled(orgId: string): Promise<void>;
  /** Existing accounts with this email, compared case-insensitively. */
  usersByEmail(email: string): Promise<string[]>;
  /**
   * Atomically: links the subject to the account and ends every earlier
   * session and credential of it. Refuses when another subject holds the
   * account, or when this subject was linked meanwhile.
   */
  linkExisting(issuer: string, subject: string, userId: string): Promise<LinkResult>;
  /** A new account for a subject no existing account matched. */
  createUser(user: { email: string; name: string }): Promise<string>;
  /** False when the subject or the account is already linked. */
  insertIdentity(row: { issuer: string; subject: string; userId: string }): Promise<boolean>;
  /**
   * Whether a sign-in under membership `version` (undefined: unstamped) is not
   * older than the newest membership change applied for (issuer, org,
   * subject); one that is moves the mark (src/lib/admetos/membership.ts).
   */
  admitMembership(issuer: string, orgId: string, subject: string, version: number | undefined): Promise<boolean>;
  /** Records the org of the subject's latest sign-in, role included. */
  syncOrg(userId: string, org: OrgClaim, now: number): Promise<void>;
  insertSession(row: Omit<SessionRow, "id" | "revokedAt"> & { tokenHash: string }): Promise<string>;
  sessionByTokenHash(tokenHash: string): Promise<SessionRow | null>;
  revokeSession(id: string, now: number): Promise<void>;
  /**
   * Revokes active sessions of the issuer: those with this `sid` when one is
   * given (and of this subject, when that is given too), else every session of
   * the subject.
   */
  revokeSessions(match: { issuer: string; sid: string | null; subject: string | null }, now: number): Promise<number>;
  /** Records a logout token id; false when it was already recorded. */
  consumeJti(row: { issuer: string; jti: string; expiresAt: number }, now: number): Promise<boolean>;
}

export type SignInInput = {
  issuer: string;
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  sid: string | null;
  org: OrgClaim;
  expiresAt: number;
  /** SHA-256 of the session cookie's token. */
  tokenHash: string;
};

export type SignInOutcome =
  | { ok: true; sessionId: string; userId: string; linked: boolean; created: boolean }
  | { ok: false; reason: string };

async function resolveAccount(
  repo: AdmetosRepo,
  input: SignInInput
): Promise<{ ok: true; userId: string; linked: boolean; created: boolean } | { ok: false; reason: string }> {
  const known = await repo.findIdentity(input.issuer, input.subject);
  // Admetos never reuses an erased person's id: refuse rather than refill the link.
  if (known?.erased) return { ok: false, reason: ACCOUNT_ERASED };
  if (known) return { ok: true, userId: known.userId, linked: false, created: false };

  // First sign-in of this subject. Only a verified address may claim an account.
  if (!input.emailVerified) return { ok: false, reason: EMAIL_UNVERIFIED };
  const matches = await repo.usersByEmail(input.email);

  if (matches.length === 1) {
    const result = await repo.linkExisting(input.issuer, input.subject, matches[0]);
    if (result === "linked") return { ok: true, userId: matches[0], linked: true, created: false };
    if (result === "identity_exists") {
      // A concurrent first sign-in won the race; resolve by subject like any later one.
      const raced = await repo.findIdentity(input.issuer, input.subject);
      return raced ? { ok: true, userId: raced.userId, linked: false, created: false } : { ok: false, reason: IDENTITY_CONFLICT };
    }
    return { ok: false, reason: ACCOUNT_LINKED_ELSEWHERE };
  }
  if (matches.length > 1) return { ok: false, reason: ACCOUNT_AMBIGUOUS };

  const name = input.name ?? input.email.split("@")[0];
  const userId = await repo.createUser({ email: input.email, name });
  if (!(await repo.insertIdentity({ issuer: input.issuer, subject: input.subject, userId }))) {
    return { ok: false, reason: IDENTITY_CONFLICT };
  }
  return { ok: true, userId, linked: false, created: true };
}

export async function signIn(repo: AdmetosRepo, input: SignInInput, now: number): Promise<SignInOutcome> {
  // Admetos issues a token naming this org and Poggle only while Poggle is
  // installed there: a sign-in after an uninstall means it is back.
  const ended = await repo.orgEnd(input.org.id);
  if (ended === "organization_deleted") return { ok: false, reason: ORG_DELETED };
  // A token from before a removal or role change must not put it back.
  if (!(await repo.admitMembership(input.issuer, input.org.id, input.subject, input.org.membershipVersion))) {
    return { ok: false, reason: MEMBERSHIP_STALE };
  }
  const account = await resolveAccount(repo, input);
  if (!account.ok) return account;
  if (ended === "installation_removed") await repo.reinstalled(input.org.id);
  await repo.syncOrg(account.userId, input.org, now);
  const sessionId = await repo.insertSession({
    userId: account.userId,
    issuer: input.issuer,
    subject: input.subject,
    sid: input.sid,
    expiresAt: input.expiresAt,
    tokenHash: input.tokenHash,
  });
  return { ok: true, sessionId, userId: account.userId, linked: account.linked, created: account.created };
}

/** The session when it is active; null when revoked, expired or unknown. */
export async function activeSession(repo: AdmetosRepo, tokenHash: string, now: number): Promise<SessionRow | null> {
  const row = await repo.sessionByTokenHash(tokenHash);
  if (!row || row.revokedAt !== null || row.expiresAt <= now) return null;
  return row;
}

/** Back-channel logout: by `sid` when the token has one, else every session of `sub`. */
export async function revoke(
  repo: AdmetosRepo,
  input: { issuer: string; sid: string | null; sub: string | null },
  now: number
): Promise<number> {
  if (!input.sid && !input.sub) return 0;
  return repo.revokeSessions({ issuer: input.issuer, sid: input.sid, subject: input.sub }, now);
}
