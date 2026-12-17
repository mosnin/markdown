import {expect,it} from "vitest";
import {decodeDraft,draftKey,encodeDraft,formDraftFields} from "@/app/app/records/revision-draft";

const scope={workspace:"workspace-a",actor:"actor-a",record:"6231f23b-e0a3-4199-a2bf-2eabaecd521c"};
const request="26c4473e-4836-4d21-93d8-6baeaaf38989";
const fields={title:"Original review",kind:"study.v1",subject:"pilot",mode:"note" as const,content:"original draft"};
const item={scope,request,expected:2,fields};
const now=1700000000000;
it("keeps exact request, original revision and incomplete user input without rebasing",()=>{
 const raw=encodeDraft(item,now);
 expect(decodeDraft(raw,scope,now+1000)).toMatchObject(item);
 expect(decodeDraft(encodeDraft({...item,fields:{...fields,title:"",content:""}},now),scope,now)).not.toBeNull();
});
it.each([{...scope,actor:"actor-b"},{...scope,workspace:"workspace-b"},{...scope,record:"bfc2b98e-fc6f-42a0-b270-c7a1b6b3d17d"}])("rejects foreign draft scope",other=>{
 expect(draftKey(other)).not.toBe(draftKey(scope));
 expect(decodeDraft(encodeDraft(item,now),other,now)).toBeNull();
});
it("rejects expired, malformed, oversized, future and invalid drafts",()=>{
 const raw=encodeDraft(item,now);
 for(const value of ["{","{}", "x".repeat(33000),raw.replace(request,"invalid"),raw.replace('"expected":2','"expected":0'),raw.replace('"version":1','"version":2')])expect(decodeDraft(value,scope,now)).toBeNull();
 expect(decodeDraft(raw,scope,now+86400000)).toBeNull();
 expect(decodeDraft(raw,scope,now-1)).toBeNull();
 expect(()=>encodeDraft({...item,fields:{...fields,content:"😀".repeat(8192)}},now)).toThrow();
});
it("captures only the intended form fields and original content mode",()=>{
 const f=new FormData();
 for(const [k,v] of Object.entries({title:"Title",kind:"study.v1",subject:"pilot",payload:'{"x":1}',secret:"omit"}))f.set(k,v);
 expect(formDraftFields(f)).toEqual({title:"Title",kind:"study.v1",subject:"pilot",mode:"payload",content:'{"x":1}'});
});
