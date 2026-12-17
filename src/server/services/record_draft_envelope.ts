import {createCipheriv,createDecipheriv,randomBytes} from "node:crypto";
import {decodeDraft,draftKey,encodeDraft,type DraftScope,type RevisionDraft} from "@/app/app/records/revision-draft";

const MAX_ENVELOPE = 46_000;
function secret(value: string | undefined): Buffer {
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) throw Error("Draft encryption unavailable");
  const key=Buffer.from(value,"base64");
  if (key.length!==32 || key.toString("base64")!==value) throw Error("Draft encryption unavailable");
  return key;
}
export function sealDraft(input: Omit<RevisionDraft,"version"|"expires">, keyValue: string | undefined, now = Date.now()) {
  const key=secret(keyValue);
  const raw=encodeDraft(input,now);
  const iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",key,iv);
  cipher.setAAD(Buffer.from("poggle.record-draft.envelope.v1:"+draftKey(input.scope)));
  const ciphertext=Buffer.concat([cipher.update(raw,"utf8"),cipher.final()]);
  return ["v1",iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),ciphertext.toString("base64url")].join(".");
}
export function openDraft(envelope:string, scope:DraftScope,keyValue:string|undefined,now=Date.now()):RevisionDraft|null {
  if(typeof envelope!=="string" || envelope.length>MAX_ENVELOPE) return null;
  try {
    const [version,iv,tag,data,...rest]=envelope.split(".");
    if(version!=="v1"||rest.length||!/^[A-Za-z0-9_-]{16}$/.test(iv??"")||
      !/^[A-Za-z0-9_-]{22}$/.test(tag??"")||!/^[A-Za-z0-9_-]+$/.test(data??""))return null;
    const bytes=[iv,tag,data].map(v=>Buffer.from(v,"base64url"));
    if(bytes.some((v,i)=>v.toString("base64url")!==[iv,tag,data][i]))return null;
    const decipher=createDecipheriv("aes-256-gcm",secret(keyValue),bytes[0]);
    decipher.setAAD(Buffer.from("poggle.record-draft.envelope.v1:"+draftKey(scope)));
    decipher.setAuthTag(bytes[1]);
    const raw=Buffer.concat([decipher.update(bytes[2]),decipher.final()]).toString("utf8");
    return decodeDraft(raw,scope,now);
  }catch{return null;}
}
