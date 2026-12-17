import { withRelayReceipt } from "@/server/services/relay_receipt";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 25_000 });
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "poggle-owner-"));
  const calls: Array<{ owner: string; keys: string[]; labels: string[]; }> = [];
  const closed: string[] = [];
  const effects = new Set<string>();
  const owners = new Map<string, string>();
  let offline = true;
  let stale = false;
  let lastReply = "";
  let lost: 'before' | 'after' | undefined;
  let pause: (() => void) | undefined;
  let notify: () => void;
  const started = new Promise<void>((resolve) => { notify = resolve; });
  const receiver = async () => {
    const server = createServer(async (req, res) => {
      if (req.method === "PATCH") closed.push(req.url!);
      if (req.url !== "/api/v1/relay/events") return res.end("{}");
      let raw = "";
      for await (const part of req) raw += part;
      const { session, session_id, events } = JSON.parse(raw);
      const owner = session?.external_id ?? owners.get(session_id);
      const keys = events.map((e: { client_event_id: string; }) => e.client_event_id);
      const labels = events.map((e: { summary: string; }) => e.summary);
      calls.push({ owner, keys, labels });
      if (labels[0]?.startsWith("deny ") && (calls.length === 2 || (labels[0] === "deny 403 first" && calls.length === 1))) {
        res.writeHead(Number(labels[0].split(" ")[1]));
        res.end("{}");
        return;
      }
      if (labels.includes("remote rejection") && calls.length === 2) {
        res.writeHead(409);
        res.end(JSON.stringify({ error_code: "evidence_conflict" }));
        return;
      }
      if (offline) { res.writeHead(503); res.end("{}"); return; }
      if (labels.includes("delay") && calls.length === 1) {
        await new Promise<void>((done) => { pause = done; notify(); });
      }
      const id = session_id ?? "server-" + owner;
      owners.set(id, owner);
      const before = effects.size;
      const lose = lost; lost = undefined;
      if (lose === "before") { res.destroy(); return; }
      for (const key of keys) effects.add(owner + ":" + key);
      if (lose === "after") { res.destroy(); return; }
      const accepted = effects.size - before;
      res.statusCode = 202;
      const reply = JSON.stringify({ data: withRelayReceipt(JSON.parse(raw), { session_id: id, accepted, duplicates: keys.length - accepted, last_sequence: effects.size }) });
      res.end(stale ? lastReply : reply);
      stale = false;
      lastReply = reply;
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(() => { server.closeAllConnections(); server.close(); });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("missing fixture port");
    return "http://127.0.0.1:" + addr.port;
  };
  const url = await receiver();
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  async function invoke(args: string[], opts: Record<string, string> = {}, input = {}, stdoutOnly = false, expectKill = false) {
    const child = spawn(process.execPath, [join(process.cwd(), "cli/poggle.mjs"), ...args], {
      cwd: dir, timeout: 7500, env: {
        NODE_ENV: "test", PATH: process.env.PATH, HOME: dir, POGGLE_API_URL: url,
        POGGLE_TOKEN: "private-fixture-key", POGGLE_PROJECT: "project", POGGLE_ACCOUNT: "alpha", ...opts
      },
    });
    let output = "";
    let diagnostic = "";
    child.stdout.on("data", b => { output += b; });
    child.stderr.on("data", b => { diagnostic += b; });
    child.stdin.end(JSON.stringify(input));
    const [code, signal] = await once(child, "close");
    if (expectKill) expect(signal).toBe("SIGKILL");
    else expect(code).toBe(0);
    return stdoutOnly ? output : output + diagnostic;
  }
  return {
    dir, calls, effects, closed, receiver, started, release: () => pause?.(), connect: () => { offline = false; },
    disconnect: () => { offline = true; },
    end: (session_id: string) => invoke(["hook", "SessionEnd"], {}, { session_id }),
    close: () => invoke(["end"]),
    status: (...args: string[]) => invoke(["status", ...args]),
    report: async (args: string[] = [], opts: Record<string, string> = {}) => JSON.parse(await invoke(["status", "--json-v2", ...args], opts)),
    interruptRetry: (hook: string, side: string) => invoke(["retry"], { NODE_OPTIONS: `--require="${hook}"`, CUT: side }, {}, false, true),
    retryWith: async (opts: Record<string, string>) => JSON.parse(await invoke(["retry", "--json-v2"], opts, {}, true)),
    retry: async (...args: string[]) => JSON.parse(await invoke(["retry", "--json-v2", ...args], {}, {}, true)),
    replayPrevious: () => { stale = true; },
    lose: (mode: "before" | "after") => { lost = mode; },
    log: (label: string, opts?: Record<string, string>) => invoke(["log", "test_run", label], opts),
    hook: (session_id: string, prompt: string) => invoke(["hook", "UserPromptSubmit"], {}, { session_id, prompt }),
  };
}

it("does not put an interrupted hook into the next session", async () => {
  const f = await fixture();
  await f.hook("one", "retained");
  f.connect();
  await f.hook("two", "separate");
  expect(await f.status()).toContain("other queues   held");
  await f.hook("one", "retry");
  expect(await f.status()).not.toContain("other queues   held");
  expect(f.calls.map(c => [c.owner, c.labels])).toEqual([
    ["one", ["retained"]], ["two", ["separate"]], ["one", ["retained", "retry"]],
  ]);
  expect(f.calls[2].keys[0]).toBe(f.calls[0].keys[0]);
  expect(f.effects.size).toBe(3);
});

it("keeps a delayed response from replacing the active writer", async () => {
  const f = await fixture();
  f.connect();
  const first = f.hook("one", "delay");
  await f.started;
  try { await f.hook("two", "separate"); }
  finally { f.release(); }
  await first;
  await f.log("followup");
  expect(f.calls.map(c => [c.owner, c.labels])).toEqual([
    ["one", ["delay"]], ["two", ["separate"]], ["two", ["followup"]],
  ]);
  expect(f.effects.size).toBe(3);
});

it.each(["POGGLE_TOKEN", "POGGLE_PROJECT", "POGGLE_ACCOUNT", "POGGLE_API_URL"])(
  "holds a pending event through a change to %s", async (key) => {
    const f = await fixture();
    await f.log("retained");
    f.connect();
    const changed = { [key]: key === "POGGLE_API_URL" ? await f.receiver() : "other" };
    await f.log("separate", changed);
    expect(await f.report([], changed)).toMatchObject({ state: "empty", pending: 0, other_queues: "none" });
    await f.log("retry");
    expect(f.calls.map(c => c.labels)).toEqual([["retained"], ["separate"], ["retained", "retry"]]);
    expect(f.calls[0].owner).toBe(f.calls[2].owner);
    expect(f.calls[0].keys[0]).toBe(f.calls[2].keys[0]);
    expect(f.effects.size).toBe(3);
    const root = join(f.dir, ".poggle");
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (file.isFile()) expect(readFileSync(join(file.parentPath, file.name), "utf8")).not.toContain("private-fixture-key");
    }
  }
);

