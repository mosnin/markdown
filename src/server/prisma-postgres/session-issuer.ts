import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Database } from "./db";
import { reviewSessionDigest } from "./review-session";

const id = z.string().min(1).max(256);
export const pinsSchema = z.strictObject({workspace:z.uuid(),organization:id,installation:id});
const observation=z.strictObject({loginId:z.uuid(),reviewerId:id,clientId:id,grantId:id,
  observedAt:z.int().positive(),expiresAt:z.int().positive()});
export const loginBinding = observation.omit({observedAt:true,expiresAt:true});
const eventSchema = z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("logout"),loginId:z.uuid()}),
  observation.extend({action:z.literal("issue")}),
  observation.extend({action:z.literal("confirm")}),
]);
const issued = z.strictObject({status:z.literal("issued"),sessionId:z.uuid(),freshUntil:z.int().positive(),expiresAt:z.int().positive()});
const refused = z.strictObject({status:z.enum(["consumed","denied"])});

// Only authenticated upstream callbacks may supply events. The credential
// stays in memory and is returned once, after a confirmed commit.
export async function syncReviewLogin(db:Database,pins:z.infer<typeof pinsSchema>,input:unknown) {
  const parsed=eventSchema.safeParse(input);
  const scope=pinsSchema.safeParse(pins);
  if (!parsed.success || !scope.success) return {status:"invalid"} as const;
  const {workspace,organization,installation}=scope.data;
  const {loginId,...event}=parsed.data;
  const secret=event.action==="issue" ? randomBytes(32).toString("base64url") : null;
  const data=secret ? {...event,digest:reviewSessionDigest(secret)} : event;
  try {
    return await db.transaction(async sql=>{
      await sql.query("SET LOCAL ROLE poggle_session_issuer");
      const check=await sql.query<{safe:boolean}>(`
        SELECT to_regclass('poggle.session_observations') IS NOT NULL
          AND bool_and(NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole
          AND NOT EXISTS (SELECT 1 FROM pg_roles other_role
            WHERE other_role.rolname IN ('poggle_runtime','poggle_evaluation_writer','poggle_review_writer','poggle_authority_reader',
              'poggle_authority_publisher','poggle_dispatcher') AND pg_has_role(r.oid,other_role.oid,'MEMBER'))
          AND NOT has_schema_privilege(r.oid,'poggle','CREATE')
          AND NOT EXISTS (
            SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname='poggle' AND p.prosecdef AND p.proname<>'sync_review_login'
              AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
          AND NOT EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='poggle' AND c.relkind IN ('r','p','v','m') AND (
              pg_has_role(r.oid,c.relowner,'MEMBER')
              OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')
              OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE')
            )
          )) AS safe FROM pg_roles r WHERE r.rolname IN (current_user,session_user)`);
      if (check.rows[0]?.safe!==true) throw Error("Unsafe issuer");
      await sql.query("SELECT set_config('poggle.workspace_id',$1,true)",[workspace]);
      const result=await sql.query<{value:unknown}>(
        "SELECT poggle.sync_review_login($1,$2,$3,$4,$5) AS value",
        [workspace,organization,installation,loginId,JSON.stringify(data)]);
      const value=result.rows[0]?.value;
      const refusal=refused.safeParse(value);
      if (refusal.success) return refusal.data;
      if (event.action==="confirm")
        return z.strictObject({status:z.literal("confirmed"),freshUntil:z.int().positive()}).parse(value);
      if (!secret) return z.strictObject({status:z.literal("closed")}).parse(value);
      return {...issued.parse(value),secret};
    });
  } catch {
    return {status:"unconfirmed"} as const;
  }
}
