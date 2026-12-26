import { digestJson } from './attest.ts'

type Data = Record<string, any>
type Gate = {
  project: string
  task: string
  run?: string
  inputDigest?: string
  outputDigest?: string
  requireChecks: boolean
}
type Check = (condition: unknown, code: string) => void

// The traversal locates candidate records. Reconstruct its full upstream
// closure independently from the inputs bound to the signed decisions.
// For a pending assignment the caller must supply its saved input digest.
export async function checkChain(
  scope: Gate,
  graph: Data,
  evidence: (tasks: Data[]) => Promise<PromiseSettledResult<Data>[]>,
  read: (op: string, input: Data) => Promise<Data>,
  guard: Check = (ok, code) => {
    if (!ok) throw new Error(code)
  },
  now = () => Date.now(),
) {
  const { project, task, run, inputDigest, outputDigest, requireChecks } = scope
  guard(
    !!run !== !!inputDigest && (!outputDigest || !!run) && typeof requireChecks === 'boolean',
    'expectation_required',
  )
  guard(
    graph.project === project &&
      graph.direction === 'upstream' &&
      graph.root?.kind === 'task' &&
      graph.root.id === task &&
      graph.items?.[0]?.id === task &&
      Number.isSafeInteger(graph.cursor) &&
      graph.cursor >= 0,
    'graph_mismatch',
  )
  guard(graph.stop === 'complete', 'graph_incomplete')
  const tasks = new Map<string, Data>()
  for (const row of graph.items) {
    guard(!tasks.has(row.id), 'graph_mismatch')
    tasks.set(row.id, row)
  }
  const rows: Data[] = run ? graph.items : graph.items.slice(1)
  if (run) guard(graph.items[0].run === run, 'graph_mismatch')
  guard(
    rows.every((t) => t.state === 'accepted' && !!t.run && !t.unmet),
    'work_unconfirmed',
  )
  const deps = new Map<string, string[]>()
  let edges = 0
  function bind(id: string, inputs: Data) {
    guard(
      inputs && Array.isArray(inputs.prerequisites) && inputs.prerequisites.length <= 24,
      'graph_mismatch',
    )
    const required = new Set<string>()
    for (const p of inputs.prerequisites) {
      const n = tasks.get(p.id)
      guard(
        n &&
          p.id !== id &&
          !required.has(p.id) &&
          p.result === n.run &&
          p.version === n.version &&
          p.state === 'accepted' &&
          n.state === 'accepted',
        'dependency_mismatch',
      )
      required.add(p.id)
      edges++
    }
    deps.set(id, [...required])
  }
  if (inputDigest) {
    const brief = await read('brief', { id: task })
    guard(
      brief.id === task &&
        brief.version === graph.items[0].version &&
        brief.inputs &&
        (await digestJson(brief.inputs)) === inputDigest,
      'input_mismatch',
    )
    bind(task, brief.inputs)
  }
  let checked = 0,
    independent = 0,
    manual = 0,
    reproduced = 0,
    expires = Infinity
  const decisions: string[][] = []
  for (let i = 0; i < rows.length; i += 16) {
    const slice = rows.slice(i, i + 16)
    const replies = await evidence(slice)
    guard(replies.length === slice.length, 'graph_mismatch')
    for (const [j, res] of replies.entries()) {
      if (res.status !== 'fulfilled') throw res.reason
      const t = slice[j],
        { record, claims } = res.value
      guard(
        claims.project === project &&
          claims.task === t.id &&
          claims.run === t.run &&
          claims.accepted &&
          claims.current &&
          claims.grade === t.grade &&
          claims.suite === (t.suite ?? null) &&
          claims.suite_revision === (t.suiteVersion ?? null) &&
          claims.latest_suite_revision === (t.latest ?? null) &&
          !!claims.requirement_digest &&
          !!claims.inputs_digest &&
          record.requirement?.id === t.id &&
          Number.isSafeInteger(claims.exp),
        'evidence_mismatch',
      )
      if (t.id === task && outputDigest) guard(claims.output_digest === outputDigest, 'evidence_mismatch')
      if (record.requirement.review || claims.basis === 'manual_review')
        guard(claims.independent, 'review_missing')
      if (requireChecks || claims.basis !== 'manual_review')
        guard(claims.grade === 'pass' && claims.basis === 'submitted_output', 'verification_missing')
      if (record.requirement.reproduction) guard(claims.reproduced, 'reproduction_missing')
      if (claims.independent) independent++
      if (claims.reproduced) reproduced++
      if (claims.basis === 'manual_review') manual++
      bind(t.id, record.inputs)
      expires = Math.min(expires, claims.exp * 1000)
      decisions.push([
        t.id,
        t.run,
        claims.record_digest,
        claims.decision_digest ?? '',
        claims.reproduction_digest ?? '',
      ])
      checked++
    }
  }
  // Every reachable node appears exactly once. Multiple consumers may share
  // a prerequisite, but none may manufacture a circular justification.
  const incoming = new Map<string, number>()
  for (const parents of deps.values()) for (const p of parents) incoming.set(p, (incoming.get(p) ?? 0) + 1)
  guard(!incoming.has(task), 'graph_mismatch')
  const pending = [task]
  for (let i = 0; i < pending.length; i++)
    for (const p of deps.get(pending[i])!) {
      const n = incoming.get(p)! - 1
      incoming.set(p, n)
      if (!n) pending.push(p)
    }
  guard(pending.length === tasks.size, 'graph_mismatch')
  decisions.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const digest = await digestJson({ project, task, inputDigest: inputDigest ?? null, decisions })
  const end = await read('graph.trace', {
    project,
    root: { kind: 'task', id: task },
    direction: 'upstream',
    limit: 1,
    at: graph.cursor,
  })
  guard(
    end.project === project &&
      end.cursor === graph.cursor &&
      end.items?.[0]?.id === task &&
      end.items[0].version === graph.items[0].version &&
      (!run || end.items[0].run === run),
    'snapshot_changed',
  )
  guard(expires > now(), 'evidence_expired')
  return {
    project,
    task,
    ...(run ? { run } : { inputDigest }),
    cursor: graph.cursor,
    checked,
    edges,
    passed: checked - manual,
    manual,
    independent,
    reproduced,
    digest,
    expires: checked ? expires : null,
  }
}
