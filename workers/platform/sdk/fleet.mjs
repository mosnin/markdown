// Bounded, crash-aware Node host. Callbacks and policies come exclusively
// from the host. No polling daemon, arbitrary code, or model credentials.
import { Poggle, PoggleError, digestJson, leaseRunner, submittedClaims } from './client.mjs'
import { validTeam } from './mcp.mjs'
import { skillCoverage } from '../shared/skill-coverage.ts'
import { expandGroups, validGroups, fleetProfileDigest } from '../shared/fleet-profile.ts'
export { fleetProfileDigest }
import { openJournal } from './journal.mjs'
import { recoveryHints } from './errors.mjs'
export { inspectFleet } from './journal.mjs'

const requireThat = (v, code) => {
  if (!v) throw new PoggleError(code)
}
const bounds = (v, low, high) => Number.isSafeInteger(v) && v >= low && v <= high
const name = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v)
const identity = (v) => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,127}$/.test(v)
const hash = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
// A profile exported by Settings is inert data. It cannot set the
// destination, grant, executor, journal path, pin, or recovery decisions.
function profileOptions(input, client) {
  const mixed = input?.type === 'poggle.fleet.v2'
  requireThat(
    (mixed || input?.type === 'poggle.fleet.v1') &&
      !!input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).every((k) =>
        [
          'type',
          'org',
          'project',
          'transport',
          'observe',
          'team',
          'profile',
          ...(mixed ? ['groups'] : ['skill', 'slots']),
          'suite',
          'maxJobs',
          'maxWallMs',
        ].includes(k),
      ),
    'invalid_profile',
  )
  if (client)
    requireThat(
      input.org === client.org &&
        input.project === client.project &&
        input.transport === client.transport &&
        input.team === (client.team ?? null),
      'scope_changed',
    )
  requireThat(
    (!Object.hasOwn(input, 'observe') || (input.observe === 'attached' && input.transport === 'api')) &&
      identity(input.org) &&
      identity(input.project) &&
      (input.transport === 'admetos'
        ? validTeam(input.team)
        : ['api', 'mcp'].includes(input.transport) && input.team === null),
    'invalid_profile',
  )
  const { profile, skill, suite, maxJobs, maxWallMs } = input
  requireThat(
    mixed ? validGroups(input.groups) : name(skill) && bounds(input.slots, 1, 128),
    'invalid_profile',
  )
  const groups = mixed ? input.groups : [{ skills: [skill], slots: input.slots }]
  const sequence = expandGroups(groups)
  const slots = sequence.length
  requireThat(
    name(profile) &&
      name(suite?.slug) &&
      hash(suite.digest) &&
      Object.keys(suite).length === 2 &&
      bounds(slots, 1, 128) &&
      bounds(maxJobs, slots, 50000) &&
      bounds(maxWallMs, 1000, 86400000),
    'invalid_profile',
  )
  return {
    profile,
    ...(input.observe === 'attached' ? { observe: 'attached' } : {}),
    slots: sequence.map((i) => ({ skills: [...groups[i].skills] })),
    match: { suites: [{ slug: suite.slug, digest: suite.digest }] },
    maxJobs,
    maxWallMs,
  }
}

export function fleetOptions(client, input) {
  requireThat(client instanceof Poggle, 'invalid_profile')
  return profileOptions(input, client)
}
// A local qualification question only. No lookup, grant or assumption about
// active jobs. Return counts without echoing any task or skill name.
export async function fleetCoverage(input, { profilePin, summary = false } = {}) {
  const copy = structuredClone(input)
  const config = profileOptions(copy)
  const digest = await fleetProfileDigest(copy)
  if (profilePin !== undefined) {
    requireThat(hash(profilePin), 'fleet_pin_required')
    requireThat(digest === profilePin, 'fleet_profile_changed')
  }
  const groups =
    copy.type === 'poggle.fleet.v2' ? copy.groups : [{ skills: [copy.skill], slots: copy.slots }]
  const result = skillCoverage(groups)
  const counts = {
    slots: result.slots,
    skills: result.skills,
    full: result.full.any,
    oneSlot: result.oneSlot.any,
    oneGroup: result.oneGroup.any,
  }
  if (summary) return counts
  return {
    schema: 'poggle.fleet.coverage/1',
    scope: 'local',
    digest,
    configured: config.slots.length,
    groups: groups.length,
    ...counts,
  }
}

