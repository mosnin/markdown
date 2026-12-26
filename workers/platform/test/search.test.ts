import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent, base, LocalDB, person } from './database'
import { querySchema } from '../src/discovery'
import { type EmbeddingService, SemanticIndex, embeddingModel } from '../src/semantic'
import { Problem, tables, type Row } from '../src/model'
import { Engine } from '../src/engine'

const code = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
function vectors(text: string[]) {
  return {
    data: text.map((t) =>
      Array.from({ length: 1024 }, (_, i) => Number(i === (/receipt|purchase/.test(t) ? 0 : 1))),
    ),
  }
}
function setup() {
  const f = fixture()
  const { send, owner, project } = f
  const log: string[][] = []
  const ai: EmbeddingService = {
    async run(name, { text }) {
      assert.equal(name, embeddingModel)
      log.push(text)
      return vectors(text)
    },
  }
  const index = new SemanticIndex(f.db, ai)
  const apply = (expected: number, more: Row = {}) =>
    send(owner, 'search.configure', {
      project,
      enabled: true,
      max: 35,
      consent: true,
      agents: true,
      expected,
      ...more,
    })
  const status = () => send(owner, 'search.status', { project })
  const note = (title: string, body: string, extra: Row = {}) =>
    send(owner, 'note.save', { title, body, project, expected: 0, ...extra })
  const query = async (q: string, now = base + 6000) => {
    const input = querySchema.parse({ q, project, mode: 'hybrid' })
    const meaning = await index.query(send(f.worker, 'search.status', { project }), input, now)
    return f.engine.execute(f.worker, { op: 'search', input }, now, meaning).data
  }
  return { ...f, log, index, apply, status, note, query }
}

