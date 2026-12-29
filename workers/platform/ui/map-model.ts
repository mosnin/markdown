import { rank, terms, jobText } from '../shared/directory-search'
import type { Capability } from '../shared/catalog'
import type { Path } from '../shared/paths'
export const web = 'https://poggle.admetos.si'
export const docs = 'https://docs.admetos.si/poggle'
export const repo = 'https://github.com/mosnin/markdown/'
export const views = ['paths', 'capabilities', 'components', 'evidence', 'operations'] as const
export type Section = (typeof views)[number]
export const labels: Record<Section, string> = {
  paths: 'Work paths',
  capabilities: 'Capabilities',
  components: 'Components',
  evidence: 'Evidence',
  operations: 'Operations',
}
export type Position = { tab: Section; root: string }
type Dictionary = Record<string, string>
type Transfer = { step: string; owner: string; carry: string; return_to: string; fallback: string }
export type Procedure = Path & { transfers: Transfer[] }
export type Component = {
  name: string
  owner: string
  job: string
  acceptance: string
  failure: string
  needs: string[]
  facts: string[]
}
export type Observation = {
  title: string
  kind: string
  finding: string
  reference: string
  revision: string
}
export type Operation = {
  binding?: { op: string; tool: string | null; required?: string[]; field?: string; standalone?: boolean }
  anchor: string
  operation: string
  reference: string
  revision: string
  state: string
}
type LinkSet = { reason: string; flows: string[]; operations: string[] }
export type Inventory = {
  format: string
  revision: number
  date: string
  source: string
  stage: string
  review: string
  digest: string
  attempts: Record<string, number>
  question: string
  risk: string
  paths: Procedure[]
  records: Record<string, Capability>
  nodes: Record<string, Component>
  facts: Record<string, Observation>
  operations: Record<string, Operation>
  sections: Record<string, LinkSet>
  groups: Dictionary
  states: Dictionary
  skills: Dictionary
}
export const types: Dictionary = {
  source: 'Source code',
  simulation: 'Simulation',
  customer: 'Requirement',
  observation: 'Observation',
}
export const categories: Dictionary = {
  identity: 'Identity',
  delivery: 'Delivery',
  proof: 'Verification',
  relay: 'Session relay',
  context: 'Context',
  'edge.route': 'HTTP routes',
  'edge.command': 'Commands',
  'edge.view': 'Read operations',
  'edge.tool': 'MCP tools',
  'edge.page': 'Workspace pages',
  'edge.processor': 'Built-in operations',
  'edge.runner': 'Agent commands',
  'edge.host': 'Runner host',
  'edge.walk': 'Graph traversal',
  'edge.projection': 'Neo4j projection',
  'edge.sources': 'Product comparison',
  'edge.readers': 'Connected product reads',
  'edge.alert': 'Alert rules',
  'edge.accessPath': 'Service access',
  'edge.results': 'Archive checks',
  'edge.path': 'Work paths',
}
export const states: Dictionary = {
  implementation: 'Implemented',
  source: 'Source only',
  declared: 'Declared',
  planned: 'Planned',
  'reader deployed': 'Reader deployed',
  'operator setup': 'Setup required',
}
export const safePosition = ({ tab, root }: Record<string, string>): Position => ({
  tab: views.includes(tab as Section) ? (tab as Section) : 'paths',
  root: root && /^[a-zA-Z0-9_-]{1,96}$/.test(root) ? root : '',
})
export const locator = ({ tab, root }: Position) =>
  'tab=' + tab + (root ? '&root=' + encodeURIComponent(root) : '')
export const webLink = (p: Position) => web + '/app/map/paths?' + locator(p)
export const sourceLink = (sha: string, file: string) => {
  if (
    !/^[0-9a-f]{40}$/.test(sha) ||
    !file ||
    file.startsWith('/') ||
    file.includes('..') ||
    !/^[a-zA-Z0-9_\-().\[\]\/@]+$/.test(file)
  )
    return
  return repo + 'blob/' + sha + '/' + file.split('/').map(encodeURIComponent).join('/')
}
export type Item = {
  key: string
  title: string
  group: string
  search: string
  ref?: string
  role?: string
  skills?: readonly string[]
}
type Rows = Record<Section, Item[]>
export function groupLabel(data: Inventory, id: string) {
  if (id.startsWith('product.')) return data.groups[id.substring(8)] + ' capabilities'
  return data.groups[id] || categories[id] || types[id] || id
}
const keys = (...args: (string | undefined)[]) => args.join(' ').toLowerCase()
export function buildIndex(d: Inventory): Rows {
  const areas = new Map<string, string>()
  const paths = d.paths.map((p) => {
    const { id, title, group } = p
    for (const k of p.steps) if (!areas.has(k)) areas.set(k, group)
    return {
      key: id,
      role: p.role,
      skills: p.skills,
      title,
      group,
      search: keys(
        id,
        title,
        p.role,
        p.trigger,
        p.goal,
        d.groups[group],
        jobText(id),
        ...p.steps.map((k) => d.nodes[k].name),
        ...p.skills,
        ...p.capabilities.flatMap((k) => [
          k,
          d.records[k].title,
          d.records[k].guide,
          ...(d.records[k].commands ?? []),
        ]),
      ),
    }
  })
  const capabilities = Object.values(d.records)
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((r) => ({
      key: r.id,
      title: r.title,
      group: r.group,
      search: keys(
        r.id,
        r.title,
        d.groups[r.group],
        r.description,
        d.states[r.state],
        r.guide,
        r.route,
        r.source,
        ...(r.commands ?? []),
      ),
    }))
  const components = Object.entries(d.nodes).map(([key, n]) => ({
    key,
    title: n.name,
    group: areas.get(key) ?? 'Platform',
    search: keys(key, n.name, n.owner, n.job, n.acceptance, n.failure, ...n.facts),
  }))
  const evidence = Object.entries(d.facts).map(([key, f]) => ({
    key,
    title: f.title,
    group: f.kind,
    search: keys(key, f.title, types[f.kind], f.finding, f.reference, f.revision),
  }))
  const sections = new Map<string, string>()
  for (const [group, section] of Object.entries(d.sections))
    for (const key of section.operations) if (!sections.has(key)) sections.set(key, group)
  const operations = Object.entries(d.operations)
    .map(([id, o]) => {
      const group = sections.get(id) ?? 'Platform'
      return {
        key: o.anchor,
        title: o.operation,
        group,
        ref: id,
        search: keys(groupLabel(d, group), id, o.operation, o.revision, o.reference, o.state),
      }
    })
    .sort((a, b) => Number(b.group.startsWith('edge.')) - Number(a.group.startsWith('edge.')))
  return { paths, capabilities, components, evidence, operations }
}
export function filtered(items: Item[], q: string) {
  const words = terms(q)
  if (!words.length) return items
  const score = (row: Item) =>
    rank(row.key, row.title, row.role, words, row.role ? jobText(row.key) : '', row.skills)
  return items
    .filter((row) => words.every((w) => row.search.includes(w)))
    .sort((a, b) => score(b) - score(a))
}
export function groupsFor(items: Item[]) {
  const by = new Map<string, Item[]>()
  for (const item of items) {
    const prev = by.get(item.group)
    if (prev) prev.push(item)
    else by.set(item.group, [item])
  }
  return [...by]
}
