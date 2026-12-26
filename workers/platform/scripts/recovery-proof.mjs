// Reproduce the bounded decision check with Information Pro. Use a local
// CLI from the independently provisioned Pro checkout. No network calls.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { recoveryDecision } from '../sdk/fleet.mjs'

const out = resolve(process.argv[2] ?? 'generated/recovery')
const cli = process.env.INFORMATION_PRO ?? 'information-pro'
await mkdir(out, { recursive: true })
const histories = {}
const actions = ['start', 'resume', 'verify', 'hold']
const counts = Object.fromEntries(actions.map((k) => [k, 0]))
for (const phase of ['assigned', 'running', 'prepared'])
  for (const receipt of ['claim', 'report', 'missing'])
    for (const lease of ['clear', 'held'])
      for (const checkpoint of [false, true])
        for (const resumable of [false, true]) {
          const inputs = { phase, receipt, lease, checkpoint, resumable }
          // Construct valid decisions independently using the policy's positive cases.
          const canBegin = lease === 'clear' && receipt === 'claim'
          const valid = [
            ...(canBegin && !checkpoint && phase === 'assigned' ? ['start'] : []),
            ...(canBegin && checkpoint && resumable && phase === 'running' ? ['resume'] : []),
            ...(phase === 'prepared' && receipt === 'report' ? ['verify'] : []),
          ]
          if (!valid.length) valid.push('hold')
          const action = recoveryDecision(inputs)
          assert.deepEqual([action], valid)
          counts[action]++
          histories['state_' + Object.keys(histories).length] = {
            signals: Object.fromEntries(
              Object.entries(inputs).map(([k, v]) => [k, { at: 1, value: String(v) }]),
            ),
            valid,
          }
        }
const summary = { histories: Object.keys(histories).length, actions: counts, reports: [] }
let revision = 0
for (const late of [null, 'phase', 'receipt', 'lease', 'checkpoint', 'resumable']) {
  const data = {
    schema: 'information.decision.v1',
    case: 'poggle_recovery',
    revision: ++revision,
    commit: 2,
    actions,
    histories: structuredClone(histories),
  }
  if (late) for (const v of Object.values(data.histories)) v.signals[late].at = 3
  const name = late ? 'late-' + late : 'before-commit'
  const file = resolve(out, name + '.json'),
    report = resolve(out, name + '.report.json')
  await writeFile(file, JSON.stringify(data) + '\n')
  const run = (...more) => {
    const r = spawnSync(cli, ['compose', file, ...more], { encoding: 'utf-8' })
    assert.equal(r.status, late ? 1 : 0, r.error?.message || r.stderr || r.stdout.slice(0, 175))
    return r.stdout
  }
  const result = run()
  await writeFile(report, result)
  run('--verify', report)
  const record = JSON.parse(result)
  assert.equal(record.external_action_authorized, false)
  assert.equal(record.status, late ? 'hold' : 'review')
  summary.reports.push({ name, status: record.status, model: record.model, verified: true })
}
console.log(JSON.stringify(summary, null, 2))
