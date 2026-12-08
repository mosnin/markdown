#!/usr/bin/env node
/**
 * Poggle relay CLI — the hook shim.
 *
 * This is the client half of the agent context relay. It runs inside an
 * agent's own process, as a hook, hundreds of times per session. Three rules
 * follow from that, and every design choice here serves them:
 *
 *   1. NEVER BLOCK THE AGENT. Every network call has a hard timeout. Every
 *      command exits 0 even when it fails. A relay outage must be invisible to
 *      the person coding; the worst acceptable outcome is a missing log entry.
 *
 *   2. NEVER LOSE AN EVENT TO A CRASH. Events are appended to an on-disk spool
 *      before they are sent, and the spool is flushed on the next invocation.
 *      This is not belt-and-braces: the single most important moment to
 *      capture — an agent being killed by a usage cap — is precisely the
 *      moment its in-flight HTTP request dies with it.
 *
 *   3. NO DEPENDENCIES. This has to run before `npm install`, inside a fresh
 *      container, on whatever Node the user has. Node 18+ for global fetch,
 *      nothing else.
 *
 * Commands:
 *   poggle init [--project <slug>]   install hooks into this repo
 *   poggle brief [--budget N]        print the handoff brief for this project
 *   poggle log <type> <summary> [--files a,b]  log one event
 *   poggle checkpoint --summary S    write a distilled checkpoint
 *   poggle end [--reason R]          close the current session
 *   poggle checkin [--intent "..."]  check in: peers, claims, conflicts
 *   poggle ship-transcript --path F  upload an agent transcript (incremental)
 *   poggle hook <HookEventName>      internal: called by an agent hook, JSON on stdin
 *   poggle status                    show config and spool state
 *
 * Configuration, in precedence order:
 *   env POGGLE_API_URL / POGGLE_TOKEN / POGGLE_PROJECT
 *   ./.poggle.json          (per repo, safe to commit — no secrets)
 *   ~/.poggle/config.json   (per machine, holds the token)
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const DEFAULT_API_URL = "https://poggle.xyz";
/** Hard cap on any request made from a hook. Tuned to be invisible to a human. */
const REQUEST_TIMEOUT_MS = 2500;
/** The brief is worth waiting a little longer for — it runs once, at startup. */
const BRIEF_TIMEOUT_MS = 8000;
/** Stop the spool from growing without bound if the relay is down for days. */
const MAX_SPOOL_EVENTS = 2000;

/**
 * Transcript shipping.
 *
 * MAX_TRANSCRIPT_CHUNK matches the server's per-request ceiling; a bigger
 * backlog is sent as several chunks rather than rejected.
 *
 * TRANSCRIPT_FLUSH_BYTES is the one that matters. Shipping only at PreCompact
 * and SessionEnd would lose precisely the session we exist to save: a hard
 * usage cap kills the process mid-tool-call and neither hook ever fires. So we
 * also ship opportunistically once this much new transcript has accumulated,
 * which bounds worst-case loss to roughly this many bytes instead of the whole
 * session.
 */
const MAX_TRANSCRIPT_CHUNK = 3 * 1024 * 1024;
const TRANSCRIPT_FLUSH_BYTES = 32 * 1024;
/** Transcript uploads are bigger than events; give them proportionally longer. */
const TRANSCRIPT_TIMEOUT_MS = 15000;

/**
 * How often the hook checks in on the agent's behalf.
 *
 * Check-in is what keeps this agent visible to its peers and its claims alive.
 * Doing it on every tool call would be wasteful; doing it only at session start
 * would let claims lapse mid-session and make a working agent look dead to
 * everyone else. Four minutes is well inside the 15-minute claim TTL, so a
 * couple of missed check-ins still cost nothing.
 */
const CHECKIN_INTERVAL_MS = 4 * 60 * 1000;

// ─── Config ─────────────────────────────────────────────────────────────────

