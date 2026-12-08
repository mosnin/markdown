import { describe, it, expect } from "vitest";
import { type SupabaseClient } from "@supabase/supabase-js";
import {
  buildFileNotes,
  loadFileNotes,
  notesFor,
  FILE_NOTES_PER_PATH,
  type FileNoteEventRow,
  type FileNoteSessionRow,
} from "@/server/services/file_notes_service";

/**
 * File notes: what earlier sessions said about a file, served when an agent is
 * about to change it.
 *
 *   1. Deterministic: the same log gives the same notes, whatever order the
 *      rows arrive in.
 *   2. The asking session never gets its own notes back.
 *   3. At most three notes per path, newest first.
 *   4. Only deliberate notes count; edits and reads are not notes.
 *   5. Paths an old shim logged absolute are made repo-relative, so they reach
 *      an agent on another machine.
 */

const A = "aaaaaaaa-0000-0000-0000-000000000000";
const B = "bbbbbbbb-0000-0000-0000-000000000000";
const C = "cccccccc-0000-0000-0000-000000000000";

const sessions: FileNoteSessionRow[] = [
  { id: A, agent_tool: "claude_code", account_label: "plan-a", end_reason: "usage_capped", cwd: "~/code/repo" },
  { id: B, agent_tool: "codex", account_label: null, end_reason: null, cwd: "/srv/ci/repo" },
  { id: C, agent_tool: "claude_code", account_label: null, end_reason: null, cwd: null },
];

function event(overrides: Partial<FileNoteEventRow>): FileNoteEventRow {
  return {
    session_id: A,
    sequence: 1,
    event_type: "decision",
    summary: "Charges are idempotent on the request id",
    files: ["src/charges/create.ts"],
    importance: 5,
    occurred_at: "2026-11-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("buildFileNotes", () => {
  it("is deterministic whatever order the rows arrive in", () => {
    const rows = [
      event({ sequence: 1, summary: "one", occurred_at: "2026-11-01T10:00:00.000Z" }),
      event({ session_id: B, sequence: 4, summary: "two", occurred_at: "2026-11-01T10:00:00.000Z" }),
      event({ sequence: 2, summary: "three", occurred_at: "2026-11-02T10:00:00.000Z" }),
      event({ session_id: B, sequence: 5, summary: "four", files: ["src/other.ts"] }),
    ];
    const forward = buildFileNotes(rows, sessions);
    const backward = buildFileNotes([...rows].reverse(), sessions);
    expect(backward).toEqual(forward);
    expect(forward[0].notes.map((n) => n.summary)).toEqual(["three", "one", "two"]);
  });

  it("leaves the asking session's own notes out", () => {
    const rows = [
      event({ session_id: A, summary: "mine" }),
      event({ session_id: B, summary: "theirs" }),
    ];
    const index = buildFileNotes(rows, sessions, { excludeSessionId: A });
    expect(index.flatMap((e) => e.notes.map((n) => n.summary))).toEqual(["theirs"]);
  });

  it("keeps at most three notes per path, newest first", () => {
    const rows = [1, 2, 3, 4, 5].map((day) =>
      event({ sequence: day, summary: `day ${day}`, occurred_at: `2026-11-0${day}T10:00:00.000Z` })
    );
    const [entry] = buildFileNotes(rows, sessions);
    expect(entry.notes).toHaveLength(FILE_NOTES_PER_PATH);
    expect(entry.notes.map((n) => n.summary)).toEqual(["day 5", "day 4", "day 3"]);
  });

  it("counts only deliberate notes that name a file", () => {
    const rows = [
      event({ event_type: "file_edit", summary: "Edit: src/charges/create.ts" }),
      event({ event_type: "note", importance: 2, summary: "low" }),
      event({ event_type: "note", files: [], summary: "no file" }),
      event({ event_type: "blocker", summary: "  " }),
      event({ event_type: "question", importance: 4, summary: "Should retries keep the key?" }),
    ];
    const index = buildFileNotes(rows, sessions);
    expect(index.flatMap((e) => e.notes.map((n) => n.summary))).toEqual([
      "Should retries keep the key?",
    ]);
  });

  it("says the same thing once per path", () => {
    const rows = [
      event({ sequence: 1, summary: "Do not touch the ledger" }),
      event({ session_id: B, sequence: 9, summary: "Do not touch the ledger" }),
    ];
    const [entry] = buildFileNotes(rows, sessions);
    expect(entry.notes).toHaveLength(1);
  });

  it("makes legacy absolute paths repo-relative against the logging session", () => {
    const rows = [
      event({ session_id: A, sequence: 1, summary: "from a laptop", files: ["~/code/repo/src/charges/create.ts"] }),
      event({ session_id: B, sequence: 2, summary: "from CI", files: ["/srv/ci/repo/src/charges/create.ts"] }),
    ];
    const index = buildFileNotes(rows, sessions);
    expect(index).toHaveLength(1);
    expect(index[0].path).toBe("src/charges/create.ts");
    expect(index[0].notes).toHaveLength(2);
  });

  it("labels the author the way peers see it, with how its session ended", () => {
    const [entry] = buildFileNotes([event({})], sessions);
    expect(entry.notes[0].agent_label).toBe("claude_code (plan-a)");
    expect(entry.notes[0].end_reason).toBe("usage_capped");
  });
});

