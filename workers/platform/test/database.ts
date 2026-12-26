import { DatabaseSync } from 'node:sqlite'
import { Engine } from '../src/engine'
import type { Row, Sql, Atom, Principal } from '../src/model'

export class LocalDB implements Sql {
  db: DatabaseSync
  reads = 0
  statements = 0
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;')
  }
  query<T extends Row>(s: string, ...args: Atom[]): T[] {
    this.statements++
    const rows = this.db.prepare(s).all(...args)
    this.reads += rows.length
    return rows as T[]
  }
  transaction<T>(f: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = f()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
}
export const base = Date.UTC(2026, 11, 24, 10)
export function person(name = 'owner', org = 'org_sample'): Principal {
  return {
    org,
    workspace: 'Example',
    actor: 'user:' + name,
    name,
    kind: 'person',
    grantVersion: 1,
    role: name === 'owner' ? 'owner' : 'member',
    permissions: ['read', 'work', 'plan', 'verify'],
    browser: true,
    expires: base + 1e10,
  }
}
export function agent(name: string, project: string): Principal {
  return {
    ...person(name),
    actor: 'agent:' + name,
    kind: 'agent',
    role: 'agent',
    browser: false,
    project,
    sponsor: 'user:owner',
  }
}
export function fixture() {
  const db = new LocalDB(),
    owner = person(),
    reviewer = person('reviewer')
  const engine = new Engine(db, owner.org)
  let n = 0,
    time = base
  const op = (actor: Principal, op: string, input: Row = {}, key = 'request_' + ++n) =>
    engine.execute(actor, { op, input, key }, time++)
  const send = (actor: Principal, method: string, input: Row = {}, key?: string) =>
    op(actor, method, input, key).data
  const project = send(owner, 'project.create', { name: 'Orion', goal: 'Deliver an inspected revision' }).id
  const worker = agent('build', project)
  const leases = (task?: string) =>
    send(worker, 'work.claim', { project, ...(task ? { task } : {}) }).leases
  const tick = (ms: number) => {
    time += ms
  }
  const suite = () =>
    send(owner, 'suite.publish', {
      project,
      slug: 'quality',
      name: 'Quality',
      expected: 0,
      cases: [{ key: 'ok', expected: 'verified' }],
    })
  const task = (opts: Row = {}) =>
    send(owner, 'work.plan', {
      project,
      tasks: [{ title: 'Grade', acceptance: 'Read the result', ...opts }],
    }).tasks[0].id as string
  const submit = (lease: Row, output: unknown = 'verified', key?: string) =>
    send(
      worker,
      'work.step',
      {
        task: lease.task,
        session: lease.session,
        progress: 'Checked the revision',
        action: 'submit',
        artifact: { output },
      },
      key,
    )
  return { db, owner, reviewer, engine, send, op, project, worker, leases, tick, suite, task, submit }
}
