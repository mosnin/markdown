import { expandGroups, type SkillGroup } from './fleet-profile.ts'

export type CoverageBound = {
  any: number
  example?: { group: number; available: number; skills: string[] }
}
export type Coverage = {
  slots: number
  skills: number
  full: CoverageBound
  oneSlot: CoverageBound
  oneGroup: CoverageBound
}

// Hall's condition on the *first claim*. For any subset of groups G,
// count skills whose choices are all in G. If that count exceeds G's
// available slots, one more skill than slots gives a failing example.
// Conversely every failing set of skills has such a neighbor set G.
// This checks up to 512 skill names using at most 2^16 group subsets.
// It models eligibility before dispatch. Never move an active assignment.
export function skillCoverage(groups: SkillGroup[]): Coverage {
  const slots = expandGroups(groups).slice(0, 16)
  const counts = groups.map(() => 0)
  for (const index of slots) counts[index] = counts[index]! + 1
  const masks = new Map<string, number>()
  for (const [i, group] of groups.entries()) {
    for (const skill of group.skills) masks.set(skill, (masks.get(skill) ?? 0) | (1 << i))
  }
  const size = 1 << groups.length
  const forced = new Uint16Array(size)
  for (const mask of masks.values()) forced[mask] = forced[mask]! + 1
  // Subset sums. All totals fit in an unsigned 16-bit integer.
  for (let bit = 1; bit < size; bit *= 2)
    for (let start = 0; start < size; start += bit * 2)
      for (let i = start; i < start + bit; i++) forced[i + bit] = forced[i + bit]! + forced[i]!
  const capacity = new Uint8Array(size)
  const largest = new Uint8Array(size)
  const bounds = [0, 1, 2].map(() => ({ any: Math.min(masks.size, 16), mask: 0 }))
  function consider(index: number, mask: number, left: number) {
    const best = bounds[index]!
    if (forced[mask]! > left && left < best.any) {
      best.any = left
      best.mask = mask
    }
  }
  for (let mask = 1; mask < size; mask++) {
    const prior = mask & (mask - 1)
    const i = 31 - Math.clz32(mask ^ prior)
    const n = (capacity[mask] = capacity[prior]! + counts[i]!)
    const lost = (largest[mask] = Math.max(largest[prior]!, counts[i]!))
    consider(0, mask, n)
    consider(1, mask, n - 1)
    consider(2, mask, n - lost)
  }
  function answer(index: number): CoverageBound {
    const { mask, any } = bounds[index]!
    if (!mask) return { any }
    const skills: string[] = []
    for (const [skill, choices] of masks) {
      if ((choices & mask) === choices) skills.push(skill)
      if (skills.length === any + 1) break
    }
    const group = counts.findIndex((n, i) => !!(mask & (1 << i)) && n === largest[mask])
    return { any, example: { skills, group, available: any } }
  }
  return {
    slots: slots.length,
    skills: masks.size,
    full: answer(0),
    oneSlot: answer(1),
    oneGroup: answer(2),
  }
}
