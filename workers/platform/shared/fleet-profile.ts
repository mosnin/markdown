import { digestJson } from './attest.ts'

export type SkillGroup = { skills: string[]; slots: number }
export type FleetProfile = {
  org: string
  project: string
  transport: 'mcp' | 'admetos' | 'api'
  team: string | null
  observe?: 'attached'
  profile: string
  suite: { slug: string; digest: string }
  maxJobs: number
  maxWallMs: number
} & (
  | { type: 'poggle.fleet.v1'; skill: string; slots: number }
  | { type: 'poggle.fleet.v2'; groups: SkillGroup[] }
)
export const skillName = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const maxGroups = 16
export const maxSlots = 128
export const maxSkills = 32

// A group is capacity on the same reviewed executor, never a new role.
// Repeated skill sets are represented by a higher count in one group.
export function validGroups(groups: unknown): groups is SkillGroup[] {
  if (!Array.isArray(groups) || !groups.length || groups.length > maxGroups) return false
  let total = 0
  const sets = new Set<string>()
  for (const group of groups) {
    if (
      !group ||
      typeof group !== 'object' ||
      Array.isArray(group) ||
      Object.keys(group).length !== 2 ||
      !Object.hasOwn(group, 'slots') ||
      !Object.hasOwn(group, 'skills')
    )
      return false
    const { slots, skills } = group
    if (
      !Number.isSafeInteger(slots) ||
      slots < 1 ||
      (total += slots) > maxSlots ||
      !Array.isArray(skills) ||
      !skills.length ||
      skills.length > maxSkills ||
      new Set(skills).size !== skills.length
    )
      return false
    for (const skill of skills) if (typeof skill !== 'string' || !skillName.test(skill)) return false
    sets.add([...skills].sort().join(','))
  }
  return sets.size === groups.length
}

// Rotate through the groups when forming the initial slot list. Even a
// single specialist at the end gets a place in the first 16. Keep slot
// order stable because the durable journal binds leases to physical slots.
export function expandGroups(groups: SkillGroup[]) {
  if (!validGroups(groups)) throw new Error('Invalid skill groups')
  const sequence: number[] = []
  for (let round = 0; round < Math.max(...groups.map((g) => g.slots)); round++)
    for (const [i, group] of groups.entries()) if (group.slots > round) sequence.push(i)
  return sequence
}

export function fleetProfileDigest(profile: FleetProfile) {
  const order = profile.type === 'poggle.fleet.v2' ? expandGroups(profile.groups) : null
  return digestJson({ purpose: 'poggle.fleet.review/1', profile, order })
}
