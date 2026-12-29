// Synthetic priority queues on local SQLite. Includes lease validation and
// reservation. Excludes network, gateway time, setup and operator review.
import assert from 'node:assert/strict'
import { fixture, base } from '../test/database'
import { Context } from '../src/context'
import { claim } from '../src/work'
import type { Sql, Row, Atom } from '../src/model'
const total = Number(process.argv[2] ?? 16384)
const repetitions = Number(process.argv[3] ?? 5)
// The one-index control substitutes only the planner hint in the traced
// query. Keep all filters and the arbitration policy identical.
const indexMode = process.argv[4] ?? 'both'
assert.ok(indexMode === 'both' || indexMode === 'skill')
const depth = total / 16
assert.ok(Number.isSafeInteger(depth) && depth >= 256 && depth <= 62500)
assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 100)
const { db, worker, project, suite, send, owner } = fixture()
if (indexMode === 'skill') db.db.exec('DROP INDEX ready_profile')
const standard = suite()
send(owner, 'suite.publish', {
  project,
  slug: 'second',
  name: 'Other',
  expected: 0,
  cases: [{ key: 'done', expected: 'yes' }],
})
const start = performance.now()
db.db
  .prepare(
    `WITH RECURSIVE gen(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM gen WHERE i+1<?)
 INSERT INTO tasks(id,project,title,brief,acceptance,priority,skill,suite,needs_review,tokens,cents,max_attempts,state,version,ready_at,created,updated,author)
 SELECT 'job_'||i,?,'Review','','Done',2,'skill'||CAST(i/? AS INTEGER),CASE WHEN i%? >= ? THEN 'quality' ELSE 'second' END,1,1,1,3,'queued',1,?,?,?,'user:owner' FROM gen`,
  )
  .run(total, project, depth, depth, depth - 20, base, base, base)
const setupMs = performance.now() - start
const space = db.query("SELECT count(*) pages,sum(pgsize) bytes FROM dbstat WHERE name LIKE 'ready%'")[0]
const pins = { suites: [{ slug: 'quality', digest: standard.digest }] }
const width = Array.from({ length: 16 }, (_, i) => ['skill' + i])
const extended = Array.from({ length: 16 }, (_, i) =>
  Array.from({ length: 32 }, (_, j) => 'unused' + (32 * i + j)),
)
const cases: [string, string[][], unknown, number][] = [
  ['front', width.map(() => ['skill0']), { requireSuite: false }, 16],
  ['last', width.map(() => ['skill15']), { requireSuite: false }, 16],
  ['pinned', width.map(() => ['skill15']), pins, 16],
  ['changed', [['skill15']], { suites: [{ slug: 'quality', digest: '0'.repeat(64) }] }, 0],
  ['empty', [['skill17']], pins, 0],
  ['multiple', [['skill14', 'skill15']], { requireSuite: false }, 1],
  ['specialists', width, {}, 16],
  ['untyped', width, undefined, 16],
  ['mixed', width.map((s, i) => (i % 2 ? [...s, ...width[i - 1]!] : s)), {}, 16],
  ['wide', width.map(() => width.flat()), { requireSuite: false }, 16],
  ['sparse', extended.map((row, i) => [...row.slice(0, -1), 'skill' + i]), pins, 16],
  ['absent', extended, pins, 0],
  ['standards', width, pins, 16],
]
const round = (v: number) => Number(v.toFixed(3))
console.log(
  JSON.stringify({
    synthetic: true,
    indexMode,
    total,
    repetitions,
    setupMs: round(setupMs),
    indexes: space,
  }),
)
const values = new Map<string, number[]>()
const queryTimes = new Map<string, number[]>()
const last = new Map<string, Row>()
let missed = 0
for (let j = -1; j < repetitions; j++) {
  for (const [name, skills, match, expected] of cases) {
    db.db.exec('SAVEPOINT model')
    try {
      let selects = 0,
        rows = 0,
        selectMs = 0,
        maxBytes = 0
      const traced: Sql = {
        transaction: (f) => db.transaction(f),
        query<T extends Row>(sql: string, ...params: Atom[]) {
          if (indexMode === 'skill')
            sql = sql.replaceAll('INDEXED BY ready_profile', 'INDEXED BY ready_skill')
          const start = performance.now()
          const data = db.query<T>(sql, ...params)
          if (
            sql.includes('SELECT t.id,t.skill,t.cents,t.tokens') ||
            sql.includes('SELECT 1 FROM tasks t WHERE t.project=')
          ) {
            selects++
            rows += data.length
            selectMs += performance.now() - start
            maxBytes = Math.max(maxBytes, Buffer.byteLength(sql))
          }
          return data
        },
      }
      const c = new Context(traced, worker, base + 10000, 'bench')
      c.policy.maxPerActor = 16
      const t = performance.now()
      const { leases } = claim(c, { project, slots: skills.map((s) => ({ skills: s })), match })
      const ms = performance.now() - t
      const filled = leases.length
      assert.ok(filled <= expected)
      if (j >= 0) {
        if (!values.has(name)) values.set(name, [])
        values.get(name)!.push(ms)
        if (!queryTimes.has(name)) queryTimes.set(name, [])
        queryTimes.get(name)!.push(selectMs)
        if (filled < expected) missed++
        last.set(name, { filled, expected, selects, rows, maxBytes })
      }
    } finally {
      db.db.exec('ROLLBACK TO model;RELEASE model')
    }
  }
}
for (const [name, times] of values) {
  const data = times.sort((a, b) => a - b)
  const midpoint = (sorted: number[]) =>
    round((sorted[Math.floor(sorted.length / 2)]! + sorted[Math.ceil(sorted.length / 2) - 1]!) / 2)
  const median = midpoint(data)
  const selectMs = midpoint(queryTimes.get(name)!.sort((a, b) => a - b))
  const p95 = round(data[Math.ceil(data.length * 0.95) - 1]!)
  console.log(JSON.stringify({ name, median, p95, selectMs, ...last.get(name) }))
}
db.db.close()
assert.equal(missed, 0)