function homeConfigPath() {
  return path.join(os.homedir(), ".poggle", "config.json");
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function gitOutput(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Derive the project slug.
 *
 * Preference order matters: an explicit slug is authoritative, then the git
 * remote (stable across machines and clones, which is what makes sessions from
 * a laptop and a CI runner land on one project), then the directory name.
 */
function deriveProject(cwd, explicit) {
  if (explicit) return explicit;
  const remote = gitOutput(["config", "--get", "remote.origin.url"], cwd);
  if (remote) {
    const cleaned = remote
      .replace(/^git@([^:]+):/, "")
      .replace(/^[a-z]+:\/\/[^/]+\//i, "")
      .replace(/\.git$/, "");
    if (cleaned) return cleaned.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  }
  return path.basename(cwd).toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
}

function loadConfig(cwd) {
  const home = readJsonSafe(homeConfigPath());
  const repo = readJsonSafe(path.join(cwd, ".poggle.json"));

  const apiUrl =
    process.env.POGGLE_API_URL || repo.api_url || home.api_url || DEFAULT_API_URL;
  const token = process.env.POGGLE_TOKEN || home.token || "";
  const project = deriveProject(
    cwd,
    process.env.POGGLE_PROJECT || repo.project || ""
  );

  return {
    apiUrl: apiUrl.replace(/\/+$/, ""),
    token,
    project,
    projectName: repo.project_name || project,
    accountLabel:
      process.env.POGGLE_ACCOUNT || repo.account_label || home.account_label || "",
    cwd,
  };
}

// ─── Spool ──────────────────────────────────────────────────────────────────

function spoolDir(cwd) {
  return path.join(cwd, ".poggle");
}

function spoolPath(cwd) {
  return path.join(spoolDir(cwd), "spool.jsonl");
}

function sessionStatePath(cwd) {
  return path.join(spoolDir(cwd), "session.json");
}

function ensureSpoolDir(cwd) {
  try {
    fs.mkdirSync(spoolDir(cwd), { recursive: true });
  } catch {
    // Read-only checkout: we simply lose spooling, not the whole shim.
  }
}

/** Append events to the spool. Never throws. */
function spoolEvents(cwd, events) {
  try {
    ensureSpoolDir(cwd);
    const lines = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
    fs.appendFileSync(spoolPath(cwd), lines);
  } catch {
    // Nothing to do — an unspoolable event is simply dropped.
  }
}

/** Read and clear the spool. Returns the events it drained. */
function drainSpool(cwd) {
  const file = spoolPath(cwd);
  try {
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, "utf8");
    fs.rmSync(file, { force: true });
    const events = raw
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    // Under sustained outage, keep the newest: recent context is the useful kind.
    return events.slice(-MAX_SPOOL_EVENTS);
  } catch {
    return [];
  }
}

/** Remember the open session so later hook invocations can reuse it. */
function readSessionState(cwd) {
  return readJsonSafe(sessionStatePath(cwd));
}

function writeSessionState(cwd, state) {
  try {
    ensureSpoolDir(cwd);
    fs.writeFileSync(sessionStatePath(cwd), JSON.stringify(state, null, 2));
  } catch {
    // Falls back to re-opening the session by external_id, which is idempotent.
  }
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

/**
 * Make a request to the relay.
 *
 * Returns { ok, status, body } and never throws — a hook that throws is a hook
 * that breaks somebody's agent.
 */
async function apiRequest(config, method, pathname, body, timeoutMs) {
  if (!config.token) {
    return { ok: false, status: 0, body: null, error: "no token configured" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${config.apiUrl}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
        "user-agent": "poggle-cli/1",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { ok: response.ok, status: response.status, body: parsed };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      body: null,
      error: err?.name === "AbortError" ? "timeout" : String(err?.message ?? err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** The session descriptor sent with every batch, so ingest can open-or-resume. */
function sessionDescriptor(config, externalId, extra = {}) {
  return {
    project: config.project,
    project_name: config.projectName,
    repo_url: gitOutput(["config", "--get", "remote.origin.url"], config.cwd) || undefined,
    external_id: externalId,
    agent_tool: extra.agent_tool || process.env.POGGLE_AGENT_TOOL || "custom",
    agent_model: extra.agent_model || process.env.POGGLE_AGENT_MODEL || undefined,
    account_label: config.accountLabel || undefined,
    host: os.hostname(),
    cwd: config.cwd,
    git_branch: gitOutput(["rev-parse", "--abbrev-ref", "HEAD"], config.cwd) || undefined,
    git_commit: gitOutput(["rev-parse", "--short", "HEAD"], config.cwd) || undefined,
    ...extra,
  };
}

/**
 * Send events, spooling first so a crash mid-request loses nothing.
 *
 * On success the spool is already drained. On failure the events are written
 * back so the next invocation retries them.
 */
async function sendEvents(config, externalId, events, sessionExtra = {}) {
  const spooled = drainSpool(config.cwd);
  const batch = [...spooled, ...events];
  if (batch.length === 0) return { ok: true, sent: 0 };

  const state = readSessionState(config.cwd);

  const payload = state.session_id
    ? { session_id: state.session_id, events: batch }
    : { session: sessionDescriptor(config, externalId, sessionExtra), events: batch };

  const result = await apiRequest(config, "POST", "/api/v1/relay/events", payload);

  if (!result.ok) {
    // A 404 means our remembered session id is stale (workspace reset, project
    // deleted). Drop it so the next attempt re-opens by external_id.
    if (result.status === 404 || result.status === 400) {
      writeSessionState(config.cwd, { ...state, session_id: undefined });
    }
    spoolEvents(config.cwd, batch);
    return { ok: false, sent: 0, error: result.error || `HTTP ${result.status}` };
  }

  const sessionId = result.body?.data?.session_id;
  if (sessionId && sessionId !== state.session_id) {
    writeSessionState(config.cwd, { ...state, session_id: sessionId, external_id: externalId });
  }

  return { ok: true, sent: batch.length };
}

// ─── Paths ──────────────────────────────────────────────────────────────────
//
// Files are sent relative to the repository root. Two machines only agree on
// that shape: `/home/ada/code/repo/src/x.ts` and `/Users/bo/src/repo/src/x.ts`
// are the same file, and only `src/x.ts` says so. The matching rules below
// mirror src/server/services/relay_paths.ts; keep the two in step.

let repoRootCache;

/** The repository root, or the working directory outside a repository. */
function repoRootOf(config) {
  if (repoRootCache === undefined) {
    repoRootCache = gitOutput(["rev-parse", "--show-toplevel"], config.cwd) || config.cwd;
  }
  return repoRootCache;
}

function normalisePath(value) {
  let out = String(value ?? "").trim().replace(/\\/g, "/");
  while (out.startsWith("./")) out = out.slice(2);
  if (out.length > 1) out = out.replace(/\/+$/, "");
  return out;
}

function isAbsolutePath(value) {
  return /^(\/|~(\/|$)|[A-Za-z]:\/)/.test(value);
}

function realpathOr(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return value;
  }
}

/**
 * A path as the relay should store it: relative to the repository root when
 * it lies inside it, otherwise unchanged (the server redacts the home dir).
 * Relative input is taken relative to the working directory, as a shell would.
 */
function toRepoRelative(config, file) {
  const raw = String(file ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("~")) return normalisePath(raw);
  const root = repoRootOf(config);
  const absolute = path.resolve(config.cwd, raw);
  const roots = [...new Set([root, realpathOr(root)].map(normalisePath))];
  for (const candidate of [...new Set([absolute, realpathOr(absolute)].map(normalisePath))]) {
    for (const r of roots) {
      if (candidate === r) return ".";
      if (candidate.startsWith(`${r}/`)) return candidate.slice(r.length + 1);
    }
  }
  return normalisePath(raw);
}

/** Does `resource` cover `file`? Exact or directory prefix, never a sibling. */
function pathMatches(resource, file) {
  const r = normalisePath(resource);
  const f = normalisePath(file);
  if (!r || !f) return false;
  const rAbs = isAbsolutePath(r);
  const fAbs = isAbsolutePath(f);
  if (rAbs === fAbs) return r === f || f.startsWith(`${r}/`);
  if (fAbs) return f.endsWith(`/${r}`) || f.includes(`/${r}/`);
  const segments = f.split("/");
  for (let i = 1; i <= segments.length; i++) {
    if (r.endsWith(`/${segments.slice(0, i).join("/")}`)) return true;
  }
  return false;
}

/** Split a `--files a,b` style value into repo-relative paths. */
function pathList(config, value) {
  return String(value ?? "")
    .split(",")
    .map((p) => toRepoRelative(config, p))
    .filter((p) => p && p !== ".");
}

// ─── File notes ─────────────────────────────────────────────────────────────
//
// What earlier agents logged against a file, handed to this agent the moment
// it opens that file. The index is fetched at session start and with each
// periodic check-in, so the lookup on every file read is local.

const NOTE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
const MAX_SURFACED_NOTES = 500;
const NOTES_PER_FILE = 3;

function fileNotesPath(cwd) {
  return path.join(spoolDir(cwd), "file_notes.json");
}

async function refreshFileNotes(config) {
  const state = readSessionState(config.cwd);
  const query = new URLSearchParams({ project: config.project });
  if (state.session_id) query.set("session_id", state.session_id);

  const result = await apiRequest(config, "GET", `/api/v1/relay/file_notes?${query.toString()}`);

  // A failed fetch is cached as an empty index too, so an unreachable relay
  // costs one timeout per check-in interval rather than one per file read.
  // 404 means nothing has been logged for this project yet.
  const index = {
    external_id: state.external_id,
    fetched_ms: Date.now(),
    paths: result.ok && Array.isArray(result.body?.data?.paths) ? result.body.data.paths : [],
  };
  try {
    ensureSpoolDir(config.cwd);
    fs.writeFileSync(fileNotesPath(config.cwd), JSON.stringify(index));
  } catch {
    // Unwritable checkout: notes simply do not surface.
  }
  return index;
}

/** This run's index, fetched now if there is none yet. */
async function fileNotesIndex(config) {
  const cached = readJsonSafe(fileNotesPath(config.cwd));
  const state = readSessionState(config.cwd);
  if (Array.isArray(cached.paths) && cached.external_id === state.external_id) return cached;
  return refreshFileNotes(config);
}

function ageOf(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${Math.max(minutes, 1)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function noteLine(note) {
  const ended =
    note.end_reason && note.end_reason !== "completed" ? `, ended ${note.end_reason}` : "";
  return `- ${note.event_type}, ${ageOf(note.occurred_at)}, ${note.agent_label}${ended}: ${note.summary}`;
}

/** Notes bearing on `file`, newest first, one copy of each. */
function notesForFile(index, file) {
  const seen = new Set();
  const found = [];
  for (const entry of index?.paths ?? []) {
    if (!pathMatches(entry.path, file) && !pathMatches(file, entry.path)) continue;
    for (const note of entry.notes ?? []) {
      const key = `${note.session_id}:${note.sequence}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ ...note, key });
    }
  }
  return found.sort((a, b) =>
    a.occurred_at === b.occurred_at
      ? a.key < b.key ? -1 : 1
      : a.occurred_at < b.occurred_at ? 1 : -1
  );
}

/**
 * The context to hand an agent that just opened `file`, or null.
 *
 * Each note is said once per run: the second file under a noted directory, or
 * the same file read again, says nothing.
 */
async function fileNotesContext(config, file) {
  if (!file || file === ".") return null;
  const index = await fileNotesIndex(config);
  if (!index || index.paths.length === 0) return null;

  const state = readSessionState(config.cwd);
  const surfaced = new Set(Array.isArray(state.surfaced_notes) ? state.surfaced_notes : []);
  const fresh = notesForFile(index, file)
    .filter((n) => !surfaced.has(n.key))
    .slice(0, NOTES_PER_FILE);
  if (fresh.length === 0) return null;

  writeSessionState(config.cwd, {
    ...state,
    surfaced_notes: [...surfaced, ...fresh.map((n) => n.key)].slice(-MAX_SURFACED_NOTES),
  });

  return [`Notes from earlier agents on ${file}:`, ...fresh.map(noteLine)].join("\n");
}

// ─── Event construction ─────────────────────────────────────────────────────

function makeEvent(type, summary, extra = {}) {
  return {
    event_type: type,
    summary: String(summary ?? "").slice(0, 1900),
    client_event_id: randomUUID(),
    occurred_at: new Date().toISOString(),
    ...extra,
  };
}

/**
 * Client-side redaction.
 *
 * The server scrubs again, but scrubbing here means a secret never leaves the
 * machine in the first place — which is the only version of this guarantee
 * that a security review will accept.
 */
function redact(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(/\bBearer\s+[A-Za-z0-9_\-.=]+/gi, "Bearer <redacted>")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "<github-token>")
    .replace(/\bsk-ant-[A-Za-z0-9_-]{16,}/g, "<anthropic-key>")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "<api-key>")
    .replace(/\bpgr_v1_[0-9a-f]{64}\b/g, "<relay-key>")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "<aws-access-key-id>")
    .replace(
      /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY)[A-Z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|\S+)/g,
      "$1=<redacted>"
    )
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s:/@]+@/gi, "$1<redacted>@");
}

// ─── Cap detection ──────────────────────────────────────────────────────────

/**
 * Provider messages that mean a usage limit was hit.
 *
 * Kept narrow deliberately. A false positive is not harmless — it tells the
 * next agent the work was cut off when it may have finished — so anything
 * ambiguous is left for the server-side reaper to record as `unknown`.
 */
const CAP_PATTERNS = [
  /usage limit reached/i,
  /rate limit (?:reached|exceeded)/i,
  /you(?:'ve| have) (?:hit|reached) your (?:usage|plan) limit/i,
  /quota (?:exceeded|exhausted)/i,
  /insufficient (?:quota|credits)/i,
  /out of (?:credits|tokens)/i,
];

function transcriptPathOf(payload) {
  return payload?.transcript_path || payload?.transcriptPath || null;
}

function looksLikeCap(text) {
  if (typeof text !== "string" || text.length === 0) return false;
  return CAP_PATTERNS.some((re) => re.test(text));
}

/**
 * Close the session as capped, right now.
 *
 * The value of catching it here rather than waiting for the reaper is time and
 * certainty: the claims this agent holds are released immediately instead of
 * sitting out their TTL, and the reason is observed rather than inferred. It is
 * a race against our own process being killed, which is why it is fire-first
 * and best-effort — but when it wins, the next agent gets a truthful brief
 * forty minutes sooner.
 */
async function reportCap(config) {
  const state = readSessionState(config.cwd);
  if (!state.session_id) return;

  await apiRequest(config, "PATCH", `/api/v1/relay/sessions/${state.session_id}`, {
    action: "end",
    end_reason: "usage_capped",
  });
}

// ─── Transcript shipping ────────────────────────────────────────────────────

/**
 * Read the bytes appended to a transcript since we last shipped it.
 *
 * Reads from a byte offset rather than loading the file: a long session's
 * transcript is megabytes, and this runs inside the agent's own process after
 * tool calls. Returns null when there is nothing new.
 */
function readTranscriptDelta(transcriptPath, offset, maxBytes) {
  try {
    const stat = fs.statSync(transcriptPath);
    if (stat.size <= offset) return null;

    // The file shrank — a new session reused the path, or it was rotated.
    // Start over rather than reading from a meaningless offset.
    const start = stat.size < offset ? 0 : offset;
    const length = Math.min(stat.size - start, maxBytes);
    if (length <= 0) return null;

    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(transcriptPath, "r");
    try {
      fs.readSync(fd, buffer, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }

    return { start, text: buffer.toString("utf8"), fileSize: stat.size };
  } catch {
    // No transcript, no permission, a path that moved: all non-fatal.
    return null;
  }
}

/** Guess the transcript format from its path and first byte. */
function detectTranscriptFormat(transcriptPath, text) {
  if (/^\s*\{/.test(text)) {
    return transcriptPath.includes("codex") ? "codex_jsonl" : "claude_code_jsonl";
  }
  return "plain";
}

/**
 * Ship new transcript bytes to the relay.
 *
 * Offset tracking lives in .poggle/session.json, and the server is the
 * authority: we advance to whatever `next_offset` it reports, so a partial
 * line we sent is re-sent whole next time rather than being lost.
 */
async function shipTranscript(config, transcriptPath, options = {}) {
  if (!transcriptPath || !config.token) return { shipped: 0 };

  const state = readSessionState(config.cwd);
  if (!state.session_id) return { shipped: 0 };

  let offset = Number(state.transcript_offset ?? 0);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;

  const delta = readTranscriptDelta(transcriptPath, offset, MAX_TRANSCRIPT_CHUNK);
  if (!delta) return { shipped: 0 };

  // Opportunistic sends wait for a worthwhile batch; forced ones (a compaction
  // or the end of a session) always go.
  const pending = delta.fileSize - delta.start;
  if (!options.force && pending < TRANSCRIPT_FLUSH_BYTES) {
    return { shipped: 0 };
  }

  const result = await apiRequest(
    config,
    "POST",
    "/api/v1/relay/transcripts",
    {
      session_id: state.session_id,
      content: delta.text,
      format: detectTranscriptFormat(transcriptPath, delta.text),
      from_offset: delta.start,
    },
    TRANSCRIPT_TIMEOUT_MS
  );

  if (!result.ok) {
    // Leave the offset alone; the next invocation retries the same range.
    return { shipped: 0, error: result.error || `HTTP ${result.status}` };
  }

  const nextOffset = result.body?.data?.next_offset;
  if (typeof nextOffset === "number" && nextOffset >= 0) {
    writeSessionState(config.cwd, { ...state, transcript_offset: nextOffset });
  }

  return { shipped: result.body?.data?.segments_added ?? 0 };
}

// ─── Check-in ───────────────────────────────────────────────────────────────

/**
 * Check in with the relay on the agent's behalf.
 *
 * Renews claims, refreshes presence, and pulls back what other agents have done
 * since last time. Returns the check-in payload, or null when it could not run.
 */
async function performCheckIn(config, options = {}) {
  const state = readSessionState(config.cwd);
  if (!state.session_id || !config.token) return null;

  const result = await apiRequest(config, "POST", "/api/v1/relay/checkin", {
    session_id: state.session_id,
    intent: options.intent,
    claim: options.claim,
    release: options.release,
  });

  if (!result.ok) return null;

  writeSessionState(config.cwd, {
    ...readSessionState(config.cwd),
    last_checkin_ms: Date.now(),
  });

  return result.body?.data ?? null;
}

/**
 * Render a check-in into something worth interrupting an agent for.
 *
 * Only collision-shaped news qualifies. A running agent does not need a feed of
 * everything its peers are doing — it needs to know when somebody is in the
 * file it is editing, when a claim it wanted is taken, and when a peer asked a
 * question nobody has answered. Everything else is available on request.
 *
 * Returns null when there is nothing that warrants the interruption.
 */
function summariseCheckIn(checkin) {
  if (!checkin) return null;

  const lines = [];

  for (const conflict of checkin.conflicts ?? []) {
    lines.push(`- ${conflict.detail}`);
  }

  for (const notice of checkin.notices ?? []) {
    if (notice.importance >= 4) {
      lines.push(`- Notice from another agent: ${notice.body}`);
    }
  }

  for (const question of checkin.open_questions ?? []) {
    lines.push(`- Unanswered question from another agent: ${question.body}`);
  }

  if (lines.length === 0) return null;

  const peers = (checkin.peers ?? []).filter((p) => p.status === "active");
  const header =
    peers.length > 0
      ? `${peers.length} other agent${peers.length === 1 ? " is" : "s are"} working on this project right now.`
      : "Another agent has been working on this project.";

  return [
    "## Coordination update from Poggle",
    "",
    header,
    "",
    ...lines,
    "",
    "Re-read any file listed above before you change it — someone else has touched it since you last looked.",
  ].join("\n");
}

// ─── Agent hook translation ─────────────────────────────────────────────────

/**
 * Turn one Claude Code hook payload into relay events.
 *
 * The payload shape is the agent runtime's, not ours, so every field access is
 * defensive: an unrecognised or restructured payload degrades to a generic
 * event rather than throwing. Losing detail is acceptable; breaking somebody's
 * hook chain is not.
 */
/**
 * Work out whether a tool call failed, and recover the text that says why.
 *
 * Checked against a real Claude Code transcript rather than the documented
 * shape, because they differ in the case that matters. On success
 * `tool_response` is an object (`{stdout, stderr, interrupted, ...}`); on
 * failure it is a bare STRING beginning "Error: " — including for a non-zero
 * Bash exit ("Error: Exit code 128\nfatal: ..."). Every failure in a 2,000
 * line session took the string form; none carried `success`, `error` or
 * `is_error` on an object.
 *
 * So the old object-only checks never fired, which meant `looksLikeCap` was
 * always handed "" and the `usage_limit` event — the one signal this whole
 * product is built to catch — could not be emitted by the Claude Code path.
 *
 * `stderr` is deliberately NOT a failure signal: successful commands routinely
 * write to it, and treating that as an error would mark most of the log failed.
 */
function normaliseToolResponse(response) {
  if (typeof response === "string") {
    const text = response.trim();
    // The runtime's own marker. Matched at the start so a command that merely
    // prints the word "error" in its output is not counted as having failed.
    const failed = /^error\b/i.test(text);
    return { failed, errorText: failed ? text : "" };
  }

  if (!response || typeof response !== "object") {
    return { failed: false, errorText: "" };
  }

  const failed =
    response.success === false ||
    response.interrupted === true ||
    Boolean(response.error) ||
    Boolean(response.is_error) ||
    Boolean(response.isError);

  const errorText = String(
    response.error ||
      response.message ||
      (failed ? response.stderr || "" : "") ||
      ""
  );

  return { failed, errorText };
}

function eventsFromClaudeCodeHook(config, hookName, payload) {
  const events = [];
  const toolName = payload.tool_name || payload.toolName;
  const toolInput = payload.tool_input || payload.toolInput || {};

  switch (hookName) {
    case "SessionStart":
      events.push(
        makeEvent("session_start", `Session started (${payload.source || "startup"})`, {
          importance: 3,
        })
      );
      break;

    case "UserPromptSubmit": {
      const prompt = redact(String(payload.prompt || "")).slice(0, 1000);
      events.push(
        makeEvent("prompt", prompt || "User sent a prompt", {
          actor: "user",
          importance: 4,
          payload: { full_prompt: prompt },
        })
      );
      break;
    }

    case "PreToolUse":
      // Pre-use is logged only for tools that change something. Logging every
      // read would bury the signal we care about under file-open noise.
      if (isMutatingTool(toolName)) {
        events.push(
          makeEvent("tool_call", `${toolName}: ${describeToolInput(config, toolName, toolInput)}`, {
            tool_name: toolName,
            files: filesFromToolInput(config, toolInput),
            importance: 2,
          })
        );
      }
      break;

    case "PostToolUse": {
      const response = payload.tool_response ?? payload.toolResponse ?? {};
      const { failed, errorText } = normaliseToolResponse(response);

      // A provider limit surfacing in a tool result is the clearest cap signal
      // available, and it arrives while the process is still alive.
      if (failed && looksLikeCap(errorText)) {
        events.push(
          makeEvent("usage_limit", "Provider reported a usage limit", {
            importance: 5,
            payload: { error: redact(errorText).slice(0, 1000) },
          }),
        );
      }

      events.push(
        makeEvent(
          failed ? "tool_error" : classifyTool(toolName),
          `${toolName}: ${describeToolInput(config, toolName, toolInput)}${failed ? " — FAILED" : ""}`,
          {
            tool_name: toolName,
            files: filesFromToolInput(config, toolInput),
            importance: failed ? 4 : isMutatingTool(toolName) ? 3 : 1,
            payload: failed
              ? { error: redact(errorText).slice(0, 2000) }
              : undefined,
          }
        )
      );
      break;
    }

    case "PreCompact":
      // The agent is about to forget. This is the highest-value moment in the
      // whole lifecycle to have written something down.
      events.push(
        makeEvent("compaction", "Agent context was compacted", { importance: 4 })
      );
      break;

    // `Stop` fires when the assistant finishes a TURN, not when the session
    // ends — it runs after every reply. Treating it as a session end marked a
    // working agent "ended" after its first response: peers saw it as dead,
    // its claims were released while it was still editing those files, and the
    // brief reported its work finished when it had barely started. It is still
    // a good moment to ship the transcript (the turn is complete), so it emits
    // no event and is handled at the call site.
    case "Stop":
    case "SubagentStop":
      break;

    case "SessionEnd":
      events.push(
        makeEvent("session_end", `Session ended (${payload.reason || "unknown"})`, {
          importance: 4,
        })
      );
      break;

    case "Notification":
      events.push(
        makeEvent("note", redact(String(payload.message || "Notification")).slice(0, 500), {
          actor: "system",
          importance: 2,
        })
      );
      break;

    default:
      events.push(
        makeEvent("custom", `${hookName} hook fired`, { actor: "hook", importance: 1 })
      );
  }

  return events;
}

const MUTATING_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);

function isMutatingTool(toolName) {
  return MUTATING_TOOLS.has(toolName) || toolName === "Bash";
}

function classifyTool(toolName) {
  if (toolName === "Write") return "file_create";
  if (MUTATING_TOOLS.has(toolName)) return "file_edit";
  if (toolName === "Read") return "file_read";
  if (toolName === "Bash") return "command";
  return "tool_result";
}

function rawFileOf(input) {
  return input?.file_path || input?.filePath || input?.notebook_path || "";
}

function filesFromToolInput(config, input) {
  const file = rawFileOf(input) && toRepoRelative(config, rawFileOf(input));
  return file && file !== "." ? [file] : [];
}

function describeToolInput(config, toolName, input) {
  if (toolName === "Bash") {
    return redact(String(input?.command || "")).slice(0, 300);
  }
  const file = rawFileOf(input);
  if (file) return toRepoRelative(config, file);
  if (input?.pattern) return `pattern ${String(input.pattern).slice(0, 120)}`;
  if (input?.description) return String(input.description).slice(0, 200);
  return "(no detail)";
}

/** Read all of stdin. Returns "" if nothing is piped in. */
async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// ─── Commands ───────────────────────────────────────────────────────────────

async function cmdBrief(config, args) {
  const budget = Number(getFlag(args, "--budget") || 4000);
  const query = new URLSearchParams({
    project: config.project,
    budget: String(budget),
    format: "markdown",
  });
  const state = readSessionState(config.cwd);
  if (state.session_id) query.set("session_id", state.session_id);

  const result = await apiRequest(
    config,
    "GET",
    `/api/v1/relay/handoff?${query.toString()}`,
    undefined,
    BRIEF_TIMEOUT_MS
  );

  if (!result.ok) {
    if (result.status === 404) {
      process.stdout.write(
        "No relay history for this project yet — you are the first session.\n"
      );
      return 0;
    }
    process.stderr.write(`poggle: could not fetch brief (${result.error || result.status})\n`);
    return 0;
  }

  process.stdout.write(typeof result.body === "string" ? result.body : String(result.body ?? ""));
  return 0;
}

async function cmdLog(config, args) {
  const filesAt = args.indexOf("--files");
  const filesFlag = filesAt >= 0 ? args[filesAt + 1] ?? "" : "";
  const words = filesAt >= 0 ? [...args.slice(0, filesAt), ...args.slice(filesAt + 2)] : args;
  const [type, ...rest] = words;
  if (!type) {
    process.stderr.write("usage: poggle log <event_type> <summary> [--files a,b]\n");
    return 1;
  }
  const summary = redact(rest.join(" ")) || type;
  const files = pathList(config, filesFlag);
  const externalId = readSessionState(config.cwd).external_id || `cli-${randomUUID()}`;
  const result = await sendEvents(config, externalId, [
    makeEvent(type, summary, files.length > 0 ? { files } : {}),
  ]);
  if (!result.ok) {
    process.stderr.write(`poggle: spooled for retry (${result.error})\n`);
  }
  return 0;
}

async function cmdCheckpoint(config, args) {
  const state = readSessionState(config.cwd);
  if (!state.session_id) {
    process.stderr.write("poggle: no active session to checkpoint\n");
    return 0;
  }

  const stdin = await readStdin();
  let body = {};
  if (stdin.trim()) {
    try {
      body = JSON.parse(stdin);
    } catch {
      body = { summary: stdin.trim() };
    }
  }

  const summary = redact(getFlag(args, "--summary") || body.summary || "");
  if (!summary) {
    process.stderr.write(
      'usage: poggle checkpoint --summary "..."  (or pipe JSON on stdin)\n'
    );
    return 1;
  }

  const result = await apiRequest(config, "POST", "/api/v1/relay/checkpoints", {
    session_id: state.session_id,
    kind: getFlag(args, "--kind") || body.kind || "manual",
    summary,
    state: body.state,
  });

  if (!result.ok) {
    process.stderr.write(`poggle: checkpoint failed (${result.error || result.status})\n`);
  }
  return 0;
}

async function cmdEnd(config, args) {
  const state = readSessionState(config.cwd);
  const reason = getFlag(args, "--reason") || "completed";

  // Flush anything spooled before we close, so the final moments are not lost.
  await sendEvents(config, state.external_id || `cli-${randomUUID()}`, []);

  if (state.session_id) {
    await apiRequest(config, "PATCH", `/api/v1/relay/sessions/${state.session_id}`, {
      action: "end",
      end_reason: reason,
    });
  }
  writeSessionState(config.cwd, {});
  return 0;
}

/**
 * The hook entry point. Called by an agent runtime with its payload on stdin.
 *
 * For SessionStart we do something special: after logging the start, we fetch
 * the handoff brief and emit it as `additionalContext`, which the agent runtime
 * injects into the model's context. That single behaviour is the whole product
 * from the user's point of view — a fresh agent that already knows what the
 * last one was doing.
 */
/**
 * Translate the runtime's exit reason into one of ours.
 *
 * Claude Code reports `clear`, `logout`, `prompt_input_exit` or `other`. None
 * of them is evidence the work was finished, so none of them maps to
 * `completed` — the old code defaulted there, which is the exact lie the
 * reaper is written to avoid: it tells the next agent the job is done when the
 * operator merely closed a window. Unknown reasons stay `unknown`, which the
 * brief renders honestly.
 */
function mapSessionEndReason(raw) {
  const value = String(raw || "").toLowerCase();
  switch (value) {
    case "clear":
    case "logout":
    case "prompt_input_exit":
    case "user_stopped":
      return "user_stopped";
    case "usage_capped":
      return "usage_capped";
    case "context_exhausted":
      return "context_exhausted";
    case "crashed":
      return "crashed";
    case "completed":
      return "completed";
    default:
      return "unknown";
  }
}

async function cmdHook(config, args) {
  const hookName = args[0] || "Unknown";
  const raw = await readStdin();

  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }

  // The runtime's own session id is the stable external id we key on.
  const externalId =
    payload.session_id ||
    payload.sessionId ||
    readSessionState(config.cwd).external_id ||
    `hook-${randomUUID()}`;

  const existing = readSessionState(config.cwd);
  if (existing.external_id !== externalId) {
    // A new agent run in this working copy: forget the old session id so we
    // open a fresh session rather than appending to the previous run's log.
    writeSessionState(config.cwd, { external_id: externalId });
  }

  const events = eventsFromClaudeCodeHook(config, hookName, payload);

  // Extra context to hand back to the runtime, if this hook supports it.
  const pendingContext = [];

  await sendEvents(config, externalId, events, {
    agent_tool: process.env.POGGLE_AGENT_TOOL || "claude_code",
    agent_model: payload.model || process.env.POGGLE_AGENT_MODEL || undefined,
  });

  // Ship the conversation itself. The runtime hands us the transcript path on
  // every hook invocation; without this the relay only ever learns what the
  // agent concluded, never what it actually said.
  //
  // Forced at PreCompact and at the end of a session — the two moments context
  // is otherwise lost for good — and opportunistic otherwise, because a hard
  // usage cap kills the process before either of those hooks can fire.
  // If this batch carried a cap, close the session before anything else: the
  // claims we hold are blocking a peer, and we may not get another turn.
  if (events.some((e) => e.event_type === "usage_limit")) {
    if (transcriptPathOf(payload)) {
      await shipTranscript(config, transcriptPathOf(payload), { force: true });
    }
    await reportCap(config);
    return 0;
  }

  const transcriptPath = transcriptPathOf(payload);
  if (transcriptPath) {
    const force =
      hookName === "PreCompact" ||
      hookName === "SessionEnd" ||
      hookName === "Stop" ||
      hookName === "SubagentStop";
    await shipTranscript(config, transcriptPath, { force });
  }

  // Periodic check-in: keeps this agent visible to its peers, keeps its claims
  // alive, and pulls back collisions. Surfaced to the agent only when there is
  // something collision-shaped to say — a running agent does not need a feed of
  // everything its peers are doing.
  const checkinState = readSessionState(config.cwd);
  const sinceCheckIn = Date.now() - Number(checkinState.last_checkin_ms ?? 0);
  const forceCheckIn = hookName === "SessionStart" || hookName === "UserPromptSubmit";

  if (forceCheckIn || sinceCheckIn > CHECKIN_INTERVAL_MS) {
    const checkin = await performCheckIn(config);
    if (checkin) await refreshFileNotes(config);
    const update = summariseCheckIn(checkin);
    if (update) {
      // stderr is shown to the person running the agent and never parsed as
      // hook output, so this is safe regardless of which hook fired.
      process.stderr.write(`${update}\n`);
      pendingContext.push(update);
    }
  }

  if (hookName === "SessionStart") {
    const query = new URLSearchParams({
      project: config.project,
      budget: process.env.POGGLE_BRIEF_BUDGET || "4000",
      format: "markdown",
    });
    const state = readSessionState(config.cwd);
    if (state.session_id) query.set("session_id", state.session_id);

    const brief = await apiRequest(
      config,
      "GET",
      `/api/v1/relay/handoff?${query.toString()}`,
      undefined,
      BRIEF_TIMEOUT_MS
    );

    if (brief.ok && typeof brief.body === "string" && brief.body.trim()) {
      pendingContext.unshift(brief.body);
    }

    if (pendingContext.length > 0) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "SessionStart",
            additionalContext: pendingContext.join("\n\n---\n\n"),
          },
        })
      );
    }
  }

  // The moment an agent opens a file is the moment a note about it matters.
  // Claude Code requires a Read before an Edit, so the note lands before the
  // first change.
  if (hookName === "PostToolUse" && NOTE_TOOLS.has(payload.tool_name || payload.toolName)) {
    const file = filesFromToolInput(config, payload.tool_input || payload.toolInput || {})[0];
    const context = await fileNotesContext(config, file);
    if (context) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context },
        })
      );
    }
  }

  // Only a real session end ends the session. `Stop` is a turn boundary.
  if (hookName === "SessionEnd") {
    const state = readSessionState(config.cwd);
    if (state.session_id) {
      await apiRequest(config, "PATCH", `/api/v1/relay/sessions/${state.session_id}`, {
        action: "end",
        end_reason: mapSessionEndReason(payload.reason),
      });
    }
  }

  return 0;
}

/**
 * Ship a transcript on demand.
 *
 * For agents that have no hook system: point this at the transcript file and
 * run it from a wrapper or a cron. Same incremental cursor as the hook path.
 */
async function cmdShipTranscript(config, args) {
  const transcriptPath = getFlag(args, "--path") || args[0];
  if (!transcriptPath) {
    process.stderr.write("usage: poggle ship-transcript --path <file>\n");
    return 1;
  }

  const result = await shipTranscript(config, transcriptPath, { force: true });
  if (result.error) {
    process.stderr.write(`poggle: transcript upload failed (${result.error})\n`);
    return 0;
  }
  process.stdout.write(`Shipped ${result.shipped} transcript segments.\n`);
  return 0;
}

/**
 * Check in from the command line.
 *
 * For a person driving an agent that has no hooks, or for a wrapper script that
 * wants to claim files before handing work to an agent.
 */
async function cmdCheckIn(config, args) {
  const intent = getFlag(args, "--intent") || undefined;
  const claimFlag = getFlag(args, "--claim");
  const releaseFlag = getFlag(args, "--release");

  const checkin = await performCheckIn(config, {
    intent,
    claim: claimFlag
      ? pathList(config, claimFlag).map((resource) => ({ resource, intent }))
      : undefined,
    release: releaseFlag ? pathList(config, releaseFlag) : undefined,
  });

  if (!checkin) {
    process.stderr.write("poggle: check-in failed (no session, or relay unreachable)\n");
    return 0;
  }

  const peers = (checkin.peers ?? []).filter((p) => p.status === "active");
  process.stdout.write(
    [
      `Checked in. ${peers.length} other active agent${peers.length === 1 ? "" : "s"}.`,
      ...peers.map(
        (p) =>
          `  ${p.agent_tool}${p.account_label ? ` (${p.account_label})` : ""}: ` +
          `${p.current_intent || "no stated intent"}` +
          `${p.claims.length ? ` — holding ${p.claims.join(", ")}` : ""}`
      ),
      ...((checkin.holding ?? []).length > 0
        ? [`You hold: ${(checkin.holding ?? []).map((h) => h.resource).join(", ")}`]
        : []),
      ...(checkin.conflicts ?? []).map((c) => `  ! ${c.detail}`),
      ...(checkin.file_notes ?? []).flatMap((entry) => [
        `Notes from earlier agents on ${entry.resource}:`,
        ...(entry.notes ?? []).map((note) => `  ${noteLine(note)}`),
      ]),
      "",
    ].join("\n")
  );
  return 0;
}

function cmdStatus(config) {
  const state = readSessionState(config.cwd);
  const spool = fs.existsSync(spoolPath(config.cwd))
    ? fs.readFileSync(spoolPath(config.cwd), "utf8").split("\n").filter(Boolean).length
    : 0;

  process.stdout.write(
    [
      `api_url        ${config.apiUrl}`,
      `token          ${config.token ? `set (…${config.token.slice(-6)})` : "MISSING"}`,
      `project        ${config.project}`,
      `account_label  ${config.accountLabel || "(unset)"}`,
      `session_id     ${state.session_id || "(none open)"}`,
      `spooled events ${spool}`,
      `transcript     ${state.transcript_offset ? `${state.transcript_offset} bytes shipped` : "(none shipped)"}`,
      "",
    ].join("\n")
  );
  return 0;
}

/**
 * Install hooks into the current repo.
 *
 * Writes, all idempotently:
 *   .poggle.json            project settings (no secrets — safe to commit)
 *   .claude/settings.json   Claude Code hook wiring, merged into what is there
 *   .git/hooks/post-commit  passive capture that works with no agent at all
 *   .gitignore              ignores .poggle/ (the spool holds session content)
 */
function cmdInit(config, args) {
  const project = getFlag(args, "--project") || config.project;
  const cwd = config.cwd;
  const written = [];

  // ── .poggle.json ─────────────────────────────────────────────────────────
  const repoConfigPath = path.join(cwd, ".poggle.json");
  const repoConfig = { ...readJsonSafe(repoConfigPath), project, api_url: config.apiUrl };
  fs.writeFileSync(repoConfigPath, JSON.stringify(repoConfig, null, 2) + "\n");
  written.push(".poggle.json");

  // ── Claude Code hooks ────────────────────────────────────────────────────
  const claudeDir = path.join(cwd, ".claude");
  fs.mkdirSync(claudeDir, { recursive: true });
  const settingsPath = path.join(claudeDir, "settings.json");
  const settings = readJsonSafe(settingsPath);
  settings.hooks = settings.hooks || {};

  const cliPath = process.argv[1];
  const hookCommand = (event) => `node ${JSON.stringify(cliPath)} hook ${event}`;

  for (const event of [
    "SessionStart",
    "UserPromptSubmit",
    "PostToolUse",
    "PreCompact",
    // End of every assistant turn: the cheapest reliable moment to flush the
    // transcript, because the turn's reasoning is complete and on disk. It
    // does not end the session — see the `Stop` case in the hook dispatcher.
    "Stop",
    "SessionEnd",
  ]) {
    const existing = settings.hooks[event] || [];
    // Idempotent: replace our own entry, leave every other hook untouched.
    const others = existing.filter(
      (entry) =>
        !JSON.stringify(entry).includes("poggle.mjs") &&
        !JSON.stringify(entry).includes("poggle hook")
    );
    settings.hooks[event] = [
      ...others,
      { hooks: [{ type: "command", command: hookCommand(event), timeout: 10 }] },
    ];
  }

  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  written.push(".claude/settings.json");

  // ── git post-commit ──────────────────────────────────────────────────────
  const gitHooksDir = path.join(cwd, ".git", "hooks");
  if (fs.existsSync(path.join(cwd, ".git"))) {
    fs.mkdirSync(gitHooksDir, { recursive: true });
    const postCommit = path.join(gitHooksDir, "post-commit");
    const script = [
      "#!/bin/sh",
      "# poggle: passive capture — commits land in the relay even with no agent hook.",
      `SUBJECT=$(git log -1 --pretty=%s)`,
      `node ${JSON.stringify(cliPath)} log commit "$SUBJECT" >/dev/null 2>&1 &`,
      "exit 0",
      "",
    ].join("\n");
    // Never clobber an existing hook we did not write.
    if (!fs.existsSync(postCommit) || fs.readFileSync(postCommit, "utf8").includes("poggle")) {
      fs.writeFileSync(postCommit, script, { mode: 0o755 });
      written.push(".git/hooks/post-commit");
    } else {
      process.stdout.write(
        "note: .git/hooks/post-commit exists and was not written by poggle — left alone.\n"
      );
    }
  }

  // ── .gitignore ───────────────────────────────────────────────────────────
  const gitignorePath = path.join(cwd, ".gitignore");
  const gitignore = fs.existsSync(gitignorePath)
    ? fs.readFileSync(gitignorePath, "utf8")
    : "";
  if (!gitignore.includes(".poggle/")) {
    fs.appendFileSync(
      gitignorePath,
      `${gitignore.endsWith("\n") || gitignore === "" ? "" : "\n"}\n# poggle relay spool (may contain session content)\n.poggle/\n`
    );
    written.push(".gitignore");
  }

  process.stdout.write(
    [
      "",
      `Poggle relay installed for project: ${project}`,
      "",
      ...written.map((f) => `  wrote  ${f}`),
      "",
      config.token
        ? "Token found. Start an agent and its context will be logged."
        : [
            "No token configured yet. Create a relay key at:",
            `  ${config.apiUrl}/app/settings/relay_keys`,
            "",
            "That page hands you the exact command to run. Or by hand:",
            "  mkdir -p ~/.poggle",
            '  echo \'{"token":"pgr_v1_..."}\' > ~/.poggle/config.json',
          ].join("\n"),
      "",
      "Codex CLI: add this to ~/.codex/config.toml —",
      `  notify = ["node", ${JSON.stringify(cliPath)}, "hook", "Notification"]`,
      "",
    ].join("\n")
  );
  return 0;
}

// ─── Entry point ────────────────────────────────────────────────────────────

function getFlag(args, name) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : "";
}

const USAGE = `poggle — agent context relay

  poggle init [--project <slug>]     install hooks into this repo
  poggle brief [--budget <tokens>]   print the handoff brief for this project
  poggle log <type> <summary>        log one event
       [--files a,b]                 attach it to files, so the next agent there sees it
  poggle checkpoint --summary "..."  write a distilled checkpoint
  poggle end [--reason <reason>]     close the current session
  poggle checkin [--intent "..."]    check in; see peers, claims, conflicts
  poggle ship-transcript --path <f>  upload an agent transcript
  poggle status                      show config and spool state
  poggle hook <HookEventName>        internal: called by agent hooks
`;

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const config = loadConfig(process.cwd());

  switch (command) {
    case "init":
      return cmdInit(config, args);
    case "brief":
      return cmdBrief(config, args);
    case "log":
      return cmdLog(config, args);
    case "checkpoint":
      return cmdCheckpoint(config, args);
    case "end":
      return cmdEnd(config, args);
    case "hook":
      return cmdHook(config, args);
    case "checkin":
      return cmdCheckIn(config, args);
    case "ship-transcript":
      return cmdShipTranscript(config, args);
    case "status":
      return cmdStatus(config);
    default:
      process.stdout.write(USAGE);
      return command ? 1 : 0;
  }
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((err) => {
    // Absolute last resort. A hook must never take an agent down with it.
    process.stderr.write(`poggle: ${err?.message ?? err}\n`);
    process.exit(0);
  });