it("retains unbound legacy files without forwarding them or exposing their content", async () => {
  const f = await fixture();
  const root = join(f.dir, ".poggle");
  mkdirSync(join(root, "spool"), { recursive: true });
  const row = JSON.stringify({ summary: "unbound", client_event_id: "old" });
  for (const file of ["spool.jsonl", "spool/old.json"]) writeFileSync(join(root, file), row);
  writeFileSync(join(root, "session.json"), JSON.stringify({ session_id: "old", external_id: "unknown" }));
  f.connect();
  await f.log("new");
  expect(f.calls[0].labels).toEqual(["new"]);
  expect(f.calls[0].owner).toMatch(/^cli-/);
  const status = await f.status();
  expect(status).toContain("legacy queue   held");
  expect(status).not.toMatch(/fixture-key|unbound/);
  for (const file of ["spool.jsonl", "spool/old.json"]) expect(readFileSync(join(root, file), "utf8")).toBe(row);
});

it("keeps simultaneous first logs in a single session with one effect per event", async () => {
  const f = await fixture();
  f.connect();
  await Promise.all(["first", "second", "third"].map(label => f.log(label)));
  expect(new Set(f.calls.map(c => c.owner)).size).toBe(1);
  expect(f.effects.size).toBe(3);
  expect(await f.status()).toContain("spooled events 0");
});

it("retains the previous destination after malformed session input", async () => {
  const f = await fixture();
  await f.hook("one", "retained");
  f.connect();
  for (const invalid of ["", " ", "two "]) {
    expect(await f.hook(invalid, "unsafe")).toContain("Invalid relay identity");
  }
  await f.log("retry");
  expect(f.calls.map(c => [c.owner, c.labels])).toEqual([
    ["one", ["retained"]], ["one", ["retained", "retry"]],
  ]);
});

it("defers closing a session if the final batch failed", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "ready");
  f.disconnect();
  await f.end("one");
  expect(f.closed).toHaveLength(0);
  expect(await f.status()).toContain("spooled events 1");
  f.connect();
  await f.hook("one", "retry");
  expect(f.calls[2].keys).toContain(f.calls[1].keys[0]);
});

it.each(["before", "after"] as const)("shows a zero-row sibling transport hold after lost response %s commit", async (mode) => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  f.lose(mode);
  await f.log("original");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const spool = entries.find(e => e.isFile() && e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const row = join(spool.parentPath, spool.name);
  const parked = join(f.dir, "parked.fixture");
  renameSync(row, parked);
  const marker = entries.find(e => e.isFile() && /^hold\..*\.json$/.test(e.name))!;
  const markerPath = join(marker.parentPath, marker.name);
  const original = readFileSync(markerPath, "utf8");
  const originalKeys = f.calls.at(-1)!.keys;
  await f.hook("two", "separate");
  const active = await f.report();
  expect(active).toMatchObject({ schema: "poggle.relay.status.v2", session_id: "server-two", state: "empty", pending: 0, other_queues: "held" });
  expect(JSON.stringify(active)).not.toMatch(/server-one|private-fixture-key|parked|original|alpha|127\.0\.0\.1/);
  expect(await f.status()).toContain("other queues   held");
  const reportV1 = JSON.parse(await f.status("--json"));
  expect(Object.keys(reportV1).sort()).toEqual(["schema", "observed_at", "session_id", "state", "pending", "legacy_held"].sort());
  expect(reportV1.schema).toBe("poggle.relay.status.v1");
  expect(await f.report(["--session","one"])).toMatchObject({ state: "evidence_unknown", pending: 0, session_id: "server-one", other_queues: "none" });
  for (const key of ["POGGLE_TOKEN", "POGGLE_PROJECT", "POGGLE_ACCOUNT", "POGGLE_API_URL"]) {
    const other = await f.report([], { [key]: key === "POGGLE_API_URL" ? await f.receiver() : "other" });
    expect(other).toMatchObject({ state: "no_session", pending: null, other_queues: "none" });
  }
  expect(f.calls).toHaveLength(3);
  expect(readFileSync(markerPath, "utf8")).toBe(original);
  expect((await f.retry()).other_queues).toBe("held");
  expect(f.calls).toHaveLength(3);
  renameSync(parked, row);
  expect(await f.retry("--session","one")).toMatchObject({state:"empty", pending:0, other_queues:"none"});
  expect(f.calls).toHaveLength(4);
  expect(f.calls.at(-1)!.keys).toEqual(originalKeys);
  expect(f.effects.size).toBe(3);
  expect(await f.report()).toMatchObject({ session_id:"server-two", state:"empty", other_queues:"none" });
});

