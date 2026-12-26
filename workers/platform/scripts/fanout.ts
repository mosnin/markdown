// Release benchmark for edits which affect entire projects. Every row is
// planned through Engine. Instrument SQL argument size independently of workerd.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { fixture } from '../test/database'
import type { Row, Atom } from '../src/model'
const n = Number(process.argv[2] ?? 60000)
assert.ok(n >= 100 && n <= 100000 && n % 100 === 0)
const { db, send, project, owner, worker } = fixture()
const times: Record<string, number> = {}
let largest = 0
const raw = db.query.bind(db)
db.query = <T extends Row = Row>(sql: string, ...args: Atom[]) => {
  for (const x of args) if (typeof x === 'string') largest = Math.max(largest, Buffer.byteLength(x))
  return raw<T>(sql, ...args)
}
function check<T>(key: string, f: () => T) {
  const before = performance.now(),
    reply = f()
  times[key] = Math.round(performance.now() - before)
  return reply
}
const note = send(owner, 'note.save', { project, title: 'Scale', body: 'Initial', expected: 0 })
const standard = { project, name: 'Updated', cases: [{ key: 'ok', expected: true }], slug: 'purpose' }
send(owner, 'suite.publish', { ...standard, expected: 0 })
check('plan', () => {
  for (let i = 0; i < n; i += 100)
    send(owner, 'work.plan', {
      project,
      tasks: Array.from({ length: 100 }, (_, j) => ({
        ref: 't' + j,
        title: 'Compare ' + (i + j),
        acceptance: 'Recompute',
        suite: 'purpose',
        notes: [note.id],
        requires: j % 5 ? ['t' + (j - 1)] : [],
      })),
    })
})
const { leases } = send(worker, 'work.claim', { project, slots: [{}, {}, {}, {}] })
assert.equal(leases.length, 4)
assert.equal(
  check('standard', () => send(owner, 'suite.publish', { ...standard, expected: 1 })).reopened,
  n,
)
assert.equal(send(owner, 'workspace').budget.active, 0)
assert.equal(
  check('source', () =>
    send(owner, 'note.save', { project, title: 'Scale', id: note.id, body: 'Changed', expected: 1 }),
  ).affected,
  n,
)
check('project', () =>
  send(owner, 'project.edit', {
    id: project,
    expected: 1,
    name: 'Scale',
    goal: 'Measure high fan-out changes',
    status: 'active',
    maxActive: 32,
    budgetCents: 0,
  }),
)
assert.deepEqual(db.query("SELECT count(*) n FROM tasks WHERE version>=4 AND state='queued'")[0]?.n, n)
assert.equal(db.query('SELECT count(*) n FROM tasks WHERE unmet=0')[0]?.n, n / 5)
assert.equal(send(worker, 'focus').ready, n / 5)
assert.ok(largest < 2 * 1024 * 1024)
console.log(
  JSON.stringify(
    {
      system: 'Local SQLite. Synthetic work graph. Wall time in milliseconds.',
      tasks: n,
      times,
      maxSQLArgumentBytes: largest,
    },
    null,
    2,
  ),
)
