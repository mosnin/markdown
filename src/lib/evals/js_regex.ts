import { RE2JS } from "re2js";

/**
 * A grader's pattern is JavaScript regex syntax, and a grade must not change
 * because the engine did. RE2 matches in time linear in the text, which the
 * backtracking engine behind RegExp cannot promise, but it reads several
 * things differently. `compileJsRegex` rewrites the pattern (and, where it
 * has to, the text) so RE2 answers exactly as RegExp would, and refuses
 * (null) what it cannot carry over: backreferences, lookaround, and the few
 * spellings listed below. What RE2 reads differently:
 *
 * - `\s` is ASCII in RE2; RegExp adds Unicode spaces and U+FEFF.
 * - RE2 ends lines only at LF; RegExp also at CR, U+2028 and U+2029, for `.`
 *   and for `^` and `$` under `m`.
 * - Without `u`, RegExp reads UTF-16 code units, so an emoji is two
 *   characters. Each surrogate unit stands in as one private use code point.
 * - With `i` and without `u`, RegExp folds case by upper-casing and never
 *   folds a non-ASCII letter into ASCII, so it keeps apart a few letters RE2
 *   folds together (the Kelvin sign and K, the long s and S, and the others in
 *   `LONE_FOLDS`). Those letters stand in as private use code points too.
 *
 * - Unicode property escapes (`\p{...}`, `\P{...}`) are spelled differently
 *   and, under `i`, folded in a different order. They are expanded to the code
 *   points RegExp gives them (`propertyRanges`).
 *
 * With `u` and `i`, RE2's case folding is RegExp's, but RegExp also counts
 * the long s and the Kelvin sign as word characters for `\b`; RE2 does not.
 * They fold to s and k, so the text carries those instead, which changes
 * nothing else a pattern can ask under `i`.
 */

type Range = [number, number];
type Opts = { ignoreCase: boolean; multiline: boolean; dotAll: boolean; unicode: boolean };
/** How a set treats the four line ends: all of them, none, or not known. */
type LineEnds = "all" | "none" | "mixed";
/** Code point ranges plus RE2 classes written as they are (`\\d`, `\\p{L}`), and how the whole treats line ends. */
type Atom = { ranges: Range[]; raw: string[]; lineEnds: LineEnds };

const MAX_CODE_POINT = 0x10ffff;
const WHITESPACE: Range[] = [
  [0x09, 0x0d],
  [0x20, 0x20],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
];
const LINE_ENDS = [0x0a, 0x0d, 0x2028, 0x2029];
/** Where a surrogate code unit stands in: U+F0000 to U+F07FF. */
const SURROGATE_BASE = 0xf0000;
/** Where a `LONE_FOLDS` letter stands in: U+F1000 plus its code unit. */
const LONE_FOLD_BASE = 0xf1000;
/**
 * Letters RegExp without `u` folds with nothing (or with less than RE2 does),
 * found by comparing RE2's case folding with RegExp's over every code point.
 */
const LONE_FOLDS: Range[] = [
  [0x17f, 0x17f],
  [0x3f4, 0x3f4],
  [0x1e9e, 0x1e9e],
  [0x1f88, 0x1f8f],
  [0x1f98, 0x1f9f],
  [0x1fa8, 0x1faf],
  [0x1fbc, 0x1fbc],
  [0x1fcc, 0x1fcc],
  [0x1ffc, 0x1ffc],
  [0x2126, 0x2126],
  [0x212a, 0x212b],
];

const isLoneFold = (c: number) => LONE_FOLDS.some(([lo, hi]) => c >= lo && c <= hi);
const hex = (c: number) => `\\x{${c.toString(16)}}`;

/** The pattern, compiled; null when RE2 cannot answer as RegExp would. */
export function compileJsRegex(pattern: string, flags = ""): ((text: string) => boolean | null) | null {
  const opts: Opts = {
    ignoreCase: flags.includes("i"),
    multiline: flags.includes("m"),
    dotAll: flags.includes("s"),
    unicode: flags.includes("u"),
  };
  const prepared = rewrite(pattern, opts);
  if (!prepared) return null;
  let f = 0;
  if (opts.ignoreCase) f |= RE2JS.CASE_INSENSITIVE;
  if (opts.multiline) f |= RE2JS.MULTILINE;
  if (opts.dotAll) f |= RE2JS.DOTALL;
  let re: RE2JS;
  try {
    re = RE2JS.compile(prepared.source, f);
  } catch {
    return null;
  }
  return (text) => {
    let t = !opts.unicode ? codeUnits(text, opts.ignoreCase) : opts.ignoreCase ? text.replace(/\u017f/g, "s").replace(/\u212a/g, "k") : text;
    if (opts.multiline && prepared.anchors && /[\r\u2028\u2029]/.test(t)) {
      // Every part of the pattern treats the four line ends alike, so they can
      // all be LF, the one RE2 anchors at. Otherwise there is no exact answer.
      if (!prepared.lineEndsAlike) return null;
      t = t.replace(/[\r\u2028\u2029]/g, "\n");
    }
    return re.test(t);
  };
}

