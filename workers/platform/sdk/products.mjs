// Host-side comparisons against exact Admetos records. Never feed tool output,
// raw graph cards, hidden ids or arbitrary action requests into model context.
import { PoggleError } from './errors.mjs'
import { ProductReader, validTeam } from './mcp.mjs'
import { sourcePlanDigest } from '../shared/source-plan.ts'
export { sourcePlanDigest }
import { digestJson } from '../shared/attest.ts'
import { directory } from '../shared/products.ts'
import {
  cardFields,
  operateStates,
  productReads,
  relations,
  supportsDirectId,
} from '../shared/product-reads.ts'

const need = (ok, code = 'invalid_comparison') => {
  if (!ok) throw new PoggleError(code)
}
const record = (x) => x && typeof x === 'object' && !Array.isArray(x)
const own = (x, key) => (record(x) && Object.hasOwn(x, key) ? x[key] : undefined)
const pick = (obj, path) => path.split('.').reduce(own, obj)
const bounded = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi
const scope = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{1,95}$/.test(v)
const exact = (x, fields) => record(x) && Object.keys(x).every((k) => fields.includes(k))
const scalar = (v) =>
  typeof v === 'boolean' ||
  Number.isSafeInteger(v) ||
  (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+~-]{0,127}$/.test(v) && !/^(?:pga_|amk_)/i.test(v))
const timestamp = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(s) &&
  Number.isFinite(Date.parse(s))
