// Public wire examples for local checks. Private text must never reach the comparison result.
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
export const org = 'org_acme'
export const project = 'prj_portfolio'
export const team = 'acme'
export const token = 'synthetic.team.token.only'
export const privateText = 'private-title-unique-do-not-copy'
export const target = 'urn:admetos:operate:task:closing'
export const other = 'urn:admetos:symbolic:release_run:build44'
export const orbit = '42f552e0-cc0d-4693-a48f-7ace889042ef'
const sweep = 'sw_' + '1'.repeat(40)
export const cases = [
  [
    'operate.task',
    'get_task',
    'closing',
    { taskId: 'closing' },
    { result: { taskId: 'closing', status: { category: 'complete' }, requiresApproval: false } },
    { category: 'complete', requiresApproval: false },
  ],
  [
    'pipes.run',
    'get_run',
    'r1',
    { runId: 'r1' },
    { id: 'r1', status: 'completed', rev: 2 },
    { status: 'completed', revision: 2 },
  ],
  [
    'orbit.task',
    'research_read',
    orbit,
    { id: orbit, view: 'task', index: true },
    { task: { id: orbit, state: 'completed', revision: 3 } },
    { state: 'completed', revision: 3 },
  ],
  [
    'glove.demo_flow',
    'get_demo_flow_summary',
    'd1',
    { flowId: 'd1' },
    { flowId: 'd1', status: 'active', ctaAvailable: true },
    { ctaAvailable: true },
  ],
  [
    'scalar.company',
    'get_entity',
    'e1',
    { id: 'e1', summary: true },
    { id: 'e1', status: 'ENRICHED' },
    { status: 'ENRICHED' },
  ],
  [
    'stored.memory',
    'memory_get',
    'm1',
    { id: 'm1' },
    { id: 'm1', status: 'current', type: 'semantic' },
    { status: 'current' },
  ],
  [
    'overkill.task',
    'read_record',
    't1',
    { record: 'urn:admetos:overkill:task:t1' },
    { key: 'task:t1', updated: '2026-11-06T00:11:51Z' },
    { updated: '2026-11-06T00:11:51Z' },
  ],
  [
    'cadre.bot',
    'cadre_get_agent',
    'b1',
    { botId: 'b1' },
    { value: { id: 'b1', status: 'idle', spaceId: 's1' } },
    { spaceId: 's1', status: 'idle' },
  ],
  [
    'pipes.sweep',
    'inspect_sweep',
    sweep,
    { id: sweep, view: 'status', limit: 1 },
    {
      id: sweep,
      state: 'finished',
      rev: 24,
      parts: 12,
      done: 12,
      decision: { id: 'sd_' + 'c'.repeat(40) },
      final: { confirmed: true, safe: true, improved: false },
    },
    { state: 'finished', revision: 24, confirmed: true, safe: true },
  ],
]
export const checks = cases.map(([path, , , args, , expect], i) => ({
  key: path === 'pipes.sweep' ? 'sweep' : path.split('.')[0],
  via: 'product',
  urn: 'urn:admetos:' + path.replace('.', ':') + ':' + cases[i][2],
  expect,
}))
export const last = {
  key: 'published',
  via: 'graph',
  urn: target,
  expect: { state: 'done' },
  maxAgeSeconds: 3600,
}
export const related = {
  key: 'release',
  via: 'link',
  urn: target,
  other,
  direction: 'outgoing',
  relation: 'about',
  pages: 2,
}
export const fixtures = Object.fromEntries(
  cases.map(([path, name, , args, data]) => {
    const [app] = path.split('.')
    return [
      app + '_' + name,
      {
        app,
        name,
        args,
        data: { ...data, title: privateText },
        schema: {
          type: 'object',
          properties: Object.fromEntries(Object.entries(args).map(([key, v]) => [key, { type: typeof v }])),
          required: Object.keys(args),
        },
      },
    ]
  }),
)
export const conditional = (name) => 'read:' + 'a'.repeat(64) + ':' + name
export function gateway(config = {}) {
  const log = []
  const stats = { peak: 0, active: 0 }
  const send = async (url, opt) => {
    assert.equal(url, 'https://admetos.si/mcp/acme')
    assert.equal(opt.redirect, 'error')
    assert.equal(opt.credentials, 'omit')
    assert.equal(opt.headers.authorization, 'Bearer ' + (config.token ?? token))
    const { id, method, params } = JSON.parse(opt.body)
    const { name, arguments: args } = params ?? {}
    log.push({ method, name, args })
    const reply = (result) => Response.json({ jsonrpc: '2.0', id, result })
    const ok = (structuredContent) => reply({ structuredContent })
    if (method === 'initialize')
      return reply({
        serverInfo: { name: 'admetos' },
        protocolVersion: params.protocolVersion,
        _meta: { 'com.admetos/workspace': config.workspace ?? { id: org, slug: team } },
      })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list')
      return reply({
        tools: [
          'admetos_search',
          'admetos_describe',
          'admetos_call',
          'admetos_related',
          'admetos_object',
        ].map((name) => ({ name, annotations: { readOnlyHint: name !== 'admetos_call' } })),
      })
    assert.equal(method, 'tools/call')
    if (name === 'admetos_search')
      return ok({ tools: [{ app: args.app, name: args.query, readOnly: !config.write }] })
    if (name === 'admetos_describe') {
      const tool = fixtures[args.name]
      return reply({
        structuredContent: {
          app: tool.app,
          name: args.name,
          annotations: { readOnlyHint: true },
          inputSchema: config.schema ?? tool.schema,
        },
        _meta: { 'com.admetos/read': config.condition ?? conditional(args.name) },
      })
    }
    stats.peak = Math.max(++stats.active, stats.peak)
    try {
      if (config.delay) await pause(config.delay, null, { signal: opt.signal })
      if (name === 'admetos_related')
        return ok({
          urn: args.urn,
          outgoing: config.empty || !args.cursor ? [] : [{ urn: other, rel: 'about', title: privateText }],
          ...(!args.cursor || config.loop ? { next: { outgoing: 'o.v2' } } : {}),
        })
      if (name === 'admetos_object') {
        const [, , app, kind] = args.urn.split(':')
        return ok({
          urn: args.urn,
          app,
          kind,
          card: { is: 'work', title: privateText, state: 'done' },
          updated: new Date().toISOString(),
          ...config.card,
        })
      }
      assert.equal(name, 'admetos_call')
      const key = args.name.slice(70)
      assert.equal(args.name, conditional(key))
      const fixture = fixtures[key]
      assert.deepEqual(args.arguments, fixture.args)
      if (config.error) return reply(config.error)
      const data = config.data ?? fixture.data
      if (fixture.app === 'scalar' || config.text)
        return reply({ content: [{ type: 'text', text: JSON.stringify(data) }] })
      return ok(data)
    } finally {
      stats.active--
    }
  }
  return {
    log,
    stats,
    params: {
      team,
      org,
      project,
      gatewayToken: () => config.token ?? token,
      fetch: send,
      checks: [...checks, last, related],
    },
    config,
  }
}