// Validate the supervisor's copy and bind the exact scheduling order. A
// reviewed profile cannot supply a transport, journal path or executor.
async function approved(client, input, profilePin) {
  const plan = structuredClone(input)
  const config = fleetOptions(client, plan)
  requireThat(hash(profilePin), 'fleet_pin_required')
  const digest = await fleetProfileDigest(plan)
  requireThat(profilePin === digest, 'fleet_profile_changed')
  return { plan, config, digest }
}
export async function approvedFleetOptions(client, input, { profilePin } = {}) {
  return (await approved(client, input, profilePin)).config
}
export async function checkFleet(client, input, { profilePin, signal, summary = false } = {}) {
  const { plan, config, digest } = await approved(client, input, profilePin)
  const status = await client.doctor({ signal, reports: config.observe === 'attached' })
  requireThat(status.pinned, 'key_pin_required')
  requireThat(status.permissions.includes('work'), 'scope_required')
  requireThat(status.active, 'inactive_project')
  if (config.observe === 'attached') requireThat(status.reportEvidence === true, 'reports_unavailable')
  const mixed = plan.type === 'poggle.fleet.v2'
  const shape = mixed ? { groups: plan.groups } : { skill: plan.skill, slots: plan.slots }
  const first = await client.read('fleet.preview', { suite: plan.suite, ...shape }, { signal })
  const { reason, requested, matched, tokens, cents } = first ?? {}
  requireThat(
    ['ready', 'budget', 'capacity', 'no_match', 'suite_changed', 'paused'].includes(reason) &&
      requested === Math.min(16, config.slots.length) &&
      bounds(matched, 0, requested) &&
      (reason === 'ready') === matched > 0 &&
      bounds(tokens, matched, matched * 10000000) &&
      bounds(cents, 0, matched * 100000000),
    'invalid_preview',
  )
  const groups = []
  if (mixed) {
    requireThat(
      Array.isArray(first.groups) && first.groups.length === plan.groups.length,
      'invalid_preview',
    )
    const order = expandGroups(plan.groups).slice(0, 16)
    let sum = 0
    for (const [i, row] of first.groups.entries()) {
      const n = order.filter((j) => i === j).length
      requireThat(row?.requested === n && bounds(row.matched, 0, n), 'invalid_preview')
      groups.push({ requested: n, matched: row.matched })
      sum += row.matched
    }
    requireThat(sum === matched, 'invalid_preview')
  }
  const result = {
    reason,
    requested,
    matched,
    tokens,
    cents,
    ...(config.observe === 'attached' ? { observe: 'attached' } : {}),
  }
  if (summary) return result
  return { schema: 'poggle.fleet.preview/1', digest, ...result, ...(mixed ? { groups } : {}) }
}

