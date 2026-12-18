import { describe, expect, it } from "vitest";
import { gradeDeterministic, MAX_GRADED_TEXT, parseGrader, type Grader } from "@/lib/evals/graders";
import { compileJsRegex } from "@/lib/evals/js_regex";
import { fakeModelGrader, guardedModelGrader, unconfiguredModelGrader } from "@/lib/evals/model_grader";

function grade(grader: unknown, output: unknown, expected?: unknown) {
  const g = parseGrader(grader, expected);
  if (!g.ok) throw new Error(g.error);
  return gradeDeterministic(g.grader, output).result;
}

describe("parseGrader", () => {
  it("reads expected alone as equals", () => {
    expect(parseGrader(undefined, "yes")).toEqual({ ok: true, grader: { kind: "equals", expected: "yes" } });
  });

  it("refuses a case with neither expected nor a grader", () => {
    expect(parseGrader(undefined)).toEqual({ ok: false, error: "a case needs expected or a grader" });
  });

  it("refuses an unknown kind, a pattern that does not compile and a schema it cannot check", () => {
    expect(parseGrader({ kind: "vibes" })).toMatchObject({ ok: false, error: "unknown grader kind: vibes" });
    expect(parseGrader({ kind: "regex", pattern: "(" })).toMatchObject({ ok: false });
    expect(parseGrader({ kind: "regex", pattern: "a".repeat(201) })).toMatchObject({ ok: false });
    expect(parseGrader({ kind: "regex", pattern: "a", flags: "g" })).toMatchObject({ ok: false });
  });

  it("fills an equals grader's expected from the case", () => {
    expect(parseGrader({ kind: "equals" }, 3)).toEqual({ ok: true, grader: { kind: "equals", expected: 3 } });
  });
});

