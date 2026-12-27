import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const run = (...args) =>
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/reader-study.mjs', ...args], {
    encoding: 'utf8',
  })

test('synthetic study reproduces the exact submitted inputs, scores all responses and distinguishes incorrect selections', () => {
  for (const [set, digest, right, wrong, missed] of [
    ['calibration', 'cdfebf0fada41be73cb51779395ddb2839247ec3b793cf95cad6b1ce1ecbf6cf', 48, 0, 0],
    ['validation', '9f187e5e7665e454922d9023b50a1f094ddde7095b55d03bf4c004c4365db073', 44, 3, 3],
  ]) {
    const payloads = run('--requests', '--' + set)
    assert.equal(createHash('sha256').update(payloads).digest('hex'), digest)
    const replay = JSON.parse(run('--score', 'test/fixtures/reading-' + set + '.json', '--' + set))
    assert.equal(replay.n, 48)
    assert.equal(replay.correct, right)
    assert.equal(replay.falseSelections, wrong)
    assert.equal(replay.missed, missed)
    assert.equal(replay.acceptedLines, replay.exactCitations)
    assert.equal(replay.negative, replay.correctNegative)
    assert.equal(replay.timeout, 0)
    assert.equal(replay.malformed, 0)
  }
})
