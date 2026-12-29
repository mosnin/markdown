// Miniflare-only identity fixture. Never imported by src/, the site or the release build.
import { WorkerEntrypoint } from 'cloudflare:workers'
export default { fetch: () => new Response(null, { status: 404 }) }
const ok = (value) => ({ ok: true, value }),
  fail = () => ({ ok: false, status: 401, code: 'reauthorize' })
const org = 'org_acme'
const old = { id: org, name: 'Admetos', role: 'owner', personal: false, slug: 'admetos' }
const home = { id: 'org_home', name: 'Personal', role: 'owner', personal: true, slug: 'home' }
const grants = new Map()
const frames = []
let selected = null
const checkpoints = new Map()
const returns = new Map()
const pages = [
  {
    id: 'start',
    space: 'Poggle',
    title: 'Start here',
    body: 'Use the current acceptance record before resuming work.',
  },
  {
    id: 'planning',
    space: 'Poggle',
    title: 'Deployment decision',
    body: '## Deployment\n\nRecord the exact delivery revision and compare the result before release.',
  },
  { id: 'retro', space: 'Engineering', title: 'Recovery notes', body: 'A private draft for the owner.' },
].map((p) => ({ ...p, version: 2, updated: '2026-12-25T09:17:00Z' }))
function person(name, workspace = old) {
  return {
    actor: 'user:' + name,
    name: name === 'owner' ? 'Daniel Moore' : 'Riley Summers',
    kind: 'person',
    grantVersion: 1,
    browser: true,
    expires: Date.now() + 1800000,
    org: workspace.id,
    workspace: workspace.name,
    personal: workspace.personal,
    gateway: {
      listed: false,
      read: false,
      write: false,
      registeredEndpoint: false,
      pinned: [],
      slug: workspace.slug,
    },
    role: name === 'owner' ? 'owner' : 'member',
    permissions: ['read', 'work', 'plan', 'verify'],
  }
}
export class Fixture extends WorkerEntrypoint {
  async resolve(auth) {
    if (auth.type === 'browser') {
      if (auth.value === 'demo.owner') return ok(person('owner'))
      if (auth.value === 'demo.verifier')
        return ok({ ...person('verifier'), role: 'admin', name: 'Taylor Quinn' })
      if (auth.value === 'demo.reviewer') return ok(person('reviewer'))
      if (auth.value === 'demo.personal') return ok(person('owner', home))
    }
    const g = grants.get(auth.value)
    if (!g || g.revoked) return fail()
    return ok({
      ...person('owner'),
      kind: 'agent',
      grantVersion: 1,
      role: 'agent',
      actor: g.actor,
      subject: g.subject,
      expires: g.expires,
      name: g.name,
      permissions: g.permissions,
      project: g.project,
      browser: false,
      sponsor: g.issuer,
    })
  }
  async document(target, contains) {
    const text = target === 'docs' ? 'Poggle' : 'https://admetos.si/oauth2/authorize'
    return ok({
      status: 200,
      contentType: target === 'docs' ? 'text/html' : 'application/json',
      bytes: text.length,
      found: !!contains && text.includes(contains),
    })
  }
  async graph(target, urn) {
    if (target !== org) return fail()
    if (urn.endsWith(':unavailable')) return fail()
    if (urn.endsWith(':absent')) return ok({ kind: 'absent' })
    const [, , app, kind] = urn.split(':')
    const time = new Date(Date.now() - 1200).toISOString()
    return ok({
      kind: 'found',
      node: {
        id: urn,
        urns: [urn],
        records: [{ urn, app, kind, time, card: { is: 'work', state: 'done' } }],
        recent: [
          { id: 'event1', subject: urn, time, type: 'com.admetos.' + app + '.' + kind + '.completed' },
        ],
      },
    })
  }
  async confirmOccurrence(target, { event }) {
    return ok(target === org && event === 'event1')
  }
  async recipient(target, project, agent) {
    const g = Array.from(grants.values()).find(
      (g) => g.actor === agent && g.project === project && !g.revoked,
    )
    return target === org && g?.permissions.includes('deliver') && g.permissions.includes('read')
      ? ok(true)
      : fail()
  }
  async activation(auth, target, manifest, project, probe) {
    const { value } = await this.resolve(auth)
    if (!['admin', 'owner'].includes(value?.role) || target !== value.org) return fail()
    const list = [...grants.values()].filter(
      (g) => g.project === project && !g.revoked && g.expires > Date.now(),
    )
    const expected = manifest.mcp.tools.map((t) => t.name)
    const config = target === org
    return ok({
      version: 1,
      at: Date.now(),
      registration: config ? 'current' : 'missing',
      installation: config ? 'active' : 'missing',
      checks: Object.fromEntries(
        ['origin', 'redirects', 'endpoint', 'scopes', 'delegation', 'objects', 'declarations'].map((k) => [
          k,
          config,
        ]),
      ),
      scopes: { read: config, write: config, graph: config, publish: config },
      govern: false,
      consent: { listed: false, read: false, write: false, endpoint: false },
      tools: {
        expected,
        aligned: [],
        pending: 0,
        changes: config ? 0 : expected.length,
        digest: 'sha256:' + '4'.repeat(64),
        valid: true,
      },
      counts: project
        ? {
            direct: list.filter((g) => !g.subject && g.permissions.includes('work')).length,
            agent: list.filter((g) => g.subject?.startsWith('agent:') && g.permissions.includes('work'))
              .length,
            user: list.filter((g) => g.subject === value.actor && g.permissions.includes('work')).length,
            witness: list.filter((g) => g.permissions.includes('witness')).length,
          }
        : null,
      discovery: probe === 'discovery' ? 'unpublished' : 'unchecked',
      services: {
        credentials: config ? 'configured' : 'unconfigured',
        read: config ? (probe === 'graph' ? 'confirmed' : 'unchecked') : 'blocked',
        publish: config ? (probe === 'publish' ? 'denied' : 'unchecked') : 'blocked',
        operate: false,
      },
    })
  }
  async busState(target) {
    return ok({ configured: true, read: target === org, publish: target === org })
  }
  async publish(target, rows) {
    return target === org ? ok({ accepted: rows.map((r) => r.id) }) : fail()
  }
  async grants(auth, target, input) {
    const { value } = await this.resolve(auth)
    if (!['admin', 'owner'].includes(value?.role) || target !== value.org) return fail()
    if (input.action === 'create') {
      const secret = crypto.randomUUID()
      const id = 'pga_' + crypto.randomUUID().replaceAll('-', '')
      const item = {
        id,
        actor: 'agent:' + id,
        subject: input.subject ?? null,
        project: input.project,
        name: input.name,
        permissions: input.permissions,
        issuer: value.actor,
        created: Date.now(),
        expires: Date.now() + input.hours * 3600000,
        revoked: null,
      }
      grants.set(secret, item)
      return ok({ secret: input.subject ? null : secret, grant: item })
    }
    if (input.action === 'revoke') {
      const grant = Array.from(grants.values()).find((g) => g.id === input.id)
      if (!grant) return fail()
      grant.revoked = Date.now()
      return ok({ grant })
    }
    if (input.action === 'runners') {
      const matches = Array.from(grants.values()).filter(
        (g) =>
          (!input.id || g.id === input.id) &&
          g.project === input.project &&
          g.permissions.includes('read') &&
          !g.revoked &&
          g.expires > Date.now() &&
          (input.connection === 'direct'
            ? !g.subject
            : input.connection === 'agent'
              ? g.subject?.startsWith('agent:')
              : g.subject === value.actor),
      )
      if (input.id && !matches.length) return { ok: false, code: 'grant_not_found', status: 404 }
      return ok({
        items: matches.map(({ id, name, actor, expires, permissions }) => ({
          id,
          name,
          actor,
          expires,
          permissions,
        })),
        next: null,
      })
    }
    if (input.action === 'audit') return ok({ items: [], next: null })
    return ok({ items: Array.from(grants.values()), next: null })
  }
  async library(auth, target, input) {
    if (auth.value !== 'demo.personal' || target !== home.id) return fail()
    const { action, args = {} } = input
    if (action === 'authorize')
      return ok({
        target:
          'https://admetos.si/oauth2/authorize?state=spaces.test&code=' + (input.write ? 'write' : 'read'),
      })
    if (action === 'disconnect') {
      selected = null
      return ok({ connected: false })
    }
    if (action === 'status') return ok(selected || { connected: false })
    if (!selected) return fail()
    if (action === 'spaces')
      return ok({
        result: {
          revision: 'fixture',
          spaces: ['Poggle', 'Engineering'].map((space) => ({
            space,
            pages: 1,
            updated: '2026-12-25T09:17:00Z',
          })),
        },
      })
    if (action === 'recent')
      return ok({ result: [...checkpoints.values()].filter((x) => !args.page || x.page === args.page) })
    if (action === 'read') return ok({ result: pages.find((x) => x.id === args.id) })
    if (action === 'search')
      return ok({
        result: {
          items: pages.filter(
            (x) =>
              x.id !== 'start' &&
              (!args.space || x.space === args.space) &&
              (!args.query || x.title.toLowerCase().includes(args.query.toLowerCase())),
          ),
          nextOffset: null,
        },
      })
    if (action === 'checkpoint' && selected.write) {
      const item = { ...args, id: args.key, updated: new Date().toISOString() }
      checkpoints.set(args.key, item)
      return ok({ result: { id: args.key, created: true } })
    }
    return { ok: false, code: 'library_read_only', status: 403 }
  }
  async finishLibrary(auth, state, code) {
    if (auth.value !== 'demo.personal') return fail()
    selected = { connected: true, write: code === 'write', expires: Date.now() + 1800000 }
    return ok(selected)
  }
  async workspaces(auth) {
    const { value } = await this.resolve(auth)
    return value ? ok({ active: value.org, items: [old, home] }) : fail()
  }
  async start(path, workspace) {
    const target = 'https://poggle.admetos.si/auth/callback?state=test&code=' + (workspace || org)
    const handle = crypto.randomUUID()
    if (
      /^\/app\/settings\/activation\?tab=(agent|user|direct|graph|publish)(&root=(prj_[0-9a-f]{32}|unavailable))?$/.test(
        path,
      )
    )
      returns.set(handle, path)
    return ok({ handle, target })
  }
  async finish(login, state, code) {
    const path = returns.get(login) ?? '/app'
    returns.delete(login)
    return ok({
      handle: code === home.id ? 'demo.personal' : 'demo.owner',
      path,
      until: Date.now() + 1800000,
    })
  }
  async logout() {
    return ok({ signedOut: true })
  }
  async ready() {
    return ok(true)
  }
  async metrics(frame) {
    const hash = async (v) =>
      btoa(
        String.fromCharCode(
          ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))),
        ),
      )
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '')
    const key = await hash('poggle/workspace/v1/' + frame.org)
    const payload = JSON.stringify({
      service: 'poggle',
      version: frame.signals ? 2 : 1,
      window: frame.id,
      start: frame.start,
      interval: 60000,
      unit: 'ms',
      bounds: [25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000],
      bins: frame.bins,
      ...(frame.signals ? { signals: frame.signals } : {}),
    })
    const digest = await hash(key + '\n' + payload)
    if (!frames.some((f) => f.id === frame.id && f.org === frame.org))
      frames.push({ ...frame, digest, at: Date.now() })
    return ok({ id: frame.id, digest })
  }
  async monitor(auth, minutes, _workspace, end = Math.floor(Date.now() / 60000) * 60000) {
    const org = (await this.resolve(auth)).value?.org
    if (!org) return fail()
    const since = end - minutes * 60000
    const subset = frames.filter((x) => x.org === org && x.start >= since && x.start < end)
    const signals = {}
    for (const frame of subset)
      for (const [key, amount] of Object.entries(frame.signals || {}))
        signals[key] = (signals[key] || 0) + amount
    const bins = subset.flatMap((x) => x.bins)
    const n = (k) => bins.reduce((s, b) => s + b[k], 0)
    return ok({
      source: 'Local Workers',
      minutes,
      group: 1,
      lastReceipt: bins.length ? Date.now() : null,
      summary: {
        calls: n('calls'),
        errors: n('errors'),
        replays: n('replays'),
        conflicts: n('conflicts'),
        denied: n('denied'),
        p95UpperMs: null,
        average: null,
      },
      signals,
      since,
      windows: subset.length,
      fetched: subset.length,
      receiptList: { end, truncated: false, rows: subset.map((x) => [x.start, x.digest, x.at]) },
      operations: Array.from(new Set(bins.map((x) => x.operation)), (name) => ({
        name,
        calls: bins.filter((x) => x.operation === name).reduce((a, b) => a + b.calls, 0),
        denied: 0,
        conflicts: 0,
        replays: 0,
        errors: 0,
      })),
      series: subset.map((f) => ({
        name: String(f.start),
        objectives: f.bins.filter((b) => b.operation !== 'monitor'),
        calls: f.bins.reduce((a, b) => a + b.calls, 0),
        signals: f.signals || {},
      })),
      channels: [],
      warnings: [],
    })
  }
}
