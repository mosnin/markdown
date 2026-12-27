import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { catalog, states, groups, pathways, findCapabilities } from '../shared/catalog'
import { mutation } from '../src/engine'
import { sections } from '../ui/types'
import { fixture } from './database'
import { definitions } from '../src/mcp'

test('catalog ties capabilities to source, current routes and real commands', () => {
  const names = new Set<string>()
  const view = (definitions.find((t) => t.name === 'view')?.inputSchema.properties as any).view
    .enum as string[]
  for (const r of catalog.records) {
    assert.match(r.id, /^[0-9]{2}$/)
    assert.ok(!names.has(r.id))
    names.add(r.id)
    assert.ok(groups[r.group] && pathways[r.state] && states[r.state], r.id)
    assert.match(r.source, /^[a-zA-Z0-9_/.-]+$/)
    assert.ok(!r.source.includes('..') && existsSync('../../' + r.source), r.source)
    if (r.route) assert.ok(Object.hasOwn(sections, r.route.split('/')[0]!), r.route)
    assert.equal(!r.route, r.state === 'source', r.id)
    for (const op of r.commands ?? [])
      assert.ok(
        mutation(op) || view.includes(op) || ['workspace', 'witness.read', 'incidents'].includes(op),
        op,
      )
  }
  for (let i = 1; i <= 68; i++) assert.ok(names.has(String(i).padStart(2, '0')))
  assert.equal(
    findCapabilities({ q: 'service access' }).some((r) => r.id === '67'),
    true,
  )
  assert.equal(findCapabilities({ q: 'result.page' })[0]?.id, '68')
  assert.equal(findCapabilities({ q: 'WITNESS.read' })[0]?.id, '51')
})
test('catalog lookup stays compact and does not imply grants', () => {
  const { send, worker } = fixture()
  const initial = send(worker, 'catalog')
  assert.equal(initial.items.length, 5)
  assert.equal(initial.next, 5)
  assert.ok(JSON.stringify(initial).length < 700)
  assert.ok(!JSON.stringify(initial).includes(worker.actor))
  const found = send(worker, 'catalog', { q: 'witness.read' })
  assert.equal(found.items[0].title, 'Reproduce a result')
  const detail = send(worker, 'catalog', { id: '53' }).items[0]
  assert.equal(detail.state, 'approval')
  assert.throws(() => send(worker, 'catalog', { limit: 100 }))
})
