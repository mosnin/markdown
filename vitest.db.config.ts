import { resolve } from "path";
import { defineConfig } from "vitest/config";

/**
 * The database tests: `pnpm test:db`. Starts a throwaway PostgreSQL 16 with
 * every migration applied (src/tests/db/global_setup.ts, scripts/db_test.sh)
 * and runs src/tests/db one file at a time against it. Without
 * POGGLE_DB_TESTS=1 nothing starts and the suites skip.
 */
export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // Legacy suites are migration-source regression tests. Native suites explicitly test Prisma.
    env: { POGGLE_VERIFICATION_STORE: "legacy" },
    include: ["src/tests/db/**/*.test.ts"],
    globalSetup: ["src/tests/db/global_setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
    },
  },
});