it("checks artifact names without following sibling paths or treating malformed names as empty", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "original");
  await f.hook("two", "current");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const first = entries.find(e => e.isFile() && e.name === "session.json" &&
    JSON.parse(readFileSync(join(e.parentPath, e.name), "utf8")).external_id === "one")!.parentPath;
  const v1 = JSON.parse(await f.status("--json"));
  expect(v1.state).toBe("empty");
  expect(await f.report()).toMatchObject({state:"empty",other_queues:"none"});
  const marker = join(first,"hold.11111111-1111-1111-1111-111111111111.json");
  writeFileSync(marker, "malformed secret fixture");
  const held = await f.report();
  expect(held.other_queues).toBe("held");
  expect(JSON.stringify(held)).not.toContain("malformed secret fixture");
  expect(await f.report(["--session","one"])).toMatchObject({state:"damaged",pending:null});
  rmSync(marker);
  writeFileSync(join(first,"hold.invalid.json"), "unread malformed");
  expect(await f.report()).toMatchObject({state:"empty",other_queues:"unknown"});
  rmSync(join(first,"hold.invalid.json"));
  symlinkSync(join(f.dir,"nonexistent"),marker);
  expect(await f.report()).toMatchObject({state:"empty",other_queues:"unknown"});
  rmSync(marker);
  const conflict = join(first,"conflict.11111111-1111-1111-1111-111111111111");
  writeFileSync(conflict,"");
  expect((await f.report()).other_queues).toBe("held");
  rmSync(conflict);
  writeFileSync(join(first,"hold.json"),"{}");
  expect((await f.report()).other_queues).toBe("held");
  rmSync(join(first,"hold.json"));
  for (const name of ["dispatch.123.11111111-1111-1111-1111-111111111111",
    "ack.11111111-1111-1111-1111-111111111111.spool.jsonl"]) {
    writeFileSync(join(first,name),"fixture body must not be read");
    expect((await f.report()).other_queues).toBe("held");
    rmSync(join(first,name));
  }
  expect(await f.status("--json","--json-v2")).toContain("Invalid recovery options");
  const root = join(first,"..");
  const foreign = join(f.dir,"foreign");
  mkdirSync(foreign);
  writeFileSync(join(foreign,"hold.json"),"{}");
  symlinkSync(foreign,join(root,"a".repeat(64)));
  expect((await f.report()).other_queues).toBe("unknown");
  rmSync(join(root,"a".repeat(64)));
  expect((await f.report()).other_queues).toBe("none");
  expect(f.calls).toHaveLength(2);
});

it.each(["before", "after"] as const)("holds a renamed active refusal after lost response %s commit until exact recovery", async (mode) => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  f.lose(mode);
  await f.log("original");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const spool = entries.find(e => e.isFile() && e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const row = join(spool.parentPath, spool.name);
  const parked = join(f.dir, "parked.fixture");
  const marker = entries.find(e => e.isFile() && /^hold\..*\.json$/.test(e.name))!;
  const original = join(marker.parentPath, marker.name);
  const damaged = join(marker.parentPath, "hold.damaged.fixture.json");
  const raw = readFileSync(original);
  const ids = f.calls.at(-1)!.keys;
  renameSync(row, parked);
  renameSync(original, damaged);
  const report = await f.report();
  expect(report).toMatchObject({ state: "damaged", pending: null, session_id: null, other_queues: "none" });
  const legacy = JSON.parse(await f.status("--json"));
  expect(legacy).toMatchObject({ state: "damaged", pending: null, session_id: null });
  expect(Object.keys(legacy).sort()).toEqual(["schema", "observed_at", "session_id", "state", "pending", "legacy_held"].sort());
  expect(JSON.stringify(report)).not.toMatch(/server-one|damaged\.fixture|private-fixture-key|original/);
  expect(await f.retry()).toMatchObject({ state: "damaged", pending: null, session_id: null });
  expect(await f.close()).toContain("Session kept open");
  expect(f.closed).toHaveLength(0);
  expect(f.calls).toHaveLength(2);
  expect(readFileSync(damaged)).toEqual(raw);
  expect((await f.report([], { POGGLE_TOKEN: "foreign" })).state).toBe("no_session");
  await f.hook("two", "separate");
  expect(await f.report()).toMatchObject({ state: "empty", other_queues: "unknown", session_id: "server-two" });
  renameSync(damaged, original);
  expect(await f.report(["--session", "one"])).toMatchObject({ state: "evidence_unknown", pending: 0 });
  renameSync(parked, row);
  expect(await f.retry("--session", "one")).toMatchObject({ state: "empty", pending: 0, other_queues: "none" });
  expect(f.calls.at(-1)!.keys).toEqual(ids);
  expect(f.effects.size).toBe(3);
  expect(f.calls).toHaveLength(4);
});

