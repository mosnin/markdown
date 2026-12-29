import { rank, terms, jobText } from './directory-search'
import index from '../../../blueprints/poggle/work-paths.json'
import { catalog, groups } from './catalog'
export type Path = (typeof index)[number]
const names = new Map(catalog.records.map((r) => [r.id, r]))
export function pathText(p: Path) {
  return [
    p.id,
    p.title,
    p.role,
    p.trigger,
    p.goal,
    groups[p.group],
    jobText(p.id),
    ...p.steps,
    ...p.skills,
    ...p.capabilities.flatMap((id) => {
      const r = names.get(id)
      return [id, r?.title, r?.guide, ...(r?.commands ?? [])]
    }),
  ]
    .join(' ')
    .toLowerCase()
}
const all = index.map((path) => ({ path, text: pathText(path) }))
// Small queries are stable across reads. Put a named job ahead of incidental
// matches from a supporting command, keeping directory order for ties.
export function findPaths({
  q = '',
  id,
  group,
  capability,
}: {
  q?: string
  id?: string
  group?: string
  capability?: string
}) {
  const words = terms(q)
  return all
    .filter(
      ({ path: p, text }) =>
        (!id || id === p.id) &&
        (!group || group === p.group) &&
        (!capability || p.capabilities.includes(capability)) &&
        words.every((w) => text.includes(w)),
    )
    .map(({ path: p }) => p)
    .sort(
      (a, b) =>
        rank(b.id, b.title, b.role, words, jobText(b.id), b.skills) -
        rank(a.id, a.title, a.role, words, jobText(a.id), a.skills),
    )
}
export function pathPart(p: Path, part: 'start' | 'decision' | 'recovery') {
  const { id, role, trigger, goal, skills, proof, interruption, stop, resume } = p
  switch (part) {
    case 'start':
      return { id, role, trigger, goal, skills, capability: p.capabilities[0] }
    case 'decision':
      return { id, role, proof, stop }
    case 'recovery':
      return { id, interruption, stop, resume }
  }
}

export function pathDetail(p: Path) {
  return {
    ...p,
    capabilities: p.capabilities.map((id) => ({ id, state: names.get(id)!.state })),
    link: catalog.home + '/app/map/paths?tab=paths&root=' + p.id,
  }
}
