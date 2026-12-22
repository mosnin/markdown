import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client, type ClientBase } from "pg";
import { inject } from "vitest";

/**
 * Shared pieces for the database tests: connections to the throwaway
 * PostgreSQL started by global_setup.ts, fixtures, and a PostgREST stand-in
 * so the app's own queries run as SQL against the real schema.
 */

/** The cluster's URL, or "" when the database tests are off. */
export function databaseUrl(): string {
  return inject("databaseUrl");
}

/** A new connection as the migrations' owner (postgres). Close it with `end()`. */
export async function connect(): Promise<Client> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  return client;
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

export type World = {
  ownerId: string;
  workspaceId: string;
  projectId: string;
  boxId: string;
};

/**
 * A user who owns a workspace with a project and a box. `org` is the Admetos
 * org on the owner's identity link: a string, null for a link with no org,
 * or undefined for no link at all.
 */
export async function makeWorld(db: ClientBase, org: string | null | undefined): Promise<World> {
  const w: World = {
    ownerId: randomUUID(),
    workspaceId: randomUUID(),
    projectId: randomUUID(),
    boxId: randomUUID(),
  };
  const slug = `w-${w.workspaceId.slice(0, 8)}`;
  await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [w.ownerId, `${slug}@example.test`]);
  await db.query("INSERT INTO public.workspaces (id, owner_id, name, slug) VALUES ($1, $2, 'Workspace', $3)", [
    w.workspaceId,
    w.ownerId,
    slug,
  ]);
  if (org !== undefined) {
    await db.query(
      "INSERT INTO public.admetos_identities (issuer, subject, user_id, org_id) VALUES ('https://accounts.example.test', $1, $2, $3)",
      [`sub-${w.ownerId}`, w.ownerId, org],
    );
  }
  await db.query("INSERT INTO public.projects (id, workspace_id, name, slug) VALUES ($1, $2, 'Project', 'project')", [
    w.projectId,
    w.workspaceId,
  ]);
  await db.query("INSERT INTO public.boxes (id, workspace_id, name, slug) VALUES ($1, $2, 'Box', 'box')", [
    w.boxId,
    w.workspaceId,
  ]);
  return w;
}

export async function insertSession(db: ClientBase, w: World, id: string = randomUUID()): Promise<string> {
  await db.query(
    "INSERT INTO public.agent_sessions (id, workspace_id, project_id, external_id) VALUES ($1, $2, $3, $4)",
    [id, w.workspaceId, w.projectId, `ext-${id}`],
  );
  return id;
}

export async function endSession(db: ClientBase, sessionId: string): Promise<void> {
  await db.query(
    "UPDATE public.agent_sessions SET status = 'ended', ended_at = now(), end_reason = 'completed' WHERE id = $1",
    [sessionId],
  );
}

