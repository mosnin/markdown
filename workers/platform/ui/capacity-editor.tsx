import { Plus, X } from 'lucide-react'
import { type Scenario } from '../shared/capacity'
import { Button, Field, IconButton, Subhead } from './parts'
import type { Row } from './types'

function Amount({
  label,
  value,
  change,
  min = 1,
  max = 10080,
}: {
  label: string
  value: number
  change: (value: number) => void
  min?: number
  max?: number
}) {
  return (
    <Field label={label}>
      <input
        type="number"
        inputMode="numeric"
        required
        min={min}
        max={max}
        step={1}
        value={Number.isNaN(value) ? '' : value}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
    </Field>
  )
}
const changeAt = <T,>(items: T[], i: number, patch: Partial<T>) =>
  items.map((s, j) => (j === i ? { ...s, ...patch } : s))
const drop = <T,>(items: T[], i: number) => items.filter((_, j) => j !== i)
export function Editor({
  r,
  settings: s,
  set,
  limit,
  policy,
}: {
  r: Row
  settings: Scenario
  set: (s: Scenario) => void
  limit: number
  policy: Row
}) {
  const { steps } = r.definition as { steps: Row[] }
  const skills = [...new Set<string>(steps.flatMap((t) => (t.skill ? [t.skill] : [])))]
  const pools = [
    'workers',
    'witnesses',
    'reviewers',
    'sessions',
    ...(r.builtinCount ? ['calculations'] : []),
    ...(r.readerCount ? ['readers'] : []),
    ...s.specialists.map((p) => p.name).filter(Boolean),
    ...new Set(steps.flatMap((t) => t.resources.map((v: string) => 'target:' + v))),
  ]
  const worker = steps.some((t) => !t.reader && !t.builtin),
    witness = steps.some((t) => t.reproduce || policy.reproduction),
    review = steps.some((t) => t.review || policy.humanReview)
  const field = (
    name: keyof Omit<Scenario, 'specialists' | 'steps' | 'shifts'>,
    label: string,
    min = 1,
    max = 10080,
  ) => <Amount label={label} value={s[name]} min={min} max={max} change={(v) => set({ ...s, [name]: v })} />
  return (
    <>
      <Subhead title="Run assumptions" />
      <div className="cp-fields">
        {field('withinMinutes', 'Target (min)')}
        {worker && field('workers', 'Workers', 0, 5000)}
        {witness && field('witnesses', 'Reproducers', 0, 5000)}
        {review && field('reviewers', 'Reviewers', 0, 5000)}
      </div>
      <p className="muted">
        Count only available, qualified people or agents. Keep workers, independent reproducers and
        reviewers separate. Count each once.
      </p>
      <details open className="cp-fold">
        <summary>Minutes per step</summary>
        <div className="cp-fields">
          {worker && field('workMinutes', 'Work')}
          {witness && field('witnessMinutes', 'Reproduction')}
          {review && field('reviewMinutes', 'Review')}
          {!!r.builtinCount && field('calculationMinutes', 'Calculation')}
          {!!r.readerCount && field('readerMinutes', 'Reading')}
          {worker && field('slotsPerWorker', 'Slots per worker', 1, limit)}
        </div>
        <p className="muted">
          Include handoffs and waiting time. Each check uses one slot. Worker slots apply to both general
          and specialist workers.
        </p>
      </details>
      <details className="cp-fold">
        <summary>Step timing {s.steps.length > 0 && '· ' + s.steps.length}</summary>
        {s.steps.map((o, i) => {
          const change = (values: Partial<typeof o>) => set({ ...s, steps: changeAt(s.steps, i, values) })
          const t = steps.find((t) => t.ref === o.ref)!
          const input = (name: Exclude<keyof typeof o, 'ref'>, label: string, base: number) => (
            <Field label={label}>
              <input
                type="number"
                inputMode="numeric"
                min={name === 'ready' ? 0 : 1}
                max={name === 'ready' ? 10079 : 10080}
                placeholder={String(base)}
                value={o[name] ?? ''}
                onChange={(e) => change({ [name]: e.target.value ? e.target.valueAsNumber : undefined })}
              />
            </Field>
          )
          return (
            <fieldset key={o.ref}>
              <div className="cp-edit-label">
                <strong>{o.ref}</strong>
                <IconButton
                  icon={X}
                  label={'Remove timing for ' + o.ref}
                  onClick={() => set({ ...s, steps: drop(s.steps, i) })}
                />
              </div>
              <div className="cp-fields">
                {input('ready', 'Earliest start', 0)}
                {input(
                  'workMinutes',
                  'Duration',
                  t.reader ? s.readerMinutes : t.builtin ? s.calculationMinutes : s.workMinutes,
                )}
                {(t.reproduce || policy.reproduction) &&
                  input('witnessMinutes', 'Reproduction', s.witnessMinutes)}
                {(t.review || policy.humanReview) && input('reviewMinutes', 'Review', s.reviewMinutes)}
              </div>
            </fieldset>
          )
        })}
        {s.steps.length < steps.length && (
          <Field label="Override a step">
            <select value="" onChange={(e) => set({ ...s, steps: [...s.steps, { ref: e.target.value }] })}>
              <option value="" disabled>
                Select a step
              </option>
              {steps
                .filter((t) => !s.steps.some((o) => o.ref === t.ref))
                .map((t) => (
                  <option key={t.ref} value={t.ref}>
                    {t.ref} · {t.title}
                  </option>
                ))}
            </select>
          </Field>
        )}
        <p className="muted">
          All times are minutes from launch. Leave a field blank to use the default. The original deadlines
          still apply.
        </p>
      </details>
      {skills.length > 0 && (
        <details className="cp-fold">
          <summary>Specialists {s.specialists.length > 0 && '· ' + s.specialists.length}</summary>
          <p className="muted">
            Add workers outside the general team. Group all skills that share those workers. General workers
            take the remaining skills.
          </p>
          {s.specialists.map((p, i) => {
            const change = (values: Partial<typeof p>) =>
              set({ ...s, specialists: changeAt(s.specialists, i, values) })
            return (
              <fieldset key={i}>
                <div className="cp-edit-label">
                  <strong>Group {i + 1}</strong>
                  <IconButton
                    icon={X}
                    label={'Remove group ' + (i + 1)}
                    onClick={() => set({ ...s, specialists: drop(s.specialists, i) })}
                  />
                </div>
                <div className="cp-fields">
                  <Field label="Group name">
                    <input
                      required
                      maxLength={64}
                      pattern="[a-z0-9][a-z0-9_\x2d]{0,63}"
                      title="Lowercase, digits, dashes or underscores"
                      value={p.name}
                      onChange={(e) => change({ name: e.target.value })}
                    />
                  </Field>
                  <Amount
                    label="Group workers"
                    min={0}
                    max={5000}
                    value={p.workers}
                    change={(workers) => change({ workers })}
                  />
                </div>
                {skills.map((name) => (
                  <label key={name} className="check-line">
                    <input
                      type="checkbox"
                      disabled={s.specialists.some((g, j) => i !== j && g.skills.includes(name))}
                      checked={p.skills.includes(name)}
                      onChange={(e) =>
                        change({
                          skills: e.target.checked
                            ? [...p.skills, name]
                            : p.skills.filter((x) => x !== name),
                        })
                      }
                    />
                    {name}
                  </label>
                ))}
              </fieldset>
            )
          })}
          {s.specialists.length < Math.min(16, skills.length) && (
            <Button
              icon={Plus}
              small
              onClick={() => {
                const skill = skills.find((k) => s.specialists.every((p) => !p.skills.includes(k)))
                set({
                  ...s,
                  specialists: [
                    ...s.specialists,
                    {
                      name: 'team-' + (s.specialists.length + 1),
                      skills: skill ? [skill] : [],
                      workers: 1,
                    },
                  ],
                })
              }}
            >
              Add group
            </Button>
          )}
        </details>
      )}
      <details className="cp-fold">
        <summary>Availability changes {s.shifts.length > 0 && '· ' + s.shifts.length}</summary>
        <p className="muted">
          Reduce available slots between two minutes. Use zero for a break or closure.
        </p>
        {s.shifts.map((w, i) => {
          const change = (values: Partial<typeof w>) => set({ ...s, shifts: changeAt(s.shifts, i, values) })
          return (
            <fieldset key={i}>
              <div className="cp-edit-label">
                <strong>Period {i + 1}</strong>
                <IconButton
                  icon={X}
                  label={'Remove period ' + (i + 1)}
                  onClick={() => set({ ...s, shifts: drop(s.shifts, i) })}
                />
              </div>
              <div className="cp-fields">
                <Field label="Group or target">
                  <select value={w.pool} onChange={(e) => change({ pool: e.target.value })}>
                    {![...pools].includes(w.pool) && (
                      <option disabled value={w.pool}>
                        Select a group
                      </option>
                    )}
                    {[...new Set(pools)].map((pool) => (
                      <option key={pool} value={pool}>
                        {pool}
                      </option>
                    ))}
                  </select>
                </Field>
                <Amount
                  label="Slots available"
                  min={0}
                  max={640000}
                  value={w.available}
                  change={(available) => change({ available })}
                />
                <Amount
                  label="From minute"
                  min={0}
                  max={10079}
                  value={w.start}
                  change={(start) => change({ start })}
                />
                <Amount label="Until minute" value={w.end} change={(end) => change({ end })} />
              </div>
            </fieldset>
          )
        })}
        {s.shifts.length < 48 && (
          <Button
            small
            icon={Plus}
            onClick={() =>
              set({
                ...s,
                shifts: [
                  ...s.shifts,
                  {
                    pool: review ? 'reviewers' : 'sessions',
                    start: 0,
                    end: Math.min(5, s.withinMinutes),
                    available: 0,
                  },
                ],
              })
            }
          >
            Add period
          </Button>
        )}
      </details>
    </>
  )
}