it("only recognizes a published temporary hardlink as redundant, not an orphan, copy or symlink", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  f.lose("after");
  await f.log("original");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const marker = entries.find(e => e.isFile() && /^hold\..*\.json$/.test(e.name))!;
  const original = join(marker.parentPath, marker.name);
  const temp = original + ".11111111-1111-4111-8111-111111111111.tmp";
  const raw = readFileSync(original);
  linkSync(original, temp);
  expect(await f.report()).toMatchObject({ state: "evidence_unknown", pending: 1 });
  rmSync(temp); // Simulate cooperating writer finishing its normal cleanup.
  writeFileSync(temp, raw);
  expect(await f.report()).toMatchObject({ state: "damaged", pending: null });
  expect(readFileSync(temp)).toEqual(raw);
  rmSync(temp); // Fixture teardown of artificial nonidentical copy.
  symlinkSync(original, temp);
  expect(await f.report()).toMatchObject({ state: "damaged", pending: null });
  rmSync(temp);
  renameSync(original, temp);
  expect(await f.report()).toMatchObject({ state: "damaged", pending: null });
  expect(await f.retry()).toMatchObject({ state: "damaged" });
  expect(f.calls).toHaveLength(2);
  expect(readFileSync(temp)).toEqual(raw);
  renameSync(temp, original);
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.effects.size).toBe(2);
  expect(f.calls).toHaveLength(3);
});

it.each(["before", "after"] as const)("blocks a damaged dispatch name after loss %s commit and preserves exact retry", async mode => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const fault = join(f.dir, "full.cjs");
  writeFileSync(fault, `
    const fs = require("node:fs"), write = fs.writeFileSync;
    fs.writeFileSync = function(file, ...args) {
      if (require("node:path").basename(file).startsWith("hold.")) {
        throw Object.assign(Error("fixture full"), { code: "ENOSPC" });
      }
      return write(file, ...args);
    };
  `);
  f.lose(mode);
  await f.log("original", { NODE_OPTIONS: "--require=" + fault });
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const intent = entries.find(e => e.name.startsWith("dispatch."))!;
  const marker = join(intent.parentPath, intent.name);
  const raw = readFileSync(marker);
  const ids = f.calls[1].keys;
  const broken = join(intent.parentPath, "dispatch.damaged.fixture");
  renameSync(marker, broken);
  expect(await f.report()).toMatchObject({ state: "damaged", pending: null, session_id: null });
  expect(await f.retry()).toMatchObject({ state: "damaged", pending: null });
  expect(await f.close()).toContain("Session kept open");
  expect(f.closed).toHaveLength(0);
  expect(f.calls).toHaveLength(2);
  expect(readFileSync(broken)).toEqual(raw);
  expect((await f.report([], { POGGLE_TOKEN: "foreign" })).state).toBe("no_session");
  await f.hook("two", "independent");
  // The original row alone is enough to establish a held sibling.
  expect(await f.report()).toMatchObject({ state: "empty", other_queues: "held" });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const queued = join(row.parentPath, row.name);
  const parked = join(f.dir, "parked.fixture");
  renameSync(queued, parked);
  expect(await f.report()).toMatchObject({ state: "empty", other_queues: "unknown" });
  renameSync(parked, queued);
  renameSync(broken, marker);
  expect(await f.retry("--session", "one")).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls[3]).toMatchObject({ owner: "one", keys: ids });
  expect(f.effects.size).toBe(3);
  expect(f.calls).toHaveLength(4);
});

it("distinguishes dispatch damage from receipt staging without opening unexpected links", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const dir = entries.find(e => e.name === "spool")!.parentPath;
  const uuid = "11111111-1111-4111-8111-111111111111";
  const temp = join(dir, "receipt." + uuid + ".tmp");
  writeFileSync(temp, "private fixture");
  expect((await f.report()).state).toBe("empty");
  for (const suffix of ["", "0." + uuid, "2147483648." + uuid, "7." + "a".repeat(36), "1." + uuid + ".tmp"]) {
    const file = join(dir, "dispatch." + suffix);
    writeFileSync(file, "private fixture");
    expect(JSON.parse(await f.status("--json"))).toMatchObject({ state: "damaged", pending: null });
    rmSync(file);
  }
  const link = join(dir, "dispatch.1." + uuid);
  symlinkSync(temp, link);
  expect(await f.retry()).toMatchObject({ state: "damaged", pending: null });
  expect(readFileSync(temp, "utf8")).toBe("private fixture");
  expect(f.calls).toHaveLength(1);
});

it("holds damaged acknowledgement journals until the exact original is restored", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const dir = entries.find(e => e.name === "spool")!.parentPath;
  const damaged = join(dir, "ack.damaged.fixture");
  const row = JSON.stringify({ client_event_id: "original", event_type: "note",
    summary: "private evidence", occurred_at: "2026-01-01T00:00:00Z" });
  writeFileSync(damaged, row);
  expect(await f.report()).toMatchObject({ state: "damaged", pending: null, session_id: null });
  expect((await f.report([], { POGGLE_TOKEN: "foreign" })).state).toBe("no_session");
  expect(await f.close()).toContain("Session kept open");
  expect(f.closed).toHaveLength(0);
  await f.log("later");
  expect(await f.retry()).toMatchObject({ state: "damaged", pending: null });
  expect(f.calls).toHaveLength(1);
  expect(readFileSync(damaged, "utf8")).toBe(row);
  renameSync(damaged, join(dir, "ack.11111111-1111-4111-8111-111111111111.spool.jsonl"));
  expect(await f.report()).toMatchObject({ state: "evidence_unknown", pending: 2 });
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls[1]).toMatchObject({ owner: "one", labels: ["private evidence", "later"] });
  expect(f.calls[1].keys[0]).toBe("original");
  await f.retry();
  expect(f.calls).toHaveLength(2);
  expect(f.effects.size).toBe(3);
});