function settings({
  slots,
  profile,
  workflow,
  match = {},
  maxJobs = 64,
  maxWallMs = 300000,
  heartbeatMs = 60000,
  maxRunMs = 900000,
  refillMs = 90,
  observe = 'separate',
}) {
  requireThat(['separate', 'attached'].includes(observe), 'invalid_observation')
  requireThat(name(profile), 'executor_profile')
  requireThat(Array.isArray(slots) && bounds(slots.length, 1, 128), 'invalid_slots')
  requireThat(
    match &&
      typeof match === 'object' &&
      !Array.isArray(match) &&
      Object.keys(match).every((k) => ['requireSkill', 'requireSuite', 'suites'].includes(k)),
    'invalid_match',
  )
  const { requireSkill = true, requireSuite = true, suites } = match
  requireThat(typeof requireSkill === 'boolean' && typeof requireSuite === 'boolean', 'invalid_match')
  const pins = { requireSkill, requireSuite }
  if (suites !== undefined) {
    requireThat(
      Array.isArray(suites) &&
        bounds(suites.length, 1, 8) &&
        suites.every((s) => name(s?.slug) && hash(s.digest)),
      'invalid_suite',
    )
    pins.suites = suites.map(({ slug, digest }) => ({ slug, digest }))
  }
  const configured = slots.map((s) => {
    requireThat(
      s &&
        typeof s === 'object' &&
        (!('name' in s) || (typeof s.name === 'string' && bounds(s.name.trim().length, 1, 180))) &&
        Array.isArray(s.skills) &&
        bounds(s.skills.length, requireSkill ? 1 : 0, 32) &&
        s.skills.every(name),
      'invalid_slots',
    )
    return { skills: [...s.skills], ...(s.name ? { name: s.name } : {}) }
  })
  requireThat(
    workflow === undefined || (identity(workflow?.id) && hash(workflow.digest)),
    'invalid_workflow',
  )
  requireThat(
    bounds(maxJobs, 1, 50000) &&
      bounds(maxWallMs, 1000, 86400000) &&
      bounds(maxRunMs, 1000, 86400000) &&
      bounds(heartbeatMs, 1000, 3600000) &&
      bounds(refillMs, 0, 500),
    'invalid_limit',
  )
  return {
    profile,
    slots: configured,
    observe,
    match: pins,
    workflow: workflow ? { id: workflow.id, digest: workflow.digest } : null,
    maxJobs,
    maxWallMs,
    heartbeatMs,
    maxRunMs,
    refillMs,
  }
}

async function prepare(client, options, mode) {
  requireThat(client instanceof Poggle, 'client_required')
  const cfg = settings(options)
  if (cfg.observe === 'attached') requireThat(client.transport === 'api', 'invalid_transport')
  const { path, signal: outer, perform, resume, onOutcome } = options
  requireThat(
    mode !== 'run' ||
      (typeof perform === 'function' &&
        (!resume || typeof resume === 'function') &&
        (!onOutcome || typeof onOutcome === 'function')),
    'executor_required',
  )
  const deadline = AbortSignal.timeout(cfg.maxWallMs)
  const signal = outer ? AbortSignal.any([outer, deadline]) : deadline
  const { permissions, active, pinned, fingerprint, reportEvidence } = await client.doctor({
    signal,
    reports: cfg.observe === 'attached',
  })
  // A rolled back server must still allow recovery and retirement from the
  // original journal. Only fresh live execution needs attached evidence.
  if (mode === 'run' && cfg.observe === 'attached')
    requireThat(reportEvidence === true, 'reports_unavailable')
  requireThat(pinned, 'key_pin_required')
  requireThat(permissions.includes('work'), 'scope_required')
  const scope = await digestJson({
    v: 1,
    org: client.org,
    project: client.project,
    actor: client.actor,
    team: client.team ?? null,
    transport: client.transport,
    ...(cfg.observe === 'attached' ? { observe: 'attached' } : {}),
    fingerprint,
    permissions: [...permissions].sort(),
    profile: cfg.profile,
    slots: cfg.slots,
    match: cfg.match,
    workflow: cfg.workflow,
  })
  signal.throwIfAborted()
  const journal = await openJournal(path, scope)
  return { mode, client, journal, cfg, fingerprint, active, deadline, signal, perform, resume, onOutcome }
}

