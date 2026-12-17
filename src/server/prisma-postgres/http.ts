import type { SubmissionSource } from "./submission-origin";
import { evaluationMcp } from "./evaluation-mcp";
import { Readable } from "node:stream";
import { evaluationApi } from "./evaluation-api";
import { createServer,type IncomingMessage,type ServerResponse } from "node:http";
import { ZodError } from "zod";
import {RecordConflict,filter} from "@/lib/records";
import { authenticate } from "./auth";
import { type Database } from "./db";
import { VerificationStore } from "./verification";

function response(res:ServerResponse,status:number,body:unknown){
 res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
 res.end(JSON.stringify(body));
}
async function body(req:IncomingMessage){
 const pieces:Buffer[]=[];let size=0;
 for await(const chunk of req){size+=Buffer.byteLength(chunk);if(size>65536)throw new RangeError("body limit");pieces.push(Buffer.from(chunk))}
 return JSON.parse(Buffer.concat(pieces).toString("utf8"));
}
export function verificationServer(db:Database, source?:SubmissionSource){
 const store=new VerificationStore(db);
 return createServer({requestTimeout:15000,headersTimeout:8000},async(req,res)=>{
  let url:URL;
  try{url=new URL(req.url??"/","http://poggle.invalid")}catch{return response(res,400,{error_code:"invalid_url"})}
  const method=req.method;
  const records=url.pathname==="/api/v1/records",assurance=url.pathname==="/api/v1/assurance";
  const mcp=url.pathname==="/api/mcp";
  const runId=/^\/api\/v1\/verifications\/([^/]+)$/.exec(url.pathname)?.[1];
  if(runId && method!=="GET")return response(res,405,{error_code:"method_not_allowed"});
  if(runId || mcp || url.pathname==="/api/v1/verify" || url.pathname==="/api/v1/eval_suites"){
   if(method!=="POST" && (mcp || method!=="GET"))
     return response(res,405,{error_code:"method_not_allowed"});
   try {
     const init:RequestInit & {duplex?:"half"} = {method,headers:{
       authorization:req.headers.authorization??"",
       "x-poggle-workspace":String(req.headers["x-poggle-workspace"]??""),
     }};
     if(method==="POST"){init.body=Readable.toWeb(req) as ReadableStream<Uint8Array>;init.duplex="half"}
     const request=new Request(url,init);
     const result=mcp ? await evaluationMcp(db,request,source) : await evaluationApi(db,request,url.pathname==="/api/v1/eval_suites",runId,source);
     if(result.status===202){res.writeHead(202);res.end();return}
     return response(res,result.status,await result.json());
   } catch {return response(res,400,{error_code:"invalid_request"})}
  }
  if(!records&&!assurance)return response(res,404,{error_code:"not_found"});
  if(method!=="GET"&&method!=="POST")return response(res,405,{error_code:"method_not_allowed"});
  let actor;
  try {
    actor=await authenticate(db,req.headers.authorization??null,method==="GET"?"records:read":records?"records:write":"assurance:write");
  } catch {
    return response(res,503,{error_code:"verification_unconfirmed"});
  }
  if(!actor)return response(res,401,{error_code:"unauthorized"});
  if(req.headers["x-poggle-workspace"]!==actor.workspaceId)return response(res,400,{error_code:"workspace_mismatch"});
  try{
   if(method==="POST"){
    const input=await body(req);
    return response(res,200,{data:records?await store.append(actor,input):await store.record(actor,input)});
   }
   if(records&&url.searchParams.get("workspace")==="identity"&&url.searchParams.size===1)
    return response(res,200,{data:{workspace:actor.workspaceId}});
   const params=Object.fromEntries(url.searchParams);
   if(Object.keys(params).length!==url.searchParams.size)return response(res,400,{error_code:"duplicate_filter"});
   if(records){
    const f=filter.parse(params),rows=await store.history(actor.workspaceId,f);
    return response(res,f.revision&&!rows.length?404:200,f.revision&&!rows.length?{error_code:"not_found"}:{data:rows});
   }
   if(Object.keys(params).some(k=>k!=="run"&&k!=="before"))return response(res,400,{error_code:"invalid_filter"});
   return response(res,200,{data:await store.inspect(actor.workspaceId,params.run??"",Number(params.before??2147483647))});
  }catch(err){
   if(err instanceof RecordConflict)return response(res,409,{error_code:"record_conflict"});
   if(err instanceof SyntaxError||err instanceof ZodError||err instanceof RangeError)return response(res,400,{error_code:"invalid_request"});
   return response(res,records&&method==="POST"?503:400,{error_code:records&&method==="POST"?"save_unconfirmed":"checkpoint_refused"});
  }
 });
}
