import { Pool } from "pg";
import { z } from "zod";

export interface SqlSession {
  query<T>(sql: string, params?: unknown[]): Promise<{rows:T[]}>;
}
export interface Database {
  transaction<T>(run: (sql: SqlSession)=>Promise<T>): Promise<T>;
}
export function prismaConnection(value: string | undefined, direct = false): string {
  if (!value) throw Error("Prisma Postgres connection is not configured");
  try {
    const url = new URL(value);
    if (!["postgres:","postgresql:"].includes(url.protocol) ||
        !(direct ? url.hostname==="db.prisma.io" : ["pooled.db.prisma.io","db.prisma.io"].includes(url.hostname)) ||
        (url.port && url.port !== "5432") || !url.username || !url.password ||
        url.searchParams.getAll("sslmode").length !== 1 || url.searchParams.get("sslmode") !== "require" ||
        [...url.searchParams.keys()].some(k=>k!=="sslmode") || url.hash)
      throw Error();
    // Explicit TLS certificate verification, not provider URL overrides.
    url.search = "";
    return url.toString();
  } catch { throw Error("Use the authorized Prisma Postgres TCP connection with sslmode=require"); }
}
export class UnsafeRuntimePrivileges extends Error {}

// Check effective grants on every checkout, including inherited and column grants.
// A pooled session can outlive both a role change and its subsequent repair.
const runtimeCheck = `
  WITH protected_tables(name) AS (
    VALUES ('workspaces'),('api_tokens'),('record_entries'),('assurance_events'),
           ('eval_revisions'),('eval_decisions'),('eval_reviews'),('review_proofs'),('review_keys'),('review_operators'),('authority_versions'),('authority_heads'),('authority_stops'),('authority_stop_history'),('review_sessions'),('session_issuers'),('review_logins'),('session_observations')
  )
  SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole
    AND NOT has_schema_privilege(current_user, 'poggle', 'CREATE')
    AND NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb)'),
        ('poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb)')
      ) AS entry(signature)
      WHERE has_function_privilege('poggle_runtime',signature,'EXECUTE')
        OR (has_function_privilege(current_user,signature,'EXECUTE') AND NOT EXISTS (
          SELECT 1 FROM pg_roles writer WHERE writer.rolname='poggle_evaluation_writer'
            AND pg_has_role(current_user,writer.oid,'USAGE')
            AND has_function_privilege(writer.oid,signature,'EXECUTE')))
    )
    AND NOT has_function_privilege(current_user,'poggle.sync_review_login(uuid,text,text,uuid,jsonb)','EXECUTE')
    AND NOT EXISTS (SELECT 1 FROM pg_roles issuer WHERE issuer.rolname='poggle_session_issuer' AND pg_has_role(current_user,issuer.oid,'MEMBER'))
    AND NOT has_function_privilege('poggle_runtime','poggle.review_session(uuid,text,boolean)','EXECUTE')
    AND NOT has_function_privilege('poggle_runtime','poggle.approval_continuity(uuid,uuid,text,text,jsonb)','EXECUTE')
    AND (NOT has_function_privilege(current_user,'poggle.approval_continuity(uuid,uuid,text,text,jsonb)','EXECUTE')
      OR EXISTS (SELECT 1 FROM pg_roles writer WHERE writer.rolname='poggle_review_writer'
        AND pg_has_role(current_user,writer.oid,'USAGE')))
    AND NOT has_function_privilege('poggle_runtime','poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)','EXECUTE')
    AND (NOT has_function_privilege(current_user,'poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)','EXECUTE')
      OR EXISTS (SELECT 1 FROM pg_roles writer WHERE writer.rolname='poggle_review_writer'
        AND pg_has_role(current_user,writer.oid,'USAGE')))
    AND NOT has_function_privilege('poggle_runtime','poggle.local_authority(uuid,boolean)','EXECUTE')
    AND NOT has_function_privilege(current_user,'poggle.publish_authority(uuid,bigint,bigint,jsonb)','EXECUTE')
    AND (SELECT count(*)=(SELECT count(*) FROM protected_tables) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname='poggle' AND c.relkind IN ('r','p')
           AND c.relname IN (SELECT name FROM protected_tables))
    AND NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='poggle' AND c.relkind IN ('r','p') AND (
        pg_has_role(current_user,c.relowner,'MEMBER')
        OR (c.relname IN (SELECT name FROM protected_tables) AND (
          NOT c.relrowsecurity OR NOT c.relforcerowsecurity
          OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
          OR has_any_column_privilege(current_user,c.oid,'UPDATE')
          OR (c.relname IN ('eval_revisions','eval_decisions') AND
              (has_any_column_privilege(current_user,c.oid,'INSERT')
                OR has_any_column_privilege('poggle_runtime',c.oid,'INSERT')))
          OR (c.relname IN ('review_proofs','review_keys','review_operators') AND (has_any_column_privilege(current_user,c.oid,'INSERT,SELECT')
              OR has_any_column_privilege('poggle_runtime',c.oid,'INSERT,SELECT')))
          OR (c.relname='eval_reviews' AND (
            has_any_column_privilege(current_user,c.oid,'INSERT')
            OR has_any_column_privilege('poggle_runtime',c.oid,'INSERT')
            OR has_column_privilege('poggle_runtime',c.oid,'reason','SELECT')))
          OR (c.relname IN ('authority_versions','authority_heads','authority_stops','authority_stop_history','review_sessions','session_issuers','review_logins','session_observations')
              AND has_any_column_privilege(current_user,c.oid,'INSERT,SELECT'))
          OR (c.relname IN ('workspaces','api_tokens')
              AND has_any_column_privilege(current_user,c.oid,'INSERT'))
        ))
      )
    ) AS safe FROM pg_roles r WHERE r.rolname=current_user`;

