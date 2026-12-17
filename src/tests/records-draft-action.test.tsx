import { renderToStaticMarkup } from "react-dom/server";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import Records from "@/app/app/records/page";
import type {DraftFields,RevisionDraft} from "@/app/app/records/revision-draft";
import {RecordConflict} from "@/lib/records";

const f=vi.hoisted(()=>({
 id:"6231f23b-e0a3-4199-a2bf-2eabaecd521c",
 actor:"writer",workspace:"local",role:"member",authenticated:true,
 action:null as null|((data:FormData)=>Promise<{status:string}>),
 draft:null as null|{protectDraft:(input:{request:string;expected:number;fields:DraftFields})=>Promise<string|null>;recoverDraft:(envelope:string)=>Promise<RevisionDraft|null>},
 append:vi.fn(),head:3,
}));
vi.mock("@/server/auth/require_authenticated_user",()=>({
 requireAuthenticatedUser:async()=>({user:{id:"writer"},workspace:{id:"local",role:"member"}}),
}));
vi.mock("@/server/auth/get_request_context",()=>({
 getRequestContext:async()=>({isAuthenticated:f.authenticated,user:{id:f.actor},workspace:{id:f.workspace,role:f.role}}),
}));
vi.mock("@/server/services/records",()=>({
 history:async()=>[{id:f.id,origin:"custom",seq:f.head,kind:"study.v1",subject:"pilot",title:"Current",payload:{note:"Current result"}}],
 append:f.append,
}));
vi.mock("@/components/relay/topbar",()=>({Topbar:()=>null,Breadcrumb:()=>null}));
vi.mock("@/app/app/records/revision-form",()=>({
 RevisionForm:({saveAction,draft}:{saveAction:typeof f.action;draft:typeof f.draft})=>{f.action=saveAction;f.draft=draft;return null;},
}));
const request="26c4473e-4836-4d21-93d8-6baeaaf38989";
async function prepare(){
 renderToStaticMarkup(await Records({searchParams:Promise.resolve({id:f.id})}));
 expect(f.action).not.toBeNull();
}
function form(expected="2",req=request){
 const data=new FormData();
 for(const [k,v] of Object.entries({title:"Original",kind:"study.v1",subject:"pilot",note:"Original work",draft_expected:expected,draft_request:req}))data.set(k,v);
 return data;
}
beforeEach(()=>{f.actor="writer";f.workspace="local";f.role="member";f.authenticated=true;f.head=3;f.action=null;f.draft=null;f.append.mockReset()});
it("retries exact older revision and original identity rather than rebasing to current head",async()=>{
 await prepare();
 f.append.mockRejectedValueOnce(new RecordConflict("stale"));
 expect(await f.action!(form())).toEqual({status:"conflict"});
 expect(f.append).toHaveBeenCalledWith({workspaceId:"local",userId:"writer",clientId:null},
  {id:f.id,request,expected:2,kind:"study.v1",subject:"pilot",title:"Original",payload:{note:"Original work"}});
 f.append.mockResolvedValueOnce({});
 expect((await f.action!(form())).status).toBe("saved");
 expect(f.append.mock.calls[1]).toEqual(f.append.mock.calls[0]);
});
it.each(["actor","workspace","role","signedout"])("server denies %s change before append",async change=>{
 await prepare();
 if(change==="actor")f.actor="other";
 if(change==="workspace")f.workspace="other";
 if(change==="role")f.role="viewer";
 if(change==="signedout")f.authenticated=false;
 expect(await f.action!(form())).toEqual({status:"denied"});
 expect(f.append).not.toHaveBeenCalled();
});
it.each([["0",request],["4",request],["02",request],["2.0",request],["2","bad"]])("rejects invalid original revision or request",async(expected,req)=>{
 await prepare();
 expect(await f.action!(form(expected,req))).toEqual({status:"invalid"});
 expect(f.append).not.toHaveBeenCalled();
});

const fields:DraftFields={title:"Private original",kind:"study.v1",subject:"pilot",mode:"note",content:"Unsubmitted observation"};
const input={request,expected:2,fields};
afterEach(()=>vi.unstubAllEnvs());
function key(){vi.stubEnv("POGGLE_DRAFT_ENCRYPTION_KEY",Buffer.alloc(32,19).toString("base64"))}
it("protects and recovers the exact original without appending",async()=>{
 key();await prepare();const envelope=await f.draft!.protectDraft(input);
 expect(envelope).toMatch(/^v1\./);expect(envelope).not.toContain(fields.content);
 expect(await f.draft!.recoverDraft(envelope!)).toMatchObject({...input,scope:{workspace:"local",actor:"writer",record:f.id}});
 expect(await f.draft!.recoverDraft(envelope!+"a")).toBeNull();expect(f.append).not.toHaveBeenCalled();
});
it.each(["actor","workspace","role","signedout"])("denies both protection and recovery after %s changes",async change=>{
 key();await prepare();const envelope=await f.draft!.protectDraft(input);expect(envelope).not.toBeNull();
 if(change==="actor")f.actor="other";
 if(change==="workspace")f.workspace="other";
 if(change==="role")f.role="viewer";
 if(change==="signedout")f.authenticated=false;
 expect(await f.draft!.protectDraft(input)).toBeNull();expect(await f.draft!.recoverDraft(envelope!)).toBeNull();expect(f.append).not.toHaveBeenCalled();
});
it("fails closed without the key or with an invalid original revision",async()=>{
 key();await prepare();const envelope=await f.draft!.protectDraft(input);expect(envelope).not.toBeNull();
 for(const expected of [0,4,2.5])expect(await f.draft!.protectDraft({...input,expected})).toBeNull();
 vi.stubEnv("POGGLE_DRAFT_ENCRYPTION_KEY","");expect(await f.draft!.protectDraft(input)).toBeNull();expect(await f.draft!.recoverDraft(envelope!)).toBeNull();expect(f.append).not.toHaveBeenCalled();
});
