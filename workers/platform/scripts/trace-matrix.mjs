// Use deterministic local plans and compare every distance with a separate
// graph implementation. The network size below counts JSON data only.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fixture } from '../test/database.ts'
import { walkGraph } from '../sdk/graph.mjs'

const total = Number(process.argv[2] ?? 10000)
assert.ok(Number.isInteger(total) && total >= 500 && total <= 100000)
const out = process.argv[3] ?? 'generated/traces'
await mkdir(out, { recursive: true })
const { send, owner, worker, project, db } = fixture()
let seed = 3301
const rnd = (n) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed % n
}
const parents = [],
  ids = [],
  index = new Map()
const start = performance.now()
const note = send(owner, 'note.save', { project, title: 'Source', body: 'Synthetic', expected: 0 }).id
const uses = []
for (let offset = 0; offset < total; offset += 100) {
  const tasks = []
  for (let i = offset; i < Math.min(offset + 100, total); i++) {
    const previous = i ? new Set([Math.floor((i - 1) / 4)]) : new Set()
    if (i > 4) {
      previous.add(rnd(i))
      previous.add(rnd(i))
      previous.add(i - 1)
    }
    parents.push([...previous])
    const link = i % 127 === 0 && i > 0
    if (link) uses.push(i)
    tasks.push({
      title: 'Inspect record ' + i,
      ref: 'r' + i,
      acceptance: 'Check once',
      notes: link ? [note] : [],
      requires: [...previous].map((j) => (j < offset ? ids[j] : 'r' + j)),
    })
  }
  for (const t of send(owner, 'work.plan', { project, tasks }).tasks) {
    index.set(t.id, ids.length)
    ids.push(t.id)
  }
  if (ids.length % 10000 === 0) console.error('Planned', ids.length)
}
const elapsed = (since) => Math.round((performance.now() - since) * 1000) / 1000
const planned = elapsed(start)
const measures = [],
  cases = []
const size = (data) => Buffer.byteLength(JSON.stringify(data))
const summaries = []
const whole = send(worker, 'graph', { project, limit: 100 })
const cursor = whole.cursor
const edgeCount = parents.reduce((sum, p) => sum + p.length, 0)
const allItems = db.query(
  'SELECT t.id,t.title,t.state,t.result,t.version,t.source,t.suite,t.unmet,t.skill,t.priority,t.deadline FROM tasks t WHERE t.project=?',
  project,
)
const fullBytes = size({
  items: allItems,
  edges: db.query('SELECT task,requires FROM edges'),
  inputs: db.query('SELECT task,note,1 AS version FROM inputs'),
  proofs: [],
})
for (let i = 0; i < 150; i++) {
  const id = ids[i % 3 ? rnd(total) : 0]
  const direction = i % 2 ? 'upstream' : 'downstream'
  const started = performance.now()
  const graph = send(worker, 'graph.trace', { project, root: { kind: 'task', id }, direction })
  measures.push({
    ms: elapsed(started),
    bytes: size(graph),
    n: graph.items.length,
    partial: graph.stop !== 'complete',
  })
}
function percentile(field, p) {
  return measures.map((m) => m[field]).sort((a, b) => a - b)[Math.floor(measures.length * p)]
}
for (const [i, direction] of [
  [0, 'downstream'],
  [total - 1, 'upstream'],
  [Math.floor(total / 2), 'downstream'],
  [null, 'downstream'],
]) {
  let bytes = 0,
    requests = 0
  const client = {
    project,
    read: async (op, input) => {
      const r = send(worker, op, { project, ...input })
      bytes += size(r)
      requests++
      return r
    },
  }
  const root = i === null ? { kind: 'note', id: note } : { kind: 'task', id: ids[i] }
  const started = performance.now(),
    reads = db.reads,
    statements = db.statements
  const result = await walkGraph(client, root, {
    direction,
    at: cursor,
    maxDepth: 4096,
    maxTasks: 100000,
    maxPages: 10000,
  })
  const ms = elapsed(started)
  assert.equal(result.stop, 'complete')
  const rows = result.items.map((t) => [
    index.get(t.id),
    t.hop,
    t.via === undefined ? null : index.get(result.items[t.via].id),
  ])
  assert.equal(new Set(rows.map((r) => r[0])).size, rows.length)
  cases.push({ i, direction, rows })
  const stats = {
    i,
    direction,
    ms,
    requests,
    bytes,
    tasks: rows.length,
    statements: db.statements - statements,
    rows: db.reads - reads,
  }
  console.error(JSON.stringify(stats))
  summaries.push(stats)
}
const summary = {
  total,
  edgeCount,
  plannedMs: planned,
  fullBytes,
  compact: {
    requests: measures.length,
    p50ms: percentile('ms', 0.5),
    p95ms: percentile('ms', 0.95),
    p95bytes: percentile('bytes', 0.95),
    maxBytes: percentile('bytes', 0.999),
    partial: measures.filter((m) => m.partial).length,
  },
  walks: summaries,
}
await writeFile(join(out, 'graph-cases.json'), JSON.stringify({ parents, uses, cases }))
await writeFile(join(out, 'timing.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary))
db.db.close()
