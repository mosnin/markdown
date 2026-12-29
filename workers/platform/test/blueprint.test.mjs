import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { blueprint } from '../scripts/blueprint.mjs'
import {
  buildIndex,
  filtered,
  groupsFor,
  locator,
  safePosition,
  sourceLink,
  views,
} from '../ui/map-model.ts'
import { findPaths } from '../shared/paths.ts'
import { runtime } from './runtime.mjs'

test('pinned product inventory resolves all work paths, skills, components, supporting facts and operations', async () => {
  const d = await blueprint()
  const rows = buildIndex(d)
  const paths = findPaths({})
  for (const skill of Object.keys(d.skills)) {
    for (const q of [skill, '  ' + skill.toUpperCase() + '  ']) {
      const top = findPaths({ q })[0]
      assert.ok(top?.skills.includes(skill), q)
      if (paths.some((p) => p.skills[0] === skill)) assert.equal(top.skills[0], skill)
      assert.equal(filtered(rows.paths, q)[0]?.key, top.id, q)
    }
  }
  assert.equal(filtered(rows.paths, 'poggle health')[0]?.key, 'workspacehealth')
  for (const { id, ...p } of d.paths) {
    const source = paths.find((r) => r.id === id)
    assert.deepEqual(
      source.steps,
      p.steps.map((k) => d.nodes[k].name),
    )
    for (const field of [
      'title',
      'group',
      'role',
      'goal',
      'proof',
      'stop',
      'resume',
      'capabilities',
      'skills',
    ])
      assert.deepEqual(source[field], p[field])
    for (const t of p.transfers)
      assert.ok(d.nodes[t.step] && t.owner && t.carry && t.fallback && t.return_to)
    for (const s of p.skills) assert.ok(d.skills[s])
  }
  for (const tab of views) {
    const items = rows[tab]
    assert.equal(new Set(items.map((x) => x.key)).size, items.length)
    assert.equal(groupsFor(items).flatMap(([, group]) => group).length, items.length)
    for (const item of items) {
      assert.ok(item.group && item.title)
      assert.ok(filtered(items, item.title).includes(item))
      const pos = { tab, root: item.key }
      assert.deepEqual(safePosition(Object.fromEntries(new URLSearchParams(locator(pos)))), pos)
    }
  }
  for (const [k, section] of Object.entries(d.sections)) {
    for (const flow of section.flows)
      assert.ok(
        d.paths.find((p) => p.id === flow),
        k,
      )
  }
  for (const [k, n] of Object.entries(d.nodes))
    assert.ok(
      d.paths.some((p) => p.steps.includes(k)),
      n.name,
    )
  assert.equal(rows.operations.length, d.attempts.operation)
  assert.equal(rows.components.length, d.attempts.node)
  assert.equal(rows.paths.length, d.attempts.flow)
  assert.equal(rows.evidence.length, Object.keys(d.facts).length)
  for (const [k, o] of Object.entries(d.operations)) {
    if (o.revision === d.source) {
      assert.ok(existsSync('../../' + o.reference), k)
      assert.ok(sourceLink(o.revision, o.reference), k)
    }
  }
  assert.equal(sourceLink(d.source, '../outside'), undefined)
  assert.deepEqual(safePosition({ tab: 'invalid', root: 'file:///' }), { tab: 'paths', root: '' })
})
const root = 'generated/site/'
test(
  'the shipped offline HTML pins its CSS and JS and carries the same data as the public JSON',
  { skip: !existsSync(root + 'poggle-blueprint.bin') },
  async (t) => {
    const expected = await blueprint()
    const body = await readFile(root + 'poggle-blueprint.bin', 'utf8')
    const json = await readFile(root + 'poggle-blueprint.json', 'utf8')
    const embedded = body.match(/<script type="application\/json" id="inventory">([^]*?)<\/script>/)[1]
    assert.deepEqual(JSON.parse(embedded), expected)
    assert.deepEqual(JSON.parse(json), expected)
    for (const tag of ['style', 'script']) {
      const start = body.indexOf('<' + tag + '>') + tag.length + 2
      const content = body.slice(start, body.indexOf('</' + tag + '>', start))
      assert.ok(
        body.includes(tag + "-src 'sha256-" + createHash('sha256').update(content).digest('base64') + "'"),
      )
    }
    assert.ok(body.includes("default-src 'none'"))
    assert.ok(!body.includes('unsafe-inline'))
    assert.ok(Buffer.byteLength(body) < 1024 * 1024)
    const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
    t.after(() => m.dispose())
    for (const [path, content] of [
      ['poggle.html', body],
      ['blueprint.json', json],
    ]) {
      const url = 'https://poggle.admetos.si/product-map/' + path
      const r = await m.dispatchFetch(url)
      assert.equal(r.status, 200)
      assert.match(r.headers.get('cache-control'), /no-store/)
      if (path === 'poggle.html')
        assert.equal(r.headers.get('content-disposition'), 'attachment; filename="Poggle-product-map.html"')
      assert.equal((await r.text()) === content, true)
      assert.equal((await (await m.dispatchFetch(url, { method: 'HEAD' })).arrayBuffer()).byteLength, 0)
    }
  },
)
