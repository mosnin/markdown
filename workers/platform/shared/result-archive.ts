import { readSignedRecord, type SignedRecord } from './signed-record.ts'
import { compactVerify, importJWK, type JWK } from 'jose'
import { trustedSigningKey, digestJson } from './attest.ts'
import {
  byteLimit,
  pageLimit,
  maxRecords,
  resultType,
  resultFormat,
  resultIssuer,
  resultAudience,
  type ResultFact,
  type ResultPage,
  type ResultLink,
} from './result-format.ts'

export type ResultFile = {
  format: typeof resultFormat
  key: JWK
  pages: (string | SignedRecord)[]
  artifact?: unknown
}
export type ExpectedResult = {
  org: string
  project: string
  task: string
  run: string
  pin: string
  outputDigest?: string
  requireChecks?: boolean
  requireOutput?: boolean
  maxTasks?: number
  maxPages?: number
}
type Dict = Record<string, any>
export class ResultError extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}
function ensure(value: unknown, code = 'invalid_archive'): asserts value {
  if (!value) throw new ResultError(code)
}
function object(x: unknown): x is Dict {
  return !!x && typeof x === 'object' && !Array.isArray(x)
}
const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,127}$/.test(v)
const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0
const only = (r: Dict, names: string[]) => Object.keys(r).every((k) => names.includes(k))
function scope(opts: ExpectedResult) {
  ensure(
    object(opts) &&
      [opts.org, opts.project, opts.task, opts.run].every(id) &&
      only(opts, [
        'org',
        'project',
        'task',
        'run',
        'pin',
        'outputDigest',
        'requireChecks',
        'requireOutput',
        'maxTasks',
        'maxPages',
      ]) &&
      (opts.outputDigest === undefined || digest(opts.outputDigest)) &&
      (opts.requireChecks === undefined || typeof opts.requireChecks === 'boolean') &&
      (opts.requireOutput === undefined || typeof opts.requireOutput === 'boolean'),
    'expectation_required',
  )
  ensure(typeof opts.pin === 'string' && /^[A-Za-z0-9_-]{43}$/.test(opts.pin), 'proof_key_unconfirmed')
  const { maxTasks = 1024, maxPages = 1024 } = opts
  ensure(
    positive(maxTasks) && positive(maxPages) && maxTasks <= maxRecords && maxPages <= maxRecords,
    'archive_limit',
  )
  return { ...opts, maxTasks, maxPages }
}
function bytes(value: unknown) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength
  } catch {
    throw new ResultError('invalid_archive')
  }
}
function validLink(p: ResultLink) {
  ensure(object(p) && id(p.task) && positive(p.version) && id(p.run))
}
function validFact(r: ResultFact, requireChecks: boolean) {
  validLink(r)
  ensure([r.record, r.output, r.inputs, r.requirement].every(digest))
  ensure(
    typeof r.requiresReview === 'boolean' &&
      (r.decision === null || digest(r.decision)) &&
      (r.reproduction === null || digest(r.reproduction)),
  )
  const manual = r.basis === 'manual_review'
  ensure(
    manual
      ? (r.grade === 'hold' || r.grade === 'pass') && r.standard === null && r.standardRevision === null
      : r.basis === 'submitted_output' &&
          r.grade === 'pass' &&
          digest(r.standard) &&
          positive(r.standardRevision),
  )
  ensure(!(manual || r.requiresReview) || r.decision, 'review_missing')
  ensure(!requireChecks || !manual, 'verification_missing')
  ensure(Array.isArray(r.needs) && r.needs.length <= 24)
  const ids = new Set<string>()
  for (const p of r.needs) {
    validLink(p)
    ensure(p.task !== r.task && !ids.has(p.task), 'dependency_mismatch')
    ids.add(p.task)
  }
}
async function verifier(key: JWK, pin: string) {
  try {
    ensure(object(key) && only(key, ['kid', 'kty', 'x', 'y', 'use', 'alg', 'crv']))
    return await importJWK(await trustedSigningKey(key, pin), 'ES256')
  } catch {
    throw new ResultError('proof_key_unconfirmed')
  }
}
type VerifyKey = Awaited<ReturnType<typeof verifier>>
async function authenticate(signed: string | SignedRecord, key: VerifyKey, expected: ExpectedResult) {
  if (typeof signed === 'string') ensure(signed.length > 0 && signed.length <= 131072)
  let p: ResultPage
  try {
    if (typeof signed !== 'string')
      p = await readSignedRecord(signed, key, expected.pin, resultType, 131072)
    else {
      const { payload, protectedHeader: h } = await compactVerify(signed, key, { algorithms: ['ES256'] })
      ensure(
        h.typ === resultType &&
          h.kid === expected.pin &&
          h.alg === 'ES256' &&
          only(h, ['kid', 'typ', 'alg']),
      )
      p = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
    }
  } catch {
    throw new ResultError('invalid_result_signature')
  }
  ensure(
    object(p) && p.format === resultFormat && p.issuer === resultIssuer && p.audience === resultAudience,
  )
  ensure(p.org === expected.org && p.project === expected.project, 'scope_changed')
  ensure(
    Number.isSafeInteger(p.cursor) &&
      p.cursor >= 0 &&
      positive(p.observed) &&
      typeof p.first === 'boolean' &&
      typeof p.included === 'boolean' &&
      Array.isArray(p.records) &&
      p.records.length > 0 &&
      p.records.length <= pageLimit,
  )
  ensure(p.first ? p.records.length === 1 : !p.included)
  for (const r of p.records) validFact(r, expected.requireChecks !== false)
  return p
}

