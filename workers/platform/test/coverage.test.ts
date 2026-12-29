import test from 'node:test'
import assert from 'node:assert/strict'
import { expandGroups, type SkillGroup } from '../shared/fleet-profile.ts'
import { skillCoverage } from '../shared/skill-coverage.ts'

test('one shared backup is insufficient even when every skill has two slots', () => {
  const groups = [
    { skills: ['write', 'verify'], slots: 2 },
    { skills: ['publish'], slots: 2 },
  ]
  const x = skillCoverage(groups)
  assert.equal(x.slots, 4)
  assert.deepEqual(x.full, { any: 3 })
  assert.deepEqual(x.oneSlot, { any: 1, example: { group: 0, available: 1, skills: ['write', 'verify'] } })
  assert.deepEqual(x.oneGroup, { any: 0, example: { group: 0, available: 0, skills: ['write'] } })
})

test('the result counts the first 16 slots only, without silently refilling offline slots', () => {
  const huge = Array.from({ length: 16 }, (_, i) => ({
    skills: Array.from({ length: 32 }, (_, j) => 'skill' + i + '_' + j),
    slots: 8,
  }))
  const value = skillCoverage(huge)
  assert.equal(value.slots, 16)
  assert.equal(value.skills, 512)
  assert.equal(value.full.any, 1)
  assert.equal(value.oneSlot.any, 0)
  assert.equal(value.oneGroup.any, 0)
  assert.deepEqual(value.full.example?.skills, ['skill0_0', 'skill0_1'])
  const sole = skillCoverage([{ skills: ['export'], slots: 128 }])
  assert.equal(sole.full.any, 1)
  assert.equal(sole.oneSlot.any, 1)
  assert.equal(sole.oneGroup.any, 0)
  assert.throws(() => skillCoverage([]))
  assert.throws(() => skillCoverage([...huge, huge[0]!]))
  assert.throws(() =>
    skillCoverage([
      { skills: ['a', 'b'], slots: 1 },
      { skills: ['b', 'a'], slots: 1 },
    ]),
  )
})

// Independent oracle for small cases. Enumerate every skill subset and
// every way to fill slots, removing one actual slot or one complete group.
function exhaustive(groups: SkillGroup[], mode: 'full' | 'oneSlot' | 'oneGroup') {
  const slots = expandGroups(groups).slice(0, 16)
  const skills = [...new Set(groups.flatMap((g) => g.skills))]
  let bound = skills.length
  const fits = (tasks: string[], occupied: Set<number>, index = 0): boolean => {
    if (index >= tasks.length) return true
    for (const [slot, g] of slots.entries()) {
      if (!occupied.has(slot) && groups[g]!.skills.includes(tasks[index]!)) {
        occupied.add(slot)
        if (fits(tasks, occupied, index + 1)) return true
        occupied.delete(slot)
      }
    }
    return false
  }
  for (let mask = 1; mask < 1 << skills.length; mask++) {
    const subset = skills.filter((_, i) => mask & (1 << i))
    if (subset.length > bound) continue
    for (let i = 0; i < (mode === 'full' ? 1 : groups.length); i++) {
      const down =
        mode === 'full'
          ? []
          : mode === 'oneSlot'
            ? [slots.indexOf(i)]
            : slots.flatMap((g, j) => (g === i ? [j] : []))
      if (!fits(subset, new Set(down))) {
        bound = subset.length - 1
        break
      }
    }
  }
  return bound
}

test('coverage and its concrete example agree with independent assignments under outages', () => {
  let state = 168007
  const draw = (max: number) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return Math.floor((state * max) / 4294967296)
  }
  for (let trial = 0; trial < 176; trial++) {
    const names = Array.from({ length: 2 + draw(6) }, (_, i) => 'skill' + i)
    const count = 1 + draw(Math.min(7, (1 << names.length) - 1))
    const groups: SkillGroup[] = []
    const seen = new Set<number>()
    while (groups.length < count) {
      const mask = 1 + draw((1 << names.length) - 1)
      if (seen.has(mask)) continue
      seen.add(mask)
      groups.push({ skills: names.filter((_, i) => mask & (1 << i)), slots: 1 + draw(4) })
    }
    const data = skillCoverage(groups)
    const slots = expandGroups(groups).slice(0, 16)
    for (const mode of ['full', 'oneSlot', 'oneGroup'] as const) {
      const { any, example } = data[mode]
      assert.equal(any, exhaustive(groups, mode), JSON.stringify({ trial, mode, groups }))
      if (any === data.skills) {
        assert.equal(example, undefined)
        continue
      }
      assert.ok(example)
      assert.equal(new Set(example.skills).size, any + 1)
      const { skills, group } = example
      const left = slots.filter(
        (n, i) =>
          (mode === 'full' || (mode === 'oneSlot' ? i !== slots.indexOf(group) : n !== group)) &&
          groups[n]!.skills.some((s) => skills.includes(s)),
      )
      assert.equal(left.length, example.available)
      assert.equal(example.available, any)
    }
  }
})
