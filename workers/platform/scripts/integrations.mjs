// Use local checkouts at the recorded revisions, never saved HTTP responses.
import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { Poggle, digestJson } from '../sdk/client.mjs'
import { http, runtime, origin, org } from '../test/runtime.mjs'
const root = resolve(process.env.PRODUCT_SOURCES ?? '../../../sources')
const platform = resolve(process.env.ADMETOS_PLATFORM ?? '../../../Admetos/platform')
const commits = {}
const workspace = resolve('generated/contracts')
await mkdir(workspace, { recursive: true })
function sha(name, dir) {
  commits[name] = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
}
async function bundle(name, entry, alias = {}) {
  const outfile = resolve(workspace, name + '.cjs')
  await build({
    entryPoints: [entry],
    outfile,
    platform: 'node',
    bundle: true,
    format: 'cjs',
    target: 'node24',
    alias,
    logLevel: 'warning',
  })
  return (await import(pathToFileURL(outfile).href)).default
}
sha('Admetos', platform)
sha('symbolic', resolve(root, 'symbolic'))
sha('Pipes', resolve(root, 'Pipes'))
sha('fabric1', resolve(root, 'fabric1'))
const contracts = await import(pathToFileURL(resolve(platform, 'packages/contracts/dist/index.js')).href)
const { httpPoggleClient, factoryRunUrn } = await bundle(
  'symbolic',
  resolve(root, 'symbolic/packages/factory-runners/src/poggle.ts'),
)
const { poggleGrader } = await bundle('pipes', resolve(root, 'Pipes/src/lib/poggle.ts'), {
  '@': resolve(root, 'Pipes/src'),
})
const fabric1 = await bundle('fabric1', resolve(root, 'fabric1/src/lib/poggle.ts'), {
  '@': resolve(root, 'fabric1/src'),
})
const fabricModule = (name, path) =>
  bundle('fabric1-' + name, resolve(root, 'fabric1/src/' + path + '.ts'), {
    '@': resolve(root, 'fabric1/src'),
  })
