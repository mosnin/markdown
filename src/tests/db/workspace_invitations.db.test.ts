import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, databaseUrl, makeWorld, type World } from "./helpers";

/**
 * Workspace invitations against the real schema
 * (20261217000001_invitation_accept_hardening.sql).
 *
 * Before that migration a signed-in user could invite their own email into
 * their own workspace, rewrite the row to another workspace with role
 * 'admin', and accept it; and anyone holding a token could accept it as any
 * account, because accept_workspace_invitation took the user id and email as
 * arguments. These tests act the way PostgREST runs a signed-in user: role
 * `authenticated` with the JWT in request.jwt.claims.
 *
 * Every test runs in one transaction that is rolled back.
 */

type Person = { id: string; email: string };
type Attempt =
  | { ok: true; rows: Record<string, unknown>[]; rowCount: number }
  | { ok: false; code: string; message: string };

describe.skipIf(!databaseUrl())("workspace invitations", () => {
  let db: Client;
  let victim: World;
  let attackerWorld: World;
  let attacker: Person;
  let owner: Person;
  let invitee: Person;

  beforeAll(async () => {
    db = await connect();
  });
  afterAll(async () => {
    await db.end();
  });

  beforeEach(async () => {
    await db.query("BEGIN");
    victim = await makeWorld(db, undefined);
    attackerWorld = await makeWorld(db, undefined);
    owner = { id: victim.ownerId, email: await emailOf(victim.ownerId) };
    attacker = { id: attackerWorld.ownerId, email: await emailOf(attackerWorld.ownerId) };
    invitee = await person();
  });
  afterEach(async () => {
    await db.query("ROLLBACK");
  });

  async function emailOf(userId: string): Promise<string> {
    const { rows } = await db.query<{ email: string }>("SELECT email FROM auth.users WHERE id = $1", [userId]);
    return rows[0]!.email;
  }

  /** A user with no workspace of their own. */
  async function person(): Promise<Person> {
    const id = randomUUID();
    const email = `p-${id.slice(0, 8)}@example.test`;
    await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, email]);
    return { id, email };
  }

  /** Act as a signed-in user; `null` goes back to the migrations' owner. */
  async function actAs(who: Person | null, claims: Record<string, unknown> = {}): Promise<void> {
    await db.query("RESET ROLE");
    if (!who) return;
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: who.id, role: "authenticated", email: who.email, ...claims }),
    ]);
    await db.query("SET LOCAL ROLE authenticated");
  }

  /** Act as a visitor with no session. */
  async function actAsAnon(): Promise<void> {
    await db.query("RESET ROLE");
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "anon" })]);
    await db.query("SET LOCAL ROLE anon");
  }

  /** Run one statement and report what happened, leaving the transaction usable. */
  async function attempt(sql: string, params: unknown[] = []): Promise<Attempt> {
    await db.query("SAVEPOINT attempt");
    try {
      const res = await db.query(sql, params);
      await db.query("RELEASE SAVEPOINT attempt");
      return { ok: true, rows: res.rows, rowCount: res.rowCount ?? 0 };
    } catch (e) {
      await db.query("ROLLBACK TO SAVEPOINT attempt");
      const err = e as { code?: string; message: string };
      return { ok: false, code: err.code ?? "", message: err.message };
    }
  }

  /** An invitation written directly, as an earlier state of the table. */
  async function plant(row: {
    workspaceId: string;
    email: string;
    invitedBy: string;
    role?: string;
    status?: string;
    expiresAt?: string;
  }): Promise<string> {
    const token = `tok-${randomUUID()}`;
    await actAs(null);
    await db.query(
      `INSERT INTO public.workspace_invitations (workspace_id, email, role, token, invited_by, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now() + interval '7 days'))`,
      [row.workspaceId, row.email, row.role ?? "member", token, row.invitedBy, row.status ?? "pending", row.expiresAt ?? null],
    );
    return token;
  }

  async function invitation(token: string) {
    await actAs(null);
    const { rows } = await db.query<{ workspace_id: string; role: string; status: string; accepted_at: Date | null }>(
      "SELECT workspace_id, role, status, accepted_at FROM public.workspace_invitations WHERE token = $1",
      [token],
    );
    return rows[0];
  }

  async function memberships(workspaceId: string) {
    await actAs(null);
    const { rows } = await db.query<{ user_id: string; role: string; invited_by: string | null }>(
      "SELECT user_id, role, invited_by FROM public.workspace_memberships WHERE workspace_id = $1 ORDER BY created_at",
      [workspaceId],
    );
    return rows;
  }

  const ACCEPT_AS_APP = "SELECT public.accept_workspace_invitation($1, $2, $3) AS workspace_id";
  const ACCEPT = "SELECT public.accept_workspace_invitation($1) AS workspace_id";
  const DECLINE = "SELECT (public.decline_workspace_invitation($1)).status AS status";

  // ─── The takeover ──────────────────────────────────────────────────────────

  describe("joining someone else's workspace as admin", () => {
    it("refuses to let an invited person rewrite their invitation", async () => {
      // Step 1 is ordinary: an owner invites an address into their own workspace.
      const token = `tok-${randomUUID()}`;
      await actAs(attacker);
      const invite = await attempt(
        "INSERT INTO public.workspace_invitations (workspace_id, email, role, token, invited_by) VALUES ($1, $2, 'member', $3, $4)",
        [attackerWorld.workspaceId, attacker.email, token, attacker.id],
      );
      expect(invite.ok).toBe(true);

      // Step 2: point the row at the victim's workspace, as admin.
      const move = await attempt(
        "UPDATE public.workspace_invitations SET workspace_id = $1, role = 'admin' WHERE token = $2",
        [victim.workspaceId, token],
      );
      expect(move).toMatchObject({ ok: false, code: "42501" });
      const promote = await attempt("UPDATE public.workspace_invitations SET role = 'admin' WHERE token = $1", [token]);
      expect(promote).toMatchObject({ ok: false, code: "42501" });

      expect(await invitation(token)).toMatchObject({ workspace_id: attackerWorld.workspaceId, role: "member" });
    });

    it("gives an invited person no write to the row at all", async () => {
      const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id });
      await actAs(invitee);
      const write = await attempt("UPDATE public.workspace_invitations SET status = 'declined' WHERE token = $1", [token]);
      // Allowed by the column grant, but no policy lets an invitee's UPDATE see a row.
      expect(write).toMatchObject({ ok: true, rowCount: 0 });
      expect(await invitation(token)).toMatchObject({ status: "pending" });
    });

    it("refuses a rewritten invitation that is still pending from before", async () => {
      // The row step 2 used to produce: victim workspace, admin, issued by the attacker.
      const token = await plant({
        workspaceId: victim.workspaceId,
        email: attacker.email,
        invitedBy: attacker.id,
        role: "admin",
      });
      await actAs(attacker);
      const accept = await attempt(ACCEPT_AS_APP, [token, attacker.id, attacker.email]);
      expect(accept).toMatchObject({ ok: false, message: expect.stringMatching(/no longer valid/) });
      expect(await memberships(victim.workspaceId)).toEqual([]);
      expect(await invitation(token)).toMatchObject({ status: "pending" });
    });

    it("takes who is accepting from the session, not from the arguments", async () => {
      const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id, role: "admin" });
      await actAs(attacker);

      const asInvitee = await attempt(ACCEPT_AS_APP, [token, invitee.id, invitee.email]);
      expect(asInvitee).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/signed-in user/) });
      const ownIdTheirEmail = await attempt(ACCEPT_AS_APP, [token, attacker.id, invitee.email]);
      expect(ownIdTheirEmail).toMatchObject({ ok: false, code: "42501" });
      const asSelf = await attempt(ACCEPT_AS_APP, [token, attacker.id, attacker.email]);
      expect(asSelf).toMatchObject({ ok: false, message: expect.stringMatching(/different email address/) });
      const tokenOnly = await attempt(ACCEPT, [token]);
      expect(tokenOnly).toMatchObject({ ok: false, message: expect.stringMatching(/different email address/) });

      expect(await memberships(victim.workspaceId)).toEqual([]);
      expect(await invitation(token)).toMatchObject({ status: "pending" });
    });
  });

  // ─── Accepting ─────────────────────────────────────────────────────────────

  describe("accepting", () => {
    it("joins the invited person with the invited role, whatever the case of the email", async () => {
      const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id, role: "viewer" });
      const shouted: Person = { id: invitee.id, email: invitee.email.toUpperCase() };
      await actAs(shouted);
      // The call the app makes: token, its own user id, its own email.
      const accept = await attempt(ACCEPT_AS_APP, [token, shouted.id, ` ${shouted.email} `]);
      expect(accept).toMatchObject({ ok: true, rows: [{ workspace_id: victim.workspaceId }] });

      expect(await memberships(victim.workspaceId)).toEqual([{ user_id: invitee.id, role: "viewer", invited_by: owner.id }]);
      const inv = await invitation(token);
      expect(inv).toMatchObject({ status: "accepted" });
      expect(inv!.accepted_at).not.toBeNull();

      await actAs(invitee);
      const again = await attempt(ACCEPT_AS_APP, [token, invitee.id, invitee.email]);
      expect(again).toMatchObject({ ok: false, message: expect.stringMatching(/not found or already used/) });
    });

    it("works with the token alone", async () => {
      const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id });
      await actAs(invitee);
      const accept = await attempt(ACCEPT, [token]);
      expect(accept).toMatchObject({ ok: true, rows: [{ workspace_id: victim.workspaceId }] });
      expect(await memberships(victim.workspaceId)).toEqual([{ user_id: invitee.id, role: "member", invited_by: owner.id }]);
    });

    it("honours an invitation from an admin member, until that person stops being an admin", async () => {
      const admin = await person();
      await db.query("INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')", [
        victim.workspaceId,
        admin.id,
      ]);
      const other = await person();
      const kept = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: admin.id });
      const orphaned = await plant({ workspaceId: victim.workspaceId, email: other.email, invitedBy: admin.id });

      await actAs(invitee);
      expect(await attempt(ACCEPT, [kept])).toMatchObject({ ok: true });

      await actAs(null);
      await db.query("UPDATE public.workspace_memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2", [
        victim.workspaceId,
        admin.id,
      ]);
      await actAs(other);
      expect(await attempt(ACCEPT, [orphaned])).toMatchObject({ ok: false, message: expect.stringMatching(/no longer valid/) });
      expect((await memberships(victim.workspaceId)).map((m) => m.user_id)).not.toContain(other.id);
    });

    it("refuses an expired invitation and one that is not pending", async () => {
      const expired = await plant({
        workspaceId: victim.workspaceId,
        email: invitee.email,
        invitedBy: owner.id,
        expiresAt: "2020-01-01T00:00:00Z",
      });
      await actAs(invitee);
      expect(await attempt(ACCEPT_AS_APP, [expired, invitee.id, invitee.email])).toMatchObject({
        ok: false,
        message: expect.stringMatching(/expired/),
      });

      for (const status of ["accepted", "declined", "expired"]) {
        const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id, status });
        await actAs(invitee);
        expect(await attempt(ACCEPT_AS_APP, [token, invitee.id, invitee.email]), status).toMatchObject({
          ok: false,
          message: expect.stringMatching(/not found or already used/),
        });
      }
      await actAs(invitee);
      expect(await attempt(ACCEPT, ["no-such-token"])).toMatchObject({
        ok: false,
        message: expect.stringMatching(/not found or already used/),
      });
      expect(await memberships(victim.workspaceId)).toEqual([]);
    });

    it("needs a signed-in session that passes the identity gate", async () => {
      const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id });

      await actAsAnon();
      expect(await attempt(ACCEPT_AS_APP, [token, invitee.id, invitee.email])).toMatchObject({
        ok: false,
        code: "42501",
        message: expect.stringMatching(/permission denied for function/),
      });
      expect(await attempt(DECLINE, [token])).toMatchObject({
        ok: false,
        code: "42501",
        message: expect.stringMatching(/permission denied for function/),
      });

      // A token with no email claim.
      await actAs(invitee, { email: undefined });
      expect(await attempt(ACCEPT_AS_APP, [token, invitee.id, invitee.email])).toMatchObject({
        ok: false,
        code: "42501",
        message: expect.stringMatching(/Sign in/),
      });

      // Admetos-only sign-in on, and a token that is not an Admetos session.
      await actAs(null);
      await db.query("UPDATE public.identity_settings SET admetos_only = true");
      await actAs(invitee);
      expect(await attempt(ACCEPT_AS_APP, [token, invitee.id, invitee.email])).toMatchObject({
        ok: false,
        code: "42501",
        message: expect.stringMatching(/Sign in/),
      });
      expect(await attempt(DECLINE, [token])).toMatchObject({ ok: false, code: "42501" });

      expect(await memberships(victim.workspaceId)).toEqual([]);
      expect(await invitation(token)).toMatchObject({ status: "pending" });
    });
  });

  // ─── Declining ─────────────────────────────────────────────────────────────

  describe("declining", () => {
    it("lets only the invited person decline, once", async () => {
      const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id });

      await actAs(attacker);
      expect(await attempt(DECLINE, [token])).toMatchObject({
        ok: false,
        message: expect.stringMatching(/not found or already used/),
      });
      expect(await invitation(token)).toMatchObject({ status: "pending" });

      await actAs({ id: invitee.id, email: invitee.email.toUpperCase() });
      expect(await attempt(DECLINE, [token])).toMatchObject({ ok: true, rows: [{ status: "declined" }] });
      expect(await invitation(token)).toMatchObject({ status: "declined", workspace_id: victim.workspaceId, role: "member" });

      await actAs(invitee);
      expect(await attempt(DECLINE, [token])).toMatchObject({ ok: false });
      expect(await attempt(ACCEPT, [token])).toMatchObject({ ok: false });
      expect(await memberships(victim.workspaceId)).toEqual([]);
    });
  });

  // ─── Admins ────────────────────────────────────────────────────────────────

  describe("workspace admins", () => {
    const INVITE =
      "INSERT INTO public.workspace_invitations (workspace_id, email, role, token, invited_by) VALUES ($1, $2, $3, $4, $5) RETURNING id";

    it("invite into their own workspace, in their own name only", async () => {
      await actAs(owner);
      const mine = await attempt(INVITE, [victim.workspaceId, invitee.email, "member", `tok-${randomUUID()}`, owner.id]);
      expect(mine).toMatchObject({ ok: true, rowCount: 1 });

      const inSomeoneElsesName = await attempt(INVITE, [
        victim.workspaceId,
        "second@example.test",
        "member",
        `tok-${randomUUID()}`,
        attacker.id,
      ]);
      expect(inSomeoneElsesName).toMatchObject({ ok: false, code: "42501" });

      await actAs(attacker);
      const intoAnotherWorkspace = await attempt(INVITE, [
        victim.workspaceId,
        attacker.email,
        "admin",
        `tok-${randomUUID()}`,
        attacker.id,
      ]);
      expect(intoAnotherWorkspace).toMatchObject({ ok: false, code: "42501" });
    });

    it("can revoke an invitation and change nothing else about it", async () => {
      const token = await plant({ workspaceId: victim.workspaceId, email: invitee.email, invitedBy: owner.id });

      // A plain member cannot revoke; neither can an outsider.
      const member = await person();
      await db.query("INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')", [
        victim.workspaceId,
        member.id,
      ]);
      const REVOKE = "UPDATE public.workspace_invitations SET status = 'expired' WHERE token = $1 AND status = 'pending'";
      for (const who of [member, attacker]) {
        await actAs(who);
        expect(await attempt(REVOKE, [token])).toMatchObject({ ok: true, rowCount: 0 });
      }

      await actAs(owner);
      for (const sql of [
        "UPDATE public.workspace_invitations SET role = 'admin' WHERE token = $1",
        "UPDATE public.workspace_invitations SET workspace_id = gen_random_uuid() WHERE token = $1",
        "UPDATE public.workspace_invitations SET email = 'someone@example.test' WHERE token = $1",
        "UPDATE public.workspace_invitations SET token = 'guessable' WHERE token = $1",
        "UPDATE public.workspace_invitations SET invited_by = invited_by WHERE token = $1",
        "UPDATE public.workspace_invitations SET expires_at = now() + interval '10 years' WHERE token = $1",
      ]) {
        expect(await attempt(sql, [token]), sql).toMatchObject({ ok: false, code: "42501" });
      }
      // The call revokeInvitation makes.
      expect(await attempt(REVOKE, [token])).toMatchObject({ ok: true, rowCount: 1 });
      expect(await invitation(token)).toMatchObject({ status: "expired", role: "member", workspace_id: victim.workspaceId });

      await actAs(invitee);
      expect(await attempt(ACCEPT, [token])).toMatchObject({ ok: false });
    });
  });

  // ─── What the catalog says ─────────────────────────────────────────────────

  it("leaves no write policy without a WITH CHECK, and no way in for anon", async () => {
    await actAs(null);
    const policies = await db.query<{ polname: string; polcmd: string; has_check: boolean }>(
      `SELECT polname, polcmd, polwithcheck IS NOT NULL AS has_check
         FROM pg_policy WHERE polrelid = 'public.workspace_invitations'::regclass ORDER BY polname`,
    );
    expect(policies.rows.map((p) => p.polname)).not.toContain("workspace_invitations_user_update");
    for (const p of policies.rows.filter((p) => ["a", "w", "*"].includes(p.polcmd))) {
      expect(p.has_check, p.polname).toBe(true);
    }

    const grants = await db.query<{ role: string; col: string; can: boolean }>(
      `SELECT r.role, a.attname AS col, has_column_privilege(r.role, 'public.workspace_invitations', a.attname, 'UPDATE') AS can
         FROM (VALUES ('anon'), ('authenticated')) AS r(role),
              pg_attribute a
        WHERE a.attrelid = 'public.workspace_invitations'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY 1, 2`,
    );
    expect(grants.rows.filter((g) => g.can)).toEqual([{ role: "authenticated", col: "status", can: true }]);

    const execute = await db.query<{ role: string; fn: string; can: boolean }>(
      `SELECT r.role, f.fn, has_function_privilege(r.role, f.fn, 'EXECUTE') AS can
         FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(role),
              (VALUES ('public.accept_workspace_invitation(text, uuid, text)'),
                      ('public.decline_workspace_invitation(text)'),
                      ('public.invitation_issuer_can_admin(uuid, uuid)')) AS f(fn)
        ORDER BY 2, 1`,
    );
    expect(execute.rows).toEqual([
      { role: "anon", fn: "public.accept_workspace_invitation(text, uuid, text)", can: false },
      { role: "authenticated", fn: "public.accept_workspace_invitation(text, uuid, text)", can: true },
      { role: "service_role", fn: "public.accept_workspace_invitation(text, uuid, text)", can: true },
      { role: "anon", fn: "public.decline_workspace_invitation(text)", can: false },
      { role: "authenticated", fn: "public.decline_workspace_invitation(text)", can: true },
      { role: "service_role", fn: "public.decline_workspace_invitation(text)", can: true },
      { role: "anon", fn: "public.invitation_issuer_can_admin(uuid, uuid)", can: false },
      { role: "authenticated", fn: "public.invitation_issuer_can_admin(uuid, uuid)", can: false },
      { role: "service_role", fn: "public.invitation_issuer_can_admin(uuid, uuid)", can: true },
    ]);
  });
});
