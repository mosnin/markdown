import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, stat, writeFile, symlink, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runtime, http, org } from './runtime.mjs'
import { Poggle, verifyResultFile, runCommand, resultSummary, checkAttestation } from '../sdk/poggle.mjs'
import { loadResultFile } from '../sdk/result-file.mjs'
import { byteLimit } from '../shared/result-format.ts'
const key = () => crypto.randomUUID()
const artifact = { output: 'Δ private proof\n🔭' }
const expectCode = (promise, code) => assert.rejects(promise, { code })
async function scenario(t) {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const api = http(m)
  const { id: project } = await api.send('project.create', {
    name: 'Evidence',
    goal: 'Review the final result',
  })
  const token = (await api.grant(project, 'Executor')).secret
  const pin = (await api.send('proof.key')).keys[0].kid
  const requests = []
  const send = (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' })
  const client = new Poggle({
    org,
    project,
    token,
    pin,
    fetch: async (url, opts) => {
      requests.push(JSON.parse(opts.body))
      return send(url, opts)
    },
  })
  const spec = {
    title: 'Private task title',
    acceptance: 'Check my work',
    brief: 'Hidden brief',
    review: false,
    suite: 'words',
  }
  await api.send('policy.save', { expected: 0, values: { humanReview: false } })
  await api.send('suite.publish', {
    project,
    name: 'Exact',
    slug: 'words',
    expected: 0,
    cases: [{ key: 'word', expected: artifact.output }],
  })
  const submit = async (task) => {
    const {
      leases: [lease],
    } = await client.claim({ task }, { key: key() })
    return client.report(
      {
        task,
        session: lease.session,
        action: 'submit',
        progress: 'Secret progress',
        usage: { tokens: 1, cents: 0 },
        artifact,
      },
      { key: key() },
    )
  }
  return { m, api, client, project, pin, spec, requests, submit, token, send }
}
test('only the intended closed upstream graph passes. The offline reader accepts no injected data, loose scope or partial file', async (t) => {
  const { api, client, pin, project, spec, submit, requests, token } = await scenario(t)
  const make = (ref, requires) => ({ ...spec, ref, requires })
  const plan = await api.send('work.plan', {
    project,
    tasks: [make('a'), make('b', ['a']), make('c', ['a']), make('d', ['b', 'c']), make('e')],
  })
  const ids = plan.tasks.map((r) => r.id),
    runs = []
  for (const id of ids) runs.push((await submit(id)).run)
  const task = ids[3],
    run = runs[3],
    expected = { org, project, pin, task, run }
  const { file, report } = await client.exportResults(task, { run })
  assert.equal(report.status, 'historical')
  assert.equal(report.checked, 4)
  assert.equal(report.edges, 4)
  assert.equal(report.pages, 3)
  assert.equal(report.passed, 4)
  assert.equal(report.manual, 0)
  assert.deepEqual(Object.keys(file).sort(), ['format', 'key', 'pages'])
  const content = file.pages.map((p) => Buffer.from(p.split('.')[1], 'base64url').toString()).join('\n')
  assert.doesNotMatch(
    content,
    /Hidden brief|Executor|Secret progress|Private task title|private proof|actor|reviewer|user:|agent:|pga_|email|admetos\.si\/auth/,
  )
  assert.ok(!content.includes(token))
  const before = requests.length
  for (const [field, value, code] of [
    ['pin', 'a'.repeat(43), 'proof_key_unconfirmed'],
    ['pin', null, 'proof_key_unconfirmed'],
    ['project', 'wrong_project', 'scope_changed'],
    ['org', 'wrong_org', 'scope_changed'],
    ['task', ids[1], 'scope_changed'],
    ['run', runs[2], 'scope_changed'],
    ['maxTasks', 3, 'archive_limit'],
    ['maxPages', 2, 'archive_limit'],
    ['requireOutput', true, 'output_required'],
    ['outputDigest', 'f'.repeat(64), 'output_mismatch'],
    ['time', Date.now(), 'expectation_required'],
  ])
    await expectCode(verifyResultFile(file, { ...expected, [field]: value }), code)
  const signed = file.pages
  const wrong = { ...file, pages: [signed[0].slice(0, -16) + 'malformed', ...signed.slice(1)] }
  await expectCode(verifyResultFile(wrong, expected), 'invalid_result_signature')
  await expectCode(verifyResultFile({ ...file, artifact }, expected), 'output_mismatch')
  await expectCode(
    verifyResultFile({ ...file, pages: signed.slice(0, -1) }, expected),
    'archive_incomplete',
  )
  await expectCode(
    verifyResultFile({ ...file, pages: [...signed, signed[2]] }, expected),
    'dependency_mismatch',
  )
  await expectCode(
    verifyResultFile({ ...file, pages: [signed[0], signed[2], signed[1]] }, expected),
    'dependency_mismatch',
  )
  await expectCode(
    verifyResultFile({ ...file, key: { ...file.key, other: true } }, expected),
    'proof_key_unconfirmed',
  )
  await expectCode(verifyResultFile({ ...file, verified: true }, expected), 'invalid_archive')
  await assert.rejects(checkAttestation(signed[0], [file.key], expected))
  assert.equal(requests.length, before)
  const extra = await api.send('result.page', { project, runs: [runs[4]], at: report.cursor })
  await expectCode(
    verifyResultFile({ ...file, pages: [...signed, extra.page] }, expected),
    'dependency_mismatch',
  )
  await expectCode(client.exportResults(task, { run, maxTasks: 3 }), 'archive_limit')
  await expectCode(client.exportResults(task, { run, maxPages: 1 }), 'archive_limit')
  const full = await client.exportResults(task, { run, includeOutput: true })
  assert.deepEqual(full.file.artifact, artifact)
  assert.equal(full.report.included, true)
  assert.equal(full.report.digest, report.digest)
  await expectCode(
    verifyResultFile({ ...full.file, artifact: { output: 'changed' } }, expected),
    'output_mismatch',
  )
  const copy = structuredClone(full.file)
  delete copy.artifact
  await expectCode(verifyResultFile(copy, expected), 'output_mismatch')
  const live = await client.recheckResults(file, task, { run })
  assert.ok(live.expires > Date.now())
  assert.equal(live.status, 'confirmed')
  const partial = await api.command('result.page', { runs: [run, run], project, at: report.cursor })
  assert.equal(partial.body.error.code, 'invalid_page')
  const both = await api.post('/api/v1/batch', {
    commands: [{ op: 'result.page', input: { project, runs: [run] } }, { op: 'proof.key' }],
  })
  assert.equal(both.body.data.results[0].error.code, 'standalone_required')
  assert.ok(both.body.data.results[1].data.keys)
  const { id: other } = await api.send('project.create', { name: 'Second', goal: 'Check routing' })
  const otherToken = (await api.grant(other)).secret
  assert.equal((await api.command('result.page', { project, runs: [run] }, otherToken)).status, 404)
  assert.equal((await api.command('result.page', { project: other, runs: [run] }, otherToken)).status, 404)
  await api.send('work.plan', { project, tasks: [spec] })
  const newer = await client.exportResults(task, { run })
  assert.notEqual(newer.report.cursor, report.cursor)
  await expectCode(
    verifyResultFile({ ...file, pages: [signed[0], ...newer.file.pages.slice(1)] }, expected),
    'snapshot_changed',
  )
  assert.equal((await client.recheckResults(file, task, { run })).digest, report.digest)
  const revoked = await api.send('suite.publish', {
    project,
    name: 'Revised',
    slug: 'words',
    expected: 1,
    cases: [{ key: 'word', expected: 'alternative' }],
  })
  assert.ok(revoked)
  assert.equal((await verifyResultFile(full.file, expected)).status, 'historical')
  await assert.rejects(client.recheckResults(file, task, { run }))
  await assert.rejects(client.exportResults(task, { run }))
})

test('a manually reviewed assignment stays separate from a passing standard', async (t) => {
  const { api, client, project, submit, pin } = await scenario(t)
  const task = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Editorial', acceptance: 'A separate reviewer checks the text' }],
    })
  ).tasks[0].id
  const { run, version, state } = await submit(task)
  assert.equal(state, 'review')
  await expectCode(client.exportResults(task, { run, requireChecks: false }), 'work_unconfirmed')
  await api.send(
    'work.review',
    { task, run, expected: version, decision: 'accept', reason: 'Checked the exact revision.' },
    'demo.reviewer',
  )
  await expectCode(client.exportResults(task, { run }), 'verification_missing')
  const { file, report } = await client.exportResults(task, { run, requireChecks: false })
  assert.deepEqual([report.independent, report.manual, report.passed], [1, 1, 0])
  await expectCode(verifyResultFile(file, { org, project, pin, task, run }), 'verification_missing')
  assert.equal((await client.recheckResults(file, task, { run, requireChecks: false })).manual, 1)
})

