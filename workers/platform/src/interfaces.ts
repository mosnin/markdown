import type { GraphAnswer } from '../../../src/lib/graph/types'
import type { Principal, Row } from './model'
export type Auth = { type: 'browser' | 'bearer'; value: string }
export type Reply<T> = { ok: true; value: T } | { ok: false; status: number; code: string }
export type Operation =
  | 'read'
  | 'dispatch'
  | 'progress'
  | 'verify'
  | 'review'
  | 'plan'
  | 'settings'
  | 'events'
  | 'identity'
  | 'maintenance'
  | 'proof'
  | 'tool'
  | 'rollout'
  | 'workflow'
  | 'search'
  | 'library'
  | 'voice'
  | 'change'
  | 'monitor'
  | 'graph'
  | 'memory'
  | 'witness'
  | 'handoff'
  | 'delivery'
  | 'other'
export type Channel = 'browser' | 'agent' | 'mcp' | 'product' | 'system'
export type Observation = {
  channel: Channel
  operation: Operation
  status: number
  ms: number
  replays: number
  calls: number
  denied?: number
  errors?: number
  conflicts?: number
}
export type Bin = {
  channel: Channel
  operation: Operation
  calls: number
  errors: number
  conflicts: number
  denied: number
  replays: number
  elapsed: number
  peak: number
  histogram: number[]
}
export interface AccessBinding {
  graph(org: string, urn: string): Promise<Reply<GraphAnswer>>
  confirmOccurrence(
    org: string,
    proof: { urn: string; state: string; event: string },
  ): Promise<Reply<boolean>>
  document(
    target: 'docs' | 'issuer',
    contains?: string,
  ): Promise<Reply<{ status: number; contentType: string | null; bytes: number; found: boolean }>>
  activation(
    auth: Auth,
    org: string,
    manifest: unknown,
    project: string | null,
    probe: import('../shared/activation').Probe | null,
  ): Promise<Reply<import('../shared/activation').AccessPlan>>
  busState(org: string): Promise<Reply<{ configured: boolean; read: boolean; publish: boolean }>>
  recipient(org: string, project: string, agent: string): Promise<Reply<boolean>>
  publish(
    org: string,
    batch: {
      id: string
      at: number
      run: string
      subject: string
      suite: string
      verdict: 'pass' | 'fail'
    }[],
  ): Promise<Reply<{ accepted: string[] }>>
  ready(): Promise<Reply<boolean>>
  start(path: string, workspace?: string): Promise<Reply<{ handle: string; target: string }>>
  finish(
    login: string,
    state: string,
    code: string,
  ): Promise<Reply<{ handle: string; path: string; until: number }>>
  logout(auth: Auth): Promise<Reply<{ signedOut: true }>>
  resolve(auth: Auth): Promise<Reply<Principal>>
  library(auth: Auth, org: string, operation: Row): Promise<Reply<Row>>
  finishLibrary(auth: Auth, state: string, code: string): Promise<Reply<Row>>
  workspaces(auth: Auth): Promise<Reply<Row>>
  grants(auth: Auth, org: string, operation: Row): Promise<Reply<Row>>
  metrics(frame: {
    id: string
    org: string
    start: number
    bins: Bin[]
    signals?: Record<string, number>
  }): Promise<Reply<{ id: string; digest: string }>>
  monitor(auth: Auth, minutes: number, org?: string, closedEnd?: number): Promise<Reply<Row>>
}
export interface Env {
  RELEASE?: WorkerVersionMetadata
  WORKSPACES: {
    getByName(name: string): {
      voice(actor: Principal, version: number, key: string, duration: number): Promise<Outcome>
      commands(actor: Principal, items: unknown[]): Promise<Outcome[]>
      submissions(actor: Principal, items: unknown[]): Promise<SubmissionBatch>
      ready(): Promise<boolean>
      observe(org: string, sample: Observation | Observation[]): Promise<void>
      fetch(req: Request): Promise<Response>
      collectionReceipt(
        actor: Principal,
        minutes: number,
        end: number,
        central: import('../shared/collection').ReceiptList & { truncated: boolean },
        fetched: number,
      ): Promise<Row | null>
      // Receipt rows never leave the platform. The named Admetos
      // entrypoint returns counts only after comparing central receipts.
      closedReceipts(
        org: string,
        end: number,
        minutes: number,
      ): Promise<import('../shared/collection').ReceiptList | undefined>
      monitoring(
        org: string,
        closedEnd?: number,
        minutes?: number,
      ): Promise<{
        receiptList?: import('../shared/collection').ReceiptList
        live: Row
        pending: number
        next: number | null
        lastDelivery: number | null
        lastDigest: string | null
      }>
      fence(actor: Principal, project: string, agent: string): Promise<void>
    }
  }
  AI?: import('./inference').EmbeddingService &
    import('./inference').SpeechService &
    import('./inference').ReadingService
  PROOF_WRAPPER: string
  PROOF_WRAPPER_PREVIOUS?: string
  ACCESS: AccessBinding
  ASSETS: Fetcher
  LOGIN_LIMIT?: { limit(key: { key: string }): Promise<{ success: boolean }> }
  CLIENT_LIMIT?: { limit(key: { key: string }): Promise<{ success: boolean }> }
}
export type Failure = { status: number; error: { code: string; message: string; details?: unknown } }
export type SubmissionBatch = {
  results: Outcome[]
  evidence: (Outcome | null)[]
  signing: Outcome | null
}
export type Outcome = { status: 200; data: Row; replayed: boolean } | Failure
export function operation(name: string): Operation {
  switch (name) {
    case 'work.claim':
      return 'dispatch'
    case 'session.steer':
    case 'work.step':
      return 'progress'
    case 'handoffs':
      return 'handoff'
    case 'tool.call':
    case 'tool.decide':
    case 'tools':
    case 'tool':
      return 'tool'
    case 'rollout.open':
    case 'rollout.sample':
    case 'rollout.update':
    case 'rollout':
    case 'rollouts':
      return 'rollout'
    case 'workflow.start':
    case 'workflow.state':
    case 'workflow.save':
    case 'workflow.cancel':
    case 'workflow':
    case 'workflows':
    case 'workflow.capacity':
    case 'workflow.run':
      return 'workflow'
    case 'search':
    case 'search.status':
    case 'search.configure':
      return 'search'
    case 'dictation':
    case 'voice.status':
      return 'voice'
    case 'library.page':
    case 'library.relate':
    case 'library.link':
    case 'library.folder':
    case 'library.transfer':
    case 'library.create':
    case 'library':
    case 'related':
    case 'source':
    case 'archive':
      return 'library'
    case 'change.propose':
    case 'change.decide':
    case 'change.rules':
    case 'change':
    case 'changes':
    case 'change.policy':
      return 'change'
    case 'verify':
    case 'suite.publish':
      return 'verify'
    case 'witness.read':
    case 'witness':
      return 'witness'
    case 'proof':
    case 'receipt':
    case 'connection.proof':
    case 'proof.key':
    case 'result.page':
    case 'attestation':
      return 'proof'
    case 'effects':
    case 'effect':
    case 'effect.proof':
    case 'effect.check':
    case 'effect.save':
      return 'verify'
    case 'stream':
    case 'streams':
    case 'stream.configure':
    case 'stream.dispatch':
    case 'connections':
    case 'delivery':
    case 'reconcile':
      return 'delivery'
    case 'work.review':
      return 'review'
    case 'work.plan':
    case 'work.revise':
    case 'project.create':
    case 'project.edit':
    case 'note.save':
      return 'plan'
    case 'preferences.save':
    case 'policy.save':
    case 'grants':
      return 'settings'
    case 'session.erase':
    case 'session.record':
    case 'memory.rules':
    case 'transcript':
    case 'memory.policy':
    case 'file.notes':
      return 'memory'
    case 'events':
    case 'events.seen':
    case 'live':
      return 'events'
    case 'identity':
    case 'workspaces':
      return 'identity'
    case 'maintenance':
      return 'maintenance'
    case 'activation.local':
    case 'objective.save':
    case 'incident.answer':
    case 'incidents':
    case 'monitor':
      return 'monitor'
    case 'graph.trace':
    case 'graph.links':
    case 'graph':
      return 'graph'
    case 'catalog':
    case 'paths':
    case 'object':
    case 'workspace':
    case 'focus':
    case 'projects':
    case 'work':
    case 'sessions':
    case 'agents':
    case 'session.control':
    case 'fleet.preview':
    case 'session.assignment':
    case 'assumptions':
    case 'task':
    case 'brief':
    case 'notes':
    case 'note':
    case 'suite':
    case 'suites':
    case 'runs':
    case 'run':
    case 'analytics':
      return 'read'
    default:
      return 'other'
  }
}

// The request time applies to every item. Each item keeps its own outcome,
// even when the transport returned HTTP 200 for a partially failed batch.
export type Timed = {
  org?: string
  channel: Channel
  name: string
  items: { op: Operation; status?: number; replayed?: boolean }[]
}
export function observations(t: Timed, requestStatus: number, elapsed: number): Observation[] {
  const byType = new Map<Operation, Observation>()
  const items: Timed['items'] = t.items.length && !t.name ? t.items : [{ op: operation(t.name) }]
  for (const item of items) {
    const op = item.op
    const status = item.status ?? requestStatus
    const b = byType.get(op) ?? {
      operation: op,
      channel: t.channel,
      status,
      ms: elapsed,
      replays: 0,
      calls: 0,
      denied: 0,
      errors: 0,
      conflicts: 0,
    }
    b.calls++
    b.status = Math.max(status, b.status)
    if (item.replayed) b.replays++
    if (status === 401 || status === 403) b.denied!++
    else if (status >= 500) b.errors!++
    else if (status >= 400) b.conflicts!++
    byType.set(op, b)
  }
  return [...byType.values()]
}