/** Without `u`: one code point per UTF-16 code unit, and lone folds kept apart under `i`. */
function codeUnits(text: string, ignoreCase: boolean): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdfff) out += String.fromCodePoint(SURROGATE_BASE + (c - 0xd800));
    else if (ignoreCase && isLoneFold(c)) out += String.fromCodePoint(LONE_FOLD_BASE + c);
    else out += text[i];
  }
  return out;
}

/** The ranges as RE2 sees them once the text has gone through `codeUnits`. */
function standIns(ranges: Range[], opts: Opts): Range[] {
  if (opts.unicode) return ranges;
  const out: Range[] = [];
  for (const [lo, hi] of ranges) {
    const pieces: Range[] = [];
    if (lo < 0xd800) pieces.push([lo, Math.min(hi, 0xd7ff)]);
    if (hi >= 0xd800 && lo <= 0xdfff) out.push([SURROGATE_BASE + (Math.max(lo, 0xd800) - 0xd800), SURROGATE_BASE + (Math.min(hi, 0xdfff) - 0xd800)]);
    if (hi > 0xdfff) pieces.push([Math.max(lo, 0xe000), hi]);
    for (const piece of pieces) {
      if (!opts.ignoreCase) {
        out.push(piece);
        continue;
      }
      let start = piece[0];
      for (const [flo, fhi] of LONE_FOLDS) {
        const a = Math.max(flo, piece[0]);
        const b = Math.min(fhi, piece[1]);
        if (a > b) continue;
        if (start < a) out.push([start, a - 1]);
        out.push([LONE_FOLD_BASE + a, LONE_FOLD_BASE + b]);
        start = b + 1;
      }
      if (start <= piece[1]) out.push([start, piece[1]]);
    }
  }
  return out;
}

/** Unicode property escapes one pattern may use; each costs a pass over every code point the first time. */
const MAX_PROPERTIES = 16;
const propertyCache = new Map<string, Range[] | null>();

/**
 * The code points a `\p{...}` or `\P{...}` escape matches under `u`, read from
 * RegExp itself, so JavaScript's property names and aliases mean what they
 * mean there. With `i`, the set is taken after RegExp's case folding (for
 * `\P` that is the folded complement, not the complement of the folded set);
 * it is closed under folding, so RE2 folding it again changes nothing. A
 * single escape cannot backtrack. Null when RegExp rejects the escape.
 */
function propertyRanges(escape: string, ignoreCase: boolean): Range[] | null {
  if (!/^\\[pP]\{[A-Za-z0-9_=]+\}$/.test(escape)) return null;
  const key = `${escape}/${ignoreCase ? "i" : ""}`;
  const cached = propertyCache.get(key);
  if (cached !== undefined) return cached;
  let ranges: Range[] | null;
  try {
    const re = new RegExp(`^${escape}$`, ignoreCase ? "iu" : "u");
    ranges = [];
    let start = -1;
    for (let c = 0; c <= MAX_CODE_POINT; c++) {
      const hit = re.test(String.fromCodePoint(c));
      if (hit && start < 0) start = c;
      else if (!hit && start >= 0) {
        ranges.push([start, c - 1]);
        start = -1;
      }
    }
    if (start >= 0) ranges.push([start, MAX_CODE_POINT]);
  } catch {
    ranges = null;
  }
  if (propertyCache.size >= 256) propertyCache.clear();
  propertyCache.set(key, ranges);
  return ranges;
}

function complement(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  let next = 0;
  for (const [lo, hi] of sorted) {
    if (lo > next) out.push([next, lo - 1]);
    next = Math.max(next, hi + 1);
  }
  if (next <= MAX_CODE_POINT) out.push([next, MAX_CODE_POINT]);
  return out;
}

function lineEndsOf(ranges: Range[]): LineEnds {
  const n = LINE_ENDS.filter((c) => ranges.some(([lo, hi]) => c >= lo && c <= hi)).length;
  return n === 0 ? "none" : n === LINE_ENDS.length ? "all" : "mixed";
}

