import { supportsRequest } from './read-contract.mjs'
import { PoggleError } from './errors.mjs'
// Both endpoints speak JSON-RPC over Streamable HTTP, without session IDs.
// The host selects the route. No command may change routes or supply a URL.
const direct = 'https://admetos.si/mcp/apps/poggle'
const gateway = 'https://admetos.si/mcp'
const protocol = '2025-11-25'
const tools = Object.freeze({
  'work.plan': 'plan',
  'workflow.start': 'plan',
  'work.claim': 'claim',
  'work.step': 'report',
  verify: 'verify',
  witness: 'witness',
  'witness.read': 'witness_read',
  'effect.check': 'observe_effect',
  'stream.dispatch': 'deliver',
  'session.record': 'record',
  'change.propose': 'propose',
  'rollout.sample': 'sample',
  'tool.call': 'tool_call',
})
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const valid = (ok, code) => {
  if (!ok) throw new PoggleError(code)
}
export const validTeam = (slug) =>
  typeof slug === 'string' && slug !== 'apps' && /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(slug)
const known = (s) => typeof s === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(s)
async function read(response) {
  const limit = 4 * 1024 * 1024
  valid(response.body && Number(response.headers.get('content-length') || 0) <= limit, 'mcp_response')
  const chunks = []
  let n = 0
  for await (const data of response.body) {
    n += data.byteLength
    valid(n <= limit, 'mcp_response')
    chunks.push(data)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new PoggleError('mcp_response')
  }
}
function message(result, tool) {
  valid(isObject(result), 'mcp_response')
  const info = result.structuredContent
  if (!result.isError) return result
  if (
    result._meta?.['com.admetos/pending'] === true &&
    info?.status === 'pending_approval' &&
    info.tool === tool
  ) {
    throw new PoggleError('pending_approval', 409, {
      approval: info.approval?.id,
      expiresAt: info.approval?.expiresAt,
      trace: info.traceId,
    })
  }
  if (
    result._meta?.['com.admetos/indeterminate'] === true &&
    info?.status === 'indeterminate' &&
    info.tool === tool
  ) {
    throw new PoggleError('gateway_indeterminate', 0, { trace: info.traceId })
  }
  let reason
  try {
    reason = JSON.parse(result.content[0].text)
  } catch {}
  throw new PoggleError(known(reason?.code) ? reason.code : 'mcp_refused', 403)
}
function resultOf(result, name) {
  const { content } = message(result, name)
  valid(
    content?.length === 1 && content[0]?.type === 'text' && typeof content[0].text === 'string',
    'mcp_response',
  )
  let parsed
  try {
    parsed = JSON.parse(content[0].text)
  } catch {
    throw new PoggleError('mcp_response')
  }
  valid(isObject(parsed), 'mcp_response')
  return parsed
}
const entries = (commands, scope) =>
  commands.map(({ op, key, input }) => {
    const name = Object.hasOwn(tools, op) ? tools[op] : 'view'
    const args =
      op === 'workflow.start' ? { workflow: input } : name === 'view' ? { view: op, input } : { ...input }
    valid(!Object.hasOwn(args, 'scope') && (!key || !Object.hasOwn(args, 'key')), 'invalid_input')
    return { name, args: { ...args, scope, ...(key ? { key } : {}) }, key }
  })

