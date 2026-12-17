import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {PgDatabase} from "../src/server/prisma-postgres/db";

async function run(){
 if(process.argv.slice(2).join(" ")!=="--apply")throw Error("Explicit --apply required on the authorized Prisma database");
 const db=new PgDatabase(process.env.POGGLE_PRISMA_DIRECT_URL,true);
 try{
  const migration=readFileSync("prisma/migrations/0001_verification/migration.sql","utf8");
  const digest=createHash("sha256").update(migration).digest("hex");
  await db.transaction(async sql=>{
   await sql.query("select pg_advisory_xact_lock(71324001)");
   const current=(await sql.query<{ledger:string|null;schema:string|null}>("select to_regclass('poggle.schema_migrations')::text ledger,to_regnamespace('poggle')::text schema")).rows[0];
   if(current.ledger){
    const prior=(await sql.query<{sha256:string}>("select sha256 from poggle.schema_migrations where version='0001_verification'")).rows[0];
    if(prior?.sha256!==digest)throw Error("Migration ledger does not match");
    return;
   }
   if(current.schema)throw Error("Existing schema has no recognized migration history");
   await sql.query(migration);
   await sql.query("create table poggle.schema_migrations(version text primary key,sha256 text not null,applied_at timestamptz not null default now())");
   await sql.query("insert into poggle.schema_migrations(version,sha256) values($1,$2)",["0001_verification",digest]);
  });
  console.log("Prisma verification schema verified");
 }finally{await db.close()}
}
void run().catch(()=>{console.error("Prisma migration refused or unconfirmed");process.exitCode=1});
