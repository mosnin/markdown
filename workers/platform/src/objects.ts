// Admetos ObjectDeclaration, ObjectCard and EventObjectData. These are
// authenticated projections. No note bodies, private notes or token previews.
import { z } from 'zod'
import { check, parse, urn, id, type Row } from './model'
import type { Context } from './context'
import { noteFor } from './planning'

const base = 'https://poggle.admetos.si/app/'
export const declarations = [
  { kind: 'project', is: 'work', url: base + 'project/{id}' },
  { kind: 'task', is: 'work', url: base + 'task/{id}' },
  { kind: 'note', is: 'document', url: base + 'note/{id}' },
  { kind: 'proposal', is: 'work', url: base + 'change/{id}' },
  { kind: 'run', is: 'run', url: base + 'evals/runs/{id}' },
]
const ref = (kind: string, key: string) => 'urn:admetos:poggle:' + kind + ':' + key

export function object(c: Context, body: unknown) {
  const a = parse(z.strictObject({ urn, offset: z.number().int().min(0).max(1000).default(0) }), body)
  const [, , app, kind, key] = a.urn.split(':')
  const declaration = declarations.find((d) => d.kind === kind)
  check(
    app === 'poggle' && declaration && key && id.safeParse(key).success,
    404,
    'not_found',
    'This reference is not a Poggle record.',
  )
  let project: string, revision: string, card: Row | undefined, status: string, source: string | undefined
  let changed: number
  const refs: Row[] = []
  const projectLink = (project: string) =>
    refs.push({ urn: ref('project', project), is: 'work', rel: 'part_of' })
  if (kind === 'project') {
    const p = c.project(key)
    changed = p.updated
    project = p.id
    revision = String(p.version)
    status = p.status
    card = { is: 'work', title: p.name, state: p.status === 'active' ? 'active' : 'open' }
    source = p.source
  } else if (kind === 'task') {
    const t = c.task(key)
    changed = t.updated
    project = t.project
    revision = String(t.version)
    status = t.state
    card = {
      is: 'work',
      title: t.title,
      state:
        t.state === 'cancelled'
          ? 'canceled'
          : t.state === 'accepted'
            ? 'done'
            : ['review', 'active'].includes(t.state)
              ? 'active'
              : 'open',
      ...(t.deadline && t.deadline < 253402300800000 ? { due: new Date(t.deadline).toISOString() } : {}),
    }
    source = t.source
    projectLink(project)
    if (t.result) refs.push({ urn: ref('run', t.result), rel: 'about', is: 'run' })
    for (const row of c.query('SELECT requires FROM edges WHERE task=? ORDER BY requires', key))
      refs.push({ urn: ref('task', row.requires), rel: 'from', is: 'work' })
    for (const row of c.query('SELECT note FROM inputs WHERE task=? ORDER BY note', key))
      refs.push({ urn: ref('note', row.note), rel: 'from', is: 'document' })
  } else if (kind === 'note') {
    const note = noteFor(c, key)
    check(note.project, 404, 'not_found', 'This record is not available to the project.')
    changed = note.created
    project = note.project
    revision = String(note.version)
    status = 'published'
    card = { is: 'document', title: note.title }
    projectLink(project)
    source = note.source
  } else if (kind === 'proposal') {
    const b = c.must('SELECT project,title,state,version,updated FROM proposals WHERE id=?', key)
    c.projectFilter(b.project)
    changed = b.updated
    project = b.project
    revision = String(b.version)
    status = b.state
    card = {
      is: 'work',
      title: b.title,
      state: ['withdrawn', 'returned'].includes(b.state)
        ? 'canceled'
        : ['promoted', 'undone'].includes(b.state)
          ? 'done'
          : 'open',
    }
    projectLink(project)
    for (const row of c.query('SELECT note FROM proposal_edits WHERE proposal=? ORDER BY note', key))
      refs.push({ urn: ref('note', row.note), rel: 'about', is: 'document' })
  } else {
    const r = c.must('SELECT project,task,subject,suite,revision,verdict,created FROM runs WHERE id=?', key)
    c.projectFilter(r.project)
    changed = r.created
    project = r.project
    revision = r.revision
    status = r.verdict
    // There is no Admetos run state for inconclusive or pending review.
    // Preserve the local verdict instead of inventing a successful run.
    if (status === 'pass' || status === 'fail')
      card = {
        is: 'run',
        title: r.suite ? 'Verification · ' + r.suite : 'Verification',
        state: status === 'pass' ? 'succeeded' : 'failed',
      }
    projectLink(project)
    if (r.task) refs.push({ urn: ref('task', r.task), is: 'work', rel: 'result_of' })
    else source = r.subject
  }
  if (source && source !== a.urn) refs.unshift({ urn: source, rel: 'from' })
  const links = refs.filter(
    (x, i) => refs.findIndex((other) => other.urn === x.urn && other.rel === x.rel) === i,
  )
  return {
    subject: a.urn,
    changed,
    project,
    revision,
    status,
    url: declaration.url.replace('{id}', key),
    data: { ...(card ? { object: card } : {}), links: links.slice(a.offset, a.offset + 20) },
    next: links.length > a.offset + 20 ? a.offset + 20 : null,
  }
}