test('the CLI publishes exclusively, verifies without credentials, retains no partial file and never prints output', async (t) => {
  const { api, client, project, submit, spec, pin } = await scenario(t)
  const dir = await mkdtemp(join(tmpdir(), 'poggle-review-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const task = (await api.send('work.plan', { project, tasks: [spec] })).tasks[0].id
  const { run } = await submit(task)
  const expect = { task, run }
  const path = join(dir, 'review.json')
  const action = (verb, opts = {}, environment = {}) =>
    runCommand(
      verb === 'verify-results' ? undefined : client,
      [verb, path],
      [JSON.stringify({ ...expect, ...opts })],
      environment,
    )
  const report = await action('export-results', { includeOutput: true })
  assert.equal(report.status, 'historical')
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const initial = await readFile(path)
  await expectCode(action('export-results'), 'archive_exists')
  assert.deepEqual(await readFile(path), initial)
  assert.deepEqual(await readdir(dir), ['review.json'])
  assert.equal((await action('recheck-results')).status, 'confirmed')
  await expectCode(action('verify-results', { pin }, { org, project, pin }), 'invalid_input')
  const opts = { org, project, pin }
  assert.deepEqual(await action('verify-results', { requireOutput: true }, opts), report)
  assert.deepEqual(await action('verify-results', { summary: true }, opts), resultSummary(report))
  const proc = spawnSync(process.execPath, ['--import', 'tsx', 'sdk/poggle.mjs', 'verify-results', path], {
    input: JSON.stringify({ ...expect, summary: true }),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, POGGLE_ORG: org, POGGLE_PROJECT: project, POGGLE_KEY_PIN: pin },
  })
  assert.equal(proc.status, 0, proc.stderr)
  assert.deepEqual(JSON.parse(proc.stdout), resultSummary(report))
  assert.doesNotMatch(proc.stdout, /artifact|private proof|outputDigest|user:|issuer|org_acme/)
  const output = join(dir, 'payload.json')
  const extract = (input) =>
    runCommand(
      undefined,
      ['extract-results', path, output],
      [JSON.stringify({ ...expect, ...input })],
      opts,
    )
  await expectCode(extract({ requireOutput: false }), 'invalid_input')
  await expectCode(extract({ outputDigest: '5'.repeat(64) }), 'output_mismatch')
  const metadata = await client.exportResults(task, { run })
  await writeFile(path, JSON.stringify(metadata.file))
  await expectCode(extract({}), 'output_required')
  assert.deepEqual(await readdir(dir), ['review.json'])
  await writeFile(path, initial)
  const local = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'sdk/poggle.mjs', 'extract-results', path, output],
    {
      input: JSON.stringify({ ...expect, summary: true, outputDigest: report.outputDigest }),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, POGGLE_ORG: org, POGGLE_PROJECT: project, POGGLE_KEY_PIN: pin },
    },
  )
  assert.equal(local.status, 0, local.stderr)
  assert.equal(local.stderr, '')
  assert.deepEqual(JSON.parse(local.stdout), resultSummary(report))
  assert.equal((await stat(output)).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(await readFile(output)), artifact)
  await expectCode(extract({}), 'archive_exists')
  assert.deepEqual(JSON.parse(await readFile(output)), artifact)
  await symlink(path, path + '.link')
  await expectCode(loadResultFile(path + '.link'), 'archive_read_failed')
  await writeFile(path, '{')
  await expectCode(action('verify-results', {}, opts), 'archive_read_failed')
  await writeFile(path, Buffer.alloc(byteLimit + 1))
  await expectCode(action('verify-results', {}, opts), 'archive_limit')
})

