import {PgDatabase} from "../src/server/prisma-postgres/db";
import {verificationServer} from "../src/server/prisma-postgres/http";

const db=new PgDatabase(process.env.POGGLE_PRISMA_DATABASE_URL);
const port=Number(process.env.PORT??"8080");
if(!Number.isInteger(port)||port<1||port>65535)throw Error("Invalid port");
// Bind loopback by default; deploy only behind an authenticated TLS ingress.
const host=process.env.POGGLE_PRISMA_BIND_HOST??"127.0.0.1";
const server=verificationServer(db);
server.listen(port,host,()=>console.log("Poggle Prisma verification server listening"));
for(const signal of ["SIGINT","SIGTERM"] as const)process.on(signal,()=>server.close(()=>void db.close()));
