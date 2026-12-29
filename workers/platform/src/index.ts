import { WorkerEntrypoint } from 'cloudflare:workers'
import { validateSubmissions } from './submissions'
import { compareCollection, interval, type ReceiptList } from '../shared/collection'
import { serviceReturn } from '../shared/activation'
import { transcribe } from './voice'
import { canonical, check, digest, Problem, type Principal, type Row } from './model'
import { catalog } from '../shared/catalog'
import { manifest, rpc } from './mcp'
import { authPage } from './login'
import {
  authorize,
  cookie,
  handle,
  loginCookie,
  origin,
  rate,
  readBody,
  redirect,
  secure,
  sessionCookie,
  unwrap,
  verb,
} from './http'
import { operation, observations, type Timed, type Env, type Outcome } from './interfaces'
import { failure } from './workspace'
export { Workspace } from './workspace'

// Fingerprint the actual wire document. This is public release metadata,
// independent of the tool policy digest and the workspace signing key.
const manifestPin = digest(canonical(JSON.parse(JSON.stringify(manifest))))
const appHost = 'poggle.admetos.si'
const mcpPaths = ['/mcp', '/api/mcp', '/mcp/apps/poggle']
const success = (data: unknown, status = 200) => Response.json({ data }, { status })
const html = (text: string) =>
  new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8' } })
