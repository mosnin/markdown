import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { http, runtime, testVersion, org } from './runtime.mjs'
import { verifyCollection, runCommand, checkAttestation } from '../sdk/poggle.mjs'

const route = '/api/v1/monitor/export'
test('only a workspace manager may request a fresh comparison. An offline reviewer needs the independently trusted key and time', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const api = http(m)
  // Choose a period before the first observation to exercise an empty history.
  const end = (Math.floor(Date.now() / 60000) - 1) * 60000
  const view = { minutes: 60, end }
  const project = (await api.send('project.create', { name: 'Private pilot', goal: 'Review metrics' })).id
  const token = (await api.grant(project, 'Private role')).secret
  for (const who of ['demo.reviewer', token]) assert.equal((await api.post(route, view, who)).status, 403)
  assert.equal((await api.post(route, view, 'demo.owner', 'other')).status, 409)
  for (const input of [
    { ...view, summary: 'matched' },
    { ...view, end: end - 1 },
    { ...view, end: end - 3 * 60000 },
    { ...view, end: end + 4 * 60000 },
    { ...view, minutes: 90 },
  ]) {
    assert.equal((await api.post(route, input)).status, 400)
  }
  const pin = (await api.send('proof.key')).keys[0].kid
  const expected = { ...view, pin, release: testVersion }
  for (const who of ['demo.owner', 'demo.verifier']) {
    const r = await api.post(route, view, who)
    assert.equal(r.status, 200, JSON.stringify(r.body.error))
    const file = r.body.data
    const body = JSON.stringify(file)
    for (const value of [
      'Private pilot',
      token,
      project,
      'receiptList',
      'lastDigest',
      'user:',
      'agent:',
      org,
    ])
      assert.ok(!body.includes(value))
    const status = await verifyCollection(file, expected)
    assert.equal(status.signature, 'verified')
    assert.equal(status.status, 'empty')
    assert.equal(status.unobserved, view.minutes)
    const argv = ['verify-collection', String(view.end), String(view.minutes)]
    assert.deepEqual(await runCommand(undefined, argv, [body], { pin }), status)
    await assert.rejects(runCommand(undefined, argv, [body], {}), { code: 'proof_key_unconfirmed' })
    await assert.rejects(runCommand(undefined, argv, [body], { pin, release: crypto.randomUUID() }), {
      code: 'collection_unverified',
    })
    for (const changed of [
      { pin: 'z'.repeat(43) },
      { minutes: 360 },
      { end: end + 60000 },
      { release: crypto.randomUUID() },
    ])
      await assert.rejects(verifyCollection(file, { ...expected, ...changed }))
    for (const changed of [
      { ...file, release: crypto.randomUUID() },
      { ...file, version: 2 },
      { ...file, report: { ...file.report, status: 'matched' } },
      { ...file, report: { ...file.report, problems: [{ state: 'unpaired', start: end - 60000 }] } },
      { ...file, seal: { ...file.seal, payload: file.seal.payload + ' ' } },
    ])
      await assert.rejects(verifyCollection(changed, expected))
    await assert.rejects(checkAttestation(file.seal, [file.key], { pin, org, project, run: 'run_private' }))
    if (process.env.EDGE_BUNDLE && who === 'demo.owner') {
      const run = spawnSync(
        process.execPath,
        ['generated/site/skills/poggle/scripts/poggle.mjs', ...argv],
        {
          input: body,
          encoding: 'utf8',
          env: { POGGLE_KEY_PIN: pin, POGGLE_RELEASE: testVersion },
        },
      )
      assert.equal(run.status, 2, run.stderr)
      assert.deepEqual(JSON.parse(run.stdout), status)
      assert.equal(run.stderr, '')
    }
  }
})
