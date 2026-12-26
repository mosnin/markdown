import { type SupabaseClient } from "@supabase/supabase-js";
import { RepositoryError } from "@/server/domain/errors";
import { listProjectFileNoteEvents } from "@/server/repositories/session_event_repository";
import {
  FILE_NOTE_EVENT_TYPES,
  FILE_NOTE_MIN_IMPORTANCE,
  FILE_NOTES_SCAN_LIMIT,
  buildFileNotes,
  type FileNotesEntry,
  type FileNoteSessionRow,
} from "./file_notes_core";
export * from "./file_notes_core";

/** Session ids per lookup. */
const SESSION_BATCH = 100;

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
