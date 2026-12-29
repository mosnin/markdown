import test from 'node:test'
import assert from 'node:assert/strict'
import { manifest } from '../src/mcp.ts'
import { digestJson } from '../shared/attest.ts'
import { checkManifest, reviewedManifest } from '../sdk/registration.mjs'
import { runCommand } from '../sdk/poggle.mjs'

const wire = JSON.parse(JSON.stringify(manifest))
const pin = reviewedManifest
const path = 'https://poggle.admetos.si/.well-known/admetos-app.json'
const headers = { 'content-type': 'application/json; charset=utf-8', 'x-poggle-manifest-sha256': pin }
const request = (manifestPin, fetcher, extra = []) =>
  runCommand(null, ['check-manifest', ...extra], null, { manifestPin, fetcher })
test('the reviewed kit, operator link, command and public release agree without a grant', async () => {
  assert.equal(await digestJson(wire), pin)
  let calls = 0
  const load = async (url, init) => {
    calls++
    assert.equal(url, path)
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.equal(init.headers, undefined)
    assert.equal(init.body, undefined)
    assert.equal(init.signal.aborted, false)
    return new Response(JSON.stringify(Object.fromEntries(Object.entries(wire).reverse()), null, 2), {
      headers,
    })
  }
  const details = await request(pin, load)
  assert.equal(calls, 1)
  assert.equal(details.manifestPin, pin)
  assert.equal(details.review, 'https://admetos.si/operator/apps?product=poggle&pin=' + pin)
  assert.deepEqual(details.reads, ['view', 'witness_read', 'guide'])
  assert.equal(details.limits.claim, 16)
  assert.deepEqual(details.agents, ['context:read', 'context:write'])
  const short = await request(pin, load, ['--summary'])
  assert.deepEqual(short, { status: 'matched', tools: 14, writes: 11, irreversible: ['verify'] })
  assert.equal(calls, 2)
})
test('a deployment pin is required, an unreviewed pin halts before the public read', async () => {
  let attempts = 0
  const skip = () => {
    attempts++
  }
  for (const value of [undefined, {}, '', 'UPPER', pin + '\n', pin.toUpperCase(), 0])
    await assert.rejects(request(value, skip), { code: 'manifest_pin_required' })
  for (const extra of [['--from'], ['--summary', 'test']])
    await assert.rejects(request(pin, skip, extra), { code: 'usage' })
  assert.deepEqual(await request('0'.repeat(64), skip), { status: 'hold', reason: 'kit_mismatch' })
  assert.equal(attempts, 0)
})
test('both the header and parsed body must match and no unexpected fields are echoed', async () => {
  for (const res of [
    Response.json(wire),
    Response.json(wire, { headers: { 'x-poggle-manifest-sha256': 'e'.repeat(64) } }),
    Response.json(
      { ...wire, auth: { ...wire.auth, scopes: [...wire.auth.scopes, 'unexpected'] } },
      { headers },
    ),
    Response.json({ ...wire, mcp: { ...wire.mcp, tools: wire.mcp.tools.slice(0, -1) } }, { headers }),
    Response.json(null, { headers }),
  ]) {
    assert.deepEqual(await checkManifest({ manifestPin: pin, fetcher: async () => res }), {
      status: 'hold',
      reason: 'manifest_mismatch',
    })
  }
})
test('the public check rejects malformed, ambiguous, oversized and unavailable declarations', async () => {
  const json = JSON.stringify(wire)
  for (const [res, code] of [
    [new Response(json, { status: 503, headers })],
    [new Response(json)],
    [Response.redirect(path)],
    [new Response(json, { headers: { ...headers, 'content-length': '65537' } })],
    [new Response(json + ' '.repeat(65537), { headers }), 'body_too_large'],
    [new Response('{"name":"another",' + json.slice(1), { headers }), 'invalid_manifest'],
    [new Response(Uint8Array.of(255, 255), { headers }), 'invalid_manifest'],
    [new Response('[', { headers }), 'invalid_manifest'],
    [null],
  ]) {
    await assert.rejects(
      request(pin, async () => {
        if (!res) throw Error('retry detail')
        return res
      }),
      { code: code ?? 'manifest_unavailable' },
    )
  }
})
