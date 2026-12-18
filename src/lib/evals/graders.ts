import { RE2JS } from "re2js";
import { z } from "zod";

/**
 * Graders: how one case of an eval suite decides whether an output is right.
 *
 * Deterministic checks come first and do not need anything but the output:
 * equals, contains, regex, a JSON schema and a number within a tolerance. A
 * `model` grader asks a model to judge against a rubric, through the
 * provider-neutral port in ./model_grader.ts; with no model configured it
 * answers `neutral`, never a guess.
 *
 * A case's result uses the vocabulary of Operate's gates (src/lib/gate.ts in
 * the Operate repository): `pass`, `fail`, or `neutral` when the check could
 * not be made. Pure, so the API, the MCP tool and the tests run the same code.
 *
 * The vocabulary is closed and is a boundary: agents write suites, so
 * `parseGrader` drops anything it does not enumerate.
 */

export type CaseResult = "pass" | "fail" | "neutral";

export type Grading = { result: CaseResult; detail: string };

export const GRADER_KINDS = ["equals", "contains", "regex", "json_schema", "numeric", "model"] as const;
export type GraderKind = (typeof GRADER_KINDS)[number];

/** Patterns are short and run over bounded text, so a hostile one stays cheap. */
export const MAX_PATTERN_LENGTH = 200;
export const MAX_GRADED_TEXT = 20_000;

const Equals = z.object({ kind: z.literal("equals"), expected: z.unknown().optional(), ignoreCase: z.boolean().optional() });
const Contains = z.object({
  kind: z.literal("contains"),
  expected: z.string().min(1).max(2_000),
  ignoreCase: z.boolean().optional(),
});
const Regex = z.object({
  kind: z.literal("regex"),
  pattern: z.string().min(1).max(MAX_PATTERN_LENGTH),
  flags: z.string().regex(/^[imsu]{0,4}$/).optional(),
});
const JsonSchema = z.object({ kind: z.literal("json_schema"), schema: z.record(z.string(), z.unknown()) });
const Numeric = z.object({
  kind: z.literal("numeric"),
  expected: z.number().finite(),
  tolerance: z.number().finite().min(0).default(0),
  relative: z.boolean().optional(),
});
const Model = z.object({ kind: z.literal("model"), rubric: z.string().min(1).max(4_000) });

export const Grader = z.discriminatedUnion("kind", [Equals, Contains, Regex, JsonSchema, Numeric, Model]);
export type Grader = z.infer<typeof Grader>;

/**
 * A case's grader. A case may give only `expected`, which means equals. A
 * grader that cannot run (an invalid regex or schema) is refused here, when
 * the case is written, rather than failing every run later.
 */
export function parseGrader(
  grader: unknown,
  expected?: unknown,
): { ok: true; grader: Grader } | { ok: false; error: string } {
  if (grader === undefined || grader === null) {
    if (expected === undefined) return { ok: false, error: "a case needs expected or a grader" };
    return { ok: true, grader: { kind: "equals", expected } };
  }
  const parsed = Grader.safeParse(grader);
  if (!parsed.success) {
    const kind = (grader as { kind?: unknown } | null)?.kind;
    return {
      ok: false,
      error:
        typeof kind === "string" && !(GRADER_KINDS as readonly string[]).includes(kind)
          ? `unknown grader kind: ${kind.slice(0, 40)}`
          : `invalid grader: ${parsed.error.issues[0]?.message ?? "unreadable"}`,
    };
  }
  const g = parsed.data;
  if (g.kind === "equals" && g.expected === undefined) {
    if (expected === undefined) return { ok: false, error: "equals needs expected" };
    return { ok: true, grader: { ...g, expected } };
  }
  if (g.kind === "regex" && !compilePattern(g.pattern, g.flags)) {
    return { ok: false, error: "invalid grader: the pattern does not compile" };
  }
  if (g.kind === "json_schema") {
    try {
      z.fromJSONSchema(g.schema as Parameters<typeof z.fromJSONSchema>[0]);
    } catch {
      return { ok: false, error: "invalid grader: the schema is not one Poggle can check" };
    }
  }
  return { ok: true, grader: g };
}

