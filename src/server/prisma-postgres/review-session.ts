import { createHash } from "node:crypto";
import { z } from "zod";
import type { ReviewBinding } from "@/lib/evals/review-eligibility";
import type { SqlSession } from "./db";

export type ReviewerIdentity = ReviewBinding & { grantId:string; clientId:string };
export type ReviewerSession = ReviewerIdentity & { secret:string };

export function reviewSessionDigest(secret:string) {
  if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
      Buffer.from(secret,"base64url").toString("base64url") !== secret)
    throw Error("Invalid review session");
  return createHash("sha256").update("poggle.review.session.v1\0").update(secret).digest("hex");
}

const row = z.strictObject({
  sessionId:z.uuid(), organization:z.string(), installation:z.string(),
  reviewerId:z.string(), clientId:z.string(), grantId:z.string(), expiresAt:z.int().positive(),
});

// Caller supplies expected server pins. The server must independently confirm
// the credential before inspecting a decision. Never hash the bearer into audit data.
export async function confirmSession(
  sql:SqlSession, expected:ReviewerIdentity, secret:string, lock:boolean,
) {
  const {rows} = await sql.query<{value:unknown}>(
    "SELECT poggle.review_session($1,$2,$3) AS value",
    [expected.pins.workspace,reviewSessionDigest(secret),lock]);
  const session = row.parse(rows[0]?.value);
  if (rows.length !== 1 || session.organization !== expected.pins.organization ||
      session.installation !== expected.installation || session.reviewerId !== expected.reviewerId ||
      session.clientId !== expected.clientId || session.grantId !== expected.grantId)
    throw Error("Unconfirmed review session");
  return session;
}
