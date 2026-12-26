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

function seal(scope, cursor, jobs, links, notes, proofs) {
  for (const rows of [jobs, links, notes, proofs])
    rows.sort((a, b) => {
      const u = JSON.stringify(a),
        v = JSON.stringify(b)
      return u < v ? -1 : u > v ? 1 : 0
    })
  const data = { scope, cursor, jobs, links, notes, proofs }
  return { ...data, digest: hash(JSON.stringify(data)) }
}
export async function snapshot(read, project, retries = 3) {
  assert(Number.isSafeInteger(retries) && retries > 0 && retries <= 5, 'Choose one to five attempts.')
  assert(id(project, 'prj'), 'Choose a Poggle project id.')
  for (let attempt = 0; attempt < retries; attempt++) {
    const jobs = [],
      seen = new Set(),
      links = [],
      notes = [],
      proofs = []
    let cursor, after
    try {
      do {
        const page = await read('graph', {
          project,
          limit: 100,
          projection: true,
          ...(after ? { after } : {}),
          ...(cursor === undefined ? {} : { at: cursor }),
        })
        if (cursor !== undefined && cursor !== page.cursor)
          throw Object.assign(new Error('Snapshot changed'), { code: 'snapshot_changed' })
        assert(page.project === project && Number.isSafeInteger(page.cursor), 'Incorrect graph partition.')
        cursor = page.cursor
        for (const t of page.items) {
          assert(
            id(t.id, 'tsk') &&
              !seen.has(t.id) &&
              allowedStates.includes(t.state) &&
              Number.isSafeInteger(t.version) &&
              Number.isSafeInteger(t.unmet) &&
              Number.isSafeInteger(t.priority),
            'Invalid work node.',
          )
          seen.add(t.id)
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
        assert(
          page.next === null ||
            (id(page.next, 'tsk') && page.next !== after && page.next === page.items.at(-1)?.id),
          'Graph cursor did not advance.',
        )
        after = page.next
      } while (after !== null)
      const all = seen
      assert(
        all.size === jobs.length &&
          links.every((e) => all.has(e.id) && all.has(e.requires)) &&
          notes.every((n) => all.has(n.id)) &&
          proofs.every((p) => all.has(p.task)),
        'Incomplete graph.',
      )
      return seal(hash('poggle/project/' + project), cursor, jobs, links, notes, proofs)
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
      await auditHead(tx, g)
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
    await auditHead(tx, g)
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
export function api(token, org) {
  assert(token, 'Supply a read-only project token in POGGLE_TOKEN.')
  return async (op, input) => {
    const res = await fetch('https://poggle.admetos.si/api/v1/command', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        ...(org ? { 'x-poggle-workspace': org } : {}),
        'x-poggle-project': input.project,
      },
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
    const read = api(process.env.POGGLE_TOKEN, process.env.POGGLE_ORG)
    const project = process.env.POGGLE_PROJECT
    const argv = process.argv.slice(2)
    const apply = argv.includes('--apply')
    const verify = argv[0] === '--verify'
    const analyze = argv[0] === '--analyze'
    assert(
      !argv.length ||
        (apply && argv.every((k) => ['--init', '--apply'].includes(k))) ||
        (verify && argv.length === 1) ||
        (analyze && argv.length === 2 && id(argv[1], 'tsk')),
      'Choose preview, --apply [--init], --verify or --analyze TASK_ID.',
    )
    const graph = verify || analyze ? null : await snapshot(read, project)
    if (!apply && graph)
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
        if (apply && argv.includes('--init')) await initialize(s)
        if (graph) {
          const result = await publish(s, graph)
          const confirm = await read('graph', { project, projection: true, at: graph.cursor, limit: 1 })
          assert(
            confirm.project === project && confirm.cursor === graph.cursor,
            'The source changed during publication.',
          )
          console.log(JSON.stringify({ ...result, verified: true, digest: graph.digest }))
        } else
          console.log(
            JSON.stringify(
              await verifyProjection(s, read, project, { task: analyze ? argv[1] : undefined }),
            ),
          )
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

// A matching project pointer alone says nothing about missing facts, duplicate
// links or changes to a published projection. Read back every active fact with
// a limit derived from the source and compare the canonical data.
async function auditHead(tx, g) {
  const params = { scope: g.scope, head: neo4j.int(g.cursor) }
  async function pointer() {
    const r = await tx.run(
      'MATCH (p:PoggleProject {key:$scope}) RETURN p.head AS head,p.digest AS digest LIMIT 2',
      params,
    )
    const p = r.records[0]
    assert(
      r.records.length === 1 &&
        neo4j.isInt(p.get('head')) &&
        p.get('head').equals(params.head) &&
        p.get('digest') === g.digest,
      'The projection is absent or behind the authorized snapshot.',
    )
  }
  await pointer()
  async function facts(source, match, guard, properties, pack) {
    const query = `MATCH (p:PoggleProject {key:$scope})-[:CONTAINS]->(w:PoggleWork)${match}
     WHERE p.head=$head AND w.head=$head ${match ? ' AND r.head=$head' : ''}
     RETURN CASE WHEN w.key=$scope+'/'+w.id ${guard} THEN [w.id,${properties}] ELSE null END AS row LIMIT $limit`
    const result = await tx.run(query, { ...params, limit: neo4j.int(source.length + 1) })
    assert(result.records.length === source.length, 'Projection fact count mismatch.')
    return result.records.map((r) => {
      const row = r.get('row')
      assert(Array.isArray(row), 'Projection scope mismatch.')
      return pack(...row.map((x) => (neo4j.isInt(x) ? x.toNumber() : x)))
    })
  }
  const jobs = await facts(
    g.jobs,
    '',
    '',
    'w.state,w.version,w.unmet,w.priority',
    (id, state, version, unmet, priority) => ({ id, state, version, unmet, priority }),
  )
  const links = await facts(
    g.links,
    '-[r:REQUIRES]->(d:PoggleWork)',
    " AND d.key=$scope+'/'+d.id AND d.head=$head",
    'd.id',
    (id, requires) => ({ id, requires }),
  )
  const notes = await facts(
    g.notes,
    '-[r:USES]->(d:PoggleInput)',
    " AND d.key=$scope+'/'+d.id",
    'd.id,d.version',
    (id, note, version) => ({ id, note, version }),
  )
  const proofs = await facts(
    g.proofs,
    '-[r:RESULT]->(d:PoggleEvidence)',
    " AND d.key=$scope+'/'+d.id",
    'd.id,d.grade,d.suiteVersion',
    (task, id, grade, suiteVersion) => ({ task, id, grade, suiteVersion }),
  )
  await pointer()
  const actual = seal(g.scope, g.cursor, jobs, links, notes, proofs)
  assert(actual.digest === g.digest, 'Projection facts differ from Poggle.')
  return actual
}

// Longest unfinished dependency chain with unit weights. This is a structural
// lower bound, without assumptions about throughput, lease eligibility or cost.
export function constraints(g, task, limit = 12) {
  assert(
    id(task, 'tsk') && Number.isInteger(limit) && limit >= 1 && limit <= 100,
    'Select one task and a bounded output size.',
  )
  const jobs = new Map(g.jobs.map((j) => [j.id, j]))
  assert(jobs.has(task), 'Choose an authorized task.')
  const parents = new Map()
  for (const { id, requires } of g.links) {
    if (!parents.has(id)) parents.set(id, [])
    parents.get(id).push(requires)
  }
  const relevant = new Set([task]),
    pending = new Map(),
    followers = new Map()
  for (const job of relevant) {
    const inputs = parents.get(job) ?? []
    pending.set(job, inputs.length)
    for (const key of inputs) {
      relevant.add(key)
      if (!followers.has(key)) followers.set(key, [])
      followers.get(key).push(job)
    }
  }
  const order = [...relevant].filter((key) => pending.get(key) === 0)
  const bounds = new Map(),
    previous = new Map()
  const state = {},
    frontier = []
  for (let i = 0; i < order.length; i++) {
    const key = order[i],
      current = jobs.get(key)
    state[current.state] = (state[current.state] ?? 0) + 1
    let max = 0
    for (const parent of parents.get(key) ?? []) {
      const depth = bounds.get(parent)
      if (depth > max || (depth === max && depth > 0 && previous.get(key) > parent)) {
        max = depth
        previous.set(key, parent)
      }
    }
    const done = current.state === 'accepted'
    assert(!done || max === 0, 'An accepted task has unfinished dependencies.')
    if (!max && !done)
      frontier.push({ id: key, state: current.state, dependents: followers.get(key)?.length ?? 0 })
    bounds.set(key, max + Number(!done))
    for (const next of followers.get(key) ?? []) {
      pending.set(next, pending.get(next) - 1)
      if (!pending.get(next)) order.push(next)
    }
  }
  assert(order.length === relevant.size, 'A dependency cycle prevents analysis.')
  const chain = []
  for (let key = task; key && bounds.get(key); key = previous.get(key)) chain.push(key)
  chain.reverse()
  frontier.sort((a, b) => b.dependents - a.dependents || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1))
  return {
    task,
    includingTarget: relevant.size,
    state,
    unfinishedDepth: bounds.get(task),
    chain: chain.slice(0, limit),
    frontierCount: frontier.length,
    frontier: frontier.slice(0, limit),
    partial: chain.length > limit || frontier.length > limit,
  }
}

// Verify this projection against the project grant. A graph operator cannot
// make a stale or cross-project snapshot authoritative for the caller.
export async function verifyProjection(session, read, project, { task, limit } = {}) {
  const g = await snapshot(read, project)
  const actual = await session.executeRead((tx) => auditHead(tx, g))
  const analysis = task ? constraints(actual, task, limit) : undefined
  const confirm = await read('graph', { project, projection: true, limit: 1, at: g.cursor })
  assert(
    confirm.project === project && confirm.cursor === g.cursor,
    'The source changed during projection review.',
  )
  return {
    verified: true,
    cursor: g.cursor,
    digest: g.digest,
    jobs: g.jobs.length,
    links: g.links.length,
    inputs: g.notes.length,
    proofs: g.proofs.length,
    ...(analysis ? { analysis } : {}),
  }
}
