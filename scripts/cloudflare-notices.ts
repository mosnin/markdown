import { PgDatabase } from "../src/server/prisma-postgres/db";
import { VerificationStore } from "../src/server/prisma-postgres/verification";
import { dispatcherDatabase, dispatchCloudflareNotices } from "../src/server/prisma-postgres/cloudflare-notices";

async function main() {
  if (process.argv.length!==3 || process.argv[2]!=="--dispatch")
    throw Error("Explicit dispatch required");
  const db=new PgDatabase(process.env.POGGLE_PRISMA_DISPATCH_URL);
  try {
    const result=await dispatchCloudflareNotices(new VerificationStore(dispatcherDatabase(db)),{
      accountId:process.env.POGGLE_CF_ACCOUNT_ID, queueId:process.env.POGGLE_CF_QUEUE_ID,
      token:process.env.POGGLE_CF_QUEUE_TOKEN, workspace:process.env.POGGLE_CF_WORKSPACE,
      organization:process.env.POGGLE_CF_ORGANIZATION,
    });
    console.log(JSON.stringify(result));
    if (result.pending) process.exitCode=1;
  } finally {
    await db.close();
  }
}
void main().catch(()=>{
  console.error("Queue dispatch unavailable or unconfirmed");
  process.exitCode=1;
});
