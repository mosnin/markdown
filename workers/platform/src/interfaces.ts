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
  }): Promise<Reply<{ id: string; digest: string }>>
  monitor(auth: Auth, minutes: number): Promise<Reply<Row>>
}
export interface Env {
  WORKSPACES: {
    getByName(name: string): {
      voice(actor: Principal, version: number, key: string, duration: number): Promise<Outcome>
      commands(actor: Principal, items: unknown[]): Promise<Outcome[]>
      ready(): Promise<boolean>
      observe(org: string, sample: Observation): Promise<void>
      fetch(req: Request): Promise<Response>
      monitoring(org: string): Promise<{
        pending: number
        next: number | null
        lastDelivery: number | null
        lastDigest: string | null
      }>
      fence(actor: Principal, project: string, agent: string): Promise<void>
    }
  }
  AI?: import('./semantic').EmbeddingService & import('./voice').SpeechService
  PROOF_WRAPPER: string
  PROOF_WRAPPER_PREVIOUS?: string
  ACCESS: AccessBinding
  ASSETS: Fetcher
  LOGIN_LIMIT?: { limit(key: { key: string }): Promise<{ success: boolean }> }
  CLIENT_LIMIT?: { limit(key: { key: string }): Promise<{ success: boolean }> }
}
export type Failure = { status: number; error: { code: string; message: string; details?: unknown } }
export type Outcome = { status: 200; data: Row; replayed: boolean } | Failure
export function operation(name: string): Operation {
  switch (name) {
    case 'work.claim':
      return 'dispatch'
    case 'tool.call':
    case 'session.record':
    case 'session.steer':
    case 'work.step':
      return 'progress'
    case 'rollout.sample':
    case 'witness':
    case 'verify':
    case 'suite.publish':
      return 'verify'
    case 'rollout.update':
    case 'change.decide':
    case 'tool.decide':
    case 'work.review':
      return 'review'
    case 'rollout.open':
    case 'workflow.start':
    case 'workflow.save':
    case 'workflow.cancel':
    case 'workflow.state':
    case 'work.plan':
    case 'work.revise':
    case 'project.create':
    case 'project.edit':
    case 'change.propose':
    case 'library.relate':
    case 'library.transfer':
    case 'library.folder':
    case 'library.link':
    case 'library.create':
    case 'dictation':
    case 'note.save':
      return 'plan'
    case 'search.configure':
    case 'session.erase':
    case 'memory.rules':
    case 'change.rules':
    case 'preferences.save':
    case 'policy.save':
    case 'grants':
      return 'settings'
    case 'events':
    case 'events.seen':
    case 'live':
      return 'events'
    case 'identity':
      return 'identity'
    case 'batch':
      return 'other'
    default:
      return 'read'
  }
}
