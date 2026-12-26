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
function person(name, workspace = old) {
  return {
    actor: 'user:' + name,
    name: name === 'owner' ? 'Daniel Moore' : 'Riley Summers',
    kind: 'person',
    browser: true,
    expires: Date.now() + 1800000,
    org: workspace.id,
    workspace: workspace.name,
    personal: workspace.personal,
    role: name === 'owner' ? 'owner' : 'member',
    permissions: ['read', 'work', 'plan', 'verify'],
  }
}
export class Fixture extends WorkerEntrypoint {
  async resolve(auth) {
    if (auth.type === 'browser') {
      if (auth.value === 'demo.owner') return ok(person('owner'))
      if (auth.value === 'demo.reviewer') return ok(person('reviewer'))
      if (auth.value === 'demo.personal') return ok(person('owner', home))
    }
    const g = grants.get(auth.value)
    if (!g || g.revoked) return fail()
    return ok({
      ...person('owner'),
      kind: 'agent',
      role: 'agent',
      actor: g.actor,
      name: g.name,
      permissions: g.permissions,
      project: g.project,
      browser: false,
      sponsor: 'user:owner',
    })
  }
  async grants(auth, target, input) {
    const { value } = await this.resolve(auth)
    if (value?.role !== 'owner' || target !== value.org) return fail()
    if (input.action === 'create') {
      const secret = crypto.randomUUID()
      const id = 'pga_' + crypto.randomUUID().replaceAll('-', '')
      const item = {
        id,
        actor: 'agent:' + id,
        project: input.project,
        name: input.name,
        permissions: input.permissions,
        issuer: value.actor,
        created: Date.now(),
        expires: Date.now() + input.hours * 3600000,
        revoked: null,
      }
      grants.set(secret, item)
      return ok({ secret, grant: item })
    }
    if (input.action === 'revoke') {
      const grant = Array.from(grants.values()).find((g) => g.id === input.id)
      if (!grant) return fail()
      grant.revoked = Date.now()
      return ok({ grant })
    }
    if (input.action === 'audit') return ok({ items: [], next: null })
    return ok({ items: Array.from(grants.values()), next: null })
  }
  async workspaces(auth) {
    const { value } = await this.resolve(auth)
    return value ? ok({ active: value.org, items: [old, home] }) : fail()
  }
  async start(path, workspace) {
    const target = 'https://poggle.admetos.si/auth/callback?state=test&code=' + (workspace || org)
    return ok({ handle: 'test', target })
  }
  async finish(login, state, code) {
    return ok({
      handle: code === home.id ? 'demo.personal' : 'demo.owner',
      path: '/app',
      until: Date.now() + 1800000,
    })
  }
  async logout() {
    return ok({ signedOut: true })
  }
  async metrics(frame) {
    frames.push(frame)
    return ok({ id: frame.id, digest: 'fixture-receipt' })
  }
  async monitor(auth, minutes) {
    const org = (await this.resolve(auth)).value?.org
    if (!org) return fail()
    const bins = frames.filter((x) => x.org === org).flatMap((x) => x.bins)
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
      operations: [],
      series: [],
      channels: [],
      warnings: [],
    })
  }
}
