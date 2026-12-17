import { importPKCS8, SignJWT } from "jose";
import { decisionV1, evaluationHash, lifetime, receiptContext, receiptType } from "@/lib/evals/receipt";
import type { Actor } from "./verification";

export async function signDecision(organization:string, actor:Actor, result:unknown, required=false) {
  const {
    POGGLE_RECEIPT_PRIVATE_KEY:pem, POGGLE_RECEIPT_KID:kid, POGGLE_RECEIPT_ISSUER:iss,
    POGGLE_RECEIPT_AUDIENCE:aud, POGGLE_RECEIPT_ENVIRONMENT:environment,
  } = process.env;
  if (!required && [pem,kid,iss,aud,environment].every(v=>v===undefined)) return undefined;
  if (!pem || !kid?.trim() || kid.length > 256) throw Error("Receipt signing unavailable");
  try {
    const context = receiptContext.parse({
      iss,aud,environment,organization,actor:actor.userId,client_id:actor.clientId,
    });
    const key = await importPKCS8(pem,"EdDSA");
    const now = Math.floor(Date.now()/1000);
    return await new SignJWT({...context,v:1,decision_sha256:evaluationHash(decisionV1.parse(result))})
      .setProtectedHeader({alg:"EdDSA",typ:receiptType,kid})
      .setIssuedAt(now).setExpirationTime(now+lifetime).sign(key);
  } catch {
    // Configuration and key failures must never be reported as bad client input.
    throw Error("Receipt signing unavailable");
  }
}
