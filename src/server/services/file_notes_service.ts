import { type SupabaseClient } from "@supabase/supabase-js";
import { RepositoryError } from "@/server/domain/errors";
import { listProjectFileNoteEvents } from "@/server/repositories/session_event_repository";
import {
  normalisePath,
  pathMatches,
  toRepoRelative,
} from "@/server/services/relay_paths";

/**
 * File notes: what earlier sessions logged against a file, served when an
 * agent is about to change that file.
 *
 * The handoff brief is read once, at session start, under a token budget, and
 * lists files last. A decision about `src/charges/` taken three sessions ago
 * falls out of it — and the moment that decision matters is not session start
 * but the first time somebody opens `src/charges/create.ts`. So the same log is
 * indexed by path and handed over at that moment: by the hook when the agent
 * reads or edits the file, and by check-in when it claims it.
 *
 * Deterministic and model-free, like the brief: the same log gives the same
 * notes. Only what an agent or a person deliberately said counts — decisions,
 * blockers, questions and notes that name a file. Edits and reads are not
 * notes; the repository already says what changed.
 */

/** Event types that carry something a later agent could not re-derive. */
export const FILE_NOTE_EVENT_TYPES = ["decision", "blocker", "question", "note"] as const;
/** Salience floor. Notes default to 3, which is what logging one on purpose gives. */
export const FILE_NOTE_MIN_IMPORTANCE = 3;
/** Notes per path. More than three and the newest one stops being read. */
export const FILE_NOTES_PER_PATH = 3;
/** Paths in one index. Bounds what a hook caches and what a request returns. */
export const FILE_NOTES_MAX_PATHS = 300;
/** Events scanned, newest first, to build an index. */
export const FILE_NOTES_SCAN_LIMIT = 1000;
/** Session ids per lookup. */
const SESSION_BATCH = 100;

export interface FileNote {
  session_id: string;
  sequence: number;
  event_type: string;
  summary: string;
  occurred_at: string;
  /** Who wrote it, as peers see it: `codex (plan-b)`. */
  agent_label: string;
  /** How that session ended, null while it is running. */
  end_reason: string | null;
}

export interface FileNotesEntry {
  path: string;
  notes: FileNote[];
}

export interface FileNoteEventRow {
  session_id: string;
  sequence: number;
  event_type: string;
  summary: string;
  files: string[] | null;
  importance: number;
  occurred_at: string;
}

export interface FileNoteSessionRow {
  id: string;
  agent_tool: string;
  account_label: string | null;
  end_reason: string | null;
  cwd: string | null;
}

export interface BuildFileNotesOptions {
  excludeSessionId?: string | null;
  perPath?: number;
  maxPaths?: number;
}

function labelOf(session: FileNoteSessionRow | undefined): string {
  if (!session) return "an earlier agent";
  return session.account_label
    ? `${session.agent_tool} (${session.account_label})`
    : session.agent_tool;
}

/** Newest first, with a total order so equal timestamps cannot reorder. */
function compareEvents(
  a: Pick<FileNoteEventRow, "occurred_at" | "session_id" | "sequence">,
  b: Pick<FileNoteEventRow, "occurred_at" | "session_id" | "sequence">
): number {
  if (a.occurred_at !== b.occurred_at) return a.occurred_at < b.occurred_at ? 1 : -1;
  if (a.session_id !== b.session_id) return a.session_id < b.session_id ? -1 : 1;
  return b.sequence - a.sequence;
}

/**
 * Group events into one entry per path.
 *
 * Pure. Paths logged absolute by an older shim are made repo-relative against
 * the logging session's working directory when they lie inside it. The asking
 * session is left out: an agent's own notes are not news to it.
 */