// Exact closure with an iterative cycle check. Repeated parents in a diamond
// must point to the same task, run and revision. A page cannot supply an
// unrelated result, even if the workspace genuinely signed that other result.
class Closure {
  readonly records = new Map<string, ResultFact>()
  readonly outstanding = new Map<string, ResultLink>()
  readonly runs = new Set<string>()
  readonly opts: ReturnType<typeof scope>
  readonly first: ResultPage
  oldest: number
  newest: number
  constructor(opts: ReturnType<typeof scope>, first: ResultPage, selected?: readonly ResultLink[]) {
    this.opts = opts
    this.first = first
    this.oldest = this.newest = first.observed
    const root = first.records[0]
    ensure(first.first && root.task === opts.task && root.run === opts.run, 'scope_changed')
    ensure(!opts.outputDigest || root.output === opts.outputDigest, 'output_mismatch')
    ensure(!opts.requireOutput || first.included, 'output_required')
    // For a delivery review, seed only the operator's pinned tasks. No
    // extra top-level task can be introduced by an archive or response.
    for (const r of selected ?? [root]) {
      validLink(r)
      ensure(!this.outstanding.has(r.task), 'dependency_mismatch')
      this.outstanding.set(r.task, r)
    }
    this.add(first)
  }
  add(page: ResultPage) {
    ensure(
      page.first === (this.records.size === 0) && page.cursor === this.first.cursor,
      'snapshot_changed',
    )
    this.oldest = Math.min(this.oldest, page.observed)
    this.newest = Math.max(this.newest, page.observed)
    for (const r of page.records) {
      const expected = this.outstanding.get(r.task)
      ensure(
        expected && expected.run === r.run && expected.version === r.version && !this.runs.has(r.run),
        'dependency_mismatch',
      )
      this.outstanding.delete(r.task)
      this.records.set(r.task, r)
      this.runs.add(r.run)
      for (const n of r.needs) {
        const known = this.records.get(n.task) ?? this.outstanding.get(n.task)
        if (known) ensure(known.run === n.run && known.version === n.version, 'dependency_mismatch')
        else this.outstanding.set(n.task, n)
      }
      ensure(this.records.size + this.outstanding.size <= this.opts.maxTasks, 'archive_limit')
    }
  }
  next(limit: number) {
    const runs: string[] = []
    for (const item of this.outstanding.values()) {
      runs.push(item.run)
      if (runs.length === limit) break
    }
    return runs
  }
  counts() {
    ensure(!this.outstanding.size, 'archive_incomplete')
    const edgeCount = new Map<string, number>()
    let edges = 0,
      manual = 0,
      independent = 0,
      reproduced = 0
    const decisions = []
    for (const r of this.records.values()) {
      for (const n of r.needs) {
        edgeCount.set(n.task, (edgeCount.get(n.task) ?? 0) + 1)
        edges++
      }
      if (r.basis === 'manual_review') manual++
      if (r.decision) independent++
      if (r.reproduction) reproduced++
      decisions.push([r.task, r.run, r.record, r.decision ?? '', r.reproduction ?? ''])
    }
    // A selected deliverable can itself be a prerequisite of another
    // selection. Start at every sink and visit each task exactly once.
    const queue = [...this.records.keys()].filter((task) => !edgeCount.has(task))
    for (let i = 0; i < queue.length; i++)
      for (const n of this.records.get(queue[i])!.needs) {
        const remaining = edgeCount.get(n.task)! - 1
        edgeCount.set(n.task, remaining)
        if (remaining === 0) queue.push(n.task)
      }
    ensure(queue.length === this.records.size, 'dependency_mismatch')
    return { edges, manual, independent, reproduced, decisions }
  }
  async report(file: ResultFile) {
    const root = this.first.records[0]
    const { edges, manual, independent, reproduced, decisions } = this.counts()
    ensure(this.first.included === Object.hasOwn(file, 'artifact'), 'output_mismatch')
    if (this.first.included) {
      ensure(
        object(file.artifact) &&
          only(file.artifact, ['output', 'outputs']) &&
          bytes(file.artifact) <= 400000,
        'output_mismatch',
      )
      let output
      try {
        output = await digestJson(file.artifact)
      } catch {
        throw new ResultError('output_mismatch')
      }
      ensure(output === root.output, 'output_mismatch')
    }
    decisions.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const { org, project, pin } = this.opts
    const checked = this.records.size
    return {
      format: resultFormat,
      status: 'historical' as const,
      org,
      project,
      task: root.task,
      run: root.run,
      pin,
      cursor: this.first.cursor,
      from: this.oldest,
      through: this.newest,
      pages: file.pages.length,
      included: this.first.included,
      outputDigest: root.output,
      checked,
      edges,
      passed: checked - manual,
      manual,
      independent,
      reproduced,
      digest: await digestJson({ project, task: root.task, inputDigest: null, decisions }),
    }
  }
}
export type ResultReport = Awaited<ReturnType<Closure['report']>>