test('wide exports respect concurrency, page budgets, interrupted reads and project snapshot changes', async (t) => {
  const { api, client, project, submit, spec, pin, send, token, requests } = await scenario(t)
  const inputs = Array.from({ length: 24 }, (_, i) => ({ ...spec, ref: 'item-' + i }))
  const plan = await api.send('work.plan', {
    project,
    tasks: [...inputs, { ...spec, ref: 'final', requires: inputs.map((x) => x.ref) }],
  })
  const task = plan.tasks.at(-1).id
  for (const { id } of plan.tasks.slice(0, -1)) await submit(id)
  const { run } = await submit(task)
  const make = (fetch) => new Poggle({ org, project, token, pin, fetch, attempts: 1 })
  const before = requests.length
  for (const options of [
    { parallel: 5 },
    { parallel: 0 },
    { parallel: 1.5 },
    { pageSize: 0 },
    { pageSize: 25 },
    { maxPages: 8193 },
  ])
    await expectCode(client.exportResults(task, { run, ...options }), 'archive_limit')
  await assert.rejects(client.exportResults(task, { run, signal: AbortSignal.abort() }), {
    name: 'AbortError',
  })
  assert.equal(requests.length, before)
  const control = await client.exportResults(task, { run, pageSize: 24, parallel: 1 })
  assert.equal(control.report.pages, 2)
  assert.equal(control.report.checked, 25)
  assert.equal(control.report.edges, 24)
  let release,
    started = 0,
    active = 0,
    peak = 0
  const first = new Promise((resolve) => (release = resolve))
  const returned = []
  const reversed = make(async (url, options) => {
    const input = JSON.parse(options.body).input
    if (!input.runs || input.at === undefined) return send(url, options)
    const index = ++started
    ++active
    peak = Math.max(peak, active)
    const r = await send(url, options)
    if (index === 1) await first
    returned.push(index)
    if (index === 4) release()
    --active
    return r
  })
  const archive = await reversed.exportResults(task, { run, pageSize: 3, parallel: 4 })
  assert.equal(peak, 4)
  assert.equal(started, 8)
  assert.ok(returned.indexOf(4) < returned.indexOf(1))
  assert.equal(archive.report.digest, control.report.digest)
  assert.deepEqual(await verifyResultFile(archive.file, { task, run, project, org, pin }), archive.report)
  const today = requests.length
  await expectCode(
    client.exportResults(task, { run, pageSize: 1, parallel: 4, maxPages: 4 }),
    'archive_limit',
  )
  assert.equal(requests.length - today, 4)
  let emitted = 0,
    aborted = 0,
    endReads = 0
  const interrupted = make(async (url, options) => {
    const { op, input } = JSON.parse(options.body)
    if (op === 'graph.trace') ++endReads
    if (input.at === undefined) return send(url, options)
    if (++emitted === 4) return Response.json({ error: { code: 'read_interrupted' } }, { status: 400 })
    return new Promise((_, reject) => {
      const cancel = () => {
        ++aborted
        reject(options.signal.reason)
      }
      if (options.signal.aborted) cancel()
      else options.signal.addEventListener('abort', cancel, { once: true })
    })
  })
  await expectCode(interrupted.exportResults(task, { run, pageSize: 1 }), 'read_interrupted')
  assert.equal(emitted, 4)
  assert.equal(aborted, 3)
  assert.equal(endReads, 0)
  const stop = new AbortController()
  const onFinalRead = make(async (url, options) => {
    const response = await send(url, options)
    if (JSON.parse(options.body).op === 'graph.trace') stop.abort()
    return response
  })
  await assert.rejects(onFinalRead.exportResults(task, { run, signal: stop.signal }), {
    name: 'AbortError',
  })
  for (const stopAt of ['result.page', 'graph.trace']) {
    let changed = false
    const moving = make(async (url, options) => {
      const { op, input } = JSON.parse(options.body)
      if (!changed && op === stopAt && input.at !== undefined) {
        changed = true
        await api.send('work.plan', { project, tasks: [spec] })
      }
      return send(url, options)
    })
    const dir = await mkdtemp(join(tmpdir(), 'poggle-partial-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await expectCode(
      runCommand(moving, ['export-results', join(dir, 'out.json')], [JSON.stringify({ task, run })]),
      'snapshot_changed',
    )
    assert.ok(changed)
    assert.deepEqual(await readdir(dir), [])
  }
  assert.equal((await client.recheckResults(archive.file, task, { run })).digest, control.report.digest)
})
