import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base, fixture } from './database'
import { reserveVoice } from '../src/voice'
import { Problem } from '../src/model'
const code = (reason: string) => (e: unknown) => e instanceof Problem && e.code === reason

test('dictation keeps usage only, enforces a person rate and removes reservations after one day', () => {
  const { owner, db, send, engine, worker } = fixture()
  owner.surface = 'ui'
  assert.throws(() => reserveVoice(db, owner, 0, crypto.randomUUID(), 1, base), code('voice_disabled'))
  assert.throws(() => send(worker, 'voice.status'), code('human_required'))
  send(owner, 'policy.save', { expected: 0, values: { voiceMinutes: 1 } })
  const request = crypto.randomUUID()
  assert.throws(() => reserveVoice(db, owner, 0, request, 30, base), code('policy_changed'))
  assert.throws(() => reserveVoice(db, owner, 1, request, 31, base), code('invalid_recording'))
  assert.throws(() => reserveVoice(db, worker, 1, request, 1, base), code('human_required'))
  assert.deepEqual(reserveVoice(db, owner, 1, request, 1, base), { seconds: 1, remaining: 59 })
  assert.throws(() => reserveVoice(db, owner, 1, request, 1, base), code('already_sent'))
  for (let i = 1; i < 10; i++) reserveVoice(db, owner, 1, crypto.randomUUID(), 2, base)
  assert.throws(() => reserveVoice(db, owner, 1, crypto.randomUUID(), 2, base), code('voice_rate'))
  assert.equal(send(owner, 'voice.status').remaining, 41)
  assert.deepEqual(
    db.query('PRAGMA table_info(voice_meter)').map((f) => f.name),
    ['actor', 'id', 'day', 'created', 'seconds'],
  )
  assert.equal(db.query("SELECT count(*) n FROM events WHERE kind LIKE 'voice.%'")[0]!.n, 0)
  assert.equal(
    db.query('SELECT count(*) n FROM requests WHERE key=? OR instr(response,?)>0', request, request)[0]!.n,
    0,
  )
  assert.equal(reserveVoice(db, owner, 1, crypto.randomUUID(), 30, base + 60000).remaining, 11)
  assert.throws(
    () => reserveVoice(db, owner, 1, crypto.randomUUID(), 12, base + 60000),
    code('voice_budget'),
  )
  assert.equal(reserveVoice(db, owner, 1, crypto.randomUUID(), 30, base + 86400000).remaining, 30)
  engine.maintain(base + 86460000)
  assert.equal(db.query('SELECT count(*) n FROM voice_meter')[0]!.n, 1)
})
