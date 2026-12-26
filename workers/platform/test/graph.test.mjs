import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  snapshot,
  driverFor,
  initialize,
  publish,
  constraints,
  verifyProjection,
} from '../scripts/graph.mjs'
import { http, runtime } from './runtime.mjs'
test('projection restarts a changing page and rejects unencrypted remote databases', async () => {
  const project = 'prj_' + 'c'.repeat(32)
  const empty = { project, edges: [], items: [], inputs: [], proofs: [] }
  let reads = 0
  const snap = await snapshot(async (_, i) => {
    reads++
    assert.equal(i.projection, true)
    const row = { id: 'tsk_' + '1'.repeat(32), state: 'queued', version: 1, unmet: 0, priority: 1 }
    return {
      cursor: reads === 1 ? 1 : 2,
      ...empty,
      items: i.after ? [] : [row],
      next: i.after ? null : row.id,
    }
  }, project)
  assert.equal(reads, 4)
  assert.equal(snap.cursor, 2)
  assert.throws(() => driverFor({ NEO4J_URI: 'bolt://graph.example.com' }), /encrypted/)
})
test(
  'Neo4j · project-only projection, stable replay and downstream impact after source change',
  { skip: process.env.NEO4J_TEST !== '1' },
  async () => {
    const m = await runtime()
    const { send, grant } = http(m)
    const driver = driverFor()
    const session = driver.session()
    try {
      await initialize(session)
      const project = (await send('project.create', { name: 'Apollo', goal: 'Deliver a checked product.' }))
        .id
      const note = (
        await send('note.save', {
          project,
          expected: 0,
          title: 'Secret title',
          body: 'No text crosses the boundary',
        })
      ).id
      const task = { title: 'Secret title', acceptance: 'Evidence matches' }
      const tasks = [
        { ...task, ref: 'first', notes: [note] },
        { ...task, ref: 'second', requires: ['first'] },
        { ...task, ref: 'third', requires: ['second'] },
      ]
      const [a, b, c] = (await send('work.plan', { project, tasks })).tasks
      await send('work.plan', { project, tasks: Array.from({ length: 100 }, () => task) })
      const { secret } = await grant(project)
      const read = (op, input) => send(op, input, secret)
      const {
        leases: [l],
      } = await read('work.claim', { project, task: a.id })
      const proof = await read('work.step', {
        task: a.id,
        session: l.session,
        action: 'submit',
        progress: 'Ready',
        artifact: { output: 'No text crosses the boundary' },
      })
      await send(
        'work.review',
        { task: a.id, expected: proof.version, run: proof.run, decision: 'accept', reason: 'Reviewed' },
        'demo.reviewer',
      )
      const initial = await snapshot(read, project)
      assert.equal(initial.jobs.length, 103)
      assert.equal(initial.proofs.length, 1)
      assert.ok(!/Secret title|No text|Reviewed|demo\.owner/.test(JSON.stringify(initial)))
      assert.equal((await publish(session, initial)).changed, true)
      assert.equal((await publish(session, initial)).changed, false)
      const verified = await verifyProjection(session, read, project, { task: c.id })
      assert.equal(verified.verified, true)
      assert.equal(verified.digest, initial.digest)
      assert.equal(verified.analysis.unfinishedDepth, 2)
      assert.deepEqual(verified.analysis.chain, [b.id, c.id])
      assert.deepEqual(verified.analysis.frontier, [{ id: b.id, state: 'queued', dependents: 1 }])
      assert.equal(constraints(initial, a.id).unfinishedDepth, 0)
      assert.equal(constraints(initial, c.id, 1).partial, true)
      assert.throws(() => constraints(initial, 'tsk_' + 'f'.repeat(32)), /authorized task/)
      // A metadata-only edit with a still valid head cannot pass readback.
      const key = initial.scope + '/' + a.id
      const original = initial.jobs.find((job) => job.id === a.id)
      await session.run('MATCH (w:PoggleWork {key:$key}) SET w.priority=$wrong', {
        key,
        wrong: original.priority + 1,
      })
      await assert.rejects(verifyProjection(session, read, project), /facts differ/)
      await assert.rejects(publish(session, initial), /facts differ/)
      await session.run('MATCH (w:PoggleWork {key:$key}) SET w.priority=$fixed', {
        key,
        fixed: original.priority,
      })
      await session.run('MATCH (w:PoggleWork {key:$key})-[r:RESULT]->(e:PoggleEvidence) SET r.head=-1', {
        key,
      })
      await assert.rejects(verifyProjection(session, read, project), /count mismatch/)
      await session.run(
        'MATCH (p:PoggleProject {key:$scope})-[:CONTAINS]->(w:PoggleWork {key:$key})-[r:RESULT]->(e:PoggleEvidence) SET r.head=p.head',
        { key, scope: initial.scope },
      )
      assert.equal((await verifyProjection(session, read, project)).proofs, 1)
      const impacts = await session.run(
        'MATCH (n:PoggleWork {key:$key})<-[:REQUIRES*1..25]-(other:PoggleWork) RETURN DISTINCT other.id AS id',
        { key: initial.scope + '/' + a.id },
      )
      assert.deepEqual(impacts.records.map((r) => r.get('id')).sort(), [b.id, c.id].sort())
      await send('note.save', {
        project,
        id: note,
        title: 'Updated source',
        body: 'New revision',
        expected: 1,
      })
      const updated = await snapshot(read, project)
      assert.equal(updated.proofs.length, 0)
      await assert.rejects(verifyProjection(session, read, project), /behind/)
      assert.equal((await publish(session, updated)).changed, true)
      await assert.rejects(() => publish(session, initial), /newer graph/)
      const reopened = await verifyProjection(session, read, project, { task: c.id })
      assert.equal(reopened.proofs, 0)
      assert.deepEqual(reopened.analysis.chain, [a.id, b.id, c.id])
      assert.equal(reopened.analysis.unfinishedDepth, 3)
      await assert.rejects(
        verifyProjection(
          session,
          async (op, input) => {
            if (input.limit === 1) await send('work.plan', { project, tasks: [task] })
            return read(op, input)
          },
          project,
        ),
        /snapshot_changed/,
      )
      const proofLinks = await session.run(
        `MATCH (p:PoggleProject {key:$scope})-[:CONTAINS]->(t:PoggleWork)-[r:RESULT]->(:PoggleEvidence)
   RETURN sum(CASE WHEN r.head=p.head THEN 1 ELSE 0 END) AS current,count(*) AS history`,
        { scope: updated.scope },
      )
      assert.equal(proofLinks.records[0].get('current').toNumber(), 0)
      assert.equal(proofLinks.records[0].get('history').toNumber(), 1)
    } finally {
      await session.close()
      await driver.close()
      await m.dispose()
    }
  },
)