function validate(job, indexes, { slots, match, workflow }) {
  const pos = indexes[job?.slot],
    standard = job?.standard
  requireThat(
    bounds(job?.slot, 0, indexes.length - 1) &&
      bounds(pos, 0, slots.length - 1) &&
      identity(job.session) &&
      identity(job.task) &&
      hash(job.inputDigest) &&
      Number.isSafeInteger(job.expires) &&
      Number.isSafeInteger(job.version) &&
      bounds(job.limits?.tokens, 0, Number.MAX_SAFE_INTEGER) &&
      bounds(job.limits?.cents, 0, Number.MAX_SAFE_INTEGER),
    'invalid_lease',
  )
  requireThat(
    job.skill === null ? !match.requireSkill : slots[pos].skills.includes(job.skill),
    'skill_mismatch',
  )
  requireThat(
    standard === null
      ? !match.requireSuite
      : name(standard?.slug) &&
          hash(standard.digest) &&
          bounds(standard.version, 1, Number.MAX_SAFE_INTEGER),
    'suite_mismatch',
  )
  requireThat(
    !match.suites || match.suites.some((s) => s.slug === standard?.slug && s.digest === standard?.digest),
    'suite_mismatch',
  )
  requireThat(
    !workflow || (job.workflow?.id === workflow.id && job.workflow.digest === workflow.digest),
    'workflow_mismatch',
  )
  return { ...job, slot: pos }
}

async function bindClaim(ctx, row, result) {
  const from = JSON.parse(row.slots)
  requireThat(Array.isArray(result?.leases) && result.leases.length <= from.length, 'invalid_claim')
  const leases = result.leases.map((job) => validate(job, from, ctx.cfg))
  requireThat(
    new Set(leases.map((x) => x.slot)).size === leases.length &&
      new Set(leases.map((x) => x.session)).size === leases.length &&
      new Set(leases.map((x) => x.task)).size === leases.length,
    'invalid_claim',
  )
  const entries = await Promise.all(
    leases.map(async (j) => ({
      session: j.session,
      task: j.task,
      slot: j.slot,
      digest: await digestJson(j),
    })),
  )
  if (row.phase === 'request') ctx.journal.map(row.id, entries)
  else
    for (const e of entries) {
      const local = ctx.journal.job(e.session)
      requireThat(local?.claim === row.id && local.digest === e.digest, 'claim_changed')
    }
  return leases
}

// The transition table is intentionally small. Unknown inputs always stop.
// A receipt for a claim can recover an unstarted lease, never a completed
// action. An interrupted executor needs its own explicit checkpoint handler.
export function recoveryDecision({ phase, receipt, lease, checkpoint, resumable }) {
  if (phase === 'prepared') return receipt === 'report' ? 'verify' : 'hold'
  if (receipt !== 'claim' || lease !== 'clear') return 'hold'
  if (phase === 'assigned' && checkpoint === false) return 'start'
  if (phase === 'running' && checkpoint === true && resumable === true) return 'resume'
  return 'hold'
}

