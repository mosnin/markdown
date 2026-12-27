import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { model, question, body } from './reading-fixture.mjs'
import { runtime, http, org } from './runtime.mjs'
import { Poggle } from '../sdk/client.mjs'

test('alarm dispatch through Workers AI, citation verification before and after review, no retry and current status on edits', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE, model })
  t.after(() => m.dispose())
  const { send, grant } = http(m)
  const project = (await send('project.create', { name: 'Evidence', goal: 'Check the release decision.' }))
    .id
  const { grant: g, secret } = await grant(project, 'Inspector', ['read', 'work'])
  const client = new Poggle({
    project,
    org,
    token: secret,
    actor: g.actor,
    fetch: (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' }),
  })
  const note = await send('note.save', { project, title: 'Releases', body, expected: 0 })
  await send('policy.save', { expected: 0, values: { readersPerDay: 5, humanReview: false } })
  const step = (q, i) => ({
    ref: 'evidence' + i,
    title: 'Check release',
    acceptance: 'Source supports the answer.',
    reader: { v: 1, question: q, limit: 2 },
    notes: [note.id],
    tokens: 8192,
    cents: 1,
    attempts: 1,
    review: true,
  })
  const begin = async (questions) => {
    const d = await send('workflow.save', {
      project,
      expected: 0,
      definition: {
        name: 'Record approval',
        trigger: { kind: 'manual' },
        limit: 1,
        steps: questions.map(step),
      },
    })
    await send('workflow.state', {
      id: d.id,
      expected: d.version,
      confirm: d.digest,
      approveReading: true,
      action: 'activate',
    })
    const { id } = await send('workflow.start', { id: d.id, revision: d.revision, occurrence: 'review.01' })
    let run
    for (let k = 0; k < 80; k++) {
      await delay(100)
      run = await send('workflow.run', { id })
      if (run.items.every((t) => ['blocked', 'review'].includes(t.state))) break
    }
    return { run, d }
  }
  const { run, d } = await begin([question, question])
  const { digest } = d
  const peek = async (i) => send('task', { id: run.items[i].id })
  assert.equal(run.items[0].state, 'review', JSON.stringify((await peek(0)).reader))
  const one = run.items[0].result
  await assert.rejects(client.checkReading(one, { digest }))
  await assert.rejects(client.checkReading(one, { digest: '0'.repeat(64), requireAccepted: false }))
  await assert.rejects(client.replayBuiltin(one, { digest, requireAccepted: false }))
  const early = await client.checkReading(one, { digest, requireAccepted: false, task: run.items[0].id })
  assert.equal(early.accepted, false)
  assert.equal(early.sourceChecked, true)
  assert.equal(early.citations, 1)
  assert.equal(early.usage.tokens, 288)
  for (const row of run.items) {
    const x = await send('task', { id: row.id })
    const { outputDigest } = await client.checkReading(row.result, { digest, requireAccepted: false })
    await send(
      'work.review',
      {
        confirmedSelection: outputDigest,
        task: row.id,
        run: row.result,
        expected: x.version,
        decision: 'accept',
        reason: 'Checked the release line.',
      },
      'demo.reviewer',
    )
  }
  const later = await client.checkReading(one, { digest })
  assert.equal(later.accepted, true)
  assert.equal(later.independent, true)
  const inspection = await client.checkWorkflow(run.id, { digest, replay: true })
  assert.equal(inspection.replayed, 0)
  assert.equal(inspection.readings, 2)
  assert.equal(inspection.citations, 2)
  assert.equal(inspection.checked, 0)
  await assert.rejects(client.checkWorkflow(run.id, { digest, requireChecks: true, replay: true }))
  const read = client.readMany.bind(client)
  client.readMany = async (ops, options) => {
    const a = await read(ops, options)
    return a.map((r, i) => (ops[i].op === 'note' ? { ...r, body: 'Different decision.' } : r))
  }
  await assert.rejects(client.checkReading(one, { digest }), (e) => e.code === 'inputs_changed')
  client.readMany = read
  const stopped = await begin(['Service unavailable', 'No evidence'])
  assert.deepEqual(
    stopped.run.items.map((t) => t.state),
    ['blocked', 'blocked'],
  )
  const { readers } = await send('workspace')
  assert.deepEqual(
    [readers.started, readers.complete, readers.stopped, readers.unknown, readers.pending],
    [4, 2, 2, 1, 0],
  )
  await send('note.save', {
    project,
    id: note.id,
    expected: 1,
    title: 'Releases',
    body: 'Friday cancelled.',
  })
  await assert.rejects(client.checkReading(one, { digest }))
  await assert.rejects(client.checkWorkflow(run.id, { digest, replay: true }))
})

test('hosted reading requires an available inference service', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const { command } = http(m)
  assert.equal((await command('policy.save', { expected: 0, values: { readersPerDay: 5 } })).status, 503)
})
