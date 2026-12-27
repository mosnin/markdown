// Compare the published kit and the public, offline directory with the same
// release running in local workerd. Token counts describe returned JSON only.
// Optionally install gpt-tokenizer outside this package and set NODE_PATH.
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { http, org, runtime } from '../test/runtime.mjs'
import { Poggle } from '../generated/site/skills/poggle/scripts/poggle.mjs'

const require = createRequire(import.meta.url)
const encode = (() => {
  try {
    require.resolve('gpt-tokenizer/encoding/o200k_base')
  } catch {
    return null
  }
  return require('gpt-tokenizer/encoding/o200k_base').encode
})()
const map = JSON.parse(
  await readFile(new URL('../generated/site/poggle-blueprint.json', import.meta.url), 'utf8'),
)
const { revision, source, paths, skills } = map
const records = Object.values(map.records).sort((a, b) => a.id.localeCompare(b.id))
const operations = Object.values(map.operations).filter((r) => r.binding)
const ids = Object.keys(skills)
const service = await runtime({ artifact: process.env.EDGE_BUNDLE })
const stats = (data) => {
  const sorted = data
    .map((r) => JSON.stringify(r))
    .map((s) => (encode ? encode(s).length : Buffer.byteLength(s)))
    .sort((a, b) => a - b)
  const at = (q) => sorted[Math.ceil(sorted.length * q) - 1]
  return {
    n: data.length,
    mean: Math.round((sorted.reduce((a, b) => a + b, 0) / data.length) * 10) / 10,
    median: at(0.5),
    p95: at(0.95),
    max: sorted.at(-1),
  }
}
try {
  const api = http(service)
  const { id: project } = await api.send('project.create', {
    name: 'Directory',
    goal: 'Compare each procedure with its source.',
  })
  const grant = await api.grant(project, 'Directory reader', ['read'])
  const report = {
    revision,
    source,
    unit: encode ? 'o200k_base response tokens' : 'response bytes',
    transports: {},
  }
  let first
  for (const transport of ['api', 'mcp']) {
    let requests = 0,
      reads = 0
    const client = new Poggle({
      org,
      project,
      actor: grant.grant.actor,
      token: grant.secret,
      transport,
      fetch: (url, options) => {
        requests++
        return service.dispatchFetch(url, { ...options, redirect: 'manual' })
      },
    })
    const query = async (op, inputs) => {
      const answers = []
      for (let i = 0; i < inputs.length; i += 16) {
        const batch = inputs.slice(i, i + 16).map((input) => ({ op, input: { revision, ...input } }))
        answers.push(...(await client.readMany(batch)))
      }
      reads += inputs.length
      assert.equal(answers.length, inputs.length)
      assert.ok(!JSON.stringify(answers).includes(grant.secret))
      for (const a of answers) assert.equal(a.revision, revision)
      return answers
    }
    const search = await query(
      'paths',
      paths.map((p) => ({ q: p.title, limit: 1 })),
    )
    const full = await query(
      'paths',
      paths.map(({ id }) => ({ id })),
    )
    const data = { search, full }
    for (const part of ['start', 'decision', 'recovery'])
      data[part] = await query(
        'paths',
        paths.map(({ id }) => ({ id, part })),
      )
    for (const [i, p] of paths.entries()) {
      const { id, role, trigger, goal, skills, capabilities, proof, interruption, stop, resume } = p
      assert.equal(search[i].items[0].id, id)
      const row = full[i].items[0]
      assert.deepEqual(
        row.capabilities.map((c) => c.id),
        capabilities,
      )
      for (const c of row.capabilities) assert.equal(c.state, map.records[c.id].state)
      for (const [k, v] of Object.entries(p))
        if (!['capabilities', 'transfers'].includes(k))
          assert.deepEqual(row[k], k === 'steps' ? v.map((id) => map.nodes[id].name) : v)
      assert.deepEqual(data.start[i].items, [
        { id, role, trigger, goal, skills, capability: capabilities[0] },
      ])
      assert.deepEqual(data.decision[i].items, [{ id, role, proof, stop }])
      assert.deepEqual(data.recovery[i].items, [{ id, interruption, stop, resume }])
    }
    data.skills = await query(
      'paths',
      ids.map((q) => ({ q, limit: 1 })),
    )
    for (const [i, name] of ids.entries()) {
      const p = paths.find((p) => p.id === data.skills[i].items[0]?.id)
      assert.ok(p?.skills.includes(name), name)
    }
    data.capability = await query(
      'catalog',
      records.map(({ id }) => ({ id, bindings: true })),
    )
    data.related = await query(
      'paths',
      records.map(({ id }) => ({ capability: id, limit: 1 })),
    )
    for (const [i, r] of records.entries()) {
      assert.deepEqual(data.capability[i].items, [r])
      const p = paths.find((p) => p.id === data.related[i].items[0]?.id)
      assert.ok(p?.capabilities.includes(r.id), r.id)
    }
    data.operation = await query(
      'catalog',
      operations.map(({ operation }) => ({ operation })),
    )
    const compare = []
    for (const [i, op] of operations.entries()) {
      const { operation, binding } = op
      const caps = records.filter((r) => r.commands?.includes(operation)).map((r) => r.id)
      assert.ok(caps.length)
      const expected = { ...binding }
      if (binding.tool) expected.missing = binding.required.filter((name) => name !== 'read')
      assert.deepEqual(data.operation[i], { revision, binding: expected, capabilities: caps })
      for (const c of caps) {
        const found = data.capability[records.findIndex((r) => r.id === c)]
        assert.deepEqual(
          found.bindings.find((b) => b.op === operation),
          expected,
        )
      }
      compare.push(data.capability[records.findIndex((r) => r.id === caps[0])])
    }
    if (first) assert.deepEqual(data, first)
    else first = data
    report.transports[transport] = {
      reads,
      requests,
      sizes: Object.fromEntries(
        Object.entries({ ...data, firstCapabilityForOperation: compare }).map(([k, v]) => [k, stats(v)]),
      ),
    }
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  await service.dispose()
}
