// A portable subset of the Agent Core packet contract. See scripts/rubric-oracle.py.
// The evaluator cannot fetch records or run author-supplied code.
import { readExactDocument } from './builtin.ts'

export type EvidenceCheck =
  | { type: 'exists'; source: string }
  | { type: 'contains' | 'excludes'; source: string; value: string }
  | { type: 'json_equals'; source: string; pointer: string; value: unknown }
  | { type: 'semantic'; evidence_kind?: 'output' | 'artifact' | 'trace' }
export type InputCheck = {
  type: 'matches_input'
  source: 'output'
  pointer: string
  from: string
  at: string
}
export type Criterion<C = EvidenceCheck | InputCheck> = {
  id: string
  name: string
  description: string
  weight: number
  gate: boolean
  check: C
}
export type Rubric<C = EvidenceCheck | InputCheck> = {
  id: string
  name: string
  version: number
  threshold: number
  criteria: Criterion<C>[]
}
export type EvidenceRubric = { kind: 'agent_core'; rubric: Rubric }
export type GradeSource = { id: string; kind: 'artifact' | 'trace'; text: string }
export type GradePacket = {
  schema: 'agent-core.grade.v1'
  task: { id: string; instruction: string }
  agent: { name: string; revision: string }
  output: string
  evidence: GradeSource[]
  rubric: Rubric<EvidenceCheck>
}
export type GradeContext = {
  task?: { id: string; title: string; acceptance: string }
  run: string
  output: unknown
}
export type GradePins = {
  notes: { id: string; version: number; digest: string }[]
  prerequisites: { id: string; state: string; result: string | null }[]
}
export type InputRef =
  | { source: string; kind: 'note'; id: string; version: number; digest: string }
  | { source: string; kind: 'result'; id: string; run: string }

