import {readFileSync,statSync} from "node:fs";
import {PgDatabase} from "../src/server/prisma-postgres/db";
import {stageBox} from "./stage-build-box";

async function run(){
 const [flag,file,digest,organization,owner,...extra]=process.argv.slice(2);
 if(flag!=="--stage"||extra.length||!file||!digest||!/^([a-f0-9]{64})$/.test(digest)||
    !/^org_[A-Za-z0-9_]+$/.test(organization||"")||!/^usr_[A-Za-z0-9_]+$/.test(owner||"")||
    statSync(file).size>25*1024*1024)throw Error("Invalid arguments");
 const archive=readFileSync(file);
 const db=new PgDatabase(process.env.POGGLE_PRISMA_DIRECT_URL,true);
 try{
  const result=await db.transaction(async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(71324001)");
    const migration=await tx.query("SELECT 1 FROM poggle.schema_migrations WHERE version='0016_review_impact'");
    if(!migration.rows.length)throw Error("Apply verified migrations first");
    const current=await tx.query("SELECT 1 FROM pg_namespace WHERE nspname='poggle_recovery'");
    if(!current.rows.length)await tx.query(readFileSync("prisma/recovery/build-box.sql","utf8"));
    return stageBox(tx,archive,digest,organization,owner);
  });
  console.log(JSON.stringify(result));
 }finally{await db.close()}
}
void run().catch(()=>{console.error("Poggle box staging refused or unconfirmed. Verify the target, archive and owner before retry.");process.exitCode=1});
