import { connectionProof } from './connection'
import { readerStatus } from './reader-config'
import { readerSkill } from '../shared/reading'
import { operationBinding } from './mcp'
import { resultPage } from './result-page'
import { incidents } from './incidents'
import { monitorAudience } from './incident-schema'
import { graphCursor, traceGraph, graphLinks } from './work-graph'
import { processorStatus } from './processors'
import { builtinSkill } from '../shared/builtin'
import { effects, effectView, observation } from './effects'
import { streams, stream } from './streams'
import { workflowCapacity, workflows, workflow, workflowRun, taskWorkflow } from './workflows'
import { voiceStatus } from './voice'
import { packagePage } from './transfer'
import { library, locations, sourceWindow, relationships } from './library'
import { discover } from './discovery'
import { searchStatus, type Meaning } from './semantic'
import { readMemoryRules, transcript, recall } from './memory'
import { toolCalls, toolCall } from './tool-calls'
import { sessionControl, sessionAssignment } from './control'
import { delivery, reconcile } from './delivery'
import { assumptions } from './observations'
import { listRollouts, readRollout } from './rollouts'
import { findPaths, pathDetail, pathPart } from '../shared/paths'
import { capabilityIds, catalog, findCapabilities } from '../shared/catalog'
import { object } from './objects'
import { changes, change, readRules, rules } from './changes'
import { reproduction } from './witness'
import { z } from 'zod'
import {
  check,
  digest,
  canonical,
  id,
  pageSize,
  parse,
  preferences,
  slug,
  version,
  type Row,
} from './model'
import { noteFor } from './planning'
import { resolveSuite } from './verification'
import { unblocked, previewPool } from './work'
import type { Context } from './context'

