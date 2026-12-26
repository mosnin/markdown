import { DurableObject } from 'cloudflare:workers'
import { ObservationKey } from './observation-key'
import { ProofSigner } from './proof'
import { Engine, type Notice } from './engine'
import { Problem, type Principal, type Sql, type Atom, type Row } from './model'
import { Telemetry } from './telemetry'
import type { Env, Observation, Outcome } from './interfaces'

interface Subscriber {
  expires: number
  actor: string
  project?: string
}
const maxSocketAge = 10 * 60_000
export function failure(e: unknown) {
  if (e instanceof Problem)
    return {
      status: e.status,
      error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) },
    }
  return {
    status: 500,
    error: {
      code: 'execution_failed',
      message: 'The operation could not be committed. Retry with the original request key.',
    },
  }
}
export class Workspace extends DurableObject<Env> {
  private signer = new ProofSigner(this.ctx, this.env)
  private db: Sql
  private engine?: Engine
  private telemetry?: Telemetry
  private org?: string
  private nextAlarm: number | null = null
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.db = {
      query: <T extends Row>(q: string, ...args: Atom[]) =>
        ctx.storage.sql.exec(q, ...args).toArray() as T[],
      transaction: <T>(f: () => T) => ctx.storage.transactionSync(f),
    }
    const exists = this.db.query("SELECT 1 FROM sqlite_master WHERE name='meta'")[0]
    if (exists) {
      const current = this.db.query("SELECT value FROM meta WHERE id='org'")[0]
      if (current) this.open(current.value)
    }
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }
  private open(org: string) {
    if (!this.engine) {
      this.engine = new Engine(
        this.db,
        org,
        new ObservationKey(org, [
          this.env.PROOF_WRAPPER,
          ...(this.env.PROOF_WRAPPER_PREVIOUS ? [this.env.PROOF_WRAPPER_PREVIOUS] : []),
        ]),
      )
      this.org = org
      this.telemetry = new Telemetry(this.db, org)
    }
    if (this.org !== org) throw new Problem(403, 'wrong_workspace', 'Choose another workspace.')
    return this.engine
  }
  // An alarm only moves earlier from a request. A redundant earlier alarm
  // after a renewal is safe. Reconstruct the earliest deadline on eviction.
  private schedule(due?: number | null) {
    if (!due) return
    if (this.nextAlarm !== null && this.nextAlarm <= due) return
    this.nextAlarm = due
    this.ctx.waitUntil(
      (async () => {
        const pending = await this.ctx.storage.getAlarm()
        const next = this.nextAlarm
        if (next !== null && (pending === null || next < pending))
          await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 50))
      })().catch(() => {
        this.nextAlarm = null
      }),
    )
  }
  private signal(changes: Notice[]) {
    if (!changes.length) return
    const now = Date.now()
    for (const socket of this.ctx.getWebSockets()) {
      try {
        const s = socket.deserializeAttachment() as Subscriber
        if (!s || s.expires <= now) {
          socket.close(1000, 'Revalidate')
          continue
        }
        if (
          changes.some(
            (c) => (!c.privateTo || c.privateTo === s.actor) && (!s.project || s.project === c.project),
          )
        ) {
          // No data, object ids, cursors or authorization material on push.
          // A fresh authorized read is required to see any changed content.
          socket.send('changed')
        }
      } catch {
        try {
          socket.close(1011, 'Reconnect')
        } catch {}
      }
    }
  }
  async commands(actor: Principal, items: unknown[]): Promise<Outcome[]> {
    const engine = this.open(actor.org)
    const updates: Notice[] = []
    const result = items.map((item): Outcome => {
      try {
        const take = (item as Row)?.op === 'tool.call' && (item as Row)?.input?.action === 'take'
        if (take && items.length !== 1)
          throw new Problem(400, 'standalone_required', 'Take an approval with one standalone request.')
        const reply = engine.execute(actor, item)
        // The durable receipt describes what already happened. A replay or
        // receipt lookup can never issue another dispatch instruction.
        if (take) reply.data.authorizedOnce = !reply.replayed
        updates.push(...reply.changes)
        return { status: 200, data: reply.data, replayed: reply.replayed }
      } catch (e) {
        return failure(e)
      }
    })
    this.signal(updates)
    if (updates.length) this.schedule(engine.nextExpiry())
    // Sign only the engine's authorized, server-generated read receipt. The
    // payload carries the original observation time, even if a write follows.
    return Promise.all(
      result.map(async (r, i): Promise<Outcome> => {
        if ('error' in r) return r
        const op = (items[i] as Row)?.op
        if (op !== 'proof' && op !== 'proof.key' && op !== 'attestation') return r
        try {
          return {
            ...r,
            data:
              op === 'attestation'
                ? { record: r.data.record, proof: await this.signer.attest(r.data.claims) }
                : op === 'proof'
                  ? await this.signer.attest(r.data)
                  : { keys: [await this.signer.jwk()] },
          }
        } catch {
          return failure(
            new Problem(503, 'attestation_unavailable', 'The signing service is temporarily unavailable.'),
          )
        }
      }),
    )
  }
  // Only used by an isolated service-health object. No project or user
  // data passes through readiness. Signing here also checks key continuity
  // across cold starts and Worker upgrades.
  async ready() {
    this.open('poggle_platform_status_v1')
    const key = await this.signer.jwk()
    const report = this.telemetry!.status()
    return Boolean(key.kid && (!report.next || Date.now() - report.next < 300000))
  }
  async observe(org: string, sample: Observation) {
    this.open(org)
    const due = this.db.transaction(() => this.telemetry!.record(sample))
    this.schedule(due)
  }
  async fence(actor: Principal, project: string, agent: string) {
    const engine = this.open(actor.org)
    const changes = engine.revoke(actor, project, agent)
    if (changes.length) this.schedule(engine.nextExpiry())
    this.signal(changes)
    for (const socket of this.ctx.getWebSockets()) {
      const s = socket.deserializeAttachment() as Subscriber
      if (s?.actor === agent) socket.close(1000, 'Revoked')
    }
  }
  async monitoring(org: string) {
    this.open(org)
    return this.telemetry!.status()
  }
  async fetch(req: Request): Promise<Response> {
    try {
      if (req.url !== 'https://poggle.internal/live' || req.headers.get('upgrade') !== 'websocket')
        return new Response(null, { status: 404 })
      const actor = JSON.parse(decodeURIComponent(req.headers.get('x-principal')!)) as Principal
      const engine = this.open(actor.org)
      // Scope, workspace, account and suspension checks before subscribing.
      engine.execute(actor, { op: 'events', input: { limit: 1 } })
      const pair = new WebSocketPair()
      const client = pair[0],
        server = pair[1]
      const expires = Math.min(actor.expires, Date.now() + maxSocketAge)
      const config: Subscriber = { expires, actor: actor.actor, project: actor.project }
      if (this.ctx.getWebSockets().length >= 4000)
        return new Response('Use cursor polling', { status: 429 })
      this.ctx.acceptWebSocket(server)
      server.serializeAttachment(config)
      server.send('ready')
      this.schedule(expires)
      return new Response(null, { status: 101, webSocket: client })
    } catch (e) {
      return Response.json(failure(e).error, { status: failure(e).status })
    }
  }
  async webSocketMessage(ws: WebSocket) {
    ws.close(1008, 'Read only')
  }
  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1000 ? 1000 : 1001)
    } catch {}
  }
  async webSocketError(ws: WebSocket) {
    try {
      ws.close(1011)
    } catch {}
  }
  async alarm() {
    this.nextAlarm = null
    if (!this.engine || !this.telemetry) return
    const now = Date.now()
    this.signal(this.engine.maintain(now))
    let earliest = this.engine.nextExpiry()
    for (const ws of this.ctx.getWebSockets()) {
      const who = ws.deserializeAttachment() as Subscriber
      if (!who || who.expires <= now) {
        try {
          ws.close(1000, 'Revalidate')
        } catch {}
      } else earliest = Math.min(earliest ?? Infinity, who.expires)
    }
    const status = await this.telemetry.flush(this.env.ACCESS, now)
    if (status.next) earliest = Math.min(earliest ?? Infinity, status.next)
    if (earliest) this.schedule(earliest)
  }
}