test('FTS is scoped to current shared content, supports phrases, diacritics and prefixed terms, and bounds returned context', () => {
  const { worker, owner, project, send, note, task } = setup()
  const other = send(owner, 'project.create', { name: 'Private team', goal: 'Other project' }).id
  const a = task({ title: 'Café incident', brief: 'Checkout recovery' })
  const n = note('Support', 'Complete checkout recovery after an outage.')
  note('Queue', 'Process pending cards immediately.')
  send(owner, 'note.save', { expected: 0, title: 'Checkout recovery', body: 'Private' })
  note('Checkout recovery', 'A different project', { project: other })
  const lookup = (q: string, extra: Row = {}) => send(worker, 'search', { project, q, ...extra })
  assert.equal(lookup('cafe rec').items[0].id, a)
  assert.equal(lookup('CHECKOUT recovery', { mode: 'phrase' }).items.length, 2)
  assert.equal(lookup('Recovery checkout', { mode: 'phrase' }).items.length, 0)
  assert.equal(lookup('Recovery checkout').items.length, 2)
  assert.equal(lookup('cafe cards', { mode: 'any' }).items.length, 2)
  assert.equal(lookup('checkout', { kind: 'note' }).items[0].id, n.id)
  assert.equal(lookup('checkout', { budget: 32 }).items.length, 0)
  assert.ok(lookup('checkout', { budget: 32 }).nextEntryTokens > 32)
  assert.throws(() => lookup('***'), code('invalid_input'))
  assert.throws(() => send(agent('wrong', other), 'search', { project, q: 'cafe' }), code('not_found'))
  assert.equal(lookup('"OR" NEAR title: checkout').items.length, 0)
  assert.equal(lookup('private').items.length, 0)
  note('Updated note', 'Recent approvals.', { id: n.id, expected: 1 })
  assert.equal(lookup('checkout').items.length, 1)
  assert.equal(lookup('approvals').items[0].version, 2)
  send(owner, 'work.revise', {
    action: 'revise',
    id: a,
    expected: 1,
    reason: 'New brief.',
    changes: { title: 'Shift tasks', brief: 'Handoff tests' },
  })
  assert.equal(lookup('checkout').items.length, 0)
  assert.equal(lookup('Handoff').items[0].version, 2)
})
test('file-linked entries are searchable locally until expiry or erasure and never reach the model', async () => {
  const { send, owner, worker, task, leases, project, tick, index, apply, log } = setup()
  send(owner, 'memory.rules', { project, mode: 'decisions', days: 1, expected: 0 })
  apply(0)
  task()
  const [{ session }] = leases()
  send(worker, 'session.record', {
    session,
    expected: 0,
    policy: 1,
    share: true,
    entries: [{ kind: 'decision', text: 'Prepare staging data', files: ['src/restore.ts'] }],
  })
  const find = (q: string) => send(worker, 'search', { project, q })
  assert.equal(find('staging').items[0].id, session)
  assert.equal(find('restore').items[0].seq, 1)
  await index.update(base + 1000)
  assert.equal(log.length, 0)
  tick(86400000)
  assert.equal(find('staging').items.length, 0)
  send(owner, 'session.erase', { session, expected: 1, confirm: 'erase' })
  assert.equal(find('restore').items.length, 0)
})
test('optional vectors require administrator approval, restrict external agents, coalesce charges and never return obsolete input', async () => {
  const { log, index, apply, status, note, query, worker, send, reviewer, owner, project } = setup()
  const n = note('Receipts', 'Use the original receipt.')
  note('Backup', 'Restore a database.')
  send(owner, 'note.save', { title: 'Personal', body: 'Excluded from inference', expected: 0 })
  assert.equal((await query('purchase')).semantic, 'off')
  assert.throws(() => apply(0, { consent: false }), code('consent_required'))
  assert.throws(() => send(reviewer, 'search.configure', {}), code('manager_required'))
  apply(0, { agents: false })
  await index.update(base + 1000)
  assert.equal(status().indexed, 2)
  assert.equal(status().usage.documents, 2)
  assert.equal(log.length, 1)
  assert.doesNotMatch(JSON.stringify(log), /Excluded/)
  assert.equal(send(worker, 'search.status', { project }).allowed, false)
  assert.equal((await query('purchase')).semantic, 'restricted')
  assert.equal(status().usage.queries, 0)
  assert.equal(log.length, 1)
  apply(1)
  const [first, second] = await Promise.all([query('purchase'), query('purchase')])
  assert.equal(first.items[0].id, n.id)
  assert.equal(first.items[0].match, 'semantic')
  assert.equal(first.items.length, 1)
  assert.equal(second.cached, true)
  assert.equal(status().usage.queries, 1)
  const both = await query('receipt')
  assert.equal(both.items[0].match, 'both')
  note('Downtime', 'Failure analysis', { id: n.id, expected: 1 })
  assert.equal(status().indexed, 1)
  assert.equal((await query('purchase')).items.length, 0)
  await index.update(base + 9000)
  assert.equal(status().indexed, 2)
  assert.equal(status().usage.documents, 3)
  apply(2, { enabled: false })
  assert.equal(status().indexed, 0)
  assert.equal((await query('purchase')).semantic, 'off')
})
test('daily input reservations apply to indexing plus queries, fail closed on provider errors and resume on the next UTC day', async () => {
  const { db, apply, status, note, project, index, query, log } = setup()
  note('Dispatch', 'Retain receipt.')
  apply(0, { max: 2 })
  const down = new SemanticIndex(db, {
    run: async () => {
      throw Error('down')
    },
  })
  assert.equal((await down.update(base + 1000))?.ok, false)
  assert.equal(status().usage.errors, 1)
  assert.equal(status().usage.documents, 1)
  assert.equal(status().indexed, 0)
  await index.update(base + 2000)
  assert.equal(log.length, 0)
  await index.update(base + 62000)
  assert.equal(log.length, 1)
  assert.equal((await query('purchase', base + 80000)).semantic, 'limit')
  const q = querySchema.parse({ project, q: 'purchase', mode: 'hybrid' })
  const newer = await index.query(status(), q, base + 86400000)
  assert.equal(newer.state, 'ready')
  assert.equal(newer.hits.length, 1)
  assert.equal(log.length, 2)
  const filtered = await index.query(status(), { ...q, q: 'pga_' + 'A'.repeat(43) }, base + 86400100)
  assert.equal(filtered.state, 'filtered')
  assert.equal(log.length, 2)
})
test('late vector writes lose to note changes and policy revocation. Invalid dimensions cannot be committed.', async () => {
  const { db, apply, status, note } = setup()
  const n = note('Reservation', 'First draft')
  apply(0)
  for (const change of [
    () => note('Copy', 'Second draft', { id: n.id, expected: 1 }),
    () => apply(1, { enabled: false }),
  ]) {
    let resolve!: () => void
    const gate = new Promise<void>((ok) => {
      resolve = ok
    })
    const delayed = new SemanticIndex(db, {
      run: async (_, x) => {
        await gate
        return vectors(x.text)
      },
    })
    const pending = delayed.update(
      base + 70000 * status().version + 1000 + status().usage.documents * 70000,
    )
    change()
    resolve()
    await pending
    assert.equal(status().indexed, 0)
  }
  apply(2)
  const invalid = new SemanticIndex(db, { run: async () => ({ data: [[1, 2, 3]] }) })
  assert.equal((await invalid.update(base + 300000))?.ok, false)
  assert.equal(status().indexed, 0)
})
test('a pre-index workspace catches up in bounded windows and does not override newer versions', () => {
  const db = new LocalDB(),
    owner = person()
  for (const sql of tables) db.query(sql)
  db.query("INSERT INTO meta(id,value) VALUES('org',?)", owner.org)
  db.query(
    "INSERT INTO projects(id,name,goal,status,max_active,budget,created,updated,author) VALUES('prj_old','Migration','Goal','active',8,0,?,?,?)",
    base,
    base,
    owner.actor,
  )
  for (let i = 1; i <= 130; i++)
    db.query(
      "INSERT INTO notes VALUES(?,1,'prj_old',?,'Old','archived label','dg',NULL,?,?)",
      'note_' + i,
      owner.actor,
      owner.actor,
      base,
    )
  const engine = new Engine(db, owner.org)
  const call = (op: string, input: Row) =>
    engine.execute(
      owner,
      { op, input: { ...input, project: 'prj_old' }, key: crypto.randomUUID() },
      base + 1,
    ).data
  assert.equal(call('search.status', {}).backfill, true)
  assert.ok(db.query('SELECT count(*) n FROM search_docs')[0]!.n <= 32)
  call('note.save', { id: 'note_106', expected: 1, title: 'Replacement', body: 'Important' })
  for (let i = 0; i < 6; i++) engine.maintain(base + 100)
  assert.equal(call('search.status', {}).backfill, false)
  assert.equal(call('search.status', {}).notes, 130)
  assert.equal(call('search', { q: 'replacement' }).items[0].id, 'note_106')
  assert.equal(call('search', { q: 'old', limit: 3 }).items.length, 3)
})