// Reuse the single-result page verifier, scope checks, size bounds and
// graph closure. A result selection never reads or contains the artifact.
export async function openResultSet(
  expected: ExpectedResult,
  selected: readonly ResultLink[],
  publicKey: JWK,
  signed: string | SignedRecord,
) {
  const opts = scope({ ...expected, requireChecks: true, requireOutput: false })
  const key = await verifier(publicKey, opts.pin)
  const verify = async (value: string | SignedRecord) => {
    const page = await authenticate(value, key, opts)
    ensure(!page.included, 'output_mismatch')
    return page
  }
  const first = await verify(signed)
  const graph = new Closure(opts, first, selected)
  return { graph, verify }
}

// Authenticate the first page before following any reference. Only the
// project, task, run and key fingerprint supplied by the reviewer are trusted.
// The verifier never contacts a service or opens an embedded link.
export async function inspectResultFile(input: unknown, expected: ExpectedResult) {
  const opts = scope(expected)
  ensure(
    object(input) &&
      input.format === resultFormat &&
      only(input, ['format', 'key', 'pages', 'artifact']) &&
      Array.isArray(input.pages) &&
      input.pages.length > 0,
  )
  ensure(input.pages.length <= opts.maxPages && bytes(input) <= byteLimit, 'archive_limit')
  const file = input as ResultFile
  const key = await verifier(file.key, opts.pin)
  const first = await authenticate(file.pages[0], key, opts)
  const graph = new Closure(opts, first)
  for (let i = 1; i < file.pages.length; i++) {
    graph.add(await authenticate(file.pages[i], key, opts))
  }
  return graph.report(file)
}

