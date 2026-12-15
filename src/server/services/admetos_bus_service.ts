import type { SupabaseClient } from "@supabase/supabase-js";
import { inngest } from "@/lib/inngest/client";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { attachTraceparent, pendingOutboxRow } from "@/server/services/admetos_outbox_service";
import {
  POGGLE_EVENTS,
  admetosBusConfig,
  type PoggleChange,
  type PoggleEvent,
} from "@/lib/admetos/bus";
import {
  contextRecordCard,
  foreignLink,
  link,
  logEntryCard,
  noteCard,
  poggleUrn,
  sessionCard,
  sessionTitle,
  verificationCard,
  type Link,
} from "@/lib/admetos/objects";

/**
 * Poggle on the Admetos event bus.
 *
 * Every publishable change is first a row in the Admetos outbox, written by a
 * trigger in the same transaction as the change
 * (supabase/migrations/20261211000001_admetos_outbox.sql), so a crash after
 * the commit delays the event and never loses it. The outbox is the source of
 * truth (src/server/services/admetos_outbox_service.ts).
 *
 * A service that changes a core record still awaits `scheduleAdmetosEvent()`.
 * That is the fast path: it is a no-op unless the bus is configured, finds the
 * change's outbox row, keeps the request's `traceparent` on it so the publish
 * continues the request's trace, and hands it to Inngest
 * (src/lib/inngest/functions/publish_admetos_event.ts), which sends that row
 * now. If any of that fails, the drain
 * (src/lib/inngest/functions/drain_admetos_outbox.ts) sends the row within a
 * minute or two. It never throws: a change must never fail because of the bus.
 *
 * The event's org is the Admetos org the workspace owner signed in with
 * (`admetos_identities.org_id`). Poggle workspaces are single-owner, so there
 * is no team to mirror an org onto; a workspace whose owner never signed in
 * with Admetos publishes nothing.
 */

export type AdmetosPublishRequest = {
  workspaceId: string;
  event: PoggleEvent;
  recordId: string;
};

/** Log entries this salient (the ones every brief carries) are published. */
export const PUBLISHED_LOG_IMPORTANCE = 5;

/** The incoming request's traceparent, when this runs inside one. */
async function requestTraceparent(): Promise<string | undefined> {
  try {
    const { headers } = await import("next/headers");
    return (await headers()).get("traceparent") ?? undefined;
  } catch {
    return undefined; // not in a request (a script, the MCP stdio server, a test)
  }
}

/**
 * The fast path for one change. Resolves true when the change is queued in
 * the outbox (it will be published, now or by the drain), false when the bus
 * is off or there is nothing to publish (the workspace has no Admetos org, the
 * change was not queued). Never throws.
 */
export async function scheduleAdmetosEvent(
  req: AdmetosPublishRequest & { traceparent?: string },
): Promise<boolean> {
  if (!(req.event in POGGLE_EVENTS) || !admetosBusConfig()) return false;
  const traceparent = (req.traceparent ?? (await requestTraceparent()))?.trim().toLowerCase();
  const fields = { event: req.event, workspaceId: req.workspaceId, recordId: req.recordId };

  try {
    const admin = createAdminClient();
    const row = await pendingOutboxRow(admin, req);
    if (!row) return false;
    if (traceparent && !row.traceparent) await attachTraceparent(admin, row.id, traceparent);
  } catch (err) {
    logger.error({ ...fields, err: err instanceof Error ? err.message : String(err) }, "admetos bus: outbox unreadable");
    return false;
  }

  try {
    await inngest.send({
      name: "admetos/publish",
      data: { workspaceId: req.workspaceId, event: req.event, recordId: req.recordId, ...(traceparent ? { traceparent } : {}) },
    });
  } catch (err) {
    // Queued all the same: the drain sends it.
    logger.warn({ ...fields, err: err instanceof Error ? err.message : String(err) }, "admetos bus: left to the outbox drain");
  }
  return true;
}

