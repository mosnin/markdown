import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fleetCoverage, fleetProfileDigest, runCommand } from '../sdk/poggle.mjs'

const input = {
  type: 'poggle.fleet.v2',
  transport: 'admetos',
  org: 'org1',
  team: 'delivery',
  project: 'work1',
  profile: 'red',
  maxJobs: 20,
  maxWallMs: 30000,
  suite: { slug: 'release', digest: 'c'.repeat(64) },
  groups: [
    { skills: ['private1', 'private2'], slots: 2 },
    { skills: ['private3'], slots: 2 },
  ],
}
const call = (profile, env = {}, args = []) =>
  spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../sdk/poggle.mjs', import.meta.url)), 'fleet-coverage', ...args],
    {
      env,
      input: JSON.stringify(profile),
      encoding: 'utf8',
      timeout: 10000,
    },
  )
test('standalone coverage needs no account, returns no private names and respects a supplied pin', async () => {
  const plain = call(input)
  assert.equal(plain.status, 0, plain.stderr)
  const digest = await fleetProfileDigest(input)
  const counts = { skills: 3, slots: 4, full: 3, oneSlot: 1, oneGroup: 0 }
  assert.deepEqual(JSON.parse(plain.stdout), {
    schema: 'poggle.fleet.coverage/1',
    scope: 'local',
    digest,
    configured: 4,
    groups: 2,
    ...counts,
  })
  const checked = call(input, { POGGLE_FLEET_PIN: digest }, ['--summary'])
  assert.deepEqual(JSON.parse(checked.stdout), counts)
  const changed = call({ ...input, groups: input.groups.toReversed() }, { POGGLE_FLEET_PIN: digest })
  assert.equal(changed.status, 1)
  assert.equal(changed.stdout, '')
  assert.equal(JSON.parse(changed.stderr).error, 'fleet_profile_changed')
  assert.doesNotMatch(changed.stderr, /private|org1|delivery|work1|release/)
})
test('offline coverage uses the same review rules as a runner including old profiles', async () => {
  const { groups, ...common } = input
  const v1 = { ...common, type: 'poggle.fleet.v1', skill: 'write', slots: 18 }
  assert.deepEqual(await runCommand(undefined, ['fleet-coverage', '--summary'], [JSON.stringify(v1)]), {
    slots: 16,
    skills: 1,
    full: 1,
    oneSlot: 1,
    oneGroup: 0,
  })
  for (const profile of [
    { ...input, groups: [groups[0], groups[0]] },
    { ...input, skill: 'write' },
    { ...input, slots: 8 },
    { ...input, run: 'not-supported' },
    { ...input, maxJobs: 3 },
    { ...input, team: null },
    { ...input, transport: 'mcp' },
    { ...v1, groups },
  ])
    await assert.rejects(fleetCoverage(profile), { code: 'invalid_profile' })
  await assert.rejects(fleetCoverage(input, { profilePin: '' }), { code: 'fleet_pin_required' })
  await assert.rejects(runCommand(undefined, ['fleet-coverage', '--verbose'], []), { code: 'usage' })
})
