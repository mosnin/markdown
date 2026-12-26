import { test } from 'node:test'
import assert from 'node:assert/strict'
import { http, runtime, origin } from './runtime.mjs'
import { model } from './search-fixture.mjs'
import { encodeAudio, rate } from '../shared/voice.ts'

test('Cloudflare · private audio is bounded, explicit, independent of the note and charged at most once on racing attempts', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE, model })
  t.after(() => m.dispose())
  const { headers, send, grant, command } = http(m)
  const project = (
    await send('project.create', { name: 'Private clip', goal: 'Check reviewed transcription.' })
  ).id
  const agent = (await grant(project)).secret
  const samples = new Float32Array(rate + 1)
  const clip = encodeAudio(samples)
  const encode = async (body = clip, extra = {}, token) => {
    const r = await m.dispatchFetch(origin + '/api/v1/dictate', {
      method: 'POST',
      headers: {
        ...headers(token),
        'content-type': 'audio/wav',
        'x-poggle-recording': crypto.randomUUID(),
        'x-poggle-policy': '1',
        'x-poggle-consent': 'transcribe',
        ...extra,
      },
      body,
    })
    assert.match(r.headers.get('cache-control'), /no-store/)
    return { status: r.status, ...(await r.json()) }
  }
  const shell = await m.dispatchFetch(origin + '/app/notes', { headers: headers() })
  assert.match(shell.headers.get('permissions-policy'), /microphone=\(self\)/)
  assert.match(shell.headers.get('content-security-policy'), /media-src 'self' blob:/)
  const landing = await m.dispatchFetch(origin + '/login')
  assert.match(landing.headers.get('permissions-policy'), /microphone=\(\)/)
  assert.equal((await encode(clip, { 'x-poggle-policy': '0' })).error.code, 'voice_disabled')
  assert.equal(
    (await command('policy.save', { expected: 0, values: { voiceMinutes: 1 } }, 'demo.reviewer')).status,
    403,
  )
  await send('policy.save', { expected: 0, values: { voiceMinutes: 1 } })
  assert.equal((await encode(clip, {}, agent)).error.code, 'human_required')
  assert.equal((await encode(clip, { 'x-poggle-consent': 'no' })).error.code, 'consent_required')
  assert.equal((await encode(clip, { 'x-poggle-workspace': 'other' })).error.code, 'workspace_changed')
  assert.equal((await encode(clip, { 'x-poggle-policy': '0' })).error.code, 'policy_changed')
  assert.equal((await encode(clip, { 'content-type': 'audio/mpeg' })).status, 415)
  assert.equal((await encode(clip.slice(0, -2))).error.code, 'invalid_audio')
  assert.equal((await encode(new Uint8Array(960045))).status, 413)
  assert.equal((await send('voice.status')).used, 0)
  const id = crypto.randomUUID()
  const race = await Promise.all(
    Array.from({ length: 6 }, () => encode(clip, { 'x-poggle-recording': id })),
  )
  const ok = race.filter((x) => x.status === 200)
  assert.equal(ok.length, 1, JSON.stringify(race))
  assert.equal(ok[0].data.text, 'Review the checkout change before the next release.')
  assert.equal(ok[0].data.seconds, 2)
  assert.equal(race.filter((x) => x.error?.code === 'already_sent').length, 5)
  const usage = await send('voice.status')
  assert.equal(usage.used, 2)
  assert.equal(usage.remaining, 58)
  assert.equal((await send('notes')).items.length, 0)
  samples[0] = 1
  assert.equal((await encode(encodeAudio(samples))).error.code, 'transcription_failed')
  assert.equal((await send('voice.status')).remaining, 56)
  const full = encodeAudio(new Float32Array(rate * 30))
  assert.equal((await encode(full, {}, 'demo.reviewer')).status, 200)
  assert.equal((await encode(full)).error.code, 'voice_budget')
  assert.equal((await send('voice.status')).remaining, 26)
  const feed = await send('events')
  assert.doesNotMatch(JSON.stringify(feed), /Review the checkout|RIFF/)
})
