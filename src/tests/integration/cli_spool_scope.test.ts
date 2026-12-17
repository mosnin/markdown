import { withRelayReceipt } from "@/server/services/relay_receipt";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
      if (offline) { res.writeHead(503); res.end("{}"); return; }
      if (labels.includes("delay") && calls.length === 1) {
        await new Promise<void>((done) => { pause = done; notify(); });
      }
      const id = session_id ?? "server-" + owner;
      owners.set(id, owner);
      const before = effects.size;
      for (const key of keys) effects.add(owner + ":" + key);
      const accepted = effects.size - before;
      res.statusCode = 202;
      res.end(JSON.stringify({ data: withRelayReceipt(JSON.parse(raw), { session_id: id, accepted, duplicates: keys.length - accepted, last_sequence: effects.size }) }));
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
  async function invoke(args: string[], opts: Record<string, string> = {}, input = {}) {
    const child = spawn(process.execPath, [join(process.cwd(), "cli/poggle.mjs"), ...args], {
      cwd: dir, timeout: 7500, env: {
        NODE_ENV: "test", PATH: process.env.PATH, HOME: dir, POGGLE_API_URL: url,
        POGGLE_TOKEN: "private-fixture-key", POGGLE_PROJECT: "project", POGGLE_ACCOUNT: "alpha", ...opts
      },
    });
    let output = "";
    child.stdout.on("data", b => { output += b; });
    child.stderr.on("data", b => { output += b; });
    child.stdin.end(JSON.stringify(input));
    const [code] = await once(child, "close");
    expect(code).toBe(0);
    return output;
  }
  return {
    dir, calls, effects, closed, receiver, started, release: () => pause?.(), connect: () => { offline = false; },
    disconnect: () => { offline = true; },
    end: (session_id: string) => invoke(["hook", "SessionEnd"], {}, { session_id }),
    status: () => invoke(["status"]),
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
    await f.log("separate", { [key]: key === "POGGLE_API_URL" ? await f.receiver() : "other" });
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