describe("deterministic graders", () => {
  it("equals compares text trimmed, and values structurally", () => {
    expect(grade({ kind: "equals", expected: "Paris" }, " Paris\n")).toBe("pass");
    expect(grade({ kind: "equals", expected: "Paris" }, "paris")).toBe("fail");
    expect(grade({ kind: "equals", expected: "Paris", ignoreCase: true }, "paris")).toBe("pass");
    expect(grade({ kind: "equals", expected: { a: 1, b: [2, 3] } }, { b: [2, 3], a: 1 })).toBe("pass");
    expect(grade({ kind: "equals", expected: { a: 1 } }, '{"a":1}')).toBe("pass");
    expect(grade({ kind: "equals", expected: { a: 1 } }, { a: 2 })).toBe("fail");
  });

  it("contains finds text, optionally ignoring case", () => {
    expect(grade({ kind: "contains", expected: "refund" }, "We issued a refund.")).toBe("pass");
    expect(grade({ kind: "contains", expected: "Refund" }, "we issued a refund")).toBe("fail");
    expect(grade({ kind: "contains", expected: "Refund", ignoreCase: true }, "we issued a refund")).toBe("pass");
  });

  it("regex matches the output", () => {
    expect(grade({ kind: "regex", pattern: "^INV-\\d{4}$" }, "INV-2041")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^INV-\\d{4}$" }, "INV-20")).toBe("fail");
    expect(grade({ kind: "regex", pattern: "^inv", flags: "i" }, "INV-1")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^a.b$", flags: "s" }, "a\nb")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^b$", flags: "m" }, "a\nb")).toBe("pass");
  });

  it("regex reads JavaScript escapes RE2 spells differently", () => {
    expect(parseGrader({ kind: "regex", pattern: "^\\u0041$" })).toMatchObject({ ok: true });
    expect(grade({ kind: "regex", pattern: "^\\u0041$" }, "A")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^\\u{1F600}$", flags: "u" }, "\u{1F600}")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^[\\u0041-\\u0043]+$" }, "ABC")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^a\\cJb$" }, "a\nb")).toBe("pass");
  });

  it("regex \\s and \\S match the whitespace RegExp does", () => {
    expect(grade({ kind: "regex", pattern: "^\\s+$" }, " \u00a0\u2003\t")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^\\S+$" }, "a\u00a0b")).toBe("fail");
    expect(grade({ kind: "regex", pattern: "^\\S+$" }, "abc")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^[\\s,]+$" }, ",\u3000,")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^[^\\s]+$" }, "a\u00a0b")).toBe("fail");
    expect(grade({ kind: "regex", pattern: "^\\\\s$" }, "\\s")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^[\\S,]+$" }, "a,b")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^[\\S,]+$" }, "a\u00a0b")).toBe("fail");
  });

  it("regex lines end where RegExp's do", () => {
    expect(grade({ kind: "regex", pattern: "^ok$", flags: "m" }, "ok\r\nnext")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^next$", flags: "m" }, "ok\rnext")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^b$", flags: "m" }, "a\u2028b")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^ok$" }, "ok\r\n")).toBe("fail");
    expect(grade({ kind: "regex", pattern: "a.b" }, "a\rb")).toBe("fail");
    expect(grade({ kind: "regex", pattern: "a.b", flags: "s" }, "a\rb")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^[.$^]+$" }, ".$^")).toBe("pass");
  });

  it("regex counts UTF-16 code units without u, as RegExp does", () => {
    expect(grade({ kind: "regex", pattern: "^.{2}$" }, "\u{1F600}")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^.$" }, "\u{1F600}")).toBe("fail");
    expect(grade({ kind: "regex", pattern: "^.$", flags: "u" }, "\u{1F600}")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^\u{1F600}$" }, "\u{1F600}")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^\\uD83D\\uDE00$" }, "\u{1F600}")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]$" }, "\u{1F600}")).toBe("pass");
    expect(grade({ kind: "regex", pattern: "^caf\\u00e9 \\w+$" }, "caf\u00e9 ok")).toBe("pass");
  });

  it("regex answers as RegExp does, across flags", () => {
    // RegExp is the reference here; these patterns cannot stall it.
    const patterns = ["^ok$", "^\\s*ok\\s*$", "a.b", "^.{2}$", "[^\\s]+", "^[\\S,]+$", "\\bk\\b", "^[a-z]+$", "^[\\u2100-\\u2200]$", "[^k]", "^[@-\\uFFFF]+$", "\\uD83D\\uDE00", "ß", "^ᾀ$", "a{,2}", "[]", "[^]", "[\\d-x]", "^[^\\n]+$", "\\p{L}+", "^\\P{Lu}$", "^[^\\p{Lu}]$", "^[\\P{Lu}x]$", "^\\p{Script=Greek}+$", "^\\p{Lowercase_Letter}$", "^\\p{sc=Latn}\\P{White_Space}$"];
    const texts = ["ok", "ok\r\n", " ok\u00a0", "a\rb", "x\u2028y", "\u{1F600}", "\u212A", "k", "\u017F", "S", "ẞ", "ß", "ᾈ", "Θ", "ϴ", "a{,2}", "-", "\r\n", "a,b", "a", "A", "Ab", "θ"];
    const diffs: string[] = [];
    for (const pattern of patterns) {
      for (const flags of ["", "i", "m", "s", "u", "iu", "im", "imsu"]) {
        let reference: RegExp;
        try {
          reference = new RegExp(pattern, flags);
        } catch {
          continue;
        }
        const matcher = compileJsRegex(pattern, flags);
        if (!matcher) {
          diffs.push(`/${pattern}/${flags} refused`);
          continue;
        }
        for (const text of texts) {
          const got = matcher(text);
          if (got !== null && got !== reference.test(text)) diffs.push(`/${pattern}/${flags} on ${JSON.stringify(text)}`);
        }
      }
    }
    expect(diffs).toEqual([]);
  });

  it("regex says so when a pattern tells line ends apart and the output mixes them", () => {
    expect(grade({ kind: "regex", pattern: "^ok$\\r\\n^next$", flags: "m" }, "ok\r\nnext")).toBe("neutral");
    expect(grade({ kind: "regex", pattern: "^ok$\\n^next$", flags: "m" }, "ok\nnext")).toBe("pass");
  });

  it("regex runs in linear time, so a catastrophic pattern cannot stall a run", () => {
    // A backtracking engine takes about eight seconds on 28 characters here,
    // and doubles with each one more; the graded text may hold 20,000.
    const started = performance.now();
    expect(grade({ kind: "regex", pattern: "^(a+)+$" }, `${"a".repeat(28)}!`)).toBe("fail");
    expect(grade({ kind: "regex", pattern: "^(a+)+$" }, `${"a".repeat(MAX_GRADED_TEXT - 1)}!`)).toBe("fail");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("refuses a pattern that needs backtracking to run", () => {
    expect(parseGrader({ kind: "regex", pattern: "(a)\\1" })).toMatchObject({ ok: false });
    expect(parseGrader({ kind: "regex", pattern: "a(?=b)" })).toMatchObject({ ok: false });
  });

  it("json_schema checks objects and JSON text", () => {
    const schema = {
      type: "object",
      properties: { total: { type: "number" }, currency: { type: "string" } },
      required: ["total", "currency"],
    };
    expect(grade({ kind: "json_schema", schema }, { total: 12, currency: "EUR" })).toBe("pass");
    expect(grade({ kind: "json_schema", schema }, '{"total":12,"currency":"EUR"}')).toBe("pass");
    expect(grade({ kind: "json_schema", schema }, { total: "12", currency: "EUR" })).toBe("fail");
    expect(grade({ kind: "json_schema", schema }, "not json")).toBe("fail");
  });

  it("numeric allows an absolute or relative tolerance", () => {
    expect(grade({ kind: "numeric", expected: 10, tolerance: 0.5 }, 10.4)).toBe("pass");
    expect(grade({ kind: "numeric", expected: 10, tolerance: 0.5 }, "10.6")).toBe("fail");
    expect(grade({ kind: "numeric", expected: 200, tolerance: 0.05, relative: true }, 209)).toBe("pass");
    expect(grade({ kind: "numeric", expected: 200, tolerance: 0.05, relative: true }, 211)).toBe("fail");
    expect(grade({ kind: "numeric", expected: 0.3, tolerance: 0 }, 0.1 + 0.2)).toBe("pass");
    expect(grade({ kind: "numeric", expected: 1, tolerance: 0 }, "one")).toBe("fail");
  });

  it("a missing output and a model grader are neutral, never a pass", () => {
    expect(grade({ kind: "contains", expected: "x" }, undefined)).toBe("neutral");
    expect(gradeDeterministic({ kind: "model", rubric: "polite" } as Grader, "hi").result).toBe("neutral");
  });
});

describe("model grader port", () => {
  const req = { rubric: "polite", input: null, output: "hello" };

  it("answers neutral when no model is configured", async () => {
    expect((await unconfiguredModelGrader.grade(req)).result).toBe("neutral");
  });

  it("the fake decides deterministically", async () => {
    expect((await fakeModelGrader(() => true).grade(req)).result).toBe("pass");
    expect((await fakeModelGrader(() => false).grade(req)).result).toBe("fail");
    expect((await fakeModelGrader(() => null).grade(req)).result).toBe("neutral");
  });

  it("a thrown error or a slow answer becomes neutral", async () => {
    const broken = guardedModelGrader({ grade: async () => { throw new Error("down"); } });
    expect(await broken.grade(req)).toEqual({ result: "neutral", detail: "the model grader failed" });
    const slow = guardedModelGrader({ grade: () => new Promise(() => {}) }, 5);
    expect((await slow.grade(req)).detail).toBe("the model grader did not answer in time");
  });
});
