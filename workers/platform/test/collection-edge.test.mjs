import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { http, runtime, testVersion, org, origin } from './runtime.mjs'
import { verifyCollection, runCommand, checkAttestation } from '../sdk/poggle.mjs'

const route = '/api/v1/monitor/export'
test('only a workspace manager may request a fresh comparison. An offline reviewer needs the independently trusted key and time', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const api = http(m)
  for (const [url, want] of [
    ['/app/monitor?minutes=360&q=private', '/app/monitor?minutes=360'],
    ['/app/monitor?minutes=1440', '/app/monitor?minutes=1440'],
    ['/app/monitor?minutes=59', '/app/monitor'],
    ['/app/monitor/incidents?minutes=60', '/app/monitor/incidents'],
    ['/app/spaces?minutes=60&project=hidden', '/app/spaces'],
  ]) {
    const response = await m.dispatchFetch(origin + url, { redirect: 'manual' })
    assert.equal(response.status, 303)
    assert.equal(new URL(response.headers.get('location'), origin).searchParams.get('next'), want)
  }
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

test('Admetos can compare a closed period through a private entrypoint without reading workspace history', async (t) => {
  const m = await runtime({
    artifact: process.env.EDGE_BUNDLE,
    extra: [
      {
        name: 'meter',
        compatibilityDate: '2026-12-01',
        modules: true,
        serviceBindings: { CHECK: { name: 'poggle-platform', entrypoint: 'PoggleReceipts' } },
        script: `export default {async fetch(req,env){
        return Response.json(await env.CHECK.compare(...await req.json()))
      }}`,
      },
    ],
  })
  t.after(() => m.dispose())
  const meter = await m.getWorker('meter')
  const end = Math.floor(Date.now() / 60000) * 60000
  const read = async ({
    workspace = org,
    minutes = 60,
    at = end,
    list = [],
    truncated = false,
    total = list.length,
  } = {}) => {
    const res = await meter.fetch('https://test.invalid/check', {
      method: 'POST',
      body: JSON.stringify([workspace, minutes, { end: at, rows: list, truncated }, total]),
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  const previousMinute = end - 60000
  for (const minutes of [60, 360, 1440]) {
    const empty = await read({ minutes })
    assert.deepEqual(empty, {
      schema: 'poggle.meter-check/1',
      org,
      end,
      minutes,
      status: 'empty',
      matched: 0,
      outstanding: 0,
      discrepancies: 0,
      unobserved: minutes,
      p95DelayMs: null,
      checked: empty.checked,
    })
    assert.ok(empty.checked >= end)
  }
  const entry = [previousMinute, 'a'.repeat(43), end]
  for (const list of [[entry], [entry, entry], [[previousMinute, null, end]]]) {
    const value = await read({ list })
    assert.equal(value.status, 'review')
    assert.equal(value.discrepancies, 1)
    assert.equal(value.matched, 0)
    assert.ok(!JSON.stringify(value).includes('a'.repeat(43)))
  }
  for (const options of [
    { workspace: 'poggle_platform_status_v1' },
    { workspace: '' },
    { minutes: 61 },
    { at: end - 180000 },
    { at: end + 1 },
    { total: 1 },
    { truncated: true },
    { list: Array(2001).fill(entry) },
    { list: [['invalid']] },
  ])
    assert.equal(await read(options), null)
  const api = http(m)
  await api.send('project.create', { name: 'Private project', goal: 'Review a receipt' })
  const snapshot = await read({ at: end - 60000 })
  assert.equal(snapshot.status, 'empty')
  assert.ok(!JSON.stringify(snapshot).includes('Private project'))
  assert.equal((await read({ workspace: org + '2' })).status, 'empty')
})