export function buildFileNotes(
  events: readonly FileNoteEventRow[],
  sessions: readonly FileNoteSessionRow[],
  options: BuildFileNotesOptions = {}
): FileNotesEntry[] {
  const perPath = options.perPath ?? FILE_NOTES_PER_PATH;
  const maxPaths = options.maxPaths ?? FILE_NOTES_MAX_PATHS;
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const types = new Set<string>(FILE_NOTE_EVENT_TYPES);

  const byPath = new Map<string, { notes: FileNote[]; summaries: Set<string> }>();
  const order: string[] = [];

  for (const event of [...events].sort(compareEvents)) {
    if (options.excludeSessionId && event.session_id === options.excludeSessionId) continue;
    if (!types.has(event.event_type)) continue;
    if (event.importance < FILE_NOTE_MIN_IMPORTANCE) continue;
    const summary = event.summary?.trim();
    if (!summary) continue;

    const session = sessionById.get(event.session_id);
    const paths = new Set(
      (event.files ?? [])
        .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
        .map((f) => toRepoRelative(f, session?.cwd))
        .filter((f) => f !== ".")
    );

    for (const path of paths) {
      let entry = byPath.get(path);
      if (!entry) {
        if (byPath.size >= maxPaths) continue;
        entry = { notes: [], summaries: new Set() };
        byPath.set(path, entry);
        order.push(path);
      }
      if (entry.notes.length >= perPath || entry.summaries.has(summary)) continue;
      entry.summaries.add(summary);
      entry.notes.push({
        session_id: event.session_id,
        sequence: event.sequence,
        event_type: event.event_type,
        summary,
        occurred_at: event.occurred_at,
        agent_label: labelOf(session),
        end_reason: session?.end_reason ?? null,
      });
    }
  }

  // `order` is already newest-note-first, because events were walked newest
  // first and a path joins the order at its newest note.
  return order.map((path) => ({ path, notes: byPath.get(path)!.notes }));
}

/**
 * The notes that bear on one path: notes about the path itself, about a
 * directory holding it, or — when `resource` is a directory — about files
 * inside it. Newest first, one copy of each note, at most `limit`.
 */
export function notesFor(
  index: readonly FileNotesEntry[],
  resource: string,
  limit = FILE_NOTES_PER_PATH
): FileNote[] {
  const target = normalisePath(resource);
  if (!target) return [];

  const seen = new Set<string>();
  const found: FileNote[] = [];
  for (const entry of index) {
    const relevant = pathMatches(entry.path, target) || pathMatches(target, entry.path);
    if (!relevant) continue;
    for (const note of entry.notes) {
      const key = `${note.session_id}:${note.sequence}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(note);
    }
  }

  return found.sort(compareEvents).slice(0, limit);
}

/**
 * Build the index for a project.
 *
 * Callers must already have checked that the project belongs to the caller's
 * workspace; this reads by project id.
 */
export async function loadFileNotes(
  client: SupabaseClient,
  projectId: string,
  options: { excludeSessionId?: string | null } = {}
): Promise<FileNotesEntry[]> {
  const events = await listProjectFileNoteEvents(client, projectId, {
    types: FILE_NOTE_EVENT_TYPES,
    minImportance: FILE_NOTE_MIN_IMPORTANCE,
    limit: FILE_NOTES_SCAN_LIMIT,
  });

  const withFiles = events.filter((e) => (e.files ?? []).length > 0);
  if (withFiles.length === 0) return [];

  // Batched so a long history cannot turn into one oversized query string.
  const sessionIds = [...new Set(withFiles.map((e) => e.session_id))];
  const sessions: FileNoteSessionRow[] = [];
  for (let i = 0; i < sessionIds.length; i += SESSION_BATCH) {
    const { data, error } = await client
      .from("agent_sessions")
      .select("id, agent_tool, account_label, end_reason, cwd")
      .eq("project_id", projectId)
      .in("id", sessionIds.slice(i, i + SESSION_BATCH));

    if (error) {
      throw new RepositoryError(`Failed to load sessions for file notes: ${error.message}`);
    }
    sessions.push(...((data ?? []) as FileNoteSessionRow[]));
  }

  return buildFileNotes(withFiles, sessions, {
    excludeSessionId: options.excludeSessionId,
  });
}
