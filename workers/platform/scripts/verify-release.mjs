// Local by default. Explicit production mode reads the published contract
// and starts (but never completes) an unauthenticated sign-in. Never sends a
// cookie, token or user content. No output contains a login URL or state.
import { strict as assert } from 'node:assert'
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { origin, runtime } from '../test/runtime.mjs'
import { reviewedManifest, checkManifest } from '../sdk/registration.mjs'
import { canonical } from '../src/model.ts'
import { manifest } from '../src/mcp.ts'
import { catalog } from '../shared/catalog.ts'
import { parseZip } from '../../../src/lib/zip.ts'

const production = process.argv[2] === '--production'
const startedAt = Date.now()
assert.ok(process.argv.length === 2 || (production && process.argv.length === 3))
assert.equal(origin, 'https://poggle.admetos.si')
const m = production ? null : await runtime({ artifact: 'dist/index.js' })
const hash = (b) => createHash('sha256').update(b).digest('hex')
async function get(path, options = {}) {
  const url = path.startsWith('/') ? origin + path : path
  const request = { ...options, redirect: 'manual', signal: AbortSignal.timeout(20000) }
  return m ? m.dispatchFetch(url, request) : fetch(url, request)
}
async function json(path) {
  const r = await get(path)
  assert.equal(r.status, 200, path)
  return r.json()
}
try {
  const { version, status } = await json('/api/ready')
  assert.equal(status, 'ready')
  assert.match(version, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
  const key = 'generated/site/skills'
  const files = (await readdir(key, { recursive: true, withFileTypes: true }))
    .filter((x) => x.isFile())
    .map((x) => join(x.parentPath, x.name).slice(key.length + 1))
    .sort()
  const archive = await readFile(join(key, 'poggle-kit.zip'))
  const packed = parseZip(archive)
  const expected = new Map(
    (await readFile(join(key, 'SHA256SUMS.txt'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => {
        const [checksum, path] = line.split('  ')
        return [path, checksum]
      }),
  )
  assert.equal(files.length, expected.size + 1)
  assert.equal(packed.size, expected.size)
  const audios = (await readdir('generated/site/assets')).filter((x) => x.endsWith('.mp3'))
  if (production)
    assert.equal(audios.length, 16, 'Check the approved media before comparing a production build.')
  let skills = 0
  for (let i = 0; i < files.length; i += 4) {
    await Promise.all(
      files.slice(i, i + 4).map(async (path) => {
        const file = await readFile(join(key, path))
        if (path !== 'SHA256SUMS.txt') assert.equal(hash(file), expected.get(path), path)
        if (path !== 'SHA256SUMS.txt' && path !== 'poggle-kit.zip')
          assert.equal(packed.get(path), file.toString('utf8'), path)
        if (path.endsWith('/SKILL.md')) skills++
        const reply = await get('/skills/' + path)
        assert.equal(reply.status, 200, path)
        assert.equal(hash(new Uint8Array(await reply.arrayBuffer())), hash(file), path)
      }),
    )
  }
  assert.ok(skills >= 20)
  const snapshot = await readFile('generated/site/poggle-blueprint.bin')
  const file = await get('/product-map/poggle.html')
  assert.equal(file.status, 200)
  assert.match(file.headers.get('content-disposition'), /attachment.*Poggle-product-map\.html/)
  assert.equal(hash(new Uint8Array(await file.arrayBuffer())), hash(snapshot))
  const index = await json('/product-map/blueprint.json')
  assert.equal(index.revision, catalog.revision)
  assert.equal(hash(JSON.stringify(index)), hash(await readFile('generated/site/poggle-blueprint.json')))
  assert.equal((await json('/api/health')).status, 'serving')
  assert.deepEqual(await json('/.well-known/poggle-map.json'), catalog)
  const published = await get('/.well-known/admetos-app.json')
  assert.equal(published.status, 200)
  const releaseManifest = await published.json()
  assert.deepEqual(releaseManifest, JSON.parse(JSON.stringify(manifest)))
  const manifestPin = hash(canonical(releaseManifest))
  assert.equal(manifestPin, reviewedManifest, 'Compare service policies before accepting a changed release')
  assert.equal(published.headers.get('x-poggle-manifest-sha256'), manifestPin)
  assert.equal(
    (await checkManifest({ manifestPin, fetcher: async (url, opts) => get(url, opts) })).status,
    'matched',
  )
  const info = await json('/.well-known/mcp-server')
  assert.equal(info.url, manifest.mcp.url)
  assert.equal(info.instructions, 'https://docs.admetos.si/poggle/gateway')
  const start = await get('/app/settings/agents')
  assert.ok([302, 303, 307].includes(start.status))
  assert.equal(new URL(start.headers.get('location'), origin).pathname, '/auth/start')
  for (const path of ['/api/v1/command', '/api/mcp', 'https://admetos.si/mcp/apps/poggle']) {
    const r = await get(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(r.status, 401, path)
    assert.ok(r.headers.get('cache-control')?.includes('no-store'))
    await r.body?.cancel()
  }
  if (production) {
    const auth = await get('/auth/start')
    assert.ok([302, 303, 307].includes(auth.status))
    const dest = new URL(auth.headers.get('location'))
    assert.equal(dest.origin, 'https://admetos.si')
    assert.equal(dest.pathname, '/oauth2/authorize')
    assert.equal(dest.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(dest.searchParams.get('redirect_uri'), origin + '/auth/callback')
    assert.ok(dest.searchParams.get('state') && dest.searchParams.get('code_challenge'))
  }
  const last = await json('/api/ready')
  assert.equal(last.status, 'ready')
  assert.equal(last.version, version, 'Deployment changed during release verification')
  console.log(
    JSON.stringify({
      version,
      startedAt,
      verifiedAt: Date.now(),
      site: production ? 'production' : 'loopback',
      catalog: catalog.revision,
      records: catalog.records.length,
      tools: manifest.mcp.tools.length,
      skills,
      files: files.length,
      manifest: manifestPin,
      kit: hash(archive),
      map: hash(snapshot),
      paths: index.paths.length,
      operations: Object.keys(index.operations).length,
      productionPKCE: production,
    }),
  )
} finally {
  await m?.dispose()
}
