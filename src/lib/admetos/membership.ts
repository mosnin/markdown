// Membership changes from Admetos apply newest first, whatever order they
// arrive in. Accounts stamps `membershipVersion` on member.removed,
// member.role_changed and person.erased, and on the `org` claim of a token.
// Poggle keeps the newest version it applied per (issuer, org, person) in
// admetos_membership_marks, a row that outlives the membership and is never
// erased (supabase/migrations/20261213000001_admetos_membership_versions.sql,
// whose admetos_admit_membership is this rule in SQL).

/** The version when it is a safe integer of at least 1, otherwise undefined. */
export function readMembershipVersion(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : undefined;
}

/**
 * Whether a change stamped `version` applies over the newest version applied,
 * `mark`. An unstamped change applies only while nothing stamped has; a
 * stamped one applies unless it is older. An erasure applies whatever this says.
 */
export function membershipChangeApplies(mark: number | undefined, version: number | undefined): boolean {
  if (version === undefined) return mark === undefined;
  return mark === undefined || version >= mark;
}
