import { PgDatabase } from "../src/server/prisma-postgres/db";
import { publishAuthority } from "../src/server/prisma-postgres/authority-publisher";

async function main() {
  if (process.argv.length!==3 || process.argv[2]!=="--publish" || process.stdin.isTTY)
    throw Error("Explicit noninteractive publication required");
  const chunks:Buffer[]=[];
  let size=0;
  for await (const chunk of process.stdin) {
    size+=chunk.length;
    if (size>1100000) throw Error("Input too large");
    chunks.push(chunk);
  }
  const input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
  const db=new PgDatabase(process.env.POGGLE_AUTHORITY_DIRECT_URL,true);
  try {
    const outcome=await publishAuthority(db,{
      workspace:process.env.POGGLE_AUTHORITY_WORKSPACE??"",
      organization:process.env.POGGLE_AUTHORITY_ORGANIZATION??"",
      installation:process.env.POGGLE_AUTHORITY_INSTALLATION??"",
    },input);
    // A replay confirms history only. Do not report it as a fresh sync.
    console.log(JSON.stringify({outcome}));
    if (outcome!=="published") process.exitCode=outcome==="replayed"?2:1;
  } finally {await db.close()}
}
void main().catch(()=>{
  console.error("Authority publication refused or unconfirmed");
  process.exitCode=1;
});
