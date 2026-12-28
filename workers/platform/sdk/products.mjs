// Host-side comparisons against exact Admetos records. Never feed tool output,
// raw graph cards, hidden ids or arbitrary action requests into model context.
import { PoggleError } from './errors.mjs'
import { ProductReader } from './mcp.mjs'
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
async function link(reader, p, signal) {
  let cursor
  const seen = new Set()
  for (let i = 0; i < p.pages; i++) {
    const data = await reader.read(
      { app: 'admetos', name: 'admetos_related', args: { ...p.args, ...(cursor ? { cursor } : {}) } },
      signal,
    )
    need(data?.urn === p.urn, 'read_identity')
    const rows = own(data, p.direction)
    need(
      Array.isArray(rows) &&
        rows.length <= p.args.limit &&
        rows.every((x) => typeof x?.urn === 'string' && relations.includes(x.rel)),
      'read_response',
    )
    if (rows.some((r) => r.urn === p.other && r.rel === p.relation)) return 'match'
    // Absence in a projection does not establish that a relationship is absent.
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
  }
  throw new PoggleError('read_incomplete')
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
    const read = async () => {
      live.throwIfAborted()
      if (p.via === 'link') return link(this.#reader, p, live)
      if (p.via === 'graph')
        return this.#reader.read({ app: 'admetos', name: 'admetos_object', args: p.args }, live)
      return this.#reader.read(p, live)
    }
    try {
      const data = await Promise.race([expired, read()])
      live.throwIfAborted()
      const at = Date.now()
      // One observation time for all fields. Missing or unusable fields
      // do not spoil independent checks on the same response.
      return await Promise.all(
        plans.map(async (q) => {
          try {
            const outcome =
              q.via === 'graph'
                ? graph(q, data, at)
                : { status: q.via === 'link' ? data : product(q, data) }
            const result = { key: q.key, via: q.via, ...outcome, at }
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
    } catch (e) {
      const reason = failure(e)
      return plans.map((q) => this.#unknown(q, reason))
    } finally {
      live.removeEventListener('abort', stop)
    }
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
    // Group only identical record requests made together by this host.
    // No cache of records across batches, credentials, projects or hosts.
    const pending = new Map()
    plans.forEach((q, i) => {
      const key = q.via === 'link' ? q.key : q.tool + ':' + q.urn
      if (!pending.has(key)) pending.set(key, [])
      pending.get(key).push(i)
    })
    const groups = [...pending.values()]
    const slots = Math.min(this.#parallel - this.#active, groups.length)
    need(slots > 0, 'reader_busy')
    this.#reserve(groups.map((g) => plans[g[0]]))
    let next = 0
    const results = new Array(plans.length)
    const lane = async () => {
      this.#active++
      try {
        while (next < groups.length) {
          const indexes = groups[next++]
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
export async function compareSources(client, profile, { gatewayToken, signal, fetch } = {}) {
  const options = sourceOptions(client, profile)
  const host = new AdmetosSources({ ...options, gatewayToken, fetch })
  const status = await client.doctor({ signal })
  need(status.active, 'inactive_project')
  const results = await host.check(
    options.checks.map((c) => c.key),
    { signal },
  )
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