function workspace(env: Env, org: string) {
  return env.WORKSPACES.getByName(digest('poggle-workspace/v1/' + org))
}
const serviceId = 'poggle_platform_status_v1'
// The only caller is Admetos' internal meter service. No public route,
// no workspace initialization, no raw local receipts or activity details.
export class PoggleReceipts extends WorkerEntrypoint<Env> {
  async compare(
    org: string,
    minutes: number,
    central: ReceiptList & { truncated: boolean },
    fetched: number,
  ) {
    const end = central?.end
    const latest = Math.floor(Date.now() / interval) * interval
    if (
      typeof org !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(org) ||
      org === serviceId ||
      ![60, 360, 1440].includes(minutes) ||
      !Number.isSafeInteger(end) ||
      end % interval ||
      end > latest ||
      end < latest - interval ||
      central.truncated !== false ||
      !Array.isArray(central.rows) ||
      central.rows.length > 2000 ||
      central.rows.length !== fetched
    )
      return null
    try {
      const local = await workspace(this.env, org).closedReceipts(org, end, minutes)
      const checked = Date.now()
      const result = compareCollection(checked, minutes, local, central, fetched, end)
      if (result.status === 'unavailable') return null
      const { status, counts, outstanding, discrepancies, p95DelayMs } = result
      return {
        schema: 'poggle.meter-check/1',
        org,
        minutes,
        end,
        checked,
        status,
        matched: counts.matched,
        unobserved: counts.unobserved,
        outstanding,
        discrepancies,
        p95DelayMs,
      }
    } catch {
      return null
    }
  }
}
function statusObject(env: Env) {
  return env.WORKSPACES.getByName('poggle-health/v1')
}
let availability: { ok: boolean; until: number } | undefined
async function readiness(env: Env) {
  if (!availability || availability.until <= Date.now()) {
    const passed = await Promise.all([
      env.ACCESS.ready().then((r) => r.ok && r.value),
      statusObject(env).ready(),
      env.ASSETS.fetch(new Request(origin + '/shell.html')).then(async (response) => {
        if (!response.ok) return false
        return (await response.text()).includes('id="root"')
      }),
    ])
      .then((parts) => parts.every(Boolean))
      .catch(() => false)
    availability = { ok: passed, until: Date.now() + (passed ? 30000 : 3000) }
  }
  return Response.json(
    { service: 'poggle', status: availability.ok ? 'ready' : 'degraded', version: env.RELEASE?.id ?? null },
    { status: availability.ok ? 200 : 503 },
  )
}
function response(result: Outcome) {
  if ('error' in result) return Response.json({ error: result.error }, { status: result.status })
  return Response.json({ data: result.data, meta: { replayed: result.replayed } })
}
function canManage(actor: Principal) {
  check(
    actor.kind === 'person' && actor.browser && ['owner', 'admin'].includes(actor.role),
    403,
    'manager_required',
    'Ask a workspace administrator.',
  )
}
async function assets(env: Env, r: Request, path: string) {
  const asset = await env.ASSETS.fetch(
    new Request(origin + path, { headers: { accept: r.headers.get('accept') ?? '*/*' } }),
  )
  const res = new Response(r.method === 'HEAD' ? null : asset.body, asset)
  res.headers.set(
    'cache-control',
    path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'private, no-store',
  )
  return res
}
async function authRoute(env: Env, r: Request, u: URL) {
  const p = u.pathname
  if (p === '/auth/logout') {
    verb(r, 'POST')
    const auth = authorize(r)
    check(auth.type === 'browser', 403, 'human_required', 'Sign out from the browser.')
    const end = await env.ACCESS.logout(auth)
    if (!end.ok && end.status !== 401) unwrap(end)
    const res = success({ signedOut: true })
    res.headers.append('set-cookie', cookie(sessionCookie, '', 0))
    res.headers.append('set-cookie', cookie(loginCookie, '', 0))
    res.headers.set('clear-site-data', '"cache", "storage"')
    return res
  }
  verb(r, 'GET')
  await rate(env, r, true)
  if (p === '/auth/start') {
    const path = u.searchParams.get('next') ?? '/app'
    const target = u.searchParams.get('workspace') || undefined
    const start = unwrap(await env.ACCESS.start(path, target))
    return redirect(start.target, cookie(loginCookie, start.handle, 600))
  }
  if (p === '/auth/callback') {
    const state = u.searchParams.get('state'),
      code = u.searchParams.get('code')
    if (state?.startsWith('spaces.')) {
      const value = handle(r, sessionCookie)
      if (!value || !code || u.searchParams.has('error')) return redirect('/app/spaces?access=cancelled')
      const access = await env.ACCESS.finishLibrary({ type: 'browser', value }, state, code)
      return redirect(
        '/app/spaces?access=' +
          (access.ok ? 'connected' : access.code === 'library_unavailable' ? 'unavailable' : 'retry'),
      )
    }
    const login = handle(r, loginCookie)
    const clear = cookie(loginCookie, '', 0)
    if (!state || !code || !login || u.searchParams.get('error')) return redirect('/?auth=cancelled', clear)
    const finish = await env.ACCESS.finish(login, state, code)
    if (!finish.ok)
      return redirect('/?auth=' + (finish.code === 'workspace_mismatch' ? 'workspace' : 'retry'), clear)
    const { handle: next, path, until } = finish.value
    const current = handle(r, sessionCookie)
    if (current) await env.ACCESS.logout({ type: 'browser', value: current }).catch(() => {})
    return redirect(path, clear, cookie(sessionCookie, next, (until - Date.now()) / 1000))
  }
  throw new Problem(404, 'not_found', 'Unknown sign-in route.')
}
async function route(env: Env, r: Request, t: Timed): Promise<Response> {
  const url = new URL(r.url),
    p = url.pathname
  const gateway = url.hostname === 'admetos.si' && p === '/mcp/apps/poggle'
  check(
    url.protocol === 'https:' && (url.hostname === appHost || gateway),
    404,
    'not_found',
    'Use the Poggle workspace address.',
  )
  const mcp = mcpPaths.includes(p)
  if (mcp) {
    const from = r.headers.get('origin')
    check(
      !from || [origin, 'https://admetos.si', 'https://chatgpt.com', 'https://claude.ai'].includes(from),
      403,
      'origin_denied',
      'This MCP origin is not enabled.',
    )
    if (r.method === 'OPTIONS') return new Response(null, { status: 204 })
    if (r.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST, OPTIONS' } })
  }
  if (p === '/api/health' || p === '/healthz') {
    verb(r, 'GET')
    return Response.json({ service: 'poggle', version: '1.0.0', status: 'serving', protocol: '1' })
  }
  if (p === '/api/ready') {
    verb(r, 'GET')
    t.name = 'maintenance'
    await rate(env, r, false)
    return readiness(env)
  }
  if (p === '/product-map/poggle.html' || p === '/product-map/blueprint.json') {
    if (r.method !== 'HEAD') verb(r, 'GET')
    const offline = p.endsWith('.html')
    const result = await assets(env, r, offline ? '/poggle-blueprint.bin' : '/poggle-blueprint.json')
    if (!result.ok) throw new Problem(503, 'map_unavailable', 'The current product map is unavailable.')
    result.headers.set(
      'content-type',
      offline ? 'application/octet-stream' : 'application/json; charset=utf-8',
    )
    if (offline) result.headers.set('content-disposition', 'attachment; filename="Poggle-product-map.html"')
    return result
  }
  if (p === '/.well-known/poggle-map.json') {
    verb(r, 'GET')
    return Response.json(catalog)
  }
  if (p === '/.well-known/admetos-app.json') {
    verb(r, 'GET')
    return Response.json(manifest, { headers: { 'x-poggle-manifest-sha256': manifestPin } })
  }
  if (p === '/.well-known/mcp-server') {
    verb(r, 'GET')
    return Response.json({
      name: 'Poggle',
      url: manifest.mcp.url,
      transport: 'streamable-http',
      authorization: 'Admetos project grant',
      instructions: 'https://docs.admetos.si/poggle/gateway',
    })
  }
  if (p.startsWith('/auth/')) {
    t.channel = 'browser'
    t.name = 'identity'
    return authRoute(env, r, url)
  }
  if (p === '/' || p === '/login') {
    verb(r, 'GET')
    const why = url.searchParams.get('auth')
    if (!why && handle(r, sessionCookie)) return redirect('/app')
    return html(authPage(why))
  }
  if (p === '/app' || p.startsWith('/app/')) {
    verb(r, 'GET')
    if (!handle(r, sessionCookie)) {
      if (p === '/app/settings/activation') {
        const next = serviceReturn(
          url.searchParams.get('path') ?? url.searchParams.get('tab'),
          url.searchParams.get('scope') ?? url.searchParams.get('root'),
        )
        return redirect('/auth/start?next=' + encodeURIComponent(next))
      }
      const keep = new URLSearchParams()
      const minutes = url.searchParams.get('minutes')
      if (p === '/app/monitor' && minutes && ['60', '360', '1440'].includes(minutes))
        keep.set('minutes', minutes)
      if (!p.startsWith('/app/spaces')) {
        for (const name of ['project', 'version', 'root', 'session', 'tab', 'at', 'layout']) {
          const value = url.searchParams.get(name)
          if (value && /^[a-zA-Z0-9_-]{1,96}$/.test(value)) keep.set(name, value)
        }
      }
      return redirect(
        '/auth/start?next=' + encodeURIComponent(p + (keep.size ? '?' + keep.toString() : '')),
      )
    }
    return assets(env, r, '/shell.html')
  }
  if (
    p.startsWith('/assets/') ||
    p.startsWith('/skills/') ||
    [
      '/robots.txt',
      '/icon.png',
      '/admetos.png',
      '/login.css',
      '/inter.woff2',
      '/inter-license.txt',
    ].includes(p)
  ) {
    if (r.method !== 'HEAD') verb(r, 'GET')
    return assets(env, r, p)
  }
  if (!mcp && p !== '/live' && !p.startsWith('/api/v1/'))
    throw new Problem(404, 'not_found', 'Page not found.')
  t.name = 'identity'
  t.channel = mcp ? 'mcp' : 'system'
  await rate(env, r, false)
  const auth = authorize(r, mcp)
  t.channel = mcp
    ? 'mcp'
    : auth.type === 'browser'
      ? 'browser'
      : p === '/api/v1/verify'
        ? 'product'
        : 'agent'
  t.name = 'identity'
  const actor = unwrap(await env.ACCESS.resolve(auth))
  actor.surface = mcp ? 'mcp' : auth.type === 'browser' ? 'ui' : 'api'
  t.org = actor.org
  const hint =
    r.headers.get('x-poggle-workspace') || (p === '/live' ? url.searchParams.get('workspace') : null)
  check(
    !hint || hint === actor.org,
    409,
    'workspace_changed',
    'Your active workspace changed. Reload to continue.',
  )
  // Optional client pins prevent a rotated credential or a switched profile
  // from silently sending work to a different project or under another grant.
  const pinnedProject = r.headers.get('x-poggle-project')
  const pinnedActor = r.headers.get('x-poggle-actor')
  check(
    (pinnedProject === null || pinnedProject === actor.project) &&
      (pinnedActor === null || pinnedActor === actor.actor),
    409,
    'scope_changed',
    'This request was prepared under another project grant.',
  )
  const space = workspace(env, actor.org)
  if (p === '/live') {
    check(
      actor.permissions.includes('read'),
      403,
      'scope_required',
      'The live feed requires project read access.',
    )
    verb(r, 'GET')
    check(
      r.headers.get('upgrade')?.toLowerCase() === 'websocket',
      426,
      'upgrade_required',
      'Use WebSocket or the events command.',
    )
    if (auth.type === 'browser')
      check(r.headers.get('origin') === origin, 403, 'origin_required', 'Open Poggle in this tab.')
    t.name = 'live'
    // A WebSocket upgrade must cross a fetch boundary (it is not RPC data).
    // Construct a new internal request. Never forward caller-supplied headers.
    return space.fetch(
      new Request('https://poggle.internal/live', {
        headers: { upgrade: 'websocket', 'x-principal': encodeURIComponent(JSON.stringify(actor)) },
      }),
    )
  }
  const many = async (items: unknown[]) => {
    t.name = ''
    t.items = items.map((item) => ({ op: operation((item as Row)?.op) }))
    const results = await space.commands(actor, items)
    for (const [i, r] of results.entries()) {
      t.items[i]!.status = r.status
      t.items[i]!.replayed = 'replayed' in r && r.replayed
    }
    return results
  }
  const one = async (item: unknown) => (await many([item]))[0]!
  if (mcp) {
    return rpc(await readBody(r), actor, one, many)
  }
  if (p === '/api/v1/dictate') {
    t.name = 'dictation'
    return success(await transcribe(r, env, actor, space))
  }
  if (p === '/api/v1/library') {
    verb(r, 'POST')
    check(
      actor.browser && actor.kind === 'person' && actor.personal && actor.role === 'owner',
      403,
      'personal_only',
      'Open your personal workspace to use Spaces.',
    )
    check(hint === actor.org, 409, 'workspace_changed', 'Reload your personal workspace.')
    const body = await readBody(r, 32000)
    check(typeof body.action === 'string', 400, 'invalid_action', 'Choose a library action.')
    t.name = 'archive'
    return success(unwrap(await env.ACCESS.library(auth, actor.org, body)))
  }
  if (p === '/api/v1/workspaces') {
    t.name = 'workspaces'
    verb(r, 'GET')
    check(actor.browser, 403, 'human_required', 'Open workspace settings in Poggle.')
    return success(unwrap(await env.ACCESS.workspaces(auth)))
  }
  if (p === '/api/v1/activation') {
    verb(r, 'POST')
    canManage(actor)
    check(hint === actor.org, 409, 'workspace_changed', 'Confirm your active workspace.')
    t.name = 'monitor'
    const body = await readBody(r, 512)
    const project = body.project
    check(
      Object.keys(body).every((k) => ['project', 'probe'].includes(k)) &&
        (project === undefined || (typeof project === 'string' && /^prj_[a-f0-9]{32}$/.test(project))) &&
        (body.probe === undefined || ['discovery', 'graph', 'publish'].includes(body.probe)),
      400,
      'invalid_input',
      'Choose a project and an access check.',
    )
    const probe = body.probe ?? null
    if (probe && env.LOGIN_LIMIT)
      check(
        (await env.LOGIN_LIMIT.limit({ key: 'activation:' + digest(actor.org) })).success,
        429,
        'rate_limited',
        'Wait one minute before checking Admetos services again.',
      )
    const local = (
      await space.commands(actor, [{ op: 'activation.local', input: project ? { project } : {} }])
    )[0]!
    if ('error' in local) return response(local)
    // The signed-in client cannot supply the expected declarations, workspace,
    // organization slug or service address. Use this release's manifest.
    const report = unwrap(await env.ACCESS.activation(auth, actor.org, manifest, project ?? null, probe))
    return success({ ...report, manifestPin, local: local.data })
  }
  if (p === '/api/v1/connections') {
    t.name = 'connections'
    verb(r, 'GET')
    canManage(actor)
    return success(unwrap(await env.ACCESS.busState(actor.org)))
  }
  if (p === '/api/v1/monitor/export') {
    verb(r, 'POST')
    t.name = 'monitor'
    canManage(actor)
    check(hint === actor.org, 409, 'workspace_changed', 'Confirm your active workspace.')
    const query = await readBody(r, 256)
    const { minutes, end } = query
    const latest = Math.floor(Date.now() / interval) * interval
    check(
      Object.keys(query).sort().join(',') === 'end,minutes' &&
        [60, 360, 1440].includes(minutes) &&
        Number.isSafeInteger(end) &&
        end % interval === 0 &&
        end <= latest &&
        end >= latest - 2 * interval,
      400,
      'invalid_range',
      'Refresh the monitoring period before saving.',
    )
    if (env.LOGIN_LIMIT)
      check(
        (await env.LOGIN_LIMIT.limit({ key: 'monitor-export:' + digest(actor.org) })).success,
        429,
        'rate_limited',
        'Wait one minute before saving another comparison.',
      )
    const { receiptList, fetched } = unwrap(await env.ACCESS.monitor(auth, minutes, actor.org, end))
    const copy = await space.collectionReceipt(actor, minutes, end, receiptList, fetched)
    check(
      copy,
      503,
      'comparison_unavailable',
      'Could not confirm a complete comparison. Refresh the period.',
    )
    return success(copy)
  }
  if (p === '/api/v1/monitor') {
    t.name = 'monitor'
    verb(r, 'GET')
    canManage(actor)
    if (url.searchParams.get('live') === '1') return success(await space.monitoring(actor.org))
    const minutes = Number(url.searchParams.get('minutes') || 60)
    check([60, 360, 1440].includes(minutes), 400, 'invalid_range', 'Choose a supported monitoring period.')
    // Pin both calls to the same closed UTC range even across a minute tick.
    const checked = Date.now()
    const end = Math.floor(checked / interval) * interval
    const [metrics, { receiptList: local, ...queue }] = await Promise.all([
      env.ACCESS.monitor(auth, minutes, actor.org, end).catch(() => ({
        ok: false as const,
        status: 503,
        code: 'metrics_unavailable',
      })),
      space.monitoring(actor.org, end, minutes),
    ])
    if (!metrics.ok && metrics.status >= 500)
      return success({
        source: 'Workspace only',
        minutes,
        unavailable: true,
        collection: compareCollection(checked, minutes),
        queue,
        warnings: ['Admetos history is unavailable. Local work and receipt status are shown below.'],
      })
    const { receiptList: central, fetched, ...history } = unwrap(metrics)
    const collection = compareCollection(checked, minutes, local, central, fetched)
    return success({ ...history, queue, collection })
  }
  if (p === '/api/v1/grants') {
    verb(r, 'POST')
    canManage(actor)
    const data = await readBody(r, 4096)
    if (data.action === 'runners') {
      check(hint === actor.org, 409, 'workspace_changed', 'Confirm your workspace.')
    }
    if (data.action === 'create') {
      check(hint === actor.org, 409, 'workspace_changed', 'Confirm your workspace.')
      const project = await one({ op: 'focus', input: { project: data.project } })
      if ('error' in project) return response(project)
    }
    t.name = 'grants'
    const result = unwrap(await env.ACCESS.grants(auth, actor.org, data))
    if (data.action === 'revoke') {
      await space.fence(actor, result.grant.project, result.grant.actor)
    }
    return success(result)
  }
  if (p === '/api/v1/proof-key' || p.startsWith('/api/v1/proofs/')) {
    verb(r, 'GET')
    return response(
      await one(
        p === '/api/v1/proof-key'
          ? { op: 'proof.key' }
          : { op: 'proof', input: { id: p.slice('/api/v1/proofs/'.length) } },
      ),
    )
  }
  if (p.startsWith('/api/v1/verifications/')) {
    verb(r, 'GET')
    return response(await one({ op: 'run', input: { id: p.slice('/api/v1/verifications/'.length) } }))
  }
  if (p === '/api/v1/events') {
    verb(r, 'GET')
    const after = Number(url.searchParams.get('after') || 0)
    const project = url.searchParams.get('project')
    return response(await one({ op: 'events', input: { after, ...(project ? { project } : {}) } }))
  }
  verb(r, 'POST')
  if (auth.type === 'browser' && p !== '/api/v1/command')
    check(hint === actor.org, 409, 'workspace_changed', 'Confirm your active workspace.')
  const body = await readBody(r)
  const key = r.headers.get('idempotency-key')
  if (p === '/api/v1/verify') {
    // Existing product clients send no key. Deduplicate identical transport
    // retries only when the caller explicitly supplies the same key.
    const outcome = await one({ op: 'verify', key: key ?? crypto.randomUUID(), input: body })
    if ('error' in outcome || !outcome.data.suite_info) return response(outcome)
    // Match the product VerifyResult while commands, proofs and historical
    // reads continue to use the compact suite slug. Keep both subject names.
    const { suite_info, ...record } = outcome.data
    return response({
      ...outcome,
      data: { ...record, subject: record.subject_urn, suite: suite_info, suite_slug: record.suite },
    })
  }
  if (p === '/api/v1/reports') {
    check(
      !key && Object.keys(body).length === 1,
      400,
      'invalid_report',
      'Supply only commands with individual keys.',
    )
    validateSubmissions(actor, body.commands, !!(pinnedProject && pinnedActor && hint))
    t.name = ''
    t.items = body.commands.map(() => ({ op: 'progress' }))
    const batch = await space.submissions(actor, body.commands)
    for (const [i, row] of batch.results.entries()) {
      t.items[i]!.status = row.status
      t.items[i]!.replayed = 'replayed' in row && row.replayed
    }
    for (const reading of [...batch.evidence, batch.signing]) {
      if (reading) t.items.push({ op: 'proof', status: reading.status })
    }
    return success(batch)
  }
  if (p === '/api/v1/batch') {
    check(
      Array.isArray(body.commands) && body.commands.length > 0 && body.commands.length <= 16,
      400,
      'batch_size',
      'Provide one to sixteen commands.',
    )
    return success({ results: await many(body.commands) })
  }
  if (p === '/api/v1/command') {
    if (key) check(body.key === undefined || body.key === key, 400, 'key_conflict', 'Use one request key.')
    if (auth.type === 'browser' && body.op !== 'workspace')
      check(hint === actor.org, 409, 'workspace_changed', 'Reload the workspace before continuing.')
    return response(await one({ ...body, ...(key ? { key } : {}) }))
  }
  throw new Problem(404, 'not_found', 'Unknown operation path.')
}
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const trace = crypto.randomUUID(),
      started = Date.now()
    const t: Timed = { channel: 'system', name: '', items: [] }
    let res: Response
    try {
      res = await route(env, request, t)
    } catch (e) {
      const f = failure(e)
      res = Response.json(
        { error: f.error, request: trace },
        { status: f.status, headers: f.status === 429 ? { 'retry-after': '60' } : {} },
      )
    }
    if (t.org || t.name === 'identity' || t.name === 'maintenance') {
      const sample = observations(t, res.status, Date.now() - started)
      ctx.waitUntil(
        (t.org ? workspace(env, t.org) : statusObject(env))
          .observe(t.org || serviceId, sample)
          .catch(() => console.warn('poggle.metric_enqueue_failed')),
      )
    } else if (res.status >= 500) console.error('poggle.edge_failure', trace, res.status)
    return secure(res, trace, request)
  },
} satisfies ExportedHandler<Env>
