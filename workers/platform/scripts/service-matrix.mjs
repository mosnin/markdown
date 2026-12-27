// Local display logic only. Never contacts an issuer, reads a grant, or changes a workspace.
// The oracle describes each route as a conjunction. Generate all assignments
// of the independent inputs, including inconsistent provider observations.
import { strict as assert } from 'node:assert'
import { manifest } from '../src/mcp.ts'
import { requirements, routes } from '../ui/activation-model.ts'
const names = manifest.mcp.tools.map((t) => t.name)
assert.ok(names.length > 1 && names.length <= 20, 'review the tool enumeration cost')
const all = Object.keys(routes)
const runner = ['active', 'allow', 'running']
const team = [...runner, 'registered', 'installed', 'context', 'consent', 'policy', 'discovery']
const service = ['registered', 'installed', 'identity']
const requires = {
  direct: [...runner, 'token'],
  agent: [...team, 'govern', 'principal'],
  user: [...team, 'self'],
  graph: [...service, 'read', 'readTest'],
  publish: [...service, 'publish', 'writeTest'],
}
const inputs = [...new Set(Object.values(requires).flat())]
const masks = Object.fromEntries(
  all.map((name) => [name, requires[name].reduce((bits, k) => bits | (1 << inputs.indexOf(k)), 0)]),
)
assert.ok(inputs.length < 21)
const total = 1 << inputs.length
const expected = Object.fromEntries(all.map((p) => [p, 0]))
let tested = 0,
  eligible = 0,
  pins = 0
function fixture(bits) {
  const state = Object.fromEntries(inputs.map((name, i) => [name, !!(bits & (1 << i))]))
  return {
    version: 1,
    at: 0,
    local: {
      allowAgents: state.allow,
      project: state.active ? 'active' : 'archived',
      paused: !state.running,
    },
    counts: {
      direct: Number(state.token),
      user: Number(state.self),
      agent: Number(state.principal),
      witness: 100,
    },
    registration: state.registered ? 'current' : 'missing',
    installation: state.installed ? 'active' : 'inactive',
    scopes: { read: true, write: state.context, graph: state.read, publish: state.publish },
    consent: { read: true, write: state.consent, listed: true, endpoint: true },
    services: {
      credentials: state.identity ? 'configured' : 'mismatch',
      read: state.readTest ? 'confirmed' : 'unchecked',
      publish: state.writeTest ? 'confirmed' : 'denied',
    },
    govern: state.govern,
    discovery: state.discovery ? 'confirmed' : 'unpublished',
    tools: {
      valid: true,
      expected: names,
      aligned: state.policy ? names : names.slice(1),
      changes: 0,
      pending: 0,
    },
  }
}
for (let bits = 0; bits < total; bits++) {
  const status = fixture(bits)
  for (const path of all) {
    const correct = (bits & masks[path]) === masks[path]
    const { passed, unmet, rows, testable } = requirements(status, path)
    if (correct !== (passed === rows.length) || correct === !!unmet)
      throw Error('Unexpected readiness for ' + path + ' at ' + bits)
    if (path === 'graph' || path === 'publish') {
      const mask = masks[path] & ~(1 << inputs.indexOf(path === 'graph' ? 'readTest' : 'writeTest'))
      if (((bits & mask) === mask) !== testable)
        throw Error('Unexpected test button for ' + path + ' at ' + bits)
    }
    expected[path] += Number(correct)
    tested++
  }
}
for (const path of all) assert.equal(expected[path], total / 2 ** requires[path].length)
const ready = fixture(total - 1)
function pinned(aligned, ok, other = {}) {
  const status = { ...ready, tools: { ...ready.tools, aligned, ...other } }
  for (const path of ['agent', 'user']) {
    const result = requirements(status, path)
    assert.equal(!result.unmet, ok)
    if (!ok) assert.equal(result.unmet.name, 'MCP tool policies')
    eligible += Number(ok)
    pins++
  }
}
for (let mask = 0; mask < 2 ** names.length; mask++) {
  const aligned = names.filter((_, i) => mask & (1 << i))
  pinned(aligned.reverse(), aligned.length === names.length)
}
for (const name of names) {
  const copy = names.filter((n) => n !== name)
  pinned([...copy, copy[0]], false)
  pinned([...copy, 'unknown'], false)
}
for (const state of [{ changes: 1 }, { pending: 1 }, { valid: false }]) pinned(names, false, state)
console.log(
  JSON.stringify(
    {
      independentInputs: inputs.length,
      observations: total,
      decisions: tested,
      satisfied: expected,
      tools: names.length,
      toolComparisons: pins,
      completeToolSets: eligible,
      differences: 0,
      serviceCalls: 0,
      modelTokens: 0,
    },
    null,
    2,
  ),
)