export class PgDatabase implements Database {
  private pool: Pool;
  private direct: boolean;
  constructor(connection: string | undefined, direct = false) {
    this.direct=direct;
    this.pool = new Pool({connectionString:prismaConnection(connection,direct),ssl:{rejectUnauthorized:true},
      max:5,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:10000});
  }
  async transaction<T>(run: (sql:SqlSession)=>Promise<T>):Promise<T>{
    const client=await this.pool.connect();
    let discard=false;
    try {
      await client.query("BEGIN");
      if(!this.direct){
        const r=await client.query(runtimeCheck);
        if(r.rows[0]?.safe!==true)throw new UnsafeRuntimePrivileges("Prisma runtime login has unsafe privileges");
      }
      const result=await run({query:async <R>(sql:string,params?:unknown[])=>{
        const result=await client.query(sql,params);
        return {rows:result.rows as R[]};
      }});
      await client.query("COMMIT");return result;
    } catch(error) {
      try{await client.query("ROLLBACK")}catch{discard=true}
      throw error;
    }finally{client.release(discard)}
  }
  close(){return this.pool.end()}
}
export async function scoped<T>(db:Database,workspace:string,run:(sql:SqlSession)=>Promise<T>,write=false) {
  z.uuid().parse(workspace);
  return db.transaction(async sql=>{
    await sql.query("select set_config('poggle.workspace_id',$1,true)",[workspace]);
    if(write) await sql.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[workspace]);
    const ws=await sql.query<{workspace_id:string}>("select workspace_id from poggle.workspaces where workspace_id=$1",[workspace]);
    if(ws.rows.length!==1)throw Error("Workspace is not provisioned");
    return run(sql);
  });
}
let current:PgDatabase|undefined;
export function prismaDatabase() {
  return current ??= new PgDatabase(process.env.POGGLE_PRISMA_DATABASE_URL);
}
export function isPrismaVerificationEnabled() {
  const value=process.env.POGGLE_VERIFICATION_STORE;
  if(value==="legacy")return false;
  if(value===undefined||value==="prisma")return true;
  throw Error("Invalid verification datastore");
}