it("refuses unexpected acknowledgement files and waits for legacy staging to finish", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const dir = entries.find(e => e.name === "spool")!.parentPath;
  const uuid = "11111111-1111-4111-8111-111111111111";
  const row = JSON.stringify({ client_event_id: "retained", event_type: "note",
    summary: "private evidence", occurred_at: "2026-01-01T00:00:00Z" });
  for (const suffix of ["", "a".repeat(36) + ".spool.jsonl", uuid + ".invalid", uuid + ".spool.jsonl.tmp"]) {
    const file = join(dir, "ack." + suffix);
    writeFileSync(file, row);
    expect(JSON.parse(await f.status("--json"))).toMatchObject({ state: "damaged", pending: null });
    rmSync(file);
  }
  const journal = join(dir, "ack." + uuid + ".spool.jsonl");
  const outside = join(f.dir, "outside.fixture");
  writeFileSync(outside, row);
  symlinkSync(outside, journal);
  expect(await f.retry()).toMatchObject({ state: "damaged", pending: null });
  rmSync(journal);
  writeFileSync(journal, row);
  writeFileSync(journal + ".tmp", "partial");
  expect(await f.retry()).toMatchObject({ state: "unreadable", pending: null });
  expect(f.calls).toHaveLength(1);
  expect(readFileSync(outside, "utf8")).toBe(row);
  rmSync(journal + ".tmp");
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls[1].keys).toEqual(["retained"]);
});

it("holds a damaged conflict marker through retry, append and session close", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const dir = entries.find(e => e.name === "spool")!.parentPath;
  const marker = join(dir, "conflict.11111111-1111-4111-8111-111111111111");
  const damaged = join(dir, "conflict.damaged.fixture");
  writeFileSync(damaged, "");
  expect(await f.report()).toMatchObject({ state: "damaged", pending: null, session_id: null });
  expect((await f.report([], { POGGLE_TOKEN: "foreign" })).state).toBe("no_session");
  expect(await f.close()).toContain("Session kept open");
  expect(f.closed).toHaveLength(0);
  renameSync(damaged, marker);
  expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 0 });
  renameSync(marker, damaged);
  await f.log("later");
  expect(await f.retry()).toMatchObject({ state: "damaged", pending: null });
  expect(f.calls).toHaveLength(1);
  expect(readFileSync(damaged, "utf8")).toBe("");
  await f.hook("two", "independent");
  expect(f.calls[1]).toMatchObject({ owner: "two", labels: ["independent"] });
  expect(await f.report(["--session", "one"])).toMatchObject({ state: "damaged", pending: null });
});

it("rejects malformed, linked and nonempty conflict markers without consuming them", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const dir = entries.find(e => e.name === "spool")!.parentPath;
  const uuid = "11111111-1111-4111-8111-111111111111";
  for (const suffix of ["", "a".repeat(36), uuid + ".tmp", uuid]) {
    const file = join(dir, "conflict." + suffix);
    const body = suffix === uuid ? "private evidence" : "";
    writeFileSync(file, body);
    expect(JSON.parse(await f.status("--json"))).toMatchObject({ state: "damaged", pending: null });
    expect(readFileSync(file, "utf8")).toBe(body);
    rmSync(file);
  }
  const outside = join(f.dir, "outside.fixture");
  const link = join(dir, "conflict." + uuid);
  writeFileSync(outside, "");
  symlinkSync(outside, link);
  await f.log("later");
  expect(await f.retry()).toMatchObject({ state: "damaged", pending: null });
  expect(f.calls).toHaveLength(1);
  expect(readFileSync(link, "utf8")).toBe("");
  rmSync(link);
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls[1].labels).toEqual(["later"]);
});

it("keeps an unbound legacy conflict held when unrelated work is queued", async () => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const dir = entries.find(e => e.name === "spool")!.parentPath;
  const marker = join(dir, "conflict.11111111-1111-4111-8111-111111111111");
  writeFileSync(marker, "");
  await f.log("unrelated");
  expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
  expect(await f.close()).toContain("Session kept open");
  expect(f.closed).toHaveLength(0);
  expect(f.calls).toHaveLength(1);
  expect(readFileSync(marker, "utf8")).toBe("");
  expect((await f.report([], { POGGLE_TOKEN: "foreign" })).state).toBe("no_session");
  await f.hook("two", "independent");
  expect(f.calls[1]).toMatchObject({ owner: "two", labels: ["independent"] });
});

it("blocks a live edit before sending and leaves the writer in control", async () => {
  const f = await fixture();
  f.connect();
  const first = f.hook("one", "delay");
  await f.started;
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const file = join(row.parentPath, row.name);
  const original = readFileSync(file, "utf8");
  const corrected = JSON.stringify({ ...JSON.parse(original), summary: "replacement" });
  const intent = entries.find(e => e.name.startsWith("dispatch."))!;
  const marker = join(intent.parentPath, intent.name);
  const before = readFileSync(marker);
  try {
    writeFileSync(file, corrected);
    expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
    expect(f.calls).toHaveLength(1);
    expect(readFileSync(marker)).toEqual(before);
    expect(readFileSync(file, "utf8")).toBe(corrected);
    renameSync(file, join(f.dir, "review.fixture"));
    writeFileSync(file, original);
  } finally {
    f.release();
    await first;
  }
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.effects.size).toBe(1);
  expect(readFileSync(join(f.dir, "review.fixture"), "utf8")).toBe(corrected);
});