async function beforeReport(ctx, job, data, key) {
  const expected =
    data.action === 'submit'
      ? {
          task: job.task,
          assignment: job.session,
          agent: ctx.client.actor,
          suite: job.standard?.slug ?? null,
          suite_revision: job.standard?.version ?? null,
          suite_digest: job.standard?.digest ?? null,
          inputs_digest: job.inputDigest,
          output_digest: await digestJson(data.artifact),
        }
      : null
  await ctx.journal.prepare(job.session, key, data.action, expected)
  return expected
}
function proofBatch(ctx) {
  let queue = [],
    timer
  function flush() {
    clearTimeout(timer)
    const group = queue.splice(0, 16)
    if (!group.length) return
    ctx.client
      .evidenceMany(
        group.map((x) => x.check),
        { signal: ctx.signal, pin: ctx.fingerprint },
      )
      .then(
        (results) =>
          group.forEach(({ resolve, reject }, i) => {
            const r = results[i]
            if (r?.status === 'fulfilled') resolve(r.value.claims)
            else reject(r?.reason ?? new PoggleError('invalid_attestation'))
          }),
        (error) => group.forEach((x) => x.reject(error)),
      )
  }
  return (check) =>
    new Promise((resolve, reject) => {
      queue.push({ check, resolve, reject })
      if (queue.length === 16) flush()
      else if (queue.length === 1) timer = setTimeout(flush, 2)
    })
}
async function confirm(ctx, local, r, attached = false) {
  requireThat(
    local.phase === 'prepared' &&
      r?.task === local.task &&
      r.session === local.session &&
      identity(r.checkpoint),
    'invalid_report_receipt',
  )
  let outcome
  if (local.action === 'submit') {
    requireThat(
      identity(r.run) &&
        ['accepted', 'review', 'blocked'].includes(r.state) &&
        ['pass', 'fail', 'hold'].includes(r.verdict),
      'invalid_report_receipt',
    )
    const expect = { ...JSON.parse(local.expected), grade: r.verdict }
    const claims = attached ? submittedClaims(r) : await ctx.verify({ run: r.run, expect })
    requireThat(
      claims?.run === r.run && Object.entries(expect).every(([name, value]) => claims[name] === value),
      'evidence_mismatch',
    )
    // A reviewer can decide after the write. Trust the live signed decision
    // only. No score or successful transport can raise acceptance by itself.
    requireThat(
      typeof claims.accepted === 'boolean' &&
        typeof claims.current === 'boolean' &&
        (!claims.accepted || claims.current),
      'evidence_mismatch',
    )
    outcome = {
      run: r.run,
      grade: claims.grade,
      checked: true,
      accepted: claims.accepted,
      independent: claims.independent,
      state: !claims.current
        ? 'superseded'
        : claims.accepted
          ? 'accepted'
          : claims.decision === 'return' || r.state === 'blocked'
            ? 'blocked'
            : 'review',
    }
  } else {
    requireThat(
      !r.run && (r.state === 'blocked' || (r.state === 'queued' && local.action === 'handoff')),
      'invalid_report_receipt',
    )
    outcome = { state: r.state, checked: false, accepted: false }
  }
  await ctx.journal.finish(local.session, outcome)
  return { task: local.task, session: local.session, slot: local.slot, key: local.report, ...outcome }
}

function recordError(ctx, which, id, e) {
  const error =
    e instanceof PoggleError ? e : new PoggleError(ctx.signal.aborted ? 'cancelled' : 'transport_uncertain')
  const code = /^[a-z][a-z_0-9]{0,63}$/.test(error.code) ? error.code : 'unconfirmed'
  const hints = recoveryHints(error)
  ctx.journal.note(which, id, code, hints)
  return { error: code, ...hints }
}
async function readRows(ctx, items, command) {
  const replies = []
  for (let i = 0; i < items.length; i += 16) {
    const group = items.slice(i, i + 16)
    if (group.length === 1) {
      const [{ op, input }] = group.map(command)
      replies.push(...(await Promise.allSettled([ctx.client.read(op, input, { signal: ctx.signal })])))
    } else replies.push(...(await ctx.client.settleReads(group.map(command), { signal: ctx.signal })))
  }
  return replies
}
function checked(reply) {
  if (reply?.status === 'fulfilled') return reply.value
  throw reply?.reason ?? new PoggleError('invalid_reply')
}

