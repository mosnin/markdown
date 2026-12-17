import { withRelayReceipt } from "@/server/services/relay_receipt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

vi.setConfig({ testTimeout: 30_000 });

const CLI = join(process.cwd(), "cli", "poggle.mjs");
const temporaryDirectories: string[] = [];
const servers: Server[] = [];

// Seed migration rows only after the real CLI has created an owned queue.
// Untagged checkout-wide queues are tested separately and must stay held.
function sessionDirectory(cwd: string) {
  const matches = readdirSync(join(cwd, ".poggle", "relay"), { recursive: true, withFileTypes: true })
    .filter((d) => d.name === "spool" && d.isDirectory());
  expect(matches).toHaveLength(1);
  return matches[0].parentPath;
}

function prepareQueue(cwd: string, port: number, project: string) {
  execFileSync(process.execPath, [CLI, "hook", "PreToolUse"], {
    cwd, input: JSON.stringify({session_id: "local-batch", tool_name: "Read"}),
    env: { ...process.env, HOME: cwd, POGGLE_TOKEN: "fixture-only",
      POGGLE_PROJECT: project, POGGLE_API_URL: "http://127.0.0.1:" + port },
  });
  return sessionDirectory(cwd);
}

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("relay CLI spool recovery", () => {
  it("holds interrupted dispatch until explicit recovery before receiver commit", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "poggle-spool-recovery-"));
    temporaryDirectories.push(workdir);

    const effects = new Map<string, string>();
    const calls: Array<{ stage: string; summaries: string[] }> = [];
    let stage = "offline";
    let activeChild: ChildProcess | null = null;

    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw) as {
        session?: { external_id: string };
        session_id?: string;
        events: Array<{ client_event_id: string; summary: string }>;
      };
      calls.push({ stage, summaries: body.events.map((event) => event.summary) });

      if (stage === "interrupt") {
        activeChild?.kill("SIGKILL");
        return;
      }
      if (stage === "offline") {
        response.writeHead(503);
        response.end("{}");
        return;
      }

      const session = body.session_id || body.session?.external_id || "unknown";
      for (const event of body.events) {
        effects.set(`${session}:${event.client_event_id}`, event.summary);
      }
      response.writeHead(202, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          data: withRelayReceipt(JSON.parse(raw), {
            session_id: session,
            accepted: body.events.length,
            duplicates: 0,
            last_sequence: effects.size,
          }),
        })
      );
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("relay fixture has no port");

    const runLog = async (nextStage: string, summary: string, explicit = false) => {
      stage = nextStage;
      const child = spawn(process.execPath, [CLI, ...(explicit ? ["retry", "--json"] : ["log", "test_run", summary])], {
        cwd: workdir,
        env: {
          ...process.env,
          HOME: workdir,
          POGGLE_PROJECT: "spool-recovery-test",
          POGGLE_TOKEN: "fixture-only",
          POGGLE_API_URL: `http://127.0.0.1:${address.port}`,
        },
        stdio: "ignore",
      });
      activeChild = child;
      const [code, signal] = (await once(child, "close")) as [number | null, NodeJS.Signals | null];
      activeChild = null;
      return { code, signal };
    };

    expect((await runLog("offline", "A")).code).toBe(0);
    expect((await runLog("interrupt", "B")).signal).toBe("SIGKILL");
    expect((await runLog("held", "C")).code).toBe(0);
    expect(calls).toHaveLength(2);
    expect(effects.size).toBe(0);
    expect((await runLog("recover", "", true)).code).toBe(0);

    expect([...effects.values()].sort()).toEqual(["A", "B", "C"]);
    expect(calls.at(-1)?.summaries.sort()).toEqual(["A", "B", "C"]);
    expect(readdirSync(join(sessionDirectory(workdir), "spool"))).toEqual([]);
  });

  it.each(["accepted", "unknown"])("reconciles only a stranded intent with %s evidence", async (kind) => {
    const cwd = mkdtempSync(join(tmpdir(), "poggle-empty-intent-"));
    temporaryDirectories.push(cwd);
    const effects = new Set<string>();
    let requests = 0;
    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      requests++;
      const before = effects.size;
      for (const event of body.events) effects.add(event.client_event_id);
      const accepted = effects.size - before;
      response.writeHead(202, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: withRelayReceipt(body, {
        session_id: "session-empty-intent",
        accepted,
        duplicates: body.events.length - accepted,
        last_sequence: effects.size,
      }) }));
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("relay fixture has no port");
    const env = {
      NODE_ENV: "test" as const, PATH: process.env.PATH, HOME: cwd, POGGLE_PROJECT: "empty-intent-test",
      POGGLE_TOKEN: "fixture-only", POGGLE_ACCOUNT: "synthetic",
      POGGLE_API_URL: `http://127.0.0.1:${address.port}`,
    };
    async function run(args: string[], preload?: string) {
      const child = spawn(process.execPath, [CLI, ...args], {
        cwd, env: { ...env, ...(preload ? { NODE_OPTIONS: "--require=" + preload } : {}) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (chunk) => { out += chunk; });
      expect(await once(child, "close")).toEqual([0, null]);
      return out;
    }
    await run(["log", "test_run", "seed"]);
    const dir = sessionDirectory(cwd);
    if (kind === "accepted") {
      const fault = join(cwd, "fault.cjs");
      writeFileSync(fault, `
        const fs = require("node:fs"), path = require("node:path");
        const rm = fs.rmSync;
        fs.rmSync = function(file, ...args) {
          if (path.basename(file).startsWith("dispatch.")) {
            throw Object.assign(Error("fixture retirement denied"), { code: "EACCES" });
          }
          return rm(file, ...args);
        };
      `);
      await run(["log", "test_run", "accepted"], fault);
    } else {
      writeFileSync(join(dir, "dispatch.2147483647.11111111-1111-4111-8111-111111111111"), "");
    }
    const count = kind === "accepted" ? 2 : 1;
    expect(JSON.parse(await run(["status", "--json"]))).toMatchObject({
      state: "evidence_unknown", pending: 0,
    });
    expect(requests).toBe(count);
    expect(effects.size).toBe(count);
    expect(JSON.parse(await run(["retry", "--json"]))).toMatchObject({
      state: kind === "accepted" ? "empty" : "evidence_unknown", pending: 0,
    });
    expect(requests).toBe(count);
    expect(effects.size).toBe(count);
    expect(readdirSync(dir).filter((name) => name.startsWith("dispatch."))).toHaveLength(kind === "accepted" ? 0 : 1);
  });

  it("retries a failed batch suffix without changing event identities", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "poggle-spool-batches-"));
    temporaryDirectories.push(workdir);

    const batches: Array<Array<{ client_event_id: string; summary: string }>> = [];
    const sessionIds = new Set<string>();
    const effects = new Map<string, string>();
    let failSecondBatch = true;
    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw) as {
        session_id?: string;
        events: Array<{ client_event_id: string; summary: string }>;
      };
      batches.push(body.events);
      sessionIds.add(body.session_id || "");
      if (failSecondBatch && batches.length === 2) {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "retry later" }));
        return;
      }
      for (const event of body.events) effects.set(event.client_event_id, event.summary);
      response.writeHead(202, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          data: withRelayReceipt(JSON.parse(raw), {
            session_id: "session-batch",
            accepted: body.events.length,
            duplicates: 0,
            last_sequence: effects.size,
          }),
        })
      );
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("relay fixture has no port");

    const spoolDirectory = prepareQueue(workdir, address.port, "spool-batch-test");
    writeFileSync(
      join(spoolDirectory, "session.json"),
      JSON.stringify({ external_id: "local-batch", session_id: "session-batch" })
    );

    const retained = Array.from({ length: 201 }, (_, index) => ({
      event_type: "test_run",
      summary: `retained-${index}`,
      client_event_id: `client-event-${index}`,
      occurred_at: new Date(1_700_000_000_000 + index).toISOString(),
    }));
    writeFileSync(
      join(spoolDirectory, "spool.jsonl"),
      `${retained.map((event) => JSON.stringify(event)).join("\n")}\n`
    );

    const runLog = async (summary: string) => {
      const child = spawn(process.execPath, [CLI, "log", "test_run", summary], {
        cwd: workdir,
        env: {
          ...process.env,
          HOME: workdir,
          POGGLE_PROJECT: "spool-batch-test",
          POGGLE_TOKEN: "fixture-only",
          POGGLE_API_URL: `http://127.0.0.1:${address.port}`,
        },
        stdio: "ignore",
      });
      const [code, signal] = (await once(child, "close")) as [
        number | null,
        NodeJS.Signals | null,
      ];
      return { code, signal };
    };

    expect(await runLog("fresh")).toEqual({ code: 0, signal: null });
    expect(batches.map((batch) => batch.length)).toEqual([200, 2]);
    expect(effects.size).toBe(200);

    failSecondBatch = false;
    expect(await runLog("retry")).toEqual({ code: 0, signal: null });
    expect(batches.map((batch) => batch.length)).toEqual([200, 2, 3]);
    expect(sessionIds).toEqual(new Set(["session-batch"]));
    expect(
      batches[0].map(({ client_event_id, summary }) => ({ client_event_id, summary }))
    ).toEqual(
      retained
        .slice(0, 200)
        .map(({ client_event_id, summary }) => ({ client_event_id, summary }))
    );
    expect(batches[1].map((event) => event.client_event_id)).toEqual(
      batches[2].slice(0, 2).map((event) => event.client_event_id)
    );
    expect(batches[1][0]).toMatchObject({
      client_event_id: retained[200].client_event_id,
      summary: retained[200].summary,
    });
    expect(batches[2].at(-1)?.summary).toBe("retry");
    expect(effects.size).toBe(203);
    expect(readdirSync(join(sessionDirectory(workdir), "spool"))).toEqual([]);
  });

  it("retains an entire batch when a success reply proves only part of it", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "poggle-spool-partial-ack-"));
    temporaryDirectories.push(workdir);

    const batches: Array<Array<{ client_event_id: string; summary: string }>> = [];
    const effects = new Map<string, string>();
    let partialReply = true;
    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw) as {
        session?: { external_id: string };
        session_id?: string;
        events: Array<{ client_event_id: string; summary: string }>;
      };
      batches.push(body.events);

      if (partialReply) {
        partialReply = false;
        const first = body.events[0];
        effects.set(first.client_event_id, first.summary);
        response.writeHead(202, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            data: withRelayReceipt(JSON.parse(raw), {
              session_id: "session-partial",
              accepted: 1,
              duplicates: 0,
              last_sequence: 1,
            }),
          })
        );
        return;
      }

      const before = effects.size;
      for (const event of body.events) effects.set(event.client_event_id, event.summary);
      const accepted = effects.size - before;
      response.writeHead(202, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          data: withRelayReceipt(JSON.parse(raw), {
            session_id: "session-partial",
            accepted,
            duplicates: body.events.length - accepted,
            last_sequence: effects.size,
          }),
        })
      );
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("relay fixture has no port");

    const spoolDirectory = prepareQueue(workdir, address.port, "spool-partial-ack-test");
    writeFileSync(
      join(spoolDirectory, "spool.jsonl"),
      `${JSON.stringify({
        event_type: "test_run",
        summary: "A",
        client_event_id: "client-event-A",
        occurred_at: new Date(1_700_000_000_000).toISOString(),
      })}\n`
    );

    const runLog = async (summary: string, retry = false) => {
      const child = spawn(process.execPath, retry ? [CLI, "retry"] : [CLI, "log", "test_run", summary], {
        cwd: workdir,
        env: {
          ...process.env,
          HOME: workdir,
          POGGLE_PROJECT: "spool-partial-ack-test",
          POGGLE_TOKEN: "fixture-only",
          POGGLE_API_URL: `http://127.0.0.1:${address.port}`,
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr?.on("data", (chunk) => {
        stderr += chunk;
      });
      const [code, signal] = (await once(child, "close")) as [
        number | null,
        NodeJS.Signals | null,
      ];
      return { code, signal, stderr };
    };

    expect(await runLog("B")).toMatchObject({
      code: 0,
      signal: null,
      stderr: expect.stringContaining("evidence_unknown"),
    });
    expect(readdirSync(join(sessionDirectory(workdir), "spool"))).toHaveLength(1);

    expect(await runLog("C")).toMatchObject({ code: 0, signal: null, stderr: expect.stringContaining("evidence_unknown") });
    expect(batches).toHaveLength(1);
    expect(effects.size).toBe(1);
    expect(await runLog("", true)).toMatchObject({ code: 0, signal: null });
    expect(batches.map((batch) => batch.map((event) => event.summary))).toEqual([
      ["A", "B"],
      ["A", "B", "C"],
    ]);
    expect([...effects.values()].sort()).toEqual(["A", "B", "C"]);
    expect(readdirSync(join(sessionDirectory(workdir), "spool"))).toEqual([]);
  });
});
