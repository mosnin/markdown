import { withRelayReceipt } from "@/server/services/relay_receipt";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildFileNotes,
  type FileNoteEventRow,
  type FileNoteSessionRow,
} from "@/server/services/file_notes_service";

/**
 * File notes through the shim: the CLI run as a real process against a stub
 * relay whose file-notes endpoint is the real index builder.
 *
 * What is proved here is the part the server cannot prove on its own:
 *
 *   - paths leave the machine relative to the repository, whatever checkout
 *     they were typed or opened in;
 *   - a note logged in one checkout reaches an agent in another checkout the
 *     first time it opens the file, and only the first time;
 *   - a read with nothing to say prints nothing.
 */

interface Received {
  path: string;
  method: string;
  body: Record<string, unknown>;
}

// Each case spawns the CLI several times in sequence; on a loaded machine that
// outlasts the default five seconds without anything being wrong.
vi.setConfig({ testTimeout: 30_000 });

let server: Server;
let baseUrl: string;
let received: Received[];
let sessions: Map<string, FileNoteSessionRow>;
let logged: FileNoteEventRow[];
let checkinReply: Record<string, unknown>;

const CLI = join(process.cwd(), "cli", "poggle.mjs");

/** Open-or-resume by external id, as the real ingest does. */
function sessionFor(body: Record<string, unknown>): string {
  if (typeof body.session_id === "string") return body.session_id;
  const descriptor = (body.session ?? {}) as Record<string, string>;
  const id = `sess-${descriptor.external_id}`;
  if (!sessions.has(id)) {
    sessions.set(id, {
      id,
      agent_tool: descriptor.agent_tool ?? "custom",
      account_label: descriptor.account_label ?? null,
      end_reason: null,
      cwd: descriptor.cwd ?? null,
    });
  }
  return id;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const url = new URL(req.url ?? "/", "http://stub");
      received.push({ path: url.pathname + url.search, method: req.method ?? "", body });

      const json = (data: unknown) => {
        res.writeHead(Array.isArray(body.events) ? 202 : 200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data }));
      };

      switch (url.pathname) {
        case "/api/v1/relay/events": {
          const sessionId = sessionFor(body);
          for (const event of (body.events as Array<Record<string, unknown>>) ?? []) {
            logged.push({
              session_id: sessionId,
              sequence: logged.length + 1,
              event_type: String(event.event_type),
              summary: String(event.summary),
              files: (event.files as string[]) ?? [],
              importance: Number(event.importance ?? 3),
              occurred_at: String(event.occurred_at),
            });
          }
          return json(withRelayReceipt(JSON.parse(raw), { session_id: sessionId, accepted: (body.events as unknown[]).length, duplicates: 0, last_sequence: logged.length }));
        }
        case "/api/v1/relay/file_notes":
          return json({
            paths: buildFileNotes(logged, [...sessions.values()], {
              excludeSessionId: url.searchParams.get("session_id"),
            }),
          });
        case "/api/v1/relay/checkin":
          return json(checkinReply);
        case "/api/v1/relay/handoff":
          res.writeHead(200, { "content-type": "text/markdown" });
          return res.end("# Handoff");
        default:
          return json({});
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  received = [];
  sessions = new Map();
  logged = [];
  checkinReply = { peers: [], conflicts: [] };
});

/** A fresh git checkout of "the same repository" at its own path. */
function checkout(name: string): string {
  const dir = join(mkdtempSync(join(tmpdir(), `poggle-${name}-`)), "repo");
  mkdirSync(join(dir, "src", "charges"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, ".poggle.json"), JSON.stringify({ project: "acme-api" }));
  return dir;
}

function run(
  cwd: string,
  args: string[],
  payload?: Record<string, unknown>
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: {
        ...process.env,
        POGGLE_API_URL: baseUrl,
        POGGLE_TOKEN: "pgr_v1_" + "a".repeat(64),
        POGGLE_PROJECT: "acme-api",
        HOME: cwd,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += String(c)));
    child.stderr.on("data", (c) => (stderr += String(c)));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
    child.stdin.end(payload ? JSON.stringify(payload) : "");
  });
}

function hook(cwd: string, name: string, sessionId: string, extra: Record<string, unknown> = {}) {
  return run(cwd, ["hook", name], {
    session_id: sessionId,
    transcript_path: "/nonexistent/transcript.jsonl",
    cwd,
    hook_event_name: name,
    ...extra,
  });
}

function read(cwd: string, sessionId: string, file: string) {
  return hook(cwd, "PostToolUse", sessionId, {
    tool_name: "Read",
    tool_input: { file_path: join(cwd, file) },
    tool_response: { type: "text" },
  });
}

function contextOf(stdout: string): string | null {
  if (!stdout.trim()) return null;
  const parsed = JSON.parse(stdout);
  expect(parsed.hookSpecificOutput.hookEventName).toBe("PostToolUse");
  return parsed.hookSpecificOutput.additionalContext;
}

