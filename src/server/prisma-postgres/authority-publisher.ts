import { z } from "zod";
import type { Database } from "./db";
import { authorityDocument } from "./local-authority";

const revision = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(s=>s.length<19 || s<="9223372036854775807");
const source = z.strictObject({
  expected:revision, revision,
  document:authorityDocument.required({observedAt:true}),
});
const status = z.enum(["published","replayed","invalid","unbound","conflict","stale"]);
type Pins = {workspace:string; organization:string; installation:string};

// Suspended principals, expired grants and revocations must be publishable.
// Check references without requiring the current holder to be eligible.
function coherent(d:z.infer<typeof authorityDocument>) {
  const names=new Set<string>();
  const people=new Set(d.principals.map(p=>p.id));
  for (const person of d.principals) {
    for (const name of [person.id,...person.aliases]) {
      if (names.has(name)) return false;
      names.add(name);
    }
  }
  const grants=new Map(d.grants.map(g=>[g.id,g]));
  if (grants.size!==d.grants.length) return false;
  for (const grant of d.grants) {
    const seen=new Set<string>();
    let next:string|null=grant.id;
    while (next!==null) {
      const row=grants.get(next);
      if (!row || !people.has(row.holder) || seen.has(row.holder) || seen.size>=65 ||
          row.expiresAt<=row.notBefore) return false;
      seen.add(row.holder);
      next=row.parent;
    }
  }
  const operations=new Set<string>();
  for (const op of d.operations) {
    const key=op.operation.toLowerCase();
    if (operations.has(key) || !grants.has(op.submitterGrant)) return false;
    operations.add(key);
    for (const c of op.contributors) {
      const path=[c.principal,...c.ancestors];
      if (new Set(path).size!==path.length || path.some(id=>!people.has(id))) return false;
    }
  }
  return true;
}

// Input is a complete, trusted upstream observation. Revision is its source
// sequence, never a locally incremented retry counter. Pins are server config.
export async function publishAuthority(db:Database,pins:Pins,input:unknown) {
  const parsed=source.safeParse(input);
  if (!parsed.success) return "invalid";
  const {expected,revision,document:d}=parsed.data;
  if (d.workspace!==pins.workspace || d.organization!==pins.organization ||
      d.installation!==pins.installation) return "unbound";
  if (BigInt(revision)<=BigInt(expected) || !coherent(d)) return "invalid";
  const body=JSON.stringify(d);
  if (Buffer.byteLength(body)>1048576) return "invalid";
  try {
    return await db.transaction(async sql=>{
      await sql.query("SET LOCAL ROLE poggle_authority_publisher");
      const check=await sql.query<{safe:boolean}>(`
        SELECT bool_and(NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole
          AND NOT has_schema_privilege(r.oid,'poggle','CREATE')
          AND NOT has_function_privilege(r.oid,'poggle.sync_review_login(uuid,text,text,uuid,jsonb)','EXECUTE')
          AND NOT EXISTS (SELECT 1 FROM pg_roles issuer WHERE issuer.rolname='poggle_session_issuer' AND pg_has_role(r.oid,issuer.oid,'MEMBER'))
          AND NOT has_function_privilege(r.oid,'poggle.review_session(uuid,text,boolean)','EXECUTE')
          AND NOT has_function_privilege(r.oid,'poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb)','EXECUTE')
          AND NOT has_function_privilege(r.oid,'poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb)','EXECUTE')
          AND NOT has_function_privilege(r.oid,'poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)','EXECUTE')
          AND NOT has_function_privilege(r.oid,'poggle.local_authority(uuid,boolean)','EXECUTE')
          AND NOT EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='poggle' AND c.relkind IN ('r','p','v','m') AND (
              pg_has_role(r.oid,c.relowner,'MEMBER')
              OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')
              OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE')
            )
          )) AS safe FROM pg_roles r WHERE r.rolname IN (current_user,session_user)`);
      if (check.rows[0]?.safe!==true) throw Error("Unsafe publisher");
      await sql.query("SELECT set_config('poggle.workspace_id',$1,true)",[d.workspace]);
      const result=await sql.query<{outcome:string}>(
        "SELECT poggle.publish_authority($1,$2,$3,$4) AS outcome",[d.workspace,expected,revision,body]);
      return status.parse(result.rows[0]?.outcome);
    });
  } catch {
    return "unconfirmed";
  }
}
