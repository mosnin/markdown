// An approved processor can only read this task's immutable, project-scoped
// inputs. Claim, bounded computation, usage, evidence and completion commit
// together. No remote call, credential or application code crosses this path.
import {
  builtinActor,
  builtinSkill,
  computeBuiltin,
  InputProblem,
  type Builtin,
  type Material,
} from '../shared/builtin'
import { Context } from './context'
import { Problem, check, digest, canonical, json, newId, type Row } from './model'
import { claim, step } from './work'
import { processorClock } from './builtin-schema'
const dayMs = 86400000
function material(c: Context, lease: Row, rule: Builtin): Material {
  const documents: Material['documents'] = [],
    results: Material['results'] = []
  if (rule.input === 'sources') {
    for (const [id, version, hash] of lease.notes) {
      const d = c.must(
        'SELECT title,body,source,digest FROM notes WHERE project=? AND id=? AND version=?',
        c.actor.project!,
        id,
        version,
      )
      check(
        hash === d.digest &&
          hash === digest(canonical({ title: d.title, body: d.body, source: d.source ?? null })),
        409,
        'source_changed',
        'Recheck the source revision.',
      )
      documents.push({ id, version, digest: hash, body: d.body })
    }
  } else {
    for (const [task, id] of lease.prerequisites) {
      const r = c.must(
        `SELECT r.artifact,r.body FROM tasks t JOIN runs r ON t.id=r.task AND r.id=t.result
      WHERE t.state='accepted' AND t.project=? AND t.id=? AND t.result=?`,
        c.actor.project!,
        task,
        id,
      )
      const artifact = JSON.parse(r.artifact)
      check(
        digest(canonical(artifact)) === JSON.parse(r.body).output_digest,
        409,
        'result_changed',
        'Recheck the accepted output.',
      )
      if (!Object.hasOwn(artifact, 'output') || artifact.outputs)
        throw new InputProblem('missing_result', 'Use one output per prerequisite.')
      results.push({ id, output: artifact.output })
    }
  }
  return { documents, results }
}
function hold(c: Context, job: Row, reason: string, delay: number) {
  c.query('UPDATE processors SET due=?,reason=? WHERE task=?', c.now + delay, reason, job.task)
}
function processOne(system: Context, job: Row) {
  const actor = {
    ...system.actor,
    actor: builtinActor,
    name: 'Poggle processor',
    project: job.project,
    kind: 'agent' as const,
    role: 'agent' as const,
    expires: system.now + 60000,
    sponsor: job.approver,
    permissions: ['read', 'work'] as ('read' | 'work')[],
  }
  const c = new Context(system.db, actor, system.now, newId('processor'))
  const rule = JSON.parse(job.config) as Builtin
  check(
    c.policy.allowAgents && !c.policy.pause && c.policy.builtinsPerDay > 0,
    409,
    'policy_changed',
    'Check workspace policy.',
  )
  check(
    job.skill === builtinSkill &&
      job.running === 'running' &&
      job.approver &&
      canonical(JSON.parse(job.step).builtin) === job.config,
    409,
    'processor_changed',
    'Check the approved step definition.',
  )
  const reply = claim(c, { task: job.task, project: job.project })
  const lease = reply.leases[0]
  if (!lease) {
    hold(c, job, reply.reason ?? 'waiting', Math.max(5, reply.afterSeconds ?? 10) * 1000)
    return []
  }
  const { starts } = c.must(
    'INSERT INTO processor_usage(day,starts) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET starts=starts+1 RETURNING starts',
    c.day,
  )
  check(starts <= c.policy.builtinsPerDay, 409, 'processor_limit', 'Check the daily limit.')
  if (starts === c.policy.builtinsPerDay)
    c.query('UPDATE processor_gate SET resume=? WHERE id=1', (Math.floor(c.now / dayMs) + 1) * dayMs)
  const identity = { session: lease.session, task: lease.task, usage: { tokens: 0, cents: 0 } }
  let report: Row, summary: Row
  try {
    const input = material(c, lease, rule)
    const { output, ...stats } = computeBuiltin(rule, input)
    summary = { rule, ...stats }
    report = {
      ...identity,
      action: 'submit',
      progress: 'Processed ' + stats.examined + ' entries. Selected ' + stats.selected + '.',
      artifact: { output },
    }
  } catch (e) {
    if (!(e instanceof InputProblem)) throw e
    summary = { rule, problem: e.code }
    report = {
      ...identity,
      action: 'block',
      progress: 'The approved operation could not establish a result.',
      next: e.message,
    }
  }
  c.query('UPDATE processors SET last=?,summary=? WHERE task=?', lease.session, json(summary), lease.task)
  const answer = step(c, report)
  check('state' in answer, 500, 'processor_error', 'The step did not finish.')
  const authority = digest(
    canonical({
      actor: builtinActor,
      org: c.actor.org,
      project: job.project,
      session: lease.session,
      approver: job.approver,
    }),
  )
  const fingerprint = digest(canonical({ op: 'work.step', input: report, authority }))
  c.query(
    'INSERT INTO requests VALUES(?,?,?,?,?,?)',
    builtinActor,
    c.request,
    authority,
    fingerprint,
    json(answer),
    c.now,
  )
  c.event(answer.state === 'blocked' ? 'processor.blocked' : 'processor.finished', job.task, job.project, {
    operation: rule.kind,
    session: lease.session,
    run: answer.run ?? null,
    state: answer.state,
  })
  return c.changes
}
export function processorStatus(c: Context) {
  const used = c.one('SELECT starts FROM processor_usage WHERE day=?', c.day)?.starts ?? 0
  const { resume } = c.must('SELECT resume FROM processor_gate WHERE id=1')
  return {
    used,
    daily: c.policy.builtinsPerDay,
    enabled: resume !== null,
    resume: resume > c.now ? resume : null,
  }
}
export function advanceProcessors(c: Context) {
  if (!c.policy.builtinsPerDay || !c.policy.allowAgents || c.policy.pause) return
  for (let i = 0; i < 8; i++) {
    const due = c.one(`SELECT ${processorClock} due`)?.due
    if (due == null || due > c.now) break
    const job = c.one(
      `SELECT b.*,t.skill,w.approver,w.state running,json_extract(v.definition,'$.steps['||s.position||']') step
      FROM processors b INDEXED BY processor_clock CROSS JOIN tasks t CROSS JOIN workflow_steps s CROSS JOIN workflow_runs w CROSS JOIN workflow_versions v
      WHERE b.due<=? AND t.id=b.task AND s.task=b.task AND w.id=s.instance AND v.workflow=w.workflow AND v.revision=w.revision
      ORDER BY b.due,b.task LIMIT 1`,
      c.now,
    )
    if (!job) break
    const already = c.one('SELECT starts FROM processor_usage WHERE day=?', c.day)?.starts ?? 0
    if (already >= c.policy.builtinsPerDay) {
      c.query('UPDATE processor_gate SET resume=? WHERE id=1', (Math.floor(c.now / dayMs) + 1) * dayMs)
      break
    }
    try {
      c.changes.push(...c.db.transaction(() => processOne(c, job)))
    } catch (e) {
      // Isolate infrastructure errors from unrelated receipts and clocks.
      // No claim escaped the aborted transaction. Stop until a lead retries.
      c.db.transaction(() => {
        const reason = e instanceof Problem ? e.code : 'processor_error'
        c.query(
          "UPDATE tasks SET state='blocked',reason=?,version=version+1,updated=? WHERE id=? AND skill=? AND state='queued'",
          'Built-in step stopped. Review this step before retrying.',
          c.now,
          job.task,
          builtinSkill,
        )
        c.query('UPDATE processors SET due=NULL,reason=? WHERE task=?', reason, job.task)
        c.event('processor.blocked', job.task, job.project, { reason })
      })
    }
  }
}
