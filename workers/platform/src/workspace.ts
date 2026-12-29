import { submitAndObserve, supportsReports } from './submissions'
import { compareCollection, type ReceiptList } from '../shared/collection'
import { releaseId } from '../shared/connection'
import { readerModel } from '../shared/reading'
import { readerClock } from './reader-schema'
import type { Dispatch, ReadingResult } from './readers'
import { monitorAudience } from './incident-schema'
import { acquireCheck, type ObservationInput } from './effects'
import { reserveVoice } from './voice'
import { SemanticIndex, type Meaning } from './semantic'
import { querySchema } from './discovery'
import { parse } from './model'
import { DurableObject } from 'cloudflare:workers'
import { ObservationKey } from './observation-key'
import { ProofSigner } from './proof'
import { Engine, mutation, type Notice } from './engine'
import { Problem, type Principal, type Sql, type Atom, type Row } from './model'
import { Telemetry, minute } from './telemetry'
import type { Env, Observation, Outcome } from './interfaces'

interface Subscriber {
  expires: number
  actor: string
  manager?: boolean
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
  private search: SemanticIndex
  private org?: string
  private nextAlarm: number | null = null
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.db = {
      query: <T extends Row>(q: string, ...args: Atom[]) =>
        ctx.storage.sql.exec(q, ...args).toArray() as T[],
      transaction: <T>(f: () => T) => ctx.storage.transactionSync(f),
    }
    this.search = new SemanticIndex(this.db, this.env.AI)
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
      if (this.db.query('SELECT 1 FROM search_scan LIMIT 1')[0]) this.schedule(Date.now() + 100)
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
            (c) =>
              (!c.privateTo || c.privateTo === s.actor || (c.privateTo === monitorAudience && s.manager)) &&
              (!s.project || s.project === c.project),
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
  async voice(actor: Principal, version: number, key: string, duration: number): Promise<Outcome> {
    try {
      this.open(actor.org)
      const data = reserveVoice(this.db, actor, version, key, duration)
      this.schedule((Math.floor(Date.now() / minute) + 1) * minute)
      return { status: 200, replayed: false, data }
    } catch (e) {
      return failure(e)
    }
  }
  async submissions(actor: Principal, items: unknown[]) {
    return submitAndObserve(items, (batch) => this.commands(actor, batch))
  }
  async commands(actor: Principal, items: unknown[]): Promise<Outcome[]> {
    const engine = this.open(actor.org)
    actor = { ...actor, release: this.env.RELEASE?.id }
    const updates: Notice[] = []
    const hybrid = (item: unknown) =>
      (item as Row)?.op === 'search' && (item as Row)?.input?.mode === 'hybrid'
    const requested = items.filter(hybrid)
    let observation: ObservationInput | undefined
    if (items.some((item) => (item as Row)?.op === 'effect.check')) {
      try {
        if (items.length !== 1)
          throw new Problem(400, 'standalone_required', 'Observe one approved condition at a time.')
        const reserved = engine.execute(actor, items[0], Date.now(), undefined, 'prepare')
        if (reserved.replayed) return [{ status: 200, replayed: true, data: reserved.data }]
        observation = await acquireCheck(
          reserved.data as Parameters<typeof acquireCheck>[0],
          this.env.ACCESS,
        )
      } catch (e) {
        return items.map(() => failure(e))
      }
    }
    if (items.some((item) => (item as Row)?.op === 'stream.configure')) {
      try {
        if (items.length !== 1)
          throw new Problem(400, 'standalone_required', 'Configure one subscription at a time.')
        const route = engine.route(actor, items[0])
        if (route?.destination === 'admetos') {
          const state = await this.env.ACCESS.busState(actor.org)
          if (!state.ok || !state.value.publish)
            throw new Problem(
              409,
              'installation_required',
              'Approve event publishing for Poggle in this workspace.',
            )
        } else if (route?.agent) {
          const state = await this.env.ACCESS.recipient(actor.org, route.project, route.agent)
          if (!state.ok || !state.value)
            throw new Problem(
              409,
              'delivery_grant_required',
              'Choose an active read and delivery grant for this project.',
            )
        }
      } catch (e) {
        return items.map(() => failure(e))
      }
    }
    let meaning: Meaning | undefined, searchFailure: Outcome | undefined
    // One opt-in inference per envelope. Reauthorize when resolving the
    // hits after I/O. Non-search traffic stays on the synchronous path.
    if (requested.length) {
      try {
        if (requested.length > 1 || items.some((it) => mutation((it as Row)?.op)))
          throw new Problem(400, 'standalone_required', 'Run one semantic query outside of any writes.')
        const a = parse(querySchema, (requested[0] as Row).input)
        if (a.kind === 'all' || a.kind === 'note') {
          const status = engine.execute(actor, { op: 'search.status', input: { project: a.project } }).data
          meaning = await this.search.query(status, a, Date.now())
        }
      } catch (e) {
        searchFailure = failure(e)
      }
    }
    const result = items.map((item): Outcome => {
      try {
        const take =
          ['tool.call', 'stream.dispatch'].includes((item as Row)?.op) &&
          (item as Row)?.input?.action === 'take'
        if (take && items.length !== 1)
          throw new Problem(400, 'standalone_required', 'Take an approval with one standalone request.')
        if (items.length !== 1 && (item as Row)?.op === 'connection.proof')
          throw new Problem(400, 'standalone_required', 'Check one connection at a time.')
        if (items.length !== 1 && (item as Row)?.op === 'workflow.capacity')
          throw new Problem(400, 'standalone_required', 'Request one workflow capacity check at a time.')
        if (items.length !== 1 && (item as Row)?.op === 'result.page')
          throw new Problem(400, 'standalone_required', 'Request one result archive page at a time.')
        if (hybrid(item) && searchFailure) return searchFailure
        if (
          (item as Row)?.op === 'policy.save' &&
          (item as Row)?.input?.values?.voiceMinutes &&
          !this.env.AI
        )
          throw new Problem(503, 'service_unavailable', 'Transcription is unavailable.')
        if (
          (item as Row)?.op === 'policy.save' &&
          (item as Row).input?.values?.readersPerDay &&
          !this.env.AI
        )
          throw new Problem(503, 'service_unavailable', 'Hosted reading is unavailable.')
        if ((item as Row)?.op === 'search.configure' && (item as Row).input?.enabled && !this.env.AI)
          throw new Problem(503, 'service_unavailable', 'The embedding service is unavailable.')
        const reply = engine.execute(
          actor,
          item,
          Date.now(),
          hybrid(item) ? meaning : undefined,
          observation,
        )
        if ((item as Row)?.op === 'search.configure' && !reply.replayed)
          this.search.drop(reply.data.project)
        // The durable receipt describes what already happened. A replay or
        // receipt lookup can never issue another dispatch instruction.
        if (take) reply.data.authorizedOnce = !reply.replayed && !reply.data.held
        if ((item as Row)?.op === 'stream.dispatch' && !reply.replayed)
          updates.push({ project: actor.project!, privateTo: null, seq: 0 })
        updates.push(...reply.changes)
        return { status: 200, data: reply.data, replayed: reply.replayed }
      } catch (e) {
        return failure(e)
      }
    })
    this.signal(updates)
    if (updates.length || requested.length) {
      // Coalesce simultaneous writes across a fleet. An existing gauge can
      // react within the current minute without polling or extra requests.
      const now = Date.now()
      this.schedule(
        Math.min(
          engine.nextExpiry(updates.length ? now + 350 : undefined) ?? Infinity,
          (Math.floor(now / minute) + 1) * minute,
        ),
      )
    }
    // Sign only the engine's authorized, server-generated read receipt. The
    // payload carries the original observation time, even if a write follows.
    // The delegated connection uses readable signed documents. A compact
    // JWT is deliberately not a deliverable credential on the team gateway.
    const readable = actor.surface === 'mcp' && !!actor.subject
    return Promise.all(
      result.map(async (r, i): Promise<Outcome> => {
        if ('error' in r) return r
        const op = (items[i] as Row)?.op
        const capacity = op === 'workflow.capacity' && r.data.historical && r.data.detail
        if (
          !capacity &&
          op !== 'result.page' &&
          op !== 'proof' &&
          op !== 'proof.key' &&
          op !== 'connection.proof' &&
          op !== 'attestation' &&
          op !== 'effect.proof'
        )
          return r
        try {
          if (op === 'connection.proof') return { ...r, data: await this.signer.connection(r.data) }
          return {
            ...r,
            data: capacity
              ? { ...r.data, proof: await this.signer.capacity(r.data, readable) }
              : op === 'result.page'
                ? {
                    ...(await this.signer.result(r.data.page, readable)),
                    ...(r.data.page.included ? { artifact: r.data.artifact } : {}),
                  }
                : op === 'effect.proof'
                  ? {
                      record: r.data.record,
                      definition: r.data.definition,
                      proof: await this.signer.attest(r.data.claims, true, readable),
                    }
                  : op === 'attestation'
                    ? {
                        record: r.data.record,
                        proof: await this.signer.attest(r.data.claims, false, readable),
                      }
                    : op === 'proof'
                      ? await this.signer.attest(r.data, false, readable)
                      : {
                          keys: [await this.signer.jwk()],
                          version: this.env.RELEASE?.id ?? null,
                          ...(supportsReports(actor) ? { reportEvidence: true } : {}),
                        },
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
  async observe(org: string, sample: Observation | Observation[]) {
    this.open(org)
    const now = Date.now()
    this.db.transaction(() => {
      for (const s of Array.isArray(sample) ? sample : [sample]) this.telemetry!.record(s, now)
    })
    this.schedule((Math.floor(now / minute) + 1) * minute)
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
  // The boundary supplies only the independently read central list. Derive
  // the report here from the actual outbox. Never sign a client summary.
  async collectionReceipt(
    actor: Principal,
    minutes: number,
    end: number,
    central: ReceiptList & { truncated: boolean },
    fetched: number,
  ) {
    const now = Date.now()
    if (
      !actor.browser ||
      actor.kind !== 'person' ||
      !['owner', 'admin'].includes(actor.role) ||
      actor.expires <= now
    )
      return null
    const release = this.env.RELEASE?.id
    if (!release || !releaseId.test(release)) return null
    this.open(actor.org)
    const local = this.telemetry!.receipts(end, minutes, now)
    if (!local) return null
    const report = compareCollection(now, minutes, local, central, fetched, end)
    if (report.status === 'unavailable') return null
    return this.signer.collection(report, release)
  }
  async closedReceipts(org: string, end: number, minutes: number) {
    // An administrator can open the Admetos product directory before the
    // first Poggle visit. Never initialize its workspace or run an alarm.
    if (!this.org && !this.telemetry) return { end, rows: [] }
    if (this.org !== org) return
    return this.telemetry?.receipts(end, minutes)
  }
  async monitoring(org: string, closedEnd?: number, minutes?: number) {
    this.open(org)
    return {
      ...this.telemetry!.status(),
      live: this.telemetry!.live(),
      ...(closedEnd !== undefined && minutes !== undefined
        ? { receiptList: this.telemetry!.receipts(closedEnd, minutes) }
        : {}),
    }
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
      const config: Subscriber = {
        expires,
        actor: actor.actor,
        project: actor.project,
        manager: actor.browser && actor.kind === 'person' && ['admin', 'owner'].includes(actor.role),
      }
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
  private async send(delivery: NonNullable<ReturnType<Engine['reserve']>['delivery']>) {
    const start = Date.now()
    const reply = await this.env.ACCESS.publish(this.org!, delivery.batch.events).catch(() => ({
      ok: false as const,
      status: 503,
      code: 'unavailable',
    }))
    const { receipt, changes } = this.engine!.finish(delivery, reply)
    this.signal(changes.length ? changes : [{ project: delivery.project, privateTo: null, seq: 0 }])
    const status = receipt && 'receipt' in receipt ? 200 : reply.ok ? 409 : reply.status
    this.telemetry!.record(
      {
        operation: 'delivery',
        channel: 'system',
        status,
        ms: Date.now() - start,
        replays: delivery.attempt > 1 ? 1 : 0,
        calls: 1,
        errors: status >= 500 ? 1 : 0,
        conflicts: status === 409 ? 1 : 0,
        denied: status === 403 ? 1 : 0,
      },
      Date.now(),
    )
    this.schedule(
      Math.min(this.engine!.nextExpiry() ?? Infinity, (Math.floor(Date.now() / minute) + 1) * minute),
    )
  }
  private async readPassages({ session, deadline }: Dispatch) {
    let result: ReadingResult,
      timer: ReturnType<typeof setTimeout> | undefined,
      sent = false
    try {
      // commit the reservation and recovery alarm before transmitting any
      // input. Always recheck the active approval after the asynchronous gap.
      await this.ctx.storage.sync()
      if (!this.env.AI) result = { problem: 'reader_unavailable', sent: false }
      else {
        const input = this.engine!.prepareReading(session)
        const left = deadline - Date.now()
        if (left <= 0) result = { problem: 'reader_timeout', sent: false }
        else {
          sent = true
          result = await Promise.race([
            this.env.AI.run(readerModel, input).then((reply) => ({ reply })),
            new Promise<ReadingResult>((resolve) => {
              timer = setTimeout(() => resolve({ problem: 'reader_timeout', sent: true }), left)
            }),
          ])
        }
      }
    } catch {
      result = { problem: sent ? 'reader_unavailable' : 'reader_changed', sent }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    this.signal(this.engine!.finishReading(session, result))
    this.schedule(
      Math.min(this.engine!.nextExpiry() ?? Infinity, (Math.floor(Date.now() / minute) + 1) * minute),
    )
  }
  async alarm() {
    this.nextAlarm = null
    if (!this.engine || !this.telemetry) return
    const now = Date.now()
    this.signal(this.engine.maintain(now))
    if (
      this.db.query(
        "SELECT 1 FROM streams WHERE destination='admetos' AND state='active' AND due IS NOT NULL AND due<=? LIMIT 1",
        now,
      )[0]
    ) {
      const { delivery, changes } = this.engine.reserve(now)
      this.signal(changes)
      if (delivery) this.ctx.waitUntil(this.send(delivery).catch(() => this.schedule(Date.now() + 60000)))
    }
    if (this.db.query(`SELECT 1 WHERE ${readerClock}<=?`, now)[0]) {
      const dispatches: Dispatch[] = []
      for (let i = 0; i < 4; i++) {
        const { dispatch, changes } = this.engine.reserveReading()
        this.signal(changes)
        if (!dispatch) break
        dispatches.push(dispatch)
      }
      if (dispatches.length) {
        const by = this.engine.nextExpiry()!
        const scheduled = await this.ctx.storage.getAlarm()
        if (scheduled === null || scheduled > by)
          await this.ctx.storage.setAlarm(Math.max(by, Date.now() + 50))
        for (const d of dispatches)
          this.ctx.waitUntil(this.readPassages(d).catch(() => this.schedule(d.deadline)))
      }
    }
    // Inference is on a separate asynchronous path. It cannot delay the
    // clock for a lease, a canary gate or delivery of an audit window.
    if (this.db.query('SELECT 1 FROM semantic_projects WHERE due<=? LIMIT 1', now)[0]) {
      this.ctx.waitUntil(
        this.search
          .update(now)
          .then((inference) => {
            if (inference) this.signal([{ project: inference.project, privateTo: null, seq: 0 }])
            this.schedule(
              Math.min(
                this.engine!.nextExpiry() ?? Infinity,
                (Math.floor(Date.now() / minute) + 1) * minute,
              ),
            )
          })
          .catch(() => this.schedule(Date.now() + 60000)),
      )
    }
    let earliest: number | null = null
    for (const ws of this.ctx.getWebSockets()) {
      const who = ws.deserializeAttachment() as Subscriber
      if (!who || who.expires <= now) {
        try {
          ws.close(1000, 'Revalidate')
        } catch {}
      } else earliest = Math.min(earliest ?? Infinity, who.expires)
    }
    const status = await this.telemetry.flush(this.env.ACCESS, now, (start, bins, facts) => {
      this.signal(this.engine!.inspectWindow(start, bins, facts))
    })
    const inspected = Date.now()
    const { changes } = this.engine.inspectGauges(inspected)
    this.signal(changes)
    // Re-read after delivery to drop elapsed thresholds and include work
    // committed while the receiver was processing an earlier window.
    const deadline = this.engine.nextExpiry()
    if (deadline) earliest = Math.min(earliest ?? Infinity, deadline)
    if (changes.length)
      earliest = Math.min(earliest ?? Infinity, (Math.floor(inspected / minute) + 1) * minute)
    if (status.next) earliest = Math.min(earliest ?? Infinity, status.next)
    if (earliest) this.schedule(earliest)
  }
}