const reasons = new Set([
  'read_contract',
  'read_unavailable',
  'read_response',
  'read_identity',
  'read_missing',
  'read_stale',
  'read_incomplete',
  'graph_unavailable',
  'wrong_workspace',
  'reauthorize',
  'rate_limited',
  'pending_approval',
  'mcp_unavailable',
  'mcp_initialization',
  'mcp_refused',
  'scope_required',
  'gateway_indeterminate',
  'token_required',
  'wrong_credential',
  'invalid_token',
])
function parseUrn(urn) {
  need(typeof urn === 'string' && urn.length <= 192)
  const match = /^urn:admetos:([a-z][a-z0-9-]+):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$/.exec(urn)
  need(match)
  const [, app, kind, id] = match
  const is = own(own(directory, app)?.kinds, kind)
  need(is && !['.', '..'].includes(id), 'unknown_record')
  return { app, kind, id, is }
}
function compile(check) {
  need(record(check))
  const { key, urn, via, expect } = check
  need(typeof key === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(key))
  const { app, kind, id, is } = parseUrn(urn)
  if (via === 'link') {
    const { relation, direction, other, pages = 1 } = check
    need(exact(check, ['key', 'urn', 'via', 'relation', 'direction', 'other', 'pages']))
    need(
      relations.includes(relation) && ['incoming', 'outgoing'].includes(direction) && bounded(pages, 1, 4),
    )
    parseUrn(other)
    return {
      key,
      urn,
      via,
      pages,
      relation,
      direction,
      other,
      tool: 'admetos.related',
      args: { urn, direction, limit: 25 },
    }
  }
  need(['product', 'graph'].includes(via) && record(expect))
  const entries = Object.entries(expect)
  need(entries.length > 0 && entries.length <= 5 && entries.every(([, v]) => scalar(v)))
  if (via === 'graph') {
    need(exact(check, ['key', 'urn', 'via', 'expect', 'maxAgeSeconds']))
    const maxAgeSeconds = check.maxAgeSeconds ?? 3600
    need(bounded(maxAgeSeconds, 1, 604800))
    const fields = own(cardFields, is) ?? []
    need(entries.every(([field, value]) => (field === 'exists' ? value === true : fields.includes(field))))
    return { key, urn, via, app, kind, is, expect, maxAgeSeconds, tool: 'admetos.object', args: { urn } }
  }
  need(exact(check, ['key', 'urn', 'via', 'expect']))
  const profile = own(productReads, app + '.' + kind)
  need(profile, 'no_product_read')
  const variants = profile.variants.filter((v) => entries.every(([f]) => Object.hasOwn(v.fields, f)))
  need(variants.length > 0)
  if (app === 'operate' && Object.hasOwn(expect, 'category'))
    need(Object.hasOwn(operateStates, expect.category))
  need(supportsDirectId(app, id, kind))
  const args = { [profile.argument]: profile.form === 'urn' ? urn : id, ...profile.fixed }
  return {
    key,
    urn,
    via,
    app,
    expect,
    variants: profile.variants,
    echo: (profile.echo ?? '') + id,
    name: profile.tool,
    tool: app + '.' + profile.tool,
    args,
  }
}
function answer(row, expected, fields) {
  const values = {}
  for (const k of Object.keys(expected)) {
    const value = fields ? pick(row, fields[k]) : k === 'exists' ? true : own(row, k)
    need(scalar(value) && typeof value === typeof expected[k], 'read_missing')
    values[k] = value
  }
  return Object.keys(expected).every((k) => values[k] === expected[k]) ? 'match' : 'different'
}
function product(plan, data) {
  const variants = plan.variants
    .map((v) => ({ row: v.at ? own(data, v.at) : data, v }))
    .filter(({ v, row }) => own(row, v.id) !== undefined)
  need(variants.length === 1, 'read_identity')
  const [{ row, v }] = variants
  need(own(row, v.id) === plan.echo, 'read_identity')
  need(
    Object.keys(plan.expect).every((k) => Object.hasOwn(v.fields, k)),
    'read_missing',
  )
  if (plan.app === 'operate' && Object.hasOwn(plan.expect, 'category')) {
    if (v.at) {
      need(Object.hasOwn(operateStates, pick(row, 'status.category')), 'read_missing')
    } else {
      // The person view returns all list statuses. A nearby completed
      // status says nothing about which one belongs to this task.
      const current = own(row, 'statusId')
      const statuses = own(row, 'statuses')
      need(typeof current === 'string' && scalar(current) && Array.isArray(statuses), 'read_missing')
      const matches = statuses.filter((s) => own(s, 'id') === current)
      need(
        matches.length === 1 && Object.hasOwn(operateStates, own(matches[0], 'category')),
        'read_missing',
      )
      return answer({ ...row, selected: matches[0] }, plan.expect, v.fields)
    }
  }
  return answer(row, plan.expect, v.fields)
}
function graph(plan, data, now) {
  need(
    data?.urn === plan.urn && data.app === plan.app && data.kind === plan.kind && data.card?.is === plan.is,
    'read_identity',
  )
  const at = Date.parse(data.updated)
  need(timestamp(data.updated) && at <= now + 5000 && now - at < plan.maxAgeSeconds * 1000, 'read_stale')
  return {
    status: answer(data.card, plan.expect),
    updated: new Date(at).toISOString(),
    expires: at + plan.maxAgeSeconds * 1000,
  }
}
// A page is shared only by checks from the same batch for the same
// record and direction. Each retains its own stopping point and evidence.
// No cursor or row survives this call, even when a later page fails.
async function links(reader, plans, signal, outcomes) {
  const [p] = plans
  const read = await reader.related(signal)
  const seen = new Set()
  let cursor
  let active = plans
  for (let page = 1; active.length; page++) {
    signal.throwIfAborted()
    const data = await read({ ...p.args, ...(cursor ? { cursor } : {}) })
    signal.throwIfAborted()
    need(data?.urn === p.urn, 'read_identity')
    const rows = own(data, p.direction)
    need(
      Array.isArray(rows) &&
        rows.length <= p.args.limit &&
        rows.every((x) => typeof x?.urn === 'string' && relations.includes(x.rel)),
      'read_response',
    )
    const at = Date.now()
    const found = new Set(rows.map((r) => r.rel + '|' + r.urn))
    active = active.filter((q) => {
      if (!found.has(q.relation + '|' + q.other)) return true
      outcomes.set(q.key, at)
      return false
    })
    if (!active.length) break
    if (!data.next || !Object.hasOwn(data.next, p.direction)) throw new PoggleError('read_missing')
    cursor = data.next[p.direction]
    need(
      typeof cursor === 'string' &&
        cursor.startsWith(p.direction[0] + '.') &&
        cursor.length <= 1024 &&
        cursor.length > 2 &&
        !seen.has(cursor),
      'read_response',
    )
    seen.add(cursor)
    active = active.filter((q) => {
      if (page < q.pages) return true
      outcomes.set(q.key, 'read_incomplete')
      return false
    })
  }
}
// Costs and execution must use the same groups. Reserve the longest walk,
// not the sum of overlapping walks. Keep incoming and outgoing apart.
function batchPlan(plans) {
  const pending = new Map()
  plans.forEach((q, i) => {
    const k = q.tool + ':' + (q.via === 'link' ? q.direction + ':' : '') + q.urn
    if (!pending.has(k)) pending.set(k, { indexes: [], pages: 1 })
    const row = pending.get(k)
    row.indexes.push(i)
    row.pages = Math.max(row.pages, q.pages ?? 1)
  })
  const groups = [...pending.values()]
  const maxReads = groups.reduce((n, row) => n + row.pages, 0)
  return { groups, maxReads }
}
function quote(plans) {
  const { groups, maxReads } = batchPlan(plans)
  const direct = new Set(plans.filter((p) => p.via === 'product').map((p) => p.tool))
  return { checks: plans.length, groups: groups.length, maxReads, definitionCalls: direct.size * 2 }
}
function request(plan) {
  const { tool, urn, via, expect, args, maxAgeSeconds, other, relation, pages } = plan
  const compare =
    via === 'link' ? { other, relation, pages } : { expect, ...(maxAgeSeconds ? { maxAgeSeconds } : {}) }
  return structuredClone({ tool, target: urn, arguments: { via, input: args, ...compare } })
}