describe("paths leave the machine repo-relative", () => {
  it("sends a hook's absolute path relative to the repository root", async () => {
    const repo = checkout("rel");
    await hook(repo, "PostToolUse", "cc-rel", {
      tool_name: "Edit",
      tool_input: { file_path: join(repo, "src/charges/create.ts") },
      tool_response: { success: true },
    });

    const edit = logged.find((e) => e.event_type === "file_edit")!;
    expect(edit.files).toEqual(["src/charges/create.ts"]);
    expect(edit.summary).toBe("Edit: src/charges/create.ts");
  });

  it("logs a note against files with --files, and keeps the flag out of the summary", async () => {
    const repo = checkout("log");
    const { code } = await run(join(repo, "src"), [
      "log",
      "decision",
      "Charges",
      "are",
      "idempotent",
      "--files",
      `charges/create.ts,${join(repo, "src/charges")}/`,
    ]);

    expect(code).toBe(0);
    expect(logged).toHaveLength(1);
    expect(logged[0].summary).toBe("Charges are idempotent");
    expect(logged[0].files).toEqual(["src/charges/create.ts", "src/charges"]);
  });

  it("claims and releases repo-relative paths from checkin", async () => {
    const repo = checkout("claim");
    await run(repo, ["log", "test_run", "Open a scoped session"]);
    checkinReply = {
      peers: [],
      conflicts: [],
      file_notes: [
        {
          resource: "src/charges",
          notes: [
            {
              session_id: "sess-old",
              sequence: 3,
              event_type: "decision",
              summary: "Charges are idempotent on the request id",
              occurred_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
              agent_label: "codex (plan-b)",
              end_reason: "usage_capped",
            },
          ],
        },
      ],
    };

    const { stdout } = await run(repo, [
      "checkin",
      "--claim",
      `${join(repo, "src/charges")}/`,
      "--release",
      "./src/old.ts",
    ]);

    const call = received.find((r) => r.path === "/api/v1/relay/checkin")!;
    expect(call.body.claim).toEqual([{ resource: "src/charges" }]);
    expect(call.body.release).toEqual(["src/old.ts"]);
    expect(stdout).toContain("Notes from earlier agents on src/charges:");
    expect(stdout).toContain(
      "- decision, 2h ago, codex (plan-b), ended usage_capped: Charges are idempotent on the request id"
    );
  });
});

describe("file notes reach the next agent", () => {
  it("delivers a note logged in one checkout on the first read in another, and not again", async () => {
    // Session A, on one machine, logs a decision about a file.
    const laptop = checkout("laptop");
    await run(laptop, [
      "log",
      "decision",
      "Charges are idempotent on the request id; do not add a second key",
      "--files",
      join(laptop, "src/charges/create.ts"),
    ]);

    // Session B, in a different checkout path, starts and opens that file.
    const runner = checkout("runner");
    await hook(runner, "SessionStart", "cc-runner", { source: "startup" });

    const first = contextOf((await read(runner, "cc-runner", "src/charges/create.ts")).stdout);
    expect(first).toContain("Notes from earlier agents on src/charges/create.ts:");
    expect(first).toContain("- decision, ");
    expect(first).toContain("Charges are idempotent on the request id; do not add a second key");
    // Short: a header and one line per note.
    expect(first!.split("\n")).toHaveLength(2);

    // Read again: already said.
    expect((await read(runner, "cc-runner", "src/charges/create.ts")).stdout).toBe("");
  });

  it("says a directory note once, and never for a sibling", async () => {
    const laptop = checkout("dir-a");
    await run(laptop, ["log", "note", "Retries live in the middleware now", "--files", "src/charges"]);

    const runner = checkout("dir-b");
    await hook(runner, "SessionStart", "cc-dir", { source: "startup" });

    expect(contextOf((await read(runner, "cc-dir", "src/charges_old.ts")).stdout)).toBeNull();
    expect(contextOf((await read(runner, "cc-dir", "src/charges/create.ts")).stdout)).toContain(
      "Retries live in the middleware now"
    );
    expect((await read(runner, "cc-dir", "src/charges/retry.ts")).stdout).toBe("");
  });

  it("does not hand an agent its own notes", async () => {
    const repo = checkout("own");
    await hook(repo, "SessionStart", "cc-own", { source: "startup" });
    await run(repo, ["log", "note", "my own note", "--files", "src/charges/create.ts"]);
    // The next check-in refreshes the index, which leaves this session out.
    await hook(repo, "SessionStart", "cc-own", { source: "resume" });

    expect((await read(repo, "cc-own", "src/charges/create.ts")).stdout).toBe("");
  });

  it("prints nothing when there is nothing to say", async () => {
    const repo = checkout("quiet");
    await hook(repo, "SessionStart", "cc-quiet", { source: "startup" });

    const { code, stdout } = await read(repo, "cc-quiet", "src/charges/create.ts");
    expect(code).toBe(0);
    expect(stdout).toBe("");
  });

  it("fetches the index once per run, not once per read", async () => {
    const repo = checkout("once");
    await hook(repo, "SessionStart", "cc-once", { source: "startup" });
    await read(repo, "cc-once", "src/a.ts");
    await read(repo, "cc-once", "src/b.ts");

    const fetches = received.filter((r) => r.path.startsWith("/api/v1/relay/file_notes"));
    expect(fetches).toHaveLength(1);
    expect(fetches[0].path).toContain("session_id=sess-cc-once");
  });
});
