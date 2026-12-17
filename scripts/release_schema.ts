/**
 * Production promotion preflight. No writes, no credentials in logs.
 * An explicitly provided database connection must belong to the same
 * Supabase project as the runtime URL; foreign databases are refused.
 */
import { readdirSync } from "node:fs";
import { Client } from "pg";

export function releaseBinding(api: string | undefined, connection: string | undefined): boolean {
  if (!api || !connection) return false;
  try {
    const a = new URL(api), d = new URL(connection);
    const match = /^([a-z0-9]{20})\.supabase\.co$/.exec(a.hostname);
    if (!match || a.protocol !== "https:" || !["postgres:", "postgresql:"].includes(d.protocol)) return false;
    const ref = match[1];
    return d.hostname === "db." + ref + ".supabase.co" ||
      (d.hostname.endsWith(".pooler.supabase.com") && decodeURIComponent(d.username) === "postgres." + ref);
  } catch { return false; }
}
export function missingMigrations(files: string[], applied: string[]): string[] {
  const expected = files.map(f => /^(\d{14})_.+\.sql$/.exec(f)?.[1]).filter((v): v is string => !!v);
  if (expected.length !== files.length || new Set(expected).size !== expected.length)
    throw Error("Invalid migration inventory");
  const actual = new Set(applied);
  return expected.filter(v => !actual.has(v)).sort();
}
export async function verifyReleaseSchema(env: Record<string,string|undefined>, files: string[]) {
  const errors: string[] = [];
  const key = env.POGGLE_DRAFT_ENCRYPTION_KEY;
  if (!key || !/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key,"base64").toString("base64") !== key)
    errors.push("Records draft encryption key missing or invalid");
  if (!releaseBinding(env.NEXT_PUBLIC_SUPABASE_URL, env.POGGLE_RELEASE_DATABASE_URL))
    return [...errors,"Database connection is not proven to match the runtime project"];
  // TLS certificate validation and a read only transaction are mandatory.
  // Do not echo connection strings, provider errors, or query contents.
  const uri = new URL(env.POGGLE_RELEASE_DATABASE_URL!);
  if (["sslmode","sslcert","sslkey","sslrootcert"].some(k=>uri.searchParams.has(k)))
    return [...errors,"Connection TLS override is not allowed; use the trusted certificate configuration"];
  const client = new Client({connectionString:uri.toString(), ssl:{rejectUnauthorized:true},
    connectionTimeoutMillis:5000, statement_timeout:10000, query_timeout:12000});
  try {
    await client.connect();
    await client.query("begin read only");
    const history = await client.query<{version:string}>("select version from supabase_migrations.schema_migrations");
    for (const version of missingMigrations(files,history.rows.map(row=>row.version)))
      errors.push("Missing migration "+version);
    const catalog = await client.query<{schema_ok:boolean}>(
      "select to_regclass('public.record_entries') is not null and "+
      "to_regclass('public.record_history') is not null and "+
      "to_regclass('public.assurance_events') is not null and "+
      "to_regclass('public.record_notices') is not null and "+
      "to_regprocedure('public.append_session_events_checked(uuid,uuid,jsonb)') is not null and "+
      "has_function_privilege('service_role','public.append_session_events_checked(uuid,uuid,jsonb)','EXECUTE') and "+
      "not has_function_privilege('service_role','public.append_session_events(uuid,jsonb)','EXECUTE') as schema_ok");
    if (catalog.rows[0]?.schema_ok !== true) errors.push("Required relations or allocator privileges are unverified");
    await client.query("rollback");
  } catch { errors.push("Cannot verify production migration ledger and catalog"); }
  finally { await client.end().catch(()=>{}); }
  return errors;
}
async function main() {
  const files = readdirSync("supabase/migrations").filter(f=>f.endsWith(".sql"));
  const errors = await verifyReleaseSchema(process.env, files);
  if (errors.length) { for (const error of errors) console.error(error); process.exitCode=1; }
  else console.log("Release schema preflight passed");
}
if (process.argv[1]?.endsWith("/release_schema.ts")) void main().catch(()=>{
  console.error("Release schema preflight failed");process.exitCode=1;
});
