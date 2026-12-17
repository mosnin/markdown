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
 *      before they are sent. An interrupted dispatch holds the spool until
 *      deliberate reconciliation; ordinary transient failures still retry.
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

import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, createHmac, randomUUID } from "node:crypto";

const DEFAULT_API_URL = "https://poggle.xyz";
/** Hard cap on any request made from a hook. Tuned to be invisible to a human. */
const REQUEST_TIMEOUT_MS = 2500;
/** The brief is worth waiting a little longer for — it runs once, at startup. */
const BRIEF_TIMEOUT_MS = 8000;
// Limit work per invocation, never discard the oldest events to fit a batch.
const AUTOMATIC_BATCHES = 2;
const RETRY_BATCHES = 10;
/** The relay accepts at most this many events in one append request. */
const MAX_EVENT_BATCH = 200;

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

// Capture the destination once per invocation. A late acknowledgement can
// update only that session, even if another hook has since become active.
function writeLocalJson(file, value, exclusive = false, stagingBase = file) {
  const temp = stagingBase + "." + randomUUID() + ".tmp";
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    if (exclusive) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function activeSession(pointer) {
  const raw = readOptional(pointer);
  if (raw === undefined) return undefined;
  try {
    const id = JSON.parse(raw)?.external_id;
    if (typeof id === "string" && id.length <= 200 && id.trim() &&
        id === id.trim() && !/[\u0000-\u001f\u007f]/.test(id)) return id;
  } catch {
    // A malformed pointer must never select a fresh session.
  }
  throw new DamagedQueue("Invalid active session. Preserve the queue and verify the original session.");
}

function bindRelay(config, explicit, create = false, activate = true) {
  // The credential keys a local namespace. Never store it or send the key.
  const scope = createHmac("sha256", config.token)
    .update(JSON.stringify([config.apiUrl, config.project, config.accountLabel]))
    .digest("hex");
  const root = path.join(config.cwd, ".poggle", "relay", scope);
  const pointer = path.join(root, "active.json");
  let externalId = explicit ?? activeSession(pointer);
  if (externalId === undefined && create) {
    // Simultaneous first writers must agree on one id before enqueueing.
    try {
      writeLocalJson(pointer, { external_id: "cli-" + randomUUID() }, true);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    externalId = activeSession(pointer);
  }
  if ((create || externalId !== undefined) &&
      (typeof externalId !== "string" || !externalId.trim() ||
       externalId !== externalId.trim() || externalId.length > 200 || /[\u0000-\u001f\u007f]/.test(externalId))) {
    throw Error("Invalid relay identity. Delivery held.");
  }
  if (activate && explicit !== undefined) writeLocalJson(pointer, { external_id: externalId });
  const key = createHash("sha256").update(externalId || "").digest("hex");
  return { ...config, externalId, pointer, stateDir: path.join(root, key) };
}

function hasUnboundQueue(cwd) {
  const root = path.join(cwd, ".poggle");
  if (fs.existsSync(path.join(root, "spool.jsonl"))) return true;
  try {
    return fs.readdirSync(path.join(root, "spool")).some((name) => name.endsWith(".json"));
  } catch (error) {
    return error.code !== "ENOENT";
  }
}

function spoolPath(dir) {
  return path.join(dir, "spool.jsonl");
}

function spoolQueueDir(dir) {
  return path.join(dir, "spool");
}

function sessionStatePath(dir) {
  return path.join(dir, "session.json");
}

function ensureSpoolDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    // Read-only checkout: we simply lose spooling, not the whole shim.
  }
}

function queuedEventPath(dir, event) {
  const identity = String(event?.client_event_id || JSON.stringify(event));
  const digest = createHash("sha256").update(identity).digest("hex");
  return path.join(spoolQueueDir(dir), `${digest}.json`);
}

