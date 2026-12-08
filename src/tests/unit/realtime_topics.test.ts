import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { REALTIME_TOPIC_KINDS, parseRealtimeTopic, privateChannel, realtimeTopic } from "@/lib/realtime/topics";

/**
 * Realtime goes through private channels whose topics the RLS policies on
 * realtime.messages understand. These checks keep the TypeScript side and the
 * SQL side naming the same topics, and keep every channel in the codebase
 * private and opened by the signed-in person's client.
 */

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATION = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261208000001_private_realtime_channels.sql"),
  "utf8",
);
const ID = "0f8e4a52-7c1d-4b3a-9e2f-5d6c7b8a9012";

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "tests" ? [] : walk(p);
    return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

describe("realtime topics", () => {
  it("are <prefix>:<uuid> and round-trip", () => {
    expect(realtimeTopic("noteCrdt", ID.toUpperCase())).toBe(`note_crdt:${ID}`);
    expect(parseRealtimeTopic(`operator_run:${ID}`)).toEqual({ kind: "operatorRun", id: ID });
    expect(parseRealtimeTopic(`note_crdt_awareness:${ID}`)).toEqual({ kind: "noteCrdtAwareness", id: ID });
    expect(parseRealtimeTopic(`unknown:${ID}`)).toBeNull();
    expect(parseRealtimeTopic("note_crdt:not-a-uuid")).toBeNull();
    expect(() => realtimeTopic("project", "run-1")).toThrow();
    expect(() => realtimeTopic("project", `${ID}:x`)).toThrow();
  });

  it("open private channels only", () => {
    const channel = vi.fn(() => ({}));
    privateChannel({ channel } as never, "notePresence", ID, { presence: { key: "u1" } });
    expect(channel).toHaveBeenCalledWith(`note_presence:${ID}`, { config: { presence: { key: "u1" }, private: true } });
  });

  it("are the topics the RLS policies resolve", () => {
    for (const prefix of Object.values(REALTIME_TOPIC_KINDS)) {
      expect(MIGRATION, `${prefix} in the migration`).toContain(`'${prefix}'`);
    }
    // Browsers write only to note edits and Yjs (broadcast) and to presence topics.
    expect(MIGRATION).toMatch(/v_kind IN \('note_edits', 'note_crdt'\) AND public\.can_write_workspace/);
    expect(MIGRATION).toMatch(
      /v_kind IN \('note_presence', 'note_crdt_awareness', 'branch_presence', 'branch_presence_list'\)/,
    );
    for (const policy of ["poggle_realtime_read", "poggle_realtime_write"]) {
      const at = MIGRATION.indexOf(`CREATE POLICY ${policy}`);
      expect(at).toBeGreaterThan(-1);
      const body = MIGRATION.slice(at, MIGRATION.indexOf(");", at));
      expect(body).toContain("TO authenticated");
      expect(body).toContain("public.identity_token_allowed()");
      expect(body).toContain("realtime.topic()");
    }
  });

  it("every channel in the app is private and the browser's come from the signed-in client", () => {
    const offenders: string[] = [];
    for (const file of walk(path.join(ROOT, "src"))) {
      if (file.endsWith(path.join("lib", "realtime", "topics.ts"))) continue;
      const src = fs.readFileSync(file, "utf8");
      if (/\.channel\(/.test(src)) offenders.push(`${path.relative(ROOT, file)} opens a channel directly`);
      if (/\.channel\(\s*`/.test(src)) offenders.push(`${path.relative(ROOT, file)} builds a topic by hand`);
      if (src.includes('from "@/lib/supabase/browser"') && /privateChannel|SupabaseYjsProvider/.test(src)) {
        offenders.push(`${path.relative(ROOT, file)} uses the cookie-only browser client for realtime`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