const after = z.number().int().nonnegative().safe().default(0)
const listSchema = z.strictObject({
  project: id.optional(),
  limit: pageSize,
  offset: after,
  q: z.string().trim().max(128).default(''),
  state: z.string().max(24).optional(),
  sort: z.enum(['priority', 'recent', 'due']).default('recent'),
  mine: z.boolean().default(false),
  skill: slug.optional(),
  actor: z.string().max(160).optional(),
})
function page(rows: Row[], a: { offset: number; limit: number }) {
  return { items: rows.slice(0, a.limit), next: rows.length > a.limit ? a.offset + a.limit : null }
}
export function workspace(c: Context, input: unknown) {
  const { project } = parse(z.strictObject({ project: id.optional() }), input)
  const filter = c.projectFilter(project)
  if (filter) c.project(filter)
  const projects = c.query(
    `SELECT * FROM projects WHERE (? IS NULL OR id=?) ORDER BY updated DESC,id LIMIT 101`,
    c.actor.project ?? null,
    c.actor.project ?? null,
  )
  const counts = c.query(
    `SELECT state,count(*) n FROM tasks ${filter ? 'WHERE project=?' : ''} GROUP BY state`,
    ...(filter ? [filter] : []),
  )
  const activity = c.must(
    `SELECT count(*) sessions, count(distinct actor) actors, sum(CASE WHEN state='active' AND expires>? THEN 1 ELSE 0 END) active
     FROM sessions ${filter ? 'WHERE project=?' : ''}`,
    c.now,
    ...(filter ? [filter] : []),
  )
  const pref = c.setting('preferences:' + c.actor.actor)
  const cursor = c.must('SELECT coalesce(max(seq),0) cursor FROM events').cursor
  const read = c.setting('seen:' + c.actor.actor).data.cursor ?? 0
  return {
    actor: c.actor,
    policy: c.policy,
    policyVersion: c.setting('policy').version,
    processors: processorStatus(c),
    readers: readerStatus(c),
    projects: projects.slice(0, 100),
    moreProjects: projects.length > 100,
    toolsWaiting: c.must(
      "SELECT count(*) n FROM tool_calls WHERE state IN ('pending','unknown')" +
        (filter ? ' AND project=?' : ''),
      ...(filter ? [filter] : []),
    ).n,
    counts: Object.fromEntries(counts.map((row) => [row.state, row.n])),
    activity,
    cursor,
    now: c.now,
    read,
    ...(c.human ? { preferences: preferences.parse(pref.data), preferencesVersion: pref.version } : {}),
    ...(c.manager
      ? {
          budget: c.budget(),
          activeIncidents: c.must('SELECT count(*) n FROM incidents WHERE ended IS NULL').n,
        }
      : {}),
  }
}
export function lists(c: Context, type: string, input: unknown) {
  const a = parse(listSchema, input)
  const p = c.projectFilter(a.project)
  const last = [a.limit + 1, a.offset]
  const q = a.q.toLowerCase()
  if (type === 'projects')
    return page(
      c.query(
        `SELECT p.*,
         (SELECT count(*) FROM tasks t WHERE t.project=p.id) tasks,
         (SELECT count(*) FROM tasks t WHERE t.project=p.id AND t.state='accepted') accepted,
         (SELECT count(*) FROM tasks t WHERE t.project=p.id AND t.state='active') active
         FROM projects p WHERE (? IS NULL OR id=?) AND (? IS NULL OR status=?) AND instr(lower(name||' '||goal),?)>0
  ORDER BY updated DESC,id LIMIT ? OFFSET ?`,
        p,
        p,
        a.state ?? null,
        a.state ?? null,
        q,
        ...last,
      ),
      a,
    )
  if (type === 'work') {
    const sort = {
      priority: 'priority DESC,t.ready_at,t.id',
      recent: 't.updated DESC,t.id',
      due: 'deadline IS NULL,deadline,priority DESC,t.id',
    }[a.sort]
    const ready = a.state === 'ready'
    if (ready && c.policy.pause) return page([], a)
    const where = ['1=1']
    const args: (string | number)[] = []
    if (p) {
      where.push('t.project=?')
      args.push(p)
    }
    const open = c.policy.pause ? '0' : '1'
    const eligible = `t.skill IS NOT '${builtinSkill}' AND t.skill IS NOT '${readerSkill}' AND t.state='queued' AND t.ready_at<=? AND ${unblocked} AND t.attempts<t.max_attempts AND p.status='active' AND ${open}`
    if (ready) {
      where.push(eligible)
      args.push(c.now)
    } else if (a.state !== undefined) {
      where.push('t.state=?')
      args.push(a.state)
    }
    if (a.skill) {
      where.push('t.skill=?')
      args.push(a.skill)
    }
    if (a.mine) {
      where.push('(t.assignee=? OR t.author=?)')
      args.push(c.actor.actor, c.actor.actor)
    }
    if (q) {
      where.push("instr(lower(t.title||' '||t.id||' '||t.brief),?)>0")
      args.push(q)
    }
    const sql = `SELECT t.id,t.title,t.version,t.priority,t.state,t.skill,t.deadline,t.project,t.updated,t.assignee,t.suite,t.result,t.reason,t.session,t.attempts,t.max_attempts,
    (SELECT coalesce(outcome,'pending') FROM reproductions WHERE run=t.result) reproduction,
    ${ready ? '1' : `CASE WHEN ${eligible} THEN 1 ELSE 0 END`} AS ready
    FROM tasks t ${p && ready && a.sort === 'priority' ? 'INDEXED BY project_priority' : p && a.sort === 'recent' && !a.state ? 'INDEXED BY project_recent' : ''} JOIN projects p ON t.project=p.id WHERE ${where.join(' AND ')}
    ORDER BY ${sort} LIMIT ? OFFSET ?`
    return page(c.query(sql, ...(ready ? [] : [c.now]), ...args, ...last), a)
  }
  if (type === 'sessions' || type === 'handoffs') {
    const filter =
      type === 'handoffs'
        ? " AND s.state IN ('interrupted','expired','failed') AND t.state NOT IN ('accepted','cancelled') AND NOT EXISTS (SELECT 1 FROM sessions newer WHERE newer.task=s.task AND newer.rowid>s.rowid)"
        : ''
    return page(
      c.query(
        `SELECT s.id,s.project,s.task,s.actor,s.agent_name,s.state,s.expires,s.created,s.updated,s.tokens,s.cents,s.attempt,s.last_note,s.next_step,t.title,t.state task_state,
    EXISTS(SELECT 1 FROM log_segments l WHERE l.session=s.id AND l.expires>?) has_history
   FROM sessions s JOIN tasks t ON s.task=t.id WHERE (? IS NULL OR s.project=?) AND (? IS NULL OR s.state=?)
   AND (?=0 OR s.actor=?) AND (? IS NULL OR s.actor=?) AND instr(lower(t.title||' '||s.agent_name||' '||s.id),?)>0 ${filter}
   ORDER BY s.updated DESC,s.rowid DESC LIMIT ? OFFSET ?`,
        c.now,
        p,
        p,
        a.state ?? null,
        a.state ?? null,
        +a.mine,
        c.actor.actor,
        a.actor ?? null,
        a.actor ?? null,
        q,
        ...last,
      ),
      a,
    )
  }
  if (type === 'notes') {
    const mine = c.human ? c.actor.actor : ''
    return page(
      c.query(
        `SELECT n.id,n.project,n.version,n.title,n.digest,n.created,n.author,substr(n.body,1,140) preview,
   coalesce(t.kind,'note') kind,t.format,t.filename FROM notes n LEFT JOIN library_types t ON t.note=n.id WHERE
    ((? IS NULL AND ((n.project IS NULL AND n.owner=?) OR n.project IS NOT NULL)) OR n.project=?)
    AND n.version=(SELECT max(version) FROM notes WHERE id=n.id)
    AND (?=0 OR n.project IS NULL) AND instr(lower(n.title||' '||n.body),?)>0 ORDER BY n.created DESC,n.rowid DESC LIMIT ? OFFSET ?`,
        p,
        mine,
        p,
        +a.mine,
        q,
        ...last,
      ),
      a,
    )
  }
  if (type === 'suites')
    return page(
      c.query(
        `SELECT id,project,slug,version,name,digest,author,created FROM suites s WHERE
   (? IS NULL OR project=?) AND version=(SELECT max(version) FROM suites WHERE slug=s.slug AND project=s.project)
   AND instr(lower(name||' '||slug),?)>0 ORDER BY created DESC,rowid DESC LIMIT ? OFFSET ?`,
        p,
        p,
        q,
        ...last,
      ),
      a,
    )
  if (type === 'runs')
    return page(
      c.query(
        `SELECT id,project,task,session,subject,revision,suite,suite_version,verdict,created,actor FROM runs
   WHERE (? IS NULL OR project=?) AND instr(lower(subject||' '||id||' '||coalesce(suite,'')),?)>0
   AND (? IS NULL OR verdict=?) ORDER BY created DESC,rowid DESC LIMIT ? OFFSET ?`,
        p,
        p,
        q,
        a.state ?? null,
        a.state ?? null,
        ...last,
      ),
      a,
    )
  if (type === 'agents')
    return page(
      c.query(
        `SELECT s.actor,(SELECT n.agent_name FROM sessions n WHERE n.actor=s.actor AND (? IS NULL OR n.project=?) ORDER BY n.updated DESC,n.rowid DESC LIMIT 1) name,
   max(s.updated) updated,count(*) sessions,sum(s.state='active' AND s.expires>?) active,sum(s.tokens) tokens,sum(s.cents) cents
   FROM sessions s WHERE (? IS NULL OR s.project=?) GROUP BY s.actor
   HAVING max(instr(lower(s.agent_name||' '||s.actor),?))>0
   ORDER BY updated DESC,s.actor LIMIT ? OFFSET ?`,
        p,
        p,
        c.now,
        p,
        p,
        q,
        ...last,
      ),
      a,
    )
  throw new Error('Unknown list')
}
export function history(c: Context, input: unknown, compact = false) {
  const a = parse(
    z.strictObject({
      project: id.optional(),
      after: z.number().int().nonnegative().safe().optional(),
      before: version.optional(),
      limit: pageSize,
      kind: z.string().max(64).optional(),
    }),
    input,
  )
  check(!(a.after !== undefined && a.before), 400, 'cursor', 'Choose one direction.')
  const p = c.projectFilter(a.project),
    privateTo = c.human ? c.actor.actor : ''
  const rows = c.query(
    `SELECT ${compact ? 'seq,kind,ref' : 'seq,project,kind,actor,name,ref,created,detail,request'} FROM events WHERE (private_to IS NULL OR private_to=? OR private_to=?)
    ${p ? 'AND project=?' : ''} AND seq>? ${a.before !== undefined ? 'AND seq<?' : ''} ${a.kind !== undefined ? 'AND kind=?' : ''}
    ORDER BY seq ${a.after === undefined ? 'DESC' : 'ASC'} LIMIT ?`,
    privateTo,
    c.manager ? monitorAudience : null,
    ...(p ? [p] : []),
    a.after ?? 0,
    ...(a.before !== undefined ? [a.before] : []),
    ...(a.kind !== undefined ? [a.kind] : []),
    a.limit + 1,
  )
  const items: Row[] = rows
    .slice(0, a.limit)
    .map((r) => (compact ? r : { ...r, detail: JSON.parse(r.detail) }))
  return { items, cursor: items.at(-1)?.seq ?? a.after ?? 0, more: rows.length > a.limit }
}
export function read(c: Context, op: string, input: unknown, meaning?: Meaning): Row | undefined {
  switch (op) {
    case 'incidents':
      return incidents(c, input)
    case 'library.page':
      return packagePage(c, input)
    case 'related':
      return relationships(c, input)
    case 'library':
      return library(c, input)
    case 'source':
      return sourceWindow(c, input)
    case 'search':
      return discover(c, input, meaning)
    case 'search.status':
      return searchStatus(c, input)
    case 'memory.policy':
      return readMemoryRules(c, input)
    case 'transcript':
      return transcript(c, input)
    case 'file.notes':
      return recall(c, input)
    case 'fleet.preview':
      return previewPool(c, input)
    case 'session.assignment':
      return sessionAssignment(c, input)
    case 'session.control':
      return sessionControl(c, input)
    case 'tool':
      return toolCall(c, input)
    case 'tools':
      return toolCalls(c, input)
    case 'delivery':
      return delivery(c, input)
    case 'reconcile':
      return reconcile(c, input)
    case 'assumptions':
      return assumptions(c, input)
    case 'rollout':
      return readRollout(c, input)
    case 'rollouts':
      return listRollouts(c, input)
    case 'paths': {
      const a = parse(
        z.strictObject({
          part: z.enum(['start', 'decision', 'recovery']).optional(),
          q: z.string().trim().max(96).optional(),
          group: slug.optional(),
          id: slug.optional(),
          capability: z
            .string()
            .regex(/^[0-9]{2}$/)
            .optional(),
          revision: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(12).default(4),
          offset: after,
        }),
        input,
      )
      check(
        a.revision === undefined || a.revision === catalog.revision,
        409,
        'map_changed',
        'Read the current product map before continuing.',
      )
      const part = a.part
      check(
        !part || (a.id && Object.keys(input as Row).every((k) => ['part', 'id', 'revision'].includes(k))),
        400,
        'invalid_input',
        'Choose one path ID for a partial read.',
      )
      const found = findPaths(a)
      const rows = found.slice(a.offset, a.offset + a.limit)
      return {
        revision: catalog.revision,
        total: found.length,
        items: part
          ? rows.map((p) => pathPart(p, part))
          : a.id
            ? rows.map(pathDetail)
            : rows.map(({ id, title, role }) => ({ id, title, role })),
        next: a.offset + rows.length < found.length ? a.offset + rows.length : null,
      }
    }
    case 'catalog': {
      const a = parse(
        z.strictObject({
          q: z.string().trim().max(96).optional(),
          group: slug.optional(),
          operation: z
            .string()
            .max(96)
            .regex(/^[a-z]+(?:\.[a-z]+)*$/)
            .optional(),
          bindings: z.boolean().optional(),
          revision: z.number().int().positive().optional(),
          state: slug.optional(),
          id: z
            .string()
            .regex(/^[0-9]{2}$/)
            .optional(),
          limit: z.number().int().min(1).max(12).default(5),
          offset: after,
        }),
        input,
      )
      check(!a.bindings || a.id, 400, 'invalid_input', 'Choose one capability for a tool lookup.')
      check(
        a.revision === undefined || a.revision === catalog.revision,
        409,
        'map_changed',
        'Read the current product map before continuing.',
      )
      const permissions = c.actor.kind === 'agent' ? c.actor.permissions : undefined
      if (a.operation !== undefined) {
        check(
          Object.keys(input as Row).every((k) => ['operation', 'revision'].includes(k)),
          400,
          'invalid_input',
          'Choose a single operation without other filters.',
        )
        const capabilities = capabilityIds(a.operation)
        return {
          revision: catalog.revision,
          binding: capabilities.length ? operationBinding(a.operation, permissions) : null,
          capabilities,
        }
      }
      const list = findCapabilities(a)
      const rows = list.slice(a.offset, a.offset + a.limit)
      return {
        revision: catalog.revision,
        total: list.length,
        ...(a.bindings && rows.length
          ? {
              bindings: (rows[0].commands ?? []).map((op) => operationBinding(op, permissions)),
            }
          : {}),
        items: a.id ? rows : rows.map(({ id, title, state, guide }) => ({ id, title, state, guide })),
        next: a.offset + rows.length < list.length ? a.offset + rows.length : null,
      }
    }
    case 'object':
      return object(c, input)
    case 'effects':
      return effects(c, input)
    case 'effect':
      return effectView(c, input)
    case 'effect.proof':
      return observation(c, input)
    case 'streams':
      return streams(c, input)
    case 'stream':
      return stream(c, input)
    case 'workflows':
      return workflows(c, input)
    case 'workflow':
      return workflow(c, input)
    case 'workflow.capacity':
      return workflowCapacity(c, input)
    case 'workflow.run':
      return workflowRun(c, input)
    case 'voice.status':
      parse(z.strictObject({}), input)
      return voiceStatus(c)
    case 'activation.local': {
      c.requireManager()
      const a = parse(z.strictObject({ project: id.optional() }), input)
      return {
        paused: c.policy.pause,
        allowAgents: c.policy.allowAgents,
        project: a.project ? c.project(a.project).status : null,
      }
    }
    case 'workspace':
      return workspace(c, input)
    case 'focus': {
      const a = parse(
        z.strictObject({
          project: id.optional(),
          after: z.number().int().nonnegative().safe().optional(),
          limit: z.number().int().min(1).max(20).default(6),
        }),
        input,
      )
      const project = c.projectFilter(a.project)
      check(project, 400, 'project_required', 'Choose a project or use a project grant.')
      const p = c.project(project)
      const assigned = c.query(
        `SELECT task,id session,expires FROM sessions WHERE project=? AND actor=? AND state='active' AND expires>? ORDER BY expires LIMIT ?`,
        project,
        c.actor.actor,
        c.now,
        a.limit,
      )
      let pending = c.must(
        `SELECT coalesce(sum(g.n),0) n,coalesce(max(g.latest),0) latest FROM ready_totals g WHERE g.project=? AND (
          g.resources='[]' OR NOT EXISTS(SELECT 1 FROM json_each(g.resources) e CROSS JOIN active_resources l
          ON l.project=g.project AND l.resource=e.value))`,
        project,
      )
      // A clock behind the last queue change must not count future work.
      if (
        pending.latest > c.now ||
        c.one("SELECT 1 FROM tool_calls WHERE project=? AND state='unknown' LIMIT 1", project)
      )
        pending = c.must(
          `SELECT count(*) n FROM tasks t WHERE project=? AND t.skill IS NOT '${builtinSkill}' AND t.skill IS NOT '${readerSkill}' AND state='queued' AND ${unblocked} AND attempts<max_attempts AND ready_at<=?`,
          project,
          c.now,
        )
      const h = history(
        c,
        {
          project,
          limit: a.limit,
          ...(a.after !== undefined ? { after: a.after } : {}),
        },
        true,
      )
      return {
        project,
        org: c.actor.org,
        actor: c.actor.actor,
        expires: c.actor.expires,
        active: p.status === 'active' && !c.policy.pause,
        permissions: c.actor.permissions,
        assigned,
        ready: p.status === 'active' && !c.policy.pause ? pending.n : 0,
        cursor: a.after === undefined ? (h.items[0]?.seq ?? 0) : h.cursor,
        more: h.more,
        changes: h.items.map((x) => [x.seq, x.kind, x.ref]),
        now: c.now,
      }
    }
    case 'projects':
    case 'work':
    case 'sessions':
    case 'handoffs':
    case 'notes':
    case 'suites':
    case 'runs':
    case 'agents':
      return lists(c, op, input)
    case 'events':
      return history(c, input)
    case 'task':
    case 'brief': {
      const a = parse(z.strictObject({ id }), input),
        t = c.task(a.id)
      const { pinned, ready } = c.inputs(t)
      if (t.skill === readerSkill) {
        const job = c.must('SELECT rule,due,reason,last,summary FROM reader_jobs WHERE task=?', t.id)
        t.reader = {
          ...job,
          rule: JSON.parse(job.rule),
          summary: job.summary ? JSON.parse(job.summary) : null,
        }
      }
      if (t.skill === builtinSkill) {
        const details = c.must('SELECT config,due,reason,last,summary FROM processors WHERE task=?', t.id)
        t.builtin = {
          rule: JSON.parse(details.config),
          due: details.due,
          reason: details.reason,
          last: details.last,
          summary: details.summary ? JSON.parse(details.summary) : null,
        }
      }
      const waiting =
        t.resources && t.state === 'queued'
          ? c.query(
              'SELECT task,resource FROM active_resources WHERE project=? AND resource IN (SELECT value FROM json_each(?)) ORDER BY resource',
              t.project,
              JSON.stringify(t.resources),
            )
          : []
      const cp = c.query(
        'SELECT * FROM checkpoints WHERE task=? ORDER BY created DESC,rowid DESC LIMIT ?',
        a.id,
        op === 'brief' ? 1 : 30,
      )
      const inFlight = c.one(
        "SELECT id,state FROM tool_calls WHERE task=? AND state IN ('started','unknown') LIMIT 1",
        t.id,
      )
      if (op === 'brief')
        return {
          id: t.id,
          ...(t.builtin ? { builtin: t.builtin } : {}),
          state: t.state,
          version: t.version,
          title: t.title,
          acceptance: t.acceptance,
          brief: t.brief,
          session: t.session,
          checkpoint: cp[0] ?? null,
          ...(inFlight ? { tool: inFlight } : {}),
          proof: t.result,
          inputs: pinned,
          ...(waiting.length ? { waiting } : {}),
        }
      const checkResult = t.result ? reproduction(c, t.result) : null
      const sessions = c.query(
        'SELECT id,actor,agent_name,state,expires,updated,tokens,cents,EXISTS(SELECT 1 FROM reproduction_attempts x WHERE x.session=sessions.id) witness FROM sessions WHERE task=? ORDER BY created DESC,rowid DESC LIMIT 25',
        a.id,
      )
      const proofs = c.query(
        'SELECT id,created,suite,suite_version,verdict,revision FROM runs WHERE task=? ORDER BY created DESC,rowid DESC LIMIT 25',
        a.id,
      )
      const reviews = c.query(
        'SELECT * FROM reviews WHERE task=? ORDER BY created DESC,rowid DESC LIMIT 25',
        a.id,
      )
      const contributed =
        (t.skill === readerSkill &&
          !!c.one('SELECT 1 FROM reader_sponsors WHERE task=? AND actor=?', t.id, c.actor.actor)) ||
        !!c.one(
          'SELECT 1 FROM sessions WHERE task=? AND (actor=? OR contributor=?) LIMIT 1',
          t.id,
          c.actor.actor,
          c.actor.actor,
        )
      return {
        ...t,
        workflow: taskWorkflow(c, t.id),
        labels: {
          tasks: Object.fromEntries(
            c
              .query(
                'SELECT t.id,t.title FROM edges e JOIN tasks t ON t.id=e.requires WHERE e.task=?',
                t.id,
              )
              .map((r) => [r.id, r.title]),
          ),
          notes: Object.fromEntries(
            c
              .query(
                'SELECT n.id,n.title FROM inputs i CROSS JOIN notes n ON i.note=n.id AND n.version=(SELECT max(version) FROM notes WHERE id=i.note) WHERE i.task=? AND n.project=?',
                t.id,
                t.project,
              )
              .map((r) => [r.id, r.title]),
          ),
        },
        dependents: c.query(
          'SELECT t.id,t.title,t.state FROM edges e JOIN tasks t ON t.id=e.task WHERE e.requires=? ORDER BY t.priority DESC,t.updated DESC LIMIT 25',
          t.id,
        ),
        inputs: pinned,
        dependenciesReady: ready,
        ...(inFlight ? { tool: inFlight } : {}),
        waiting,
        sessions,
        checkpoints: cp,
        proofs,
        reviews,
        reproduction: checkResult,
        canReview: c.human && !contributed && t.state === 'review',
        canAccept:
          c.human &&
          !contributed &&
          t.state === 'review' &&
          (!checkResult || checkResult.outcome === 'matched'),
      }
    }
    case 'changes':
      return changes(c, input)
    case 'change':
      return change(c, input)
    case 'change.policy':
      return readRules(c, input)
    case 'note': {
      const a = parse(
        z.strictObject({ id, version: version.optional(), before: version.optional() }),
        input,
      )
      const note = noteFor(c, a.id, a.version)
      return {
        ...note,
        ...(note.project
          ? {
              locations: locations(c, note.project, note.id),
              attributes: JSON.parse(
                c.one('SELECT details FROM library_attributes WHERE note=?', note.id)?.details || 'null',
              ),
              contentHash: digest(note.body),
              rules: rules(c, note.project),
              pending: c.must(
                "SELECT count(*) n FROM proposal_edits e JOIN proposals r ON r.id=e.proposal WHERE e.note=? AND r.state IN ('open','approved')",
                note.id,
              ).n,
            }
          : {}),
        history: c.query(
          'SELECT version,digest,created,author FROM notes WHERE id=? AND (? IS NULL OR version<?) ORDER BY version DESC LIMIT 50',
          a.id,
          a.before ?? null,
          a.before ?? null,
        ),
      }
    }
    case 'suite': {
      const a = parse(z.strictObject({ project: id, slug, version: version.optional() }), input)
      return resolveSuite(c, a.project, a.slug, a.version)
    }
    case 'result.page':
      return resultPage(c, input, (run) => read(c, 'attestation', { id: run })!)
    case 'connection.proof':
      return connectionProof(c, input)
    case 'proof.key': {
      parse(z.strictObject({}), input)
      return { org: c.actor.org }
    }
    case 'attestation':
    case 'proof':
    case 'run': {
      const a = parse(z.strictObject({ id }), input)
      const r = c.must('SELECT * FROM runs WHERE id=?', a.id)
      c.projectFilter(r.project)
      const head = r.task ? c.task(r.task) : null
      const edition = r.suite
        ? c.must('SELECT max(version) v FROM suites WHERE project=? AND slug=?', r.project, r.suite).v
        : null
      const record = JSON.parse(r.body)
      const review = c.one('SELECT * FROM reviews WHERE run=?', a.id) ?? null
      const current = (!head || head.result === a.id) && edition === r.suite_version
      const accepted = !!(head && current && head.state === 'accepted')
      const record_digest = digest(canonical(record))
      const decision_digest = review ? digest(canonical(review)) : null
      const replication = record.requirement?.reproduction ? reproduction(c, a.id) : null
      const reproduced = replication?.outcome === 'matched' && replication.observed === record.output_digest
      const replicationProof = record.requirement?.reproduction
        ? {
            reproduction_required: true,
            reproduced,
            reproduction_digest: replication ? digest(canonical(replication)) : null,
          }
        : {}
      let claims: Row | undefined
      if (op !== 'run') {
        claims = {
          org: c.actor.org,
          project: r.project,
          run: r.id,
          task: r.task,
          assignment: r.session,
          agent: r.actor,
          latest_suite_revision: edition,
          source: r.subject,
          revision: r.revision,
          output_digest: record.output_digest,
          record_digest,
          decision_digest,
          ...replicationProof,
          suite: r.suite,
          suite_revision: r.suite_version,
          suite_digest: record.suite_digest,
          inputs_digest: record.inputs ? digest(canonical(record.inputs)) : null,
          requirement_digest: record.requirement_digest ?? null,
          grade: r.verdict,
          basis: record.basis,
          current,
          accepted,
          independent: !!(accepted && review?.decision === 'accept'),
          decision: review?.decision ?? null,
          checked_at: r.created,
          as_of: c.now,
        }
        if (op === 'proof') return claims
      }
      const full = {
        ...record,
        project: r.project,
        task: r.task,
        session: r.session,
        author: r.actor,
        ...(r.task ? { artifact: JSON.parse(r.artifact) } : {}),
        review,
        ...(record.requirement?.reproduction ? { reproduction: replication } : {}),
        decision_digest,
        record_digest,
        accepted,
        current,
        latest_suite_revision: edition,
      }
      return claims ? { claims, record: full } : full
    }
    case 'graph.trace':
      return traceGraph(c, input)
    case 'graph.links':
      return graphLinks(c, input)
    case 'graph': {
      const a = parse(
        z.strictObject({
          project: id,
          root: id.optional(),
          projection: z.boolean().default(false),
          after: id.optional(),
          limit: pageSize,
          offset: after,
          at: z.number().int().nonnegative().safe().optional(),
        }),
        input,
      )
      const cursor = graphCursor(c, a.project, a.at)
      check(
        a.projection ? !a.root && !a.offset && (!a.after || a.at !== undefined) : !a.after,
        400,
        'invalid_cursor',
        'Resume a metadata projection with the task ID and its snapshot.',
      )
      const start = a.after
        ? c.must('SELECT rowid AS pos FROM tasks WHERE id=? AND project=?', a.after, a.project).pos
        : 0
      if (a.root)
        check(c.task(a.root).project === a.project, 404, 'not_found', 'Select work from the same project.')
      const where = a.root
        ? `WITH RECURSIVE impact(id) AS (SELECT ? UNION SELECT e.task FROM edges e JOIN impact i ON i.id=e.requires) `
        : ''
      const rows = a.projection
        ? c.query(
            'SELECT id,state,version,unmet,priority FROM tasks WHERE project=? AND rowid>? ORDER BY rowid LIMIT ?',
            a.project,
            start,
            a.limit + 1,
          )
        : c.query(
            `${where}SELECT t.id,t.title,t.state,t.result,t.version,t.source,t.suite,t.unmet,t.skill,t.priority,t.deadline FROM tasks t
    WHERE t.project=? ${a.root ? 'AND t.id IN (SELECT id FROM impact)' : ''} ORDER BY t.rowid LIMIT ? OFFSET ?`,
            ...(a.root ? [a.root] : []),
            a.project,
            a.limit + 1,
            a.offset,
          )
      const data = page(rows, a)
      const keys = jsonIds(data.items)
      return {
        ...data,
        ...(a.projection ? { next: data.next === null ? null : data.items.at(-1)?.id } : {}),
        cursor,
        project: a.project,
        edges: c.query(
          'SELECT task,requires FROM edges WHERE task IN (SELECT value FROM json_each(?))',
          keys,
        ),
        inputs: c.query(
          'SELECT task,note,(SELECT max(version) FROM notes n WHERE n.id=i.note) version FROM inputs i WHERE task IN (SELECT value FROM json_each(?))',
          keys,
        ),
        proofs: c.query(
          `SELECT t.id task,r.id,r.suite_version,r.verdict${a.projection ? '' : ',r.created'} FROM json_each(?) k CROSS JOIN tasks t ON t.id=k.value JOIN runs r ON t.result=r.id`,
          keys,
        ),
      }
    }
    case 'analytics': {
      const a = parse(
        z.strictObject({ project: id.optional(), days: z.number().int().min(1).max(90).default(14) }),
        input,
      )
      const p = c.projectFilter(a.project)
      const since = new Date(c.now - (a.days - 1) * 86400000).toISOString().slice(0, 10)
      const series = c.query(
        `SELECT day,event,sum(count) n FROM activity_bins WHERE day>=? AND (? IS NULL OR project=?) GROUP BY day,event ORDER BY day`,
        since,
        p,
        p,
      )
      const usage = c.must(
        `SELECT coalesce(sum(tokens),0) tokens,coalesce(sum(cents),0) cents FROM expenses WHERE at>=? AND (? IS NULL OR project=?)`,
        Date.parse(since),
        p,
        p,
      )
      return { since, until: c.day, timezone: 'UTC', series, usage, now: c.now }
    }
  }
}
function jsonIds(rows: Row[]) {
  return JSON.stringify(rows.map((r) => r.id))
}