it("requires the original event, not a correction with the same ID or a later note", async () => {
  const f = await fixture();
  f.connect();
  const first = f.hook("one", "delay");
  await f.started;
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const file = join(row.parentPath, row.name);
  const original = readFileSync(file, "utf8");
  const corrected = JSON.stringify({ ...JSON.parse(original), summary: "replacement" });
  try { writeFileSync(file, corrected); } finally { f.release(); }
  await first;
  expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
  const parked = join(f.dir, "review.fixture");
  renameSync(file, parked);
  await f.log("later");
  expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
  expect(f.calls).toHaveLength(1);
  writeFileSync(file, original);
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls[1].keys).toContain(f.calls[0].keys[0]);
  expect(f.calls[1].labels).toEqual(expect.arrayContaining(["delay", "later"]));
  expect(readFileSync(parked, "utf8")).toBe(corrected);
  await f.retry();
  expect(f.effects.size).toBe(2);
  expect(f.calls).toHaveLength(2);
});

it.each([
  { later: false, removed: false }, { later: true, removed: false },
  { later: false, removed: true }, { later: true, removed: true },
])("finishes interrupted conflict cleanup with later=$later removed=$removed", async ({ later, removed }) => {
  const f = await fixture();
  f.connect();
  const first = f.hook("one", "delay");
  await f.started;
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const file = join(row.parentPath, row.name);
  const original = readFileSync(file, "utf8");
  const corrected = JSON.stringify({ ...JSON.parse(original), summary: "replacement" });
  try { writeFileSync(file, corrected); } finally { f.release(); }
  await first;
  const parked = join(f.dir, "review.fixture");
  renameSync(file, parked);
  writeFileSync(file, original);
  const fault = join(f.dir, "interrupt.cjs");
  writeFileSync(fault, `
    const fs = require("node:fs"), rm = fs.rmSync;
    fs.rmSync = function(file, ...args) {
      if (require("node:path").basename(file).startsWith("conflict.")) {
        if (${removed}) rm(file, ...args);
        throw new Error("interrupted");
      }
      return rm(file, ...args);
    };
  `);
  const held = removed ? "evidence_unknown" : "evidence_conflict";
  expect(await f.retryWith({ NODE_OPTIONS: "--require=" + fault })).toMatchObject({ state: held, pending: 0 });
  expect(await f.report()).toMatchObject({ state: held, pending: 0 });
  if (later) {
    await f.log("later");
    expect(await f.report()).toMatchObject({ state: held, pending: 1 });
  }
  if (later || removed) {
    writeFileSync(file, corrected);
    expect(await f.report()).toMatchObject({ state: "evidence_conflict", pending: later ? 2 : 1 });
    expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: later ? 2 : 1 });
    expect(readFileSync(file, "utf8")).toBe(corrected);
    expect(f.calls).toHaveLength(2);
    renameSync(file, join(f.dir, "second-review.fixture"));
  }
  if (removed && !later) writeFileSync(file, original);
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(readFileSync(parked, "utf8")).toBe(corrected);
  if (later) expect(f.calls[2].labels).toEqual(["later"]);
  expect(f.effects.size).toBe(later ? 2 : 1);
  expect(f.calls).toHaveLength(later || removed ? 3 : 2);
});

it.each(["exact", "independent"])("protects an ordinary accepted note before retirement and allows %s retry", async mode => {
  const f = await fixture();
  f.connect();
  await f.log("seed");
  const fault = join(f.dir, "interrupt.cjs");
  writeFileSync(fault, `
    const fs = require("node:fs"), path = require("node:path");
    const rename = fs.renameSync, rm = fs.rmSync;
    fs.renameSync = function(from, to) {
      if (path.basename(to).startsWith("ack.") && path.basename(path.dirname(from)) === "spool") {
        fs.copyFileSync(from, "original.fixture");
        fs.writeFileSync("row.fixture", from);
      }
      return rename(from, to);
    };
    fs.rmSync = function(file, ...args) {
      if (path.basename(file).startsWith("dispatch.")) process.exit(0);
      return rm(file, ...args);
    };
  `);
  await f.log("ordinary", { NODE_OPTIONS: "--require=" + fault });
  expect(await f.report()).toMatchObject({ state: "evidence_unknown", pending: 0 });
  const file = readFileSync(join(f.dir, "row.fixture"), "utf8");
  const original = readFileSync(join(f.dir, "original.fixture"), "utf8");
  const changed = JSON.stringify({ ...JSON.parse(original), summary: "edited" });
  writeFileSync(file, changed);
  expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
  expect(f.calls).toHaveLength(2);
  expect(readFileSync(file, "utf8")).toBe(changed);
  const parked = join(f.dir, "review.fixture");
  renameSync(file, parked);
  if (mode === "exact") writeFileSync(file, original);
  else await f.log("independent");
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  await f.retry();
  expect(f.calls).toHaveLength(3);
  expect(f.calls[2].labels).toEqual([mode === "exact" ? "ordinary" : "independent"]);
  expect(f.effects.size).toBe(mode === "exact" ? 2 : 3);
  expect(readFileSync(parked, "utf8")).toBe(changed);
});

