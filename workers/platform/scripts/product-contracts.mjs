// Run against checked out engineering sources. The shipped directory contains
// public kind mappings, never an installation, account or network endpoint.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { supportsRequest } from '../sdk/read-contract.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { productReads, operateStates, supportsDirectId } from '../shared/product-reads.ts'
const root = resolve(process.env.PRODUCT_SOURCES ?? '../../../sources')
const platform = resolve(process.env.ADMETOS_PLATFORM ?? '../../../Admetos/platform')
const here = resolve('generated/contracts')
await mkdir(here, { recursive: true })
const { ObjectUrn, ObjectDeclaration } = await import(
  pathToFileURL(resolve(platform, 'packages/contracts/dist/index.js'))
)
const directory = {},
  pins = {},
  listings = {},
  declarations = {}
const json = async (path) => JSON.parse(await readFile(resolve(root, path), 'utf8'))
const source = async (file) => readFile(resolve(root, file), 'utf8')
const pin = (name, dir = resolve(root, name)) => {
  pins[name] = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
}
const bundle = async (name, path) => {
  const outfile = resolve(here, name + '.cjs')
  await build({
    entryPoints: [path],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    outfile,
    alias: { zod: resolve('node_modules/zod') },
    logLevel: 'warning',
  })
  return (await import(pathToFileURL(outfile))).default
}
function remember(app, name, objects, tools) {
  assert.equal(Object.hasOwn(directory, app), false)
  const kinds = {}
  for (const { kind, is } of objects) {
    ObjectUrn.parse('urn:admetos:' + app + ':' + kind + ':sample')
    ObjectDeclaration.parse({ kind, is, url: 'https://example.com/o/{id}' })
    assert.equal(Object.hasOwn(kinds, kind), false)
    kinds[kind] = is
  }
  directory[app] = { name, kinds }
  declarations[app] = tools
}
pin('admetos', platform)
for (const [folder, app, where, surface] of [
  ['operate', 'operate', '', 'tests/mcp-surface/operate.json'],
  ['fabric1', 'pipes', '', 'tests/mcp-surface/pipes.json'],
  ['glove', 'glove', ''],
  ['orbit', 'orbit', ''],
  ['stored', 'stored', 'web/', 'web/test/mcp-surface/stored.json'],
  ['scalar', 'scalar', '', 'tests/mcp-surface/scalar.json'],
  ['symbolic', 'symbolic', 'apps/web/', 'apps/web/tests/mcp-surface/symbolic.json'],
  ['cadre', 'cadre', '', 'apps/api/src/test-support/mcp-surface.json'],
  ['heatray', 'overkill', ''],
]) {
  pin(folder)
  if (app === 'cadre') {
    const { ADMETOS_OBJECTS_APP_ID, CADRE_OBJECT_KINDS } = await bundle(
      'cadre-objects',
      resolve(root, 'cadre/packages/db/src/admetos-objects.ts'),
    )
    assert.equal(ADMETOS_OBJECTS_APP_ID, app)
    assert.match(
      await source('cadre/apps/api/src/admetos-tool-policy.ts'),
      /cadre_get_agent:\s*\{\s*effect:\s*"read"/,
    )
    remember(
      app,
      'Cadre',
      Object.entries(CADRE_OBJECT_KINDS).map(([kind, record]) => ({ kind, ...record })),
      [{ name: 'cadre_get_agent', effect: 'read' }],
    )
  } else if (app === 'overkill') {
    const { ADMETOS_APP_ID, ADMETOS_OBJECTS } = await bundle(
      'heat-ray-objects',
      resolve(root, 'heatray/apps/web/lib/admetos/contract.ts'),
    )
    const { mcpToolDeclarations, recordKey } = await bundle(
      'heat-ray-tools',
      resolve(root, 'heatray/apps/web/lib/admetos/mcp-tools.ts'),
    )
    assert.equal(ADMETOS_APP_ID, app)
    assert.equal(recordKey('urn:admetos:overkill:task:sample'), 'task:sample')
    remember(app, 'Heat Ray', ADMETOS_OBJECTS, mcpToolDeclarations())
    assert.match(await source('heatray/apps/web/convex/admetos_mcp.ts'), /readOnlyHint: true/)
    listings[app] = [
      {
        name: 'read_record',
        annotations: { readOnlyHint: true },
        inputSchema: { type: 'object', properties: { record: { type: 'string' } }, required: ['record'] },
      },
    ]
  } else {
    const manifest = await json(folder + '/' + where + 'public/.well-known/admetos-app.json')
    assert.equal(manifest.id, app)
    remember(app, manifest.name, manifest.objects, manifest.mcp.tools)
  }
  if (surface) {
    const snapshot = await json(folder + '/' + surface)
    listings[app] = snapshot.tools.map((t) => ({ ...t, annotations: snapshot.annotations[t.name] }))
    if (app === 'stored') {
      const { portableName } = await bundle(
        'stored-names',
        resolve(root, 'stored/web/src/lib/mcp/names.ts'),
      )
      listings[app] = listings[app].map((t) => ({ ...t, name: portableName(t.name) }))
    }
  }
}
const { declarations: local } = await bundle('poggle-objects', resolve('src/objects.ts'))
remember('poggle', 'Poggle', local, [])
const { getToolDefinition, toolListEntry } = await bundle(
  'glove-tools',
  resolve(root, 'glove/convex/_lib/mcpRegistry.ts'),
)
listings.glove = [toolListEntry(getToolDefinition('get_demo_flow_summary'))]
const { reads } = await bundle('orbit-input', resolve(root, 'orbit/server/research/contracts.mjs'))
const orbitRequest = { view: 'task', id: '42f552e0-cc0d-4693-a48f-7ace889042ef' }
reads.parse(orbitRequest)
assert.ok(supportsDirectId('orbit', orbitRequest.id))
const { workState } = await bundle('operate-categories', resolve(root, 'operate/convex/_admetosObjects.ts'))
for (const [category, state] of Object.entries(operateStates)) assert.equal(workState(category), state)
const orbitWire = await source('orbit/server/research/mcp.mjs')
assert.match(orbitWire, /readOnlyHint: readOnly/)
assert.match(orbitWire, /index:\s*z\.boolean\(\)/)
listings.orbit = [
  {
    name: 'research_read',
    annotations: { readOnlyHint: true },
    inputSchema: z.toJSONSchema(reads.extend({ index: z.boolean().default(false) }), { io: 'input' }),
  },
]
// Check both the argument and compact response paths. Dropping the
// echoed ID or revision disables safe source checks even if names match.
const { compact } = await bundle('orbit-compact', resolve(root, 'orbit/server/research/compact.mjs'))
const minimal = { id: orbitRequest.id, state: 'completed', revision: 3 }
const projection = compact({ task: { ...minimal, instructions: 'private' } }, false, true)
for (const [k, v] of Object.entries(minimal)) assert.equal(projection.task[k], v)
assert.ok(!Object.hasOwn(projection.task, 'instructions'))
const { mcpResult } = await bundle('glove-wire', resolve(root, 'glove/lib/admetos/mcp-wire.ts'))
const flow = { flowId: 'flow', status: 'active', ctaAvailable: true }
assert.deepEqual(mcpResult('tools/call', { content: flow }).structuredContent, flow)
const people = await source('operate/convex/admetosPeople.ts')
assert.match(people, /statusId:\s*task\.statusId/)
assert.match(people, /statuses:\s*statuses\.map\([\s\S]*?id:\s*s\._id[\s\S]*?category:\s*s\.category/)
const task = await source('operate/convex/agentApi.ts')
assert.match(task, /statusId:\s*status\._id[\s\S]*?category:\s*status\.category/)
assert.match(task, /requiresApproval:\s*task\.requiresApproval/)
const profile = {}
for (const [key, p] of Object.entries(productReads)) {
  const [app, kind] = key.split('.')
  assert.ok(directory[app].kinds[kind], key)
  const tools = declarations[app].filter((t) => t.name === p.tool)
  assert.equal(tools.length, 1, key)
  assert.equal(tools[0].effect, 'read', key)
  assert.ok(!tools[0].credential, key)
  const tool = listings[app].find((t) => t.name === p.tool)
  assert.equal(tool?.annotations?.readOnlyHint, true, key)
  assert.notEqual(tool?.annotations?.destructiveHint, true, key)
  const schema = tool.inputSchema
  const input =
    key === 'pipes.sweep'
      ? 'sw_' + 'a'.repeat(40)
      : key === 'orbit.task'
        ? orbitRequest.id
        : p.form === 'urn'
          ? 'urn:admetos:overkill:task:sample'
          : 'sample'
  const args = { [p.argument]: input, ...p.fixed }
  assert.ok(supportsRequest(schema, args), 'The host must recognize this exact input contract for ' + key)
  if (key === 'scalar.company') {
    assert.equal(args.summary, true)
    assert.match(
      await source('scalar/src/app/api/mcp/[transport]/route.ts'),
      /"get_entity"[\s\S]{0,750}?summary:\s*z\.boolean\(\)\.optional\(\)[\s\S]{0,540}?summary\s*\?\s*getEntitySummary\(userIdFrom\(extra\),\s*id\)/,
    )
    const crm = await source('scalar/src/lib/crm-operations.ts')
    assert.match(
      crm,
      /async function getEntitySummary[\s\S]{0,340}?where:\s*\{\s*id,\s*userId\s*\},\s*select:\s*\{\s*id:\s*true,\s*status:\s*true,\s*updatedAt:\s*true\s*\}/,
    )
  }
  if (key === 'pipes.sweep') {
    assert.equal(schema.properties.id.pattern, '^sw_[0-9a-f]{40}$')
    assert.ok(supportsDirectId(app, input, kind))
    assert.equal(supportsDirectId(app, 'sample', kind), false)
    const service = await source('fabric1/src/domain/studio/sweep/agent.ts')
    assert.match(
      service,
      /view==="status"[\s\S]*?service\.status\(ctx,id\)[\s\S]*?return \{id,release:quote.release,state,rev,parts:quote.parts,[\s\S]*?checking,decision,final\}/,
    )
    assert.match(
      await source('fabric1/src/domain/studio/sweep/types.ts'),
      /confirmed:boolean;safe:boolean;improved:boolean/,
    )
  }
  assert.ok(
    (schema.required ?? []).every((k) => Object.hasOwn(args, k)),
    key,
  )
  for (const [k, v] of Object.entries(args)) {
    const field = schema.properties[k]
    assert.equal(field?.type, Number.isInteger(v) ? 'integer' : typeof v, key + ' ' + k)
    if (field.enum) assert.ok(field.enum.includes(v), key + ' ' + k)
    if (typeof v === 'number')
      assert.ok(v >= (field.minimum ?? -Infinity) && v <= (field.maximum ?? Infinity))
  }
  profile[key] = { name: tool.name, inputSchema: schema, annotations: tool.annotations }
}
const ordered = Object.fromEntries(Object.entries(directory).sort(([a], [b]) => a.localeCompare(b)))
const body =
  '// Generated by scripts/product-contracts.mjs from product declarations.\nexport const directory:Readonly<Record<string,{name:string;kinds:Readonly<Record<string,string>>}>>=' +
  JSON.stringify(ordered, null, 2) +
  '\n'
const file = 'shared/products.ts'
if (process.argv.includes('--write')) await writeFile(file, body)
else assert.equal(await readFile(file, 'utf8'), body, 'Review record types before using --write.')
const report = {
  pins,
  products: Object.keys(ordered).length,
  kinds: Object.values(ordered).reduce((n, row) => n + Object.keys(row.kinds).length, 0),
  profiles: Object.keys(profile),
}
await writeFile(resolve(here, 'product-tools.json'), JSON.stringify(profile))
await writeFile(resolve(here, 'product-audit.json'), JSON.stringify(report, null, 2))
console.log(report)
