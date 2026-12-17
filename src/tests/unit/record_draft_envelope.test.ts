import {expect,it} from "vitest";
import {sealDraft,openDraft} from "@/server/services/record_draft_envelope";
const key=Buffer.alloc(32,9).toString("base64"), other=Buffer.alloc(32,7).toString("base64");
const scope={workspace:"w",actor:"a",record:"6231f23b-e0a3-4199-a2bf-2eabaecd521c"};
const item={scope,request:"26c4473e-4836-4d21-93d8-6baeaaf38989",expected:2,fields:{title:"Private finding",subject:"pilot",kind:"study.v1",mode:"note" as const,content:"Private original draft"}};
const now=1700000000000;
it("stores opaque authenticated ciphertext with unique randomness and restores exact original",()=>{
 const a=sealDraft(item,key,now),b=sealDraft(item,key,now);
 expect(a).not.toBe(b);
 expect(a).not.toContain("Private");
 expect(a).not.toContain(item.request);
 expect(openDraft(a,scope,key,now)).toMatchObject(item);
});
it.each([{...scope,actor:"b"},{...scope,workspace:"another"},{...scope,record:"bfc2b98e-fc6f-42a0-b270-c7a1b6b3d17d"}])("rejects foreign scope",s=>{
 expect(openDraft(sealDraft(item,key,now),s,key,now)).toBeNull();
});
it("rejects expiry, modified ciphertext, malformed envelope, wrong and missing key",()=>{
 const encrypted=sealDraft(item,key,now),parts=encrypted.split(".");
 parts[3]=(parts[3][0]==="A"?"B":"A")+parts[3].slice(1);
 for(const value of [parts.join("."),encrypted+".extra","{}","x".repeat(47000)])expect(openDraft(value,scope,key,now)).toBeNull();
 expect(openDraft(encrypted,scope,other,now)).toBeNull();
 expect(openDraft(encrypted,scope,undefined,now)).toBeNull();
 expect(openDraft(encrypted,scope,key,now+86400000)).toBeNull();
 expect(()=>sealDraft(item,undefined,now)).toThrow();
 expect(()=>sealDraft(item,"invalid",now)).toThrow();
});