async function recover(ctx) {
  const { journal, client, stats } = ctx
  const ready = [],
    leases = new Map()
  const reports = journal.openJobs().filter((x) => x.phase === 'prepared')
  // Read the terminal write first. A claim may have aged out long before
  // its report. Never invoke a callback to replace an unknown report.
  const receipts = await readRows(ctx, reports, (x) => ({ op: 'receipt', input: { key: x.report } }))
  await Promise.all(
    reports.map(async (r, i) => {
      try {
        const value = checked(receipts[i])
        if (
          value?.result?.retired === true &&
          value.result.session === r.session &&
          hash(value.result.review)
        ) {
          journal.dismiss('job', r.session, value.result.review)
          stats.retired++
          return
        }
        requireThat(
          value?.result && recoveryDecision({ phase: r.phase, receipt: 'report' }) === 'verify',
          'report_missing',
        )
        const outcome = await confirm(ctx, r, value.result)
        stats.reconciled++
        ctx.publish(outcome)
      } catch (e) {
        ctx.hold('job', r.session, e)
      }
    }),
  )
  const open = journal.openJobs()
  const requires = new Set(open.filter((x) => x.phase !== 'prepared').map((x) => x.claim))
  const claims = journal.openClaims().filter((r) => r.phase === 'request' || requires.has(r.id))
  const prior = await readRows(ctx, claims, (x) => ({ op: 'receipt', input: { key: x.id } }))
  for (const [i, r] of claims.entries()) {
    try {
      const result = checked(prior[i])?.result
      if (
        r.phase === 'request' &&
        result?.retired === true &&
        result.session === null &&
        hash(result.review)
      ) {
        journal.dismiss('claim', r.id, result.review)
        stats.retired++
        continue
      }
      const mapped = await bindClaim(ctx, r, result)
      for (const job of mapped) leases.set(job.session, job)
      if (r.phase === 'request') stats.reconciled++
    } catch (e) {
      ctx.hold('claim', r.id, e)
    }
  }
  const waiting = journal.openJobs().filter((r) => r.phase !== 'prepared' && leases.has(r.session))
  requireThat(
    waiting.length === journal.openJobs().filter((r) => r.phase !== 'prepared').length || ctx.stopped,
    'claim_changed',
  )
  const facts = await readRows(ctx, waiting, (r) => ({
    op: 'session.assignment',
    input: {
      session: r.session,
      task: r.task,
      inputDigest: leases.get(r.session).inputDigest,
      checkpoint: r.phase === 'running' && !!ctx.resume,
    },
  }))
  for (const [i, r] of waiting.entries()) {
    try {
      const state = checked(facts[i]),
        job = leases.get(r.session)
      requireThat(
        state?.org === client.org &&
          state.project === client.project &&
          state.actor === client.actor &&
          state.session === job.session &&
          state.task === job.task,
        'scope_changed',
      )
      requireThat(state.active === true, 'lease_lost')
      requireThat(state.inputDigest === job.inputDigest && state.version === job.version, 'inputs_changed')
      requireThat(Number.isSafeInteger(state.expires) && state.expires > client.now() + 1000, 'lease_lost')
      requireThat(
        bounds(state.usage?.tokens, 0, job.limits.tokens) &&
          bounds(state.usage?.cents, 0, job.limits.cents),
        'invalid_usage',
      )
      const decision = recoveryDecision({
        phase: r.phase,
        receipt: 'claim',
        lease: state.blocked === null && !r.hints && ctx.active ? 'clear' : 'held',
        checkpoint: state.checkpoint === null ? false : identity(state.checkpoint?.id) ? true : undefined,
        resumable: !!ctx.resume,
      })
      requireThat(
        decision !== 'hold',
        state.blocked ||
          (r.hints
            ? 'pending_reconciliation'
            : r.phase === 'running'
              ? 'executor_interrupted'
              : 'assignment_changed'),
      )
      requireThat(decision !== 'start' || (!state.usage.tokens && !state.usage.cents), 'assignment_changed')
      requireThat(
        decision !== 'resume' ||
          (typeof state.checkpoint.progress === 'string' && typeof state.checkpoint.next_step === 'string'),
        'checkpoint_missing',
      )
      ready.push({
        job: {
          ...job,
          usage: state.usage,
          expires: state.expires,
          guidance: state.guidance,
          ...(decision === 'resume' ? { handoff: state.checkpoint } : {}),
        },
        phase: r.phase,
        decision,
      })
    } catch (e) {
      ctx.hold('job', r.session, e)
    }
  }
  stats.recoverable = ready.length
  return ready
}

