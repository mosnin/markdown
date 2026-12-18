import { z } from "zod";
import type { Database } from "./db";
import type { VerificationStore } from "./verification";

const resource = z.string().regex(/^[0-9a-f]{32}$/);
const destination = z.strictObject({
  accountId:resource, queueId:resource, token:z.string().min(1).regex(/^[!-~]+$/),
  workspace:z.uuid(), organization:z.string().min(1).max(128).regex(/\S/),
});
const accepted = z.object({success:z.literal(true),errors:z.array(z.unknown()).max(0).optional()});
const origin = z.enum(["custom","assurance","state_check","drift","verification"]);
type Outbox = Pick<VerificationStore,"claimNotices"|"acknowledgeNotice">;
type Send = (url:string,options:RequestInit)=>Promise<Response>;

// Restrict each transaction even if the connection pool reuses a login.
export function dispatcherDatabase(db:Database):Database {
  return {transaction:run=>db.transaction(async sql=>{
    await sql.query("SET LOCAL ROLE poggle_dispatcher");
    const result=await sql.query<{safe:boolean}>(`
      SELECT NOT has_any_column_privilege(current_user,'poggle.api_tokens','SELECT')
        AND NOT has_any_column_privilege(current_user,'poggle.eval_decisions','SELECT,INSERT')
        AND NOT has_any_column_privilege(current_user,'poggle.eval_revisions','INSERT')
        AND NOT has_any_column_privilege(current_user,'poggle.eval_reviews','SELECT')
        AND NOT has_function_privilege(current_user,'poggle.sync_review_login(uuid,text,text,uuid,jsonb)','EXECUTE')
        AND NOT EXISTS (SELECT 1 FROM pg_roles issuer WHERE issuer.rolname='poggle_session_issuer' AND pg_has_role(current_user,issuer.oid,'MEMBER'))
        AND NOT has_any_column_privilege(current_user,'poggle.session_issuers','SELECT,INSERT,UPDATE')
        AND NOT has_any_column_privilege(current_user,'poggle.session_observations','SELECT,INSERT,UPDATE')
        AND NOT has_any_column_privilege(current_user,'poggle.review_logins','SELECT,INSERT,UPDATE')
        AND NOT has_function_privilege(current_user,'poggle.review_session(uuid,text,boolean)','EXECUTE')
        AND NOT has_function_privilege(current_user,'poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb)','EXECUTE')
        AND NOT has_function_privilege(current_user,'poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb)','EXECUTE')
        AND NOT has_function_privilege(current_user,'poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)','EXECUTE')
        AND NOT has_any_column_privilege(current_user,'poggle.review_sessions','SELECT,INSERT,UPDATE')
        AND NOT has_function_privilege(current_user,'poggle.local_authority(uuid,boolean)','EXECUTE')
        AND NOT has_function_privilege(current_user,'poggle.publish_authority(uuid,bigint,bigint,jsonb)','EXECUTE')
        AND NOT has_any_column_privilege(current_user,'poggle.authority_versions','SELECT')
        AND NOT has_any_column_privilege(current_user,'poggle.authority_heads','SELECT')
        AND NOT has_any_column_privilege(current_user,'poggle.authority_stops','SELECT')
        AND NOT has_any_column_privilege(current_user,'poggle.authority_stop_history','SELECT')
        AND NOT has_any_column_privilege(current_user,'poggle.workspaces','UPDATE')
        AND NOT has_any_column_privilege(current_user,'poggle.outbox','INSERT') AS safe`);
    if (result.rows[0]?.safe!==true) throw Error("Unsafe queue role");
    return run(sql);
  })};
}

// A queue acknowledgement confirms ingestion only. A lost response, a crash
// or a lost lease can enqueue the same event again. Consumers deduplicate on
// (workspace_id,event_id) and always reauthorize the subsequent read.
export async function dispatchCloudflareNotices(store:Outbox, config:unknown, send:Send=fetch) {
  const parsed=destination.safeParse(config);
  if (!parsed.success) throw Error("Invalid Cloudflare queue destination");
  const {accountId,queueId,workspace,organization,token}=parsed.data;
  const url=`https://api.cloudflare.com/client/v4/accounts/${accountId}/queues/${queueId}/messages`;
  const rows=await store.claimNotices(workspace,4,60,organization);
  const results=await Promise.all(rows.map(async row=>{
    if (row.organization!==organization) return false;
    try {
      const body={version:1,event_id:z.uuid().parse(row.id),workspace_id:workspace,origin:origin.parse(row.origin)};
      const response=await send(url,{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(5000),
        headers:{authorization:"Bearer "+token,"content-type":"application/json"},
        body:JSON.stringify({content_type:"json",body}),
      });
      if (response.status!==200) {
        await response.body?.cancel();
        return false;
      }
      if (!accepted.safeParse(await response.json()).success) return false;
      return await store.acknowledgeNotice(workspace,row.id,row.lease_id);
    } catch {
      // Never echo an exception containing a bearer, an upstream body or a row.
      return false;
    }
  }));
  const confirmed=results.filter(Boolean).length;
  return {claimed:rows.length,confirmed,pending:rows.length-confirmed};
}