/**
 * A grader's pattern, compiled by RE2, which matches in time linear in the
 * text. Patterns are written by whoever authors a suite, so the backtracking
 * engine behind RegExp would let one pattern stall a run for as long as it
 * likes. RE2 has no backreferences or lookaround; a pattern that needs them
 * does not compile. The pattern is JavaScript syntax and keeps RegExp's
 * meaning: `jsToRe2` spells out what RE2 reads differently, and the escapes
 * RE2 spells differently (`\u0041`, `\u{1F600}`, `\cJ`) are translated
 * after it. Neither step adds backtracking.
 */
function compilePattern(pattern: string, flags = ""): ((text: string) => boolean) | null {
  let f = 0;
  if (flags.includes("i")) f |= RE2JS.CASE_INSENSITIVE;
  if (flags.includes("m")) f |= RE2JS.MULTILINE;
  if (flags.includes("s")) f |= RE2JS.DOTALL;
  const unicode = flags.includes("u");
  const js = jsToRe2(pattern, { multiline: flags.includes("m"), dotAll: flags.includes("s"), unicode });
  if (js === null) return null;
  let re: RE2JS;
  try {
    re = RE2JS.compile(RE2JS.translateRegExp(js), f);
  } catch {
    return null;
  }
  return (text) => re.test(unicode ? text : codeUnits(text));
}

/** What JavaScript's `\s` matches, as class members. RE2's `\s` is ASCII only. */
const JS_WHITESPACE = "\\t\\n\\u000b\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
/** The line terminators RegExp knows. RE2 knows only `\n`. */
const JS_LINE_END = "\\n\\r\\u2028\\u2029";

/**
 * Without `u`, RegExp reads a pattern and its text as UTF-16 code units: an
 * emoji is two characters to `.`. RE2 reads code points, so each surrogate
 * code unit, in the pattern and in the text alike, stands in as one code
 * point of its own in a private use plane (U+F0000 to U+F07FF). The mapping
 * is one to one and keeps surrogate ranges contiguous.
 */
function codeUnits(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out += c >= 0xd800 && c <= 0xdfff ? String.fromCodePoint(0xf0000 + (c - 0xd800)) : text[i];
  }
  return out;
}

/**
 * The pattern with what RE2 reads differently from RegExp spelled out:
 * `\s` and `\S` match RegExp's whitespace; `.` (without `s`) stops at every
 * RegExp line terminator; with `m`, `^` and `$` also meet a line at `\r`,
 * U+2028 and U+2029, taking that terminator into the match, which a grader
 * that only asks whether there is a match cannot see; without `u`, surrogate
 * code units are mapped as `codeUnits` maps the text. `\S` inside a
 * character class has no RE2 spelling, so that pattern is refused (null)
 * rather than graded differently.
 */
function jsToRe2(pattern: string, opts: { multiline: boolean; dotAll: boolean; unicode: boolean }): string | null {
  const src = opts.unicode ? pattern : codeUnits(pattern);
  let out = "";
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length) {
      const next = src[++i];
      if (next === "s") out += inClass ? JS_WHITESPACE : `[${JS_WHITESPACE}]`;
      else if (next === "S") {
        if (inClass) return null;
        out += `[^${JS_WHITESPACE}]`;
      } else if (next === "u" && !opts.unicode && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 1, i + 5))) {
        const unit = parseInt(src.slice(i + 1, i + 5), 16);
        out += unit >= 0xd800 && unit <= 0xdfff ? codeUnits(String.fromCharCode(unit)) : `\\u${src.slice(i + 1, i + 5)}`;
        i += 4;
      } else out += c + next;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      out += c;
      continue;
    }
    if (c === "[") inClass = true;
    if (c === "." && !opts.dotAll) out += `[^${JS_LINE_END}]`;
    else if (c === "^" && opts.multiline) out += `(?:^|[${JS_LINE_END}])`;
    else if (c === "$" && opts.multiline) out += `(?:$|[${JS_LINE_END}])`;
    else out += c;
  }
  return out;
}

/** The output as text: a string as is, anything else as JSON. */
export function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (output === undefined) return "";
  try {
    return JSON.stringify(output) ?? "";
  } catch {
    return String(output);
  }
}

