import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {PgDatabase} from "../src/server/prisma-postgres/db";

async function run(){
 if(process.argv.slice(2).join(" ")!=="--apply")throw Error("Explicit --apply required on the authorized Prisma database");
 const db=new PgDatabase(process.env.POGGLE_PRISMA_DIRECT_URL,true);
 try{
  const versions = ["0001_verification", "0002_evaluations", "0003_evaluation_authority", "0004_evaluation_reviews", "0005_submission_origin", "0006_local_authority", "0007_authority_publisher", "0008_review_sessions", "0009_session_issuer", "0010_session_freshness", "0011_review_writer", "0012_evaluation_writer", "0013_review_proof", "0014_review_keys", "0015_review_intent", "0016_review_impact"];
  const scripts = versions.map(version => {
    const sql = readFileSync(`prisma/migrations/${version}/migration.sql`, "utf8");
    return {version, sql, digest:createHash("sha256").update(sql).digest("hex")};
  });
  await db.transaction(async sql=>{
   await sql.query("select pg_advisory_xact_lock(71324001)");
   const current=(await sql.query<{ledger:string|null;schema:string|null}>("select to_regclass('poggle.schema_migrations')::text ledger,to_regnamespace('poggle')::text schema")).rows[0];
   if(current.schema && !current.ledger) throw Error("Unrecognized schema");
   const history = current.ledger
     ? (await sql.query<{version:string;sha256:string}>("select version,sha256 from poggle.schema_migrations order by version")).rows : [];
   if ((current.ledger && !history.length) || history.some((row,i) =>
     row.version !== scripts[i]?.version || row.sha256 !== scripts[i]?.digest)) throw Error("Migration ledger does not match");
   for (const script of scripts.slice(history.length)) {
     await sql.query(script.sql);
     if (script.version === versions[0])
       await sql.query("create table poggle.schema_migrations(version text primary key,sha256 text not null,applied_at timestamptz not null default now())");
     await sql.query("insert into poggle.schema_migrations(version,sha256) values($1,$2)",[script.version,script.digest]);
   }
  });
  console.log("Prisma verification schema verified");
 }finally{await db.close()}
}
void run().catch(()=>{console.error("Prisma migration refused or unconfirmed");process.exitCode=1});