class McpChannel {
  #url
  #gateway
  #send
  #credential
  #timeout
  #org
  #team
  constructor({ transport, team, org, send, credential, timeout }) {
    this.#gateway = transport === 'admetos'
    valid(this.#gateway ? validTeam(team) : transport === 'mcp' && team === undefined, 'invalid_transport')
    this.#url = this.#gateway ? gateway + '/' + team : direct
    this.#send = send
    this.#credential = credential
    this.#org = org
    this.#team = team
    this.#timeout = timeout
  }
  async token() {
    let value
    try {
      value = await this.#credential()
    } catch (e) {
      if (e instanceof PoggleError && e.code === 'reauthorize') throw new PoggleError('reauthorize')
      throw new PoggleError('token_required')
    }
    valid(typeof value === 'string' && /^[A-Za-z0-9._~-]{20,16000}$/.test(value), 'invalid_token')
    valid(!this.#gateway || !value.startsWith('pga_'), 'wrong_credential')
    return value
  }
  async fetch(token, opts, signal, path = '') {
    signal?.throwIfAborted()
    const deadline = AbortSignal.timeout(this.#timeout)
    const r = await this.#send(this.#url + path, {
      ...opts,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/json, text/event-stream',
        ...(opts.body ? { 'content-type': 'application/json' } : {}),
        'mcp-protocol-version': protocol,
      },
    })
    if (!r.ok) {
      await r.body?.cancel().catch(() => {})
      const code =
        { 401: 'reauthorize', 403: 'scope_required', 404: 'mcp_unavailable', 429: 'rate_limited' }[
          r.status
        ] || 'http_' + r.status
      throw new PoggleError(code, r.status, {
        afterSeconds: Number(r.headers.get('retry-after')) || undefined,
      })
    }
    return r
  }
  async #rpc(token, method, params, signal) {
    const notice = method === 'notifications/initialized'
    const id = notice ? undefined : crypto.randomUUID()
    const response = await this.fetch(
      token,
      { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) },
      signal,
    )
    if (notice) {
      await response.body?.cancel().catch(() => {})
      valid(response.status === 202 || response.status === 204, 'mcp_initialization')
      return
    }
    const rpc = await read(response)
    valid(rpc?.id === id && rpc.jsonrpc === '2.0', 'mcp_response')
    if (rpc.error) throw new PoggleError('mcp_refused', 403, { trace: rpc.error.data?.traceId })
    valid(isObject(rpc.result), 'mcp_response')
    return rpc.result
  }
  call(token, name, args, signal) {
    return this.#rpc(token, 'tools/call', { name, arguments: args }, signal)
  }
  async discover(token, signal, strict = false) {
    const hello = await this.#rpc(
      token,
      'initialize',
      {
        protocolVersion: protocol,
        capabilities: {},
        clientInfo: { name: 'poggle-project-runner', version: '1.0.0' },
      },
      signal,
    )
    valid(
      hello.serverInfo?.name === (this.#gateway ? 'admetos' : 'poggle') &&
        hello.protocolVersion === protocol,
      'mcp_initialization',
    )
    const scope = hello._meta?.['com.admetos/workspace']
    if (this.#gateway && (strict || scope !== undefined)) {
      valid(scope?.id === this.#org && scope?.slug === this.#team, 'wrong_workspace')
    }
    await this.#rpc(token, 'notifications/initialized', {}, signal)
    const { tools } = await this.#rpc(token, 'tools/list', {}, signal)
    valid(Array.isArray(tools), 'mcp_unavailable')
    return tools
  }
}

