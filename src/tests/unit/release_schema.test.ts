import {expect,it} from "vitest";
import {releaseBinding,missingMigrations,verifyReleaseSchema} from "../../../scripts/release_schema";
const project="abcdefghijklmnopqrst", api="https://"+project+".supabase.co";
it("accepts only exact project direct or pooler bindings",()=>{
 expect(releaseBinding(api,"postgresql://postgres:synthetic@db."+project+".supabase.co/postgres")).toBe(true);
 expect(releaseBinding(api,"postgresql://postgres."+project+":synthetic@aws-0-us-east-1.pooler.supabase.com/postgres")).toBe(true);
 for(const value of ["postgresql://postgres:synthetic@db.other.supabase.co/postgres",
  "postgresql://postgres."+project+":synthetic@pooler.supabase.com.attacker.invalid/postgres",
  "postgresql://postgres.other:synthetic@aws-0-us-east-1.pooler.supabase.com/postgres",undefined])
  expect(releaseBinding(api,value)).toBe(false);
});
it("rejects missing or foreign migration evidence",()=>{
 expect(missingMigrations(["20261216000001_assurance.sql","20261216000003_checked.sql"],["20261216000001"])).toEqual(["20261216000003"]);
 expect(()=>missingMigrations(["invalid.sql"],[])).toThrow();
});
it("refuses production preflight before attempting any connection if the project is not bound",async()=>{
 expect(await verifyReleaseSchema({NEXT_PUBLIC_SUPABASE_URL:api},[])).toEqual([
  "Records draft encryption key missing or invalid","Database connection is not proven to match the runtime project"]);
});