const reasons = [
  'budget',
  'capacity',
  'resource_busy',
  'no_match',
  'accepted',
  'completed',
  'cancelled',
  'blocked',
  'review',
  'failed',
  'stopped',
  'paused',
]
function monitor(ctx) {
  const stats = {
    claimed: 0,
    started: 0,
    resumed: 0,
    reconciled: 0,
    recoverable: 0,
    completed: 0,
    checked: 0,
    accepted: 0,
    review: 0,
    superseded: 0,
    retired: 0,
    blocked: 0,
    queued: 0,
    unconfirmed: 0,
    peak: 0,
    requests: 0,
  }
  ctx.stats = stats
  ctx.verify = proofBatch(ctx)
  ctx.hold = (which, id, e) => {
    ctx.stopped = 'attention'
    stats.unconfirmed++
    const hints = recordError(ctx, which, id, e)
    if (!stats.error) Object.assign(stats, hints)
  }
  ctx.publish = (outcome) => {
    stats.completed++
    if (outcome.checked) stats.checked++
    stats[outcome.state]++
    // Notifications are best effort. The committed local status is the
    // recovery source even when the host dies before receiving a callback.
    if (ctx.mode === 'run' && ctx.onOutcome) {
      try {
        Promise.resolve(ctx.onOutcome(Object.freeze({ ...outcome }))).catch(() => {
          stats.callbackFailed = true
        })
      } catch {
        stats.callbackFailed = true
      }
    }
  }
}
async function drive(ctx, ready) {
  const { cfg, stats, client, journal, signal } = ctx
  const available = new Set(cfg.slots.map((_, i) => i)),
    tried = new Set(),
    running = new Set()
  let wake,
    opened = 0,
    reason = 'idle',
    afterSeconds = 0,
    failed,
    scheduled = 0
  const launch = (group) => {
    const execute = leaseRunner(client, {
      signal,
      heartbeatMs: cfg.heartbeatMs,
      maxRunMs: cfg.maxRunMs,
      count: group.length,
      observe: cfg.observe,
      beforeReport: (...args) => beforeReport(ctx, ...args),
    })
    for (const { job, decision, phase } of group) {
      requireThat(available.delete(job.slot), 'journal_inconsistent')
      scheduled++
      const run = async () => {
        try {
          const outcome = await execute(job, async (copy, context) => {
            await journal.start(job.session, phase)
            context.signal.throwIfAborted()
            stats.started++
            if (decision === 'resume') stats.resumed++
            return (decision === 'resume' ? ctx.resume : ctx.perform)(copy, context)
          })
          if (outcome.state === 'unconfirmed') throw new PoggleError(outcome.error, 0, outcome)
          ctx.publish(await confirm(ctx, journal.job(job.session), outcome, cfg.observe === 'attached'))
        } catch (e) {
          ctx.hold('job', job.session, e)
        }
      }
      const entry = run()
        .catch((e) => {
          failed ??= e
          ctx.stopped = 'attention'
        })
        .finally(() => {
          if (!opened) opened = performance.now()
          available.add(job.slot)
          tried.clear()
          running.delete(entry)
          wake?.()
          wake = undefined
        })
      running.add(entry)
      stats.peak = Math.max(stats.peak, running.size)
    }
  }
  // One waiter. Racing all running Promises on every completion would keep
  // a growing list of listeners on the slowest executor.
  async function freeSlot(ms) {
    if (!running.size) return
    await new Promise((resolve) => {
      let timer
      wake = () => {
        clearTimeout(timer)
        wake = undefined
        resolve()
      }
      if (ms !== undefined) timer = setTimeout(wake, ms)
    })
  }
  try {
    requireThat(new Set(ready.map((x) => x.job.slot)).size === ready.length, 'journal_inconsistent')
    for (let i = 0; i < Math.min(ready.length, cfg.maxJobs); i += 16)
      launch(ready.slice(i, Math.min(i + 16, cfg.maxJobs)))
    while (!signal.aborted && !ctx.stopped && scheduled < cfg.maxJobs) {
      const indexes = [...available]
        .filter((i) => !tried.has(i))
        .slice(0, Math.min(16, cfg.maxJobs - scheduled))
      if (!indexes.length) {
        if (!running.size) break
        await freeSlot()
        continue
      }
      // A single proof may finish just ahead of its siblings. Let other
      // completions join it for a bounded time, never a wave-length barrier.
      const target = Math.min(Math.ceil(Math.min(cfg.slots.length, 16) * 0.8), cfg.maxJobs - scheduled)
      const wait = opened ? cfg.refillMs - (performance.now() - opened) : 0
      if (wait > 0 && running.size && indexes.length < target && indexes.length === available.size) {
        await freeSlot(wait)
        continue
      }
      opened = 0
      for (const n of indexes) tried.add(n)
      const id = crypto.randomUUID()
      journal.request(id, indexes)
      stats.requests++
      try {
        const response = await client.claim(
          {
            slots: indexes.map((i) => cfg.slots[i]),
            match: cfg.match,
            ...(cfg.workflow ? { workflow: cfg.workflow } : {}),
          },
          { key: id, signal },
        )
        const jobs = await bindClaim(
          ctx,
          { id, phase: 'request', slots: JSON.stringify(indexes) },
          response,
        )
        stats.claimed += jobs.length
        if (!jobs.length) {
          reason = reasons.includes(response.reason) ? response.reason : 'idle'
          afterSeconds = bounds(response.afterSeconds, 0, 86400) ? response.afterSeconds : 0
          if (['capacity', 'budget'].includes(reason)) {
            if (running.size) await freeSlot()
            else if (reason === 'capacity') break
          }
          continue
        }
        if (ctx.stopped || signal.aborted) break
        launch(jobs.map((job) => ({ job, phase: 'assigned', decision: 'start' })))
        if (stats.requests % 256 === 0) journal.prune()
      } catch (e) {
        ctx.hold('claim', id, e)
      }
    }
  } finally {
    await Promise.all([...running])
  }
  if (failed) throw failed
  if (scheduled >= cfg.maxJobs) return 'job_limit'
  if (afterSeconds) stats.afterSeconds = afterSeconds
  return reason
}

