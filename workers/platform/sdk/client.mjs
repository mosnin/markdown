// Node 24 and newer. No dynamic service URLs or code from work items.
import { setTimeout as delay } from 'node:timers/promises'
import { checkAttestation, digestJson } from '../shared/attest.ts'

export { checkAttestation, digestJson }
export const endpoint = 'https://poggle.admetos.si/api/v1'
const reads = new Set([
  'catalog',
  'rollouts',
  'rollout',
  'assumptions',
  'delivery',
  'session.control',
  'tools',
  'tool',
  'reconcile',
  'focus',
  'object',
  'projects',
  'work',
  'brief',
  'task',
  'events',
  'graph',
  'notes',
  'note',
  'changes',
  'change',
  'change.policy',
  'suites',
  'suite',
  'runs',
  'run',
  'sessions',
  'handoffs',
  'analytics',
  'agents',
  'receipt',
  'proof',
  'proof.key',
  'witness.read',
])
const writes = new Set([
  'work.plan',
  'work.claim',
  'work.step',
  'verify',
  'witness',
  'change.propose',
  'rollout.sample',
  'tool.call',
])
const withProject = new Set([
  'rollouts',
  'assumptions',
  'focus',
  'projects',
  'work',
  'events',
  'graph',
  'notes',
  'suites',
  'suite',
  'runs',
  'sessions',
  'handoffs',
  'analytics',
  'agents',
  'work.plan',
  'work.claim',
  'change.propose',
  'change.policy',
  'changes',
  'verify',
])
const id = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,127}$/
const retryable = new Set([408, 429, 500, 502, 503, 504])
const validKey = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{7,119}$/

export class PoggleError extends Error {
  constructor(code, status = 0, { key, request, afterSeconds } = {}) {
    super('Poggle ' + code)
    this.name = 'PoggleError'
    this.code = code
    this.status = status
    if (key) this.key = key
    if (request) this.request = request
    if (afterSeconds) this.afterSeconds = afterSeconds
  }
}
const guard = (condition, code) => {
  if (!condition) throw new PoggleError(code)
}
const asObject = (v) => v && typeof v === 'object' && !Array.isArray(v)
const unique = () => crypto.randomUUID()
const checkScope = (v) => typeof v === 'string' && id.test(v)
const reportError = (e, key) =>
  e instanceof PoggleError ? e : new PoggleError('transport_uncertain', 0, { key })
