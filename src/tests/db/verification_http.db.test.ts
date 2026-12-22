import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { connect, databaseUrl, makeWorld, outboxFor, postgrest } from "./helpers";
import { issueTokenPair } from "@/server/services/oauth_token_service";
import { POST } from "@/app/api/v1/verify/route";
import { GET } from "@/app/api/v1/verifications/[run_id]/route";

// Only the database transport and external event dispatch are substituted.
// Consent, workspace role, scopes, service logic and SQL transactions are real.
let admin: ReturnType<typeof postgrest>;
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));
vi.mock("@/server/services/admetos_bus_service", () => ({ scheduleAdmetosEvent: vi.fn() }));

const expected = {
  effects: 1, units: 1, receipts: 1, boots: 3, interruption: "loaded", stale: "hold",
  afterRevocation: "hold", receipt: "recorded", epoch: 1, checkpoint: true, replay: true,
};

describe.skipIf(!databaseUrl())("verification through HTTP and PostgreSQL", () => {
  it("persists graded observations, scopes the read and publishes only decisive outcomes", async () => {
    const writer = await connect();
    const reader = await connect();
    admin = postgrest(writer);
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url!, "http://127.0.0.1");
        const headers = { authorization: req.headers.authorization ?? "", "content-type": "application/json" };
        let body = "";
        for await (const part of req) {
          body += part;
          if (body.length > 4096) throw new Error("oversized test input");
        }
        const run = url.pathname.match(/^\/api\/v1\/verifications\/([a-f0-9-]+)$/);
        const reply = req.method === "POST" && url.pathname === "/api/v1/verify"
          ? await POST(new NextRequest(url, { method: "POST", headers, body }))
          : req.method === "GET" && run
            ? await GET(new NextRequest(url, { headers }), { params: Promise.resolve({ run_id: run[1] }) })
            : new Response(null, { status: 405 });
        res.writeHead(reply.status, { "Content-Type": "application/json" });
        res.end(await reply.text());
      } catch {
        res.writeHead(500).end();
      }
    });
    try {
      const world = await makeWorld(writer, "org_recovery");
      const other = await makeWorld(writer, "org_other");
      const clientId = "trial_" + randomUUID();
      await writer.query("INSERT INTO oauth_clients(client_id,name,allowed_scopes) VALUES ($1,'Trial',ARRAY['evals:read','evals:write'])", [clientId]);
      for (const w of [world, other]) {
        await writer.query("INSERT INTO oauth_consents(user_id,client_id,workspace_id,scopes) VALUES ($1,$2,$3,ARRAY['evals:read','evals:write'])",
          [w.ownerId, clientId, w.workspaceId]);
      }
      const grant = async (w: typeof world, write: boolean) => (await issueTokenPair(admin, {
        clientId, userId: w.ownerId, workspaceId: w.workspaceId, scope: write ? ["evals:read", "evals:write"] : ["evals:read"],
      })).accessToken;
      const access = await grant(world, true);
      const read = await grant(world, false);
      const outside = await grant(other, false);
      const suite = (await writer.query("INSERT INTO eval_suites(workspace_id,slug,name) VALUES ($1,'recovery','Recovery') RETURNING id",
        [world.workspaceId])).rows[0].id as string;
      for (const [position, [key, value]] of Object.entries(expected).entries()) {
        await writer.query("INSERT INTO eval_cases(suite_id,workspace_id,key,expected,must,position) VALUES($1,$2,$3,$4::jsonb,true,$5)",
          [suite, world.workspaceId, key, JSON.stringify(value), position]);
      }
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const call = async (token: string, path: string, data?: unknown) => fetch("http://127.0.0.1:" + port + path, {
        method: data ? "POST" : "GET", headers: { authorization: "Bearer " + token }, redirect: "error",
        body: JSON.stringify(data), signal: AbortSignal.timeout(5000),
      });
      const post = (token: string, outputs: unknown) => call(token, "/api/v1/verify", {
        suite, urn: "urn:admetos:admetos:recovery:" + randomUUID(), outputs,
      });
      expect((await post("", expected)).status).toBe(401);
      const denied = await post(read, expected);
      expect(denied.status).toBe(401);
      expect((await denied.json()).error_code).toBe("insufficient_scope");
      const controls = [
        ["pass", expected], ["fail", { ...expected, effects: 2 }], ["hold", { ...expected, units: undefined }],
      ] as const;
      const runs = [];
      for (const [verdict, outputs] of controls) {
        const reply = await post(access, outputs);
        expect(reply.status).toBe(200);
        const { data } = await reply.json();
        expect(data.verdict).toBe(verdict);
        const path = "/api/v1/verifications/" + data.run_id;
        expect((await call(outside, path)).status).toBe(404);
        const stored = (await (await call(read, path)).json()).data;
        expect(stored.run).toMatchObject({ id: data.run_id, suite_id: suite, subject_urn: data.subject, verdict });
        expect(stored.evidence).toHaveLength(Object.keys(expected).length);
        const out = await outboxFor(reader, data.run_id);
        runs.push({ id: data.run_id, verdict, events: out.map(e => e.type) });
        expect(out.map(e => e.type)).toEqual(verdict === "hold" ? [] : [verdict === "pass" ? "verification.passed" : "verification.failed"]);
      }
      expect((await reader.query("SELECT count(*)::int AS n FROM eval_runs WHERE suite_id=$1", [suite])).rows[0].n).toBe(3);

      // Optional companion client submits the current Admetos VM observation.
      const client = process.env.TRIAL_VERIFIER;
      const report = process.env.TRIAL_OBSERVATION;
      const destination = process.env.TRIAL_RECEIPT;
      let proof;
      if (client || report || destination) {
        if (!client || !report) throw new Error("both trial paths are required");
        const receipt = await new Promise<{id:string; subject:string; verdict:string}>((resolve, reject) => {
          const child = execFile(process.execPath, [client, report], {
            env: { NODE_ENV: "test", PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS }, encoding: "utf8", timeout: 15000,
          }, (err, stdout) => {
            if (err) return reject(err);
            try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
          });
          child.stdin!.end(JSON.stringify({ port, access, workspace: world.workspaceId, suite }));
        });
        expect(receipt.verdict).toBe("pass");
        const out = await outboxFor(reader, receipt.id);
        expect(out).toMatchObject([{ type: "verification.passed", org_id: "org_recovery",
          subject: "urn:admetos:poggle:verification:" + receipt.id }]);
        const rows = await reader.query("SELECT case_key,output FROM eval_results WHERE run_id=$1 AND result='pass'", [receipt.id]);
        expect(Object.fromEntries(rows.rows.map(r => [r.case_key, r.output]))).toEqual(expected);
        const dbInfo = await reader.query(`
          SELECT current_setting('server_version') AS version, current_setting('fsync') AS fsync,
            current_setting('synchronous_commit') AS synchronous_commit, clock_timestamp() AS observed_at
        `);
        proof = { ...receipt, event: out[0].type, independentRows: rows.rowCount,
          database: dbInfo.rows[0], controls: runs, transport: "loopback HTTP", externalEventDelivery: false };
        expect(proof.database).toMatchObject({ fsync: "on", synchronous_commit: "on" });
      }
      await writer.query("UPDATE oauth_consents SET revoked_at=now() WHERE client_id=$1", [clientId]);
      expect((await post(access, expected)).status).toBe(401);
      expect((await reader.query("SELECT count(*)::int AS n FROM eval_runs WHERE suite_id=$1", [suite])).rows[0].n).toBe(proof ? 4 : 3);
      if (destination && proof) {
        writeFileSync(destination, JSON.stringify(proof, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      }
    } finally {
      server.closeAllConnections();
      server.close();
      await Promise.all([reader.end(), writer.end()]);
    }
  });
});