/** A string that holds JSON is read as that JSON; anything else is itself. */
function asValue(output: unknown): unknown {
  if (typeof output !== "string") return output;
  const t = output.trim();
  if (!/^[[{"]|^-?\d|^(true|false|null)$/.test(t)) return output;
  try {
    return JSON.parse(t);
  } catch {
    return output;
  }
}

/** Structural equality over JSON values; key order never matters. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => jsonEqual(v, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = Object.keys(ao);
  return keys.length === Object.keys(bo).length && keys.every((k) => Object.hasOwn(bo, k) && jsonEqual(ao[k], bo[k]));
}

function short(value: unknown, max = 80): string {
  const t = outputText(value);
  return t.length > max ? `${t.slice(0, max)}...` : t;
}

function toNumber(output: unknown): number | null {
  const v = asValue(output);
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Grade one output with a deterministic grader. A `model` grader is not
 * deterministic and answers neutral here; the run asks the model port for it.
 */
export function gradeDeterministic(grader: Grader, output: unknown): Grading {
  if (output === undefined) return { result: "neutral", detail: "no output was given for this case" };
  switch (grader.kind) {
    case "equals": {
      if (typeof grader.expected === "string") {
        const got = outputText(output).trim();
        const want = grader.expected.trim();
        const same = grader.ignoreCase ? got.toLowerCase() === want.toLowerCase() : got === want;
        return same
          ? { result: "pass", detail: "equals the expected text" }
          : { result: "fail", detail: `expected "${short(want)}", got "${short(got)}"` };
      }
      return jsonEqual(asValue(output), grader.expected)
        ? { result: "pass", detail: "equals the expected value" }
        : { result: "fail", detail: `expected ${short(grader.expected)}, got ${short(asValue(output))}` };
    }
    case "contains": {
      const text = outputText(output).slice(0, MAX_GRADED_TEXT);
      const found = grader.ignoreCase
        ? text.toLowerCase().includes(grader.expected.toLowerCase())
        : text.includes(grader.expected);
      return found
        ? { result: "pass", detail: `contains "${short(grader.expected)}"` }
        : { result: "fail", detail: `does not contain "${short(grader.expected)}"` };
    }
    case "regex": {
      const matches = compilePattern(grader.pattern, grader.flags);
      if (!matches) return { result: "neutral", detail: "the pattern does not compile" };
      return matches(outputText(output).slice(0, MAX_GRADED_TEXT))
        ? { result: "pass", detail: `matches /${short(grader.pattern)}/` }
        : { result: "fail", detail: `does not match /${short(grader.pattern)}/` };
    }
    case "json_schema": {
      let schema: z.ZodType;
      try {
        schema = z.fromJSONSchema(grader.schema as Parameters<typeof z.fromJSONSchema>[0]);
      } catch {
        return { result: "neutral", detail: "the schema is not one Poggle can check" };
      }
      const value = asValue(output);
      if (typeof value === "string" && typeof output === "string" && !schemaAcceptsString(grader.schema)) {
        return { result: "fail", detail: "the output is not JSON" };
      }
      const checked = schema.safeParse(value);
      if (checked.success) return { result: "pass", detail: "matches the schema" };
      const issue = checked.error.issues[0];
      const at = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
      return { result: "fail", detail: `does not match the schema${at}: ${issue?.message ?? "invalid"}` };
    }
    case "numeric": {
      const n = toNumber(output);
      if (n === null) return { result: "fail", detail: `expected a number near ${grader.expected}, got "${short(output)}"` };
      const allowed = grader.relative ? Math.abs(grader.expected) * grader.tolerance : grader.tolerance;
      const off = Math.abs(n - grader.expected);
      const within = off <= allowed + Number.EPSILON * Math.max(1, Math.abs(grader.expected));
      const range = allowed > 0 ? ` within ${grader.relative ? `${grader.tolerance * 100}%` : allowed}` : "";
      return within
        ? { result: "pass", detail: `${n} is ${grader.expected}${range}` }
        : { result: "fail", detail: `expected ${grader.expected}${range}, got ${n}` };
    }
    case "model":
      return { result: "neutral", detail: "a model grader runs through the model port" };
  }
}

function schemaAcceptsString(schema: Record<string, unknown>): boolean {
  const t = schema.type;
  return t === "string" || (Array.isArray(t) && t.includes("string")) || t === undefined;
}
