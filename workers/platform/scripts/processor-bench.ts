// Run in an isolated SQLite database. Synthetic whole-cent ledger.
// pass a NEW working directory to emit the keyed Data Pro study files.
import { strict as assert } from 'node:assert'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fixture, base } from '../test/database'
import { Engine } from '../src/engine'
import { builtinActor } from '../shared/builtin'
import { digest, canonical, type Row } from '../src/model'
const groups = Number(process.argv[2] ?? 8),
  rounds = Number(process.argv[3] ?? 32),
  rows = Number(process.argv[4] ?? 64)
const dir = process.argv[5]
assert.ok([groups, rounds, rows].every((n) => Number.isSafeInteger(n) && n >= 1))
assert.ok(groups <= 64 && rounds <= 250 && rows <= 320)
const total = groups * rounds * 4
assert.ok(total <= 50000)
const f = fixture()
const { db, owner, project, send } = f
let engine = f.engine
send(owner, 'policy.save', {
  expected: 0,
  values: { builtinsPerDay: total, allowAgents: true, humanReview: false },
})
const approved: string[] = ['id,expected'],
  received: string[] = ['id,actual'],
  holds: number[] = []
const records = new Map<string, { id: number; expected: number }>()
const definitions: { id: string; digest: string; amount: number; count: number }[] = []
const noModel = {
  tokens: 0,
  cents: 0,
  attempts: 1,
  review: false,
  acceptance: 'Reconcile exact approved rows',
}
for (let g = 0; g < groups; g++) {
  const left = [],
    right = []
  let amount = 0,
    count = 0
  for (let i = 0; i < rows; i++) {
    const cents = ((19 * g + 289 * i + 13) % 7409) - 951
    const key = 'item_' + g + '_' + (i + 1)
    const eligible = (i + g) % 7 !== 6 || i === 0
    left.push({ id: key, eligible, cents })
    right.unshift({ eligible, cents, id: key })
    // Compute expected cents independently at generation, before parsing.
    if (eligible) {
      amount += cents
      count++
    }
  }
  const notes = [left, right].map(
    (r, i) =>
      send(owner, 'note.save', {
        project,
        title: 'Ledger ' + g + ' part ' + i,
        body: JSON.stringify(r),
        expected: 0,
      }).id,
  )
  const publish = (name: string, value: number) =>
    send(owner, 'suite.publish', {
      project,
      name,
      slug: name,
      expected: 0,
      cases: [{ key: 'exact', expected: value }],
    })
  const same = 'rows' + g,
    expected = 'amount' + g
  publish(same, rows)
  publish(expected, amount)
  const steps = [
    {
      ...noModel,
      title: 'All keys',
      ref: 'match',
      notes,
      suite: same,
      builtin: { v: 1, kind: 'reconcile', input: 'sources', field: '/id' },
    },
    ...['ledger', 'receipt'].map((ref, i) => ({
      ...noModel,
      title: ref,
      ref,
      notes: [notes[i]],
      suite: expected,
      requires: ['match'],
      builtin: {
        v: 1,
        kind: 'sum',
        input: 'sources',
        field: '/cents',
        where: { path: '/eligible', equals: true },
      },
    })),
    {
      ...noModel,
      title: 'Same total',
      ref: 'crosscheck',
      requires: ['ledger', 'receipt'],
      suite: expected,
      builtin: { v: 1, kind: 'agree', input: 'results' },
    },
  ]
  const d = send(owner, 'workflow.save', {
    project,
    expected: 0,
    definition: {
      name: 'Transfer ' + g,
      limit: rounds,
      parallel: Math.min(rounds, 16),
      trigger: { kind: 'manual' },
      steps,
    },
  })
  send(owner, 'workflow.state', { id: d.id, expected: 1, confirm: d.digest, action: 'activate' })
  definitions.push({ id: d.id, digest: d.digest, amount, count })
}
const start = performance.now()
let retries = 0,
  restarts = 0,
  next = base + 90000
