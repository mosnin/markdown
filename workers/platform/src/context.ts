import type { ObservationKey } from './observation-key'
import {
  check,
  digest,
  newId,
  canonical,
  json,
  policy,
  type Policy,
  type Sql,
  type Atom,
  type Row,
  type Principal,
  type Capability,
} from './model'

export class Context {
  readonly policy: Policy
  readonly day: string
  changes: { project: string | null; privateTo: string | null; seq: number }[] = []
  constructor(
    readonly db: Sql,
    readonly actor: Principal,
    readonly now: number,
    readonly request: string,
    readonly observer?: ObservationKey,
  ) {
    this.day = new Date(now).toISOString().slice(0, 10)
    this.policy = policy.parse(this.setting('policy').data)
  }
  query<T extends Row = Row>(s: string, ...args: Atom[]) {
    return this.db.query<T>(s, ...args)
  }
  one(s: string, ...args: Atom[]): Row | undefined {
    return this.query(s, ...args)[0]
  }
  must(s: string, ...args: Atom[]): Row {
    const row = this.one(s, ...args)
    check(row, 404, 'not_found', 'This item is not available in this workspace.')
    return row
  }
  get human() {
    return this.actor.kind === 'person' && this.actor.browser
  }
  get manager() {
    return this.human && ['admin', 'owner'].includes(this.actor.role)
  }
  get principal() {
    return this.actor.sponsor || this.actor.actor
  }
  permit(permission: Capability) {
    check(
      this.actor.permissions.includes(permission),
      403,
      'scope_required',
      'This operation requires ' + permission + ' access.',
    )
  }
  requireHuman() {
    check(this.human, 403, 'human_required', 'Open Poggle with Admetos to do this.')
  }
  requireManager() {
    check(this.manager, 403, 'manager_required', 'An Admetos workspace owner or admin must do this.')
  }
  projectFilter(project?: string) {
    check(
      !project || !this.actor.project || this.actor.project === project,
      404,
      'not_found',
      'This project is not available.',
    )
    return this.actor.project || project || null
  }
  project(project: string, active = false) {
    this.projectFilter(project)
    const row = this.must('SELECT * FROM projects WHERE id=?', project)
    if (active) check(row.status === 'active', 409, 'project_inactive', 'Resume this project first.')
    return row
  }
  task(id: string) {
    const row = this.must(
      'SELECT t.*,EXISTS(SELECT 1 FROM task_reproduction x WHERE x.task=t.id) reproduce,(SELECT r.resources FROM task_resources r WHERE r.task=t.id) resource_names FROM tasks t WHERE t.id=?',
      id,
    )
    this.projectFilter(row.project)
    if (row.resource_names) row.resources = JSON.parse(row.resource_names)
    delete row.resource_names
    return row
  }
  setting(id: string) {
    const row = this.one('SELECT value,rev FROM meta WHERE id=?', id)
    return { data: row ? JSON.parse(row.value) : {}, version: row?.rev ?? 0 }
  }
  set(id: string, data: unknown, expected: number) {
    this.expected(this.setting(id).version, expected)
    this.query(
      'INSERT INTO meta(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,rev=rev+1',
      id,
      json(data),
    )
    return { data, version: expected + 1 }
  }
  expected(current: number, expected: number) {
    check(
      expected === current,
      409,
      'conflict',
      'This item changed. Read the latest revision before saving.',
      { version: current },
    )
  }
  event(
    kind: string,
    ref: string,
    project: string | null,
    detail: Row = {},
    privateTo: string | null = null,
  ) {
    const row = this.must(
      `INSERT INTO events(project,private_to,actor,name,kind,ref,detail,created,request)
    VALUES(?,?,?,?,?,?,?,?,?) RETURNING seq`,
      project,
      privateTo,
      this.actor.actor,
      this.actor.name,
      kind,
      ref,
      json(detail),
      this.now,
      this.request,
    )
    this.changes.push({ project, privateTo, seq: row.seq })
    if (project && !privateTo)
      this.query(
        `INSERT INTO activity_bins(day,project,event,count) VALUES(?,?,?,1)
    ON CONFLICT(day,project,event) DO UPDATE SET count=count+1`,
        this.day,
        project,
        kind,
      )
    if (kind === 'work.accepted' || kind === 'review.accept') {
      const done = this.one(
        "SELECT r.id,r.workflow,r.revision,r.number,r.total FROM workflow_steps n JOIN workflow_runs r ON r.id=n.instance WHERE n.task=? AND r.state='complete'",
        ref,
      )
      if (done) this.event('workflow.complete', done.id, project, done)
    }
    return row.seq
  }
  inputs(t: Row) {
    const prerequisites = this.query(
      `SELECT t.id,t.version,t.result,t.state FROM edges e CROSS JOIN tasks t ON t.id=e.requires WHERE e.task=? ORDER BY e.requires`,
      t.id,
    )
    // Drive both joins from the bounded dependency set. SQLite can
    // otherwise enumerate every revision in a large project per claim.
    const notes = this.query(
      `SELECT n.id,n.version,n.digest FROM inputs i CROSS JOIN notes n ON n.id=i.note
   AND n.version=(SELECT max(version) FROM notes WHERE id=i.note)
   WHERE i.task=? AND n.project=? ORDER BY i.note`,
      t.id,
      t.project,
    )
    const standard = t.suite
      ? this.one(
          'SELECT id,slug,version,digest FROM suites WHERE project=? AND slug=? ORDER BY version DESC LIMIT 1',
          t.project,
          t.suite,
        )
      : null
    const pinned = {
      prerequisites,
      notes,
      standard: standard || null,
      ...(t.resources ? { resources: t.resources } : {}),
    }
    return {
      pinned,
      digest: digest(canonical(pinned)),
      ready: (!t.suite || !!standard) && prerequisites.every((p) => p.state === 'accepted' && p.result),
    }
  }
  // Descendants are named by immutable dependency edges. An invalidation, assignment
  // cancellation, and receipt are committed in the same transaction as the source.
  invalidate(
    source: {
      project: string
      task?: string
      note?: string
      notes?: string[]
      suite?: string
      workflowRun?: string
    },
    reason: string,
  ) {
    // Keep the entire fan-out in SQLite. Materializing tens of thousands of
    // ids as two JSON bindings can exceed the per-value size for a DO.
    const { project, task, note, notes, suite, workflowRun } = source
    const from = workflowRun
      ? 'SELECT task FROM workflow_steps WHERE instance=?'
      : task
        ? 'SELECT task FROM edges WHERE requires=?'
        : note
          ? 'SELECT task FROM inputs WHERE note=?'
          : notes
            ? 'SELECT task FROM inputs WHERE note IN (SELECT value FROM json_each(?))'
            : suite
              ? 'SELECT id FROM tasks WHERE project=? AND suite=?'
              : null
    const values = workflowRun
      ? [workflowRun]
      : task
        ? [task]
        : note
          ? [note]
          : notes
            ? [json(notes)]
            : suite
              ? [project, suite]
              : []
    // An issued workflow is a single approved set of pinned inputs. Stop
    // the entire affected instance, including parallel branches. Never
    // enqueue its old tasks again against an unapproved revision.
    const hasFlows = !!this.one('SELECT 1 FROM workflow_steps LIMIT 1')
    const siblings = hasFlows
      ? ' UNION SELECT s.task FROM impact a JOIN workflow_steps n ON n.task=a.id JOIN workflow_steps s ON s.instance=n.instance'
      : ''
    const scope = from
      ? `WITH RECURSIVE impact(id) AS (${from} UNION SELECT e.task FROM edges e JOIN impact a ON a.id=e.requires${siblings}) `
      : ''
    const filter = from ? 'id IN (SELECT id FROM impact) AND ' : ''
    // Keep equality scoping, but leave SQLite free to drive a small dependency
    // edit by its primary keys instead of walking the whole project index.
    const target = `${filter} ${from ? '+' : ''}project=? AND state<>'cancelled'`
    if (task && !this.one('SELECT 1 FROM edges WHERE requires=? LIMIT 1', task)) return 0
    const stats = this.must(
      `${scope}SELECT count(*) n,min(id) first ${hasFlows ? ',count(ws.instance) stopped,min(ws.instance) instance,count(distinct ws.instance) runs' : ''} FROM tasks ${hasFlows ? 'LEFT JOIN workflow_steps ws ON ws.task=tasks.id' : ''} WHERE ${target}`,
      ...values,
      project,
    )
    if (!stats.n) return 0
    // Session changes are independent of task state. Include witness sessions.
    if (this.one("SELECT 1 FROM sessions WHERE project=? AND state='active' LIMIT 1", project)) {
      this.query(
        `${scope}UPDATE sessions SET state='superseded',updated=? WHERE ${from ? '+' : ''}project=? AND state='active'
      ${from ? 'AND task IN (SELECT id FROM impact)' : ''}`,
        ...values,
        this.now,
        project,
      )
    }
    const state = hasFlows
      ? "CASE WHEN id IN (SELECT task FROM workflow_steps) THEN 'cancelled' ELSE 'queued' END"
      : "'queued'"
    this.query(
      `${scope}UPDATE tasks SET state=${state},session=NULL,assignee=NULL,result=NULL,attempts=0,
      version=version+1,updated=?,ready_at=?,reason=? WHERE ${target}`,
      ...values,
      this.now,
      this.now,
      reason,
      project,
    )
    if (stats.stopped && !workflowRun)
      this.event('workflow.invalidated', stats.instance, project, {
        runs: stats.runs,
        tasks: stats.stopped,
        reason,
      })
    const reopened = stats.n - (stats.stopped || 0)
    if (reopened) this.event('work.reopened', task || stats.first, project, { count: reopened, reason })
    return stats.n as number
  }
  lease(t: Row, session: string) {
    const s = this.must('SELECT * FROM sessions WHERE id=? AND task=?', session, t.id)
    check(s.actor === this.actor.actor, 403, 'not_owner', 'This assignment belongs to another worker.')
    check(
      t.session === s.id && t.state === 'active' && s.state === 'active' && s.expires > this.now,
      409,
      'lease_lost',
      'This assignment ended. Retrieve the current handoff.',
    )
    check(
      s.input_digest === this.inputs(t).digest,
      409,
      'inputs_changed',
      'Inputs changed. Retrieve a fresh assignment.',
    )
    return s
  }
  expire(limit = 40) {
    const due = this.query(
      `SELECT s.id,s.task,s.project,t.attempts,t.max_attempts,t.session FROM sessions s JOIN tasks t ON t.id=s.task
   WHERE s.state='active' AND s.expires<=? ORDER BY s.expires LIMIT ?`,
      this.now,
      limit,
    )
    for (const s of due) {
      this.query("UPDATE sessions SET state='expired',updated=? WHERE id=?", this.now, s.id)
      if (s.session !== s.id) {
        // A separate reproduction session never owns or requeues the primary task.
        this.event('reproduction.expired', s.task, s.project, { session: s.id })
        continue
      }
      const state = s.attempts >= s.max_attempts ? 'blocked' : 'queued'
      this.query(
        `UPDATE tasks SET state=?,reason='Lease expired',session=NULL,assignee=NULL,ready_at=?,updated=?,version=version+1 WHERE id=?`,
        state,
        this.now,
        this.now,
        s.task,
      )
      this.event('session.expired', s.task, s.project, { session: s.id, state })
    }
    return due.length
  }
  // Both the lease selector and planning use the same unsettled holds.
  headroom(p: Row) {
    const budget = this.budget()
    const active = this.one(
      "SELECT active count,cents+(SELECT coalesce(sum(s.reserved_cents-s.cents),0) FROM reader_pending r CROSS JOIN sessions s ON s.id=r.session WHERE r.project=scope AND s.state<>'active') reserved FROM reservations_live WHERE scope=?",
      p.id,
    ) ?? { count: 0, reserved: 0 }
    const free = Math.min(this.policy.maxActive - budget.active, p.max_active - active.count)
    const remaining = p.budget ? Math.max(0, p.budget - p.spent - active.reserved) : null
    const cents = remaining === null ? budget.cents : Math.min(remaining, budget.cents ?? Infinity)
    return { budget, cents, free }
  }
  capacity(p: Row, limit: number) {
    check(!this.policy.pause, 409, 'dispatch_paused', 'New assignments are paused by the workspace.')
    const { budget, cents, free } = this.headroom(p)
    const mine = this.must(
      "SELECT count(*) count FROM sessions WHERE actor=? AND state='active'",
      this.actor.actor,
    )
    const count = Math.min(free, this.policy.maxPerActor - mine.count, limit)
    return { budget, cents, count }
  }
  reserve(t: Row, attempt: number, name: string, inputs: Row, hash: string) {
    const session = newId('ses')
    const expires = Math.min(this.now + this.policy.leaseSeconds * 1000, this.actor.expires)
    check(expires > this.now + 2000, 401, 'reauthorize', 'Renew access before claiming work.')
    this.query(
      `INSERT INTO sessions(id,project,task,actor,agent_name,contributor,state,expires,created,updated,reserved_tokens,reserved_cents,input_digest,inputs,attempt)
       VALUES(?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?)`,
      session,
      t.project,
      t.id,
      this.actor.actor,
      name,
      this.principal,
      expires,
      this.now,
      this.now,
      t.tokens,
      t.cents,
      hash,
      json(inputs),
      attempt,
    )
    if (this.actor.subject)
      this.query('INSERT INTO session_subjects VALUES(?,?)', session, this.actor.subject)
    return { session, expires }
  }
  budget() {
    const active = this.must("SELECT active count,tokens,cents FROM reservations_live WHERE scope=''")
    // Cancelling a task cannot recall a request that has already left the
    // workspace. Keep the reservation until settlement, even after lease loss.
    const waiting = this.must(`SELECT coalesce(sum(s.reserved_tokens-s.tokens),0) tokens,
      coalesce(sum(s.reserved_cents-s.cents),0) cents FROM reader_pending r CROSS JOIN sessions s ON s.id=r.session WHERE s.state<>'active'`)
    active.tokens += waiting.tokens
    active.cents += waiting.cents
    const used = this.one('SELECT tokens,cents FROM usage WHERE day=?', this.day) || { tokens: 0, cents: 0 }
    return {
      active: active.count,
      used,
      reserved: { tokens: active.tokens, cents: active.cents },
      tokens: this.policy.dailyTokens
        ? Math.max(0, this.policy.dailyTokens - used.tokens - active.tokens)
        : null,
      cents: this.policy.dailyCents
        ? Math.max(0, this.policy.dailyCents - used.cents - active.cents)
        : null,
    }
  }
  // Usage reports are cumulative for a lease. Replays cannot double charge.
  account(t: Row, s: Row, usage?: { tokens: number; cents: number }, final = false, usageDay = this.day) {
    if (!usage) return
    check(
      usage.tokens >= s.tokens && usage.cents >= s.cents,
      409,
      'usage_regressed',
      'Usage totals cannot decrease.',
    )
    check(
      usage.tokens <= s.reserved_tokens && usage.cents <= s.reserved_cents,
      409,
      'reservation_exceeded',
      'This report exceeds the assignment reservation. Stop and request a revised budget.',
    )
    const tokens = usage.tokens - s.tokens,
      cents = usage.cents - s.cents
    // A final, explicitly reported zero delta is a valid settlement. An
    // absent usage input remains unknown, including at submission.
    if (!tokens && !cents && !final) return
    this.query('UPDATE sessions SET tokens=?,cents=? WHERE id=?', usage.tokens, usage.cents, s.id)
    this.query('UPDATE projects SET spent=spent+? WHERE id=?', cents, t.project)
    this.query(
      `INSERT INTO usage(day,tokens,cents) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens,cents=cents+excluded.cents`,
      usageDay,
      tokens,
      cents,
    )
    const expense = crypto.randomUUID()
    this.query(
      'INSERT INTO expenses VALUES(?,?,?,?,?,?)',
      expense,
      this.now,
      t.project,
      t.id,
      tokens,
      cents,
    )
    return expense
  }
}
