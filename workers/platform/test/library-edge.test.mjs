import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { runtime, http, org } from './runtime.mjs'
import { Poggle, runWave } from '../sdk/client.mjs'
import { groupRows, seal, stable, packFormat } from '../shared/package.ts'
const hash = (value) => createHash('sha256').update(stable(value)).digest('hex')

test('Worker library, pinned skill windows, MCP and large multi-page transfer with relationships', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const { send, grant, headers, command } = http(m)
  const project = (await send('project.create', { name: 'Operator', goal: 'Use a reviewed skill.' })).id
  const { grant: g, secret } = await grant(project)
  const client = new Poggle({
    org,
    project,
    actor: g.actor,
    token: secret,
    fetch: (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' }),
  })
  const parent = (await send('library.folder', { project, name: 'Skills', action: 'create' })).id
  const body = '  # Work only from the current receipt.\r\n'
  const skill = await send('library.create', {
    project,
    parent,
    title: 'Read back',
    body,
    type: { kind: 'skill', format: 'markdown', filename: 'SKILL.md' },
  })
  const listed = await client.read('library', { folder: parent })
  assert.equal(listed.items[0].digest, skill.digest)
  const response = await m.dispatchFetch('https://admetos.si/mcp/apps/poggle', {
    method: 'POST',
    headers: headers(secret),
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      id: 4,
      params: { name: 'view', arguments: { view: 'library', input: { view: 'skill' } } },
    }),
  })
  const result = JSON.parse((await response.json()).result.content[0].text)
  assert.equal(result.items[0].id, skill.id)
  assert.equal((await command('library.transfer', { action: 'export', project }, secret)).status, 403)
  const task = (
    await send('work.plan', {
      project,
      tasks: [{ title: 'Check', notes: [skill.id], acceptance: 'Exact bytes' }],
    })
  ).tasks[0].id
  const wave = await runWave(client, {
    task,
    confirm: true,
    async perform(job, ctx) {
      const intro = await ctx.sourceAt(0, { limit: 6 })
      assert.equal(intro.body, body.slice(0, 6))
      const n = await ctx.noteAt(0)
      assert.equal(n.kind, 'skill')
      assert.equal(n.body, body)
      return {
        action: 'submit',
        progress: 'Compared the source',
        artifact: { output: 'Checked' },
        usage: { tokens: 0, cents: 0 },
      }
    },
  })
  assert.equal(wave.jobs[0].state, 'review', JSON.stringify(wave))
  const transfer = async (args) => send('library.transfer', args)
  const snapshot = await transfer({ action: 'export', project, box: parent })
  assert.equal((await send('library.page', { id: snapshot.id })).page.length, 3)
  await transfer({ action: 'close', id: snapshot.id })
  const n = Number(process.env.POGGLE_TRANSFER_SIZE || 110)
  const size = Number(process.env.POGGLE_TRANSFER_BODY || 12000)
  const rows = [
    { id: 'box_1', kind: 'folder', name: 'Tests', parent: null, description: 'Import this selection.' },
  ]
  for (let i = 1; i <= n; i++) {
    const contents = (i === 1 ? '  🌐\\r\\n' : '') + 'x'.repeat(size - 20) + '\n ' + i + '\r\n'
    const title = 'Case ' + i
    const id = 'note_' + i
    rows.push({
      kind: 'source',
      id,
      title,
      version: 2,
      body: contents,
      ...(i % 2 ? { type: { kind: 'file', format: 'plain_text', filename: 'case-' + i + '.txt' } } : {}),
      digest: hash({ title, body: contents, source: null }),
    })
    rows.push({ kind: 'link', target: id, parent: 'box_1' })
    if (i > 1)
      rows.push({
        kind: 'relation',
        source: 'note_' + (i - 1),
        target: id,
        relation: 'leads_to',
        comment: 'Follow this next.',
      })
  }
  const pack = await seal(
    { name: 'Bulk', created: Date.now(), count: rows.length, format: packFormat, scope: 'box' },
    groupRows(rows),
  )
  const key = (
    await transfer({
      action: 'start',
      header: pack.header,
      name: 'Imported',
      goal: 'Inspect',
      sha256: pack.sha256,
    })
  ).id
  const started = performance.now()
  for (const [step, page] of pack.pages.entries()) {
    const input = { action: 'stage', id: key, step, page }
    const k = crypto.randomUUID()
    const staged = await send('library.transfer', input, undefined, k)
    if (step === 0) assert.deepEqual(await send('library.transfer', input, undefined, k), staged)
  }
  const staged = performance.now()
  const imported = await transfer({
    action: 'import',
    id: key,
    sha256: pack.sha256,
    confirm: 'new_project',
  })
  const ready = performance.now()
  assert.equal(imported.sources, n)
  assert.equal(imported.relations, n - 1)
  assert.notEqual(imported.project, project)
  assert.equal((await command('library', { project: imported.project }, secret)).status, 404)
  const copy = await transfer({ action: 'export', project: imported.project })
  assert.equal(copy.header.count, rows.length)
  const downloaded = []
  let after = 0
  do {
    const data = await send('library.page', { id: copy.id, after })
    assert.equal(hash(data.page), data.hash)
    downloaded.push(...data.page)
    after = data.after
  } while (after !== null)
  await transfer({ action: 'close', id: copy.id })
  const ordered = (list) =>
    list
      .filter((r) => r.kind === 'source')
      .map((r) => r.digest)
      .sort()
  assert.deepEqual(ordered(downloaded), ordered(rows))
  const restored = downloaded.find((r) => r.title === 'Case 1')
  assert.equal((await send('related', { id: restored.id })).items[0].title, 'Case 2')
  assert.equal((await send('search.status', { project: imported.project })).notes, Math.floor(n / 2))
  t.diagnostic(
    JSON.stringify({
      size,
      rows: downloaded.length,
      pages: pack.pages.length,
      sources: n,
      bytes: Buffer.byteLength(stable(pack)),
      stageMs: Math.round(staged - started),
      commitMs: Math.round(ready - staged),
      readbackMs: Math.round(performance.now() - ready),
    }),
  )
})
