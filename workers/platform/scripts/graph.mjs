// A strictly one-way, opt-in projection of one authorized work graph. No
// key material, note contents, task text, identities or model outputs leave
// the caller. Only Poggle decides which dependencies are actually ready.
import neo4j from 'neo4j-driver'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
const hash = (text) => createHash('sha256').update(text).digest('hex')
const assert = (ok, msg) => {
  if (!ok) throw new Error(msg)
}
const allowedStates = ['queued', 'active', 'review', 'accepted', 'blocked', 'cancelled']
const id = (value, prefix) =>
  typeof value === 'string' && new RegExp('^' + prefix + '_[0-9a-f]{32}$').test(value)

export async function snapshot(read, project, retries = 3) {
  assert(id(project, 'prj'), 'Choose a Poggle project id.')
  for (let attempt = 0; attempt < retries; attempt++) {
    const jobs = [],
      links = [],
      notes = [],
      proofs = []
    let cursor,
      offset = 0
    try {
      do {
        const page = await read('graph', {
          project,
          limit: 100,
          offset,
          ...(cursor === undefined ? {} : { at: cursor }),
        })
        if (cursor !== undefined && cursor !== page.cursor)
          throw Object.assign(new Error('Snapshot changed'), { code: 'snapshot_changed' })
        assert(page.project === project && Number.isSafeInteger(page.cursor), 'Incorrect graph partition.')
        cursor = page.cursor
        for (const t of page.items) {
          assert(
            id(t.id, 'tsk') && allowedStates.includes(t.state) && Number.isSafeInteger(t.version),
            'Invalid work node.',
          )
          jobs.push({ id: t.id, state: t.state, version: t.version, unmet: t.unmet, priority: t.priority })
        }
        for (const e of page.edges) links.push({ id: e.task, requires: e.requires })
        for (const input of page.inputs) {
          assert(id(input.note, 'note') && Number.isSafeInteger(input.version), 'Invalid shared note.')
          notes.push({ id: input.task, note: input.note, version: input.version })
        }
        for (const p of page.proofs) {
          assert(id(p.id, 'run') && ['pass', 'hold', 'fail'].includes(p.verdict), 'Invalid verification.')
          proofs.push({ task: p.task, id: p.id, grade: p.verdict, suiteVersion: p.suite_version })
        }
        assert(page.next === null || page.next > offset, 'Graph cursor did not advance.')
        offset = page.next
      } while (offset !== null)
      const all = new Set(jobs.map((j) => j.id))
      assert(
        all.size === jobs.length &&
          links.every((e) => all.has(e.id) && all.has(e.requires)) &&
          notes.every((n) => all.has(n.id)) &&
          proofs.every((p) => all.has(p.task)),
        'Incomplete graph.',
      )
      for (const rows of [jobs, links, notes, proofs])
        rows.sort((a, b) => {
          const u = JSON.stringify(a),
            v = JSON.stringify(b)
          return u < v ? -1 : u > v ? 1 : 0
        })
      const scope = hash('poggle/project/' + project)
      const data = { scope, cursor, jobs, links, notes, proofs }
      return { ...data, digest: hash(JSON.stringify(data)) }
    } catch (e) {
      if (e.code !== 'snapshot_changed' || attempt === retries - 1) throw e
    }
  }
  throw new Error('Graph is changing. Retry with a fresh snapshot.')
}
export function driverFor(env = process.env) {
  const uri = new URL(env.NEO4J_URI)
  const local = env.NEO4J_TEST === '1' && uri.protocol === 'bolt:' && uri.hostname === '127.0.0.1'
  assert(
    (local || uri.protocol === 'neo4j+s:' || uri.protocol === 'bolt+s:') && !uri.username && !uri.password,
    'Use an encrypted Neo4j endpoint without embedded credentials.',
  )
  assert(env.NEO4J_USERNAME && env.NEO4J_PASSWORD, 'Supply credentials through the environment.')
  return neo4j.driver(uri.href, neo4j.auth.basic(env.NEO4J_USERNAME, env.NEO4J_PASSWORD), {
    maxConnectionPoolSize: 4,
    connectionTimeout: 8000,
    maxTransactionRetryTime: 15000,
  })
}
export async function initialize(session) {
  for (const [label, name] of [
    ['PoggleProject', 'project'],
    ['PoggleWork', 'work'],
    ['PoggleInput', 'input'],
    ['PoggleEvidence', 'evidence'],
  ]) {
    await session.run(
      'CREATE CONSTRAINT poggle_' +
        name +
        '_key IF NOT EXISTS FOR (n:' +
        label +
        ') REQUIRE n.key IS UNIQUE',
    )
  }
}
async function chunks(tx, input, rows, query) {
  for (let i = 0; i < rows.length; i += 400) {
    const result = await tx.run('UNWIND $rows AS row ' + query + ' RETURN count(*) AS written', {
      ...input,
      rows: rows.slice(i, i + 400),
    })
    assert(
      result.records[0].get('written').toNumber() === Math.min(400, rows.length - i),
      'Projection has a missing node or duplicate relationship.',
    )
  }
}
export async function publish(session, g) {
  const params = { scope: g.scope, head: neo4j.int(g.cursor), digest: g.digest }
  return session.executeWrite(async (tx) => {
    const result = await tx.run(
      `MERGE (p:PoggleProject {key:$scope}) SET p.syncLock=$digest RETURN p.head AS head,p.digest AS digest`,
      params,
    )
    const current = result.records[0],
      head = current.get('head')?.toNumber() ?? -1
    assert(head <= g.cursor, 'A newer graph has already been published.')
    if (head === g.cursor) {
      assert(current.get('digest') === g.digest, 'A different graph exists at this cursor.')
      return { changed: false, cursor: g.cursor }
    }
    await chunks(
      tx,
      params,
      g.jobs,
      `MATCH (p:PoggleProject {key:$scope})
   MERGE (w:PoggleWork {key:$scope+'/'+row.id})
   SET w.id=row.id, w.state=row.state,w.version=row.version,w.unmet=row.unmet,w.priority=row.priority,w.head=$head
   MERGE (p)-[:CONTAINS]->(w)`,
    )
    await chunks(
      tx,
      params,
      g.links,
      `MATCH (t:PoggleWork {key:$scope+'/'+row.id}),(d:PoggleWork {key:$scope+'/'+row.requires})
   MERGE (t)-[r:REQUIRES]->(d) SET r.head=$head`,
    )
    await chunks(
      tx,
      params,
      g.notes,
      `MATCH (t:PoggleWork {key:$scope+'/'+row.id})
   MERGE (n:PoggleInput {key:$scope+'/'+row.note}) SET n.id=row.note,n.version=row.version
   MERGE (t)-[r:USES]->(n) SET r.head=$head`,
    )
    await chunks(
      tx,
      params,
      g.proofs,
      `MATCH (t:PoggleWork {key:$scope+'/'+row.task})
   MERGE (v:PoggleEvidence {key:$scope+'/'+row.id}) SET v.id=row.id,v.grade=row.grade,v.suiteVersion=row.suiteVersion
   MERGE (t)-[r:RESULT]->(v) SET r.head=$head`,
    )
    await tx.run(
      'MATCH (p:PoggleProject {key:$scope}) SET p.head=$head,p.digest=$digest,p.observed=datetime() RETURN p.head',
      params,
    )
    return {
      changed: true,
      cursor: g.cursor,
      jobs: g.jobs.length,
      links: g.links.length,
      notes: g.notes.length,
      proofs: g.proofs.length,
    }
  })
}
export function api(token) {
  assert(token, 'Supply a read-only project token in POGGLE_TOKEN.')
  return async (op, input) => {
    const res = await fetch('https://poggle.admetos.si/api/v1/command', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ op, input }),
    })
    const reply = await res.json()
    if (!res.ok)
      throw Object.assign(new Error('Poggle returned HTTP ' + res.status), { code: reply.error?.code })
    return reply.data
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const graph = await snapshot(api(process.env.POGGLE_TOKEN), process.env.POGGLE_PROJECT)
    if (!process.argv.includes('--apply'))
      console.log(
        JSON.stringify({
          preview: true,
          jobs: graph.jobs.length,
          links: graph.links.length,
          inputs: graph.notes.length,
          proofs: graph.proofs.length,
        }),
      )
    else {
      const driver = driverFor()
      const s = driver.session({ database: process.env.NEO4J_DATABASE || 'neo4j' })
      try {
        if (process.argv.includes('--init')) await initialize(s)
        console.log(JSON.stringify(await publish(s, graph)))
      } finally {
        await s.close()
        await driver.close()
      }
    }
  } catch (error) {
    console.error(
      'Projection failed. Check the source grant, graph head and target connection.',
      error?.code ?? '',
    )
    process.exitCode = 1
  }
}
