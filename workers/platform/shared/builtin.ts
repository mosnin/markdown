// Versioned, deterministic operations. No network, model calls, clock,
// regular expressions from users, dynamic code or caller-selected tools.
// This module also runs on the verification host with independent inputs.
export const builtinActor = 'agent:poggle:processor-v1'
export const builtinSkill = '@poggle'
export const builtins = {
  sum: 'Sum integers',
  count: 'Count rows',
  min: 'Smallest integer',
  max: 'Largest integer',
  select: 'Read one value',
  agree: 'Require agreement',
  reconcile: 'Reconcile two lists',
  passages: 'Find source passages',
} as const
export type BuiltinKind = keyof typeof builtins
export type Builtin = {
  v: 1
  kind: BuiltinKind
  input: 'sources' | 'results'
  path?: string
  field?: string
  where?: { path: string; equals: string | boolean | number | null }
  query?: string
  limit?: number
}
export type Document = { id: string; version: number; digest: string; body: string }
export type Material = { documents: Document[]; results: { id: string; output: unknown }[] }
export class InputProblem extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
function requireInput(value: unknown, code: string, message: string): asserts value {
  if (!value) throw new InputProblem(code, message)
}
const exactInteger = (n: unknown): n is number => Number.isSafeInteger(n) && !Object.is(n, -0)
const invalid = 'Use a JSON document with unique keys and safe whole numbers.'
const large = 'Split the source or select fewer inputs.'
// Use JSON's grammar with a bounded depth, explicit duplicate-key checks
// and integer literals only. Parsing as binary floats first can silently
// round an extremely precise fractional amount or an oversized identifier.
export function readExactDocument(text: string): unknown {
  const token =
    /[ \t\r\n]*(?:(true|false|null)|(-?(?:0|[1-9][0-9]*))|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|([{}\[\]:,]))/y
  let i = 0,
    count = 0
  function next() {
    token.lastIndex = i
    const match = token.exec(text)
    requireInput(match, 'invalid_json', invalid)
    i = token.lastIndex
    return (match[1] ?? match[2] ?? match[3] ?? match[4])!
  }
  function parse(value: string, depth: number): unknown {
    requireInput(++count <= 30000 && depth <= 16, 'input_size', large)
    if (value === '[' || value === '{') {
      const list = value === '['
      const array: unknown[] = [],
        row = Object.create(null) as Record<string, unknown>
      const end = list ? ']' : '}'
      let t = next()
      if (t !== end)
        while (true) {
          if (list) array.push(parse(t, depth + 1))
          else {
            requireInput(t.startsWith('"') && next() === ':', 'invalid_json', invalid)
            const key = JSON.parse(t) as string
            requireInput(
              !Object.hasOwn(row, key) && !/[\ud800-\udfff]/u.test(key),
              'ambiguous_key',
              invalid,
            )
            row[key] = parse(next(), depth + 1)
          }
          const separator = next()
          if (separator === end) break
          requireInput(separator === ',', 'invalid_json', invalid)
          t = next()
        }
      return list ? array : row
    }
    requireInput(!['}', ']', ':', ','].includes(value), 'invalid_json', invalid)
    const item = JSON.parse(value)
    requireInput(typeof item !== 'number' || exactInteger(item), 'unsafe_integer', invalid)
    requireInput(typeof item !== 'string' || !/[\ud800-\udfff]/u.test(item), 'invalid_json', invalid)
    return item
  }
  const result = parse(next(), 0)
  requireInput(/^[ \t\r\n]*$/.test(text.slice(i)), 'invalid_json', invalid)
  return result
}
export function pointer(raw = '') {
  if (raw === '') return []
  const parts = raw.split('/')
  requireInput(
    parts.shift() === '' && parts.length <= 8 && parts.every((s) => s.length <= 96 && !/~(?![01])/.test(s)),
    'bad_path',
    'Use a JSON pointer with at most eight parts.',
  )
  return parts.map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'))
}
function at(input: unknown, keys: string[]) {
  let value = input
  for (const k of keys) {
    requireInput(
      value !== null &&
        typeof value === 'object' &&
        Object.hasOwn(value, k) &&
        (!Array.isArray(value) || /^(0|[1-9]\d*)$/.test(k)),
      'missing_field',
      'An input does not contain the selected field.',
    )
    value = (value as Record<string, unknown>)[k]
  }
  return value
}
function primitive(x: unknown) {
  return x === null || typeof x === 'boolean' || typeof x === 'string' || exactInteger(x)
}
const norm = (text: string) => text.normalize('NFKC').toLowerCase()
const words = (s: string) => norm(s).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
function passages(documents: Document[], query: string, limit: number) {
  const terms = [...new Set(words(query))]
  requireInput(terms.length && terms.length <= 16, 'invalid_query', 'Use one to sixteen search terms.')
  const wanted = new Set(terms)
  const found: {
    source: string
    version: number
    digest: string
    start: number
    end: number
    quote: string
    hits: number
    phrase: boolean
  }[] = []
  let spans = 0
  const phrase = norm(query.trim())
  for (const d of documents) {
    // Offsets are UTF-16, always on code point boundaries. Split at lines
    // and then whitespace so that a reviewer can verify the exact bytes.
    const body = d.body
    let start = 0
    while (start < body.length) {
      requireInput(++spans <= 12000, 'input_size', large)
      const s = body.slice(start, start + 640)
      let n = s.indexOf('\n')
      if (n >= 0) n++
      else if (s.length === 640) {
        const cut = s.lastIndexOf(' ')
        n = cut > 300 ? cut + 1 : /[\ud800-\udbff]/.test(s[639]!) ? 639 : 640
      } else n = s.length
      const line = s.slice(0, n)
      const quote = line.trim()
      const hits = new Set(words(quote).filter((w) => wanted.has(w))).size
      if (hits) {
        const offset = start + line.indexOf(quote)
        found.push({
          source: d.id,
          version: d.version,
          digest: d.digest,
          start: offset,
          end: offset + quote.length,
          quote,
          hits,
          phrase: norm(quote).includes(phrase),
        })
      }
      start += n
    }
  }
  requireInput(found.length, 'no_passage', 'No passage matched. Review the terms or the sources.')
  found.sort((a, b) => b.hits - a.hits || +b.phrase - +a.phrase)
  const selected = found.slice(0, limit)
  const matched = new Set(selected.flatMap((p) => words(p.quote).filter((w) => wanted.has(w))))
  return {
    output: { passages: selected },
    examined: spans,
    selected: selected.length,
    matched: matched.size,
    terms: terms.length,
  }
}
function listKey(x: unknown) {
  requireInput(
    (typeof x === 'string' && x.trim().length > 0) || exactInteger(x),
    'invalid_key',
    'Use nonempty string or whole number keys.',
  )
  return x
}
export function computeBuiltin(rule: Builtin, material: Material) {
  requireInput(
    rule.v === 1 && Object.hasOwn(builtins, rule.kind),
    'unknown_operation',
    'Choose an available operation.',
  )
  const docs = rule.input === 'sources'
  const units = docs ? material.documents : material.results
  requireInput(
    units.length >= 1 && units.length <= 8,
    'input_count',
    'Choose one to eight approved inputs.',
  )
  let bytes = 0
  for (const unit of units) {
    const encoded = 'body' in unit ? unit.body : JSON.stringify(unit.output)
    requireInput(typeof encoded === 'string', 'missing_result', 'A result has no single output.')
    bytes += new TextEncoder().encode(encoded).length
    requireInput(bytes <= 196608, 'input_size', large)
  }
  if (rule.kind === 'passages') {
    requireInput(
      docs && rule.query && Number.isInteger(rule.limit) && rule.limit! >= 1 && rule.limit! <= 8,
      'invalid_query',
      'Choose a query and up to eight passages.',
    )
    return passages(material.documents, rule.query, rule.limit!)
  }
  const roots = docs
    ? material.documents.map((d) => readExactDocument(d.body))
    : material.results.map((r) => r.output)
  const path = pointer(rule.path),
    field = pointer(rule.field)
  const values = roots.map((r) => at(r, path))
  if (rule.kind === 'select' || rule.kind === 'agree') {
    requireInput(
      rule.kind === 'select' ? values.length === 1 : values.length >= 2,
      'input_count',
      'Select one input or compare at least two.',
    )
    requireInput(
      values.every(primitive),
      'non_scalar',
      'Select a single text, boolean, null or whole number value.',
    )
    requireInput(
      values.every((x) => Object.is(x, values[0])),
      'disagreement',
      'The sources disagree. Check the chosen versions.',
    )
    requireInput(
      values[0] != null && (typeof values[0] !== 'string' || values[0].trim()),
      'missing_result',
      'A blank value cannot serve as the answer.',
    )
    return { output: values[0], examined: values.length, selected: values.length }
  }
  const filter = pointer(rule.where?.path)
  const groups: unknown[][] = []
  let examined = 0,
    selected = 0
  for (const raw of values) {
    requireInput(
      Array.isArray(raw) || (!docs && rule.kind !== 'reconcile' && primitive(raw)),
      'not_list',
      'Choose a JSON array, or link earlier scalar outputs.',
    )
    const rows = Array.isArray(raw) ? raw : [raw]
    examined += rows.length
    requireInput(examined <= 20000, 'input_size', large)
    const picked = []
    for (const row of rows) {
      if (rule.where) {
        const test = at(row, filter)
        requireInput(primitive(test), 'invalid_filter', 'Use a scalar field for the row filter.')
        if (!Object.is(test, rule.where.equals)) continue
      }
      picked.push(at(row, field))
      selected++
    }
    groups.push(picked)
  }
  if (rule.kind === 'reconcile') {
    requireInput(groups.length === 2, 'input_count', 'Reconciliation needs exactly two lists.')
    const a = new Set(groups[0]!.map(listKey)),
      b = new Set(groups[1]!.map(listKey))
    requireInput(
      a.size === groups[0]!.length && b.size === groups[1]!.length,
      'duplicate_key',
      'A key is repeated. Check both inputs before joining.',
    )
    requireInput(
      a.size > 0 && a.size === b.size && [...a].every((k) => b.has(k)),
      'key_mismatch',
      'Provide two nonempty lists with the same exact keys.',
    )
    return { output: a.size, examined, selected }
  }
  if (rule.kind === 'count') return { output: selected, examined, selected }
  requireInput(selected, 'empty_rows', 'No rows matched the request.')
  const integers = groups.flat()
  requireInput(
    integers.every(exactInteger),
    'unsafe_integer',
    'Use whole numbers in the safe range and one consistent unit.',
  )
  let output = integers[0]!
  if (rule.kind === 'sum') {
    let sum = 0n
    for (const n of integers) sum += BigInt(n)
    output = Number(sum)
    requireInput(exactInteger(output), 'overflow', 'The total exceeds the safe range.')
  } else for (const n of integers) output = rule.kind === 'min' ? Math.min(output, n) : Math.max(output, n)
  return { output, examined, selected }
}