export class Poggle {
  #credential
  #send
  #attempts
  #timeout
  #actor
  #onWrite
  #offset = 0
  constructor({
    token,
    org,
    project,
    actor,
    fetch: send = globalThis.fetch,
    attempts = 3,
    timeoutMs = 12000,
    onWrite,
  }) {
    guard(
      typeof token === 'function' || (typeof token === 'string' && token.length >= 20),
      'token_required',
    )
    guard(checkScope(org) && checkScope(project), 'scope_required')
    guard(!actor || /^agent:[\w-]{1,136}$/.test(actor), 'invalid_actor')
    guard(
      Number.isInteger(attempts) &&
        attempts >= 1 &&
        attempts <= 5 &&
        Number.isInteger(timeoutMs) &&
        timeoutMs >= 500 &&
        timeoutMs <= 60000,
      'invalid_transport',
    )
    this.#credential = typeof token === 'function' ? token : () => token
    this.#send = send
    this.#timeout = timeoutMs
    this.#attempts = attempts
    this.#actor = actor
    this.#onWrite = onWrite
    Object.defineProperties(this, {
      org: { value: org, enumerable: true },
      project: { value: project, enumerable: true },
    })
  }
  get actor() {
    return this.#actor
  }
  now() {
    return Date.now() + this.#offset
  }
  #envelope(op, input = {}, key) {
    guard(asObject(input), 'invalid_input')
    guard(reads.has(op) || writes.has(op), 'unknown_operation')
    guard(!input.project || input.project === this.project, 'wrong_project')
    if (writes.has(op)) guard(typeof key === 'string' && validKey.test(key), 'key_required')
    const data = withProject.has(op) ? { ...input, project: this.project } : input
    return { op, input: data, ...(writes.has(op) ? { key } : {}) }
  }
  async #request(path, payload, { key, signal } = {}) {
    signal?.throwIfAborted()
    const body = JSON.stringify(payload, (_, v) => {
      if (typeof v === 'number' && !Number.isFinite(v)) throw new PoggleError('invalid_number')
      return v
    })
    if (key && this.#onWrite)
      await this.#onWrite(
        Object.freeze({
          key,
          op: payload.op,
          project: this.project,
          org: this.org,
          actor: this.#actor,
          hash: await digestJson(JSON.parse(body)),
        }),
      )
    for (let attempt = 1; attempt <= this.#attempts; attempt++) {
      signal?.throwIfAborted()
      const token = await this.#credential()
      guard(typeof token === 'string' && /^[A-Za-z0-9._~-]{20,16000}$/.test(token), 'invalid_token')
      const deadline = AbortSignal.timeout(this.#timeout)
      let error
      try {
        const response = await this.#send(endpoint + path, {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          credentials: 'omit',
          signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
          headers: {
            authorization: 'Bearer ' + token,
            'content-type': 'application/json',
            accept: 'application/json',
            'x-poggle-workspace': this.org,
            'x-poggle-project': this.project,
            ...(this.#actor ? { 'x-poggle-actor': this.#actor } : {}),
            ...(key ? { 'idempotency-key': key } : {}),
          },
          body,
        })
        const request = response.headers.get('x-request-id')
        const afterSeconds = Number(response.headers.get('retry-after')) || undefined
        const json = await response.json().catch(() => null)
        if (response.ok && json && Object.hasOwn(json, 'data')) return json.data
        const code =
          typeof json?.error?.code === 'string' && /^[a-z_]{1,64}$/.test(json.error.code)
            ? json.error.code
            : 'http_' + response.status
        error = new PoggleError(response.ok ? 'transport_uncertain' : code, response.status, {
          key,
          request,
          afterSeconds,
        })
        if (!retryable.has(response.status) && !response.ok) throw error
      } catch (e) {
        if (e instanceof PoggleError && !retryable.has(e.status)) throw e
        signal?.throwIfAborted()
        error = reportError(e, key)
      }
      // Bound retry time. A client can explicitly schedule a later retry of the
      // same logical write using the operation key if the server requests it.
      if (attempt === this.#attempts || error.afterSeconds > 2) throw error
      const ms = Math.max((error.afterSeconds || 0) * 1000, 100 * 2 ** (attempt - 1) + Math.random() * 80)
      await delay(ms, undefined, { signal })
    }
  }
  async focus(input = {}, options = {}) {
    const began = Date.now()
    const r = options.witness
      ? await this.read('witness.read', { view: 'focus' }, options)
      : await this.read('focus', input, options)
    guard(
      r.org === this.org && r.project === this.project && (!this.#actor || this.#actor === r.actor),
      'scope_changed',
    )
    guard(Number.isSafeInteger(r.now) && Number.isSafeInteger(r.expires) && r.expires > r.now, 'expired')
    this.#actor = r.actor
    // Bias expiry calculations toward stopping early by a full round trip.
    this.#offset = r.now - began
    return r
  }
  read(op, input = {}, options = {}) {
    guard(reads.has(op), 'unknown_view')
    return this.#request('/command', this.#envelope(op, input), { signal: options.signal })
  }
  // Verify a contiguous history without retaining measurement content. An
  // independently retained receipt pins a specific version across later writes.
  async checkRollout(id, { signal, receipt, pageSize = 50, maxEntries = 10000 } = {}) {
    guard(
      Number.isInteger(pageSize) &&
        pageSize > 0 &&
        pageSize <= 100 &&
        Number.isSafeInteger(maxEntries) &&
        maxEntries > 0,
      'invalid_limit',
    )
    if (receipt)
      guard(
        receipt.id === id &&
          Number.isSafeInteger(receipt.version) &&
          receipt.version > 0 &&
          typeof receipt.head === 'string',
        'invalid_rollout_pin',
      )
    let first, before, expected, link
    do {
      const page = await this.read(
        'rollout',
        { id, limit: pageSize, ...(before ? { before } : {}) },
        { signal },
      )
      guard(
        page.id === id &&
          page.project === this.project &&
          page.contract.project === this.project &&
          page.contract.taskId === page.task &&
          page.contract.run === page.run &&
          page.contract.task === 'urn:admetos:poggle:task:' + page.task,
        'wrong_rollout',
      )
      if (!first) {
        guard(
          Number.isSafeInteger(page.version) && page.version > 0 && page.version <= maxEntries,
          'history_limit',
        )
        guard(!receipt || receipt.version <= page.version, 'rollout_pin_unavailable')
        first = page
        expected = first.version
        link = first.head
        guard(first.contractDigest === (await digestJson(first.contract)), 'procedure_changed')
        const snapshot = Object.fromEntries(
          [
            'contract',
            'stage',
            'contributors',
            'step',
            'spent',
            'opened',
            'since',
            'canaryAt',
            'reason',
            'reviewer',
            'sample',
            'observerEpoch',
            'observerUntil',
          ]
            .filter((k) => Object.hasOwn(first, k))
            .map((k) => [k, first[k]]),
        )
        guard((await digestJson(snapshot)) === first.snapshotDigest, 'state_changed')
      }
      guard(
        page.head === first.head &&
          page.version === first.version &&
          page.snapshotDigest === first.snapshotDigest &&
          page.contractDigest === first.contractDigest,
        'rollout_advanced',
      )
      guard(
        Array.isArray(page.history) && page.history.length > 0 && page.history.length <= pageSize,
        'history_gap',
      )
      for (const { digest, ...entry } of page.history) {
        guard(
          entry.version === expected &&
            entry.rollout === id &&
            link === digest &&
            digest === (await digestJson({ ...entry, contractDigest: first.contractDigest })),
          'history_gap',
        )
        if (expected === first.version)
          guard(
            entry.snapshotDigest === first.snapshotDigest && entry.stage === first.stage,
            'state_changed',
          )
        if (expected === receipt?.version) guard(receipt.head === digest, 'rollout_pin_mismatch')
        if (expected === 1) guard(entry.action === 'open' && entry.previous === null, 'history_gap')
        link = entry.previous
        expected--
      }
      before = page.next
      guard(before === (expected > 0 ? expected + 1 : null), 'history_gap')
    } while (before)
    guard(link === null && expected === 0, 'history_gap')
    const { project, task, run, stage, version, head, contractDigest, snapshotDigest, current, hold } =
      first
    return {
      id,
      project,
      task,
      run,
      stage,
      version,
      head,
      contractDigest,
      snapshotDigest,
      current,
      hold,
      pinnedVersion: receipt?.version ?? null,
      history: 'consistent',
    }
  }
  async readMany(commands, { signal } = {}) {
    guard(Array.isArray(commands) && commands.length >= 1 && commands.length <= 16, 'invalid_batch')
    const batch = commands.map(({ op, input }) => {
      guard(reads.has(op), 'unknown_view')
      return this.#envelope(op, input)
    })
    const result = await this.#request('/batch', { commands: batch }, { signal })
    guard(result.results?.length === commands.length, 'invalid_batch')
    return result.results.map((r) => {
      if (r.status !== 200 || r.error) throw new PoggleError(r.error?.code || 'read_unavailable', r.status)
      return r.data
    })
  }
  async write(op, input, { key, signal } = {}) {
    guard(writes.has(op), 'unknown_write')
    const envelope = this.#envelope(op, input, key)
    if (!this.#actor) await this.focus({ limit: 1 }, { signal, witness: op === 'witness' })
    return this.#request('/command', envelope, { key, signal })
  }
  receipt(key, options) {
    return this.read('receipt', { key }, options)
  }
  claim(input, options) {
    return this.write('work.claim', input, options)
  }
  report(input, options) {
    return this.write('work.step', input, options)
  }
  propose(input, options) {
    return this.write('change.propose', input, options)
  }
  plan(tasks, options) {
    return this.write('work.plan', { tasks }, options)
  }
  tool(input, options) {
    return this.write('tool.call', input, options)
  }
  async dispatch(
    { id, expected, digest, tool, target, arguments: reviewed },
    perform,
    { key, signal } = {},
  ) {
    guard(
      typeof perform === 'function' &&
        asObject(reviewed) &&
        typeof tool === 'string' &&
        typeof target === 'string',
      'adapter_required',
    )
    const intended = await digestJson(reviewed)
    const approval = await this.tool({ action: 'take', id, expected, digest }, { key, signal })
    guard(
      approval.id === id &&
        approval.authorizedOnce === true &&
        approval.effectKey === id &&
        approval.tool === tool &&
        approval.target === target &&
        approval.digest === digest &&
        (await digestJson(approval.arguments)) === intended,
      'tool_reconcile',
    )
    guard(approval.useBefore > this.now() + 500, 'tool_reconcile')
    // Delegate only to a caller-supplied, allowlisted adapter. Never replay
    // an uncertain provider call. Its own authorization remains mandatory.
    const deadline = AbortSignal.timeout(Math.max(1, Math.floor(approval.useBefore - this.now() - 250)))
    const live = signal ? AbortSignal.any([signal, deadline]) : deadline
    const done = async (result) => {
      guard(
        asObject(result) &&
          ['reported', 'unknown', 'no_effect'].includes(result.outcome) &&
          typeof result.evidence === 'string' &&
          result.evidence.trim().length > 0 &&
          result.evidence.length <= 1200 &&
          (result.outcome !== 'reported' ||
            (typeof result.effect === 'string' &&
              result.effect.trim().length > 0 &&
              result.effect.length <= 256)),
        'invalid_effect_report',
      )
      return {
        outcome: result.outcome,
        evidence: result.evidence,
        ...(result.effect ? { effect: result.effect } : {}),
      }
    }
    let report, stop
    const expired = new Promise((_, reject) => {
      stop = () => reject(new PoggleError('tool_expired'))
      if (live.aborted) stop()
      else live.addEventListener('abort', stop, { once: true })
    })
    try {
      report = await Promise.race([
        expired,
        Promise.resolve()
          .then(() => {
            live.throwIfAborted()
            return perform({ tool, target, arguments: approval.arguments, effectKey: id, signal: live })
          })
          .then(done),
      ])
    } catch {
      report = {
        outcome: 'unknown',
        evidence:
          'The provider outcome is uncertain. Reconcile the original effect key before taking further action.',
      }
    } finally {
      live.removeEventListener('abort', stop)
    }
    const reportKey = unique()
    try {
      const result = await this.tool(
        { action: 'report', id, expected: approval.version, ...report },
        { key: reportKey, signal },
      )
      return { ...result, key: reportKey }
    } catch {
      throw new PoggleError('tool_reconcile', 0, { key: reportKey })
    }
  }
  sample(input, options) {
    return this.write('rollout.sample', input, options)
  }
  verify(input, options) {
    return this.write('verify', input, options)
  }
  async evidence(run, { pin, signal, expect = {} } = {}) {
    guard(checkScope(run), 'invalid_run')
    const [record, proof, keys] = await this.readMany(
      [{ op: 'run', input: { id: run } }, { op: 'proof', input: { id: run } }, { op: 'proof.key' }],
      { signal },
    )
    let claims
    try {
      claims = await checkAttestation(
        proof.receipt,
        keys.keys,
        { org: this.org, project: this.project, run, pin },
        record,
      )
    } catch {
      throw new PoggleError('invalid_attestation')
    }
    for (const [name, value] of Object.entries(expect)) {
      guard(
        [
          'grade',
          'basis',
          'reproduction_required',
          'reproduced',
          'reproduction_digest',
          'source',
          'revision',
          'output_digest',
          'record_digest',
          'inputs_digest',
          'requirement_digest',
          'task',
          'current',
          'accepted',
          'independent',
          'decision',
          'suite',
          'suite_digest',
          'suite_revision',
        ].includes(name) &&
          value !== undefined &&
          claims[name] === value,
        'evidence_mismatch',
      )
    }
    return { record, claims, receipt: proof.receipt, expires: proof.expires, fingerprint: keys.keys[0].kid }
  }
  // Cursor movement is owned by the caller. Breaking the iterator leaves any
  // later page unread. Save the cursor only after consuming a whole page.
  async *changes(after, { signal, limit = 60, maxPages = 100 } = {}) {
    guard(
      Number.isSafeInteger(after) && after >= 0 && Number.isInteger(maxPages) && maxPages > 0,
      'invalid_cursor',
    )
    for (let i = 0; i < maxPages; i++) {
      const page = await this.read('events', { after, limit }, { signal })
      guard(page.cursor >= after && (!page.more || page.cursor > after), 'invalid_cursor')
      yield page
      after = page.cursor
      if (!page.more) return
    }
  }
}
export function fromEnvironment(env = process.env) {
  return new Poggle({
    token: env.POGGLE_TOKEN,
    org: env.POGGLE_ORG,
    project: env.POGGLE_PROJECT,
    actor: env.POGGLE_ACTOR,
  })
}

// One bounded wave, with explicit concurrency and a caller-owned implementation.
// The host owns all tools, model choices and side effects. The service never
// supplies executable code or credentials to the host callback.
export async function runWave(
  client,
  { slots = [{}], task, perform, signal, heartbeatMs = 60000, maxRunMs = 900000, confirm = false } = {},
) {
  guard(client instanceof Poggle && typeof perform === 'function', 'executor_required')
  guard(
    Array.isArray(slots) && slots.length >= 1 && slots.length <= 16 && (!task || slots.length === 1),
    'invalid_slots',
  )
  guard(
    Number.isSafeInteger(heartbeatMs) &&
      heartbeatMs >= 1000 &&
      Number.isSafeInteger(maxRunMs) &&
      maxRunMs >= 1000 &&
      maxRunMs <= 86400000,
    'invalid_deadline',
  )
  const focus = await client.focus({ limit: 1 }, { signal })
  guard(focus.permissions.includes('work'), 'scope_required')
  if (!focus.active) return { jobs: [], reason: 'paused', afterSeconds: 60, cursor: focus.cursor }
  if (!focus.ready && !task && !focus.assigned.length)
    return { jobs: [], reason: 'idle', afterSeconds: 10, cursor: focus.cursor }
  const key = unique()
  const response = await client.claim({ slots, ...(task ? { task } : {}) }, { key, signal })
  if (!response.leases?.length)
    return {
      jobs: [],
      key,
      reason: response.reason,
      afterSeconds: response.afterSeconds,
      cursor: focus.cursor,
    }
  const inputs = new Map()
  const jobs = await Promise.all(
    response.leases.map((lease) =>
      executeLease(client, lease, perform, { signal, heartbeatMs, maxRunMs, confirm, inputs }),
    ),
  )
  return { key, jobs, cursor: focus.cursor }
}
async function executeLease(client, job, perform, options) {
  const identity = { task: job.task, session: job.session }
  const outcome = { ...identity, slot: job.slot }
  const fail = (code, key) => ({ ...outcome, state: 'unconfirmed', error: code, ...(key ? { key } : {}) })
  if (job.expires <= client.now() + 1000 || options.signal?.aborted) return fail('lease_unavailable')
  const stop = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal
  let expires = job.expires,
    sending = Promise.resolve(),
    timer,
    expiry,
    halting = false,
    failure
  let usage = job.usage ? { ...job.usage } : { tokens: 0, cents: 0 }
  const setTotals = (next) => {
    guard(
      asObject(next) &&
        Number.isSafeInteger(next.cents) &&
        Number.isSafeInteger(next.tokens) &&
        next.cents >= usage.cents &&
        next.tokens >= usage.tokens,
      'usage_regressed',
    )
    guard(next.tokens <= job.limits.tokens && next.cents <= job.limits.cents, 'reservation_exceeded')
    usage = { tokens: next.tokens, cents: next.cents }
  }
  const cancel = (error) => {
    failure ??= reportError(error)
    stop.abort(failure)
  }
  const disarm = () => {
    clearTimeout(timer)
    clearTimeout(expiry)
  }
  const arm = () => {
    disarm()
    if (halting || signal.aborted) return
    const left = expires - client.now()
    if (left <= 1000) return cancel(new PoggleError('lease_lost'))
    expiry = setTimeout(() => cancel(new PoggleError('lease_lost')), left - 500)
    timer = setTimeout(
      () => {
        if (!halting && !signal.aborted) enqueue({ action: 'heartbeat' }).catch(() => {})
      },
      Math.max(500, Math.min(options.heartbeatMs, Math.floor(left / 3))),
    )
  }
  function enqueue(fields) {
    const data = { ...identity, ...fields, usage: { ...usage } },
      key = unique()
    const next = sending.then(async () => {
      signal.throwIfAborted()
      guard(client.now() < expires - 500, 'lease_lost')
      const reply = options.witness
        ? await client.write(
            'witness',
            { action: 'heartbeat', session: job.session, usage: data.usage },
            { key, signal },
          )
        : await client.report(data, { key, signal })
      if (!reply.expires || reply.session !== job.session)
        throw new PoggleError('invalid_reply', 0, { key })
      expires = reply.expires
      arm()
      return reply
    })
    sending = next.catch(cancel)
    return next
  }
  const maintain = {
    signal,
    now: () => client.now(),
    remaining: () => ({
      tokens: job.limits.tokens - usage.tokens,
      cents: job.limits.cents - usage.cents,
      ms: Math.max(0, expires - client.now()),
    }),
    usage: (next) => {
      guard(!halting && !signal.aborted, 'closed')
      setTotals(next)
    },
    checkpoint: (progress, next, totals) => {
      guard(!halting && !signal.aborted, 'closed')
      if (totals) setTotals(totals)
      return enqueue({ action: 'checkpoint', progress, next })
    },
    ...(!options.witness
      ? {
          guidance: (after = 0) =>
            client.read('session.control', { session: job.session, after }, { signal }),
          acknowledge: (version) => {
            guard(!halting && !signal.aborted, 'closed')
            return enqueue({ action: 'heartbeat', acknowledge: version })
          },
          requestTool: (request, { key } = {}) => {
            guard(!halting && !signal.aborted, 'closed')
            return client.tool({ ...request, session: job.session, action: 'request' }, { key, signal })
          },
          toolState: async (id) => {
            guard(!halting && !signal.aborted, 'closed')
            const r = await client.read('tool', { id }, { signal })
            guard(r.session === job.session, 'wrong_assignment')
            return r
          },
        }
      : {}),
    // Read only pinned references. No token, arbitrary fetch or write handle is
    // passed to the executor. Delegate network authority separately if needed.
    note: async (id) => {
      const match = job.notes.find(([key]) => key === id)
      guard(match, 'unknown_input')
      if (options.witness) {
        const n = await client.read('witness.read', { view: 'note', id, session: job.session }, { signal })
        guard(n.version === match[1] && n.digest === match[2], 'inputs_changed')
        return n
      }
      signal.throwIfAborted()
      const key = JSON.stringify(match)
      let pending = options.inputs?.get(key)
      if (!pending) {
        pending = client
          .read('note', { id, version: match[1] }, { signal: options.signal })
          .then(async (n) => {
            guard(
              n.id === id &&
                n.version === match[1] &&
                n.project === client.project &&
                (!match[2] || match[2] === n.digest) &&
                (await digestJson({ title: n.title, body: n.body, source: n.source ?? null })) === n.digest,
              'inputs_changed',
            )
            return n
          })
        if (options.inputs && options.inputs.size < 64) options.inputs.set(key, pending)
        pending.catch(() => options.inputs?.delete(key))
      }
      const result = await pending
      signal.throwIfAborted()
      return structuredClone(result)
    },
    prerequisite: async (id) => {
      const match = job.prerequisites.find(([key]) => key === id)
      guard(match, 'unknown_input')
      if (options.witness) {
        const r = await client.read(
          'witness.read',
          { view: 'prerequisite', id, session: job.session },
          { signal },
        )
        guard(r.task === id && r.version === match[1], 'inputs_changed')
        return r
      }
      return client.evidence(match[1], { signal, expect: { task: id, current: true, accepted: true } })
    },
  }
  const shutdown = setTimeout(() => cancel(new PoggleError('execution_timeout')), options.maxRunMs)
  let onAbort
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(failure || new PoggleError('cancelled'))
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  let reportKey,
    submitted = false
  try {
    arm()
    let result
    try {
      result = await Promise.race([
        Promise.resolve().then(() => {
          signal.throwIfAborted()
          return perform(structuredClone(job), Object.freeze(maintain))
        }),
        cancelled,
      ])
    } catch (e) {
      if (signal.aborted || failure) throw e
      // Never copy an exception from the executor into a shared checkpoint.
      result = {
        action: 'block',
        progress: 'Executor stopped before producing a complete result.',
        next: 'Check the executor and confirm the last checkpoint before retrying.',
      }
    }
    halting = true
    clearTimeout(timer)
    await sending
    if (failure) throw failure
    signal.throwIfAborted()
    guard(asObject(result) && ['submit', 'handoff', 'block'].includes(result.action), 'invalid_report')
    guard(
      typeof result.progress === 'string' && result.progress.trim() && result.progress.length <= 4000,
      'progress_required',
    )
    if (result.action === 'submit') {
      guard(asObject(result.artifact) && asObject(result.usage), 'artifact_and_usage_required')
    } else guard(typeof result.next === 'string' && result.next.trim(), 'next_required')
    if (result.usage) setTotals(result.usage)
    // A result cannot replace the task, key, session or actor.
    reportKey = unique()
    const data = {
      ...identity,
      progress: result.progress,
      action: result.action,
      usage,
      ...(result.action === 'submit' ? { artifact: result.artifact } : { next: result.next }),
    }
    guard(client.now() < expires - 500, 'lease_lost')
    const r = options.witness
      ? await client.write(
          'witness',
          {
            action: result.action,
            session: job.session,
            usage,
            method: options.witness,
            ...(result.action === 'submit' ? { artifact: result.artifact } : {}),
          },
          { key: reportKey, signal },
        )
      : await client.report(data, { key: reportKey, signal })
    submitted = true
    disarm()
    if (options.confirm && r.run) {
      const checked = await client.evidence(r.run, {
        signal: options.signal,
        expect: {
          task: job.task,
          current: true,
          grade: r.verdict,
          output_digest: await digestJson(result.artifact),
        },
      })
      return {
        ...outcome,
        ...r,
        key: reportKey,
        checked: true,
        current: checked.claims.current,
        accepted: checked.claims.accepted,
        independent: checked.claims.independent,
      }
    }
    return { ...outcome, ...r, key: reportKey }
  } catch (e) {
    const error =
      failure ??
      (e instanceof PoggleError ? e : new PoggleError(signal.aborted ? 'cancelled' : 'executor_stopped'))
    return { ...fail(error.code, reportKey || error.key), ...(submitted ? { submitted: true } : {}) }
  } finally {
    halting = true
    clearTimeout(shutdown)
    disarm()
    signal.removeEventListener('abort', onAbort)
    stop.abort()
  }
}

// A dedicated credential cannot read project records, standards or the
// candidate result. Keep the independently configured method outside task text.
export async function runReproduction(
  client,
  { method, task, skills = [], perform, signal, heartbeatMs = 60000, maxRunMs = 900000, session } = {},
) {
  guard(client instanceof Poggle && typeof perform === 'function', 'executor_required')
  guard(
    typeof method === 'string' && method.trim().length > 0 && method.trim().length <= 180,
    'method_required',
  )
  guard(
    Number.isSafeInteger(heartbeatMs) &&
      heartbeatMs >= 1000 &&
      Number.isSafeInteger(maxRunMs) &&
      maxRunMs >= 1000 &&
      maxRunMs <= 86400000,
    'invalid_deadline',
  )
  const f = await client.focus({}, { witness: true, signal })
  guard(f.permissions.length === 1 && f.permissions[0] === 'witness', 'scope_required')
  const key = unique()
  let job
  if (session) {
    guard(
      f.assigned.some((s) => s.session === session && (!task || task === s.task)),
      'lease_lost',
    )
    job = await client.read('witness.read', { view: 'assignment', session }, { signal })
  } else {
    if (!f.active) return { state: 'idle', reason: 'paused', afterSeconds: 60 }
    const reply = await client.write(
      'witness',
      { action: 'claim', skills, ...(task ? { task } : {}) },
      { key, signal },
    )
    if (!reply.lease) return { state: 'idle', key, reason: reply.reason, afterSeconds: reply.afterSeconds }
    job = reply.lease
  }
  return executeLease(
    client,
    job,
    async (input, ctx) => {
      const { signal, usage, remaining, note, prerequisite, now } = ctx
      const result = await perform(
        input,
        Object.freeze({ signal, usage, remaining, note, prerequisite, now }),
      )
      guard(result && asObject(result.artifact) && asObject(result.usage), 'artifact_and_usage_required')
      return {
        action: 'submit',
        progress: 'Independent calculation',
        usage: result.usage,
        artifact: result.artifact,
      }
    },
    { signal, heartbeatMs, maxRunMs, witness: method },
  )
}
