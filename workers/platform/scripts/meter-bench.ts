// Count SQLite changes separately from billing. The same harness can be
// copied to a pre-instrumentation checkout for a matched comparison.
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { fixture, base } from '../test/database'
import { Telemetry } from '../src/telemetry'
const { db, suite, send, worker, owner, project } = fixture()
const telemetry = new Telemetry(db, owner.org)
const tasks = Number(process.argv[2] || 1024)
assert.ok(tasks > 0 && tasks % 32 === 0 && tasks <= 8192)
suite()
send(owner, 'policy.save', { expected: 0, values: { humanReview: false, maxActive: 32, maxPerActor: 16 } })
const before = db.query('SELECT total_changes() n')[0]!.n
const started = performance.now()
for (let i = 0; i < tasks; i += 32) {
  const jobs = send(owner, 'work.plan', {
    project,
    tasks: Array.from({ length: 32 }, (_, j) => ({
      title: 'Item ' + (i + j),
      acceptance: 'Check',
      suite: 'quality',
      review: false,
    })),
  }).tasks
  for (let x = 0; x < 32; x += 8) {
    const { leases } = send(worker, 'work.claim', {
      project,
      slots: Array.from({ length: 8 }, (_, j) => ({ name: 'runner-' + j })),
    })
    assert.equal(leases.length, 8)
    for (const a of leases) {
      const response = send(worker, 'work.step', {
        session: a.session,
        task: a.task,
        progress: 'Complete',
        action: 'submit',
        artifact: { output: 'verified' },
        usage: { tokens: 75, cents: 2 },
      })
      assert.equal(response.state, 'accepted')
    }
  }
  assert.equal(jobs.length, 32)
}
const changes = db.query('SELECT total_changes() n')[0]!.n - before
const elapsed = performance.now() - started
const observe = performance.now()
const live = 'live' in telemetry ? (telemetry as any).live(base) : null
if (live) {
  assert.equal(live.signals.passed, tasks)
  assert.equal(live.signals.autoAccepted, tasks)
  assert.equal(live.signals.claims, tasks)
  assert.equal(live.signals.tokens, tasks * 75)
  assert.equal(live.signals.cents, tasks * 2)
  assert.equal(live.signals.missingUsage, 0)
}
const read = performance.now() - observe
console.log(
  JSON.stringify({
    tasks,
    changes,
    elapsed,
    changesPerTask: changes / tasks,
    previewMs: read,
    signals: live?.signals,
  }),
)
