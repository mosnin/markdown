// Reuse the exact single-run verifier for bulk review. Coalesce reads for
// one group only. Each awaited operation suspends one replay. When every
// unfinished replay has arrived, serve the next set of compatible reads.
// A closing receipt can never reuse an opening or prerequisite receipt.
import { replayRubric } from '../shared/rubric-replay.ts'
import { PoggleError } from './errors.mjs'

const guard = (ok, code) => {
  if (!ok) throw new PoggleError(code)
}
const fail = (reason) => ({ status: 'rejected', reason })
const unwrap = (r) => {
  if (r.status === 'rejected') throw r.reason
  return r.value
}

async function batch(client, kind, work, options) {
  const queries = new Map()
  for (const w of work) {
    w.index = w.reads.map((q) => {
      const id = JSON.stringify(q)
      if (!queries.has(id)) queries.set(id, { query: q, index: queries.size })
      return queries.get(id).index
    })
  }
  const unique = Array.from(queries.values(), (v) => v.query)
  const answers = []
  for (let start = 0; start < unique.length; start += 16) {
    const page = unique.slice(start, start + 16)
    if (options.signal?.aborted) throw new PoggleError('check_cancelled')
    try {
      const rows =
        kind === 'read'
          ? await client.settleReads(page, { signal: options.signal })
          : await client.evidenceMany(page, options)
      guard(rows.length === page.length, 'invalid_batch')
      answers.push(...rows)
    } catch (err) {
      answers.push(...page.map(() => fail(err)))
    }
  }
  for (const w of work) w.resolve(w.index.map((i) => answers[i]))
}

async function group(client, rows, options) {
  let waiting = [],
    active = rows.length
  function drain() {
    if (!active || waiting.length !== active) return
    const kind = ['open', 'read', 'prior', 'close'].find((k) => waiting.some((w) => w.kind === k))
    const work = waiting.filter((w) => w.kind === kind)
    waiting = waiting.filter((w) => w.kind !== kind)
    batch(client, kind, work, options).catch((e) => {
      for (const w of work) w.reject(e)
    })
  }
  function enqueue(kind, reads) {
    return new Promise((resolve, reject) => {
      waiting.push({ kind, reads, resolve, reject })
      drain()
    })
  }
  const host = {
    project: client.project,
    async evidence(run, { expect }) {
      const [row] = await enqueue(Object.hasOwn(expect, 'record_digest') ? 'close' : 'open', [
        { run, expect },
      ])
      return unwrap(row)
    },
    async readMany(reads) {
      return (await enqueue('read', reads)).map(unwrap)
    },
    evidenceMany: (reads) => enqueue('prior', reads),
  }
  const jobs = rows.map(({ run, ...item }) =>
    replayRubric(host, run, { ...item, ...options }, guard, () => Math.max(Date.now(), client.now()))
      .then(({ report }) => report)
      .finally(() => {
        active--
        drain()
      }),
  )
  return Promise.allSettled(jobs)
}

export async function reviewRubrics(client, checks, options) {
  guard(Array.isArray(checks) && checks.length >= 1 && checks.length <= 64, 'invalid_batch')
  const rows = Array.from(checks, (r) => {
    guard(
      r &&
        typeof r === 'object' &&
        typeof r.run === 'string' &&
        Object.keys(r).every((k) =>
          ['run', 'task', 'suiteDigest', 'outputDigest', 'requireAccepted'].includes(k),
        ),
      'invalid_input',
    )
    return { ...r }
  })
  guard(new Set(rows.map((r) => r.run)).size === rows.length, 'duplicate_run')
  const results = []
  for (let i = 0; i < rows.length; i += 16) {
    if (options.signal?.aborted) throw new PoggleError('check_cancelled')
    results.push(...(await group(client, rows.slice(i, i + 16), options)))
  }
  if (options.signal?.aborted) throw new PoggleError('check_cancelled')
  const now = Math.max(Date.now(), client.now())
  return results.map((r) =>
    r.status === 'fulfilled' && !(r.value.expires > now) ? fail(new PoggleError('check_expired')) : r,
  )
}

export const passedRubric = (r) => r.accepted === true && r.grade === 'pass' && r.assessment === 'pass'
export function rubricSummary(rows) {
  const total = rows.length
  const result = {
    total,
    passed: 0,
    failed: 0,
    held: 0,
    pending: 0,
    unavailable: 0,
    exceptions: [],
    expires: null,
  }
  for (const [i, row] of rows.entries()) {
    if (row.status !== 'fulfilled') {
      result.unavailable++
      if (result.exceptions.length < 4) result.exceptions.push([i, 'unavailable'])
      continue
    }
    const r = row.value
    result.expires = Math.min(result.expires ?? Infinity, r.expires)
    if (passedRubric(r)) {
      result.passed++
      continue
    }
    const status =
      r.assessment === 'fail' || r.grade === 'fail'
        ? 'failed'
        : r.assessment !== 'pass' || r.grade !== 'pass'
          ? 'held'
          : 'pending'
    result[status]++
    if (result.exceptions.length < 4) result.exceptions.push([i, status])
  }
  return result
}