// Only a trusted supervisor provides the plan, gateway credential and limits.
// The public interface takes saved names. Construct a new host for a new plan.
export class AdmetosSources {
  #reader
  #plan = new Map()
  #parallel
  #remaining
  #active = 0
  #cooldown = 0
  #timeout
  constructor({
    team,
    org,
    project,
    gatewayToken,
    checks,
    budget,
    parallel = 4,
    timeoutMs = 15000,
    fetch: send = globalThis.fetch,
  }) {
    need(scope(org) && scope(project), 'scope_required')
    need(
      typeof gatewayToken === 'function' || (typeof gatewayToken === 'string' && gatewayToken.length >= 20),
      'gateway_token_required',
    )
    need(
      typeof send === 'function' && bounded(timeoutMs, 500, 60000) && bounded(parallel, 1, 16),
      'invalid_transport',
    )
    need(Array.isArray(checks) && bounded(checks.length, 1, 4096))
    for (const def of structuredClone(checks)) {
      const plan = compile(def)
      need(!this.#plan.has(plan.key))
      this.#plan.set(plan.key, plan)
    }
    const limit = budget ?? [...this.#plan.values()].reduce((sum, p) => sum + (p.pages ?? 1), 0)
    need(bounded(limit, 1, 100000), 'invalid_budget')
    this.#parallel = parallel
    this.#remaining = limit
    this.#timeout = timeoutMs
    this.#reader = new ProductReader({
      team,
      org,
      send,
      timeout: timeoutMs,
      credential: typeof gatewayToken === 'function' ? gatewayToken : () => gatewayToken,
    })
    Object.defineProperties(this, {
      org: { value: org },
      project: { value: project },
      team: { value: team },
    })
  }
  get remaining() {
    return this.#remaining
  }
  #get(name) {
    need(this.#plan.has(name), 'comparison_required')
    return this.#plan.get(name)
  }
  #assert(client) {
    need(
      client?.org === this.org &&
        client?.project === this.project &&
        (client.team == null || client.team === this.team),
      'wrong_workspace',
    )
  }
  request(name) {
    return request(this.#get(name))
  }
  #unknown(plan, reason) {
    return {
      key: plan.key,
      via: plan.via,
      status: 'unknown',
      reason,
      ...(reason === 'rate_limited'
        ? {
            afterSeconds: Math.max(1, Math.ceil((this.#cooldown - Date.now()) / 1000)),
          }
        : {}),
    }
  }
  // Pure upper bound on business reads, including continuation pages.
  quote(names) {
    need(
      Array.isArray(names) && bounded(names.length, 1, 256) && new Set(names).size === names.length,
      'comparison_required',
    )
    return quote(names.map((name) => this.#get(name)))
  }
  // Examine only the installed descriptions for saved, typed requests.
  // Exact arguments stay on this host. No comparison allowance is spent.
  async inspect(names, { signal } = {}) {
    need(
      Array.isArray(names) && bounded(names.length, 1, 256) && new Set(names).size === names.length,
      'comparison_required',
    )
    const plans = names.map((name) => this.#get(name))
    const group = new Map()
    const { maxReads: budget } = batchPlan(plans)
    for (const p of plans) {
      if (!group.has(p.tool))
        group.set(p.tool, {
          tool: p.tool,
          app: p.via === 'product' ? p.app : 'admetos',
          name: p.via === 'product' ? p.name : p.via === 'graph' ? 'admetos_object' : 'admetos_related',
          inputs: [],
        })
      group.get(p.tool).inputs.push(p.args)
    }
    const deadline = AbortSignal.timeout(this.#timeout)
    const live = signal ? AbortSignal.any([signal, deadline]) : deadline
    const tools = Array.from(group.values(), (v) => ({
      tool: v.tool,
      checks: v.inputs.length,
      status: 'unchecked',
    }))
    let afterSeconds = 0
    const failure = (err) => {
      if (signal?.aborted) return 'canceled'
      if (deadline.aborted) return 'timeout'
      const code = err instanceof PoggleError && reasons.has(err.code) ? err.code : 'read_unavailable'
      if (code === 'rate_limited') {
        afterSeconds = Math.max(afterSeconds, bounded(err.afterSeconds, 1, 86400) ? err.afterSeconds : 60)
        this.#cooldown = Math.max(this.#cooldown, Date.now() + afterSeconds * 1000)
      }
      return code
    }
    const pending = Array.from(group.values())
    const left = () => Math.max(0, Math.ceil((this.#cooldown - Date.now()) / 1000))
    need(this.#active === 0, 'reader_busy')
    if (live.aborted || left()) {
      const reason = live.aborted ? 'canceled' : 'rate_limited'
      for (const tool of tools) tool.status = reason
      return {
        scope: 'definitions',
        supported: false,
        checks: plans.length,
        maxReads: budget,
        blocked: tools.length,
        tools,
        ...(left() ? { afterSeconds: left() } : {}),
      }
    }
    const abort = () => new PoggleError('canceled')
    let stop
    const expired = new Promise((_, reject) => {
      stop = () => reject(abort())
      if (live.aborted) stop()
      else live.addEventListener('abort', stop, { once: true })
    })
    // Reserve this host for the metadata pass, including on cancellation.
    this.#active = this.#parallel
    try {
      const inspect = await Promise.race([expired, this.#reader.catalog(live)])
      let cursor = 0
      const lane = async () => {
        while (cursor < pending.length && !afterSeconds && !live.aborted) {
          const i = cursor++,
            p = pending[i]
          try {
            await Promise.race([expired, inspect(p.app, p.name, p.inputs)])
            live.throwIfAborted()
            tools[i].status = 'supported'
          } catch (e) {
            tools[i].status = failure(e)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(this.#parallel, pending.length) }, lane))
    } catch (e) {
      const reason = failure(e)
      for (const tool of tools) if (tool.status === 'unchecked') tool.status = reason
    } finally {
      this.#active = 0
      live.removeEventListener('abort', stop)
    }
    for (const tool of tools)
      if (tool.status === 'unchecked') tool.status = afterSeconds ? 'rate_limited' : failure()
    const blocked = tools.filter((t) => t.status !== 'supported').length
    return {
      scope: 'definitions',
      supported: blocked === 0 && !live.aborted,
      checks: plans.length,
      maxReads: budget,
      blocked,
      tools,
      ...(afterSeconds ? { afterSeconds } : {}),
    }
  }
  async #inspect(plans, signal) {
    const [p] = plans
    if (this.#cooldown > Date.now()) return plans.map((q) => this.#unknown(q, 'rate_limited'))
    if (signal?.aborted) return plans.map((q) => this.#unknown(q, 'canceled'))
    const deadline = AbortSignal.timeout(this.#timeout)
    const live = signal ? AbortSignal.any([signal, deadline]) : deadline
    const failure = (e) => {
      const reason = signal?.aborted
        ? 'canceled'
        : deadline.aborted
          ? 'timeout'
          : e instanceof PoggleError && reasons.has(e.code)
            ? e.code
            : 'read_unavailable'
      if (reason === 'rate_limited') {
        const seconds = bounded(e.afterSeconds, 1, 86400) ? e.afterSeconds : 60
        this.#cooldown = Math.max(this.#cooldown, Date.now() + seconds * 1000)
      }
      return reason
    }
    let stop
    const expired = new Promise((_, reject) => {
      stop = () => reject(new PoggleError('read_timeout'))
      if (live.aborted) stop()
      else live.addEventListener('abort', stop, { once: true })
    })
    const outcomes = new Map()
    const read = async () => {
      live.throwIfAborted()
      if (p.via === 'link') return links(this.#reader, plans, live, outcomes)
      if (p.via === 'graph')
        return this.#reader.read({ app: 'admetos', name: 'admetos_object', args: p.args }, live)
      return this.#reader.read(p, live)
    }
    let data, failed
    try {
      data = await Promise.race([expired, read()])
      live.throwIfAborted()
    } catch (e) {
      failed = failure(e)
    } finally {
      live.removeEventListener('abort', stop)
    }
    const observed = Date.now()
    return Promise.all(
      plans.map(async (q) => {
        const outcome = outcomes.get(q.key)
        if (typeof outcome === 'string') return this.#unknown(q, outcome)
        if (failed && !outcome) return this.#unknown(q, failed)
        if (q.via === 'link' && typeof outcome !== 'number') return this.#unknown(q, 'read_incomplete')
        const at = outcome ?? observed
        try {
          const answer =
            q.via === 'graph'
              ? graph(q, data, at)
              : { status: q.via === 'link' ? 'match' : product(q, data) }
          const result = { key: q.key, via: q.via, ...answer, at }
          const digest = await digestJson({
            org: this.org,
            project: this.project,
            team: this.team,
            request: request(q),
            result,
          })
          return { ...result, digest }
        } catch (e) {
          return this.#unknown(q, failure(e))
        }
      }),
    )
  }
  #reserve(plans) {
    if (Date.now() < this.#cooldown)
      throw new PoggleError('rate_limited', 429, {
        afterSeconds: Math.ceil((this.#cooldown - Date.now()) / 1000),
      })
    const required = plans.reduce((n, p) => n + (p.pages ?? 1), 0)
    need(this.#remaining >= required, 'read_budget')
    this.#remaining -= required
  }
  async check(names, { signal } = {}) {
    need(
      Array.isArray(names) && bounded(names.length, 1, 256) && new Set(names).size === names.length,
      'comparison_required',
    )
    const plans = names.map((name) => this.#get(name))
    signal?.throwIfAborted()
    const { groups } = batchPlan(plans)
    const slots = Math.min(this.#parallel - this.#active, groups.length)
    need(slots > 0, 'reader_busy')
    this.#reserve(groups)
    let next = 0
    const results = new Array(plans.length)
    const lane = async () => {
      this.#active++
      try {
        while (next < groups.length) {
          const { indexes } = groups[next++]
          const values = await this.#inspect(
            indexes.map((i) => plans[i]),
            signal,
          )
          indexes.forEach((i, j) => {
            results[i] = values[j]
          })
        }
      } finally {
        this.#active--
      }
    }
    await Promise.all(Array.from({ length: slots }, lane))
    return results
  }
  // Matching gateway observations alone confer no authority. Only the
  // separate, exact rule below can produce a signed task observation.
  async confirm(client, names, { rule, digest, pin, key, session, signal } = {}) {
    this.#assert(client)
    need(
      scope(rule) &&
        typeof digest === 'string' &&
        /^[0-9a-f]{64}$/.test(digest) &&
        typeof pin === 'string' &&
        /^[A-Za-z0-9_-]{43}$/.test(pin) &&
        typeof key === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,119}$/.test(key) &&
        (session === undefined || scope(session)),
      'expectation_required',
    )
    need(Array.isArray(names) && bounded(names.length, 1, 2) && new Set(names).size === names.length)
    const selected = [...names]
    const plans = selected.map((name) => this.#get(name))
    const graph = plans.find((p) => p.via === 'graph')
    need(
      graph && plans.every((p) => p === graph || (p.via === 'product' && p.urn === graph.urn)),
      'graph_required',
    )
    const current = await client.read('effect', { id: rule, limit: 1 }, { signal })
    const { id, project, name, source, condition, created, author, ttl, daily, sessionOnly } = current
    need(
      current.state === 'active' &&
        id === rule &&
        current.digest === digest &&
        project === this.project &&
        source === 'admetos' &&
        (!sessionOnly || session) &&
        digest ===
          (await digestJson({
            id,
            project,
            name,
            source,
            condition,
            created,
            author,
            ttl,
            daily,
            sessionOnly,
          })) &&
        condition.urn === graph.urn &&
        Object.keys(graph.expect).length === 1 &&
        (condition.effect === 'record_exists'
          ? graph.expect.exists === true
          : condition.effect === 'field_changed' &&
            Object.hasOwn(graph.expect, condition.field) &&
            graph.expect[condition.field] === condition.value),
      'wrong_rule',
    )
    const checks = await this.check(selected, { signal })
    const ok = () =>
      checks.every((r) => r.status === 'match' && (r.expires === undefined || r.expires > Date.now()))
    if (!ok()) return { verified: false, checks }
    const signed = await client.observeEffect(
      { id: rule, digest, ...(session ? { session } : {}) },
      { key, pin, signal },
    )
    const verified =
      ok() &&
      signed.current === true &&
      signed.source === 'admetos' &&
      signed.result === 'verified' &&
      signed.key === pin &&
      signed.expires > Date.now()
    return {
      verified,
      checks,
      proof: signed.id,
      ...(verified
        ? {
            expires: Math.min(signed.expires, checks.find((r) => r.via === 'graph').expires),
            ...(session ? { observation: signed.observation } : { output: signed.output }),
          }
        : {}),
    }
  }
  async dispatch(client, name, { id, expected, digest }, { key, signal } = {}) {
    this.#assert(client)
    const p = this.#get(name)
    need(this.#active < this.#parallel, 'reader_busy')
    signal?.throwIfAborted()
    this.#reserve([p])
    this.#active++
    try {
      let comparison
      const result = await client.dispatch(
        { id, expected, digest, ...request(p) },
        async ({ signal: live }) => {
          ;[comparison] = await this.#inspect([p], live)
          const { status, digest: hash } = comparison
          // A read is never a change receipt, even on a match. A missed read
          // is inconclusive. No provider data goes into the project log.
          return {
            outcome: 'no_effect',
            evidence:
              'Read only. Comparison ' + status + (hash ? ' · ' + hash : '') + '. No change requested.',
          }
        },
        { key, signal, guardIntent: true },
      )
      need(result.state === 'no_effect' && comparison, 'tool_reconcile')
      return { result, comparison }
    } finally {
      this.#active--
    }
  }
}

// Parse an operator-reviewed, one-pass plan. Never spread imported settings
// into an SDK constructor. Credentials and the route belong to the host.
export function sourceOptions(client, profile) {
  need(
    exact(profile, ['type', 'org', 'team', 'project', 'checks']) &&
      profile.type === 'poggle.sources.v1' &&
      scope(profile.org) &&
      scope(profile.project) &&
      validTeam(profile.team) &&
      Array.isArray(profile.checks) &&
      bounded(profile.checks.length, 1, 256),
    'invalid_profile',
  )
  need(
    client?.transport === 'admetos' &&
      client.org === profile.org &&
      client.team === profile.team &&
      client.project === profile.project,
    'scope_changed',
  )
  const checks = structuredClone(profile.checks)
  const names = new Set()
  for (const check of checks) {
    const { key } = compile(check)
    need(!names.has(key), 'invalid_profile')
    names.add(key)
  }
  return { team: client.team, org: client.org, project: client.project, checks }
}
function inspectionReport(report, digest) {
  return { schema: 'poggle.sources.inspect/1', digest, ...report }
}
export function inspectionSummary(report) {
  const { supported, checks, blocked, maxReads, afterSeconds } = report
  return { supported, checks, maxReads, blocked, ...(afterSeconds ? { afterSeconds } : {}) }
}
async function prepareSources(client, profile, { sourcePin, checked, maxReads }) {
  need(maxReads === undefined || bounded(maxReads, 0, 1024), 'invalid_budget')
  const approved = structuredClone(profile)
  const options = sourceOptions(client, approved)
  const digest = await sourcePlanDigest(approved)
  if (checked || sourcePin !== undefined) {
    need(typeof sourcePin === 'string' && /^[0-9a-f]{64}$/.test(sourcePin), 'source_pin_required')
    need(sourcePin === digest, 'source_plan_changed')
  }
  return { options, digest }
}
// Validation and pricing are entirely local. No transport or token is needed.
// A local quote says nothing about current grants, installed tools or data.
export async function quoteSources({ org, team, project }, profile, { sourcePin, maxReads } = {}) {
  const { options, digest } = await prepareSources({ org, team, project, transport: 'admetos' }, profile, {
    sourcePin,
    maxReads,
  })
  const cost = quote(options.checks.map(compile))
  return {
    schema: 'poggle.sources.quote/1',
    scope: 'local',
    digest,
    ...cost,
    ...(maxReads === undefined ? {} : { budget: maxReads, withinBudget: cost.maxReads <= maxReads }),
  }
}
function fixedPrincipal(get) {
  if (typeof get !== 'function') return get
  let pinned,
    changed = false
  return async () => {
    if (changed) throw new PoggleError('reauthorize')
    const token = await get()
    if (pinned === undefined) pinned = token
    if (changed || token !== pinned) {
      changed = true
      throw new PoggleError('reauthorize')
    }
    return token
  }
}
async function approvedSources(client, profile, { gatewayToken, fetch, ...settings }) {
  const { options, digest } = await prepareSources(client, profile, settings)
  const host = new AdmetosSources({
    ...options,
    gatewayToken: settings.checked ? fixedPrincipal(gatewayToken) : gatewayToken,
    fetch,
  })
  const names = options.checks.map((c) => c.key)
  return { host, digest, names }
}
// This does not read any workspace record, including Poggle focus. Metadata
// cannot authorize dispatch, confirm a record, or prove an external effect.
export async function inspectSources(client, profile, { signal, ...options } = {}) {
  const { host, digest, names } = await approvedSources(client, profile, options)
  return inspectionReport(await host.inspect(names, { signal }), digest)
}
// The host checks the exact approved plan and every definition before the
// first graph or product read. Govern and each product remain authoritative.
export async function checkedSources(client, profile, { signal, ...options } = {}) {
  const { host, digest, names } = await approvedSources(client, profile, { ...options, checked: true })
  const { maxReads } = host.quote(names)
  if (options.maxReads !== undefined && maxReads > options.maxReads)
    return { matched: false, checked: false, reason: 'read_budget', maxReads, budget: options.maxReads }
  const review = await host.inspect(names, { signal })
  if (!review.supported) return { matched: false, checked: false, review: inspectionReport(review, digest) }
  signal?.throwIfAborted()
  const status = await client.doctor({ signal })
  need(status.active, 'inactive_project')
  need(status.pinned, 'proof_key_unconfirmed')
  const results = await host.check(names, { signal })
  const summary = sourceSummary(results)
  return { checked: true, digest, ...summary }
}
export async function compareSources(
  client,
  profile,
  { gatewayToken, signal, fetch, sourcePin, maxReads } = {},
) {
  const { host, names } = await approvedSources(client, profile, {
    gatewayToken,
    fetch,
    sourcePin,
    maxReads,
  })
  need(maxReads === undefined || host.quote(names).maxReads <= maxReads, 'read_budget')
  const status = await client.doctor({ signal })
  need(status.active, 'inactive_project')
  const results = await host.check(names, { signal })
  return {
    matched: results.every(
      (x) => x.status === 'match' && (x.expires === undefined || x.expires > Date.now()),
    ),
    results,
  }
}

// Aggregate only known status codes. Untrusted keys, URLs, field values,
// identifiers and gateway messages cannot reach the summary.
export function sourceSummary(results) {
  need(Array.isArray(results) && results.length > 0, 'comparison_required')
  const counts = { checks: results.length, match: 0, different: 0, unknown: 0, reasons: {} }
  const now = Date.now()
  let afterSeconds = 0
  for (const r of results) {
    need(record(r) && ['match', 'different', 'unknown'].includes(r.status), 'invalid_comparison')
    const stale = r.expires !== undefined && (!Number.isSafeInteger(r.expires) || r.expires <= now)
    const status = stale ? 'unknown' : r.status
    counts[status]++
    if (status === 'unknown') {
      const reason = stale
        ? 'read_stale'
        : reasons.has(r.reason) || r.reason === 'timeout' || r.reason === 'canceled'
          ? r.reason
          : 'read_unavailable'
      counts.reasons[reason] = (counts.reasons[reason] ?? 0) + 1
      if (reason === 'rate_limited')
        afterSeconds = Math.max(afterSeconds, bounded(r.afterSeconds, 1, 86400) ? r.afterSeconds : 60)
    }
  }
  return { ...counts, ...(afterSeconds ? { afterSeconds } : {}), matched: counts.checks === counts.match }
}
