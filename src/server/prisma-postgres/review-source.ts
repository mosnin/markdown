import { KeyObject, randomBytes, verify } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import type { Database } from "./db";
import { loginBinding, pinsSchema, syncReviewLogin } from "./session-issuer";

const request = z.strictObject({
  scope: pinsSchema,
  login: loginBinding,
  action: z.enum(["issue", "confirm"]),
});
type Request = z.infer<typeof request>;
export type ReviewChallenge = Readonly<Request["scope"] & Request["login"] & {
  action: Request["action"];
  nonce: string;
}>;
type Probe = (challenge: ReviewChallenge, signal: AbortSignal) => Promise<unknown>;
const epoch = z.int().positive().max(999999999999);
const response = z.strictObject({
  state: z.enum(["active", "closed"]),
  observedAt: epoch,
  expiresAt: epoch.nullable(),
  signature: z.string().length(86).regex(/^[A-Za-z0-9_-]+$/),
});
const budgetMs = 2000;

async function observe(c: ReviewChallenge, key: KeyObject, probe: Probe) {
  const controller = new AbortController();
  const start = performance.now();
  const sent = Math.floor(Date.now() / 1000);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!(key instanceof KeyObject) || key.type !== "public" || key.asymmetricKeyType !== "ed25519")
      return "configuration";
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(Error("Source timeout"));
        controller.abort();
      }, budgetMs);
    });
    const reply = response.safeParse(await Promise.race([probe(c, controller.signal), timeout]));
    if (!reply.success) return "proof";
    const {state, observedAt, expiresAt, signature} = reply.data;
    const bytes = Buffer.from(signature, "base64url");
    const message = JSON.stringify([
      "poggle.review.source.v1", c.nonce, c.action, c.workspace, c.organization,
      c.installation, c.loginId, c.reviewerId, c.clientId, c.grantId, state, observedAt, expiresAt,
    ]);
    if (bytes.toString("base64url") !== signature || !verify(null, Buffer.from(message), key, bytes))
      return "proof";
    const now = Math.floor(Date.now() / 1000);
    if (performance.now() - start >= budgetMs || observedAt < sent || observedAt > now || now - observedAt > 2)
      return "clock";
    if (state === "closed") return expiresAt === null ? "revoked" : "proof";
    if (expiresAt === null || expiresAt <= now) return "expired";
    return {observedAt, expiresAt};
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

// One trusted service call per observation. The transport never receives the
// DB handle or session secret and cannot select a different logout target.
export async function checkReviewLogin(db: Database, target: Request, key: KeyObject, probe: Probe) {
  const parsed = request.safeParse(target);
  if (!parsed.success) return {status:"stop_required", reason:"configuration"} as const;
  const {scope, login, action} = parsed.data;
  const challenge = Object.freeze({...scope, ...login, action, nonce:randomBytes(32).toString("base64url")});
  const proof = await observe(challenge, key, probe);
  if (typeof proof !== "string") {
    const result = await syncReviewLogin(db, scope, {...login, action, ...proof});
    if (result.status === "issued" || result.status === "confirmed") return result;
  }
  // Includes a lost commit response. Never retry issue to recover a secret.
  const reason = typeof proof === "string" ? proof : "issuer";
  const closure = await syncReviewLogin(db, scope, {action:"logout", loginId:login.loginId});
  return closure.status === "closed"
    ? {status:"closed", reason} as const
    : {status:"stop_required", reason} as const;
}
