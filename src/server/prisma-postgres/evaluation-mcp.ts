import type { SubmissionSource } from "./submission-origin";
import { z } from "zod";
import { RecordConflict } from "@/lib/records";
import { authenticatePrincipal, AuthorizationExpired } from "./auth";
import type { Database } from "./db";
import { readEvaluationJson } from "./evaluation-api";
import { Evaluations, EvaluationMissing, InvalidEvaluation, publication, submission } from "./evaluations";

const lookup = z.strictObject({ operation:z.uuid().optional(), run_id:z.uuid().optional() });
const schema = (value:z.ZodType) => z.toJSONSchema(value,{io:"input",target:"draft-7"});
const tools = [
  { name:"list_eval_suites", scope:"evals:verify", description:"List current suite revisions and digests.", inputSchema:schema(z.strictObject({})) },
  { name:"verify", scope:"evals:verify", description:"Grade a pinned revision. Reuse the operation UUID for identical retries.", inputSchema:schema(submission) },
  { name:"get_verification", scope:"evals:verify", description:"Recover your historical decision by operation or run UUID.",
    inputSchema:{...schema(lookup),oneOf:[{required:["operation"]},{required:["run_id"]}]} },
  { name:"create_eval_suite", scope:"evals:publish", description:"Publish a complete suite. Use expected_revision 0 to create it.", inputSchema:schema(publication) },
];

export function legacyEvaluationTool(name:string) {
  return tools.some(t=>t.name===name) || ["get_eval_suite","add_eval_cases","set_eval_baseline"].includes(name);
}

const rpc = z.object({
  jsonrpc:z.literal("2.0"), id:z.union([z.string(),z.number()]).optional(),
  method:z.string(), params:z.record(z.string(),z.unknown()).optional(),
});

export async function evaluationMcp(db:Database, req:Request, source?:SubmissionSource):Promise<Response> {
  let id:string|number|null=null;
  const respond=(payload:object,status=200)=>Response.json({jsonrpc:"2.0",id,...payload},
    {status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
  const error=(code:number,message:string,status=200)=>respond({error:{code,message}},status);
  try {
    const identity=await authenticatePrincipal(db,req.headers.get("authorization"));
    const available=tools.filter(t=>identity?.scopes.includes(t.scope));
    if(!identity || !available.length) return error(-32001,"Evaluation credential required",401);
    const {actor}=identity;
    if(req.headers.get("x-poggle-workspace")!==actor.workspaceId)
      return error(-32002,"Workspace mismatch",403);
    const parsed=rpc.safeParse(await readEvaluationJson(req));
    if(!parsed.success) return error(-32600,"Invalid request");
    const body=parsed.data;
    id=body.id??null;
    if(id===null) {
      if(body.method.startsWith("notifications/")) return new Response(null,{status:202});
      return error(-32600,"Request id required");
    }
    switch(body.method) {
      case "initialize": return respond({result:{protocolVersion:"2024-11-05",
        serverInfo:{name:"poggle-verification",version:"1.0.0"},capabilities:{tools:{}}}});
      case "ping": return respond({result:{}});
      case "tools/list": return respond({result:{tools:available.map(t=>({
        name:t.name,description:t.description,inputSchema:t.inputSchema,
      }))}});
      case "tools/call": break;
      default: return error(-32601,"Method not found");
    }
    const name=body.params?.name;
    if(!available.some(t=>t.name===name)) return error(-32601,"Tool unavailable");
    const args=body.params?.arguments??{};
    const service=new Evaluations(db,identity.digest,identity.organization,source);
    let result:unknown;
    switch(name) {
      case "list_eval_suites":
        z.strictObject({}).parse(args);
        result={suites:await service.list(actor)};
        break;
      case "verify": result=await service.verify(actor,args); break;
      case "create_eval_suite": result=await service.publish(actor,args); break;
      case "get_verification": {
        const {operation,run_id}=lookup.parse(args);
        if(Boolean(operation)===Boolean(run_id)) return error(-32602,"Supply exactly one identifier");
        result=operation ? await service.lookup(actor,operation) : await service.byRun(actor,run_id!);
        break;
      }
      default: return error(-32601,"Tool unavailable");
    }
    return respond({result:{structuredContent:result,content:[{type:"text",text:JSON.stringify(result)}]}});
  } catch (e) {
    if(e instanceof AuthorizationExpired) return error(-32001,"Evaluation credential required",401);
    if(e instanceof SyntaxError) return error(-32700,"Invalid JSON");
    if(e instanceof z.ZodError || e instanceof InvalidEvaluation) return error(-32602,"Invalid evaluation input");
    if(e instanceof RecordConflict) return error(-32009,"Revision or operation conflict");
    if(e instanceof EvaluationMissing) return error(-32004,"Record unavailable");
    return error(-32603,"Verification unconfirmed");
  }
}
