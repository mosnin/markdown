// Use local checkouts at the recorded revisions, never saved HTTP responses.
import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { http, runtime, origin } from '../test/runtime.mjs'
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
const contracts = await import(pathToFileURL(resolve(platform, 'packages/contracts/dist/index.js')).href)
const { httpPoggleClient, factoryRunUrn } = await bundle(
  'symbolic',
  resolve(root, 'symbolic/packages/factory-runners/src/poggle.ts'),
)
const { poggleGrader } = await bundle('pipes', resolve(root, 'Pipes/src/lib/poggle.ts'), {
  '@': resolve(root, 'Pipes/src'),
})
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
    tested.push({ verdict, gate, producers: ['symbolic', 'pipes'] })
  }
  const forbidden = await api.command('work.claim', { project }, token)
  assert.equal(forbidden.status, 403)
  console.log(
    JSON.stringify(
      { commits, manifestTools: app.mcp.tools.length, tested, verificationOnly: true },
      null,
      2,
    ),
  )
} finally {
  await m.dispose()
}