export class RubricError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'RubricError'
  }
}
type ObjectData = Record<string, unknown>
const encoder = new TextEncoder()
const safeId = /^[a-z][a-z0-9_-]{0,47}$/
const safeSource = /^(?:note|result)(?::[A-Za-z0-9][A-Za-z0-9_-]{1,95})?$/
function ensure(value: unknown, code: string, message: string): asserts value {
  if (!value) throw new RubricError(code, message)
}
function rule(value: unknown, message: string): asserts value {
  ensure(value, 'invalid_rubric', message)
}
function fields(row: unknown, required: string[], optional: string[] = []): asserts row is ObjectData {
  rule(
    row != null &&
      typeof row === 'object' &&
      !Array.isArray(row) &&
      required.every((k) => Object.hasOwn(row, k)) &&
      Object.keys(row).every((k) => required.includes(k) || optional.includes(k)),
    'Use exactly the documented rubric fields.',
  )
}
function clean(text: string) {
  ensure(
    !/[\ud800-\udfff]/u.test(text),
    'invalid_unicode',
    'Use valid Unicode text in evidence and rubric fields.',
  )
}
function label(s: unknown, limit: number, name: string): asserts s is string {
  rule(
    typeof s === 'string' &&
      !!s.trim() &&
      /[^\s\u0085\u001c-\u001f]/u.test(s) &&
      s.length <= limit * 2 &&
      [...s].length <= limit,
    `Use a nonempty ${name} of at most ${limit} characters.`,
  )
  clean(s)
}
function identifier(s: unknown) {
  rule(
    typeof s === 'string' && safeId.test(s),
    'Use a lowercase identifier of 1 to 48 characters starting with a letter.',
  )
}
function numberIn(value: unknown, limit: number) {
  rule(
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= limit,
    `Use an integer from 1 to ${limit}.`,
  )
}
// Python sorts keys by Unicode code point. The default JS string sort differs
// for supplementary characters. Do not let the chosen host change a pin.
function compareKeys(a: string, b: string) {
  let i = 0
  while (i < a.length && i < b.length) {
    const x = a.codePointAt(i)!,
      y = b.codePointAt(i)!
    if (x !== y) return x - y
    i += x > 65535 ? 2 : 1
  }
  return a.length - b.length
}
export function coreEncode(v: unknown, depth = 0): string {
  ensure(depth <= 24, 'evidence_too_deep', 'Use at most 24 nested levels in grade packets.')
  if (Array.isArray(v)) return '[' + v.map((item) => coreEncode(item, depth + 1)).join(',') + ']'
  if (v && typeof v === 'object') {
    const row = v as ObjectData
    return (
      '{' +
      Object.keys(row)
        .sort(compareKeys)
        .map((k) => {
          clean(k)
          return JSON.stringify(k) + ':' + coreEncode(row[k], depth + 1)
        })
        .join(',') +
      '}'
    )
  }
  if (typeof v === 'string') clean(v)
  else
    ensure(
      v === null || typeof v === 'boolean' || (Number.isSafeInteger(v) && !Object.is(v, -0)),
      'unsupported_value',
      'Use safe whole numbers or encode exact decimal values as strings.',
    )
  return JSON.stringify(v)
}
function pointer(value: unknown) {
  rule(
    typeof value === 'string' &&
      [...value].length <= 300 &&
      (!value || value.startsWith('/')) &&
      !/~(?![01])/.test(value),
    'Use a JSON pointer up to 300 characters. Leave it empty for the entire document.',
  )
  clean(value)
}
function compareValue(value: unknown) {
  ensure(
    encoder.encode(coreEncode(value)).length <= 3000,
    'comparison_too_large',
    'Compare a JSON value of at most 3,000 bytes.',
  )
}
export function validateRubric(value: unknown): asserts value is Rubric {
  fields(value, ['id', 'name', 'version', 'threshold', 'criteria'])
  identifier(value.id)
  label(value.name, 100, 'rubric name')
  numberIn(value.version, 9999)
  numberIn(value.threshold, 100)
  rule(
    Array.isArray(value.criteria) && value.criteria.length >= 1 && value.criteria.length <= 12,
    'Use 1 to 12 criteria.',
  )
  let decides = false
  const ids = new Set<string>()
  const references = new Set<string>()
  function source(s: unknown, allowOutput = true) {
    if (allowOutput && s === 'output') return
    rule(
      typeof s === 'string' && safeSource.test(s),
      'Use output, note, result or a specific pinned input such as note:ID or result:TASK_ID.',
    )
    references.add(s)
  }
  for (const c of value.criteria) {
    fields(c, ['id', 'name', 'description', 'weight', 'gate', 'check'])
    identifier(c.id)
    rule(!ids.has(String(c.id)), 'Give each criterion a unique identifier.')
    ids.add(String(c.id))
    label(c.name, 100, 'criterion name')
    label(c.description, 1000, 'description')
    numberIn(c.weight, 100)
    rule(typeof c.gate === 'boolean', 'Select whether the criterion is a gate.')
    const op = c.check
    fields(op, ['type'], ['source', 'value', 'from', 'at', 'pointer', 'evidence_kind'])
    switch (op.type) {
      case 'exists':
        fields(op, ['type', 'source'])
        source(op.source)
        break
      case 'contains':
      case 'excludes':
        fields(op, ['type', 'source', 'value'])
        source(op.source)
        label(op.value, 1000, 'comparison text')
        if (c.gate && op.source === 'output' && op.type === 'contains') decides = true
        break
      case 'json_equals':
        fields(op, ['type', 'source', 'pointer', 'value'])
        source(op.source)
        pointer(op.pointer)
        compareValue(op.value)
        if (c.gate && op.source === 'output') decides = true
        break
      case 'matches_input':
        fields(op, ['type', 'source', 'pointer', 'from', 'at'])
        rule(op.source === 'output', 'Compare the output to a separate pinned input.')
        source(op.from, false)
        pointer(op.pointer)
        pointer(op.at)
        if (c.gate) decides = true
        break
      case 'semantic':
        fields(op, ['type'], ['evidence_kind'])
        rule(
          !Object.hasOwn(op, 'evidence_kind') ||
            (typeof op.evidence_kind === 'string' &&
              ['artifact', 'trace', 'output'].includes(op.evidence_kind)),
          'Choose output, artifact or trace evidence.',
        )
        break
      default:
        throw new RubricError('invalid_rubric', 'Use an available evidence check.')
    }
  }
  rule(decides, 'Include a required output check for literal text, a JSON value or a pinned input.')
  rule(references.size <= 8, 'Use at most eight distinct evidence sources per rubric.')
}

