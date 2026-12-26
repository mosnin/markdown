import test from 'node:test'
import assert from 'node:assert/strict'
import { ObservationKey } from '../src/observation-key'
import { fixture } from './database'
import { canonical, digest, type Row } from '../src/model'

function sent(usage?: { cents: number; tokens: number }) {
  const f = fixture()
  f.suite()
  const { worker, reviewer, send } = f
  const task = f.task({ suite: 'quality' }),
    lease = f.leases(task)[0]
  const submit = {
    task,
    session: lease.session,
    action: 'submit',
    progress: 'Compared records.',
    artifact: { output: 'verified' },
    ...(usage ? { usage } : {}),
  }
  const report = () => send(worker, 'work.step', submit, 'one-operation')
  const receipt = report()
  const id = receipt.run
  const get = (surface: 'ui' | 'api' | 'mcp') =>
    send({ ...(surface === 'ui' ? reviewer : worker), surface }, 'delivery', { id })
  const { expected } = get('ui')
  const observations = [get('ui'), get('api'), get('mcp')].map((r) => r.observation)
  const compare = (items: Row[]) => send(worker, 'reconcile', { id, observations: items })
  return { ...f, task, receipt, report, id, expected, get, observations, compare }
}
test('one submission produces a reconcilable effect and final usage row even with a lost acknowledgement', () => {
  const f = sent({ tokens: 190, cents: 7 })
  const { observations, expected, compare, receipt, get, db } = f
  assert.deepEqual(f.report(), receipt)
  assert.equal(expected.receipt, digest(canonical(receipt)))
  assert.equal(expected.effectId, receipt.checkpoint)
  assert.equal(expected.grantVersion, 1)
  assert.equal(expected.subjectRevision, f.task + '@2')
  assert.deepEqual(get('api').usage, { tokens: 190, cents: 7, deltaTokens: 190, deltaCents: 7 })
  assert.equal(db.query('select count(*) n from expenses')[0]?.n, 1)
  assert.equal(db.query('select count(*) n from runs')[0]?.n, 1)
  assert.equal(db.query('select count(*) n from deliveries')[0]?.n, 1)
  const result = compare([...observations, observations[0]])
  assert.equal(result.verdict, 'pass')
  assert.equal(result.coverage.coverageBasisPoints, 10000)
  assert.equal(result.diagnostics.length, 3)
  assert.deepEqual(
    observations.map((x) => x.surface),
    ['ui', 'api', 'mcp'],
  )
  assert.ok(!JSON.stringify(get('api')).includes('one-operation'))
  assert.throws(() => f.send({ ...f.worker, project: 'prj_other' }, 'delivery', { id: f.id }), /project/)
})
test('incomplete, contradicted and duplicate readbacks cannot pass and unknown usage is never a zero', () => {
  const { compare, observations: o, db } = sent({ tokens: 0, cents: 0 })
  assert.equal(db.query('select count(*) n from expenses')[0]?.n, 1)
  assert.equal(compare(o).verdict, 'pass')
  assert.equal(compare(o.slice(0, 2)).verdict, 'hold')
  assert.equal(compare(o.slice(0, 2)).coverage.coverageBasisPoints, 6666)
  for (const key of [
    'grantVersion',
    'ownerGeneration',
    'nativeRevision',
    'chargeId',
    'effectId',
    'receipt',
    'chargeCount',
    'effectCount',
    'operation',
    'subjectRevision',
  ]) {
    const missing = { ...o[0] }
    delete missing[key]
    delete missing.seal
    assert.equal(compare([missing, ...o.slice(1)]).verdict, 'hold', key)
    const changed = { ...o[0], [key]: typeof o[0][key] === 'number' ? 2 : 'changed' }
    assert.equal(compare([changed, ...o.slice(1)]).verdict, 'fail', key)
    assert.equal(compare([changed, ...o]).verdict, 'fail', key)
  }
  assert.throws(() => compare([{ ...o[1], surface: 'invalid' }]))
  const absent = sent()
  assert.equal(absent.expected, null)
  assert.equal(absent.compare(absent.observations).verdict, 'hold')
  assert.equal(absent.db.query('select count(*) n from expenses')[0]?.n, 0)
})
test('a published cross-client standard pins an independently supplied basis and distinguishes hold from failure', () => {
  const f = sent({ tokens: 10, cents: 2 })
  const { send, owner, project, worker, expected, observations: o } = f
  const publish = (rows: unknown[]) =>
    send(owner, 'suite.publish', {
      project,
      slug: 'comparison',
      name: 'Client receipts',
      expected: 0,
      cases: [{ key: 'delivery', grader: { kind: 'client_evidence', expected: rows } }],
    })
  assert.throws(() => publish([]))
  assert.throws(() => publish([expected, expected]))
  assert.throws(() => publish([{ ...expected, receipt: '' }]))
  publish([expected])
  const grade = (observations: unknown[]) =>
    send(worker, 'verify', {
      project,
      suite: 'comparison',
      urn: 'urn:admetos:poggle:run:' + f.id,
      output: { observations },
    })
  assert.equal(grade(o).verdict, 'pass')
  assert.ok(grade(o).evidence[0].detail.includes('3/3'))
  assert.equal(grade([o[1]]).verdict, 'hold')
  assert.equal(grade([{ ...o[0], chargeCount: 2 }, ...o.slice(1)]).verdict, 'fail')
  assert.equal(grade([{ surface: 'untrusted' }]).verdict, 'hold')
})
test('final cost is only the delta from prior progress and a failed report rolls back its settlement', () => {
  const f = fixture()
  const task = f.task(),
    session = f.leases(task)[0].session
  const post = (action: string, cents: number, artifact?: Row) =>
    f.send(f.worker, 'work.step', {
      session,
      task,
      action,
      usage: { cents, tokens: 20 },
      progress: 'stage',
      next: 'next step',
      ...(artifact ? { artifact } : {}),
    })
  post('checkpoint', 7)
  assert.throws(() => post('submit', 10))
  const result = post('submit', 9, { output: 'Ready.' })
  const ledger = f.send(f.owner, 'delivery', { id: result.run })
  assert.deepEqual(ledger.usage, { tokens: 20, cents: 9, deltaTokens: 0, deltaCents: 2 })
  assert.equal(f.db.query('select sum(cents) total from expenses')[0]?.total, 9)
})

test('a copied web observation cannot stand in for the API or MCP, and missing seals hold', () => {
  const { observations: o, compare } = sent({ tokens: 130, cents: 9 })
  assert.equal(compare([o[0], { ...o[0], surface: 'api' }, o[2]]).verdict, 'fail')
  const { seal, ...bare } = o[1]
  assert.equal(compare([o[0], bare, o[2]]).verdict, 'hold')
  assert.equal(compare([o[0], { ...o[1], acknowledged: false }, o[2]]).verdict, 'pass')
})
test('readback seals survive an approved key transition and bind the workspace, route and project', () => {
  const prior = Buffer.alloc(32, 1).toString('base64'),
    next = Buffer.alloc(32, 2).toString('base64')
  const first = new ObservationKey('one', [prior]),
    both = new ObservationKey('one', [next, prior])
  const row = { recordId: 'id', surface: 'api' }
  const seen = { ...row, seal: first.issue('alpha', row) }
  assert.ok(both.verify('alpha', seen))
  assert.equal(new ObservationKey('two', [next, prior]).verify('alpha', seen), false)
  assert.equal(both.verify('beta', seen), false)
  assert.equal(both.verify('alpha', { ...seen, surface: 'mcp' }), false)
  assert.equal(new ObservationKey('one', [next]).verify('alpha', seen), false)
})
