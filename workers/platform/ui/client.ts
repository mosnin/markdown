import type { Activation, Probe } from '../shared/activation'
import type { Row, Workspace } from './types'

export class ClientError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: Row,
  ) {
    super(message)
  }
}
export function explain(err: unknown) {
  if (err instanceof ClientError) {
    if (err.code === 'conflict') return 'This version changed. Reload the latest revision before saving.'
    if (err.code === 'invalid_input' && Array.isArray(err.details)) {
      const names = err.details
        .map((f: Row) => f.field)
        .filter(Boolean)
        .join(', ')
      if (names) return 'Check ' + names + ' and try again.'
    }
    if (err.code === 'workspace_changed')
      return 'This tab belongs to another workspace. Reload before continuing.'
    return err.message
  }
  return err instanceof Error ? err.message : 'Something went wrong. Please try again.'
}
const problem = (e: Row, status: number) =>
  new ClientError(e?.message || 'Request failed. Try again.', e?.code || 'failed', status, e?.details)
type Request = { op: string; input: Row; key?: string }
type Read = { request: Request; accept: (data: any) => void; reject: (err: unknown) => void }
export class Client {
  private waiting: Read[] = []
  org = ''
  onSession: (status: 'expired' | 'changed') => void = () => {}
  private async transport(path: string, body?: Row, retry = true, signal?: AbortSignal): Promise<Row> {
    const options: RequestInit = {
      method: body ? 'POST' : 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        'x-poggle-client': 'workspace',
        ...(this.org ? { 'x-poggle-workspace': this.org } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }
    for (let n = 0; ; n++) {
      try {
        const timeout = AbortSignal.timeout(20000)
        const response = await fetch(path, {
          ...options,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        const result = (await response.json()) as Row
        if (response.status === 401) this.onSession('expired')
        if (result?.error?.code === 'workspace_changed') this.onSession('changed')
        if (!response.ok) throw problem(result.error, response.status)
        return result.data
      } catch (e) {
        signal?.throwIfAborted()
        if (e instanceof ClientError) throw e
        if (n || !retry)
          throw new ClientError(
            'Could not confirm the request. Check your connection and retry.',
            'network',
            0,
          )
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
    }
  }
  async dictate(clip: Blob, id: string, version: number, signal: AbortSignal) {
    const response = await fetch('/api/v1/dictate', {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'audio/wav',
        'x-poggle-workspace': this.org,
        'x-poggle-client': 'workspace',
        'x-poggle-policy': String(version),
        'x-poggle-consent': 'transcribe',
        'x-poggle-recording': id,
      },
      body: await clip.arrayBuffer(),
    })
    const r = (await response.json()) as Row
    if (response.status === 401) this.onSession('expired')
    if (r.error?.code === 'workspace_changed') this.onSession('changed')
    if (!response.ok) throw problem(r.error, response.status)
    if (typeof r.data?.text !== 'string') throw Error('Could not read the returned transcript.')
    return r.data.text as string
  }
  async workspace(project?: string): Promise<Workspace> {
    const result = await this.transport('/api/v1/command', {
      op: 'workspace',
      input: project ? { project } : {},
    })
    if (this.org && result.actor.org !== this.org) {
      this.onSession('changed')
      throw new ClientError('Workspace changed.', 'workspace_changed', 409)
    }
    this.org = result.actor.org
    const entries = result.projects
    for (let offset = 100; result.moreProjects && offset <= 2000; offset += 100) {
      const rest = await this.read('projects', { offset, limit: 100 })
      entries.push(...rest.items)
      if (!rest.next) break
    }
    return result as Workspace
  }
  // Reviews use a strict page budget. Do not merge or retry a page behind the caller's back.
  resultPage(input: Row, signal: AbortSignal) {
    return this.transport('/api/v1/command', { op: 'result.page', input }, false, signal) as Promise<{
      page: string
    }>
  }
  read<T = Row>(op: string, input: Row = {}): Promise<T> {
    if (op === 'result.page' || op === 'workflow.capacity')
      return this.transport('/api/v1/command', { op, input }) as Promise<T>
    return new Promise((accept, reject) => {
      this.waiting.push({ request: { op, input }, accept, reject })
      if (this.waiting.length === 1) queueMicrotask(() => this.flush())
      if (this.waiting.length === 16) void this.flush()
    })
  }
  private async flush() {
    const items = this.waiting.splice(0, 16)
    if (!items.length) return
    try {
      if (items.length === 1) {
        items[0]!.accept(await this.transport('/api/v1/command', items[0]!.request))
        return
      }
      const body = await this.transport('/api/v1/batch', { commands: items.map((c) => c.request) })
      for (const [index, item] of items.entries()) {
        const reply = body.results[index]
        if (reply.error) item.reject(problem(reply.error, reply.status))
        else item.accept(reply.data)
      }
    } catch (e) {
      for (const item of items) item.reject(e)
    }
  }
  async write(op: string, input: Row, key: string = crypto.randomUUID()) {
    return this.transport('/api/v1/command', { op, input, key })
  }
  grants(action: 'create' | 'revoke' | 'list' | 'audit' | 'runners', args: Row = {}) {
    return this.transport('/api/v1/grants', { action, ...args }, action !== 'create')
  }
  async library(action: string, args: Row = {}, write = false): Promise<Row> {
    const r = await this.transport('/api/v1/library', { action, args, write }, action !== 'authorize')
    return Object.hasOwn(r, 'result') ? r.result : r
  }
  workspaces() {
    return this.transport('/api/v1/workspaces')
  }
  async activation(project?: string, probe?: Probe) {
    return (await this.transport(
      '/api/v1/activation',
      { ...(project ? { project } : {}), probe },
      !probe,
    )) as Activation
  }
  connections() {
    return this.transport('/api/v1/connections')
  }
  saveCollection(minutes: number, end: number) {
    return this.transport('/api/v1/monitor/export', { minutes, end }, false)
  }
  monitorLive() {
    return this.transport('/api/v1/monitor?live=1')
  }
  monitor(minutes: number) {
    return this.transport('/api/v1/monitor?minutes=' + minutes)
  }
  async logout() {
    await this.transport('/auth/logout', {})
    location.replace('/')
  }
}