it.each(["before", "after"] as const)("holds a pending edit after loss %s commit until exact replay", async mode => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  const fault = join(f.dir, "full.cjs");
  writeFileSync(fault, `
    const fs = require("node:fs"), write = fs.writeFileSync;
    fs.writeFileSync = function(file, ...args) {
      if (require("node:path").basename(file).startsWith("hold.")) {
        throw Object.assign(Error("fixture full"), { code: "ENOSPC" });
      }
      return write(file, ...args);
    };
  `);
  f.lose(mode);
  await f.log("original", { NODE_OPTIONS: "--require=" + fault });
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const intent = entries.find(e => e.name.startsWith("dispatch."))!;
  const marker = join(intent.parentPath, intent.name);
  const raw = readFileSync(marker);
  const ids = f.calls[1].keys;
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const file = join(row.parentPath, row.name);
  const original = readFileSync(file, "utf8");
  const changed = JSON.stringify({ ...JSON.parse(original), summary: "correction" });
  writeFileSync(file, changed);
  expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
  expect(f.calls).toHaveLength(2);
  expect(readFileSync(file, "utf8")).toBe(changed);
  expect(readFileSync(marker)).toEqual(raw);
  const parked = join(f.dir, "correction.fixture");
  renameSync(file, parked);
  await f.log("independent");
  expect(await f.retry()).toMatchObject({ state: "evidence_unknown", pending: 0 });
  expect(f.calls[2].labels).toEqual(["independent"]);
  expect(readFileSync(marker)).toEqual(raw);
  writeFileSync(file, original);
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls[3].keys).toEqual(ids);
  expect(f.calls[3].labels).toEqual(["original"]);
  await f.retry();
  expect(f.calls).toHaveLength(4);
  expect(f.effects.size).toBe(3);
  expect(readFileSync(parked, "utf8")).toBe(changed);
});

it.each([
  { mode: "before", stale: false }, { mode: "after", stale: false },
  { mode: "before", stale: true }, { mode: "after", stale: true },
] as const)("protects an edit after transport loss $mode commit with stale=$stale", async ({ mode, stale }) => {
  const f = await fixture();
  f.connect();
  await f.hook("one", "seed");
  f.lose(mode);
  await f.log("original");
  if (stale) {
    f.replayPrevious();
    expect(await f.retry()).toMatchObject({ state: "evidence_unknown", pending: 1 });
    expect(f.calls[2].keys).toEqual(f.calls[1].keys);
  }
  const attempted = stale ? 3 : 2;
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const file = join(row.parentPath, row.name);
  const original = readFileSync(file, "utf8");
  const correction = JSON.stringify({ ...JSON.parse(original), summary: "private correction" });
  const hold = entries.find(e => e.name.startsWith("hold."))!;
  const marker = join(hold.parentPath, hold.name);
  const before = readFileSync(marker, "utf8");
  writeFileSync(file, correction);
  expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
  expect(await f.report()).toMatchObject({ state: "evidence_conflict", pending: 1 });
  expect(readFileSync(file, "utf8")).toBe(correction);
  expect(readFileSync(marker, "utf8")).toBe(before);
  expect(before).not.toContain(JSON.parse(original).client_event_id);
  expect(f.calls).toHaveLength(attempted);
  const parked = join(f.dir, "review.fixture");
  renameSync(file, parked);
  await f.log("independent");
  expect(await f.retry()).toMatchObject({ state: "evidence_unknown", pending: 0 });
  expect(f.calls.at(-1)!.labels).toEqual(["independent"]);
  writeFileSync(file, original);
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls.at(-1)!.keys).toEqual(f.calls[1].keys);
  await f.retry();
  expect(f.calls).toHaveLength(attempted + 2);
  expect(f.effects.size).toBe(3);
  expect(readFileSync(parked, "utf8")).toBe(correction);
});

it.each(["bound", "legacy", "altered"] as const)(
  "retains a %s remote evidence conflict after unrelated delivery", async variant => {
    const f = await fixture();
    f.connect();
    await f.hook("one", "seed");
    await f.log("remote rejection");
    expect(await f.report()).toMatchObject({ state: "evidence_conflict", pending: 1 });
    const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
    const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
    const file = join(row.parentPath, row.name);
    const held = entries.find(e => e.name.startsWith("hold."))!;
    const marker = join(held.parentPath, held.name);
    const raw = readFileSync(file, "utf8");
    if (variant === "legacy") writeFileSync(marker, JSON.stringify({ reason: "evidence_conflict" }));
    const saved = readFileSync(marker, "utf8");
    expect(saved).not.toContain(JSON.parse(raw).client_event_id);
    expect(saved).not.toContain("remote rejection");
    const parked = join(f.dir, "review.fixture");
    renameSync(file, parked);
    await f.log("independent");
    expect(f.calls).toHaveLength(2);
    expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 0 });
    expect(f.calls.at(-1)?.labels).toEqual(["independent"]);
    await f.close();
    expect(f.closed).toEqual([]);
    expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 0 });
    expect(f.calls).toHaveLength(3);
    expect(readFileSync(marker, "utf8")).toBe(saved);
    writeFileSync(file, variant === "altered" ? JSON.stringify({ ...JSON.parse(raw), summary: "changed" }) : raw);
    if (variant === "altered") {
      const cache = entries.find(e => e.name === "session.json" && e.parentPath === held.parentPath)!;
      const path = join(cache.parentPath, cache.name);
      const original = readFileSync(path, "utf8");
      writeFileSync(path, JSON.stringify({ ...JSON.parse(original), session_id: "other" }));
      expect(await f.retry()).toMatchObject({ state: "evidence_conflict", pending: 1 });
      expect(f.calls).toHaveLength(3);
      writeFileSync(path, original);
    }
    const outcome = variant === "bound" ? "empty" : "evidence_conflict";
    expect(await f.retry()).toMatchObject({ state: outcome, pending: 0 });
    expect(f.calls.at(-1)?.keys).toEqual(f.calls[1].keys);
    expect(f.effects.size).toBe(3);
    expect(readFileSync(parked, "utf8")).toBe(raw);
  },
);

