import { test } from 'node:test'
import assert from 'node:assert/strict'
import { snapshot, driverFor, initialize, publish } from '../scripts/graph.mjs'
import { http, runtime } from './runtime.mjs'
test('projection restarts a changing page and rejects unencrypted remote databases', async () => {
  const project = 'prj_' + 'c'.repeat(32)
  const empty = { project, edges: [], items: [], inputs: [], proofs: [] }
  let reads = 0
  const snap = await snapshot(async (_, i) => {
    reads++
    return { cursor: reads === 1 ? 1 : 2, ...empty, next: i.offset ? null : 100 }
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
      assert.equal((await publish(session, updated)).changed, true)
      await assert.rejects(() => publish(session, initial), /newer graph/)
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
