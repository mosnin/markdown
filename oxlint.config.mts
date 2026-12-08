import { defineConfig } from "oxlint";
import outtrue, { withBaseline } from "outtrue";
import baseline from "./lint/design-system-baseline.json" with { type: "json" };

// Design-system rules (outtrue's recommended set) and nothing else:
// correctness and style stay with ESLint. The baseline holds the violations
// that predate these rules. A file may not go over its count, and a file under
// its count fails until the count is lowered, so the baseline only shrinks.
// After fixing violations, rewrite it with `pnpm lint:ds:baseline`.
export default defineConfig(
  withBaseline(
    {
      jsPlugins: [{ name: "design-system", specifier: "outtrue" }],
      categories: { correctness: "off" },
      ignorePatterns: ["src/tests/**", "e2e/**", "scripts/**", "workers/**", "agent/**", "cli/**", "supabase/**", "src/components/jiggicons/**"],
      settings: {
        "design-system": {
          primitives: "src/components/ui",
        },
      },
      rules: {
        ...outtrue.configs.recommended.rules,
        // globals.css remaps the numeric spacing utilities to the 4pt scale
        // (p-4 is 8px, p-6 is 16px), which no-raw-values cannot express: its
        // 4px per step would name the wrong class and `--fix` would halve the
        // value. A step no pixel value divides keeps the rule reporting raw
        // lengths and colors without naming a replacement.
        "design-system/no-raw-values": ["error", { spacing: 1e9 }],
        // Jiggicons are the layer below the primitives, and the icon library
        // whose icon-only buttons need a name.
        "design-system/one-way-imports": ["error", { layers: ["src/components/jiggicons", "src/components/ui", "src/components", "src/app"] }],
        "design-system/icon-button-label": ["error", { libraries: ["@/components/jiggicons", "jiggicons-react"] }],
      },
    },
    baseline,
  ),
);
