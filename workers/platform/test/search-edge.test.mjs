import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { model, pairs, questions, other } from './search-fixture.mjs'
import { runtime, http, org } from './runtime.mjs'
import { Poggle } from '../sdk/client.mjs'

test('live SQLite search schema, alarm-driven indexing, synthetic Qwen readback, model failure and consent changes', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE, model })
  t.after(() => m.dispose())
  const api = http(m)
  const project = (
    await api.send('project.create', {
      name: 'Retrieval lab',
      goal: 'Find the source and check the claim.',
    })
  ).id
  const ids = []
  for (const [title, body] of pairs)
    ids.push((await api.send('note.save', { project, title, body, expected: 0 })).id)
  await api.send('note.save', {
    title: 'Private ledger',
    body: 'Should never reach the service.',
    expected: 0,
  })
  const grant = await api.grant(project)
  const c = new Poggle({
    org,
    project,
    token: grant.secret,
    actor: grant.grant.actor,
    fetch: (url, o) => m.dispatchFetch(url, { ...o, redirect: 'manual' }),
  })
  const query = (q) => c.read('search', { q, mode: 'hybrid', limit: 5, budget: 800 })
  const status = () => api.send('search.status', { project })
  assert.equal((await query('private')).semantic, 'off')
  assert.equal(
    (await query('private')).items.some((r) => r.title === 'Private ledger'),
    false,
  )
  const scope = { project, enabled: true, consent: true, expected: 0, agents: false, max: 140 }
  await api.send('search.configure', scope)
  let progress
  for (let i = 0; i < 100; i++) {
    progress = await status()
    if (progress.indexed === pairs.length) break
    await delay(150)
  }
  assert.equal(progress.indexed, pairs.length, JSON.stringify(progress))
  assert.equal(progress.usage.documents, pairs.length)
  assert.equal((await query(questions[0])).semantic, 'restricted')
  assert.equal((await status()).usage.queries, 0)
  await api.send('search.configure', { ...scope, agents: true, expected: 1 })
  assert.equal(
    (await c.read('search', { q: questions[0], mode: 'hybrid', cacheOnly: true })).semantic,
    'cache_miss',
  )
  assert.equal((await status()).usage.queries, 0)
  const ranks = []
  let unwanted = 0
  for (const [i, q] of questions.entries()) {
    const r = await query(q)
    assert.equal(r.semantic, 'ready', JSON.stringify(r))
    if (i < pairs.length) ranks.push(1 + r.items.findIndex((x) => x.id === ids[i]))
    else unwanted += Number(r.items.length > 0)
    assert.ok(r.estimatedTokens <= 800)
  }
  const first = ranks.filter((x) => x === 1).length,
    three = ranks.filter((x) => x > 0 && x <= 3).length
  t.diagnostic(JSON.stringify({ cases: pairs.length, first, three, other: other.length, unwanted }))
  assert.ok(first >= 37)
  assert.equal(three, pairs.length)
  assert.equal(unwanted, 0)
  const [cached, again] = await Promise.all([query(questions[0]), query(questions[0])])
  assert.ok(cached.cached && again.cached)
  const after = await status()
  assert.equal(after.usage.queries, questions.length)
  const failed = await query('Routing calls')
  assert.equal(failed.semantic, 'unavailable')
  assert.equal(failed.items[0].title, 'Routing calls')
  assert.equal((await status()).usage.errors, 1)
  const result = await m.dispatchFetch('https://admetos.si/mcp/apps/poggle', {
    method: 'POST',
    headers: api.headers(grant.secret),
    body: JSON.stringify({
      id: 2,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'view', arguments: { view: 'search', input: { q: questions[0], mode: 'hybrid' } } },
    }),
  })
  const fromMcp = JSON.parse((await result.json()).result.content[0].text)
  assert.equal(fromMcp.items[0].id, ids[0])
  assert.equal(fromMcp.cached, true)
  await api.send('search.configure', { ...scope, expected: 2, enabled: false })
  assert.equal((await status()).indexed, 0)
  assert.equal((await query(questions[0])).semantic, 'off')
})