export function sourceNames(r: Rubric) {
  const sources = new Set<string>()
  for (const { check: c } of r.criteria) {
    if (c.type === 'semantic') continue
    if (c.type === 'matches_input') sources.add(c.from)
    else if (c.source !== 'output') sources.add(c.source)
  }
  return [...sources].sort()
}
// Never look up a caller-supplied record by itself. Resolve only members of
// the exact input snapshot. Short names work only for one unambiguous input.
export function rubricInputs(r: Rubric, pins?: GradePins | null): InputRef[] {
  const names = sourceNames(r)
  ensure(!names.length || pins, 'assignment_required', 'This rubric needs a task with pinned inputs.')
  const used = new Set<string>()
  return names.map((source) => {
    const [type, key] = source.split(':')
    const records = type === 'note' ? pins!.notes : pins!.prerequisites
    if (!key)
      ensure(
        records.length === 1,
        'input_ambiguous',
        `Link exactly one ${type} or select a specific pinned input in the rubric.`,
      )
    const row = key ? records.find((r) => r.id === key) : records[0]
    ensure(row, 'input_missing', 'The evidence source is outside the task inputs.')
    const target = type + ':' + row.id
    ensure(!used.has(target), 'input_repeated', 'Use one name for each input in this rubric.')
    used.add(target)
    if ('digest' in row)
      return { source, kind: 'note', id: row.id, version: row.version, digest: row.digest }
    ensure(row.state === 'accepted' && row.result, 'not_accepted', 'An input has no accepted result.')
    return { source, kind: 'result', id: row.id, run: row.result }
  })
}
function textOf(data: unknown, limit: number) {
  ensure(
    data !== undefined && data !== null,
    'output_missing',
    'Provide a single complete output for this rubric.',
  )
  const text = typeof data === 'string' ? data : coreEncode(data)
  ensure(
    text.length <= limit * 2 && [...text].length <= limit,
    'evidence_size',
    `Use evidence of at most ${limit} characters per source.`,
  )
  clean(text)
  return text
}
export function rubricSource(ref: InputRef, value: unknown): GradeSource {
  if (ref.kind === 'note') {
    ensure(typeof value === 'string', 'source_missing', 'The pinned note body is unavailable.')
    return { id: ref.source, kind: 'artifact', text: textOf(value, 24000) }
  }
  return { id: ref.source, kind: 'trace', text: textOf(value, 24000) }
}
function atPointer(value: unknown, key: string): unknown {
  for (const part of key.split('/').slice(1)) {
    const k = part.replaceAll('~1', '/').replaceAll('~0', '~')
    if (
      !value ||
      typeof value !== 'object' ||
      !Object.hasOwn(value, k) ||
      (Array.isArray(value) && !/^(?:0|[1-9][0-9]{0,9})$/.test(k))
    )
      return undefined
    value = (value as ObjectData)[k]
  }
  return value
}
function documentFrom(source: string) {
  try {
    return readExactDocument(source)
  } catch {
    throw new RubricError(
      'unsupported_document',
      'Use valid JSON with unique keys, safe integers and at most 16 nested levels.',
    )
  }
}
export function buildGradePacket(r: Rubric, ctx: GradeContext, evidence: GradeSource[]): GradePacket {
  validateRubric(r)
  const names = sourceNames(r)
  ensure(
    evidence.length === names.length &&
      evidence.every(
        (e, i) =>
          e.id === names[i] &&
          e.kind === (e.id.startsWith('note') ? 'artifact' : 'trace') &&
          typeof e.text === 'string' &&
          [...e.text].length <= 24000,
      ),
    'evidence_mismatch',
    'Read the complete set of pinned inputs.',
  )
  const output = textOf(ctx.output, 20000)
  ensure(
    !!output.trim() && /[^\s\u0085\u001c-\u001f]/u.test(output),
    'output_missing',
    'Provide a nonempty output.',
  )
  const docs = new Map<string, unknown>()
  const criteria = r.criteria.map(({ check, ...criterion }): Criterion<EvidenceCheck> => {
    if (check.type !== 'matches_input') return { ...criterion, check }
    const id = check.from
    if (!docs.has(id)) docs.set(id, documentFrom(evidence.find((e) => e.id === id)!.text))
    const value = atPointer(docs.get(id), check.at)
    ensure(value !== undefined, 'field_missing', 'A required field is missing from a pinned input.')
    compareValue(value)
    return { ...criterion, check: { type: 'json_equals', source: 'output', pointer: check.pointer, value } }
  })
  const task = ctx.task
    ? { id: ctx.task.id, instruction: ctx.task.title + '\n' + ctx.task.acceptance }
    : { id: 'standalone', instruction: 'Check the submitted output against ' + r.name }
  identifier(task.id)
  label(task.instruction, 8000, 'task instruction')
  label(ctx.run, 100, 'run ID')
  const packet: GradePacket = {
    schema: 'agent-core.grade.v1',
    task,
    agent: { name: 'Poggle', revision: ctx.run },
    output,
    evidence,
    rubric: { ...r, criteria },
  }
  ensure(
    encoder.encode(coreEncode(packet)).length <= 384 * 1024,
    'packet_size',
    'Reduce the evidence to 384 KiB.',
  )
  return packet
}