/** The Admetos org a workspace publishes under, or null. */
export async function admetosOrgForWorkspace(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<string | null> {
  const { data: ws } = await admin
    .from("workspaces")
    .select("owner_id")
    .eq("id", workspaceId)
    .maybeSingle();
  const ownerId = (ws as { owner_id?: string } | null)?.owner_id;
  if (!ownerId) return null;
  const { data: identity } = await admin
    .from("admetos_identities")
    .select("org_id")
    .eq("user_id", ownerId)
    .maybeSingle();
  return (identity as { org_id?: string | null } | null)?.org_id ?? null;
}

function ms(value: string | null | undefined, fallback: number): number {
  const t = value ? Date.parse(value) : NaN;
  return Number.isFinite(t) ? t : fallback;
}

type SessionRow = {
  id: string;
  workspace_id: string;
  title: string | null;
  agent_tool: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  resumed_from_session_id: string | null;
};

const SESSION_COLUMNS =
  "id, workspace_id, title, agent_tool, status, started_at, ended_at, resumed_from_session_id";

/**
 * The change as it reads now, or null when the record is gone, has left the
 * workspace, or no longer matches the event (a session that has not ended
 * does not publish `session.ended`).
 */
export async function admetosSnapshot(
  admin: SupabaseClient,
  req: AdmetosPublishRequest,
): Promise<PoggleChange | null> {
  const now = Date.now();
  switch (req.event) {
    case "revision.recorded": {
      const notice = await admin.from("record_notices")
        .select("id,workspace_id,org_id,origin,seq,created_at")
        .eq("workspace_id",req.workspaceId).eq("id",req.recordId).maybeSingle();
      if (notice.error) throw Error("Cannot resolve record notice");
      const row = notice.data;
      if (!row) return null;
      const publication = await admin.from("record_publications").select("org_id")
        .eq("workspace_id",req.workspaceId).eq("origin",row.origin).eq("org_id",row.org_id).maybeSingle();
      if (publication.error) throw Error("Cannot verify publication settings");
      if (!publication.data) return null;
      return {
        event:req.event, recordId:row.id, at:ms(row.created_at,now),
        subject:poggleUrn("revision",row.id),
        object:{is:"document",title:"Workspace revision"}, links:[],
        ids:{revisionId:row.id, sequence:row.seq, origin:row.origin},
      };
    }
    case "session.started":
    case "session.ended": {
      const { data } = await admin
        .from("agent_sessions")
        .select(SESSION_COLUMNS)
        .eq("id", req.recordId)
        .maybeSingle();
      const s = data as SessionRow | null;
      if (!s || s.workspace_id !== req.workspaceId) return null;
      if (req.event === "session.ended" && s.status !== "ended") return null;
      const links: Link[] = [];
      if (s.resumed_from_session_id) {
        const { data: prev } = await admin
          .from("agent_sessions")
          .select(SESSION_COLUMNS)
          .eq("id", s.resumed_from_session_id)
          .maybeSingle();
        const p = prev as SessionRow | null;
        if (p && p.workspace_id === s.workspace_id) {
          links.push(link("from", "session", p.id, "thread", sessionTitle(p)));
        }
      }
      return {
        event: req.event,
        recordId: s.id,
        at: req.event === "session.ended" ? ms(s.ended_at, now) : ms(s.started_at, now),
        subject: poggleUrn("session", s.id),
        object: sessionCard(s),
        links,
        ids: { sessionId: s.id },
      };
    }
    case "log_entry.created": {
      const { data } = await admin
        .from("session_events")
        .select("id, workspace_id, session_id, event_type, importance, occurred_at")
        .eq("id", req.recordId)
        .maybeSingle();
      const e = data as {
        id: string;
        workspace_id: string;
        session_id: string;
        event_type: string;
        importance: number;
        occurred_at: string;
      } | null;
      if (!e || e.workspace_id !== req.workspaceId) return null;
      if (e.importance < PUBLISHED_LOG_IMPORTANCE) return null;
      const { data: sess } = await admin
        .from("agent_sessions")
        .select(SESSION_COLUMNS)
        .eq("id", e.session_id)
        .maybeSingle();
      const s = sess as SessionRow | null;
      const links: Link[] =
        s && s.workspace_id === e.workspace_id
          ? [link("part_of", "session", s.id, "thread", sessionTitle(s))]
          : [];
      return {
        event: req.event,
        recordId: e.id,
        at: ms(e.occurred_at, now),
        subject: poggleUrn("log_entry", e.id),
        object: logEntryCard(e),
        links,
        ids: { logEntryId: e.id, sessionId: e.session_id },
      };
    }
    case "note.created": {
      const { data } = await admin
        .from("notes")
        .select("id, title, status, created_at, boxes!inner(workspace_id)")
        .eq("id", req.recordId)
        .maybeSingle();
      const n = data as {
        id: string;
        title: string;
        status: string;
        created_at: string;
        boxes: { workspace_id: string } | { workspace_id: string }[];
      } | null;
      if (!n || n.status === "trashed") return null;
      const box = Array.isArray(n.boxes) ? n.boxes[0] : n.boxes;
      if (box?.workspace_id !== req.workspaceId) return null;
      return {
        event: req.event,
        recordId: n.id,
        at: ms(n.created_at, now),
        subject: poggleUrn("note", n.id),
        object: noteCard(n),
        links: [],
        ids: { noteId: n.id },
      };
    }
    case "verification.passed":
    case "verification.failed": {
      const { data } = await admin
        .from("eval_runs")
        .select("id, workspace_id, suite_id, subject_urn, verdict, pass_rate, passed, failed, unevaluable, total, created_at")
        .eq("id", req.recordId)
        .maybeSingle();
      const r = data as {
        id: string;
        workspace_id: string;
        suite_id: string;
        subject_urn: string;
        verdict: string;
        pass_rate: number | string | null;
        passed: number;
        failed: number;
        unevaluable: number;
        total: number;
        created_at: string;
      } | null;
      if (!r || r.workspace_id !== req.workspaceId) return null;
      // The event names the verdict the run recorded, never another.
      if ((req.event === "verification.passed") !== (r.verdict === "pass")) return null;
      if (r.verdict !== "pass" && r.verdict !== "fail") return null;
      const { data: suite } = await admin
        .from("eval_suites")
        .select("id, slug, name, workspace_id")
        .eq("id", r.suite_id)
        .maybeSingle();
      const s = suite as { id: string; slug: string; name: string; workspace_id: string } | null;
      if (!s || s.workspace_id !== r.workspace_id) return null;
      const about = foreignLink("about", r.subject_urn);
      const rate = r.pass_rate === null ? null : Number(r.pass_rate);
      return {
        event: req.event,
        recordId: r.id,
        at: ms(r.created_at, now),
        subject: poggleUrn("verification", r.id),
        object: verificationCard({ suite_name: s.name, verdict: r.verdict }),
        links: about ? [about] : [],
        ids: {
          verificationId: r.id,
          suiteId: s.id,
          suite: s.slug,
          verdict: r.verdict,
          subjectUrn: r.subject_urn,
          ...(rate !== null && Number.isFinite(rate) ? { passRate: String(rate) } : {}),
          passed: String(r.passed),
          failed: String(r.failed),
          unevaluable: String(r.unevaluable),
          total: String(r.total),
        },
      };
    }
    case "drift.detected": {
      // Delivered from what the first drifting check saw, never from the live
      // record: a later check may have changed its status or counts since.
      const { data } = await admin
        .from("context_records")
        .select("id, workspace_id, agent_ref, run_ref, subject_urn, decided_at, drift_snapshot")
        .eq("id", req.recordId)
        .maybeSingle();
      const r = data as {
        id: string;
        workspace_id: string;
        agent_ref: string;
        run_ref: string | null;
        subject_urn: string | null;
        decided_at: string;
        drift_snapshot: { stale?: number; contradicted?: number; missing?: number; beliefs?: number; urns?: unknown } | null;
      } | null;
      if (!r || r.workspace_id !== req.workspaceId || !r.drift_snapshot) return null;
      const snap = r.drift_snapshot;
      const count = (n: unknown) => String(typeof n === "number" && Number.isFinite(n) ? n : 0);
      // The records the agent was wrong about, so their owners can see it. URNs only.
      const links: Link[] = [];
      const about = r.subject_urn ? foreignLink("about", r.subject_urn) : null;
      if (about) links.push(about);
      const urns = Array.isArray(snap.urns) ? snap.urns.filter((u): u is string => typeof u === "string") : [];
      for (const urn of new Set(urns)) {
        if (links.length >= 20) break;
        const l = foreignLink("mentions", urn);
        if (l && l.urn !== about?.urn) links.push(l);
      }
      return {
        event: req.event,
        recordId: r.id,
        at: ms(r.decided_at, now),
        subject: poggleUrn("context_record", r.id),
        object: contextRecordCard(),
        links,
        ids: {
          contextRecordId: r.id,
          agent: r.agent_ref,
          ...(r.run_ref ? { run: r.run_ref } : {}),
          beliefs: count(snap.beliefs),
          stale: count(snap.stale),
          contradicted: count(snap.contradicted),
          missing: count(snap.missing),
        },
      };
    }
  }
}