for (let first = 0; first < rounds; first += 16) {
  for (let trial = first; trial < Math.min(first + 16, rounds); trial++) {
    for (const [g, d] of definitions.entries()) {
      const launch: Row = { id: d.id, revision: 1, occurrence: 'owned.batch.' + trial }
      const r = send(owner, 'workflow.start', launch)
      if ((trial + g) % 5 === 0) {
        assert.equal(send(owner, 'workflow.start', launch).id, r.id)
        retries++
      }
      for (const { task, position } of db.query(
        'SELECT task,position FROM workflow_steps WHERE instance=? ORDER BY position',
        r.id,
      )) {
        const id = (g * rounds + trial) * 4 + position + 1
        const value = position ? d.amount : rows
        approved.push(id + ',' + value)
        records.set(task, { id, expected: value })
      }
    }
  }
  let clocks = 0
  while (db.query('SELECT 1 AS ready FROM processors WHERE due IS NOT NULL LIMIT 1').length) {
    if (++clocks % 53 === 0) {
      engine = new Engine(db, owner.org)
      restarts++
    }
    const tick = performance.now()
    engine.maintain(next++)
    holds.push(performance.now() - tick)
    assert.ok(clocks < Math.ceil(total / 8) + 5)
  }
  assert.equal(db.query("SELECT count(*) n FROM workflow_runs WHERE state<>'complete'")[0]!.n, 0)
}
const elapsed = performance.now() - start
assert.equal(records.size, total)
const observed =
  db.query(`SELECT r.id,r.task,r.body,r.actor,r.verdict,r.artifact,q.response,s.tokens,s.cents,t.result
 FROM runs r JOIN sessions s ON r.session=s.id JOIN tasks t ON t.id=r.task
 JOIN deliveries d ON d.run=r.id JOIN requests q ON q.actor=d.actor AND q.key=d.request ORDER BY r.rowid`)
assert.equal(observed.length, total)
for (const r of observed) {
  const record = records.get(r.task)!
  assert.ok(record)
  const result = JSON.parse(r.body)
  const artifact = JSON.parse(r.artifact)
  assert.equal(r.actor, builtinActor)
  assert.equal(r.id, r.result)
  assert.equal(r.verdict, 'pass')
  assert.equal(r.tokens + r.cents, 0)
  assert.equal(JSON.parse(r.response).run, r.id)
  assert.equal(digest(canonical(artifact)), result.output_digest)
  assert.equal(artifact.output, record.expected)
  assert.equal(
    result.requirement.processor.selected,
    [
      rows * 2,
      definitions[Math.floor((record.id - 1) / (rounds * 4))]!.count,
      definitions[Math.floor((record.id - 1) / (rounds * 4))]!.count,
      2,
    ][(record.id - 1) % 4],
  )
  received.push(record.id + ',' + artifact.output)
  records.delete(r.task)
}
assert.equal(records.size, 0)
assert.equal(db.query('SELECT sum(starts) n FROM processor_usage')[0]!.n, total)
assert.equal(db.query("SELECT count(*) n FROM sessions WHERE state='active'")[0]!.n, 0)
if (dir) {
  mkdirSync(dir)
  const name = (p: string) => join(dir, p)
  const recipe = {
    schema: 'data.relate.v1',
    sketch: { precision: 12, bits_per_key: 10, probes: 7, max_error_bps: 400, max_false_positive_bps: 200 },
    grain: 'one_to_one',
    key: 'id',
    left: {
      file: 'approved.csv',
      basis: 'synthetic',
      types: { id: 'i64', expected: 'i64' },
      project: ['id', 'expected'],
    },
    right: {
      file: 'received.csv',
      basis: 'synthetic',
      types: { id: 'i64', actual: 'i64' },
      project: ['id', 'actual'],
    },
  }
  writeFileSync(name('approved.csv'), approved.join('\n') + '\n')
  writeFileSync(name('received.csv'), received.join('\n') + '\n')
  writeFileSync(name('study.json'), JSON.stringify(recipe, null, 2) + '\n')
  for (const [extra, csv] of [
    ['missing', received.slice(0, -1)],
    ['duplicate', [...received, received[1]!]],
  ] as const) {
    const file = extra + '.csv'
    writeFileSync(name(file), csv.join('\n') + '\n')
    writeFileSync(name(extra + '.json'), JSON.stringify({ ...recipe, right: { ...recipe.right, file } }))
  }
}
holds.sort((a, b) => a - b)
const quant = (p: number) => +holds[Math.ceil(p * holds.length) - 1]!.toFixed(2)
console.log(
  JSON.stringify(
    {
      environment: 'local SQLite, no network, controlled clock',
      groups,
      rounds,
      rows,
      flows: groups * rounds,
      steps: total,
      matchingReceipts: observed.length,
      comparisons: groups * rounds * rows,
      retries,
      restarts,
      modelTokens: 0,
      attempts: total,
      alarms: holds.length,
      alarmMs: { p50: quant(0.5), p95: quant(0.95), p99: quant(0.99), max: quant(1) },
      seconds: +(elapsed / 1000).toFixed(3),
      stepsPerSecond: +((1000 * total) / elapsed).toFixed(2),
    },
    null,
    2,
  ),
)
