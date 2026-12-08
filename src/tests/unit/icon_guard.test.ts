/**
 * Guard: every icon in Poggle is a Jiggicon, and sparkle and lightning icons
 * are banned application wide.
 *
 * Icons come from `@/components/jiggicons` (rebuilt from jiggicons.icons.json
 * by scripts/sync-jiggicons.mjs) or the `jiggicons-react` runtime. This fails
 * `pnpm test` on:
 * 1. an import from any other icon library, outside the one BrandLogo file;
 * 2. a sparkle, magic, wand, lightning, zap, flash, thunder or bolt icon, in
 *    the manifest or in an import;
 * 3. the emoji ✨ ⚡ 🪄 🌟 💫 in app source.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const src = join(root, "src");

/** The one file allowed to draw vendor marks. None exists yet. */
const BRAND_LOGO = "components/brand/brand-logo.tsx";
const SKIP = ["tests/", "components/jiggicons/"];

const OTHER_ICON_LIBRARY =
  /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'](lucide-react(?:-native)?|@tabler\/[^"']+|@phosphor-icons\/[^"']+|react-icons(?:\/[^"']*)?|@heroicons\/[^"']+|@hugeicons\/[^"']+|hugeicons-react|@radix-ui\/react-icons|@expo\/vector-icons|@keyline-icons\/[^"']+|@remixicon\/[^"']+)["']/;
const BANNED_NAME = /sparkle|magic|wand|lightning|zap|flash|thunder|bolt/i;
const BANNED_EMOJI = /[✨⚡\u{1FA84}\u{1F31F}\u{1F4AB}]/u;
const ICON_SOURCE = /^(jiggicons(?:-react)?(?:\/.*)?|@\/components\/jiggicons(?:\/.*)?|\.{1,2}\/.*jiggicons.*)$/;

export function iconViolations(rel: string, source: string): string[] {
  const out: string[] = [];
  const lines = source.split("\n");
  lines.forEach((line, i) => {
    const lib = OTHER_ICON_LIBRARY.exec(line);
    if (lib && rel !== BRAND_LOGO) out.push(`${rel}:${i + 1}: imports ${lib[1]}; use @/components/jiggicons`);
    if (BANNED_EMOJI.test(line)) out.push(`${rel}:${i + 1}: banned emoji`);
  });
  for (const m of source.matchAll(/import\s+(?:type\s+)?(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g)) {
    const from = m[3]!;
    if (!ICON_SOURCE.test(from) && !OTHER_ICON_LIBRARY.test(`from "${from}"`)) continue;
    const names = [m[1] ?? "", ...(m[2] ?? "").split(",").map((n) => n.trim().split(/\s+as\s+/)[0]!)];
    for (const name of names) if (name && BANNED_NAME.test(name)) out.push(`${rel}: imports the banned icon ${name}`);
  }
  return out;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(tsx?|jsx?|mdx|css)$/.test(name) ? [p] : [];
  });
}

describe("icons are Jiggicons", () => {
  it("catches another icon library, a banned icon and a banned emoji", () => {
    expect(iconViolations("app/x.tsx", 'import { Check } from "lucide-react";')).toHaveLength(1);
    expect(iconViolations("app/x.tsx", 'import { Sparkles } from "@/components/jiggicons";')).toHaveLength(1);
    expect(iconViolations("app/x.tsx", 'const label = "New ✨";')).toHaveLength(1);
    expect(iconViolations("app/x.tsx", 'import { Check } from "@/components/jiggicons";')).toEqual([]);
  });

  it("app source uses no other icon set, no banned icon and no banned emoji", () => {
    const offenders = files(src)
      .map((f) => relative(src, f))
      .filter((rel) => !SKIP.some((s) => rel.startsWith(s)))
      .flatMap((rel) => iconViolations(rel, readFileSync(join(src, rel), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the manifest names no banned icon and the package has no other icon set", () => {
    const manifest = JSON.parse(readFileSync(join(root, "jiggicons.icons.json"), "utf8")) as { icons: string[] };
    expect(manifest.icons.filter((id) => BANNED_NAME.test(id))).toEqual([]);
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps).toContain("jiggicons-react");
    expect(deps.filter((d) => OTHER_ICON_LIBRARY.test(`from "${d}"`))).toEqual([]);
  });
});
