// Local SQLite write and migration overhead for the two ready indexes.
// Compare the same rows, changing only the indexes. No customer database.
import { strict as assert } from 'node:assert'
import { fixture, base } from '../test/database'
import { migrate } from '../src/model'
const total = Number(process.argv[2] ?? 16384)
const rounds = Number(process.argv[3] ?? 3)
assert.ok(Number.isInteger(total) && total >= 100 && total <= 250000)
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 20)
const four = (rows: number[]) => {
  const sorted = rows.toSorted((a, b) => a - b)
  const middle = Math.floor(rows.length / 2)
  return {
    median: Number(((sorted[middle]! + sorted[rows.length - 1 - middle]!) / 2).toFixed(2)),
    range: [Number(sorted[0]!.toFixed(2)), Number(sorted.at(-1)!.toFixed(2))],
  }
}
const results: Record<
  string,
  {
    insert: number[]
    change: number[]
    reopen: number[]
    rebuild: number[]
    indexBytes: number
    rows: number
  }
> = {}
const sample = (measure: () => unknown) => {
  const at = performance.now()
  measure()
  return performance.now() - at
}
for (let trial = 0; trial < rounds; trial++) {
  const modes = ['baseline', 'skill', 'both']
  for (let i = 0; i < modes.length; i++) {
    const mode = modes[(trial + i) % modes.length]!
    const { db, owner, project, suite } = fixture()
    const r: (typeof results)[string] = (results[mode] ??= {
      insert: [],
      change: [],
      reopen: [],
      rebuild: [],
      indexBytes: 0,
      rows: 0,
    })
    suite()
    if (mode === 'baseline') db.db.exec('DROP INDEX ready_skill')
    if (mode !== 'both') db.db.exec('DROP INDEX ready_profile')
    const store = db.db
      .prepare(`WITH RECURSIVE gen(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM gen WHERE i+1<?)
    INSERT INTO tasks(id,project,title,brief,acceptance,priority,skill,suite,needs_review,tokens,cents,max_attempts,state,version,ready_at,created,updated,author)
    SELECT 'job_'||i,?,'Review','','Done',i%5,'skill'||(i%16),CASE WHEN i%5=0 THEN NULL ELSE 'quality' END,
    1,1,1,3,'queued',1,?,?,?,'user:owner' FROM gen`)
    r.insert.push(sample(() => store.run(total, project, base, base, base)))
    r.indexBytes = db.query(
      "SELECT COALESCE(SUM(pgsize),0) bytes FROM dbstat WHERE name IN ('ready_skill','ready_profile')",
    )[0]!.bytes
    r.change.push(sample(() => db.db.exec("UPDATE tasks SET state='blocked' WHERE rowid%4=0")))
    const before = db.query('SELECT project,resources,n,latest FROM ready_totals')
    const open = () => migrate(db, owner.org)
    r.rebuild.push(sample(open))
    r.reopen.push(sample(open))
    assert.deepEqual(db.query('SELECT project,resources,n,latest FROM ready_totals'), before)
    assert.equal(db.query('SELECT count(*) n FROM tasks')[0]!.n, total)
    const rows = db.query(
      "SELECT count(*) n FROM tasks INDEXED BY ready_skill WHERE state='queued' AND unmet=0 AND attempts<max_attempts",
    )[0]!.n
    assert.equal(rows, total - Math.floor(total / 4))
    r.rows = rows
    assert.equal(db.query('PRAGMA integrity_check')[0]!.integrity_check, 'ok')
    db.db.close()
  }
}
console.log(
  JSON.stringify({
    synthetic: true,
    unit: 'ms',
    total,
    rounds,
    results: Object.fromEntries(
      Object.entries(results).map(([name, r]) => [
        name,
        {
          ...r,
          insert: four(r.insert),
          change: four(r.change),
          reopen: four(r.reopen),
          rebuild: four(r.rebuild),
        },
      ]),
    ),
  }),
)