function rewrite(pattern: string, opts: Opts): { source: string; anchors: boolean; lineEndsAlike: boolean } | null {
  let i = 0;
  let out = "";
  let anchors = false;
  let lineEndsAlike = true;
  let properties = 0;
  const n = pattern.length;
  const peek = (at = i): number | undefined => (at < n ? (opts.unicode ? pattern.codePointAt(at) : pattern.charCodeAt(at)) : undefined);
  const take = (): number => {
    const c = peek()!;
    i += c > 0xffff ? 2 : 1;
    return c;
  };
  const char = (c: number): Atom => ({ ranges: [[c, c]], raw: [], lineEnds: lineEndsOf([[c, c]]) });
  const isHex = (s: string) => /^[0-9a-fA-F]+$/.test(s);

  /** After a backslash. An atom, an assertion ("\\b", "\\B"), or null to refuse. */
  const escape = (inClass: boolean): Atom | string | null => {
    if (i >= n) return null;
    const c = String.fromCodePoint(take());
    switch (c) {
      case "d":
        return { ranges: [], raw: ["\\d"], lineEnds: "none" };
      case "D":
        return { ranges: [], raw: ["\\D"], lineEnds: "all" };
      case "w":
        return { ranges: [], raw: ["\\w"], lineEnds: "none" };
      case "W":
        return { ranges: [], raw: ["\\W"], lineEnds: "all" };
      case "s":
        return { ranges: WHITESPACE, raw: [], lineEnds: "all" };
      case "S":
        return { ranges: complement(WHITESPACE), raw: [], lineEnds: "none" };
      case "b":
        return inClass ? char(0x08) : "\\b";
      case "B":
        if (!inClass) return "\\B";
        return opts.unicode ? null : char(0x42);
      case "t":
        return char(0x09);
      case "n":
        return char(0x0a);
      case "v":
        return char(0x0b);
      case "f":
        return char(0x0c);
      case "r":
        return char(0x0d);
      case "0":
        return /[0-9]/.test(pattern[i] ?? "") ? null : char(0);
      case "c": {
        const letter = pattern[i] ?? "";
        if (!/[A-Za-z]/.test(letter)) return null;
        i++;
        return char(letter.charCodeAt(0) % 32);
      }
      case "x": {
        const h = pattern.slice(i, i + 2);
        if (h.length === 2 && isHex(h)) {
          i += 2;
          return char(parseInt(h, 16));
        }
        return opts.unicode ? null : char(0x78);
      }
      case "u": {
        if (opts.unicode && pattern[i] === "{") {
          const end = pattern.indexOf("}", i);
          const h = end > i ? pattern.slice(i + 1, end) : "";
          if (!isHex(h) || parseInt(h, 16) > MAX_CODE_POINT) return null;
          i = end + 1;
          return char(parseInt(h, 16));
        }
        const h = pattern.slice(i, i + 4);
        if (h.length !== 4 || !isHex(h)) return opts.unicode ? null : char(0x75);
        i += 4;
        let v = parseInt(h, 16);
        const low = pattern.slice(i, i + 6);
        if (opts.unicode && v >= 0xd800 && v <= 0xdbff && /^\\u[dD][c-fC-F][0-9a-fA-F]{2}$/.test(low)) {
          v = 0x10000 + ((v - 0xd800) << 10) + (parseInt(low.slice(2), 16) - 0xdc00);
          i += 6;
        }
        return char(v);
      }
      case "p":
      case "P": {
        if (!opts.unicode) return char(c.charCodeAt(0));
        const end = pattern.indexOf("}", i);
        if (pattern[i] !== "{" || end < 0) return null;
        const ranges = propertyRanges(`\\${c}${pattern.slice(i, end + 1)}`, opts.ignoreCase);
        i = end + 1;
        if (!ranges || ++properties > MAX_PROPERTIES) return null;
        return { ranges, raw: [], lineEnds: lineEndsOf(ranges) };
      }
      default:
        if (/[1-9]/.test(c) || c === "k") return opts.unicode || c !== "k" || pattern[i] === "<" ? null : char(0x6b);
        if (opts.unicode && !/[\^$\\.*+?()[\]{}|/-]/.test(c)) return null;
        return char(c.codePointAt(0)!);
    }
  };

  /** Writes an atom: one character as itself, anything else as a class. */
  const emit = (atom: Atom, negate = false): string => {
    const ranges = standIns(atom.ranges, opts);
    if (!negate && atom.raw.length === 0 && ranges.length === 1 && ranges[0][0] === ranges[0][1]) return hex(ranges[0][0]);
    if (ranges.length === 0 && atom.raw.length === 0) return negate ? `[${hex(0)}-${hex(MAX_CODE_POINT)}]` : `[^${hex(0)}-${hex(MAX_CODE_POINT)}]`;
    if (!negate && ranges.length === 0 && atom.raw.length === 1) return atom.raw[0];
    const parts = ranges.map(([lo, hi]) => (lo === hi ? hex(lo) : `${hex(lo)}-${hex(hi)}`));
    return `[${negate ? "^" : ""}${parts.join("")}${atom.raw.join("")}]`;
  };

  const klass = (): string | null => {
    const negate = pattern[i] === "^";
    if (negate) i++;
    const atom: Atom = { ranges: [], raw: [], lineEnds: "none" };
    // A raw class (\d, \w and their complements) holds all four line ends or none of them.
    let rawLineEnds = "none" as LineEnds;
    const add = (a: Atom) => {
      atom.ranges.push(...a.ranges);
      atom.raw.push(...a.raw);
      if (a.raw.length && a.lineEnds !== "none" && rawLineEnds !== "all") rawLineEnds = a.lineEnds;
    };
    const item = (): Atom | null => {
      if (pattern[i] === "\\") {
        i++;
        const e = escape(true);
        return typeof e === "string" ? null : e;
      }
      return char(take());
    };
    for (;;) {
      if (i >= n) return null;
      if (pattern[i] === "]") {
        i++;
        break;
      }
      const first = item();
      if (!first) return null;
      if (pattern[i] === "-" && i + 1 < n && pattern[i + 1] !== "]") {
        i++;
        const second = item();
        if (!second) return null;
        const single = (a: Atom) => a.raw.length === 0 && a.ranges.length === 1 && a.ranges[0][0] === a.ranges[0][1];
        if (single(first) && single(second)) {
          const lo = first.ranges[0][0];
          const hi = second.ranges[0][0];
          if (lo > hi) return null;
          const range: Range[] = [[lo, hi]];
          add({ ranges: range, raw: [], lineEnds: lineEndsOf(range) });
          continue;
        }
        if (opts.unicode) return null;
        add(first);
        add(char(0x2d));
        add(second);
        continue;
      }
      add(first);
    }
    atom.lineEnds = rawLineEnds === "all" ? "all" : rawLineEnds === "mixed" ? "mixed" : lineEndsOf(atom.ranges);
    if (atom.lineEnds === "mixed") lineEndsAlike = false;
    return emit(atom, negate);
  };

  while (i < n) {
    const c = pattern[i];
    if (c === "\\") {
      i++;
      const e = escape(false);
      if (e === null) return null;
      if (typeof e === "string") out += e;
      else {
        if (e.lineEnds === "mixed") lineEndsAlike = false;
        out += emit(e);
      }
      continue;
    }
    if (c === "[") {
      i++;
      const k = klass();
      if (k === null) return null;
      out += k;
      continue;
    }
    if (c === "(") {
      i++;
      if (pattern[i] !== "?") {
        out += "(";
        continue;
      }
      if (pattern.startsWith("?:", i)) {
        out += "(?:";
        i += 2;
        continue;
      }
      const name = /^\?<([A-Za-z_$][\w$]*)>/.exec(pattern.slice(i));
      if (!name) return null;
      out += `(?P<${name[1]}>`;
      i += name[0].length;
      continue;
    }
    if (c === "{") {
      const q = /^\{\d+(,\d*)?\}/.exec(pattern.slice(i));
      if (q) {
        out += q[0];
        i += q[0].length;
        continue;
      }
      if (opts.unicode) return null;
    }
    if ((c === "}" || c === "]") && opts.unicode) return null;
    if (c === ")" || c === "|" || c === "*" || c === "+" || c === "?") {
      out += c;
      i++;
      continue;
    }
    if (c === "^" || c === "$") {
      anchors = true;
      out += c;
      i++;
      continue;
    }
    if (c === ".") {
      out += opts.dotAll ? "." : "[^\\n\\r\\x{2028}\\x{2029}]";
      i++;
      continue;
    }
    const atom = char(take());
    if (atom.lineEnds === "mixed") lineEndsAlike = false;
    out += emit(atom);
  }
  return { source: out, anchors, lineEndsAlike };
}
