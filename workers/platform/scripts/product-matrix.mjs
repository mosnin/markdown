// Local only. Actual Admetos gateway, default rate policy, in-memory Govern,
// synthetic directory, data and time windows. Never contacts a remote app.
import { strict as assert } from 'node:assert'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { AdmetosSources, sourceSummary } from '../generated/site/skills/poggle/scripts/poggle.mjs'
const root = resolve(process.env.ADMETOS_PLATFORM ?? '../../../Admetos/platform')
const file = resolve('generated/contracts/product-gateway.cjs')
await build({
  stdin: {
    resolveDir: resolve(root, 'apps/mcp/src'),
    contents:
      "export {createGateway} from './gateway.ts';export {memoryPolicy} from './policy.ts';export {DEFAULT_GATEWAY_LIMITS as caps} from './limits.ts'",
  },
  outfile: file,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  logLevel: 'warning',
})
const { createGateway, memoryPolicy, caps } = (await import(pathToFileURL(file))).default
const listings = JSON.parse(await readFile('generated/contracts/product-tools.json', 'utf8'))
const rounds = Number(process.argv[2] ?? 1)
const width = Number(process.argv[3] ?? 32)
const hosts = Number(process.argv[4] ?? 1)
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 128)
assert.ok(Number.isInteger(width) && width >= 2 && width <= 64)
assert.ok(Number.isInteger(hosts) && hosts >= 1 && hosts <= 5)
let clock = Date.now()
const now = () => clock
const origin = 'https://admetos.si/mcp',
  team = 'acme',
  org = 'org_acme0001'
const stats = { rpc: 0, rateLimits: 0, exchanges: 0, catalogs: 0, listings: 0, data: 0, graph: 0, bytes: 0 }
const policy = memoryPolicy({ now })
const hidden = 'Raw private notes stay inside the trusted host. '.repeat(75)
let sample
const gateway = createGateway({
  origin,
  issuer: 'https://admetos.si',
  now,
  log: () => {},
  policy,
  verify: async (token) => ({
    kind: 'agent',
    sub: 'agent:agt_matrix_0' + Number(token.slice(-1)),
    org: { id: org, slug: team, name: 'Test', role: 'agent' },
    scope: 'org:read context:read events:read',
  }),
  accounts: {
    catalog: async () => {
      stats.catalogs++
      return [
        {
          id: 'operate',
          name: 'Operate',
          mcp: 'https://operate.example.com/mcp',
          scopes: ['context:read'],
          tools: [{ name: 'get_task', effect: 'read', output: 'untrusted' }],
        },
      ]
    },
    exchange: async () => {
      stats.exchanges++
      return { access_token: 'synthetic.exchange.material', scope: 'context:read', expires_in: 60 }
    },
    graphToken: async () => ({ access_token: 'synthetic.graph.only' }),
  },
  graph: {
    object: async (_, urn) => {
      stats.graph++
      const n = Number(urn.split('row')[1])
      return {
        urn,
        app: 'operate',
        kind: 'task',
        card: { title: 'Untrusted title', state: n % 13 === 0 ? 'active' : 'done', is: 'work' },
        time: new Date(Date.now() - (n % 11 === 0 ? 600000 : 2000)).toISOString(),
      }
    },
    links: async () => ({}),
  },
  resolve: async () => ['93.184.216.34'],
  fetch: async (input, init) => {
    const req = new Request(input, init)
    assert.equal(req.url, 'https://operate.example.com/mcp')
    const { method, id, params } = await req.json()
    const reply = (result) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize')
      return reply({
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'operate', version: '1' },
      })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') {
      stats.listings++
      return reply({ tools: [listings['operate.task']] })
    }
    assert.equal(method, 'tools/call')
    assert.equal(params.name, 'get_task')
    const taskId = params.arguments.taskId
    const n = Number(taskId.slice(3))
    assert.ok(n > 0)
    stats.data++
    const data = {
      result: {
        taskId: n % 19 === 0 ? 'wrong' : taskId,
        status: { category: n % 7 === 0 ? 'in_progress' : 'complete' },
        requiresApproval: n % 9 === 0,
        comments: hidden,
      },
    }
    sample = data
    return reply({
      content: [{ type: 'text', text: JSON.stringify(data.result) }],
      structuredContent: data,
    })
  },
})
const send = async (url, opts) => {
  stats.rpc++
  const response = await gateway.fetch(new Request(url, opts))
  if (response.status === 429) stats.rateLimits++
  return response
}
const counts = { match: 0, different: 0, unknown: 0 },
  reasons = {}
