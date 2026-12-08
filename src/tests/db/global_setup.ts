import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";

/**
 * Starts the throwaway PostgreSQL the database tests run against: a fresh
 * cluster with the Supabase scaffolding and every migration applied
 * (scripts/db_test.sh), stopped and deleted when the run ends.
 *
 * Only with POGGLE_DB_TESTS=1 (`pnpm test:db` sets it). Without it nothing
 * starts, and every database suite skips itself.
 */

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/db_test.sh");

export default function setup(project: TestProject) {
  if (process.env.POGGLE_DB_TESTS !== "1") {
    project.provide("databaseUrl", "");
    return;
  }
  // Under the system temp dir: when run as root the cluster is owned by an
  // unprivileged user, who must be able to reach it.
  const dir = path.join(os.tmpdir(), `poggle-db-${randomBytes(6).toString("hex")}`);
  const out = execFileSync("bash", [SCRIPT, "up", dir], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 180_000,
  });
  const url = out.trim().split("\n").pop() ?? "";
  if (!url.startsWith("postgresql://")) throw new Error(`db_test.sh did not print a URL: ${out}`);
  project.provide("databaseUrl", url);

  return () => {
    execFileSync("bash", [SCRIPT, "down", dir], { cwd: ROOT, stdio: "inherit", timeout: 60_000 });
  };
}
