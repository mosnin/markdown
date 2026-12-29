import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { catalog, states, groups, pathways, findCapabilities } from '../shared/catalog'
import { mutation } from '../src/engine'
import { sections } from '../ui/types'
import { fixture } from './database'
import type { pathDetail } from '../shared/paths'
import { definitions, operationBinding } from '../src/mcp'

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
        mutation(op) ||
          view.includes(op) ||
          [
            'workspace',
            'witness.read',
            'incidents',
            'library.page',
            'voice.status',
            'activation.local',
          ].includes(op),
        op,
      )
  }
  for (let i = 1; i <= 82; i++) assert.ok(names.has(String(i).padStart(2, '0')))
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

test('work paths resolve every capability and skill and pin follow-up reads to one revision', () => {
  const { send, worker } = fixture()
  const page = (input = {}) => send(worker, 'paths', input)
  const first = page()
  assert.equal(first.items.length, 4)
  assert.equal(first.revision, catalog.revision)
  assert.ok(JSON.stringify(first).length < 600)
  const ids = new Set()
  const caps = new Set()
  const skills = new Set()
  let offset = 0
  do {
    const r = page({ offset, revision: first.revision })
    for (const row of r.items) {
      assert.deepEqual(Object.keys(row).sort(), ['id', 'role', 'title'])
      assert.ok(!ids.has(row.id))
      ids.add(row.id)
      const d: ReturnType<typeof pathDetail> = page({ id: row.id, revision: first.revision }).items[0]
      assert.equal(d.title, row.title)
      assert.ok(d.proof && d.interruption && d.stop && d.resume && d.steps.length && d.skills.length)
      assert.ok(!JSON.stringify(d).includes(worker.actor))
      assert.ok(JSON.stringify(d).length < 2700)
      const link = new URL(d.link)
      assert.equal(link.origin, catalog.home)
      assert.equal(link.searchParams.get('root'), row.id)
      for (const rec of d.capabilities) {
        const cap = send(worker, 'catalog', { id: rec.id }).items[0]
        assert.equal(cap.state, rec.state)
        caps.add(cap.id)
        assert.ok(page({ id: row.id, capability: cap.id }).items.length)
      }
      for (const skill of d.skills) {
        assert.ok(existsSync('../../skills/' + skill + '/SKILL.md'))
        skills.add(skill)
      }
    }
    offset = r.next
  } while (offset)
  assert.equal(ids.size, first.total)
  assert.ok(ids.size >= 45)
  assert.equal(caps.size, catalog.records.length)
  assert.equal(skills.size, 29)
  for (const q of skills) {
    const id = page({ q, limit: 1 }).items[0].id
    assert.ok(page({ id }).items[0].skills.includes(q), String(q))
  }
  for (const q of ['attached', 'reportMany', 'reports_unavailable', 'separate read'])
    assert.equal(page({ q, limit: 1 }).items[0].id, 'submitchecked')
  for (const q of [
    'check-deliveries',
    'selected deliverables',
    'shared prerequisites',
    'recheck-deliveries',
  ])
    assert.equal(page({ q, limit: 1 }).items[0].id, 'deliveries')
  assert.equal(page({ id: 'deliveries' }).items[0].skills[0], 'poggle-deliveries')
  assert.equal(page({ id: 'submitchecked' }).items[0].skills[0], 'poggle-submissions')
  for (const q of ['check-manifest', 'operator registration', 'public declaration', 'service client'])
    assert.equal(page({ q, limit: 1 }).items[0].id, 'registration')
  assert.equal(page({ id: 'registration' }).items[0].skills[0], 'poggle-registration')
  for (const q of ['fleet-coverage', 'check-fleet', 'specialists', 'skills outage'])
    assert.equal(page({ q, limit: 1 }).items[0].id, 'mixfleet')
  assert.equal(page({ id: 'mixfleet' }).items[0].skills[0], 'poggle-fleet-mix')
  assert.equal(page({ q: 'inspect-sources', limit: 1 }).items[0].id, 'reviewplan')
  assert.equal(page({ id: 'reviewplan' }).items[0].skills[0], 'poggle-source-review')
  for (const q of ['workspace health', 'poggle health', 'admetos dashboard'])
    assert.equal(page({ q, limit: 1 }).items[0].id, 'workspacehealth')
  assert.equal(page({ id: 'workspacehealth' }).items[0].skills[0], 'poggle-collection')
  assert.equal(page({ q: 'telemetry receipts', limit: 1 }).items[0].id, 'reconcile')
  assert.equal(page({ id: 'reconcile' }).items[0].skills[0], 'poggle-collection')
  assert.equal(page({ q: 'runner verification', limit: 1 }).items[0].id, 'confirmrunner')
  assert.equal(page({ id: 'confirmrunner' }).items[0].skills[0], 'poggle-connection')
  assert.equal(page({ q: 'hosted reader quotations', limit: 1 }).items[0].id, 'selectevidence')
  assert.equal(page({ id: 'selectevidence' }).items[0].skills[0], 'poggle-reader')
  assert.equal(page({ q: 'review capacity', limit: 1 }).items[0].id, 'capacity')
  assert.equal(page({ id: 'capacity' }).items[0].skills[0], 'poggle-capacity')
  assert.equal(page({ q: 'weighted rubric', limit: 1 }).items[0].id, 'score')
  assert.equal(page({ id: 'score' }).items[0].skills[0], 'poggle-evidence')
  assert.equal(page({ q: 'Verify dependency' }).items[0].id, 'trace')
  assert.equal(
    page({ q: 'result.page', group: 'assurance' }).items.some((r: { id: string }) => r.id === 'capture'),
    true,
  )
  assert.equal(page({ q: 'FLEET', limit: 1 }).items[0].id, 'fleet')
  assert.equal(page({ q: 'poggle-gateway', id: 'gateway' }).items.length, 1)
  assert.equal(page({ id: 'unrecognized' }).total, 0)
  assert.equal(page({ group: 'access', id: 'fleet' }).total, 0)
  assert.throws(() => page({ revision: first.revision + 1 }), { code: 'map_changed' })
  for (const bad of [
    { offset: -1 },
    { q: 'y'.repeat(97) },
    { limit: 13 },
    { capability: '1' },
    { org: 'other' },
  ])
    assert.throws(() => page(bad))
})

