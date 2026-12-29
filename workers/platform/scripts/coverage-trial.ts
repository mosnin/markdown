// The Python replay enumerates the same rows independently, then compares
// these three digits per case with Structures Pro and exhaustive matching.
import assert from 'node:assert/strict'
import { skillCoverage } from '../shared/skill-coverage.ts'
import type { SkillGroup } from '../shared/fleet-profile.ts'

function run(rows: number[]) {
  const groups: SkillGroup[] = []
  for (let slot = 0; slot < 4; slot++) {
    const skills = rows.flatMap((row, i) => (row & (1 << slot) ? ['s' + i] : []))
    if (!skills.length) continue
    const same = groups.find((g) => g.skills.join() === skills.join())
    if (same) same.slots++
    else groups.push({ skills, slots: 1 })
  }
  const profile = skillCoverage(groups)
  const result = []
  for (const mode of ['full', 'oneSlot', 'oneGroup'] as const) {
    const { any, example } = profile[mode]
    if (any < rows.length) {
      assert.ok(example)
      const { group, available, skills } = example
      assert.equal(skills.length, any + 1)
      assert.equal(new Set(skills).size, skills.length)
      assert.ok(groups[group])
      assert.ok(skills.every((s) => groups.some((g) => g.skills.includes(s))))
      const providers = groups.reduce((total, g, i) => {
        if (!g.skills.some((s) => skills.includes(s))) return total
        const loss = i !== group || mode === 'full' ? 0 : mode === 'oneSlot' ? 1 : g.slots
        return total + g.slots - loss
      }, 0)
      assert.equal(providers, available)
      assert.equal(available, any)
    } else assert.equal(example, undefined)
    result.push(any)
  }
  return result.join('')
}
function enumerate(rows: number[], size: number): string {
  if (rows.length === size) return run(rows)
  let out = ''
  for (let mask = 1; mask < 16; mask++) out += enumerate([...rows, mask], size)
  return out
}
for (let size = 1; size <= 4; size++) process.stdout.write(enumerate([], size))