describe("notesFor", () => {
  const index = buildFileNotes(
    [
      event({ sequence: 1, summary: "on the file", files: ["src/charges/create.ts"] }),
      event({ sequence: 2, summary: "on the directory", files: ["src/charges"], occurred_at: "2026-11-02T10:00:00.000Z" }),
      event({ sequence: 3, summary: "on a sibling", files: ["src/charges_old.ts"] }),
    ],
    sessions
  );

  it("returns notes on the file and on directories holding it, never a sibling", () => {
    expect(notesFor(index, "src/charges/create.ts").map((n) => n.summary)).toEqual([
      "on the directory",
      "on the file",
    ]);
  });

  it("returns notes on files inside a directory being claimed", () => {
    expect(notesFor(index, "src/charges/").map((n) => n.summary)).toEqual([
      "on the directory",
      "on the file",
    ]);
  });

  it("finds notes for an absolute path from any checkout", () => {
    expect(notesFor(index, "/Users/bo/src/repo/src/charges/create.ts")).toHaveLength(2);
  });
});

describe("loadFileNotes", () => {
  it("reads sessions only from the project it was asked about", async () => {
    const calls: Array<{ table: string; filters: Array<[string, string, unknown]> }> = [];
    const client = {
      from(table: string) {
        const filters: Array<[string, string, unknown]> = [];
        calls.push({ table, filters });
        const builder: Record<string, unknown> = {
          select: () => builder,
          eq: (col: string, val: unknown) => (filters.push(["eq", col, val]), builder),
          gte: (col: string, val: unknown) => (filters.push(["gte", col, val]), builder),
          in: (col: string, val: unknown) => (filters.push(["in", col, val]), builder),
          order: () => builder,
          limit: () => builder,
          then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
            resolve({
              data:
                table === "session_events"
                  ? [event({ session_id: B, summary: "from CI", files: ["/srv/ci/repo/src/a.ts"] })]
                  : sessions.filter((s) => s.id === B),
              error: null,
            }),
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    const index = await loadFileNotes(client, "project-1", { excludeSessionId: A });

    expect(index).toEqual([
      expect.objectContaining({ path: "src/a.ts" }),
    ]);
    const sessionCall = calls.find((c) => c.table === "agent_sessions")!;
    expect(sessionCall.filters).toContainEqual(["eq", "project_id", "project-1"]);
    const eventCall = calls.find((c) => c.table === "session_events")!;
    expect(eventCall.filters).toContainEqual(["eq", "project_id", "project-1"]);
  });
});