/** Persist each event independently before delivery. Never throws. */
function spoolEvents(dir, events) {
  ensureSpoolDir(dir);
  try {
    fs.mkdirSync(spoolQueueDir(dir), { recursive: true, mode: 0o700 });
  } catch {
    return false;
  }

  for (const event of events) {
    const destination = queuedEventPath(dir, event);
    if (fs.existsSync(destination)) continue;

    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(event)}\n`, { mode: 0o600 });
      fs.renameSync(temporary, destination);
    } catch {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Best effort removal of an incomplete file.
      }
      return false;
    }
  }
  return true;
}

class DamagedQueue extends Error {}

function parseEventLines(raw) {
  const result = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new DamagedQueue();
    }
    const id = event?.client_event_id;
    if (typeof id !== "string" || !id || id !== id.trim() || id.length > 200 ||
        /[\u0000-\u001f\u007f]/.test(id) || typeof event.event_type !== "string" ||
        typeof event.summary !== "string" || typeof event.occurred_at !== "string" ||
        !Number.isFinite(Date.parse(event.occurred_at))) throw new DamagedQueue();
    result.push(event);
  }
  if (!result.length) throw new DamagedQueue();
  return result;
}

function readOptional(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

const journalName = /^ack\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(spool\.jsonl|[a-f0-9]{64}\.json)$/;
const conflictName = /^conflict\.([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:\.([a-f0-9]{64})\.([a-f0-9]{64}))?$/;
const dispatchName = /^dispatch\.([1-9][0-9]*)\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

class JournalStaging extends Error {}

// Local conflicts are published as empty, single use markers. A damaged
// marker can be the only evidence left while the correction is offline.
function conflictIdentity(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.size !== 0n) throw new DamagedQueue();
  return [stat.dev, stat.ino, stat.ctimeNs].join(":");
}

// The detached file may be the last copy of an event. Never infer its
// identity from an unexpected filename or follow a link as a journal.
function journalEntries(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const published = new Set();
  const staging = [];
  const conflicts = new Map();
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith("conflict.")) {
      if (!conflictName.test(name)) throw new DamagedQueue();
      const file = path.join(dir, name);
      conflicts.set(file, conflictIdentity(file));
      continue;
    }
    if (!name.startsWith("ack.")) continue;
    if (!entry.isFile()) throw new DamagedQueue();
    if (journalName.test(name)) published.add(name);
    else if (name.endsWith(".spool.jsonl.tmp")) staging.push(name.slice(0, -4));
    else throw new DamagedQueue();
  }
  // Only a multirow legacy journal can stage a remainder. Even a paired
  // temporary file may be incomplete, so wait for cleanup before retry.
  if (staging.some(name => !published.has(name))) throw new DamagedQueue();
  if (staging.length) throw new JournalStaging();
  return { entries, conflicts };
}

function parseQueueSource(dir, name, raw) {
  const rows = parseEventLines(raw);
  if (name !== "spool.jsonl" &&
      (rows.length !== 1 || name !== path.basename(queuedEventPath(dir, rows[0])))) {
    throw new DamagedQueue();
  }
  return rows;
}

// Do not present a partial scan as an empty queue or rewrite a damaged source.
function readSpool(dir) {
  const unique = new Map();
  function add(event) {
    const key = event.client_event_id;
    if (unique.has(key) && !isDeepStrictEqual(unique.get(key), event)) throw new DamagedQueue();
    unique.set(key, event);
  }
  const legacy = readOptional(spoolPath(dir));
  if (legacy !== undefined) parseEventLines(legacy).forEach(add);
  const queue = spoolQueueDir(dir);
  let names;
  try {
    names = fs.readdirSync(queue);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    names = [];
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(queue, name);
    const raw = readOptional(file);
    if (raw === undefined) continue; // A concurrent acknowledgement removed this row.
    parseQueueSource(dir, name, raw).forEach(add);
  }
  const journals = [];
  const { entries, conflicts } = journalEntries(dir);
  for (const { name } of entries) {
    const file = path.join(dir, name);
    const match = journalName.exec(name);
    if (!match) continue;
    const raw = readOptional(file);
    if (raw === undefined) continue;
    parseQueueSource(dir, match[1], raw).forEach(add);
    journals.push(file);
  }
  const events = [...unique.values()].sort((a, b) =>
    Date.parse(a.occurred_at) - Date.parse(b.occurred_at) ||
    a.client_event_id.localeCompare(b.client_event_id)
  );
  return { events, journals, conflicts };
}

const evidenceHolds = new Map([
  ["evidence_conflict", "An event ID has conflicting versions. Preserve both versions and the conflict marker if present. A saved receipt may still block a correction after cleanup, even if no marker was created. If a reply was lost, delivery is unknown. Another writer may still be waiting for a reply. Even after it exits, a lost reply can leave the original unresolved. Stop writers. Keep corrections separate for review. Restore only verified originals in the original session. Unrelated work cannot clear a conflict. Run poggle retry to check receipts and send eligible independent notes. Older markers without an event binding need review."],
  ["evidence_unknown", "Earlier evidence could not be verified. A stale receipt cannot confirm delivery. Keep the queue intact and save edits separately. Check the original relay and retry only verified originals with poggle retry."],
]);
const refusal = new Map([
  [401, "access"], [403, "access"], [409, "conflict"], [400, "destination"], [404, "destination"],
]);

// Never reuse a refusal path. A delayed retry can retire only the markers
// it observed before reading the queue, even when the reason is unchanged.
const uniqueRefusalName = /^hold\.[a-f0-9-]{36}\.json$/;
const MAX_PROVEN_REFUSALS = 64;
const MAX_REPLAY_TARGETS = 64;

function refusalFiles(dir) {
  const names = fs.readdirSync(dir);
  const known = names.filter(name => name === "hold.json" || uniqueRefusalName.test(name));
  const published = new Set(known);
  for (const name of names) {
    if (!name.startsWith("hold.") || published.has(name)) continue;
    // A cooperating exclusive writer links its UUID temporary file to the
    // final marker before removing the temporary name. Only that proven
    // duplicate is redundant. An orphan, renamed marker, copy or nonregular
    // entry may be the only surviving obligation. Never open or erase it.
    const temp = /^(hold\.[a-f0-9-]{36}\.json)\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.tmp$/.exec(name);
    if (temp && published.has(temp[1])) {
      const a = fs.lstatSync(path.join(dir, name), { bigint: true });
      const b = fs.lstatSync(path.join(dir, temp[1]), { bigint: true });
      if (a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino) continue;
    }
    throw new DamagedQueue();
  }
  return known.sort().map(name => path.join(dir, name));
}

// Publish a scoped intent before any request. Even if the subsequent hold
// cannot be written, or the process dies, its scope remains visibly uncertain.
function dispatchFiles(dir) {
  // A dispatch can be the only evidence left after a failed hold write.
  // Proof staging uses receipt.*.tmp, never the dispatch namespace.
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.name.startsWith("dispatch.")) continue;
    const match = dispatchName.exec(entry.name);
    if (!entry.isFile() || !match || Number(match[1]) > 2147483647) throw new DamagedQueue();
    files.push(path.join(dir, entry.name));
  }
  return files.sort();
}

function abandonedDispatch(file) {
  const pid = Number(dispatchName.exec(path.basename(file))[1]);
  if (!Number.isSafeInteger(pid) || pid > 2147483647) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // Permission failures and PID reuse are conservative: keep the marker.
    return error.code === "ESRCH";
  }
}

// A matched 202 is delivery evidence, not completed work. Seal only digests
// and the resolved session, tied to this checkout, destination and intent.
// The local credential-derived seal is not a server signature or a grant.
function acceptedDispatchSeal(config, file, proof) {
  const fields = [
    `poggle.relay.accepted-dispatch.v${proof.version}`, config.cwd, config.apiUrl, config.project,
    config.accountLabel, config.externalId, path.basename(file),
    proof.session_id, proof.receipt, proof.request_digest,
  ];
  if (proof.version >= 2) fields.push(proof.coverage);
  if (proof.version >= 3) fields.push(proof.replay);
  if (proof.version >= 4) fields.push(proof.conflicts);
  if (proof.version >= 5) fields.push(proof.acceptedIds);
  if (proof.version >= 6) fields.push(proof.acceptedTags);
  return createHmac("sha256", config.token).update(JSON.stringify(fields)).digest("hex");
}

// Refusal paths are immutable under current cooperating writers. Bind both
// the name and the observed file identity/content; do not mistake a replaced
// marker for the one accepted by a retry. Legacy hold.json is never included
// in a durable clearance proof (older writers could reuse that path).
function readRefusal(config, file) {
  const identity = stat => [stat.dev, stat.ino, stat.ctimeNs, stat.size].map(String).join(":");
  const first = fs.lstatSync(file, { bigint: true });
  if (!first.isFile() || first.size > 32768n) throw new DamagedQueue();
  const raw = fs.readFileSync(file, "utf8");
  const last = fs.lstatSync(file, { bigint: true });
  if (identity(first) !== identity(last)) throw new DamagedQueue();
  const name = path.basename(file);
  const fingerprint = createHmac("sha256", config.token)
    .update(JSON.stringify(["poggle.relay.refusal-identity.v1", name, identity(first), raw])).digest("hex");
  let marker;
  try { marker = JSON.parse(raw); } catch { throw new DamagedQueue(); }
  const paired = hasEventIds(marker);
  if (!paired && (first.size > 16384n || marker?.ids !== undefined)) throw new DamagedQueue();
  const reason = marker?.reason;
  if (!evidenceHolds.has(reason) && ![...refusal.values()].includes(reason)) throw new DamagedQueue();
  // A legacy or unverifiable refusal can still stop delivery. Without
  // event membership, a successful drain cannot establish its resolution.
  const validKind = paired
    ? (marker.kind === "receipt.v2" || marker.kind === "remote.v2" || reason === "evidence_unknown") &&
      validTags(marker.ids, MAX_EVENT_BATCH) && marker.ids.length === marker.tags?.length
    : ["access.v1", "destination.v1", "conflict.v1", "close.v1", "receipt.v1", "transport.v1"].includes(marker.kind);
  const binding = validKind &&
    uniqueRefusalName.test(name) && validTags(marker.tags, MAX_EVENT_BATCH) &&
    (marker.session_id === null || safeSessionId(marker.session_id)) &&
    marker.seal === refusalSeal(config, name, marker) ? marker : null;
  if ((paired || isAttempt(marker)) && !binding) throw new DamagedQueue();
  return { reason, binding, ref: { name, fingerprint } };
}

function hasEventIds(marker) {
  return marker?.kind === "remote.v2" || marker?.kind === "transport.v2" || marker?.kind === "receipt.v2";
}

function isTransport(binding) {
  return binding?.kind === "transport.v1" || binding?.kind === "transport.v2";
}

function isAttempt(binding) {
  return isTransport(binding) || binding?.kind === "receipt.v1" || binding?.kind === "receipt.v2";
}

function refusalSeal(config, name, marker) {
  return createHmac("sha256", config.token).update(JSON.stringify([
    "poggle.relay." + marker.kind, config.cwd, config.apiUrl, expectedSession(config),
    name, marker.reason, marker.session_id, marker.tags,
    ...(hasEventIds(marker) ? [marker.ids] : []),
  ])).digest("hex");
}

function appliesTo(binding, sessionId) {
  return binding && (binding.session_id === null || binding.session_id === sessionId);
}

function coveredRefusals(refusals, sessionId, tags) {
  return refusals.filter(({ binding }) =>
    appliesTo(binding, sessionId) && binding.tags.every(tag => tags.has(tag)));
}

function clearMatchingRefusals(config, refs) {
  for (const ref of refs) {
    const file = path.join(config.stateDir, ref.name);
    let current;
    try { current = readRefusal(config, file); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (current.binding !== null && current.ref.fingerprint === ref.fingerprint) {
      fs.rmSync(file, { force: true });
    }
  }
}

const digestPattern = /^[a-f0-9]{64}$/;
function validCoverage(coverage) {
  return coverage && Number.isSafeInteger(coverage.count) && coverage.count > 0 &&
    coverage.count <= MAX_EVENT_BATCH * RETRY_BATCHES &&
    coverage.batches === Math.ceil(coverage.count / MAX_EVENT_BATCH) &&
    typeof coverage.snapshot_digest === "string" && digestPattern.test(coverage.snapshot_digest) &&
    typeof coverage.receipts_digest === "string" && digestPattern.test(coverage.receipts_digest) &&
    Array.isArray(coverage.refusals) && coverage.refusals.length > 0 &&
    coverage.refusals.length <= MAX_PROVEN_REFUSALS &&
    coverage.refusals.every(ref => ref && typeof ref.name === "string" && uniqueRefusalName.test(ref.name) &&
      typeof ref.fingerprint === "string" && digestPattern.test(ref.fingerprint)) &&
    new Set(coverage.refusals.map(ref => ref.name)).size === coverage.refusals.length;
}

// Commit to exact event content, including the client ID. Batch boundaries,
// ordering and receipt challenges may differ on replay. No raw rows go on disk
// in this marker. Only a matched receipt can supply acceptance evidence.
function eventTags(config, events) {
  return events.map(event => createHmac("sha256", config.token)
    .update("poggle.relay.event.v1\n").update(JSON.stringify(event)).digest("hex"));
}

// A local binding identifies which original row must be replayed. Only a
// fresh receipt for its batch can clear it. Never store the correction here.
function conflictSeal(config, sessionId, id, tag) {
  return createHmac("sha256", config.token).update(JSON.stringify([
    "poggle.relay.local-conflict.v1", config.cwd, config.apiUrl, expectedSession(config),
    sessionId, id, tag,
  ])).digest("hex");
}

function conflictCoverage(config, snapshot) {
  const byTag = new Map();
  if (!snapshot.conflicts.size) return byTag;
  const sessionId = snapshot.session.session_id;
  if (!sessionId) return null;
  const available = new Set(eventTags(config, snapshot.events));
  for (const [file, identity] of snapshot.conflicts) {
    const [, id, tag, seal] = conflictName.exec(path.basename(file));
    // Legacy markers have no event binding. Never adopt an unrelated row.
    if (!tag || !available.has(tag) || seal !== conflictSeal(config, sessionId, id, tag)) return null;
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push({ file, identity });
  }
  return byTag;
}

// Only a verified retry can attest to the marker observed before dispatch.
// A new file at the same path is a separate obligation.
const MAX_PROVEN_CONFLICTS = MAX_EVENT_BATCH * 2;

function conflictFingerprint(config, file, identity) {
  return createHmac("sha256", config.token).update(JSON.stringify([
    "poggle.relay.conflict-cleanup.v1", path.basename(file), identity,
  ])).digest("hex");
}

// Exact content tags cannot distinguish an unrelated note from a correction
// with a reused ID. Bind the accepted IDs separately without storing raw IDs.
function eventIdTag(config, event) {
  return createHmac("sha256", config.token)
    .update(JSON.stringify(["poggle.relay.accepted-id.v1", event.client_event_id])).digest("hex");
}

function finishConflictCleanup(config, snapshot) {
  const queuedIds = new Set(snapshot.events.map(event => eventIdTag(config, event)));
  const accepted = new Set();
  for (const file of snapshot.abandonedDispatches) {
    const proof = readAcceptedDispatch(config, file, snapshot.session);
    // A v4 proof cannot rule out an edit to the accepted event.
    if ((proof?.version === 4 && !queuedIds.size) ||
        (proof?.version >= 5 && !proof.acceptedIds.some(id => queuedIds.has(id)))) {
      for (const fingerprint of proof.conflicts) accepted.add(fingerprint);
    }
  }
  for (const [file, identity] of snapshot.conflicts) {
    if (!accepted.has(conflictFingerprint(config, file, identity))) return false;
  }
  for (const [file, identity] of snapshot.conflicts) {
    if (conflictIdentity(file) !== identity) throw new DamagedQueue();
    fs.rmSync(file);
  }
  return true;
}

function pendingSeal(config, file, sessionId, tags, ids) {
  const fields = [
    ids ? "poggle.relay.pending.v2" : "poggle.relay.pending.v1",
    config.cwd, config.apiUrl, expectedSession(config), path.basename(file), sessionId, tags,
  ];
  if (ids) fields.push(ids);
  return createHmac("sha256", config.token).update(JSON.stringify(fields)).digest("hex");
}

function validTags(tags, limit) {
  return Array.isArray(tags) && tags.length > 0 && tags.length <= limit &&
    tags.every(tag => typeof tag === "string" && digestPattern.test(tag)) &&
    new Set(tags).size === tags.length;
}

function readPendingDispatch(config, file, sessionId) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 32768) return;
    const marker = JSON.parse(fs.readFileSync(file, "utf8"));
    const legacy = marker?.kind === "pending.v1" && stat.size <= 16384 && marker.ids === undefined;
    const bound = marker?.kind === "pending.v2" && validTags(marker.ids, MAX_EVENT_BATCH) &&
      marker.ids.length === marker.tags?.length;
    if ((legacy || bound) && validTags(marker.tags, MAX_EVENT_BATCH) &&
        (marker.session_id === null || marker.session_id === sessionId) &&
        marker.seal === pendingSeal(config, file, marker.session_id, marker.tags, marker.ids)) return marker;
  } catch (error) {
    // Do not prune on a transient read failure. An empty or malformed
    // marker cannot prove membership and must remain independently held.
    if (error.code && error.code !== "ENOENT") throw error;
  }
}

// A second writer can observe the same events and then die after our prune.
// Keep a receipt for its overlapping rows without touching that writer. Only
// an explicit retry may reconcile an attempt already abandoned at its start.
function overlappingReplay(config, file, sessionId, events, coverage) {
  const others = dispatchFiles(config.stateDir).filter(other => other !== file);
  const holds = refusalFiles(config.stateDir);
  if (!others.length && !holds.length) return;
  const tags = eventTags(config, events);
  const batch = new Set(tags);
  const targets = [];
  for (const other of others) {
    const pending = readPendingDispatch(config, other, sessionId);
    if (pending?.tags.some(tag => batch.has(tag))) targets.push(pending.seal);
    if (targets.length > MAX_REPLAY_TARGETS) throw new DamagedQueue();
  }
  // A newer refusal may cover this batch plus work we have never seen.
  // Keep evidence for just the intersection. Reconciliation will require
  // every original tag and the same file identity on a deliberate retry.
  for (const hold of holds) {
    let current;
    try { current = readRefusal(config, hold); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    const { binding, ref } = current;
    if (coverage?.refusals.some(item => item.fingerprint === ref.fingerprint)) continue;
    if (appliesTo(binding, sessionId) && binding.tags.some(tag => batch.has(tag))) {
      targets.push(ref.fingerprint);
      if (targets.length > MAX_REPLAY_TARGETS) throw new DamagedQueue();
    }
  }
  if (targets.length) return { targets, tags };
}

function recordAcceptedDispatch(config, file, payload, acknowledgement, coverage, conflicts) {
  const replay = overlappingReplay(config, file, acknowledgement.session_id, payload.events, coverage);
  const proof = {
    version: conflicts.length ? 6 : replay ? 3 : coverage ? 2 : 7,
    session_id: acknowledgement.session_id,
    receipt: acknowledgement.receipt,
    request_digest: createHmac("sha256", config.token)
      .update(JSON.stringify(payload)).digest("hex"),
  };
  if (coverage) proof.coverage = coverage;
  if (replay) proof.replay = replay;
  // Ordinary receipts have no conflict markers. Keep separate replay
  // and refusal coverage contracts intact.
  if (proof.version >= 6) {
    if (conflicts.length && !validTags(conflicts, MAX_PROVEN_CONFLICTS)) throw new DamagedQueue();
    proof.conflicts = conflicts;
    proof.acceptedIds = payload.events.map(event => eventIdTag(config, event));
    proof.acceptedTags = eventTags(config, payload.events);
  }
  proof.seal = acceptedDispatchSeal(config, file, proof);
  // Keep the original intent visible until the proof is fully published.
  // This temporary name is not itself an intent.
  const temp = path.join(config.stateDir, "receipt." + randomUUID() + ".tmp");
  try {
    const serialized = JSON.stringify(proof);
    if (Buffer.byteLength(serialized) > (proof.version >= 6 ? 98304 : 65536)) throw new DamagedQueue();
    fs.writeFileSync(temp, serialized, { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, file);
    return replay;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readAcceptedDispatch(config, file, session) {
  try {
    const stat = fs.lstatSync(file);
    const size = stat.size;
    if (!stat.isFile() || size > 98304) return undefined;
    const proof = JSON.parse(fs.readFileSync(file, "utf8"));
    const validReplay = validTags(proof?.replay?.targets, MAX_REPLAY_TARGETS) &&
      validTags(proof?.replay?.tags, MAX_EVENT_BATCH);
    const legacyCleanup = size <= 65536 && (proof?.version === 4 ||
      (proof?.version === 5 && validTags(proof.acceptedIds, MAX_EVENT_BATCH)));
    const boundBatch = (proof?.version === 6 || proof?.version === 7) && validTags(proof.acceptedIds, MAX_EVENT_BATCH) &&
      validTags(proof.acceptedTags, MAX_EVENT_BATCH) && proof.acceptedTags.length === proof.acceptedIds.length;
    const validVersion = (proof?.version === 1 && size <= 1024 &&
        proof.coverage === undefined && proof.replay === undefined) ||
      (proof?.version === 2 && size <= 16384 && validCoverage(proof.coverage) && proof.replay === undefined) ||
      (proof?.version === 3 && size <= 32768 && (proof.coverage === undefined || validCoverage(proof.coverage)) &&
        validReplay) ||
      ((legacyCleanup || boundBatch) &&
        (proof.coverage === undefined || validCoverage(proof.coverage)) &&
        (proof.replay === undefined || validReplay) &&
        (proof.version === 7 ? !proof.coverage && !proof.replay && Array.isArray(proof.conflicts) && proof.conflicts.length === 0
          : validTags(proof.conflicts, MAX_PROVEN_CONFLICTS)));
    if (validVersion && safeSessionId(proof.session_id) &&
      session.session_id === proof.session_id &&
      typeof proof.receipt === "string" && /^v1:[a-f0-9]{64}$/.test(proof.receipt) &&
      typeof proof.request_digest === "string" && digestPattern.test(proof.request_digest) &&
      proof.seal === acceptedDispatchSeal(config, file, proof)) return proof;
  } catch {
    // Empty, malformed, unreadable or copied intents are still unknown.
  }
  return undefined;
}

// A dispatch can outlive both its queued rows and any markers. An ID by
// itself cannot prove that the queued version matches the accepted version.
function retainedReceiptHold(config, queue, session, dispatches, attempts = []) {
  if (!queue.events.length || (!dispatches.length && !attempts.length)) return;
  // Unknown coverage takes priority regardless of directory enumeration order.
  let conflict = false;
  const byId = new Map(queue.events.map(event => [eventIdTag(config, event), event]));
  function changed(ids, tags) {
    return ids.some((id, index) => {
      const event = byId.get(id);
      return event && eventTags(config, [event])[0] !== tags[index];
    });
  }
  for (const { binding } of attempts) {
    if (binding.ids) {
      if (changed(binding.ids, binding.tags)) conflict = true;
    } else {
      // Old holds without ID tags cannot distinguish an edit from a new ID.
      // Only replay known members until all original tags are present.
      const queued = new Set(eventTags(config, queue.events));
      if (!binding.tags.every(tag => queued.has(tag)) &&
          ![...queued].every(tag => binding.tags.includes(tag))) return "evidence_unknown";
    }
  }
  for (const file of dispatches) {
    const proof = readAcceptedDispatch(config, file, session);
    if (!proof) {
      // Legacy empty intents remain held independently. They carry no
      // accepted ID and cannot be retired by another event's receipt.
      try {
        if (!fs.lstatSync(file).size) continue;
      } catch (error) {
        // A live writer can retire between scans. Require a fresh snapshot.
        if (error.code === "ENOENT") return "evidence_unknown";
        throw error;
      }
      const pending = readPendingDispatch(config, file, session.session_id);
      if (!pending) return "evidence_unknown";
      if (pending.ids) {
        if (changed(pending.ids, pending.tags)) conflict = true;
      } else {
        // Without separate ID tags, only exact legacy members are provable.
        const known = new Set(pending.tags);
        if (!eventTags(config, queue.events).every(tag => known.has(tag))) return "evidence_unknown";
      }
      continue;
    }
    if (proof.version >= 6) {
      if (changed(proof.acceptedIds, proof.acceptedTags)) conflict = true;
    } else if (!queue.conflicts.size && (proof.version === 1 || proof.version === 4 ||
        (proof.version === 5 && proof.acceptedIds.some(id => byId.has(id))))) {
      return "evidence_unknown";
    }
  }
  if (conflict) return "evidence_conflict";
}

function reconcileDispatches(config, files, session, refusals) {
  const proofs = new Map();
  const covered = new Map();
  for (const file of files) {
    const proof = readAcceptedDispatch(config, file, session);
    if (!proof) continue;
    proofs.set(file, proof);
    if (proof.coverage) clearMatchingRefusals(config, proof.coverage.refusals);
    if (!proof.replay) continue;
    for (const target of proof.replay.targets) {
      if (!covered.has(target)) covered.set(target, new Set());
      for (const tag of proof.replay.tags) covered.get(target).add(tag);
    }
  }
  // Remove the original first. A failure here must leave the receipts intact.
  for (const file of files) {
    if (proofs.has(file)) continue;
    const pending = readPendingDispatch(config, file, session.session_id);
    const accepted = pending && covered.get(pending.seal);
    if (accepted && pending.tags.every(tag => accepted.has(tag))) fs.rmSync(file, { force: true });
  }
  const outstanding = new Set();
  if (covered.size) {
    for (const { binding, ref } of refusals) {
      const accepted = covered.get(ref.fingerprint);
      if (accepted && appliesTo(binding, session.session_id) && binding.tags.every(tag => accepted.has(tag))) {
        clearMatchingRefusals(config, [ref]);
      }
    }
    for (const hold of refusalFiles(config.stateDir)) {
      try { outstanding.add(readRefusal(config, hold).ref.fingerprint); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    for (const file of dispatchFiles(config.stateDir)) {
      const pending = readPendingDispatch(config, file, session.session_id);
      if (pending) outstanding.add(pending.seal);
    }
  }
  for (const [file, proof] of proofs) {
    if (!proof.replay?.targets.some(target => outstanding.has(target))) fs.rmSync(file, { force: true });
  }
}

// Tie an interrupted publication to one exact source file, not just to a
// reason or event set. Keep the ordinary marker seal readable by older CLIs.
function rebindProof(config, source, seal) {
  return createHmac("sha256", config.token)
    .update(JSON.stringify(["poggle.relay.rebind.v1", source, seal])).digest("hex");
}

function publishedReplacements(config, refusals, sessionId) {
  const published = new Map();
  for (const { binding, ref } of refusals) {
    if (binding?.kind !== "remote.v2" || binding.session_id !== sessionId ||
        typeof binding.rebindFrom !== "string" || !digestPattern.test(binding.rebindFrom) ||
        binding.rebindProof !== rebindProof(config, binding.rebindFrom, binding.seal)) continue;
    published.set(binding.rebindFrom, ref);
  }
  return published;
}

function writeRefusal(config, reason, kind, sessionId, tags, ids, rebind = null) {
  const name = "hold." + randomUUID() + ".json";
  const marker = { reason };
  if (kind) {
    Object.assign(marker, { kind, tags, session_id: sessionId });
    if (ids) marker.ids = ids;
    marker.seal = refusalSeal(config, name, marker);
    if (rebind) {
      marker.rebindFrom = rebind.fingerprint;
      marker.rebindProof = rebindProof(config, marker.rebindFrom, marker.seal);
    }
  }
  // Only a rebind has an existing hold that survives until publication.
  // Its staging file must not become an orphan hold if either link survives
  // a crash. Ordinary hold temporaries still require reconciliation.
  const staging = rebind ? path.join(config.stateDir, "rebind") : undefined;
  writeLocalJson(path.join(config.stateDir, name), marker, true, staging);
}

function persistRefusal(config, reason, payload, previous = []) {
  const tags = eventTags(config, payload.events);
  const sessionId = payload?.session_id ?? null;
  const replaced = coveredRefusals(previous, sessionId, new Set(tags));
  // A stale reply does not resolve an earlier dispatch. Preserve event
  // identity across reason changes, without granting automatic retry.
  const bindReceipt = reason === "evidence_unknown" ||
    replaced.some(({ binding }) => isAttempt(binding));
  // Every explicit refusal must keep the ID scoped even after edits.
  // Content tags still determine what a matching receipt can clear.
  const ids = payload.events.map(event => eventIdTag(config, event));
  writeRefusal(config, reason, bindReceipt ? "receipt.v2" : "remote.v2", sessionId, tags, ids);
  clearMatchingRefusals(config, replaced.map(item => item.ref));
}

// An absent or unclassified HTTP reply is not proof of non-commit. Retain
// the exact work, but preserve ordinary bounded retry while every original
// row is still present unchanged. Never replace a stricter observed hold.
function persistTransportUncertainty(config, payload, previous) {
  const tags = eventTags(config, payload.events);
  const sessionId = payload.session_id ?? null;
  const covered = coveredRefusals(previous.filter(item => isTransport(item.binding)),
    sessionId, new Set(tags));
  const ids = payload.events.map(event => eventIdTag(config, event));
  writeRefusal(config, "evidence_unknown", "transport.v2", sessionId, tags, ids);
  clearMatchingRefusals(config, covered.map(item => item.ref));
}

// A close response says nothing about work queued while it was in flight.
// Bind that local snapshot in chunks without inventing a remote rejection.
function persistCloseConflict(config, sessionId, events) {
  for (let i = 0; i < events.length; i += MAX_EVENT_BATCH) {
    const tags = eventTags(config, events.slice(i, i + MAX_EVENT_BATCH));
    writeRefusal(config, "conflict", "close.v1", sessionId ?? null, tags);
  }
}

function inspectQueue(config) {
  try {
    // Observe intents before refusals. Publishing a refusal and retiring its
    // intent between the scans must not make both disappear from this view.
    const dispatches = dispatchFiles(config.stateDir);
    const remoteHolds = refusalFiles(config.stateDir);
    // Capture dead owners before looking at the queue. Never retire a live
    // attempt: it may still receive a refusal it cannot persist.
    const abandonedDispatches = dispatches.filter(abandonedDispatch);
    const refusals = remoteHolds.map(file => readRefusal(config, file));
    // Multiple obligations can coexist. A random filename must never hide
    // an evidence error behind a generic identity or destination conflict.
    const queue = readSpool(config.stateDir);
    const sessionRaw = readOptional(sessionStatePath(config.stateDir));
    let session = {};
    if (sessionRaw !== undefined) {
      try { session = JSON.parse(sessionRaw); } catch { throw new DamagedQueue(); }
      if (!session || typeof session !== "object" || Array.isArray(session) ||
          (session.external_id !== undefined && session.external_id !== config.externalId) ||
          (session.session_id !== undefined && (!session.external_id || !safeSessionId(session.session_id)))) {
        throw new DamagedQueue();
      }
    }
    const transports = refusals.filter(item => isTransport(item.binding));
    const queueTags = transports.length
      ? new Set(eventTags(config, queue.events)) : new Set();
    const retryableTransport = transports.filter(item => item.reason === "evidence_unknown" &&
      appliesTo(item.binding, session.session_id) &&
      item.binding.tags.every(tag => queueTags.has(tag)));
    // Incomplete coverage is an explicit hold, even at zero pending.
    const reasons = new Set(refusals.filter(item => !retryableTransport.includes(item))
      .map(item => item.reason));
    const hold = ["access", ...evidenceHolds.keys(), "conflict", "destination"]
      .find(reason => reasons.has(reason));
    // Live writers also bind content. Only retirement requires a dead owner.
    const attempts = refusals.filter(({ binding }) => isAttempt(binding));
    const receiptHold = retainedReceiptHold(config, queue, session, dispatches, attempts);
    const local = queue.conflicts.size ? "evidence_conflict" : receiptHold ?? (queue.journals.length ? "evidence_unknown" : undefined);
    return { ...queue, receiptHold, hold: local ?? hold ?? (dispatches.length ? "evidence_unknown" : undefined),
      remoteHolds, refusals, retryableTransport, dispatches, abandonedDispatches, session };
  } catch (error) {
    if (error instanceof JournalStaging) return { error: "unreadable", staging: true };
    return { error: error instanceof DamagedQueue ? "damaged" : "unreadable" };
  }
}

function safeSessionId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9._-]{1,200}$/.test(value) &&
    value !== "." && value !== "..";
}

// A public queue path may already name a correction. Detach the current file
// first, then compare that private snapshot. Never unlink or overwrite a live
// queue path based on a prior read. A crash leaves a discoverable journal.
function acknowledgeSpool(config, sessionId, events, journals) {
  const dir = config.stateDir;
  const sent = new Map(events.map(event => [event.client_event_id, event]));
  const conflicts = new Set();
  function matches(row) {
    const submitted = sent.get(row.client_event_id);
    if (!submitted) return false;
    if (isDeepStrictEqual(submitted, row)) return true;
    if (!conflicts.has(row.client_event_id)) {
      const id = randomUUID();
      const [tag] = eventTags(config, [submitted]);
      const seal = conflictSeal(config, sessionId, id, tag);
      fs.writeFileSync(path.join(dir, `conflict.${id}.${tag}.${seal}`), "", { flag: "wx", mode: 0o600 });
      conflicts.add(row.client_event_id);
    }
    return false;
  }

  const files = [spoolPath(dir), ...events.map(event => queuedEventPath(dir, event)), ...journals];
  for (const file of files) {
    const name = path.basename(file);
    const original = journalName.exec(name)?.[1] ?? name;
    const detached = path.join(dir, "ack." + randomUUID() + "." + original);
    try {
      fs.renameSync(file, detached);
    } catch (error) {
      if (error.code === "ENOENT") continue; // Absent or already acknowledged.
      throw error;
    }

    const rows = parseQueueSource(dir, original, fs.readFileSync(detached, "utf8"));
    const remaining = rows.filter(row => !matches(row));
    if (remaining.length === rows.length) {
      fs.linkSync(detached, file);
    } else if (remaining.length) {
      // Publish the scoped legacy remainder only if no other writer got there.
      const temp = detached + ".tmp";
      try {
        fs.writeFileSync(temp, remaining.map(row => JSON.stringify(row) + "\n").join(""),
          { flag: "wx", mode: 0o600 });
        fs.linkSync(temp, file);
      } finally {
        fs.rmSync(temp, { force: true });
      }
    }
    fs.rmSync(detached);
  }
  // A writer may have published another version while the journal was open.
  for (const row of readSpool(dir).events) matches(row);
  return conflicts.size > 0;
}

/** Remember the open session so later hook invocations can reuse it. */
function readSessionState(dir) {
  return readJsonSafe(sessionStatePath(dir));
}

function writeSessionState(dir, state) {
  try {
    ensureSpoolDir(dir);
    writeLocalJson(sessionStatePath(dir), state);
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

function expectedSession(config) {
  return {
    project: config.project,
    external_id: config.externalId,
    account_label: config.accountLabel || null,
  };
}

// Keep this tuple in sync with the HTTP receiver. The distributed CLI is standalone.
function expectedReceipt(body, result) {
  const scope = body.expected_session ?? body.session;
  const tuple = [
    "poggle.relay.receipt.v1", body.receipt_nonce, body.session_id ?? null,
    scope?.project ?? null, scope?.external_id ?? null, scope?.account_label ?? null,
    body.events.map(event => event.client_event_id),
    result.session_id, result.accepted, result.duplicates, result.last_sequence,
  ];
  return "v1:" + createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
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
 * Remove only acknowledged events. Failed batches stay in the original scope.
 */
async function sendEvents(config, externalId, events, sessionExtra = {}, manual = false, automaticWaits = 8) {
  if ((events.length || !manual) && !spoolEvents(config.stateDir, events)) {
    return { ok: false, held: true, sent: 0, persisted: false, error: "could not persist relay events" };
  }
  let snapshot = inspectQueue(config);
  if (snapshot.journals?.length || snapshot.staging) {
    // Give a simultaneous sender one chance to finish normal cleanup.
    await new Promise(resolve => setTimeout(resolve, 25));
    snapshot = inspectQueue(config);
  }
  // An ordinary overlapping hook can briefly wait for a live writer to
  // finish. Never wait out an abandoned intent or a specific refusal.
  while (!manual && automaticWaits > 0 && snapshot.dispatches?.length &&
      !snapshot.abandonedDispatches.length && !snapshot.remoteHolds.length &&
      !snapshot.journals.length && !snapshot.conflicts.size) {
    automaticWaits--;
    await new Promise(resolve => setTimeout(resolve, 25));
    snapshot = inspectQueue(config);
  }
  if (snapshot.error || snapshot.receiptHold || (snapshot.hold && !manual)) {
    return { ok: false, held: true, sent: 0, error: snapshot.error ?? snapshot.hold };
  }
  // A crash after pruning can leave an accepted dispatch and no row to
  // replay. Never let an automatic hook or a queued correction use this path.
  let coveredConflicts = conflictCoverage(config, snapshot);
  if (manual && !coveredConflicts && snapshot.abandonedDispatches.length) {
    try {
      if (!finishConflictCleanup(config, snapshot)) {
        return { ok: false, held: true, sent: 0, error: "evidence_conflict" };
      }
      const before = snapshot;
      snapshot = inspectQueue(config);
      if (snapshot.error || snapshot.receiptHold) {
        return { ok: false, held: true, sent: 0, error: snapshot.error ?? snapshot.receiptHold };
      }
      if (!isDeepStrictEqual(snapshot.events, before.events) ||
          snapshot.session.session_id !== before.session.session_id) {
        return { ok: false, held: true, sent: 0, error: "queue changed during cleanup" };
      }
      coveredConflicts = conflictCoverage(config, snapshot);
    } catch {
      return { ok: false, held: true, sent: 0, error: "could not clear local hold" };
    }
  }
  if (!coveredConflicts) return { ok: false, held: true, sent: 0, error: "evidence_conflict" };
  const queued = snapshot.events;
  if (!queued.length) {
    if (manual && snapshot.abandonedDispatches.length) {
      try {
        reconcileDispatches(config, snapshot.abandonedDispatches, snapshot.session, snapshot.refusals);
      } catch {
        return { ok: false, held: true, sent: 0, error: "could not clear dispatch intent" };
      }
      snapshot = inspectQueue(config);
    }
    const outstanding = snapshot.error || snapshot.hold ||
      (snapshot.events.length ? "queue still pending" : undefined);
    return outstanding
      ? { ok: false, held: true, sent: 0, error: outstanding }
      : { ok: true, sent: 0 };
  }
  let state = snapshot.session;
  if (state.external_id !== externalId) {
    state = { external_id: externalId };
    writeSessionState(config.stateDir, state);
  }

  let sent = 0;
  const stop = Math.min(queued.length, MAX_EVENT_BATCH * (manual ? RETRY_BATCHES : AUTOMATIC_BATCHES));
  // Only a complete manual snapshot can carry clearance authority. The digest
  // chain covers each validated response without retaining any event bodies.
  let confirmedRefusals = [];
  // Automatic retry is permitted only for transport uncertainty whose exact
  // original rows are present, without any other local or remote obligation.
  const autoTransport = !manual && snapshot.retryableTransport.length > 0 &&
    snapshot.retryableTransport.length === snapshot.refusals.length && !snapshot.hold;
  const canProveClearance = (manual || autoTransport) && stop === queued.length && snapshot.refusals.length > 0;
  let snapshotDigest;
  if (canProveClearance) {
    const digest = createHmac("sha256", config.token).update("poggle.relay.retry-snapshot.v1\n");
    for (const event of queued) digest.update(JSON.stringify(event)).update("\n");
    snapshotDigest = digest.digest("hex");
  }
  let receiptsDigest = snapshotDigest;
  const replayProofs = [];
  let finalDispatch;
  const deadline = Date.now() + REQUEST_TIMEOUT_MS * (manual ? 3 : 1);
  for (let offset = 0; offset < stop; offset += MAX_EVENT_BATCH) {
    if (Date.now() >= deadline) return { ok: false, sent, error: "retry budget reached" };
    // A concurrent refusal also stops the unsent suffix of a long retry.
    try {
      if (refusalFiles(config.stateDir).some(file => !snapshot.remoteHolds.includes(file))) {
        return { ok: false, held: true, sent, error: "new relay hold" };
      }
    } catch {
      return { ok: false, held: true, sent, error: "unreadable" };
    }
    const batch = queued.slice(offset, offset + MAX_EVENT_BATCH);
    const payload = state.session_id
      ? {
          session_id: state.session_id,
          expected_session: expectedSession(config),
          events: batch,
        }
      : { session: sessionDescriptor(config, externalId, sessionExtra), events: batch };

    // New challenge per dispatch, stable event IDs across all retries.
    payload.receipt_nonce = randomUUID();
    const timeout = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()));
    const dispatch = path.join(config.stateDir, `dispatch.${process.pid}.${randomUUID()}`);
    const tags = eventTags(config, batch);
    try {
      const sessionId = payload.session_id ?? null;
      // Refuse to create a second, unrecoverable obligation for an event
      // already bound to a different known session. A missing cache may be
      // resolved by the original external binding; a conflicting cache must
      // be reconciled first. Unrelated events retain their independent scope.
      const ids = batch.map(event => eventIdTag(config, event));
      const identities = new Set(ids);
      if (sessionId && snapshot.refusals.some(({ binding }) =>
        binding?.session_id && binding.session_id !== sessionId &&
        // Older scoped holds lack IDs, so independence cannot be proved.
        (!binding.ids || binding.ids.some(id => identities.has(id))))) {
        return { ok: false, held: true, sent, error: "reconcile original session before retry" };
      }
      const marker = { kind: "pending.v2", session_id: sessionId, tags, ids,
        seal: pendingSeal(config, dispatch, sessionId, tags, ids) };
      fs.writeFileSync(dispatch, JSON.stringify(marker), { flag: "wx", mode: 0o600 });
    } catch {
      // No network effects are possible without a published intent.
      return { ok: false, sent, held: true, error: "could not record dispatch intent" };
    }
    const retireDispatch = () => {
      try { fs.rmSync(dispatch, { force: true }); return true; }
      catch { return false; }
    };
    try {
      // Validate the namespace again even during an explicit retry.
      const { conflicts } = journalEntries(config.stateDir);
      for (const [file, identity] of conflicts) {
        if (snapshot.conflicts.get(file) !== identity) {
          retireDispatch();
          return { ok: false, sent, held: true, error: "new relay conflict" };
        }
      }
      const currentDispatches = dispatchFiles(config.stateDir);
      const peers = currentDispatches.filter(file => file !== dispatch && !snapshot.dispatches.includes(file));
      if (manual && peers.length) {
        // A competing writer may have published after our initial read.
        const hold = retainedReceiptHold(config, { events: batch, conflicts }, state, peers);
        if (hold) {
          retireDispatch();
          return { ok: false, sent, held: true, error: hold };
        }
      }
      if (refusalFiles(config.stateDir).some(file => !snapshot.remoteHolds.includes(file))) {
        retireDispatch();
        return { ok: false, sent, held: true, error: "new relay hold" };
      }
      if (!manual && peers.length) {
        // This request has not started. Re-read after an ordinary contention
        // window, with no re-enqueue and a shared bounded wait budget.
        if (retireDispatch() && !sent && automaticWaits > 0) {
          await new Promise(resolve => setTimeout(resolve, 25));
          return sendEvents(config, externalId, [], sessionExtra, false, automaticWaits - 1);
        }
        return { ok: false, sent, held: true, error: "new relay dispatch" };
      }
    } catch {
      retireDispatch(); // No request was started.
      return { ok: false, sent, held: true, error: "unreadable" };
    }
    const result = await apiRequest(config, "POST", "/api/v1/relay/events", payload, timeout);
    if (!result.ok) {
      const code = result.body?.error_code;
      const reason = result.status === 409 && evidenceHolds.has(code) ? code : refusal.get(result.status);
      if (reason) {
        // Never silently discard a cached destination or repeatedly dispatch rejected work.
        try { persistRefusal(config, reason, payload, snapshot.refusals); }
        catch { return { ok: false, held: true, sent, error: "could not persist refusal" }; }
        retireDispatch(); // The refusal is already published.
        return { ok: false, held: true, sent, error: reason };
      }
      try { persistTransportUncertainty(config, payload, snapshot.refusals); }
      catch { return { ok: false, held: true, sent, error: "could not persist transport uncertainty" }; }
      retireDispatch(); // The exact uncertainty is now independently visible.
      return { ok: false, sent, error: result.error || `HTTP ${result.status}` };
    }

    const acknowledgement = result.body?.data;
    const accepted = acknowledgement?.accepted;
    const duplicates = acknowledgement?.duplicates;
    const lastSequence = acknowledgement?.last_sequence;
    const acknowledgedSessionId = acknowledgement?.session_id;
    const acknowledgementIsComplete =
      Number.isSafeInteger(accepted) &&
      accepted >= 0 &&
      Number.isSafeInteger(duplicates) &&
      duplicates >= 0 &&
      accepted + duplicates === batch.length &&
      Number.isSafeInteger(lastSequence) &&
      lastSequence >= batch.length &&
      safeSessionId(acknowledgedSessionId) &&
      (!state.session_id || acknowledgedSessionId === state.session_id);

    // A 2xx is not proof of acceptance, even when its acknowledgement is
    // structurally incomplete. Preserve the original event coverage before
    // retiring the pending dispatch, then require a matched explicit replay.
    // Do not inspect the receipt tuple until every acknowledgement field is valid.
    if (!acknowledgementIsComplete || result.status !== 202 ||
        acknowledgement.receipt !== expectedReceipt(payload, acknowledgement)) {
      try { persistRefusal(config, "evidence_unknown", payload, snapshot.refusals); }
      catch { return { ok: false, held: true, sent, error: "could not persist refusal" }; }
      retireDispatch(); // The receipt hold is already published.
      return { ok: false, held: true, sent, error: "evidence_unknown" };
    }

    // A refusal can predate the first server session. Before publishing a
    // session or retiring this dispatch, pin outstanding remote refusals to
    // the validated receipt. Write first, then retire only the exact old file.
    // A different concurrent marker remains a reason to pause.
    if (!state.session_id) {
      try {
        const covered = new Set(eventTags(config, queued.slice(0, stop)));
        const published = publishedReplacements(config, snapshot.refusals, acknowledgedSessionId);
        for (const { binding, reason, ref } of snapshot.refusals) {
          if (binding?.kind !== "remote.v2" || binding.session_id !== null) continue;
          if (canProveClearance && binding.tags.every(tag => covered.has(tag))) continue;
          const prior = published.get(ref.fingerprint);
          if (prior) {
            // Publication may have succeeded just before interruption. Verify
            // the same target still exists before retiring only its source.
            const current = readRefusal(config, path.join(config.stateDir, prior.name));
            if (current.ref.fingerprint !== prior.fingerprint) throw new DamagedQueue();
          } else {
            writeRefusal(config, reason, binding.kind, acknowledgedSessionId, binding.tags, binding.ids, ref);
          }
          clearMatchingRefusals(config, [ref]);
        }
      } catch {
        return { ok: false, held: true, sent, error: "could not bind refusal to acknowledged session" };
      }
    }

    // If the proof cannot be saved, do not detach any acknowledged rows.
    // A deliberate retry can obtain a fresh receipt for the same event IDs.
    try {
      if (canProveClearance) receiptsDigest = createHmac("sha256", config.token)
        .update(JSON.stringify(["poggle.relay.retry-receipts.v1", receiptsDigest, offset,
          batch.length, acknowledgement.receipt])).digest("hex");
      let coverage;
      if (canProveClearance && sent === offset && offset + batch.length === stop) {
        confirmedRefusals = coveredRefusals(snapshot.refusals, acknowledgedSessionId,
          new Set(eventTags(config, queued))).map(item => item.ref);
        const eligible = confirmedRefusals.filter(ref => uniqueRefusalName.test(ref.name));
        if (eligible.length && eligible.length <= MAX_PROVEN_REFUSALS) {
          coverage = { count: stop, batches: Math.ceil(stop / MAX_EVENT_BATCH), snapshot_digest: snapshotDigest,
            receipts_digest: receiptsDigest, refusals: eligible };
        }
      }
      const conflicts = tags.flatMap(tag => (coveredConflicts.get(tag) ?? []).map(
        ({ file, identity }) => conflictFingerprint(config, file, identity),
      ));
      if (recordAcceptedDispatch(config, dispatch, payload, acknowledgement, coverage, conflicts)) {
        replayProofs.push(dispatch);
      }
    } catch {
      return { ok: false, held: true, sent, error: "could not persist acknowledgement proof" };
    }

    const sessionId = acknowledgedSessionId;
    if (sessionId && sessionId !== state.session_id) {
      state = { ...state, session_id: sessionId, external_id: externalId };
      writeSessionState(config.stateDir, state);
    }
    try {
      if (acknowledgeSpool(config, sessionId, batch, snapshot.journals)) {
        return { ok: false, sent, held: true, error: "evidence_conflict" };
      }
    } catch {
      // A move can fail before there is a journal. Preserve a prior refusal.
      try { persistRefusal(config, "evidence_unknown", { ...payload, session_id: sessionId }); }
      catch { /* A detached journal also blocks automatic sends. */ }
      return { ok: false, sent, held: true, error: "evidence_unknown" };
    }
    // Retire only markers covered by this validated batch, even if a
    // later batch fails. A replacement belongs to a different attempt.
    if (manual && coveredConflicts.size) {
      try {
        for (const tag of tags) {
          for (const { file, identity } of coveredConflicts.get(tag) ?? []) {
            if (conflictIdentity(file) !== identity) throw new DamagedQueue();
            fs.rmSync(file);
          }
        }
      } catch {
        return { ok: false, sent: sent + batch.length, held: true, error: "could not clear local hold" };
      }
    }
    sent += batch.length;
    // Preserve the last proof until refusal cleanup has finished. Removing
    // the intent first can strand a refusal with no remaining queue rows.
    if (replayProofs.includes(dispatch)) continue;
    if ((manual || autoTransport) && sent === queued.length && snapshot.remoteHolds.length) finalDispatch = dispatch;
    else if (!retireDispatch()) return { ok: false, held: true, sent, error: "could not clear dispatch intent" };
  }

  if ((manual || autoTransport) && stop === queued.length && snapshot.remoteHolds.length) {
    try { clearMatchingRefusals(config, confirmedRefusals); }
    catch { return { ok: false, sent, held: true, error: "could not clear refusal" }; }
  }
  if (manual && stop === queued.length && (snapshot.abandonedDispatches.length || replayProofs.length)) {
    try { reconcileDispatches(config, [...snapshot.abandonedDispatches, ...replayProofs], state, snapshot.refusals); }
    catch { return { ok: false, sent, held: true, error: "could not clear dispatch intent" }; }
  }
  if (autoTransport && replayProofs.length) {
    try { reconcileDispatches(config, replayProofs, state, snapshot.retryableTransport); }
    catch { return { ok: false, sent, held: true, error: "could not clear transport proof" }; }
  }
  if (finalDispatch) {
    try { fs.rmSync(finalDispatch, { force: true }); }
    catch { return { ok: false, sent, held: true, error: "could not clear dispatch intent" }; }
  }
  if (stop < queued.length) return { ok: false, sent, error: "backlog remains" };
  const remaining = inspectQueue(config);
  if (remaining.error || remaining.hold || remaining.events.length) {
    return { ok: false, sent, held: true, error: remaining.error || remaining.hold || "queue still pending" };
  }
  return { ok: true, sent };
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

function fileNotesPath(dir) {
  return path.join(dir, "file_notes.json");
}

async function refreshFileNotes(config) {
  const state = readSessionState(config.stateDir);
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
    ensureSpoolDir(config.stateDir);
    fs.writeFileSync(fileNotesPath(config.stateDir), JSON.stringify(index));
  } catch {
    // Unwritable checkout: notes simply do not surface.
  }
  return index;
}

/** This run's index, fetched now if there is none yet. */
async function fileNotesIndex(config) {
  const cached = readJsonSafe(fileNotesPath(config.stateDir));
  const state = readSessionState(config.stateDir);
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

  const state = readSessionState(config.stateDir);
  const surfaced = new Set(Array.isArray(state.surfaced_notes) ? state.surfaced_notes : []);
  const fresh = notesForFile(index, file)
    .filter((n) => !surfaced.has(n.key))
    .slice(0, NOTES_PER_FILE);
  if (fresh.length === 0) return null;

  writeSessionState(config.stateDir, {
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
  const state = readSessionState(config.stateDir);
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
 * Offset tracking lives in the scoped session.json, and the server is the
 * authority: we advance to whatever `next_offset` it reports, so a partial
 * line we sent is re-sent whole next time rather than being lost.
 */
async function shipTranscript(config, transcriptPath, options = {}) {
  if (!transcriptPath || !config.token) return { shipped: 0 };

  const state = readSessionState(config.stateDir);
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
      expected_session: expectedSession(config),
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
    writeSessionState(config.stateDir, { ...state, transcript_offset: nextOffset });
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
  const state = readSessionState(config.stateDir);
  if (!state.session_id || !config.token) return null;

  const result = await apiRequest(config, "POST", "/api/v1/relay/checkin", {
    session_id: state.session_id,
    expected_session: expectedSession(config),
    intent: options.intent,
    claim: options.claim,
    release: options.release,
  });

  if (!result.ok) return null;

  writeSessionState(config.stateDir, {
    ...readSessionState(config.stateDir),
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
  const state = readSessionState(config.stateDir);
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
  const externalId = config.externalId;
  const result = await sendEvents(config, externalId, [
    makeEvent(type, summary, files.length > 0 ? { files } : {}),
  ]);
  if (!result.ok) {
    const status = result.persisted === false ? "not saved" : result.held ? "delivery held" : "spooled for retry";
    process.stderr.write(`poggle: ${status} (${result.error})\n`);
  }
  return 0;
}

async function cmdCheckpoint(config, args) {
  const state = readSessionState(config.stateDir);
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
  if (!config.externalId) return 0;
  const reason = getFlag(args, "--reason") || "completed";

  // Flush anything spooled before we close, so the final moments are not lost.
  const result = await sendEvents(config, config.externalId, []);
  if (!result.ok) {
    process.stderr.write("poggle: delivery pending. Session kept open.\n");
    return 0;
  }

  const state = readSessionState(config.stateDir);
  if (state.session_id) {
    const ended = await apiRequest(config, "PATCH", `/api/v1/relay/sessions/${state.session_id}`, {
      action: "end",
      end_reason: reason,
    });
    if (!ended.ok) {
      process.stderr.write("poggle: session close unconfirmed. Retry end.\n");
      return 0;
    }
  }
  // Another writer may have queued events while the close request was in flight.
  // Keep both the local pointer and the original server binding for reconciliation.
  const after = inspectQueue(config);
  if (after.error || after.hold || after.events.length) {
    if (!after.error && !after.hold) {
      persistCloseConflict(config, state.session_id, after.events);
    }
    process.stderr.write("poggle: queue changed during close. Check the original session before retrying.\n");
    return 0;
  }
  writeSessionState(config.stateDir, {});
  if (activeSession(config.pointer) === config.externalId) {
    fs.rmSync(config.pointer, { force: true });
  }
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

  // A hook without its own identity cannot safely inherit another writer.
  config = bindRelay(config, payload?.session_id ?? payload?.sessionId ?? "");
  const externalId = config.externalId;

  const events = eventsFromClaudeCodeHook(config, hookName, payload);

  // Extra context to hand back to the runtime, if this hook supports it.
  const pendingContext = [];

  const delivery = await sendEvents(config, externalId, events, {
    agent_tool: process.env.POGGLE_AGENT_TOOL || "claude_code",
    agent_model: payload.model || process.env.POGGLE_AGENT_MODEL || undefined,
  });

  if (delivery.persisted === false) {
    process.stderr.write("poggle: relay events could not be saved.\n");
    return 0;
  }
  if (delivery.held) {
    process.stderr.write(`poggle: delivery held (${delivery.error}). Check poggle status.\n`);
    return 0;
  }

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
    if (delivery.ok) await reportCap(config);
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
  const checkinState = readSessionState(config.stateDir);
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
    const state = readSessionState(config.stateDir);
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
  if (hookName === "SessionEnd" && delivery.ok) {
    const state = readSessionState(config.stateDir);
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

// Inspect names and entry types only, within the credential-keyed binding.
// A sibling artifact is an obligation to investigate, not a verified receipt.
// Do not read its events, marker bodies, session ID or another binding.
function otherQueueStatus(dir) {
  if (!dir) return "unknown";
  const root = path.dirname(dir);
  let unknown = false;
  function directory(file) {
    try {
      return fs.lstatSync(file).isDirectory() ? "directory" : "unknown";
    } catch (error) {
      return error.code === "ENOENT" ? "missing" : "unknown";
    }
  }
  function artifacts(entries) {
    for (const entry of entries) {
      const name = entry.name;
      const recognized = name === "spool.jsonl" || name === "hold.json" ||
        uniqueRefusalName.test(name) || journalName.test(name) || dispatchName.test(name) ||
        conflictName.test(name);
      if (recognized && entry.isFile()) return true;
      if (recognized || /^(hold|ack|dispatch|conflict)\./.test(name)) unknown = true;
    }
    return false;
  }
  try {
    // Do not traverse symlinked namespace directories.
    for (const current of [path.dirname(path.dirname(root)), path.dirname(root), root]) {
      const kind = directory(current);
      if (kind !== "directory") return kind === "missing" ? "none" : "unknown";
    }
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.name === path.basename(dir) || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
      const sibling = path.join(root, entry.name);
      if (!entry.isDirectory() || directory(sibling) !== "directory") {
        unknown = true;
        continue;
      }
      // Check intent/journal/refusal/conflict names on both sides of the
      // spool scan. A concurrent rename cannot establish completion.
      if (artifacts(fs.readdirSync(sibling, { withFileTypes: true }))) return "held";
      const queue = spoolQueueDir(sibling);
      const kind = directory(queue);
      if (kind === "unknown") unknown = true;
      if (kind === "directory") {
        for (const row of fs.readdirSync(queue, { withFileTypes: true })) {
          if (!row.name.endsWith(".json")) continue;
          if (row.isFile()) return "held";
          unknown = true;
        }
      }
      if (artifacts(fs.readdirSync(sibling, { withFileTypes: true }))) return "held";
    }
    return unknown ? "unknown" : "none";
  } catch {
    // An incomplete scan cannot establish absence.
    return "unknown";
  }
}

function cmdStatus(config, jsonVersion, bindingError) {
  if (!bindingError && config.externalId) {
    try {
      if (!fs.statSync(config.stateDir).isDirectory()) bindingError = "unreadable";
    } catch (error) {
      bindingError = error.code === "ENOENT" ? "no_session" : "unreadable";
    }
  }
  const snapshot = bindingError || !config.externalId ? { error: bindingError } : inspectQueue(config);
  const pending = snapshot.events?.length ?? null;
  const state = snapshot.session ?? {};
  // A retained exact transport obligation is still unconfirmed, even when
  // the internal automatic retry policy permits bounded replay.
  const reason = snapshot.error || snapshot.hold ||
    (snapshot.retryableTransport?.length ? "evidence_unknown" : undefined) ||
    (!config.externalId ? "no_session" : pending > AUTOMATIC_BATCHES * MAX_EVENT_BATCH
      ? "backlog" : pending ? "pending" : "empty");
  const legacy = hasUnboundQueue(config.cwd);
  // v1's shape is frozen for existing strict consumers. v2 and text use
  // the same metadata-only sibling scan; the active queue remains separate.
  const others = jsonVersion === 1 || bindingError ? "unknown" : otherQueueStatus(config.stateDir);
  if (jsonVersion) {
    // A local observation only. Omit credentials, endpoint, account, project, message bodies and paths.
    process.stdout.write(JSON.stringify({
      schema: "poggle.relay.status.v" + jsonVersion, observed_at: new Date().toISOString(),
      session_id: state.session_id ?? null, state: reason, pending, legacy_held: legacy,
      ...(jsonVersion === 2 ? { other_queues: others } : {}),
    }) + "\n");
    return 0;
  }
  let origin = "(invalid)";
  try { origin = new URL(config.apiUrl).origin; } catch { /* Preserve local diagnostics. */ }
  process.stdout.write(
    [
      `api origin     ${origin}`,
      `token          ${config.token ? "set" : "MISSING"}`,
      `project        ${config.project}`,
      `account_label  ${config.accountLabel || "(unset)"}`,
      `session_id     ${state.session_id || "(unconfirmed)"}`,
      `spooled events ${pending ?? "unknown"}`,
      `local queue    ${reason}`,
      ...(others === "held" ? ["other queues   held (resume the original session)"]
        : others === "unknown" ? ["other queues   unknown"] : []),
      ...(legacy ? ["legacy queue   held (original destination unknown)"] : []),
      ...(reason === "no_session" ? ["Check the original checkout, account and session."]
        : snapshot.error ? ["Preserve this queue. Restore its original files before retrying."] : []),
      ...(reason === "access" && pending === 0
        ? ["The access refusal is unresolved. Independent delivery does not clear it. Check the original session and recover any missing events before retrying."] : []),
      ...(reason === "conflict" && pending === 0
        ? ["The conflict is unresolved. Check the original account and session. Recover any missing events before retrying."] : []),
      ...(reason === "destination" && pending === 0
        ? ["The destination refusal is unresolved. Verify the original destination and recover any missing events before retrying."] : []),
      ...(reason === "evidence_conflict" && pending === 0
        ? ["Zero pending does not resolve this conflict. Unrelated delivery cannot clear it. Preserve both versions and the marker. Stop writers. Verify the original session and evidence before running poggle retry to check saved receipts. Keep unresolved differences for review."] : []),
      ...(reason === "evidence_unknown" && pending === 0
        ? ["An earlier delivery is still unresolved. An empty queue does not confirm it. Recover any missing original events before retrying."] : []),
      ...(snapshot.dispatches?.length ? ["Dispatch outcome uncertain. Stop overlapping writers, preserve the original queue and reconcile saved events before an explicit retry."] : []),
      ...(!snapshot.hold && snapshot.retryableTransport?.length ? [
        "Earlier evidence could not be verified. Original events are still queued; bounded retry may proceed in the original session. Delivery and completion remain unverified.",
      ] : []),
      ...(snapshot.hold && !(pending === 0 && (reason === "destination" || reason === "conflict" || reason === "evidence_conflict")) ? [
        snapshot.hold === "access"
          ? "Delivery held. Earlier success does not clear a newer refusal. Keep edits separate. Verify the original session and restore authorized access to the original destination before running poggle retry. Check status again."
          : evidenceHolds.get(snapshot.hold) ?? "Check access and the original destination before running poggle retry.",
      ] : []),
      `transcript     ${state.transcript_offset ? `${state.transcript_offset} bytes shipped` : "(unconfirmed)"}`,
      "",
    ].join("\n")
  );
  return 0;
}

async function cmdRecovery(loaded, command, args) {
  const options = [...args];
  const index = options.findIndex(arg => arg === "--json" || arg === "--json-v2");
  const jsonVersion = index < 0 ? 0 : options.splice(index, 1)[0] === "--json-v2" ? 2 : 1;
  if (options.length && (options.length !== 2 || options[0] !== "--session" ||
      !options[1] || options[1].startsWith("--"))) {
    process.stderr.write("poggle: Invalid recovery options. Use [--session <external-id>] [--json | --json-v2].\n");
    return 0;
  }
  let config;
  try {
    config = bindRelay(loaded, options[1], false, false);
  } catch (error) {
    if (options.length) {
      process.stderr.write("poggle: Invalid recovery options. Check the original session ID.\n");
      return 0;
    }
    return cmdStatus(loaded, jsonVersion, error instanceof DamagedQueue ? "damaged" : "unreadable");
  }
  if (command === "retry" && config.externalId) {
    const result = await sendEvents(config, config.externalId, [], {}, true);
    if (!result.ok) process.stderr.write(`poggle: retry incomplete (${result.error}).\n`);
  }
  return cmdStatus(config, jsonVersion);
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
  poggle status [--session <id>] [--json | --json-v2]  inspect a local queue
  poggle retry [--session <id>] [--json | --json-v2]   retry without adding an event
  poggle hook <HookEventName>        internal: called by agent hooks
`;

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const loaded = loadConfig(process.cwd());
  if (command === "status" || command === "retry") return cmdRecovery(loaded, command, args);
  const config = command === "hook" || command === "init"
    ? loaded
    : bindRelay(loaded, undefined, command === "log");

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
