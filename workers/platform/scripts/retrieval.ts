// Real storage, engine, ranking and packing. Uses synthetic vectors, no model or network.
import { fixture, base } from '../test/database'
import assert from 'node:assert/strict'
import { SemanticIndex } from '../src/semantic'
import { querySchema } from '../src/discovery'
const { db, send, owner, worker, project, engine } = fixture()
const [tasks, notes] = process.argv.slice(2).map(Number)
assert.ok(tasks && tasks >= 1000 && tasks <= 200000 && tasks % 100 === 0)
assert.ok(notes && notes >= 1024 && notes <= 100000)
const start = performance.now()
for (let i = 0; i < tasks; i += 100)
  send(owner, 'work.plan', {
    project,
    tasks: Array.from({ length: 100 }, (_, n) => ({
      title: 'Process receipt number ' + (i + n),
      brief:
        'Task group g' + ((i + n) % 100) + '. ' + (i + n === 23 ? 'Key incident' : 'Normal transaction'),
      acceptance: 'Read back status for each order',
    })),
  })
const saved = performance.now()
for (let i = 0; i < notes; i += 100)
  db.transaction(() => {
    for (let j = i; j < Math.min(i + 100, notes); j++)
      db.query(
        'INSERT INTO notes VALUES(?,1,?,?,?,?,?,NULL,?,?)',
        'note_' + j,
        project,
        owner.actor,
        'Receipt check ' + j,
        'Verify group h' + (j % 30) + ' before retry',
        'dg',
        owner.actor,
        base + j,
      )
  })
send(owner, 'search.configure', {
  project,
  expected: 0,
  enabled: true,
  consent: true,
  max: 5000,
  agents: true,
})
const built = performance.now()
const data = Array.from({ length: 128 }, (_, i) =>
  Array.from({ length: 1024 }, (_, d) => Math.cos(((i + 1) * d) / 5) * 0.03),
)
let n = 0
const index = new SemanticIndex(db, {
  run: async (_, { text }) => ({ data: text.map(() => data[n++ % 128]) }),
})
let at = base + 120000
const times: number[] = []
const status = () => engine.execute(owner, { op: 'search.status', input: { project } }, at).data
while (times.length < 1000) {
  const t = performance.now()
  const r = await index.update(at)
  if (!r) {
    if (!status().next) break
    at = status().next
    continue
  }
  assert.equal(r.ok, true)
  at += 2000
  times.push(performance.now() - t)
}
assert.equal(status().indexed, Math.min(8192, notes))
assert.equal(n, Math.min(8192, notes))
const indexed = performance.now()
const round = (n: number) => +n.toFixed(3)
const pct = (a: number[]) => {
  const s = a.slice().sort((x, y) => x - y)
  return {
    median: round(s[Math.floor(a.length / 2)]!),
    p95: round(s[Math.min(a.length - 1, Math.floor(0.95 * a.length))]!),
    max: round(s.at(-1)!),
  }
}
const profiles: Record<string, unknown> = {}
for (const [mode, q] of [
  ['terms', 'key inc'],
  ['terms', 'group g38'],
  ['phrase', 'receipt number'],
  ['terms', 'receipt'],
  ['terms', 'a'],
  ['terms', 'r'],
  ['hybrid', 'Reopen a purchase'],
  ['hybrid', 'receipt'],
] as const) {
  const input = querySchema.parse({ project, q, mode })
  const s: number[] = []
  let ids: string[] = []
  for (let i = 0; i < 26; i++) {
    const t = performance.now()
    const meaning = mode === 'hybrid' ? await index.query(status(), input, at) : undefined
    const r = engine.execute(worker, { op: 'search', input }, at++, meaning).data
    s.push(performance.now() - t)
    assert.equal(r.items.length, q === 'key inc' ? 1 : q === 'a' ? 0 : 8)
    if (i)
      assert.deepEqual(
        r.items.map((x: any) => x.id),
        ids,
      )
    ids = r.items.map((x: any) => x.id)
  }
  profiles[mode + ' ' + q] = { first: round(s[0]!), ...pct(s.slice(1)) }
}
const uncached: number[] = []
for (let i = 0; i < 25; i++) {
  const input = querySchema.parse({ project, mode: 'hybrid', q: 'Unrelated question ' + i })
  const t = performance.now()
  const meaning = await index.query(status(), input, at)
  assert.equal(meaning.cached, false)
  assert.equal(meaning.state, 'ready')
  const r = engine.execute(worker, { op: 'search', input }, at++, meaning).data
  assert.equal(r.items.length, 8)
  uncached.push(performance.now() - t)
}
profiles['hybrid uncached'] = pct(uncached)
console.log(
  JSON.stringify(
    {
      tasks,
      notes,
      label: 'Local SQLite, ms. Synthetic vectors and deterministic queries. Excludes network.',
      seed: round(saved - start),
      notesSetup: round(built - saved),
      index: round(indexed - built),
      batches: times.length,
      perBatch: pct(times),
      final: round(times.at(-1)!),
      profiles,
    },
    null,
    2,
  ),
)
db.db.close()