const { pairedCases, pairedOutputs, practiceResult } = await fabricModule(
  'practice',
  'domain/observed/practice',
)
const { compareReplays } = await fabricModule('replay', 'domain/observed/replay')
const { objectUrn } = await fabricModule('urn', 'lib/admetos/events-contract')
const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
try {
  const api = http(m)
  const app = contracts.AppManifest.parse(
    await (await m.dispatchFetch(origin + '/.well-known/admetos-app.json')).json(),
  )
  assert.deepEqual(contracts.manifestProblems(app), [])
  const project = (
    await api.send('project.create', { name: 'Consumer test', goal: 'Prove the wire contracts.' })
  ).id
  const { secret: token } = await api.grant(project, 'Verifier', ['read', 'verify'])
  const suite = 'check'
  await api.send('suite.publish', {
    project,
    slug: suite,
    name: 'Expected revision',
    expected: 0,
    cases: [{ key: 'a', expected: 'ok' }],
  })
  const send = (url, init) =>
    m.dispatchFetch(url.toString(), {
      method: init.method,
      body: init.body,
      headers: init.headers,
      redirect: 'manual',
    })
  const symbolic = httpPoggleClient({ baseUrl: origin, token, fetch: send })
  const pipes = poggleGrader({ url: origin, token, suite }, send)
  const fabricConfig = fabric1.poggleConfig({
    POGGLE_URL: origin,
    POGGLE_API_TOKEN: token,
    POGGLE_REPLAY_SUITE: suite,
  })
  assert.ok(fabricConfig)
  const fabric = fabric1.poggleGrader(fabricConfig, send)
  const reader = new Poggle({ token, org, project, transport: 'mcp', fetch: send })
  const { fingerprint } = await reader.doctor()
  const tested = []
  for (const [verdict, gate, outputs] of [
    ['pass', 'go', { a: 'ok' }],
    ['hold', 'hold', { b: 'ok' }],
    ['fail', 'stop', { a: 'bad' }],
  ]) {
    const urn = factoryRunUrn('run_123')
    assert.ok(contracts.ObjectUrn.safeParse(urn).success)
    const s = await symbolic.verify({ urn, suite, outputs }, new AbortController().signal)
    assert.ok(s.ok, s.message)
    assert.equal(s.verification.verdict, verdict)
    assert.equal(s.verification.gateVerdict, gate)
    assert.equal(s.verification.evidence.length, 1)
    assert.equal(s.link, origin + '/app/evals/runs/' + s.verification.runId)
    const grade = await pipes.grade({ subject: 'urn:admetos:pipes:replay:sample', outputs })
    assert.equal(grade.state, 'graded', grade.reason)
    assert.equal(grade.gate, gate)
    assert.equal(grade.verdict, verdict)
    const retrieval = await api.send('run', { id: grade.verificationId })
    assert.equal(retrieval.verdict, verdict)
    const subject = 'urn:admetos:pipes:replay:active'
    const active = await fabric.grade({ subject, outputs })
    assert.equal(active.state, 'graded', active.reason)
    assert.equal(active.gate, gate)
    assert.equal(active.verdict, verdict)
    const ids = [
      [s.verification.runId, urn],
      [grade.verificationId, 'urn:admetos:pipes:replay:sample'],
      [active.verificationId, subject],
    ]
    const output_digest = await digestJson({ outputs })
    const records = await reader.evidenceMany(
      ids.map(([run, source]) => ({
        run,
        expect: { source, output_digest, grade: verdict, current: true, accepted: false },
      })),
      { pin: fingerprint },
    )
    for (const r of records) assert.equal(r.status, 'fulfilled', r.reason?.code)
    tested.push({ verdict, gate, signed: records.length, producers: ['symbolic', 'pipes', 'fabric1'] })
  }
  // Exercise the current paired rehearsal, including a net improvement
  // which nevertheless loses a previously successful case. The producing
  // system retains final authority even when its external checks pass.
  const policy = await api.send('suite.publish', {
    project,
    slug: 'activation',
    name: 'Retain every success',
    expected: 0,
    cases: [
      { key: 'lost', expected: 0 },
      { key: 'verdict', expected: 'improved' },
    ],
  })
  const activation = fabric1.poggleGrader({ ...fabricConfig, suite: policy.slug }, send)
  const rehearsals = []
  for (const mode of ['recover', 'lost', 'correction']) {
    const side = (statuses) => ({
      runs: statuses.length,
      completed: statuses.filter((x) => x === 'completed').length,
      failed: statuses.filter((x) => x === 'failed').length,
      stuck: 0,
      costMicros: 0,
      throughputPerWeek: 0,
      results: statuses.map((status, i) => ({ runId: 'journal_' + i, status, costMicros: 0 })).reverse(),
    })
    const prior = side(['completed', 'failed', 'failed'])
    const next = side([mode === 'lost' ? 'failed' : 'completed', 'completed', 'completed'])
    const history = prior.results
      .map((r) => ({
        id: r.runId,
        status: r.status,
        markedWrong: mode === 'correction' && r.runId === 'journal_2',
      }))
      .reverse()
    const source = {
      history,
      open: 0,
      canceled: 0,
      more: false,
      admissions: { refId: 'example', keys: history },
    }
    const cases = pairedCases(history, prior, next)
    const comparison = compareReplays(prior, next)
    assert.equal(comparison.verdict, 'improved')
    const outputs = {
      verdict: comparison.verdict,
      runs: next.runs,
      completed_delta: comparison.delta.completed,
      failed_delta: comparison.delta.failed,
      stuck_delta: comparison.delta.stuck,
      cost_delta_micros: comparison.delta.costMicros,
      throughput_delta_per_week: comparison.delta.throughputPerWeek,
      ...pairedOutputs(cases, source, false),
    }
    const subject = objectUrn('simulation', 'paired_' + mode)
    const grade = await activation.grade({ subject, outputs })
    assert.equal(grade.state, 'graded', grade.reason)
    assert.equal(grade.verdict, mode === 'lost' ? 'fail' : 'pass')
    const result = practiceResult(source, cases, comparison, grade, true)
    assert.equal(result.holds.length === 0, mode === 'recover')
    const [record] = await reader.evidenceMany(
      [
        {
          run: grade.verificationId,
          expect: {
            source: subject,
            output_digest: await digestJson({ outputs }),
            grade: grade.verdict,
            current: true,
            accepted: false,
            suite_digest: policy.digest,
          },
        },
      ],
      { pin: fingerprint },
    )
    assert.equal(record.status, 'fulfilled', record.reason?.code)
    rehearsals.push({ mode, graded: grade.verdict, held: result.holds.length > 0, signed: 1 })
  }
  const readonly = await api.grant(project, 'Read back only', ['read'])
  const declined = await fabric1.poggleGrader({ ...fabricConfig, token: readonly.secret }, send).grade({
    subject: 'urn:admetos:pipes:replay:readonly',
    outputs: { a: 'ok' },
  })
  assert.equal(declined.state, 'ungraded')
  const forbidden = await api.command('work.claim', { project }, token)
  assert.equal(forbidden.status, 403)
  console.log(
    JSON.stringify(
      { commits, manifestTools: app.mcp.tools.length, tested, rehearsals, verificationOnly: true },
      null,
      2,
    ),
  )
} finally {
  await m.dispose()
}