export class ProjectTransport {
  #channel
  #gateway
  #cache
  #scope
  constructor(options) {
    this.#channel = new McpChannel(options)
    this.#gateway = options.transport === 'admetos'
    this.#scope = { org: options.org, project: options.project }
  }
  async #discover(token, signal) {
    const tools = await this.#channel.discover(token, signal)
    if (!this.#gateway) return new Map(tools.map((t) => [t.name, t]))
    valid(
      ['admetos_search', 'admetos_describe', 'admetos_call'].every((n) => tools.some((t) => t.name === n)),
      'mcp_unavailable',
    )
    const r = message(
      await this.#channel.call(token, 'admetos_search', { app: 'poggle', limit: 25 }, signal),
      'admetos_search',
    )
    const installed = r.structuredContent?.tools
    valid(
      Array.isArray(installed) && installed.length && !r.structuredContent.unavailable?.includes('poggle'),
      'app_unavailable',
    )
    return new Map(
      installed
        .filter((t) => t.app === 'poggle' && t.name?.startsWith('poggle_'))
        .map((t) => [t.name.slice(7), t]),
    )
  }
  // A credential rotation drops all host-side discovery state. Descriptions
  // authorize nothing. The gateway rechecks policy and the Worker resolves
  // the grant independently for every command.
  async #catalog(token, signal) {
    const now = Date.now()
    const tag = Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
    ).toString('hex')
    if (!this.#cache || this.#cache.tag !== tag || this.#cache.until <= now) {
      this.#cache = {
        tag,
        until: now + 60000,
        listing: this.#discover(token, signal),
        descriptions: new Map(),
      }
    }
    const current = this.#cache
    try {
      return { tools: await current.listing, descriptions: current.descriptions }
    } catch (err) {
      if (this.#cache === current) this.#cache = null
      throw err
    }
  }
  async #describe(token, item, catalog, signal) {
    const { name, key } = item
    const descriptor = catalog.tools.get(name)
    valid(descriptor, 'scope_required')
    const qualified = this.#gateway ? 'poggle_' + name : name
    const describe = async () => {
      const d = this.#gateway
        ? message(
            await this.#channel.call(token, 'admetos_describe', { name: qualified }, signal),
            'admetos_describe',
          ).structuredContent
        : descriptor
      valid(
        d?.name === qualified &&
          (!this.#gateway || d.app === 'poggle') &&
          d.annotations?.readOnlyHint === !key &&
          (!key || d.inputSchema?.required?.includes('key')) &&
          d.inputSchema?.properties?.scope?.required?.includes('org') &&
          d.inputSchema.properties.scope.required.includes('project'),
        'mcp_contract',
      )
      if (item.args.view === 'batch')
        valid(d.inputSchema.properties.view?.enum?.includes('batch'), 'mcp_contract')
      return qualified
    }
    const keyName = qualified + (item.args.view === 'batch' ? ':batch' : '')
    if (!catalog.descriptions.has(keyName)) catalog.descriptions.set(keyName, describe())
    try {
      return await catalog.descriptions.get(keyName)
    } catch (e) {
      catalog.descriptions.delete(keyName)
      throw e
    }
  }
  async #one(item, ctx) {
    const { token, catalog, signal } = ctx
    let sent = false
    try {
      if (
        item.name === 'view' &&
        item.args.view === 'receipt' &&
        !catalog.tools.has('view') &&
        catalog.tools.has('witness_read')
      ) {
        item = {
          name: 'witness_read',
          args: { scope: item.args.scope, view: 'receipt', key: item.args.input.key },
        }
      }
      const name = await this.#describe(token, item, catalog, signal)
      signal?.throwIfAborted()
      sent = true
      const result = this.#gateway
        ? await this.#channel.call(token, 'admetos_call', { name, arguments: item.args }, signal)
        : await this.#channel.call(token, name, item.args, signal)
      return resultOf(result, name)
    } catch (err) {
      const code = err instanceof PoggleError ? err.code : 'mcp_unavailable'
      const unknown =
        item.key &&
        sent &&
        (code === 'mcp_response' ||
          code === 'mcp_unavailable' ||
          !(err instanceof PoggleError) ||
          err.status >= 500)
      throw new PoggleError(
        unknown ? 'transport_uncertain' : code,
        err instanceof PoggleError ? err.status : 0,
        { ...(err instanceof PoggleError ? err : {}), key: item.key },
      )
    }
  }
  async request(payload, { signal, actor, key } = {}) {
    let token, catalog
    try {
      token = await this.#channel.token()
      catalog = await this.#catalog(token, signal)
    } catch (e) {
      throw new PoggleError(
        e instanceof PoggleError ? e.code : 'mcp_unavailable',
        e instanceof PoggleError ? e.status : 0,
        { ...(e instanceof PoggleError ? e : {}), key },
      )
    }
    const ctx = { token, catalog, signal }
    const scope = { ...this.#scope, ...(actor ? { actor } : {}) }
    const batch = !!payload.commands
    const commands = entries(payload.commands ?? [payload], scope)
    if (!batch) return this.#one(commands[0], ctx)
    if (catalog.tools.has('view') && commands.every((c) => c.name === 'view')) {
      const queries = commands.map(({ args: { view, input } }) => ({ view, input }))
      const result = await this.#one(
        { name: 'view', args: { view: 'batch', input: { queries }, scope } },
        ctx,
      )
      valid(Array.isArray(result.results) && result.results.length === queries.length, 'mcp_response')
      return result
    }
    // MCP has no multi-write envelope. Preserve individual decisions, keys
    // and refusals. Never replay on missing replies or switch transports.
    const results = new Array(commands.length)
    let cursor = 0
    const lane = async () => {
      while (cursor < commands.length) {
        const i = cursor++
        try {
          results[i] = { status: 200, data: await this.#one(commands[i], ctx) }
        } catch (e) {
          results[i] = { status: e.status || 0, error: e }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, commands.length) }, lane))
    return { results }
  }
  // GET only. admetos_approval can execute the held call and is purposely
  // absent here. To continue, use the separately authorized gateway client.
  async approvalStatus(handle, { signal } = {}) {
    valid(
      this.#gateway && typeof handle === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(handle),
      'invalid_approval',
    )
    try {
      const res = await this.#channel.fetch(
        await this.#channel.token(),
        { method: 'GET' },
        signal,
        '/approvals/' + handle,
      )
      const row = await read(res)
      valid(
        row.id === handle &&
          known(row.status) &&
          /^poggle_[a-z_]+$/.test(row.tool) &&
          typeof row.argumentsHash === 'string' &&
          /^sha256:[0-9a-f]{64}$/.test(row.argumentsHash) &&
          Number.isFinite(Date.parse(row.expiresAt)),
        'approval_unconfirmed',
      )
      return {
        approval: handle,
        status: row.status,
        tool: row.tool,
        argumentsHash: row.argumentsHash,
        expiresAt: new Date(row.expiresAt).toISOString(),
      }
    } catch (e) {
      if (e instanceof PoggleError) throw e
      throw new PoggleError('approval_unconfirmed')
    }
  }
}