export async function insertLogEntry(
  db: ClientBase,
  w: World,
  sessionId: string,
  importance: number,
  sequence = 1,
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.session_events
       (id, workspace_id, project_id, session_id, sequence, event_type, summary, importance)
     VALUES ($1, $2, $3, $4, $5, 'decision', 'Picked the outbox', $6)`,
    [id, w.workspaceId, w.projectId, sessionId, sequence, importance],
  );
  return id;
}

export async function insertNote(db: ClientBase, w: World): Promise<string> {
  const id = randomUUID();
  const slug = `n-${id.slice(0, 8)}`;
  await db.query("INSERT INTO public.notes (id, box_id, title, slug, path_cache) VALUES ($1, $2, 'Runbook', $3, $4)", [
    id,
    w.boxId,
    slug,
    `box/${slug}`,
  ]);
  return id;
}

export type OutboxDbRow = {
  id: string;
  org_id: string;
  type: string;
  subject: string;
  data: { workspaceId: string; event: string; recordId: string; at: number };
  traceparent: string | null;
  idempotency_key: string;
  attempts: number;
  next_attempt_at: Date | null;
  sent_at: Date | null;
  last_error: string | null;
  created_at: Date;
};

/** The outbox rows for one record, oldest first. */
export async function outboxFor(db: ClientBase, recordId: string): Promise<OutboxDbRow[]> {
  const { rows } = await db.query<OutboxDbRow>(
    "SELECT * FROM public.admetos_outbox WHERE data ->> 'recordId' = $1 ORDER BY created_at, type",
    [recordId],
  );
  return rows;
}

/** Every row in the outbox, to show a change wrote no row about anything else. */
export async function outboxTotal(db: ClientBase): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.admetos_outbox");
  return rows[0]!.n;
}

// ─── PostgREST over pg ───────────────────────────────────────────────────────

type Result = { data: Record<string, unknown>[] | null; error: { code?: string; message: string } | null };

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`postgrest stand-in: unsupported identifier ${name}`);
  return `"${name}"`;
}

function columns(list: string): string {
  if (list.trim() === "*") return "*";
  return list
    .split(",")
    .map((c) => ident(c.trim()))
    .join(", ");
}

/** PostgREST answers in JSON: timestamps as ISO strings. */
function jsonish(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v;
  return out;
}

/**
 * The subset of supabase-js's query builder the outbox service uses
 * (select / insert / update / delete with eq, lt, lte, is, not-is, order, limit),
 * compiled to one SQL statement on a real connection, the way PostgREST runs
 * one statement per request. Anything else throws, so a test cannot pass by
 * quietly ignoring a filter.
 */
export function postgrest(db: ClientBase): SupabaseClient {
  const from = (table: string) => {
    let op: "select" | "insert" | "update" | "delete" = "select";
    let patch: Record<string, unknown> = {};
    let cols = "*";
    let returning = false;
    const where: string[] = [];
    const values: unknown[] = [];
    let orderBy = "";
    let limit = "";
    const param = (v: unknown) => {
      values.push(v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);
      return `$${values.length}`;
    };
    const cmp = (op: string) => (c: string, v: unknown) => {
      where.push(`${ident(c)} ${op} ${param(v)}`);
      return q;
    };
    const run = async (): Promise<Result> => {
      let sql: string;
      const filter = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      if (op === "select") {
        sql = `SELECT ${columns(cols)} FROM public.${ident(table)}${filter}${orderBy}${limit}`;
      } else {
        if (orderBy || limit) throw new Error("postgrest stand-in: order/limit on a write");
        const ret = returning ? ` RETURNING ${columns(cols)}` : "";
        if (op === "insert") {
          if (filter) throw new Error("postgrest stand-in: filtered insert");
          const keys = Object.keys(patch);
          const args = keys.map((key) => param(patch[key]));
          sql = `INSERT INTO public.${ident(table)} (${keys.map(ident).join(", ")}) VALUES (${args.join(", ")})${ret}`;
        } else if (op === "delete") {
          sql = `DELETE FROM public.${ident(table)}${filter}${ret}`;
        } else {
          const set = Object.entries(patch).map(([k, v]) => `${ident(k)} = ${param(v)}`);
          sql = `UPDATE public.${ident(table)} SET ${set.join(", ")}${filter}${ret}`;
        }
      }
      try {
        const res = await db.query(sql, values);
        return { data: returning || op === "select" ? res.rows.map(jsonish) : null, error: null };
      } catch (e) {
        const err = e as { code?: string; message: string };
        return { data: null, error: { code: err.code, message: err.message } };
      }
    };
    const q = {
      select: (c = "*") => {
        cols = c;
        if (op !== "select") returning = true;
        return q;
      },
      insert: (p: Record<string, unknown>) => {
        op = "insert";
        patch = p;
        return q;
      },
      update: (p: Record<string, unknown>) => {
        op = "update";
        patch = p;
        return q;
      },
      delete: () => {
        op = "delete";
        return q;
      },
      eq: cmp("="),
      neq: cmp("<>"),
      lt: cmp("<"),
      lte: cmp("<="),
      gt: cmp(">"),
      gte: cmp(">="),
      is: (c: string, v: null) => {
        if (v !== null) throw new Error("postgrest stand-in: is() supports null only");
        where.push(`${ident(c)} IS NULL`);
        return q;
      },
      not: (c: string, o: string, v: null) => {
        if (o !== "is" || v !== null) throw new Error("postgrest stand-in: not() supports is.null only");
        where.push(`${ident(c)} IS NOT NULL`);
        return q;
      },
      order: (c: string, o: { ascending?: boolean } = {}) => {
        orderBy += `${orderBy ? ", " : " ORDER BY "}${ident(c)} ${o.ascending === false ? "DESC" : "ASC"}`;
        return q;
      },
      limit: (n: number) => {
        limit = ` LIMIT ${Math.floor(n)}`;
        return q;
      },
      single: async () => {
        const r = await run();
        if (r.error) return r;
        if (r.data?.length !== 1) throw new Error("postgrest stand-in: expected one row");
        return { data: r.data[0], error: null };
      },
      maybeSingle: async () => {
        const r = await run();
        if (r.error) return { data: null, error: r.error };
        const rows = r.data ?? [];
        if (rows.length > 1) return { data: null, error: { code: "PGRST116", message: "more than one row" } };
        return { data: rows[0] ?? null, error: null };
      },
      then: <T>(resolve: (r: Result) => T, reject?: (e: unknown) => T) => run().then(resolve, reject),
    };
    return q;
  };
  async function rpc(name: string, args: { p_run: unknown; p_results: unknown }) {
    if (name !== "record_eval_run") throw new Error("postgrest stand-in: unsupported RPC");
    const result = await db.query("SELECT public.record_eval_run($1::jsonb, $2::jsonb) AS id", [
      JSON.stringify(args.p_run), JSON.stringify(args.p_results),
    ]);
    return { data: result.rows[0].id, error: null };
  }
  return { from, rpc } as unknown as SupabaseClient;
}
