// Build both readers from Product Pro's reviewed inputs. No repository access,
// environment fields, private assets or project records go into this snapshot.
import { tsImport } from 'tsx/esm/api'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { deepStrictEqual as equal, ok } from 'node:assert'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { directory, titles } from './path-directory.mjs'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const base = join(root, 'blueprints/poggle')
const read = async (path) => JSON.parse(await readFile(join(base, path), 'utf8'))
const hash = (text) => createHash('sha256').update(text).digest('hex')
const fields = (o) => Object.keys(o).sort()
// Product Pro ff9daea pins json.dumps(..., sort_keys=True) with ASCII escaping.
// This inventory has only strings, arrays, dictionaries, safe integers and flags.
function pinText(v) {
  if (Array.isArray(v)) return '[' + v.map(pinText).join(', ') + ']'
  if (v && typeof v === 'object')
    return (
      '{' +
      fields(v)
        .map((k) => pinText(k) + ': ' + pinText(v[k]))
        .join(', ') +
      '}'
    )
  if (typeof v === 'number') ok(Number.isSafeInteger(v))
  return JSON.stringify(v).replace(
    /[^\x20-\x7e]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}
const list = (s) => (s ? s.split(' ') : [])
export async function blueprint({ refresh = false } = {}) {
  const current = await read('current.json')
  const [book, research, checks, catalog] = await Promise.all(
    [current.map, current.inventory, current.audit, current.catalog].map(read),
  )
  const { operations, facts } = research
  const { nodes, flows, support, question, risk } = book.current
  const { blueprint: audit } = checks
  equal([current.product, book.product, research.product], ['poggle', 'poggle', 'poggle'])
  equal(
    audit.blueprint_sha256,
    hash(pinText([book, research])),
    'Run Product Pro on the current blueprint and inventory',
  )
  equal(checks.misses, [])
  equal(audit.revision, current.version)
  equal(
    [audit.nodes, audit.flows, audit.facts, audit.operations],
    [nodes, flows, facts, operations].map((d) => fields(d).length),
  )
  ok(audit.issues.every((x) => x.code === 'owner_decision_pending'))
  equal(fields(directory), fields(catalog.groups))
  const records = Object.fromEntries(catalog.records.map((r) => [r.id, r]))
  const paths = []
  const used = new Set()
  for (const [group, entries] of Object.entries(directory)) {
    for (const [id, [title, caps, resources]] of Object.entries(entries)) {
      const flow = flows[id]
      ok(flow, id)
      const capabilities = list(caps)
      for (const cap of capabilities) {
        ok(records[cap], 'Missing capability ' + cap)
        used.add(cap)
      }
      const skills = list(resources).map((name) => (name === 'poggle' ? name : 'poggle-' + name))
      const { role, trigger, goal, steps, proof, interruption, stop, resume } = flow
      paths.push({
        id,
        title,
        group,
        role,
        trigger,
        goal,
        steps: steps.map((step) => nodes[step].name),
        proof,
        interruption,
        stop,
        resume,
        capabilities,
        skills,
      })
    }
  }
  equal(paths.map((f) => f.id).sort(), fields(flows), 'Every work path must have one entry')
  equal([...used].sort(), fields(records), 'Unmapped capabilities')
  if (refresh) {
    await writeFile(join(base, 'work-paths.json'), JSON.stringify(paths, null, 2) + '\n')
    return
  }
  equal(
    await read('work-paths.json'),
    paths,
    'Refresh the compact path index with node scripts/blueprint.mjs --refresh',
  )
  equal(current.version, catalog.revision, 'Advance the product map before releasing')
  equal(current.revision, catalog.date)
  ok(/^[a-f0-9]{40}$/.test(current.source))
  for (const [id, { title, source }] of Object.entries(records)) {
    const op = operations['catalog.' + id]
    equal([op.operation, op.reference, op.revision], [title, source, current.source])
    ok(/^[\w/.-]+$/.test(source) && !source.includes('..'))
  }
  const skills = {}
  for (const name of [...new Set(paths.flatMap((x) => x.skills))].sort()) {
    ok(/^poggle(?:-[a-z]+){0,2}$/.test(name))
    const md = await readFile(join(root, 'skills', name, 'SKILL.md'), 'utf8')
    ok(md.includes('name: ' + name + '\n'))
    skills[name] = md.match(/^description: (.+)$/m)?.[1] || name
  }
  const sections = {}
  const linked = new Set()
  for (const [id, row] of Object.entries(support)) {
    for (const op of row.operations) {
      ok(Object.hasOwn(operations, op), op)
      linked.add(op)
    }
    sections[id] = { reason: row.reason, flows: row.flows, operations: row.operations }
  }
  equal([...linked].sort(), fields(operations))
  for (const node of Object.values(nodes)) {
    for (const k of node.needs) ok(Object.hasOwn(nodes, k), k)
    for (const k of node.facts) ok(Object.hasOwn(facts, k), k)
  }
  equal(fields(titles), fields(facts), 'Give every evidence record a reader label')
  for (const [k, title] of Object.entries(titles)) facts[k].title = title
  const { operationBinding } = await tsImport('../src/mcp.ts', import.meta.url)
  const invoked = new Set(Object.values(records).flatMap((r) => r.commands ?? []))
  const sourceKeys = new Set()
  for (const [key, op] of Object.entries(operations)) {
    // Short, stable URL fragments keep internal file paths out of return URLs.
    if (key.startsWith('view.') || key.startsWith('command.')) {
      ok(invoked.has(op.operation), 'Unlisted operation ' + op.operation)
      op.binding = operationBinding(op.operation)
    }
    op.anchor = hash(key).slice(0, 20)
    ok(!sourceKeys.has(op.anchor))
    sourceKeys.add(op.anchor)
  }
  return {
    format: 'poggle.blueprint/1',
    source: current.source,
    revision: current.version,
    date: current.revision,
    stage: current.active,
    review: audit.next,
    digest: audit.blueprint_sha256,
    attempts: checks.attempts,
    question,
    risk,
    groups: catalog.groups,
    states: catalog.states,
    records,
    nodes,
    facts,
    operations,
    sections,
    skills,
    paths: paths.map((p) => ({ ...p, steps: flows[p.id].steps, transfers: flows[p.id].transfers ?? [] })),
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const refresh = process.argv.includes('--refresh')
  const map = await blueprint({ refresh })
  if (map) console.log(map.revision, map.digest, Object.keys(map.operations).length, 'references')
}