const waves = []
let cooldown = 0
async function run(h, r) {
  const checks = [],
    expected = []
  for (let i = 0; i < width; i++) {
    const n = (r * hosts + h) * width + i + 1
    const urn = 'urn:admetos:operate:task:row' + n
    const add = (key, via, expect, should) => {
      checks.push({ key: key + n, via, urn, expect, ...(via === 'graph' ? { maxAgeSeconds: 300 } : {}) })
      expected.push(should)
    }
    add('record', 'graph', { exists: true }, n % 11 === 0 ? 'unknown' : 'match')
    add(
      'visible',
      'graph',
      { state: 'done' },
      n % 11 === 0 ? 'unknown' : n % 13 === 0 ? 'different' : 'match',
    )
    add(
      'status',
      'product',
      { category: 'complete' },
      n % 19 === 0 ? 'unknown' : n % 7 === 0 ? 'different' : 'match',
    )
    add(
      'approval',
      'product',
      { requiresApproval: false },
      n % 19 === 0 ? 'unknown' : n % 9 === 0 ? 'different' : 'match',
    )
  }
  const s = new AdmetosSources({
    org,
    team,
    project: 'prj_matrix',
    gatewayToken: 'synthetic.connection_' + h,
    checks,
    parallel: 8,
    fetch: send,
  })
  const names = checks.map((c) => c.key)
  assert.deepEqual(s.quote(names), {
    checks: width * 4,
    groups: width * 2,
    maxReads: width * 2,
    definitionCalls: 2,
  })
  const review = await s.inspect(names)
  assert.equal(review.maxReads, width * 2)
  if (!review.supported) {
    assert.ok(review.afterSeconds > 0)
    assert.equal(s.remaining, width * 4)
  }
  const outputs = review.supported
    ? await s.check(names)
    : names.map(() => ({ status: 'unknown', reason: 'rate_limited', afterSeconds: review.afterSeconds }))
  assert.ok(!JSON.stringify(outputs).includes('Raw private notes'))
  stats.bytes += Buffer.byteLength(JSON.stringify(outputs))
  const row = sourceSummary(outputs)
  cooldown = Math.max(cooldown, row.afterSeconds ?? 0)
  for (const status of ['match', 'different', 'unknown']) counts[status] += row[status]
  for (const [reason, n] of Object.entries(row.reasons)) reasons[reason] = (reasons[reason] ?? 0) + n
  for (const [i, v] of outputs.entries()) {
    const reason = v.reason ?? ''
    if (reason !== 'rate_limited') assert.equal(v.status, expected[i], JSON.stringify({ n: i, v }))
  }
}
const start = performance.now()
for (let i = 0; i < rounds; i++) {
  const begin = performance.now()
  await Promise.all(Array.from({ length: hosts }, (_, h) => run(h, i)))
  waves.push(Math.round(performance.now() - begin))
  clock += caps.windowSeconds * 1000 + 100
}
const elapsedMs = Math.round(performance.now() - start)
const summary = {
  checks: width * rounds * hosts * 4,
  ...counts,
  reasons,
  ...(cooldown ? { afterSeconds: cooldown } : {}),
  matched: counts.unknown + counts.different === 0,
}
assert.equal(summary.checks, counts.match + counts.different + counts.unknown)
let tokens = null
try {
  const encode = createRequire(import.meta.url)('gpt-tokenizer/encoding/o200k_base').encode
  tokens = {
    summary: encode(JSON.stringify(summary)).length,
    oneSyntheticRecord: encode(JSON.stringify(sample)).length,
  }
} catch {}
console.log(
  JSON.stringify({
    rounds,
    hosts,
    width,
    elapsedMs,
    p95WindowMs: waves.sort((a, b) => a - b)[Math.ceil(rounds * 0.95) - 1],
    ...summary,
    ...stats,
    policyChecks: policy.requests.length,
    modelCalls: 0,
    tokens,
  }),
)