type CheckStatus = 'pass' | 'fail' | 'unverified'
export type RubricRow = {
  id: string
  status: CheckStatus
  source?: string
  line?: number
  start?: number
  end?: number
}
function cite(text: string, index: number, span: number) {
  // Agent Core indexes Unicode code points. There are no text excerpts in
  // receipts. A trusted reader can recover them from the packet by offsets.
  const prefix = text.slice(0, index)
  const start = [...prefix].length
  return { line: prefix.split('\n').length, start, end: start + span }
}

export function scorePacket(packet: GradePacket) {
  const texts = new Map(packet.evidence.map((e) => [e.id, e.text]))
  texts.set('output', packet.output)
  const docs = new Map<string, unknown>()
  let earned = 0,
    possible = 0,
    uncertain = false
  const failed_gates: string[] = []
  const criteria = packet.rubric.criteria.map(({ id, weight, gate, check }): RubricRow => {
    possible += weight
    if (check.type === 'semantic') {
      uncertain = true
      return { id, status: 'unverified' }
    }
    const { source } = check
    const raw = texts.get(source)
    ensure(raw !== undefined, 'source_missing', 'The packet lacks a required evidence source.')
    let match = true
    let location = cite(raw, 0, Math.min(250, [...raw].length))
    if (check.type === 'contains' || check.type === 'excludes') {
      const i = raw.indexOf(check.value)
      match = i >= 0 === (check.type === 'contains')
      if (i >= 0) location = cite(raw, i, [...check.value].length)
    } else if (check.type === 'json_equals') {
      if (!docs.has(source)) docs.set(source, documentFrom(raw))
      const actual = atPointer(docs.get(source), check.pointer)
      match = actual !== undefined && coreEncode(actual) === coreEncode(check.value)
    }
    if (match) earned += weight
    else if (gate) failed_gates.push(id)
    return { id, status: match ? 'pass' : 'fail', source, ...location }
  })
  // Compare integers before rounding. Display uses one decimal, half up.
  const verdict = failed_gates.length
    ? 'fail'
    : uncertain
      ? 'review'
      : earned * 100 >= packet.rubric.threshold * possible
        ? 'pass'
        : 'fail'
  const score = uncertain ? null : Math.floor((2000 * earned + possible) / (2 * possible)) / 10
  return {
    engine: 'agent-core.engine.v1',
    verdict,
    score,
    earned,
    possible,
    failed_gates,
    criteria,
  } as const
}
export type CoreScore = ReturnType<typeof scorePacket>
export function reportGrade(packet: GradePacket, packet_sha256: string, rubric_sha256: string) {
  const assessment = { ...scorePacket(packet), packet_sha256, rubric_sha256 }
  const result = assessment.verdict === 'review' ? 'neutral' : assessment.verdict
  const detail = assessment.failed_gates.length
    ? 'Required checks failed for ' + assessment.failed_gates.join(', ') + '.'
    : assessment.score === null
      ? 'A semantic criterion needs an independent judgment.'
      : `Weighted score ${assessment.score}% against ${packet.rubric.threshold}%.`
  return { result, detail, assessment } as const
}