test('the command directory describes direct project bindings without offering a workspace action', () => {
  const { send, worker, owner } = fixture()
  assert.throws(() => send(worker, 'catalog', { bindings: true }), { code: 'invalid_input' })
  assert.throws(() => send(worker, 'catalog', { id: '01', revision: catalog.revision + 2 }), {
    code: 'map_changed',
  })
  const toolNames = new Set<string>()
  const views = definitions.find((d) => d.name === 'view')!.inputSchema.properties.view.enum as string[]
  for (const r of catalog.records) {
    const answer = send(worker, 'catalog', { id: r.id, revision: catalog.revision, bindings: true })
    assert.equal(answer.bindings.length, r.commands?.length ?? 0)
    const member = send(owner, 'catalog', { id: r.id, bindings: true })
    for (const [i, op] of (r.commands ?? []).entries()) {
      assert.deepEqual(answer.bindings[i], operationBinding(op, worker.permissions))
      assert.equal(member.bindings[i].missing, undefined)
      const resource = answer.bindings[i]
      const def = definitions.find((d) => d.name === resource.tool)
      if (!def) {
        assert.equal(resource.tool, null)
        assert.ok(!views.includes(op) && !definitions.some((d) => d.op === op))
        continue
      }
      toolNames.add(def.name)
      assert.ok(resource.tool)
      assert.equal(resource.required[0], def.permission)
      if (def.name === 'view') assert.ok(views.includes(op))
      else if (op === 'workflow.start') assert.equal(def.name, 'plan')
      else assert.equal(def.op, op)
    }
  }
  assert.deepEqual(
    [...toolNames].sort(),
    definitions
      .map((x) => x.name)
      .filter((x) => x !== 'guide')
      .sort(),
  )
  assert.deepEqual(operationBinding('tool.call', ['read']), {
    op: 'tool.call',
    tool: 'tool_call',
    required: ['invoke', 'work'],
    missing: ['invoke', 'work'],
  })
  assert.equal(operationBinding('project.create').tool, null)
  assert.equal(operationBinding('work.revise').tool, null)
  assert.equal(operationBinding('work.review').tool, null)
  assert.equal(operationBinding('policy.save').tool, null)
  const capacity = operationBinding('workflow.capacity')
  assert.equal(capacity.tool, 'view')
  assert.equal(capacity.standalone, true)
  const history = operationBinding('result.page')
  assert.ok(history.tool)
  assert.equal(history.standalone, true)
  for (const [query, target] of [
    ['accounts', 'enroll'],
    ['voice', 'dictate'],
    ['sound', 'govern'],
    ['permissions', 'enroll'],
    ['alerts', 'triage'],
    ['offline', 'revisit'],
    ['project.create', 'delegate'],
    ['work.revise', 'delegate'],
    ['verify', 'grade'],
    ['Verify a dependency', 'trace'],
  ]) {
    assert.equal(send(worker, 'paths', { q: query, limit: 1 }).items[0]?.id, target, query)
  }
})

test('partial path and single-operation answers retain their revision and only the requested fields', () => {
  const { send, owner, worker } = fixture()
  const revision = catalog.revision
  const id = 'trace'
  const [{ role, goal, trigger, proof, interruption, stop, resume, skills, capabilities }] = send(
    worker,
    'paths',
    { id },
  ).items
  for (const [part, expected] of Object.entries({
    decision: { id, role, proof, stop },
    recovery: { id, interruption, stop, resume },
    start: { id, role, goal, trigger, skills, capability: capabilities[0].id },
  })) {
    assert.deepEqual(send(worker, 'paths', { id, part, revision }), {
      revision,
      total: 1,
      items: [expected],
      next: null,
    })
    assert.deepEqual(send(worker, 'paths', { id: 'unknown', part, revision }).items, [])
    assert.throws(() => send(worker, 'paths', { id, part, revision: revision + 1 }), {
      code: 'map_changed',
    })
  }
  for (const args of [
    { id, part: 'all' },
    { part: 'start' },
    { id, part: 'start', limit: 1 },
    { id, part: 'decision', q: 'trace' },
  ])
    assert.throws(() => send(worker, 'paths', args), { code: 'invalid_input' })
  for (const operation of new Set(catalog.records.flatMap((c) => c.commands ?? []))) {
    const args = { operation, revision }
    const binding = operationBinding(operation, worker.permissions)
    const capabilities = catalog.records.filter((c) => c.commands?.includes(operation)).map((c) => c.id)
    assert.deepEqual(send(worker, 'catalog', args), { revision, binding, capabilities })
    assert.deepEqual(send(owner, 'catalog', args).binding, operationBinding(operation))
  }
  assert.deepEqual(send(worker, 'catalog', { operation: 'other' }), {
    revision,
    binding: null,
    capabilities: [],
  })
  const operation = 'work.claim'
  for (const args of [
    { operation, bindings: false },
    { operation, id: '33' },
    { operation, limit: 1 },
    { operation: 'Work.claim' },
    { operation: 'work..plan' },
  ])
    assert.throws(() => send(worker, 'catalog', args), { code: 'invalid_input' })
  assert.throws(() => send(worker, 'catalog', { operation, revision: revision + 1 }), {
    code: 'map_changed',
  })
})