// Internal transport for the kit's comparison host. Only graph reads and
// gateway-issued conditional names cross this connection. No raw tool calls,
// mandates, approval continuations, redirects or fallback to a project token.
export class ProductReader {
  #channel
  #cache
  constructor({ team, org, send, credential, timeout }) {
    this.#channel = new McpChannel({ transport: 'admetos', team, org, send, credential, timeout })
  }
  async #open(token, signal) {
    const tag = Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
    ).toString('hex')
    if (
      !this.#cache ||
      this.#cache.signal?.aborted ||
      this.#cache.until <= Date.now() ||
      this.#cache.tag !== tag
    ) {
      this.#cache = {
        tag,
        signal,
        until: Date.now() + 30000,
        listing: this.#channel.discover(token, signal, true),
        conditions: new Map(),
      }
    }
    const current = this.#cache
    try {
      const tools = await current.listing
      const names = new Set()
      for (const t of tools) {
        if (t?.annotations?.readOnlyHint === true && t.annotations.destructiveHint !== true)
          names.add(t.name)
      }
      return { tools, names, conditions: current.conditions }
    } catch (err) {
      if (current === this.#cache) this.#cache = null
      throw err
    }
  }
  async #condition(token, app, name, signal) {
    const qualified = app + '_' + name
    const search = message(
      await this.#channel.call(token, 'admetos_search', { app, query: qualified, limit: 25 }, signal),
      'admetos_search',
    )
    const entries = search.structuredContent?.tools
    valid(
      Array.isArray(entries) &&
        entries.filter((t) => t.app === app && t.name === qualified && t.readOnly === true).length === 1,
      'read_unavailable',
    )
    const response = message(
      await this.#channel.call(token, 'admetos_describe', { name: qualified }, signal),
      'admetos_describe',
    )
    const d = response.structuredContent
    const condition = response._meta?.['com.admetos/read']
    valid(
      d?.name === qualified &&
        d.app === app &&
        d.annotations?.readOnlyHint === true &&
        d.annotations.destructiveHint !== true &&
        d.inputSchema?.type === 'object' &&
        isObject(d.inputSchema.properties) &&
        typeof condition === 'string' &&
        /^read:[a-f0-9]{64}:/.test(condition) &&
        condition.slice(70) === qualified,
      'read_contract',
    )
    return { name: condition, schema: d.inputSchema }
  }
  async #binding(token, { tools, names, conditions }, app, name, inputs, signal) {
    if (app === 'admetos') {
      valid(['admetos_object', 'admetos_related'].includes(name) && names.has(name), 'graph_unavailable')
      return
    }
    valid(
      names.has('admetos_search') &&
        names.has('admetos_describe') &&
        tools.some((t) => t.name === 'admetos_call'),
      'read_unavailable',
    )
    const qualified = app + '_' + name
    if (!conditions.has(qualified)) conditions.set(qualified, this.#condition(token, app, name, signal))
    const pending = conditions.get(qualified)
    try {
      const bound = await pending
      valid(
        inputs.length > 0 && inputs.every((args) => supportsRequest(bound.schema, args)),
        'read_contract',
      )
      return {
        name: bound.name,
        drop: () => {
          if (conditions.get(qualified) === pending) conditions.delete(qualified)
        },
      }
    } catch (e) {
      if (conditions.get(qualified) === pending) conditions.delete(qualified)
      throw e
    }
  }
  // Name and schema checks only. The returned closure deliberately cannot
  // call a product, read a graph record, vote or deliver work.
  async catalog(signal) {
    const token = await this.#channel.token()
    const current = await this.#open(token, signal)
    return async (app, name, inputs) => {
      signal?.throwIfAborted()
      await this.#binding(token, current, app, name, inputs, signal)
    }
  }
  // A continuation cursor always stays with its issuing principal. If the
  // credential source has rotated between pages, start a fresh review.
  async related(signal) {
    const initial = await this.#channel.token()
    const { names } = await this.#open(initial, signal)
    valid(names.has('admetos_related'), 'graph_unavailable')
    let first = true
    return async (args) => {
      signal.throwIfAborted()
      if (!first) valid((await this.#channel.token()) === initial, 'reauthorize')
      first = false
      return message(await this.#channel.call(initial, 'admetos_related', args, signal), 'admetos_related')
        .structuredContent
    }
  }
  async read({ app, name, args }, signal) {
    const token = await this.#channel.token()
    const current = await this.#open(token, signal)
    const bound = await this.#binding(token, current, app, name, [args], signal)
    if (!bound) return message(await this.#channel.call(token, name, args, signal), name).structuredContent
    const qualified = app + '_' + name
    try {
      const response = message(
        await this.#channel.call(token, 'admetos_call', { name: bound.name, arguments: args }, signal),
        qualified,
      )
      // Use structured content where present. Never follow a resource, URL,
      // prompt or continuation. A text-only tool must return a single JSON record.
      if (Object.hasOwn(response, 'structuredContent')) {
        valid(isObject(response.structuredContent), 'read_response')
        return response.structuredContent
      }
      return resultOf(response, qualified)
    } catch (e) {
      bound.drop()
      throw e
    }
  }
}
