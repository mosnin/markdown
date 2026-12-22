import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

// No valid directory or network connection. Check the actual stdin boundary
// and suppress both the credential and the source on all failure paths.
it.each([
  ["missing switch",[], "{}"],
  ["unexpected argument",["--publish","extra"], "{}"],
  ["bad input",["--publish"], "{private-fixture"],
  ["oversized input",["--publish"], " ".repeat(1100001)+"{}"],
  ["invalid source",["--publish"], '{"private":"private-fixture"}'],
] as const)("refuses authority command with %s",(_name,args,input)=>{
  const result=spawnSync(process.execPath,["--import","tsx","scripts/prisma-authority.ts",...args],{
    input,encoding:"utf8",timeout:8000,
    env:{NODE_ENV:"test",PATH:process.env.PATH,POGGLE_AUTHORITY_DIRECT_URL:"postgresql://fixture:private-fixture@db.prisma.io/postgres?sslmode=require"},
  });
  expect(result.status).toBe(1);
  expect((result.stdout+result.stderr).trim()).toBe(_name==="invalid source"
    ? '{"outcome":"invalid"}' : "Authority publication refused or unconfirmed");
},10000);