test('an older exact title wins over a broad window of recent mentions and stays scoped', () => {
  const { send, owner, worker, note, project } = setup()
  const original = note('Warehouse recovery', 'Keep the inventory manifest paired with the audit.')
  const sibling = send(owner, 'project.create', { name: 'Print', goal: 'A different scope' }).id
  note('Warehouse recovery', 'Private investigation', { project: sibling })
  for (let i = 0; i < 4; i++)
    send(owner, 'work.plan', {
      project,
      tasks: Array.from({ length: 100 }, (_, j) => ({
        title: 'Run ' + (100 * i + j),
        acceptance: 'Check warehouse recovery',
      })),
    })
  const find = (q: string, kind = 'all') => send(worker, 'search', { q, kind, project, limit: 3 })
  assert.equal(find('warehouse recovery').items[0].id, original.id)
  assert.equal(find('warehouse recovery').broad, true)
  assert.equal(
    find('warehouse recovery', 'task').items.every((x: Row) => x.kind === 'task'),
    true,
  )
  assert.equal(find('warehouse recovery', 'note').items.length, 1)
  assert.equal(find('warehouse recovery', 'note').more, false)
  assert.equal(find('warehouse rec').items.length, 3)
})
test('the processing window keeps the latest 8192 projections even as revisions arrive, independent of charges', async () => {
  const { db, project, apply, owner, index, note, status } = setup()
  db.transaction(() => {
    for (let i = 1; i <= 8195; i++)
      db.query(
        'INSERT INTO notes VALUES(?,1,?,?,?,?,?,NULL,?,?)',
        'note_' + i,
        project,
        owner.actor,
        'Receipt batch ' + i,
        'Authorize one shipment.',
        'dg',
        owner.actor,
        base + i,
      )
  })
  apply(0)
  const queue = () =>
    db.query(
      'SELECT size,(SELECT COUNT(*) FROM semantic_vectors) AS stored FROM semantic_projects WHERE project=?',
      project,
    )[0]!
  const first = () =>
    db.query('SELECT ref FROM search_docs JOIN semantic_vectors ON doc=id ORDER BY id ASC LIMIT 1')[0]!.ref
  assert.equal(queue().size, 8192)
  assert.equal(first(), 'note_4')
  await index.update(base + 1000)
  assert.equal(status().indexed, 16)
  note('Receipt check', 'Revised', { id: 'note_8195', expected: 1 })
  assert.equal(first(), 'note_4')
  assert.equal(status().indexed, 15)
  note('New one', 'Include me.')
  assert.equal(first(), 'note_5')
  assert.deepEqual({ ...queue() }, { size: 8192, stored: 8192 })
  apply(1, { max: 16 })
  await index.update(base + 5000)
  assert.equal(status().usage.documents, 16)
  assert.equal(status().indexed, 15)
  apply(2, { enabled: false })
  assert.deepEqual({ ...queue() }, { size: 0, stored: 0 })
})