async function operate(client, options, mode) {
  const ctx = await prepare(client, options, mode)
  try {
    monitor(ctx)
    let reason = 'inspected'
    try {
      const ready = await recover(ctx)
      if (!ctx.active) reason = 'paused'
      else if (!ctx.stopped && mode === 'run') reason = await drive(ctx, ready)
    } catch (e) {
      if (!ctx.signal.aborted) throw e
    }
    ctx.journal.prune()
    return {
      ...ctx.stats,
      pending: ctx.journal.summary().pending,
      reason: ctx.deadline.aborted ? 'deadline' : ctx.signal.aborted ? 'cancelled' : ctx.stopped || reason,
    }
  } finally {
    ctx.journal.close()
  }
}

export function runFleet(client, options = {}) {
  return operate(client, options, 'run')
}
// Only reads from Poggle. May record confirmed receipts in the local log.
export function reconcileFleet(client, options = {}) {
  return operate(client, options, 'inspect')
}

// Operator-only recovery in the trusted host. This writes a tombstone for
// the original idempotency key. It cannot convert a hold into a success,
// take over an active lease or cancel an already committed submission.
export async function retireFleet(client, options = {}, decision = {}) {
  const { claim, session, review } = decision
  requireThat(!!claim !== !!session && identity(claim || session) && hash(review), 'review_required')
  const ctx = await prepare(client, options, 'retire')
  const { journal, signal } = ctx
  try {
    const row = claim
      ? journal.openClaims().find((q) => q.id === claim && q.phase === 'request')
      : journal.openJobs().find((q) => q.session === session)
    requireThat(row, 'not_pending')
    if (row.hints) {
      const { approval } = JSON.parse(row.hints)
      requireThat(approval && client.transport === 'admetos', 'pending_reconciliation')
      const status = await client.approvalStatus(approval, { signal })
      requireThat(
        ['denied', 'rejected', 'cancelled', 'expired'].includes(status.status),
        'pending_reconciliation',
      )
    }
    const key = claim || row.report || 'retire:' + session
    const input = { key, review, ...(session ? { assignment: { session, task: row.task } } : {}) }
    const result = await client.claim({ retire: input }, { key, signal })
    requireThat(
      result.retired === true && result.review === review && result.session === (session || null),
      'unconfirmed_retirement',
    )
    journal.dismiss(claim ? 'claim' : 'job', claim || session, review)
    return { retired: true, key, pending: journal.summary().pending }
  } finally {
    journal.close()
  }
}
