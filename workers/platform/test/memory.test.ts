import test from 'node:test'
import assert from 'node:assert/strict'
import { base, agent, fixture } from './database'
import { Problem, type Row } from '../src/model'

const code = (code: string) => (v: unknown) => v instanceof Problem && v.code === code
function start(mode = 'decisions') {
  const f = fixture()
  f.task()
  const [{ session, task }] = f.leases()
  const rules = (mode: string, expected: number, days = 7) =>
    f.send(f.owner, 'memory.rules', { project: f.project, mode, expected, days })
  if (mode !== 'off') rules(mode, 0)
  const append = (entries: Row[], extra: Row = {}, key?: string) =>
    f.send(
      f.worker,
      'session.record',
      { session, expected: 0, share: true, policy: 1, entries, ...extra },
      key,
    )
  const read = (extra: Row = {}) => f.send(f.worker, 'transcript', { session, ...extra })
  const find = (path: string, extra: Row = {}) =>
    f.send(f.worker, 'file.notes', { project: f.project, path, ...extra })
  return { ...f, assignment: task, session, append, read, rules, find }
}
const choice = { kind: 'decision', text: 'Keep the receipt', files: ['src/storage'] }
test('history is opt-in, versioned, constrained to an active lease and one authorized project', () => {
  const { send, project, append, read, rules, session, worker, owner, reviewer, assignment } = start('off')
  const settings = send(worker, 'memory.policy', { project })
  assert.equal(settings.mode, 'off')
  assert.equal(settings.manage, false)
  assert.equal(read().can.append, false)
  assert.throws(() => append([choice]), code('history_disabled'))
  assert.throws(
    () => send(reviewer, 'memory.rules', { project, expected: 0, mode: 'decisions', days: 1 }),
    code('forbidden'),
  )
  rules('decisions', 0)
  const input = { session, expected: 0, policy: 1, share: true, entries: [choice] }
  assert.throws(() => send(agent('other', project), 'session.record', input), code('not_owner'))
  const other = agent('outside', 'prj_other')
  for (const op of ['memory.policy', 'file.notes', 'transcript']) {
    const args =
      op === 'transcript' ? { session } : op === 'file.notes' ? { project, path: 'src' } : { project }
    assert.throws(() => send(other, op, args), code('not_found'))
  }
  assert.throws(() => append([choice], { share: false }), code('invalid_input'))
  assert.throws(() => append([{ kind: 'system', text: 'hidden' }]), code('invalid_input'))
  assert.throws(() => append([{ kind: 'tool_result', text: 'raw' }]), code('invalid_input'))
  assert.throws(
    () => append([choice, { kind: 'assistant_excerpt', text: 'Selected' }]),
    code('excerpt_disabled'),
  )
  assert.equal(read().count, 0)
  rules('excerpts', 1)
  assert.throws(() => append([choice]), code('history_changed'))
  const items = [choice, { kind: 'user_excerpt', text: 'Selected.' }]
  const result = append(items, { policy: 2 }, 'remember.1')
  assert.equal(result.cursor, 2)
  assert.deepEqual(append(items, { policy: 2 }, 'remember.1'), result)
  assert.throws(() => append(items, { policy: 2 }), code('conflict'))
  assert.equal(read().count, 2)
  send(worker, 'work.step', {
    task: assignment,
    session,
    action: 'handoff',
    progress: 'Shared context',
    next: 'Verify inputs',
  })
  assert.throws(() => append([choice], { policy: 2, expected: 2 }), code('lease_lost'))
  assert.equal(send(owner, 'transcript', { session }).can.erase, true)
  assert.equal(read().can.append, false)
})
test('time-ordered windows resume forward and backward with token bounds and stable offsets', () => {
  const { append, read } = start()
  const entries = Array.from({ length: 15 }, (_, i) => ({ kind: 'summary', text: 'entry ' + i }))
  append(entries)
  const seq = (args: Row) => read(args).items.map((i: Row) => i.seq)
  assert.deepEqual(seq({ limit: 3 }), [13, 14, 15])
  assert.deepEqual(seq({ limit: 3, before: 13 }), [10, 11, 12])
  assert.deepEqual(seq({ after: 0, limit: 3 }), [1, 2, 3])
  assert.deepEqual(seq({ after: 3, limit: 3 }), [4, 5, 6])
  assert.deepEqual(seq({ around: 9, limit: 5 }), [7, 8, 9, 10, 11])
  assert.deepEqual(seq({ around: 1, limit: 3 }), [1, 2, 3])
  assert.deepEqual(seq({ after: 15 }), [])
  assert.throws(() => read({ before: 3, after: 5 }), code('invalid_window'))
  assert.throws(() => read({ around: 18 }), code('entry_unavailable'))
  append([{ kind: 'decision', text: 'long '.repeat(240) }], { expected: 15 })
  const small = read({ budget: 120 })
  assert.ok(small.nextEntryTokens > 120)
  assert.equal(small.items.length, 0)
  const large = read({ budget: small.nextEntryTokens })
  assert.equal(large.items.length, 1)
  assert.equal(large.estimatedTokens, small.nextEntryTokens)
  assert.equal(large.before, 16)
  assert.equal(large.after, null)
  assert.ok(read({ after: 1, budget: 250 }).estimatedTokens <= 250)
})
test('file recall handles directories, exact boundaries, duplicate summaries, salience and exclusions', () => {
  const { append, find, session } = start()
  for (const path of [
    '/home/x/db',
    './src/../other',
    '~',
    'C:\\home\\src',
    '//server',
    'a//b',
    'lib/./file',
    '/',
    'a:drive',
    '..',
  ])
    assert.throws(() => append([{ ...choice, files: [path] }]), code('invalid_input'))
  append([
    choice,
    { ...choice, files: ['.\\src\\storage\\db.ts'] },
    { kind: 'question', text: 'Is it ordered?', files: ['src/storage'] },
    { kind: 'note', text: 'Hidden', files: ['src/storage'], importance: 2 },
    { kind: 'note', text: 'Use a fixture.', files: ['src/storage/db.ts', 'src/storage/db.ts'] },
    { kind: 'blocker', text: 'Unrelated', files: ['src/storage_bak/db.ts'] },
  ])
  const expected = ['Use a fixture.', 'Is it ordered?', 'Keep the receipt']
  assert.deepEqual(
    find('src/storage/db.ts').items.map((n: Row) => n.text),
    expected,
  )
  assert.deepEqual(
    find('src/storage/').items.map((n: Row) => n.text),
    expected,
  )
  assert.deepEqual(
    find('src/storage/other.ts').items.map((n: Row) => n.text),
    expected.slice(1),
  )
  assert.equal(find('src/storage/db.ts', { excludeSession: session }).items.length, 0)
  assert.equal(find('src/storage/db.ts', { limit: 1 }).items[0].seq, 5)
  assert.equal(find('src/store').items.length, 0)
})
test('credentials and home paths are scrubbed, log text never enters receipts or event detail, erasure is terminal', () => {
  const { db, send, worker, reviewer, owner, session, append, read, find } = start()
  const sensitive = 'pga_' + 'T'.repeat(43)
  const entries = [
    { ...choice, text: 'Reconcile excess. ' + sensitive + ' password=private /home/example/app' },
  ]
  const response = append(entries, {}, 'erase-key-1')
  assert.equal(response.scrubbed, 1)
  assert.ok(!JSON.stringify(read().items).includes(sensitive))
  assert.doesNotMatch(read().items[0].text, /example|private/)
  assert.match(find('src').items[0].text, /Reconcile excess/)
  const erase = { session, expected: 1, confirm: 'erase' }
  assert.throws(() => send(reviewer, 'session.erase', erase), code('forbidden'))
  assert.throws(() => send(owner, 'session.erase', { ...erase, expected: 2 }), code('conflict'))
  send(owner, 'session.erase', erase)
  assert.equal(read().sealed, true)
  assert.equal(read({ around: 1 }).sealed, true)
  assert.equal(read().cursor, 1)
  assert.equal(read().count, 0)
  assert.equal(find('src').items.length, 0)
  assert.deepEqual(append(entries, {}, 'erase-key-1'), response)
  assert.throws(() => append([choice], { expected: 1 }), code('history_sealed'))
  for (const t of ['log_segments', 'log_files']) assert.equal(db.query('SELECT * FROM ' + t).length, 0)
  for (const t of ['requests', 'events', 'meta'])
    assert.doesNotMatch(
      JSON.stringify(db.query('SELECT * FROM ' + t)),
      /Reconcile excess|TTTTT|src\/storage/,
    )
  assert.equal(send(worker, 'receipt', { key: 'erase-key-1' }).result.cursor, 1)
})
test('content expires on reads before the bounded alarm runs and later rules never extend it', () => {
  const { db, engine, append, rules, read, find, tick } = start()
  const first = append([choice])
  assert.ok(first.expires >= base + 7 * 86400000)
  rules('decisions', 1, 30)
  const second = append([{ ...choice, text: 'Another' }], { expected: 1, policy: 2 })
  tick(8 * 86400000)
  assert.equal(read().count, 1)
  assert.equal(find('src').items[0].text, 'Another')
  assert.equal(db.query('SELECT * FROM log_segments').length, 2)
  engine.maintain(base + 8 * 86400000)
  assert.equal(db.query('SELECT * FROM log_files').length, 1)
  assert.equal(engine.nextExpiry(), second.expires)
  engine.maintain(second.expires)
  assert.equal(engine.nextExpiry(), null)
  assert.equal(db.query('SELECT * FROM log_files').length, 0)
})