it.each([[401, "access"], [403, "access"], [400, "destination"], [404, "destination"], [409, "conflict"]] as const)(
  "keeps an edited row local under a different session after HTTP %i", async (code, reason) => {
    const f = await fixture();
    f.connect();
    await f.hook("one", "seed");
    await f.log("deny " + code);
    expect(await f.report()).toMatchObject({ state: reason, pending: 1 });
    const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
    const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
    const file = join(row.parentPath, row.name);
    const cache = join(row.parentPath, "..", "session.json");
    const session = readFileSync(cache, "utf8");
    const original = readFileSync(file, "utf8");
    const edit = JSON.stringify({ ...JSON.parse(original), summary: "separate revision" });
    writeFileSync(cache, JSON.stringify({ ...JSON.parse(session), session_id: "other" }));
    for (const body of [original, edit]) {
      writeFileSync(file, body);
      expect(await f.retry()).toMatchObject({ state: reason, pending: 1 });
      expect(f.calls).toHaveLength(2);
      expect(readFileSync(file, "utf8")).toBe(body);
    }
    const review = join(f.dir, "review.fixture");
    renameSync(file, review);
    writeFileSync(cache, session);
    await f.log("independent");
    expect(await f.retry()).toMatchObject({ state: reason, pending: 0 });
    expect(f.calls.at(-1)?.labels).toEqual(["independent"]);
    writeFileSync(file, original);
    expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
    expect(f.calls.at(-1)?.keys).toEqual(f.calls[1].keys);
    await f.retry();
    expect(f.calls).toHaveLength(4);
    expect(f.effects.size).toBe(3);
    expect(readFileSync(review, "utf8")).toBe(edit);
  },
);

it("pins a first refusal to the session learned from an independent receipt", async () => {
  const f = await fixture();
  f.connect();
  await f.log("deny 403 first");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const file = join(row.parentPath,row.name);
  const original = readFileSync(file,"utf8");
  renameSync(file,join(f.dir,"parked"));
  await f.log("independent");
  expect(await f.retry()).toMatchObject({state:"access",pending:0});
  const cache = join(row.parentPath,"..","session.json");
  const session = readFileSync(cache,"utf8");
  writeFileSync(cache, JSON.stringify({...JSON.parse(session),session_id:"other"}));
  writeFileSync(file,JSON.stringify({...JSON.parse(original),summary:"edited"}));
  await f.retry();
  expect(f.calls).toHaveLength(2);
  writeFileSync(cache, session);
  writeFileSync(file, original);
  expect(await f.retry()).toMatchObject({state:"empty",pending:0});
  expect(f.effects.size).toBe(2);
});

it.each(["before", "after"])("recovers %s publication of a learned session", async side => {
  const f = await fixture();
  f.connect();
  await f.log("deny 403 first");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const file = join(row.parentPath, row.name);
  const parked = join(f.dir, "parked");
  renameSync(file, parked);
  await f.log("independent");
  const hook = join(f.dir, "interrupt.cjs");
  writeFileSync(hook, `
    const fs = require("node:fs"), link = fs.linkSync;
    fs.linkSync = (src, dst) => {
      if (!require("node:path").basename(dst).startsWith("hold.")) return link(src, dst);
      if (process.env.CUT === "after") link(src, dst);
      process.kill(process.pid, "SIGKILL");
    };
  `);
  await f.interruptRetry(hook, side);
  expect(f.effects.size).toBe(1);
  expect(await f.retry()).toMatchObject({ state: "access", pending: 0 });
  expect(f.calls[2].keys).toEqual(f.calls[1].keys);
  expect(f.effects.size).toBe(1);
  renameSync(parked, file);
  expect(await f.retry()).toMatchObject({ state: "empty", pending: 0 });
  expect(f.calls[3].keys).toEqual(f.calls[0].keys);
  await f.retry();
  expect(f.calls).toHaveLength(4);
  expect(f.effects.size).toBe(2);
});

it("reuses one published replacement through repeated interruptions before retirement", async () => {
  const f = await fixture();
  f.connect();
  await f.log("deny 403 first");
  const entries = readdirSync(join(f.dir, ".poggle"), { recursive: true, withFileTypes: true });
  const row = entries.find(e => e.parentPath.endsWith("/spool") && e.name.endsWith(".json"))!;
  const original = entries.find(e => /^hold\..*\.json$/.test(e.name))!;
  const holds = () => readdirSync(original.parentPath).filter(name => /^hold\..*\.json$/.test(name)).sort();
  const file = join(row.parentPath, row.name);
  const parked = join(f.dir, "parked");
  renameSync(file, parked);
  await f.log("independent");
  const hook = join(f.dir, "interrupt-retire.cjs");
  writeFileSync(hook, `
    const fs = require("node:fs"), remove = fs.rmSync;
    fs.rmSync = (name, options) => {
      if (require("node:path").basename(name) === process.env.CUT)
        process.kill(process.pid, "SIGKILL");
      return remove(name, options);
    };
  `);
  await f.interruptRetry(hook, original.name);
  const pair = holds();
  expect(pair).toHaveLength(2);
  expect(pair).toContain(original.name);
  for (let attempt = 0; attempt < 2; attempt++) {
    await f.interruptRetry(hook, original.name);
    expect(holds()).toEqual(pair);
    expect(f.effects.size).toBe(1);
  }
  expect(await f.retry()).toMatchObject({ state:"access", pending:0 });
  expect(holds()).toEqual(pair.filter(name => name !== original.name));
  expect(f.effects.size).toBe(1);
  renameSync(parked, file);
  expect(await f.retry()).toMatchObject({ state:"empty", pending:0 });
  expect(holds()).toEqual([]);
  expect(f.effects.size).toBe(2);
});
