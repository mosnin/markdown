import { calendar, type Scenario, type CapacityStep, type Requirements } from './capacity.ts'
import { forecast, type Forecast } from './calendar.ts'

export type Change = 'workers' | 'reviewers' | 'witnesses' | 'withinMinutes'
export type Alternative = { field: Change; value: number; finish: number }

// Local previews only. Change exactly one input. Never shorten the work,
// weaken a check, extend a step deadline or increase a workspace limit.
export function alternatives(
  steps: CapacityStep[],
  policy: Requirements,
  scenario: Scenario,
  prior: Forecast,
) {
  const options: Alternative[] = []
  if (prior.status === 'fits') return options
  const { model } = calendar(steps, policy, scenario)
  const conflict = prior.conflict
  const pools = ['workers', 'reviewers', 'witnesses'] as const
  const group = conflict && 'pool' in conflict ? model.pools[conflict.pool].id : null
  const test = (field: Change, value: number) => {
    const next = { ...scenario, [field]: value }
    const r = forecast(calendar(steps, policy, next).model)
    if (r.status !== 'fits' || !r.example) return false
    options.push({ field, value, finish: r.example.timing.finish })
    return true
  }
  // The current pool conflict is a necessary condition, even when there
  // are other shortages. Stop if there is no one-field repair in range.
  for (const field of pools) {
    if (group !== field) continue
    for (let add = 1; add <= 4 && scenario[field] + add <= 5000; add++) {
      if (test(field, scenario[field] + add)) break
    }
  }
  const later = prior.example?.timing.finish
  if (later && later > scenario.withinMinutes && later <= 10080) test('withinMinutes', later)
  return options
}