type Read = (op: string, input: Dict) => Promise<Dict>
export async function collectResultFile(
  expected: ExpectedResult,
  read: Read,
  includeOutput = false,
  { pageSize = pageLimit, parallel = 4 } = {},
) {
  ensure(
    positive(parallel) && parallel <= 4 && positive(pageSize) && pageSize <= pageLimit,
    'archive_limit',
  )
  const opts = scope(expected)
  ensure(typeof includeOutput === 'boolean' && (!opts.requireOutput || includeOutput), 'output_required')
  const { project, task, run } = opts
  const initial = await read('result.page', { project, runs: [run], includeOutput })
  const key = await verifier(initial.key, opts.pin)
  const first = await authenticate(initial.page, key, opts)
  ensure(first.included === includeOutput, 'output_mismatch')
  const graph = new Closure(opts, first)
  const file: ResultFile = {
    format: resultFormat,
    key: initial.key,
    pages: [initial.page],
    ...(includeOutput ? { artifact: initial.artifact } : {}),
  }
  let size = bytes(file)
  while (graph.outstanding.size) {
    ensure(file.pages.length < opts.maxPages, 'archive_limit')
    // Only fetch links already authenticated in this frontier. Keep a
    // deterministic merge order even if a later page completes first.
    const frontier = graph.next(Math.min(parallel, opts.maxPages - file.pages.length) * pageSize)
    const groups: string[][] = []
    for (let i = 0; i < frontier.length; i += pageSize) groups.push(frontier.slice(i, i + pageSize))
    const pages = await Promise.all(
      groups.map(async (runs) => {
        const response = await read('result.page', { project, runs, at: first.cursor })
        const page = await authenticate(response.page, key, opts)
        ensure(
          page.records.length === runs.length && page.records.every((row, i) => row.run === runs[i]),
          'dependency_mismatch',
        )
        return { signed: response.page, page }
      }),
    )
    for (const { signed, page } of pages) {
      size += bytes(signed) + 1
      ensure(size <= byteLimit, 'archive_limit')
      graph.add(page)
      file.pages.push(signed)
    }
  }
  const report = await graph.report(file)
  // Do not release a partial file or mix results from different snapshots.
  // A separate live comparison is required for decisions made after export.
  const end = await read('graph.trace', {
    project,
    root: { kind: 'task', id: task },
    direction: 'upstream',
    limit: 1,
    at: first.cursor,
  })
  const current = end.items?.[0]
  ensure(
    end.cursor === first.cursor &&
      end.project === project &&
      current?.id === task &&
      current.version === first.records[0].version &&
      current.run === run &&
      current.state === 'accepted',
    'snapshot_changed',
  )
  ensure(bytes(file) <= byteLimit, 'archive_limit')
  return { file, report }
}

export function reconcileResult(report: ResultReport, chain: Dict) {
  ensure(
    chain &&
      chain.project === report.project &&
      chain.task === report.task &&
      chain.run === report.run &&
      chain.digest === report.digest &&
      chain.checked === report.checked &&
      chain.edges === report.edges &&
      chain.independent === report.independent &&
      chain.reproduced === report.reproduced &&
      chain.manual === report.manual &&
      chain.passed === report.passed,
    'archive_changed',
  )
  ensure(positive(chain.expires) && chain.expires > Date.now(), 'evidence_expired')
  return { ...report, status: 'confirmed' as const, liveCursor: chain.cursor, expires: chain.expires }
}
