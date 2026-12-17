import { withRelayReceipt } from "@/server/services/relay_receipt";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 20000 });
const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const serverId = "7231f23b-e0a3-4199-a2bf-2eabaecd521c";
function event(n: number) {
  return {
    event_type: "note", client_event_id: "id" + n, summary: "private-text-" + n,
    occurred_at: new Date(1_700_000_000_000 + n).toISOString(),
  };
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "poggle-held-"));
  const replies: number[] = [];
  const effects = new Set<string>();
  const disconnects: boolean[] = [];
  const hooks: Array<() => void | Promise<void>> = [];
  const calls: Array<{ ids: string[]; session: string; expected?: Record<string, string> }> = [];
  const stale = { replay: false, previous: "", malformed: null as ((data: Record<string, unknown>) => unknown) | null };
  const ancillary: string[] = [];
  const closing: Array<() => void> = [];
  const server = createServer(async (req, res) => {
    if (req.url !== "/api/v1/relay/events") {
      ancillary.push(req.method!);
      if (req.method === "PATCH") closing.shift()?.();
      return res.end("{}");
    }
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const ids = body.events.map((v: { client_event_id: string }) => v.client_event_id);
    calls.push({ ids, session: body.session_id ?? body.session.external_id, expected: body.expected_session });
    if (disconnects.length) {
      if (disconnects.shift()) for (const id of ids) effects.add(id);
      return res.destroy();
    }
    const status = replies.shift() ?? 202;
    res.writeHead(status);
    if (status !== 202) return res.end(JSON.stringify({ error: "private diagnostic" }));
    if (stale.replay) return res.end(stale.previous);
    const before = effects.size;
    for (const id of ids) effects.add(id);
    const accepted = effects.size - before;
    await hooks.shift()?.();
    stale.previous = JSON.stringify({
      data: withRelayReceipt(body, {
        session_id: serverId, accepted, duplicates: ids.length - accepted, last_sequence: effects.size,
      })
    });
    res.end(stale.malformed ? JSON.stringify({data: stale.malformed(JSON.parse(stale.previous).data)}) : stale.previous);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No fixture");
  async function invoke(args: string[], payload = {}, options: Record<string, string> = {}) {
    const child = spawn(process.execPath, [join(process.cwd(), "cli/poggle.mjs"), ...args], {
      cwd: dir, timeout: 10000, env: {
        NODE_ENV: "test", HOME: dir, PATH: process.env.PATH, POGGLE_PROJECT: "project",
        POGGLE_API_URL: "http://127.0.0.1:" + (address as { port: number }).port,
        POGGLE_ACCOUNT: "alpha", POGGLE_TOKEN: "fixture-secret", ...options,
      },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", b => { stdout += b; });
    child.stderr.on("data", b => { stderr += b; });
    child.stdin.end(JSON.stringify(payload));
    expect((await once(child, "close"))[0]).toBe(0);
    expect(stdout + stderr).not.toMatch(/private-text|fixture-secret|private diagnostic/);
    return { stdout, stderr };
  }
  await invoke(["hook", "PreToolUse"], { session_id: "owner", tool_name: "Read" });
  const files = readdirSync(join(dir, ".poggle", "relay"), { recursive: true, withFileTypes: true });
  const root = files.find(d => d.name === "spool")!.parentPath;
  const legacy = join(root, "spool.jsonl");
  const snapshot = async (...args: string[]) => JSON.parse((await invoke(["status", "--json", ...args])).stdout);
  return {
    root, legacy, stale, calls, ancillary, closing, replies, effects, hooks, disconnects, invoke, snapshot,
    log: () => invoke(["log", "note", "private-text"]),
    retry: (...args: string[]) => invoke(["retry", ...args]),
    seed: (n: number) => writeFileSync(legacy, Array.from({ length: n }, (_, i) => JSON.stringify(event(i))).join("\n") + "\n"),
  };
}

it.each([[401, "access"], [403, "access"], [409, "conflict"], [404, "destination"], [400, "destination"]] as const)(
  "holds HTTP %s without repeated dispatch or session reassignment", async (code, reason) => {
    const f = await fixture();
    await f.log();
    f.replies.push(code);
    await f.log();
    const refusedId = f.calls[1].ids[0];
    const active = ["hook", "UserPromptSubmit"];
    await f.invoke(active, { session_id: "owner", prompt: "private-text" });
    await f.invoke(["end"]);
    expect(f.calls).toHaveLength(2);
    expect(f.ancillary).toEqual([]);
    const report = await f.snapshot();
    expect(report).toMatchObject({ schema: "poggle.relay.status.v1", session_id: serverId, state: reason, pending: 2 });
    expect(JSON.stringify(report)).not.toMatch(/alpha|project|owner|127\.0\.0\.1/);
    await f.retry();
    expect(f.calls[2].session).toBe(serverId);
    expect(f.calls[2].expected).toEqual({ external_id: "owner", project: "project", account_label: "alpha" });
    expect(f.calls[2].ids).toContain(refusedId);
    expect(f.effects.size).toBe(3);
    expect(await f.snapshot()).toMatchObject({ pending: 0, state: "empty" });
    await f.retry();
    expect(f.calls).toHaveLength(3);
  });

it("makes ordered progress through a backlog beyond the old 2000 row cutoff", async () => {
  const f = await fixture();
  f.seed(2001);
  await f.invoke(["end"]);
  expect(f.ancillary).toEqual([]);
  expect(f.calls[0].ids[0]).toBe("id0");
  expect(f.calls.length).toBeLessThanOrEqual(2);
  expect(await f.snapshot()).toMatchObject({ state: "backlog", pending: 2001 - f.effects.size });
  await f.retry();
  expect(f.effects.size).toBe(2001);
  expect(f.calls.every(call => call.ids.length <= 200)).toBe(true);
  expect(f.calls.flatMap(call => call.ids)).toEqual(Array.from({ length: 2001 }, (_, i) => "id" + i));
  await f.invoke(["end"]);
  expect(f.ancillary).toEqual(["PATCH"]);
});

it.each(["broken", "duplicate", "missingKey", "wrongFile", "emptyFile", "unreadable"])(
  "preserves the damaged source and defers closure for %s", async fault => {
    const f = await fixture();
    await f.log();
    const valid = JSON.stringify(event(0));
    let damaged = valid + "\n" + "{bad-json";
    if (fault === "duplicate") damaged = valid + "\n" + JSON.stringify({ ...event(0), summary: "changed" });
    if (fault === "missingKey") damaged = JSON.stringify({ summary: "private-text" });
    const file = join(f.root, "spool", "misplaced.json");
    if (fault === "unreadable") mkdirSync(f.legacy);
    else if (fault === "wrongFile" || fault === "emptyFile") writeFileSync(file, fault === "emptyFile" ? "" : valid);
    else writeFileSync(f.legacy, damaged);
    await f.invoke(["end"]);
    expect(f.ancillary).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(await f.snapshot()).toMatchObject({ pending: null, state: fault === "unreadable" ? "unreadable" : "damaged" });
    if (!["unreadable", "wrongFile", "emptyFile"].includes(fault)) expect(readFileSync(f.legacy, "utf8")).toBe(damaged);
    rmSync(file, { force: true });
    rmSync(f.legacy, { force: true, recursive: true });
    f.seed(1);
    await f.retry();
    expect(f.effects.size).toBe(2);
  });

it("retries only the named pending session and leaves the other writer active", async () => {
  const f = await fixture();
  f.replies.push(503);
  await f.log();
  const first = f.calls[0].ids[0];
  await f.invoke(["hook", "UserPromptSubmit"], { session_id: "other", prompt: "new work" });
  expect(await f.snapshot("--session", "owner")).toMatchObject({ state: "evidence_unknown", pending: 1 });
  await f.retry("--session", "owner");
  expect(f.calls[2]).toMatchObject({ session: "owner", ids: [first] });
  await f.log();
  expect(f.calls[3].expected?.external_id).toBe("other");
  expect(f.effects.size).toBe(3);
});

it("never falls back to the active queue on an invalid recovery selector", async () => {
  const f = await fixture();
  f.replies.push(503);
  await f.log();
  for (const args of [["--session"], ["--session", ""], ["--session", "owner", "--session", "other"], ["--all"]]) {
    expect((await f.retry(...args)).stderr).toContain("Invalid recovery options");
  }
  expect(f.calls).toHaveLength(1);
});

it("reports a blocked local write without attempting delivery", async () => {
  const f = await fixture();
  const spool = join(f.root, "spool");
  rmSync(spool, { recursive: true });
  writeFileSync(spool, "blocked");
  expect((await f.log()).stderr).toContain("not saved");
  expect(f.calls).toHaveLength(0);
  expect(await f.snapshot()).toMatchObject({ state: "unreadable", pending: null });
});

it("holds repeated refusal and leaves original event keys intact", async () => {
  const f = await fixture();
  f.replies.push(401, 403);
  await f.log();
  await f.retry();
  await f.log();
  expect(f.calls).toHaveLength(2);
  expect(await f.snapshot()).toMatchObject({ state: "access", pending: 2 });
  await f.retry();
  expect(f.calls[2].ids).toContain(f.calls[0].ids[0]);
  expect(f.effects.size).toBe(2);
});

it.each(["{", "{}", "null", '{"external_id":null}'])("never treats a corrupt active pointer as an empty queue (%s)", async (raw) => {
  const f = await fixture();
  f.replies.push(503);
  await f.log();
  writeFileSync(join(f.root, "..", "active.json"), raw);
  expect(await f.snapshot()).toMatchObject({ state: "damaged", pending: null, session_id: null });
  await f.retry();
  expect(f.calls).toHaveLength(1);
  await f.retry("--session", "owner");
  expect(f.effects.size).toBe(1);
  expect(await f.snapshot()).toMatchObject({ state: "damaged" });
});

it("keeps the cached session open when a cap event is still waiting for delivery", async () => {
  const f = await fixture();
  await f.log();
  f.replies.push(503);
  f.ancillary.length = 0;
  await f.invoke(["hook", "PostToolUse"], {
    session_id: "owner", tool_name: "Read",
    tool_response: "Error: Usage limit reached. Your limit will reset at 3pm.",
  });
  expect(await f.snapshot()).toMatchObject({ state: "evidence_unknown", pending: 2 });
  expect(f.ancillary).not.toContain("PATCH");
});

it("does not report a measured zero when there is no active binding", async () => {
  const f = await fixture();
  rmSync(join(f.root, "..", "active.json"));
  expect(await f.snapshot()).toMatchObject({ state: "no_session", session_id: null, pending: null });
});

it("reports a missing named queue as unknown without falling back to active work", async () => {
  const f = await fixture();
  f.replies.push(503);
  await f.log();
  const result = await f.retry("--session", "missing", "--json");
  expect(JSON.parse(result.stdout)).toMatchObject({ state: "no_session", pending: null });
  expect(f.calls).toHaveLength(1);
  expect(await f.snapshot()).toMatchObject({ state: "evidence_unknown", pending: 1 });
});

it.each(["individual", "scoped legacy"])(
  "retains a correction made while awaiting an acknowledgement (%s)", async format => {
    const f = await fixture();
    let file = f.legacy;
    if (format === "individual") {
      f.replies.push(503);
      await f.log();
      const queue = join(f.root, "spool");
      file = join(queue, readdirSync(queue)[0]);
    } else {
      f.seed(2);
    }
    const original = JSON.parse(readFileSync(file, "utf8").split("\n")[0]);
    const edited = { ...original, payload: { detail: ["private-text-correction"] } };
    f.hooks.push(() => {
      const rows = readFileSync(file, "utf8").split("\n");
      rows[0] = JSON.stringify(edited);
      writeFileSync(file + ".tmp", rows.join("\n"));
      renameSync(file + ".tmp", file);
    });
    await f.retry();
    const snapshot = await f.snapshot();
    expect(snapshot).toMatchObject({ session_id: serverId, state: "evidence_conflict", pending: 1 });
    expect(JSON.stringify(snapshot)).not.toContain("private-text");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(edited);
    const calls = f.calls.length;
    await f.invoke(["end"]);
    expect(f.calls).toHaveLength(calls);
    expect(f.ancillary).toEqual([]);

    // Reconciliation is an explicit operator action. Replay the submitted version.
    const count = f.effects.size;
    writeFileSync(file, JSON.stringify(original) + "\n");
    await f.retry();
    expect(f.calls.at(-1)?.ids).toEqual([original.client_event_id]);
    expect(f.effects.size).toBe(count);
    expect(await f.snapshot()).toMatchObject({ pending: 0, state: "empty" });
  },
);

it("retains B when a stale success for A has matching counts and session", async () => {
  const f = await fixture();
  await f.log();
  f.stale.replay = true;
  await f.log();
  expect(await f.snapshot()).toMatchObject({ state: "evidence_unknown", pending: 1 });
  expect(f.effects.size).toBe(1);
  await f.log();
  expect(f.calls).toHaveLength(2);
  f.stale.replay = false;
  await f.retry();
  expect(f.calls[2].ids).toContain(f.calls[1].ids[0]);
  expect(f.effects.size).toBe(3);
  expect(await f.snapshot()).toMatchObject({ state: "empty", pending: 0 });
});

it.each([409, 403])("preserves a newer 403 when an older retry of HTTP %s succeeds", async initial => {
  const f = await fixture();
  await f.log();
  f.replies.push(initial);
  await f.log();
  f.hooks.push(async () => {
    await f.log();
    f.replies.push(403);
    await f.retry();
    expect(await f.snapshot()).toMatchObject({ state: "access", pending: 2 });
  });
  await f.retry();
  expect(await f.snapshot()).toMatchObject({ state: "access", pending: 1 });
  await f.log();
  await f.invoke(["end"]);
  expect(f.calls).toHaveLength(4);
  expect(f.ancillary).toEqual([]);
  await f.retry();
  expect(f.calls[4].ids).toContain(f.calls[3].ids.find(id => id !== f.calls[2].ids[0]));
  expect(f.effects.size).toBe(4);
  expect(await f.snapshot()).toMatchObject({ state: "empty", pending: 0 });
});

it("stops before dispatching another batch after a concurrent refusal", async () => {
  const f = await fixture();
  f.seed(201);
  f.hooks.push(async () => {
    f.replies.push(403);
    await f.retry();
  });
  await f.retry();
  expect(f.calls).toHaveLength(2);
  expect(await f.snapshot()).toMatchObject({ state: "access", pending: 1 });
  await f.retry();
  expect(f.effects.size).toBe(201);
  expect(await f.snapshot()).toMatchObject({ state: "empty", pending: 0 });
});

it("honors legacy holds and treats malformed ones as unknown coverage", async () => {
  const f = await fixture();
  const file = join(f.root, "hold.json");
  writeFileSync(file, "{");
  await f.log();
  expect(await f.snapshot()).toMatchObject({ state: "damaged", pending: null });
  writeFileSync(file, JSON.stringify({ reason: "access" }));
  await f.log();
  expect(f.calls).toHaveLength(0);
  expect(await f.snapshot()).toMatchObject({ state: "access", pending: 2 });
  await f.retry();
  expect(f.effects.size).toBe(2);
  expect(await f.snapshot()).toMatchObject({ state: "access", pending: 0 });
  await f.retry();
  await f.invoke(["end"]);
  expect(f.calls).toHaveLength(1);
  expect(f.ancillary).toEqual([]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ reason: "access" });
});

// Faults affect only the disposable child and leave a trace proving injection.
function writeFault(root: string, operation: "hold-write" | "hold-link" | "dispatch-write" | "dispatch-remove" | "hold-remove") {
  const fault = join(root, "fault.cjs");
  writeFileSync(fault, `
    const fs = require("node:fs"), path = require("node:path");
    const op = ${JSON.stringify(operation)};
    const write = fs.writeFileSync, link = fs.linkSync, remove = fs.rmSync;
    function fail() {
      write(path.join(${JSON.stringify(root)}, "fault-observed"), "yes");
      throw Object.assign(Error("synthetic filesystem fault"), {code: "ENOSPC"});
    }
    fs.writeFileSync = function(file, ...args) {
      if ((op === "hold-write" && path.basename(file).startsWith("hold.")) ||
          (op === "dispatch-write" && path.basename(file).startsWith("dispatch."))) fail();
      return write(file, ...args);
    };
    fs.linkSync = function(from, to, ...args) {
      if (op === "hold-link" && path.basename(to).startsWith("hold.")) fail();
      return link(from, to, ...args);
    };
    fs.rmSync = function(file, ...args) {
      if (op === "dispatch-remove" && path.basename(file).startsWith("dispatch.")) fail();
      if (op === "hold-remove" && /^hold\\.[a-f0-9-]{36}\\.json$/.test(path.basename(file))) fail();
      return remove(file, ...args);
    };
  `);
  return { NODE_OPTIONS: "--require=" + fault };
}

it.each(["hold-write", "hold-link"] as const)("retains dispatch uncertainty when refusal persistence fails at %s", async operation => {
  const f = await fixture();
  await f.log();
  f.replies.push(403);
  const result = await f.invoke(["log", "note", "private-text"], {}, writeFault(f.root, operation));
  expect(result.stderr).toContain("could not persist refusal");
  expect(readFileSync(join(f.root, "fault-observed"), "utf8")).toBe("yes");
  expect(await f.snapshot()).toMatchObject({state: "evidence_unknown", pending: 1});
  const original = f.calls[1].ids[0];
  await f.log();
  await f.invoke(["end"]);
  expect(f.calls).toHaveLength(2);
  expect(f.ancillary).toEqual([]);
  await f.retry();
  expect(f.calls[2].ids).toContain(original);
  expect(f.effects.size).toBe(3);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

it("never dispatches when it cannot persist the preflight marker", async () => {
  const f = await fixture();
  const result = await f.invoke(["log", "note", "private-text"], {}, writeFault(f.root, "dispatch-write"));
  expect(result.stderr).toContain("could not record dispatch intent");
  expect(readFileSync(join(f.root, "fault-observed"), "utf8")).toBe("yes");
  expect(f.calls).toHaveLength(0);
  expect(await f.snapshot()).toMatchObject({state: "pending", pending: 1});
  await f.log();
  expect(f.calls).toHaveLength(1);
  expect(f.effects.size).toBe(2);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

it("does not let an earlier success clear a later unpersisted refusal", async () => {
  const f = await fixture();
  await f.log();
  f.replies.push(403);
  await f.log();
  f.hooks.push(async () => {
    await f.log();
    f.replies.push(403);
    await f.invoke(["retry", "--json"], {}, writeFault(f.root, "hold-write"));
    expect(f.calls).toHaveLength(4);
  });
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state: "evidence_unknown", pending: 1});
  await f.log();
  await f.invoke(["end"]);
  expect(f.calls).toHaveLength(4);
  expect(f.ancillary).toEqual([]);
  await f.retry();
  expect(f.effects.size).toBe(4);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

it("keeps uncertainty until explicit retry retires a proven accepted intent", async () => {
  const f = await fixture();
  await f.invoke(["log", "note", "private-text"], {}, writeFault(f.root, "dispatch-remove"));
  expect(f.effects.size).toBe(1);
  expect(await f.snapshot()).toMatchObject({state: "evidence_unknown", pending: 0});
  await f.invoke(["end"]);
  expect(await f.snapshot()).toMatchObject({state: "evidence_unknown", pending: 0});
  expect(f.calls).toHaveLength(1);
  expect(f.ancillary).toEqual([]);
  await f.retry();
  expect(f.calls).toHaveLength(1);
  expect(f.effects.size).toBe(1);
  expect(f.ancillary).toEqual([]);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

function refusalNames(root: string) {
  return readdirSync(root).filter(name => name.startsWith("hold."));
}

it("recovers a stranded original refusal after a verified retry with no new network request", async () => {
  const f = await fixture();
  await f.log();
  f.replies.push(403);
  await f.log();
  const key = f.calls[1].ids[0];
  const original = refusalNames(f.root)[0];
  await f.invoke(["retry", "--json"], {}, writeFault(f.root, "hold-remove"));
  expect(readFileSync(join(f.root, "fault-observed"), "utf8")).toBe("yes");
  expect(f.calls[2].ids).toContain(key);
  expect(await f.snapshot()).toMatchObject({state: "access", pending: 0});
  expect(refusalNames(f.root)).toEqual([original]);
  expect(readdirSync(f.root).filter(name => name.startsWith("dispatch."))).toHaveLength(1);
  await f.invoke(["end"]);
  expect(f.calls).toHaveLength(3);
  expect(f.ancillary).toEqual([]);
  // A second storage fault cannot erase the proof needed for the next retry.
  await f.invoke(["retry", "--json"], {}, writeFault(f.root, "hold-remove"));
  expect(await f.snapshot()).toMatchObject({state: "access", pending: 0});
  await f.retry();
  expect(f.calls).toHaveLength(3);
  expect(f.effects.size).toBe(2);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

it("retains only the newer independent refusal when recovering the original", async () => {
  const f = await fixture();
  f.replies.push(403);
  await f.log();
  const original = refusalNames(f.root)[0];
  await f.invoke(["retry", "--json"], {}, writeFault(f.root, "hold-remove"));
  const newer = "hold.11111111-1111-4111-8111-111111111111.json";
  writeFileSync(join(f.root, newer), JSON.stringify({reason: "access"}));
  await f.retry();
  expect(refusalNames(f.root)).not.toContain(original);
  expect(refusalNames(f.root)).toEqual([newer]);
  expect(await f.snapshot()).toMatchObject({state: "access", pending: 0});
  expect(f.calls).toHaveLength(2);
  expect(f.effects.size).toBe(1);
});

it.each(["replaced", "tampered"])("does not discharge a refusal using %s clearance evidence", async mode => {
  const f = await fixture();
  f.replies.push(403);
  await f.log();
  const original = refusalNames(f.root)[0];
  await f.invoke(["retry", "--json"], {}, writeFault(f.root, "hold-remove"));
  if (mode === "replaced") {
    const temp = join(f.root, "replacement.json");
    writeFileSync(temp, JSON.stringify({reason: "access"}));
    renameSync(temp, join(f.root, original));
  } else {
    const intent = readdirSync(f.root).find(name => name.startsWith("dispatch."))!;
    const file = join(f.root, intent);
    const proof = JSON.parse(readFileSync(file, "utf8"));
    proof.coverage.count++;
    writeFileSync(file, JSON.stringify(proof));
  }
  await f.retry();
  expect(refusalNames(f.root)).toEqual([original]);
  expect(await f.snapshot()).toMatchObject({state: "access", pending: 0});
  expect(f.calls).toHaveLength(2);
  expect(f.effects.size).toBe(1);
});

it("binds a complete multi-batch retry before clearing the observed refusal", async () => {
  const f = await fixture();
  f.seed(201);
  f.replies.push(403);
  await f.retry();
  await f.invoke(["retry", "--json"], {}, writeFault(f.root, "hold-remove"));
  expect(f.calls.map(call => call.ids.length)).toEqual([200, 200, 1]);
  expect(f.effects.size).toBe(201);
  expect(await f.snapshot()).toMatchObject({state: "access", pending: 0});
  const proofs = readdirSync(f.root)
    .filter(name => name.startsWith("dispatch."))
    .map(name => JSON.parse(readFileSync(join(f.root, name), "utf8")));
  expect(proofs).toHaveLength(2);
  expect(proofs).toContainEqual(expect.objectContaining({ version: 3, replay: expect.any(Object) }));
  expect(proofs.find(proof => proof.coverage)).toMatchObject({version: 2, coverage: {count: 201, batches: 2}});
  expect(JSON.stringify(proofs)).not.toContain("private-text");
  await f.retry();
  expect(readdirSync(f.root).filter(name => name.startsWith("dispatch."))).toEqual([]);
  expect(f.calls).toHaveLength(3);
  expect(f.effects.size).toBe(201);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

it("keeps the final receipt until refusal cleanup completes before retiring the intent", async () => {
  const f = await fixture();
  f.replies.push(403);
  await f.log();
  await f.invoke(["retry", "--json"], {}, writeFault(f.root, "dispatch-remove"));
  expect(refusalNames(f.root)).toEqual([]);
  expect(await f.snapshot()).toMatchObject({state: "evidence_unknown", pending: 0});
  await f.retry();
  expect(f.calls).toHaveLength(2);
  expect(f.effects.size).toBe(1);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

it("keeps an unidentifiable earlier dispatch held after accepting a different event", async () => {
  const f = await fixture();
  await f.log();
  const marker = join(f.root, "dispatch.2147483647.11111111-1111-4111-8111-111111111111");
  writeFileSync(marker, "");
  await f.log();
  expect(f.calls).toHaveLength(1);
  expect(JSON.parse((await f.retry("--json")).stdout)).toMatchObject({state: "evidence_unknown", pending: 0});
  expect(readFileSync(marker, "utf8")).toBe("");
  await f.retry();
  await f.invoke(["end"]);
  expect(f.ancillary).toEqual([]);
  expect(f.calls).toHaveLength(2);
  expect(f.effects.size).toBe(2);
});

it.each(["other", "changed", "exact"] as const)("binds interrupted dispatches to complete event content on %s retry", async mode => {
  const f = await fixture();
  await f.log();
  f.seed(2);
  f.replies.push(403);
  await f.invoke(["retry", "--json"], {}, writeFault(f.root, "hold-write"));
  const name = readdirSync(f.root).find(n => n.startsWith("dispatch."))!;
  const raw = readFileSync(join(f.root, name), "utf8");
  expect(raw).not.toMatch(/private-text|fixture-secret|id0|id1/);
  const row = mode === "changed" ? {...event(1), summary: "replacement"} : event(mode === "other" ? 3 : 1);
  writeFileSync(f.legacy, [event(0), row, event(4)].map(e => JSON.stringify(e)).join("\n") + "\n");
  await f.retry();
  if (mode === "changed") {
    // A failed refusal write leaves only the intent. Sending the replacement
    // could cause an ID only receiver to discard it as a duplicate.
    expect(await f.snapshot()).toMatchObject({state: "evidence_conflict", pending: 3});
    expect(f.calls).toHaveLength(2);
    expect(readFileSync(f.legacy, "utf8")).toContain("replacement");
    expect(readFileSync(join(f.root, name), "utf8")).toEqual(raw);
    writeFileSync(f.legacy, [event(0), event(1), event(4)].map(e => JSON.stringify(e)).join("\n") + "\n");
    await f.retry();
  }
  expect(await f.snapshot()).toMatchObject({state: mode === "other" ? "evidence_unknown" : "empty", pending: 0});
  expect(readdirSync(f.root).includes(name)).toBe(mode === "other");
  expect(f.calls).toHaveLength(3);
  expect(f.effects.size).toBe(4);
});

it.each([[401, "access"], [403, "access"], [400, "destination"], [404, "destination"], [409, "conflict"]] as const)("keeps HTTP %i when only unrelated work is accepted, then recovers the restored row", async (code, reason) => {
  const f = await fixture();
  await f.log();
  f.seed(1);
  f.replies.push(code);
  await f.retry();
  const name = refusalNames(f.root)[0];
  const original = readFileSync(f.legacy, "utf8");
  expect(readFileSync(join(f.root, name), "utf8")).not.toMatch(/private-text|fixture-secret|id0|owner|alpha|127\.0\.0\.1/);
  writeFileSync(f.legacy, JSON.stringify(event(9)) + "\n");
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state: reason, pending: 0});
  expect(refusalNames(f.root)).toEqual([name]);
  await f.invoke(["end"]);
  await f.retry();
  expect(f.calls).toHaveLength(3);
  expect(f.ancillary).toEqual([]);
  expect(f.effects.has("id0")).toBe(false);
  writeFileSync(f.legacy, original);
  await f.retry();
  expect(f.effects.size).toBe(3);
  expect(f.calls[3].ids).toEqual(["id0"]);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
});

for (const [code, reason] of [[404, "destination"], [409, "conflict"]] as const) {
  it.each(["changed", "partial", "rejected", "complete"] as const)(
    `requires original ${reason} evidence after %s retry`, async mode => {
      const f = await fixture();
      await f.log();
      f.seed(2);
      f.replies.push(code);
      await f.retry();
      const original = refusalNames(f.root)[0];
      const second = mode === "changed" ? {...event(1), summary: "replacement"} : event(mode === "partial" ? 8 : 1);
      writeFileSync(f.legacy, [event(0), second].map(e => JSON.stringify(e)).join("\n") + "\n");
      if (mode === "rejected") f.replies.push(code === 409 ? 403 : 409);
      await f.retry();
      if (mode === "complete") {
        expect(refusalNames(f.root)).toEqual([]);
      } else if (mode === "rejected") {
        expect(await f.snapshot()).toMatchObject({state: code === 409 ? "access" : "conflict", pending: 2});
        writeFileSync(f.legacy, JSON.stringify(event(8)) + "\n");
        await f.retry();
        expect(await f.snapshot()).toMatchObject({state: code === 409 ? "access" : "conflict", pending: 0});
        f.seed(2);
        await f.retry();
      } else {
        expect(await f.snapshot()).toMatchObject({state: reason, pending: 0});
        expect(refusalNames(f.root)).toEqual([original]);
        writeFileSync(f.legacy, JSON.stringify(event(1)) + "\n");
        await f.retry();
      }
      expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
      expect(f.effects.has("id0") && f.effects.has("id1")).toBe(true);
      const requests = f.calls.length;
      await f.retry();
      expect(f.calls).toHaveLength(requests);
    },
  );

  it(`holds a legacy ${reason} refusal with no event proof after a successful drain`, async () => {
    const f = await fixture();
    await f.log();
    const file = join(f.root, "hold.json");
    writeFileSync(file, JSON.stringify({reason}));
    f.seed(1);
    await f.retry();
    await f.invoke(["end"]);
    expect(await f.snapshot()).toMatchObject({state: reason, pending: 0});
    expect(f.ancillary).toEqual([]);
    expect(f.calls).toHaveLength(2);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({reason});
  });
}

it.each([1, 201])("keeps %i rows added during close separate from a remote rejection", async count => {
  const f = await fixture();
  await f.log();
  f.closing.push(() => f.seed(count));
  await f.invoke(["end"]);
  expect(f.ancillary).toEqual(["PATCH"]);
  expect(await f.snapshot()).toMatchObject({state: "conflict", pending: count, session_id: serverId});
  const original = readFileSync(f.legacy, "utf8");
  writeFileSync(f.legacy, JSON.stringify(event(999)) + "\n");
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state: "conflict", pending: 0});
  const markers = refusalNames(f.root).map(name => JSON.parse(readFileSync(join(f.root, name), "utf8")));
  expect(markers).toHaveLength(Math.ceil(count / 200));
  expect(markers.every(marker => marker.kind === "close.v1" && marker.tags.length <= 200)).toBe(true);
  await f.invoke(["end"]);
  expect(f.ancillary).toEqual(["PATCH"]);
  writeFileSync(f.legacy, original);
  await f.retry();
  expect(f.effects.size).toBe(count + 2);
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0, session_id: serverId});
  expect(f.calls.every(call => call.ids.length <= 200)).toBe(true);
});

it.each(["different", "partial", "rejected", "complete"] as const)(
  "checks all original access refusal rows on %s replay", async mode => {
    const f = await fixture();
    await f.log();
    f.seed(2);
    f.replies.push(403);
    await f.retry();
    const name = refusalNames(f.root)[0];
    const second = mode === "different" ? { ...event(1), summary: "changed" } : event(mode === "complete" ? 1 : 8);
    writeFileSync(f.legacy, [event(0), second].map(e => JSON.stringify(e)).join("\n") + "\n");
    if (mode === "rejected") f.replies.push(409);
    await f.retry();
    expect(refusalNames(f.root).includes(name)).toBe(mode !== "complete");
    if (mode === "rejected") await f.retry();
    if (mode !== "complete") {
      expect(await f.snapshot()).toMatchObject({state: "access", pending: 0});
      await f.retry();
      expect(await f.snapshot()).toMatchObject({state: "access", pending: 0});
      writeFileSync(f.legacy, JSON.stringify(event(1)) + "\n");
      await f.retry();
    }
    expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
    expect(f.effects.has("id1")).toBe(true);
  },
);

it("keeps evidence errors visible alongside a scoped identity conflict in either file order", async () => {
  const f = await fixture();
  await f.log();
  const file = (digit: string) => join(f.root, "hold." + digit.repeat(36) + ".json");
  for (const reason of ["evidence_conflict", "evidence_unknown"]) {
    for (const pair of [[reason, "conflict"], ["conflict", reason]]) {
      pair.forEach((value, index) => writeFileSync(file(String(index)), JSON.stringify({reason: value})));
      expect(await f.snapshot()).toMatchObject({state: reason, pending: 0});
      await f.invoke(["end"]);
    }
  }
  expect(f.ancillary).toEqual([]);
  expect(f.calls).toHaveLength(1);
});

it.each(["stale", "identity-control", "legacy"] as const)(
  "keeps %s receipt uncertainty after unrelated delivery at zero pending",
  async variant => {
    const f = await fixture();
    await f.log();
    f.seed(2);
    const original = readFileSync(f.legacy, "utf8");
    if (variant === "identity-control") {
      f.replies.push(409);
    } else {
      f.stale.replay = true;
    }
    // A stale response has matching counts only for one event. For this
    // control submit the first row now and the second after the hold.
    const [first, second] = original.trim().split("\n");
    writeFileSync(f.legacy, first + "\n");
    await f.retry();
    f.stale.replay = false;
    const name = refusalNames(f.root)[0];
    const file = join(f.root, name);
    expect(await f.snapshot()).toMatchObject({
      state: variant === "identity-control" ? "conflict" : "evidence_unknown",
      pending: 1,
    });
    if (variant === "legacy") {
      writeFileSync(file, JSON.stringify({reason: "evidence_unknown"}));
    }
    writeFileSync(f.legacy, second + "\n");
    await f.retry();
    expect(await f.snapshot()).toMatchObject({
      state: variant === "identity-control" ? "conflict" : "evidence_unknown",
      pending: 0,
    });
    const calls = f.calls.length;
    await f.invoke(["end"]);
    await f.retry();
    expect(f.calls).toHaveLength(calls);
    expect(f.ancillary).toEqual([]);
    writeFileSync(f.legacy, first + "\n");
    await f.retry();
    expect(await f.snapshot()).toMatchObject({
      state: variant === "legacy" ? "evidence_unknown" : "empty", pending: 0,
    });
    expect(f.effects.size).toBe(3);
    expect(refusalNames(f.root).length).toBe(variant === "legacy" ? 1 : 0);
    const n = f.calls.length;
    await f.retry();
    expect(f.calls).toHaveLength(n);
  },
);

it.each([
  ["absent", () => null],
  ["partial-count", (d: Record<string, unknown>) => ({...d, accepted: 0, duplicates: 0})],
  ["negative-count", (d: Record<string, unknown>) => ({...d, accepted: -1, duplicates: 2})],
  ["noninteger-count", (d: Record<string, unknown>) => ({...d, accepted: 0.5, duplicates: 0.5})],
  ["string-count", (d: Record<string, unknown>) => ({...d, accepted: "1"})],
  ["missing-count", (d: Record<string, unknown>) => ({...d, accepted: undefined})],
  ["sequence-zero", (d: Record<string, unknown>) => ({...d, last_sequence: 0})],
  ["sequence-unsafe", (d: Record<string, unknown>) => ({...d, last_sequence: Number.MAX_SAFE_INTEGER + 1})],
  ["wrong-session", (d: Record<string, unknown>) => ({...d, session_id: "other-session"})],
  ["invalid-session", (d: Record<string, unknown>) => ({...d, session_id: {id: serverId}})],
] as const)("retains exact incomplete 2xx %s coverage after unrelated work", async (_label, mutate) => {
  const f = await fixture();
  await f.log();
  const first = JSON.stringify(event(1)) + "\n";
  const second = JSON.stringify(event(2)) + "\n";
  writeFileSync(f.legacy, first);
  f.stale.malformed = mutate;
  await f.retry();
  f.stale.malformed = null;
  expect(await f.snapshot()).toMatchObject({state: "evidence_unknown", pending: 1});
  writeFileSync(f.legacy, second);
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state: "evidence_unknown", pending: 0});
  const calls = f.calls.length;
  await f.invoke(["end"]);
  await f.retry();
  expect(f.calls).toHaveLength(calls);
  expect(f.ancillary).toEqual([]);
  writeFileSync(f.legacy, first);
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
  expect(f.effects.size).toBe(3);
  expect(f.calls.at(-1)?.ids).toEqual(["id1"]);
  await f.retry();
  expect(f.calls).toHaveLength(calls+1);
});

it.each(["503","disconnect-before","disconnect-after"] as const)("preserves unconfirmed %s evidence across unrelated success", async mode=>{
  const f=await fixture();await f.log();
  const original=JSON.stringify(event(1))+"\n";
  const unrelated=JSON.stringify(event(2))+"\n";
  writeFileSync(f.legacy,original);
  if(mode==="503")f.replies.push(503);
  else f.disconnects.push(mode==="disconnect-after");
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state:"evidence_unknown",pending:1});
  // The physical queue may be restored externally; an unrelated entry cannot
  // satisfy the existing uncertainty even when it has a valid receipt.
  writeFileSync(f.legacy,unrelated);
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state:"evidence_unknown",pending:0});
  const n=f.calls.length;
  await f.retry();await f.invoke(["end"]);
  expect(f.calls).toHaveLength(n);expect(f.ancillary).toEqual([]);
  writeFileSync(f.legacy,original);
  await f.retry();
  expect(await f.snapshot()).toMatchObject({state:"empty",pending:0});
  expect(f.effects.size).toBe(3);expect(f.calls.at(-1)?.ids).toEqual(["id1"]);
  await f.retry();expect(f.calls).toHaveLength(n+1);
});
it("automatically clears transport uncertainty when the exact work remains",async()=>{
  const f=await fixture();await f.log();f.disconnects.push(true);await f.log();
  expect(await f.snapshot()).toMatchObject({state:"evidence_unknown",pending:1});
  await f.log();
  expect(await f.snapshot()).toMatchObject({state:"empty",pending:0});
  expect(f.effects.size).toBe(3);
  expect(refusalNames(f.root)).toEqual([]);
});

it.each([["receipt", "evidence_unknown"], ["access", "access"], ["transport", "evidence_unknown"]] as const)(
  "does not dispatch held events to a mismatched cached session: %s",
  async (kind, reason) => {
    const f = await fixture();
    await f.log();
    if (kind === "receipt") f.stale.malformed = d => ({...d, last_sequence: 0});
    else if (kind === "access") f.replies.push(403);
    else f.disconnects.push(true);
    writeFileSync(f.legacy, JSON.stringify(event(1)) + "\n");
    await f.retry();
    f.stale.malformed = null;
    expect(await f.snapshot()).toMatchObject({state: reason, pending: 1});
    const sessionPath = join(f.root, "session.json");
    const original = readFileSync(sessionPath, "utf8");
    const originalMarkers = readdirSync(f.root).filter(n => n.startsWith("hold."));
    const calls = f.calls.length;
    writeFileSync(sessionPath, JSON.stringify({...JSON.parse(original), session_id: "other-session"}));
    await f.retry();
    expect(f.calls).toHaveLength(calls);
    expect(readdirSync(f.root).filter(n => n.startsWith("hold."))).toEqual(originalMarkers);
    expect(await f.snapshot()).toMatchObject({state: reason, pending: 1});
    await f.invoke(["end"]);
    expect(f.ancillary).toEqual([]);
    writeFileSync(sessionPath, original);
    await f.retry();
    expect(f.calls).toHaveLength(calls + 1);
    expect(f.calls.at(-1)).toMatchObject({session: serverId, ids: ["id1"]});
    expect(await f.snapshot()).toMatchObject({state: "empty", pending: 0});
    expect(f.effects.size).toBe(2);
    await f.retry();
    expect(f.calls).toHaveLength(calls + 1);
  },
);
