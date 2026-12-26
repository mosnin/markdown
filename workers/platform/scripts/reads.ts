// Profile list, cursor and claim operations as an agent fleet drains a project.
// Uses real planning and claim transactions, a controlled clock and local SQLite.
import { fixture } from '../test/database'
import type { Row } from '../src/model'
import assert from 'node:assert/strict'
const size = Number(process.argv[2] ?? 16000)
assert(size >= 100 && size <= 100000 && size % 1600 === 0)
const all = []
for (const pool of [0, 64]) {
  const { db, owner, worker, send, project } = fixture()
  send(owner, 'policy.save', { expected: 0, values: { maxActive: 64, maxPerActor: 8 } })
  let head = 0
  for (let i = 0; i < size; i += 100)
    send(owner, 'work.plan', {
      project,
      tasks: Array.from({ length: 100 }, () => ({
        title: 'Test job ' + ++head,
        acceptance: 'Exactly one result',
        ...(pool ? { resources: ['server:' + (head % pool)] } : {}),
      })),
    })
  const profile = (op: string, input: Row, repeat = 12) => {
    const samples = []
    for (let i = 0; i < repeat; i++) {
      const start = performance.now()
      const response = send(worker, op, input)
      samples.push(performance.now() - start)
      if (op === 'focus') assert.equal(response.ready, pool ? (size * (pool - 8)) / pool : size - 8)
    }
    samples.sort((a, b) => a - b)
    return samples.map((v) => +v.toFixed(3))[Math.floor(repeat / 2)]
  }
  if (process.env.PLANS && pool) {
    const query = db.query.bind(db)
    const seen = new Set<string>()
    db.query = ((s: string, ...args: any[]) => {
      if (
        (s.includes('FROM tasks t WHERE project=') ||
          s.includes('FROM tasks t JOIN projects') ||
          s.includes('FROM tasks t LEFT JOIN')) &&
        !seen.has(s)
      ) {
        seen.add(s)
        console.error(
          s.slice(0, 56),
          query('EXPLAIN QUERY PLAN ' + s, ...args).map((q) => q.detail),
        )
      }
      return query(s, ...args)
    }) as typeof db.query
  }
  const start = performance.now()
  const l = send(worker, 'work.claim', { project, slots: Array.from({ length: 8 }, () => ({})) })
  const claim = +(performance.now() - start).toFixed(3)
  assert.equal(l.leases.length, 8)
  all.push({
    pool,
    claim,
    focus: profile('focus', {}),
    recent: profile('work', { limit: 12 }),
    ready: profile('work', { state: 'ready', sort: 'priority', limit: 12 }),
    history: profile('events', { limit: 8 }),
    dashboard: profile('workspace', {}),
  })
  db.db.close()
}
console.log(
  JSON.stringify(
    {
      system: 'Median ms. Local SQLite with simulated agents. First claim timed once. No network.',
      size,
      all,
    },
    null,
    2,
  ),
)
