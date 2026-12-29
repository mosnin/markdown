// Local only. Compare the real SQLite selection and lease transaction with
// an independent priority scan over all eligible rows. Enumerate occupied
// slot masks instead of searching for an exchange. Use synthetic jobs only.
import { strict as assert } from 'node:assert'
import { fixture, base } from '../test/database'
import { Context } from '../src/context'
import { claim } from '../src/work'
import type { Sql, Row, Atom } from '../src/model'

const trials = Number(process.argv[2] ?? 32)
const seed = Number(process.argv[3] ?? 132071)
assert.ok(Number.isSafeInteger(trials) && trials > 0 && trials <= 100000)
assert.ok(Number.isSafeInteger(seed) && seed >= 0)
let state = seed >>> 0
const pick = (n: number) => {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0
  return Math.floor((n * state) / 4294967296)
}
const now = base + 10000
type Slot = { skills: string[] }
type Job = {
  id: string
  i: number
  priority: number
  deadline: number | null
  ready: number
  skill: string | null
  suite: string | null
  cost: number
  tokens: number
  open: boolean
  resources: string[]
}
type Criteria = {
  requireSkill: boolean
  requireSuite: boolean
  suites?: { slug: string; digest: string }[]
}
const { db, worker, project, suite, send, owner } = fixture()
const standard = suite()
assert.equal(standard.digest.length, 64)
const other = send(owner, 'suite.publish', {
  project,
  slug: 'second',
  name: 'Other',
  expected: 0,
  cases: [{ key: 'done', expected: 'yes' }],
})
const revisions = new Map([
  ['quality', standard.digest],
  ['second', other.digest],
])
function reference(
  tasks: Job[],
  slots: Slot[],
  max: number,
  money: number,
  budget: number,
  match?: Criteria,
) {
  const ordered = tasks.toSorted(
    (a, b) =>
      b.priority - a.priority ||
      (a.deadline ?? Infinity) - (b.deadline ?? Infinity) ||
      a.ready - b.ready ||
      a.i - b.i,
  )
  const reserved = new Set<string>()
  let states = new Set([0])
  const chosen = []
  for (const j of ordered) {
    if (
      !j.open ||
      j.ready > now ||
      j.tokens > budget ||
      j.cost > money ||
      j.resources.some((k) => reserved.has(k))
    )
      continue
    if ((!j.skill && match?.requireSkill) || (!j.suite && match?.requireSuite)) continue
    if (
      match?.suites &&
      !match.suites.some((p) => j.suite === p.slug && revisions.get(p.slug) === p.digest)
    )
      continue
    const possible = new Set<number>()
    for (const [i, s] of slots.entries()) {
      if (j.skill && !s.skills.includes(j.skill)) continue
      for (const old of states) if (!(old & (1 << i))) possible.add(old | (1 << i))
    }
    if (!possible.size) continue
    states = possible
    for (const k of j.resources) reserved.add(k)
    chosen.push(j.id)
    money -= j.cost
    budget -= j.tokens
    if (chosen.length === max) break
  }
  return { chosen, states }
}
const insert = db.db
  .prepare(`INSERT INTO tasks(id,project,title,brief,acceptance,priority,deadline,skill,suite,needs_review,tokens,cents,max_attempts,state,version,ready_at,created,updated,author,attempts)
VALUES (?,?,'Review','','Accepted',?,?,?,?,1,?,?,3,'queued',1,?,?,?,'user:owner',?)`)
const resource = db.db.prepare('INSERT INTO task_resources(task,project,resources) VALUES(?,?,?)')
const limit = db.db.prepare('UPDATE projects SET max_active=?,budget=? WHERE id=?')
const stats = {
  synthetic: true,
  seed,
  trials,
  uncapped: 0,
  checked: 0,
  tasks: 0,
  leases: 0,
  batches: 0,
  empty: 0,
  capped: 0,
  deep: 0,
  statements: 0,
  peakPasses: 0,
  peakPage: 0,
  differences: 0,
}
const timing = performance.now()
for (let t = 0; t < trials; t++) {
  db.db.exec('SAVEPOINT rehearsal')
  try {
    const n = 1 + pick(8)
    const width = t % 4 === 0 ? 2 + pick(6) : n
    const mask = t % 4 === 0
    const conflict = mask && t % 8 === 0
    const skills = Array.from({ length: width + (mask ? 0 : pick(5)) }, (_, i) => 'skill' + i)
    const slots = Array.from({ length: width }, (_, i) => ({
      skills: mask ? [conflict ? 'skill0' : skills[i]!] : skills.filter(() => pick(10) < 4),
    }))
    const filters: Criteria | undefined = mask
      ? { requireSkill: true, requireSuite: true, suites: [{ slug: 'quality', digest: standard.digest }] }
      : pick(4) === 0
        ? undefined
        : {
            requireSkill: !!pick(2),
            requireSuite: !!pick(2),
            ...(pick(2) === 0
              ? {}
              : {
                  suites: Array.from(revisions, ([slug, digest]) => ({
                    slug,
                    digest: pick(5) ? digest : '0'.repeat(64),
                  })).slice(0, pick(2) + 1),
                }),
          }
    const size = mask ? width * 145 : 1 + pick(317)
    const count = mask || pick(3) ? width : 1 + pick(width)
    const money = mask || pick(3) === 0 ? 500 : 1 + pick(36)
    const budget = mask || pick(3) === 0 ? 1000 : 1 + pick(67)
    // Keep the first 512 queues as a fixed regression sample. On larger
    // replays exercise the bound for queues without reservation limits too.
    const unbounded = t >= 512 && t % 3 === 1
    if (unbounded) stats.uncapped++
    const jobs: Job[] = []
    limit.run(count, unbounded ? 0 : money, project)
    for (let i = 0; i < size; i++) {
      const group = Math.floor(i / 145)
      const locks = mask
        ? conflict
          ? ['target' + group]
          : []
        : pick(3)
          ? []
          : Array.from(new Set(Array.from({ length: 1 + pick(3) }, () => 'resource' + pick(6))))
      const j: Job = {
        id: 'job_' + i,
        i,
        priority: mask ? 4 : pick(5),
        deadline: mask || pick(3) === 0 ? null : now + (1 + pick(7)) * 1000,
        ready: mask ? now : now - (pick(13) - 2) * 1000,
        skill: mask
          ? conflict
            ? 'skill0'
            : skills[group]!
          : pick(6)
            ? skills[pick(skills.length)]!
            : null,
        suite: mask ? 'quality' : [null, 'quality', 'second'][pick(3)]!,
        cost: pick(15),
        tokens: 1 + pick(26),
        open: mask || !!pick(11),
        resources: locks,
      }
      jobs.push(j)
      insert.run(
        j.id,
        project,
        j.priority,
        j.deadline,
        j.skill,
        j.suite,
        j.tokens,
        j.cost,
        j.ready,
        base,
        base,
        j.open ? 0 : 3,
      )
      if (locks.length) resource.run(j.id, project, JSON.stringify(locks))
    }
    const oracle = reference(
      jobs,
      slots,
      count,
      unbounded ? Infinity : money,
      unbounded ? Infinity : budget,
      filters,
    )
    let passes = 0
    const proxy: Sql = {
      transaction: (f) => db.transaction(f),
      query<T extends Row>(sql: string, ...params: Atom[]) {
        const rows = db.query<T>(sql, ...params)
        if (sql.includes('SELECT t.id,t.skill,t.cents,t.tokens')) {
          passes++
          stats.peakPage = Math.max(stats.peakPage, rows.length)
        }
        return rows
      },
    }
    const c = new Context(proxy, worker, now, 'trial_' + t)
    c.policy.maxPerActor = 16
    c.policy.dailyTokens = unbounded ? 0 : budget
    const { leases } = claim(c, { project, slots, match: filters })
    stats.tasks += size
    stats.checked++
    stats.leases += leases.length
    stats.statements += passes
    stats.peakPasses = Math.max(stats.peakPasses, passes)
    if (mask) stats.deep++
    if (leases.length === 0) stats.empty++
    if (leases.length === count) stats.batches++
    if (width !== count) stats.capped++
    const keys = leases.map((x: Row) => x.task)
    const actual = leases.reduce((a: number, v: Row) => a | (1 << v.slot), 0)
    if (oracle.chosen.toSorted().join(',') !== keys.toSorted().join(',') || !oracle.states.has(actual)) {
      stats.differences++
      if (stats.differences < 4)
        console.error({ seed, t, width, size, wanted: oracle.chosen.length, leases: leases.length, passes })
    }
    // A zero-lease response may also distinguish no work from a budget hold.
    assert.ok(passes <= (leases.length === 0 ? 2 : count))
    const available = new Map(jobs.map((x) => [x.id, x]))
    assert.equal(new Set(leases.map((l: Row) => l.slot)).size, leases.length)
    const locked = new Set<string>()
    for (const row of leases) {
      const job = available.get(row.task)!
      assert.ok(job && (!job.skill || slots[row.slot]!.skills.includes(job.skill)))
      available.delete(row.task)
      for (const name of job.resources) {
        assert.ok(!locked.has(name))
        locked.add(name)
      }
    }
    assert.equal(db.query('SELECT count(*) n FROM active_resources')[0]!.n, locked.size)
    const usage = c.budget()
    if (!unbounded) assert.ok(usage.reserved.cents <= money && usage.reserved.tokens <= budget)
    assert.equal(usage.active, leases.length)
  } finally {
    db.db.exec('ROLLBACK TO rehearsal; RELEASE rehearsal')
  }
}
db.db.close()
console.log(JSON.stringify({ ...stats, ms: Math.round(performance.now() - timing) }))
assert.equal(stats.differences, 0)
assert.ok(stats.peakPage <= 128)
