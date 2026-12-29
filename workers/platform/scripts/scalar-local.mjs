// Run through scalar-local.sh, which creates and removes its own database.
// Real gateway and Scalar ORM methods. Fixtures replace identity, the MCP
// transport around Scalar and project approval. No deployed user participates.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import { sourcePlanDigest, inspectSources, checkedSources } from '../sdk/products.mjs'
const { SCALAR_LOCAL_FIXTURE, POSTGRES_PRISMA_URL, SCALAR_SOURCE, ADMETOS_PLATFORM } = process.env
if (
  SCALAR_LOCAL_FIXTURE !== '1' ||
  !/^postgresql:\/\/scalar@socket\.invalid:55491\/scalar_test\?host=\/tmp\/poggle-scalar\.[a-zA-Z0-9]{8}$/.test(
    POSTGRES_PRISMA_URL,
  ) ||
  !SCALAR_SOURCE ||
  !ADMETOS_PLATFORM
)
  throw Error('Run through scalar-local.sh with a private fixture.')
const { prisma } = await import(resolve(SCALAR_SOURCE, 'src/lib/prisma.ts'))
const { getEntity, getEntitySummary } = await import(resolve(SCALAR_SOURCE, 'src/lib/crm-operations.ts'))
const file = resolve('generated/contracts/scalar-gateway.cjs')
await build({
  stdin: {
    resolveDir: resolve(ADMETOS_PLATFORM, 'apps/mcp/src'),
    contents: "export {createGateway} from './gateway.ts';export {memoryPolicy} from './policy.ts'",
  },
  outfile: file,
  platform: 'node',
  target: 'node24',
  bundle: true,
  format: 'cjs',
  logLevel: 'warning',
})
const { createGateway, memoryPolicy } = createRequire(import.meta.url)(file)
const current = JSON.parse(await readFile('generated/contracts/product-tools.json', 'utf8'))[
  'scalar.company'
]
assert.equal(current.inputSchema.properties.summary.type, 'boolean')
const old = structuredClone(current)
delete old.inputSchema.properties.summary
const shape = ['id', 'status', 'updatedAt']
const team = 'acme',
  org = 'org_scalar_local',
  project = 'prj_checks'
const actor = randomUUID(),
  other = randomUUID()
const checks = []
const privateText = 'Fixture data for another application'
const stats = {
  companies: 0,
  contacts: 0,
  fullBytes: 0,
  summaryBytes: 0,
  comparisons: 0,
  recordCalls: 0,
  rpc: 0,
}
const size = (value) => Buffer.byteLength(JSON.stringify(value))
const replyData = (id, result) => Response.json({ jsonrpc: '2.0', id, result })
function gateway(definition) {
  const now = () => Date.now()
  const gw = createGateway({
    origin: 'https://admetos.si/mcp',
    issuer: 'https://admetos.si',
    now,
    log: () => {},
    policy: memoryPolicy({ now }),
    verify: async () => ({
      kind: 'agent',
      sub: 'agent:agt_fixture',
      org: { id: org, slug: team, name: 'Synthetic', role: 'agent' },
      scope: 'org:read context:read',
    }),
    accounts: {
      catalog: async () => [
        {
          id: 'scalar',
          name: 'Scalar',
          mcp: 'https://scalar.example.com/mcp',
          scopes: ['context:read'],
          tools: [{ name: 'get_entity', effect: 'read', output: 'untrusted' }],
        },
      ],
      exchange: async () => ({
        access_token: 'synthetic.fixture.noauthorizations',
        scope: 'context:read',
        expires_in: 60,
      }),
    },
    resolve: async () => ['93.184.216.34'],
    fetch: async (url, init) => {
      const req = new Request(url, init)
      assert.equal(req.url, 'https://scalar.example.com/mcp')
      const { id, method, params } = await req.json()
      if (method === 'initialize')
        return replyData(id, {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'scalar', version: 'fixture' },
        })
      if (method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (method === 'tools/list') return replyData(id, { tools: [definition] })
      assert.equal(method, 'tools/call')
      stats.recordCalls++
      assert.equal(params.name, 'get_entity')
      assert.deepEqual(Object.keys(params.arguments).sort(), ['id', 'summary'])
      assert.equal(params.arguments.summary, true)
      const value = await getEntitySummary(actor, params.arguments.id)
      assert.deepEqual(Object.keys(value).sort(), shape)
      stats.summaryBytes += size(value)
      return replyData(id, { content: [{ type: 'text', text: JSON.stringify(value) }] })
    },
  })
  return async (url, init) => {
    stats.rpc++
    return gw.fetch(new Request(url, init))
  }
}
try {
  assert.equal(await prisma.user.count(), 0)
  await prisma.user.createMany({
    data: [actor, other].map((id) => ({ id, clerkId: 'fixture-' + id, email: id + '@example.test' })),
  })
  for (let i = 0; i < 48; i++) {
    const count = [0, 1, 10, 100][i % 4]
    const id = randomUUID(),
      status = ['NEW', 'ENRICHED', 'ARCHIVED'][i % 3]
    await prisma.entity.create({
      data: {
        id,
        userId: actor,
        name: 'Fixture ' + i,
        domain: 'company' + i + '.test',
        status,
        notes: privateText,
        enrichment: { details: privateText.repeat(20) },
      },
    })
    if (count)
      await prisma.contact.createMany({
        data: Array.from({ length: count }, (_, j) => ({
          id: randomUUID(),
          userId: actor,
          entityId: id,
          name: 'Sample ' + j,
          email: 'user' + j + '@company' + i + '.test',
          notes: privateText,
        })),
      })
    const full = await getEntity(actor, id)
    assert.equal(full.contacts.length, count)
    await assert.rejects(getEntitySummary(other, id), (e) => e.status === 404)
    stats.fullBytes += size(full)
    stats.companies++
    stats.contacts += count
    for (const [k, v] of Object.entries({ status: full.status, updatedAt: full.updatedAt.toISOString() }))
      checks.push({
        key: k.toLowerCase() + i,
        via: 'product',
        urn: 'urn:admetos:scalar:company:' + id,
        expect: { [k]: v },
      })
  }
  const client = {
    org,
    team,
    project,
    transport: 'admetos',
    doctor: async () => ({ active: true, pinned: true }),
  }
  const profile = { type: 'poggle.sources.v1', org, team, project, checks }
  const sourcePin = await sourcePlanDigest(profile)
  const options = { gatewayToken: 'fixture.nonproduction.team.reader', sourcePin }
  const stopped = await checkedSources(client, profile, { ...options, fetch: gateway(old) })
  assert.equal(stopped.checked, false)
  assert.equal(stopped.review.tools[0].status, 'read_contract')
  assert.equal(stats.recordCalls, 0)
  const cfg = { ...options, fetch: gateway(current) }
  const supported = await inspectSources(client, profile, cfg)
  assert.equal(supported.supported, true)
  assert.equal(supported.maxReads, stats.companies)
  assert.equal(stats.recordCalls, 0)
  const verdict = await checkedSources(client, profile, cfg)
  assert.equal(verdict.matched, true, JSON.stringify(verdict.reasons))
  stats.comparisons = verdict.match
  assert.equal(stats.comparisons, stats.companies * 2)
  assert.equal(stats.recordCalls, stats.companies)
  assert.ok(!JSON.stringify([supported, verdict]).includes(privateText))
  assert.ok(stats.summaryBytes < stats.fullBytes)
  console.log(JSON.stringify({ synthetic: true, oldContract: 'held', current: 'match', ...stats }))
} finally {
  await prisma.$disconnect()
}
