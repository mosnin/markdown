import type { SubmissionSource } from "./submission-origin";
import { ZodError } from "zod";
import { RecordConflict } from "@/lib/records";
import { authenticatePrincipal, AuthorizationExpired } from "./auth";
import { type Database } from "./db";
import { Evaluations, EvaluationMissing, InvalidEvaluation } from "./evaluations";

const reply = (status:number, body:unknown) => Response.json(body, {
  status, headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"},
});

export async function readEvaluationJson(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) throw new InvalidEvaluation();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > 512000) { await reader.cancel(); throw new InvalidEvaluation(); }
    parts.push(chunk.value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

export async function evaluationApi(db:Database, req:Request, publish:boolean, runId?:string, source?:SubmissionSource) {
  try {
    const identity = await authenticatePrincipal(db, req.headers.get("authorization"));
    const scope = publish && req.method === "POST" ? "evals:publish" : "evals:verify";
    if (!identity?.scopes.includes(scope)) return reply(401,{error_code:"unauthorized"});
    const { actor } = identity;
    if (req.headers.get("x-poggle-workspace") !== actor.workspaceId)
      return reply(400,{error_code:"workspace_mismatch"});
    const service = new Evaluations(db,identity.digest,identity.organization,source);
    const query = new URL(req.url).searchParams;
    if (runId !== undefined && !publish && req.method === "GET" && !query.size)
      return reply(200,{data:await service.byRun(actor,runId)});
    if (publish && req.method === "GET" && !query.size)
      return reply(200,{data:{suites:await service.list(actor)}});
    if (!publish && req.method === "GET" && query.size === 1 && query.has("operation"))
      return reply(200,{data:await service.lookup(actor,query.get("operation")!)});
    if (req.method !== "POST" || query.size) return reply(400,{error_code:"invalid_request"});
    const input = await readEvaluationJson(req);
    return publish ? reply(201,{data:await service.publish(actor,input)})
      : reply(200,{data:await service.verify(actor,input)});
  } catch (error) {
    if (error instanceof AuthorizationExpired) return reply(401,{error_code:"unauthorized"});
    if (error instanceof RecordConflict) return reply(409,{error_code:"revision_or_operation_conflict"});
    if (error instanceof EvaluationMissing) return reply(404,{error_code:"not_found"});
    if (error instanceof ZodError || error instanceof InvalidEvaluation || error instanceof SyntaxError)
      return reply(400,{error_code:"invalid_request"});
    return reply(503,{error_code:"verification_unconfirmed"});
  }
}
