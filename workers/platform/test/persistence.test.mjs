import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { http, runtime } from './runtime.mjs'
test('Cloudflare · cold restart and two-phase wrapping-key rotation preserve proofs and durable receipts', async () => {
  const persist = await mkdtemp(join(tmpdir(), 'poggle-local-'))
  const key = crypto.randomUUID()
  const body = { name: 'Persistence', goal: 'Keep receipts stable.' }
  const wrapper = (n) => Buffer.alloc(32, n).toString('base64')
  let id, kid
  try {
    for (const [current, previous, works] of [
      [3, null, true],
      [3, null, true],
      [4, null, false],
      [4, 3, true],
      [4, null, true],
    ]) {
      const m = await runtime({
        persist,
        secrets: {
          PROOF_WRAPPER: wrapper(current),
          ...(previous ? { PROOF_WRAPPER_PREVIOUS: wrapper(previous) } : {}),
        },
      })
      try {
        const api = http(m)
        const earlier = await api.send('project.create', body, 'demo.owner', key)
        if (!id) id = earlier.id
        assert.equal(earlier.id, id)
        const { body: answer, status } = await api.command('proof.key')
        if (!works) {
          assert.equal(status, 503)
          continue
        }
        assert.equal(status, 200)
        kid ??= answer.data.keys[0].kid
        assert.equal(answer.data.keys[0].kid, kid)
      } finally {
        await m.dispose()
      }
    }
  } finally {
    await rm(persist, { recursive: true, force: true })
  }
})
