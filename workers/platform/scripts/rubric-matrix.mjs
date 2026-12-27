// Generate synthetic cases and stream them directly into the independent
// Python reference. This exercise does not call a model or retain evidence.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { buildGradePacket, coreEncode, reportGrade } from '../shared/rubric.ts'
import { digest } from '../src/model.ts'
const root = process.env.AGENT_CORE_PRO
assert.ok(root, 'Set AGENT_CORE_PRO to the approved Agent Core Pro checkout.')
const n = Number(process.argv[2] ?? 10000)
assert.ok(Number.isSafeInteger(n) && n >= 100 && n <= 1000000)
const p = spawn(
  process.env.PYTHON || 'python3.12',
  ['-IB', fileURLToPath(new URL('./rubric-oracle.py', import.meta.url)), root, String(n)],
  { stdio: ['pipe', 'inherit', 'inherit'] },
)
const end = once(p, 'close')
let passed = 0,
  overrides = 0
const criterion = (id, check, weight = 1, gate = false) => ({
  id,
  name: id,
  description: 'Check ' + id,
  weight,
  gate,
  check,
})
const output = 'output'
const start = performance.now()
let encoded = 0
try {
  for (let i = 0; i < n; i++) {
    const x = 1 + (i % 100),
      y = 1 + (Math.floor(i / 100) % 100)
    const gate = i % 17 === 0,
      semantic = i % 11 === 0
    const value = [i, -2, null, true, false, 'ñ ° 🎫', { 'a~𐀀': 1, ä: 2, '\ue000': -2 }, [1, 2, '✓']][i % 8]
    const note = { approved: value, callout: 'review' }
    const evidence = [
      { id: 'note', kind: 'artifact', text: coreEncode(note) },
      { id: 'result', kind: 'trace', text: 'Details\n  \n📍Confirm the total. 👩‍💻' },
    ]
    const actual = { 'a/b~': gate ? 'wrong' : value, words: 'release completed', unused: '\n' }
    const weights = [
      criterion(
        'amount',
        { type: 'matches_input', source: output, pointer: '/a~1b~0', from: 'note', at: '/approved' },
        x,
        true,
      ),
      criterion('literal', { type: 'contains', source: 'result', value: 'Confirm the total. 👩‍💻' }, 3, true),
      criterion('word', { type: 'excludes', source: output, value: i % 3 ? 'completed' : 'missing' }, y),
      criterion('trace', { type: 'exists', source: 'result' }, 2),
      criterion(
        'doc',
        { type: 'json_equals', source: 'note', pointer: i % 7 ? '/callout' : '/absent', value: 'review' },
        1,
      ),
      ...(semantic
        ? [criterion('subjective', { type: 'semantic', evidence_kind: 'artifact' }, 9, Boolean(i % 2))]
        : []),
    ]
    const threshold = 1 + ((i * 61 + Math.floor(i / 100)) % 100)
    const r = {
      id: 'result',
      name: 'Compare confirmation',
      threshold,
      version: (i % 9999) + 1,
      criteria: weights,
    }
    const packet = buildGradePacket(r, { run: 'run_' + i, output: actual }, evidence)
    const { assessment } = reportGrade(
      packet,
      digest(coreEncode(packet)),
      digest(coreEncode(packet.rubric)),
    )
    const expected = gate
      ? 'fail'
      : semantic
        ? 'review'
        : (x + 5 + (i % 3 ? 0 : y) + (i % 7 ? 1 : 0)) * 100 >= (x + 6 + y) * threshold
          ? 'pass'
          : 'fail'
    assert.equal(assessment.verdict, expected)
    if (assessment.verdict === 'pass') passed++
    if (gate && !semantic && assessment.earned * 100 >= assessment.possible * threshold) overrides++
    encoded += Buffer.byteLength(JSON.stringify(packet))
    if (!p.stdin.write(JSON.stringify({ packet, observed: assessment }) + '\n'))
      await once(p.stdin, 'drain')
  }
} finally {
  p.stdin.end()
}
const [code] = await end
assert.equal(code, 0)
console.log(
  JSON.stringify({
    cases: n,
    passed,
    mandatoryStopsAboveThreshold: overrides,
    packetBytes: encoded,
    elapsedMs: Math.round(performance.now() - start),
  }),
)
