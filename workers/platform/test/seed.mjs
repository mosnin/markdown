import { http } from './runtime.mjs'
// All rows use the ordinary product commands, including agent creation,
// claims, checkpoints, verification, returns and independent review.
export async function seed(m) {
  const { send, grant } = http(m)
  const projects = []
  for (const [name, goal] of [
    ['Checkout reliability', 'Make checkout safe to resume after a lost connection.'],
    ['Platform SDK', 'Publish typed client examples for project verification.'],
    ['Release operations', 'Prepare a reproducible production release with rollback guidance.'],
  ]) {
    const p = await send('project.create', { name, goal })
    projects.push(p)
    await send('suite.publish', {
      project: p.id,
      name: 'Release check',
      slug: 'release',
      expected: 0,
      cases: [{ key: 'status', expected: 'verified' }],
    })
  }
  const [first, second, third] = projects
  const project = first.id
  const shared = await send('note.save', {
    title: 'Checkout acceptance criteria',
    body: 'The saved order must survive a client restart. Record the replay outcome before review.',
    expected: 0,
    project,
  })
  await send('note.save', {
    title: 'Planning notes',
    body: 'Private questions for the release meeting.',
    expected: 0,
  })
  const briefs = [
    'Reproduce interrupted checkout',
    'Confirm idempotent payment retries',
    'Check order recovery on mobile',
    'Inspect retry limits',
    'Validate webhook ordering',
    'Review recovery messages',
    'Compare checkout traces',
    'Map the rollback path',
    'Document the resumption contract',
    'Check dependency versions',
    'Prepare translation review',
    'Retest failed handoffs',
  ]
  const make = (title, i) => ({
    title,
    acceptance: 'Record the behavior, trace and remaining risks.',
    brief: 'Use the acceptance criteria in the project notes. Verify the exact revision before submitting.',
    notes: [shared.id],
    suite: 'release',
    priority: 4 - (i % 5),
    ref: 'work' + i,
    ...(i === 8 || i === 11 ? { requires: ['work4', 'work7'] } : i === 10 ? { requires: ['work4'] } : {}),
  })
  const tasks = (await send('work.plan', { project, tasks: briefs.map(make) })).tasks
  for (const [p, title] of [
    [second, 'Verify the client examples'],
    [third, 'Publish the rollback procedure'],
  ]) {
    await send('work.plan', {
      project: p.id,
      tasks: [
        { title, acceptance: 'Compare the documented commands with a clean install.', suite: 'release' },
      ],
    })
  }
  if (process.env.POGGLE_FLOW === 'gateway')
    await send('work.plan', {
      project,
      tasks: [
        {
          title: 'Reconcile ledger entries',
          acceptance: 'Check totals against the approved ledger.',
          suite: 'release',
          skill: 'ledger',
          tokens: 960,
          cents: 4,
        },
      ],
    })
  const tokens = []
  for (const name of ['Codex', 'Claude Code', 'Cursor']) tokens.push((await grant(project, name)).secret)
  const leases = []
  for (let i = 0; i < 8; i++) {
    const worker = tokens[i % tokens.length]
    const id = tasks[i].id
    const lease = (
      await send(
        'work.claim',
        { project, task: id, slots: [{ name: ['Codex', 'Claude Code', 'Cursor'][i % 3] }] },
        worker,
      )
    ).leases[0]
    const input = {
      task: id,
      session: lease.session,
      usage: { tokens: (i + 2) * 416, cents: (i + 1) * 3 },
      progress: 'Inspected the saved order and compared the retry log.',
      next: 'Recheck the result after reopening the client.',
    }
    if (i === 0 || i === 4 || i === 6) {
      const result = await send(
        'work.step',
        { ...input, action: 'submit', artifact: { output: 'verified' } },
        worker,
      )
      if (i !== 6)
        await send(
          'work.review',
          {
            task: id,
            run: result.run,
            expected: result.version,
            decision: 'accept',
            reason: 'Checked the trace and the persisted order.',
          },
          'demo.reviewer',
        )
    } else if (i === 1 || i === 5) await send('work.step', { ...input, action: 'handoff' }, worker)
    else if (i === 2)
      await send('work.step', { ...input, action: 'submit', artifact: { output: 'incomplete' } }, worker)
    else {
      await send('work.step', { ...input, action: 'checkpoint' }, worker)
      leases.push({ worker, id, session: lease.session })
    }
  }
  return { project, first, second, third, shared, tasks, leases }
}
